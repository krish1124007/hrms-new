/**
 * Attendance reports for HR and managers:
 *
 *   GET /attendance/employee/:id/report?from&to — one employee, every day of
 *       the period (leave, absent, holiday, week off and "no record" days
 *       included), the period's totals and the leave requests that touch it;
 *   GET /attendance/summary?from&to[&departmentId][&search] — one row of
 *       totals per employee, from one aggregate over the period.
 *
 * Both count a day through `lib/attendance-report.ts`, so an employee's row in
 * the summary always matches the totals of their own report.
 *
 * Who sees whom is the records list's rule (`lib/approvals.ts`): HR
 * (`attendance.manage`) everybody, a manager their direct reports and
 * themselves; an employee only ever their own report.
 *
 * `from` / `to` are IST calendar days (`YYYY-MM-DD`). Rows are matched by the
 * business day their `date` names, so a label stored at UTC midnight and one
 * stored at IST midnight both land on the right day.
 */
import type { Request, Response } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { Attendance } from '../models/attendance.model.js';
import { AttendanceConfig } from '../models/attendance-config.model.js';
import { Employee } from '../models/employee.model.js';
import { Holiday } from '../models/holiday.model.js';
import { LeaveRequest } from '../models/leave-request.model.js';
import { Shift, type IShift } from '../models/shift.model.js';
import { BUSINESS_TZ, DAY_MS, businessDayLabels, localDateOf, startOfBusinessDay } from '../lib/business-day.js';
import { classifyDay, type DayKind, type HolidayLite } from '../lib/day-classifier.js';
import { DEFAULT_WORK_DAYS, type WeekOffRule } from '../lib/week-off.js';
import { earlyByMinutes, resolveShift } from '../lib/attendance-hours.js';
import {
  addDay,
  emptyDayStatus,
  emptySummary,
  finishSummary,
  rowDayStatus,
  sumSummaries,
  type AttendanceSummary,
  type ReportDayStatus,
  type ReportRow,
} from '../lib/attendance-report.js';
import { containsInsensitive } from '../lib/regex.js';
import { AppError, ForbiddenError, NotFoundError, ValidationAppError } from '../lib/errors.js';
import { currentEmployeeId, hasPermission } from '../lib/access.js';
import { scopeFilter, scopeFilterFor } from '../lib/approvals.js';
import { getWeekOffRule } from '../services/week-off.service.js';
import { isUnpaidLeaveType } from '../services/leave-attendance.service.js';
import {
  describeArea,
  loadAssignedSites,
  loadKnownAreas,
  withLiveHoursAll,
  type LiveRow,
} from './attendance.controller.js';

/** A year and a day: "This year" plus a leap day, and no unbounded scans. */
const MAX_SPAN_DAYS = 366;

const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const objectId = z.string().regex(/^[0-9a-f]{24}$/i, 'Invalid id');
/** `?x=` with nothing after it means "no filter". */
const blank = (v: unknown): unknown => (v === '' ? undefined : v);

const periodSchema = z
  .object({ from: isoDay, to: isoDay })
  .refine((q) => q.from <= q.to, { message: '`to` must not be before `from`', path: ['to'] })
  .refine(
    (q) => (Date.parse(`${q.to}T00:00:00Z`) - Date.parse(`${q.from}T00:00:00Z`)) / DAY_MS < MAX_SPAN_DAYS,
    { message: `The period can be at most ${MAX_SPAN_DAYS} days`, path: ['to'] },
  );

export const employeeReportQuerySchema = periodSchema;

export const attendanceSummaryQuerySchema = z
  .object({
    from: isoDay,
    to: isoDay,
    departmentId: z.preprocess(blank, objectId.optional()),
    search: z.preprocess(blank, z.string().max(100).optional()),
  })
  .refine((q) => q.from <= q.to, { message: '`to` must not be before `from`', path: ['to'] })
  .refine(
    (q) => (Date.parse(`${q.to}T00:00:00Z`) - Date.parse(`${q.from}T00:00:00Z`)) / DAY_MS < MAX_SPAN_DAYS,
    { message: `The period can be at most ${MAX_SPAN_DAYS} days`, path: ['to'] },
  );

/** `YYYY-MM-DD` of the business day a stored date (or instant) names. */
const keyOf = (d: Date | string): string => startOfBusinessDay(new Date(d)).toISOString().slice(0, 10);
/** `YYYY-MM-DD` of a day label (UTC midnight). */
const labelKey = (label: Date): string => label.toISOString().slice(0, 10);

interface Period {
  fromKey: string;
  toKey: string;
  labels: Date[];
  /**
   * A ±1 day window around the period for the queries: a date-only value may
   * be stored at UTC or at IST midnight; the exact day test is `keyOf`.
   */
  coarse: { $gte: Date; $lt: Date };
}

function periodOf(from: string, to: string): Period {
  const first = new Date(`${from}T00:00:00Z`);
  const last = new Date(`${to}T00:00:00Z`);
  return {
    fromKey: from,
    toKey: to,
    labels: businessDayLabels(first, last),
    coarse: { $gte: new Date(first.getTime() - DAY_MS), $lt: new Date(last.getTime() + 2 * DAY_MS) },
  };
}

interface NamedHoliday extends HolidayLite {
  name: string;
}

/** Every holiday on a day of the period (any type — `classifyDay` decides which close the office). */
async function holidaysIn(period: Period): Promise<NamedHoliday[]> {
  const rows = await Holiday.find({ date: period.coarse }).select('name date type departments').lean().exec();
  return rows
    .filter((h) => {
      const key = keyOf(h.date);
      return key >= period.fromKey && key <= period.toKey;
    })
    .map((h) => ({ name: h.name, date: h.date, type: h.type, departments: h.departments ?? [] }));
}

/** The name of the holiday that makes `key` a holiday for a department, if any. */
function holidayNameOn(key: string, holidays: NamedHoliday[], departmentId: unknown): string | undefined {
  const dept = departmentId == null ? null : String(departmentId);
  return holidays.find(
    (h) =>
      keyOf(h.date) === key &&
      h.type === 'public' &&
      (h.departments.length === 0 || (dept !== null && h.departments.some((d) => String(d) === dept))),
  )?.name;
}

interface EmploymentWindow {
  joiningKey: string | null;
  exitKey: string | null;
}

const employmentOf = (emp: { joiningDate?: Date | null; exitDate?: Date | null }): EmploymentWindow => ({
  joiningKey: emp.joiningDate ? keyOf(emp.joiningDate) : null,
  exitKey: emp.exitDate ? keyOf(emp.exitDate) : null,
});

const isEmployed = (key: string, w: EmploymentWindow): boolean =>
  (!w.joiningKey || key >= w.joiningKey) && (!w.exitKey || key <= w.exitKey);

/** Shared inputs for walking an employee's period day by day. */
interface DayWalk {
  period: Period;
  todayKey: string;
  weekOffRule: WeekOffRule;
  holidays: NamedHoliday[];
}

/**
 * Walk every day of the period for one employee, feeding `summary`, and
 * return what each day was.
 */
function walkDays<R extends ReportRow>(
  walk: DayWalk,
  emp: { department?: unknown; workDays: number[]; employment: EmploymentWindow },
  rowsByKey: Map<string, R>,
  summary: AttendanceSummary,
): Array<{ key: string; kind: DayKind; status: ReportDayStatus; row: R | null }> {
  const departmentId = (emp.department as { _id?: unknown } | null)?._id ?? emp.department ?? null;
  const ctx = {
    workDays: emp.workDays,
    weekOffRule: walk.weekOffRule,
    holidays: walk.holidays,
    departmentId: departmentId as Types.ObjectId | string | null,
  };
  return walk.period.labels.map((label) => {
    const key = labelKey(label);
    const kind = classifyDay(localDateOf(label), ctx);
    const row = rowsByKey.get(key) ?? null;
    const status = row
      ? rowDayStatus(row)
      : emptyDayStatus(key, { kind, todayKey: walk.todayKey, ...emp.employment });
    addDay(summary, {
      status,
      kind,
      employed: isEmployed(key, emp.employment),
      elapsed: key <= walk.todayKey,
      row,
    });
    return { key, kind, status, row };
  });
}

/** Rows keyed by the business day they name; the first one wins on a (legacy) duplicate. */
function byDay<R extends { date?: Date | string | null }>(rows: R[], period: Period): Map<string, R> {
  const map = new Map<string, R>();
  for (const r of rows) {
    if (!r.date) continue;
    const key = keyOf(r.date);
    if (key < period.fromKey || key > period.toKey || map.has(key)) continue;
    map.set(key, r);
  }
  return map;
}

/** A punch without its photo: a year of selfies has no place in a report payload. */
function withoutPhoto<T extends { photo?: unknown } | null | undefined>(punch: T): T {
  if (!punch || typeof punch !== 'object') return punch;
  const { photo: _photo, ...rest } = punch as { photo?: unknown };
  return rest as T;
}

/**
 * 403 unless the caller may read `employeeId`'s attendance: their own always;
 * someone else's with `attendance.view` and in scope (HR anybody, a manager
 * their direct reports).
 */
async function assertCanViewAttendanceOf(req: Request, employeeId: Types.ObjectId): Promise<void> {
  const own = await currentEmployeeId(req);
  if (own?.equals(employeeId)) return;
  if (!hasPermission(req.user, 'attendance.view')) {
    throw new ForbiddenError("You can only view your own attendance");
  }
  const scoped = (await scopeFilterFor(req, 'attendance', employeeId.toHexString())).employeeId;
  // A view-only holder's scope is their own id, so compare, don't just type-check.
  if (scoped instanceof Types.ObjectId && scoped.equals(employeeId)) return;
  throw new AppError("You can only view your direct reports' attendance", 403, 'NOT_YOUR_REPORT');
}

// ============================================================================
// GET /attendance/employee/:id/report
// ============================================================================

export async function employeeAttendanceReport(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);
  if (!/^[0-9a-f]{24}$/i.test(id)) {
    throw new ValidationAppError('Invalid employee id', [{ field: 'id', message: 'Must be a 24-character hex id' }]);
  }
  const employeeId = new Types.ObjectId(id);
  await assertCanViewAttendanceOf(req, employeeId);

  const q = req.query as unknown as z.infer<typeof employeeReportQuerySchema>;
  const period = periodOf(q.from, q.to);
  const now = new Date();

  const emp = await Employee.findById(employeeId)
    .setOptions({ withDeleted: true })
    .select(
      'employeeId firstName lastName email phone profileImage department designation shift reportingManager ' +
        'joiningDate exitDate status isFieldStaff employmentType workLocation',
    )
    .populate('department', 'name code')
    .populate('designation', 'name')
    .populate('shift')
    .populate('reportingManager', 'firstName lastName employeeId')
    .exec();
  if (!emp) throw new NotFoundError('Employee not found');

  const [shift, weekOffRule, holidays, cfg, areas, ownSites, rawRows, leaves] = await Promise.all([
    resolveShift(emp),
    getWeekOffRule(),
    holidaysIn(period),
    AttendanceConfig.findOne({}).exec(),
    loadKnownAreas(),
    loadAssignedSites([id]),
    Attendance.find({ employeeId, date: period.coarse }).sort('date').lean().exec(),
    LeaveRequest.find({ employeeId, startDate: { $lt: period.coarse.$lt }, endDate: { $gte: period.coarse.$gte } })
      .populate('leaveTypeId', 'name code color paidLeave')
      .sort('startDate')
      .lean()
      .exec(),
  ]);

  // A day still running reports the hours worked so far, as on the records list.
  const live = await withLiveHoursAll(rawRows as unknown as LiveRow[], now);
  const rowsByKey = byDay(live as unknown as (ReportRow & LiveRow & Record<string, unknown>)[], period);
  const mine = ownSites.get(id);

  const summary = emptySummary();
  const walked = walkDays(
    { period, todayKey: keyOf(now), weekOffRule, holidays },
    {
      department: emp.department,
      workDays: shift?.workDays?.length ? shift.workDays : DEFAULT_WORK_DAYS,
      employment: employmentOf(emp),
    },
    rowsByKey,
    summary,
  );

  const days = walked.map(({ key, kind, status, row }) => {
    const r = row as
      | (Record<string, unknown> & {
          lateBy?: number;
          checkIn?: { time?: Date; location?: { lat?: number; lng?: number }; photo?: unknown } | null;
          checkOut?: { time?: Date; location?: { lat?: number; lng?: number }; photo?: unknown } | null;
        })
      | null;
    return {
      date: key,
      weekday: new Date(`${key}T00:00:00Z`).getUTCDay(),
      kind,
      holidayName: kind === 'holiday' || status === 'holiday' ? holidayNameOn(key, holidays, emp.department?._id) : undefined,
      status,
      record: r
        ? {
            ...r,
            checkIn: withoutPhoto(r.checkIn),
            checkOut: withoutPhoto(r.checkOut),
            earlyBy: r.lateBy ? 0 : earlyByMinutes(r as LiveRow, shift, cfg),
            checkInArea: describeArea(r.checkIn?.location, areas, mine),
            checkOutArea: describeArea(r.checkOut?.location, areas, mine),
          }
        : null,
    };
  });

  const leaveRows = leaves
    .filter((l) => keyOf(l.startDate) <= period.toKey && keyOf(l.endDate) >= period.fromKey)
    .map((l) => {
      const type = l.leaveTypeId as unknown as
        | { _id: unknown; name?: string; code?: string; color?: string; paidLeave?: boolean }
        | null;
      return {
        _id: String(l._id),
        leaveType: type && typeof type === 'object' ? { _id: String(type._id), name: type.name, code: type.code, color: type.color } : null,
        startDate: l.startDate,
        endDate: l.endDate,
        days: l.days,
        isHalfDay: l.isHalfDay,
        halfDayType: l.halfDayType,
        paid: !isUnpaidLeaveType(type && typeof type === 'object' ? type : null),
        status: l.status,
        reason: l.reason,
        appliedAt: l.appliedAt ?? l.createdAt,
      };
    });

  const dept = emp.department as unknown as { _id: unknown; name?: string; code?: string } | null;
  const desig = emp.designation as unknown as { _id: unknown; name?: string } | null;
  const manager = emp.reportingManager as unknown as
    | { _id: unknown; firstName?: string; lastName?: string; employeeId?: string }
    | null;

  res.json({
    success: true,
    data: {
      employee: {
        _id: id,
        employeeId: emp.employeeId,
        firstName: emp.firstName,
        lastName: emp.lastName,
        email: emp.email,
        phone: emp.phone,
        profileImage: emp.profileImage,
        department: dept ? { _id: String(dept._id), name: dept.name, code: dept.code } : null,
        designation: desig ? { _id: String(desig._id), name: desig.name } : null,
        shift: shift
          ? {
              _id: String(shift._id),
              name: shift.name,
              startTime: shift.startTime,
              endTime: shift.endTime,
              workDays: shift.workDays,
            }
          : null,
        reportingManager: manager
          ? { _id: String(manager._id), firstName: manager.firstName, lastName: manager.lastName, employeeId: manager.employeeId }
          : null,
        joiningDate: emp.joiningDate,
        exitDate: emp.exitDate,
        status: emp.status,
        isFieldStaff: emp.isFieldStaff === true,
        employmentType: emp.employmentType,
        workLocation: emp.workLocation,
      },
      period: { from: period.fromKey, to: period.toKey },
      summary: finishSummary(summary),
      days,
      leaves: leaveRows,
    },
  });
}

// ============================================================================
// GET /attendance/summary
// ============================================================================

/** What the summary reads of a row — pushed by the aggregate, nothing more. */
interface CompactRow extends ReportRow {
  employeeId: Types.ObjectId;
  date: Date;
  checkOut?: { time?: Date | null } | null;
  breaks?: { startTime?: Date; endTime?: Date }[];
}

export async function attendanceSummary(req: Request, res: Response): Promise<void> {
  const q = req.query as unknown as z.infer<typeof attendanceSummaryQuerySchema>;
  const period = periodOf(q.from, q.to);
  const now = new Date();
  const todayKey = keyOf(now);

  // Whose rows: the records list's scope, narrowed (never widened) by
  // department and search.
  const empFilter: Record<string, unknown> = { ...(await scopeFilter(req, 'attendance', '_id')) };
  if (q.departmentId) empFilter.department = new Types.ObjectId(q.departmentId);
  if (q.search) {
    const rx = containsInsensitive(q.search.trim());
    empFilter.$or = [{ firstName: rx }, { lastName: rx }, { employeeId: rx }];
  }
  const candidates = await Employee.find(empFilter)
    .select('_id employeeId firstName lastName profileImage department designation shift joiningDate exitDate status isFieldStaff')
    .populate('department', 'name')
    .populate('designation', 'name')
    .lean()
    .exec();

  // One aggregate over the period: each candidate's rows, trimmed to what a
  // summary reads. Aggregations skip the soft-delete hook, hence `isDeleted`.
  const grouped = candidates.length
    ? await Attendance.aggregate<{ _id: Types.ObjectId; rows: CompactRow[] }>([
        {
          $match: {
            employeeId: { $in: candidates.map((c) => c._id) },
            date: period.coarse,
            isDeleted: { $ne: true },
          },
        },
        { $addFields: { dayKey: { $dateToString: { format: '%Y-%m-%d', date: '$date', timezone: BUSINESS_TZ } } } },
        { $match: { dayKey: { $gte: period.fromKey, $lte: period.toKey } } },
        { $sort: { date: 1 } },
        {
          $group: {
            _id: '$employeeId',
            rows: {
              $push: {
                employeeId: '$employeeId',
                date: '$date',
                status: '$status',
                lateBy: '$lateBy',
                earlyLeaveBy: '$earlyLeaveBy',
                totalWorkingHours: '$totalWorkingHours',
                overtimeHours: '$overtimeHours',
                leaveRequestId: '$leaveRequestId',
                isPaidLeave: '$isPaidLeave',
                checkIn: { time: '$checkIn.time' },
                checkOut: { time: '$checkOut.time' },
                breaks: '$breaks',
              },
            },
          },
        },
      ]).exec()
    : [];
  const rowsOf = new Map(grouped.map((g) => [String(g._id), g.rows]));

  const listed = candidates.filter((c) => {
    if (rowsOf.has(String(c._id))) return true;
    const w = employmentOf(c);
    if (w.joiningKey && w.joiningKey > period.toKey) return false;
    // No exit date: only a current employee belongs on the list.
    return w.exitKey ? w.exitKey >= period.fromKey : c.status === 'active' || c.status === 'onNotice';
  });

  // Each listed employee's work days: their shift's, else the default shift's.
  const shiftIds = [...new Set(listed.map((c) => (c.shift ? String(c.shift) : '')).filter(Boolean))];
  const [shifts, defaultShift, weekOffRule, holidays] = await Promise.all([
    shiftIds.length ? Shift.find({ _id: { $in: shiftIds } }).lean().exec() : Promise.resolve([] as IShift[]),
    Shift.findOne({ isDefault: true }).lean().exec(),
    getWeekOffRule(),
    holidaysIn(period),
  ]);
  const shiftById = new Map(shifts.map((s) => [String(s._id), s]));
  const walk: DayWalk = { period, todayKey, weekOffRule, holidays };

  const rows = await Promise.all(
    listed.map(async (c) => {
      const shift = (c.shift ? shiftById.get(String(c.shift)) : undefined) ?? defaultShift ?? null;
      // An open row of today (or of a night shift still running) counts the hours so far.
      const live = await withLiveHoursAll((rowsOf.get(String(c._id)) ?? []) as unknown as LiveRow[], now);
      const summary = emptySummary();
      walkDays(
        walk,
        {
          department: c.department,
          workDays: shift?.workDays?.length ? shift.workDays : DEFAULT_WORK_DAYS,
          employment: employmentOf(c),
        },
        byDay(live as unknown as CompactRow[], period),
        summary,
      );
      const dept = c.department as unknown as { _id: unknown; name?: string } | null;
      const desig = c.designation as unknown as { _id: unknown; name?: string } | null;
      return {
        employee: {
          _id: String(c._id),
          employeeId: c.employeeId,
          firstName: c.firstName,
          lastName: c.lastName,
          profileImage: c.profileImage,
          department: dept ? { _id: String(dept._id), name: dept.name } : null,
          designation: desig ? { _id: String(desig._id), name: desig.name } : null,
          status: c.status,
          isFieldStaff: c.isFieldStaff === true,
        },
        summary: finishSummary(summary),
      };
    }),
  );
  rows.sort((a, b) =>
    `${a.employee.firstName} ${a.employee.lastName}`.localeCompare(`${b.employee.firstName} ${b.employee.lastName}`),
  );

  res.json({
    success: true,
    data: {
      period: { from: period.fromKey, to: period.toKey },
      rows,
      totals: sumSummaries(rows.map((r) => r.summary)),
    },
  });
}
