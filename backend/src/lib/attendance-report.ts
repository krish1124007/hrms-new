/**
 * Attendance reports — what one day of an employee's period "was", and the
 * period's totals. Shared by the per-employee report
 * (`GET /attendance/employee/:id/report`) and the employee-wise summary
 * (`GET /attendance/summary`) so the two never count a day differently.
 *
 * A stored row speaks for itself, with two refinements the raw `status`
 * cannot express:
 *   • unpaid leave is stamped `absent` (payroll docks it like an absence) but
 *     carries the `leaveRequestId` of the leave behind it — reported as
 *     `unpaid_leave`, not as an unexplained absence;
 *   • a `present` row with `lateBy > 0` is a late arrival (older rows were
 *     never re-stamped `late`), the same rule the calendar uses.
 *
 * A day without a row is never made into an absence (the "No record" rule of
 * the calendar): it is a week off / holiday by the day classifier, outside
 * the employment, still to come, or `no_record`.
 */
import type { DayKind } from './day-classifier.js';

export type ReportDayStatus =
  | 'present'
  | 'late'
  | 'half_day'
  | 'absent'
  | 'paid_leave'
  | 'unpaid_leave'
  | 'holiday'
  | 'weekend'
  | 'no_record'
  | 'before_joining'
  | 'after_exit'
  | 'upcoming';

/** The fields of an attendance row the report reads. */
export interface ReportRow {
  status: string;
  lateBy?: number | null;
  earlyLeaveBy?: number | null;
  totalWorkingHours?: number | null;
  overtimeHours?: number | null;
  checkIn?: { time?: Date | string | null } | null;
  leaveRequestId?: unknown;
  isPaidLeave?: boolean | null;
}

const hasLeave = (row: ReportRow): boolean => row.leaveRequestId != null;

/** What a stored row says the day was. */
export function rowDayStatus(row: ReportRow): ReportDayStatus {
  switch (row.status) {
    case 'on_leave':
      // Paid leave is the only kind stamped `on_leave`.
      return row.isPaidLeave === false ? 'unpaid_leave' : 'paid_leave';
    case 'absent':
      // Unpaid leave is stamped `absent` with the leave it came from.
      return hasLeave(row) && row.isPaidLeave !== true ? 'unpaid_leave' : 'absent';
    case 'present':
      return (row.lateBy ?? 0) > 0 ? 'late' : 'present';
    case 'late':
    case 'half_day':
    case 'holiday':
    case 'weekend':
      return row.status;
    default:
      return 'absent';
  }
}

/**
 * Days of leave a row stands for, paid and unpaid: a whole day for an
 * `on_leave` / unpaid-`absent` row, half a day for a half-day leave row
 * (`half_day` stamped by a leave, nobody punched). A day the person worked
 * despite a leave tag counts as worked, not as leave.
 */
export function leaveShare(row: ReportRow): { paid: number; unpaid: number } {
  const status = rowDayStatus(row);
  if (status === 'paid_leave') return { paid: 1, unpaid: 0 };
  if (status === 'unpaid_leave') return { paid: 0, unpaid: 1 };
  if (status === 'half_day' && hasLeave(row) && !row.checkIn?.time) {
    return row.isPaidLeave === false ? { paid: 0, unpaid: 0.5 } : { paid: 0.5, unpaid: 0 };
  }
  return { paid: 0, unpaid: 0 };
}

/** What a day with no row was. Keys are `YYYY-MM-DD` business days. */
export function emptyDayStatus(
  key: string,
  ctx: { kind: DayKind; todayKey: string; joiningKey: string | null; exitKey: string | null },
): ReportDayStatus {
  if (ctx.joiningKey && key < ctx.joiningKey) return 'before_joining';
  if (ctx.exitKey && key > ctx.exitKey) return 'after_exit';
  if (ctx.kind === 'weekend') return 'weekend';
  if (ctx.kind === 'holiday') return 'holiday';
  // Today with no punch yet is not missing — the day is not over.
  if (key >= ctx.todayKey) return 'upcoming';
  return 'no_record';
}

export interface AttendanceSummary {
  /** Calendar days in the period. */
  calendarDays: number;
  /** Working days (not a week off / holiday for this employee) while employed. */
  workingDays: number;
  /** The working days up to and including today. */
  workingDaysToDate: number;
  present: number;
  late: number;
  halfDay: number;
  absent: number;
  /** Days; a half-day leave counts 0.5. */
  paidLeave: number;
  unpaidLeave: number;
  holidays: number;
  weekOffs: number;
  /** Past working days with no attendance row at all. */
  noRecord: number;
  /** Days with a check-in. */
  workedDays: number;
  totalHours: number;
  /** `totalHours / workedDays`, 2 decimals; 0 without worked days. */
  avgHoursPerWorkedDay: number;
  /** Days checked in after the late mark, and the minutes past it in total. */
  lateCount: number;
  lateMinutes: number;
  earlyLeaveCount: number;
  earlyLeaveMinutes: number;
  overtimeHours: number;
}

export function emptySummary(): AttendanceSummary {
  return {
    calendarDays: 0,
    workingDays: 0,
    workingDaysToDate: 0,
    present: 0,
    late: 0,
    halfDay: 0,
    absent: 0,
    paidLeave: 0,
    unpaidLeave: 0,
    holidays: 0,
    weekOffs: 0,
    noRecord: 0,
    workedDays: 0,
    totalHours: 0,
    avgHoursPerWorkedDay: 0,
    lateCount: 0,
    lateMinutes: 0,
    earlyLeaveCount: 0,
    earlyLeaveMinutes: 0,
    overtimeHours: 0,
  };
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

/**
 * Add one day of the period to `summary` (mutated). `kind` is the
 * classifier's verdict for the employee; `employed` whether the day falls
 * between joining and exit; `elapsed` whether it is today or earlier.
 */
export function addDay(
  summary: AttendanceSummary,
  day: { status: ReportDayStatus; kind: DayKind; employed: boolean; elapsed: boolean; row: ReportRow | null },
): void {
  summary.calendarDays += 1;
  if (day.employed && day.kind === 'working') {
    summary.workingDays += 1;
    if (day.elapsed) summary.workingDaysToDate += 1;
  }
  switch (day.status) {
    case 'present':
      summary.present += 1;
      break;
    case 'late':
      summary.late += 1;
      break;
    case 'half_day':
      summary.halfDay += 1;
      break;
    case 'absent':
      summary.absent += 1;
      break;
    case 'holiday':
      summary.holidays += 1;
      break;
    case 'weekend':
      summary.weekOffs += 1;
      break;
    case 'no_record':
      summary.noRecord += 1;
      break;
    default:
      break;
  }
  const row = day.row;
  if (!row) return;
  const leave = leaveShare(row);
  summary.paidLeave += leave.paid;
  summary.unpaidLeave += leave.unpaid;
  if (row.checkIn?.time) summary.workedDays += 1;
  summary.totalHours += row.totalWorkingHours ?? 0;
  summary.overtimeHours += row.overtimeHours ?? 0;
  if ((row.lateBy ?? 0) > 0) {
    summary.lateCount += 1;
    summary.lateMinutes += row.lateBy ?? 0;
  }
  if ((row.earlyLeaveBy ?? 0) > 0) {
    summary.earlyLeaveCount += 1;
    summary.earlyLeaveMinutes += row.earlyLeaveBy ?? 0;
  }
}

/** Round the running sums and work out the average (mutates and returns `summary`). */
export function finishSummary(summary: AttendanceSummary): AttendanceSummary {
  summary.totalHours = round2(summary.totalHours);
  summary.overtimeHours = round2(summary.overtimeHours);
  summary.avgHoursPerWorkedDay = summary.workedDays > 0 ? round2(summary.totalHours / summary.workedDays) : 0;
  return summary;
}

/** Field-wise sum of several summaries (for the summary report's totals row). */
export function sumSummaries(all: AttendanceSummary[]): AttendanceSummary {
  const total = emptySummary();
  for (const s of all) {
    for (const k of Object.keys(total) as (keyof AttendanceSummary)[]) total[k] += s[k];
  }
  total.totalHours = round2(total.totalHours);
  total.overtimeHours = round2(total.overtimeHours);
  total.avgHoursPerWorkedDay = total.workedDays > 0 ? round2(total.totalHours / total.workedDays) : 0;
  return total;
}
