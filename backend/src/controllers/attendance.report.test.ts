/**
 * Attendance reports: one employee's period day by day
 * (`GET /attendance/employee/:id/report`) and the employee-wise summary
 * (`GET /attendance/summary`) — who may read whose, what each day was, the
 * period's totals, and IST day boundaries (labels stored at UTC midnight and
 * at IST midnight both land on the day they name).
 *
 * The clock is pinned to Wed 14 Oct 2026, 20:00 IST. Default week-off rule:
 * every Sunday and the 4th Saturday (24 Oct). No shift: Mon–Sat work days.
 */
import request from 'supertest';
import type { Express } from 'express';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Types } from 'mongoose';
import { createApp } from '../app.js';
import { createUser, createEmployeeFor, type RoleSlug } from '../test/factories.js';
import { Attendance } from '../models/attendance.model.js';
import { Employee, type IEmployee } from '../models/employee.model.js';
import { Department } from '../models/department.model.js';
import { Holiday } from '../models/holiday.model.js';
import { LeaveRequest } from '../models/leave-request.model.js';
import { LeaveType } from '../models/leave-type.model.js';
import { invalidateWeekOffRule } from '../services/week-off.service.js';

/** UTC-midnight day label of an IST calendar day. */
const label = (iso: string): Date => new Date(`${iso}T00:00:00.000Z`);
/** IST-midnight label of an IST calendar day (the other stored form). */
const istMidnight = (iso: string): Date => new Date(`${iso}T00:00:00.000+05:30`);
/** An instant at IST wall-clock `HH:mm` on an IST calendar day. */
const ist = (iso: string, hhmm: string): Date => new Date(`${iso}T${hhmm}:00.000+05:30`);
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

interface Actor {
  token: string;
  employee: IEmployee;
}

let app: Express;

async function actor(role: RoleSlug, fields: Record<string, unknown> = {}): Promise<Actor> {
  const { user, token } = await createUser({ roleSlug: role });
  const employee = await createEmployeeFor(user, fields);
  return { token, employee };
}

/** A worked day: in at `inAt`, out at `outAt` (IST). */
function worked(emp: IEmployee, day: string, inAt: string, outAt: string | null, fields: Record<string, unknown> = {}) {
  return Attendance.create({
    employeeId: emp._id,
    date: label(day),
    checkIn: { time: ist(day, inAt), method: 'manual', location: { lat: 23.0921, lng: 72.5293 } },
    ...(outAt ? { checkOut: { time: ist(day, outAt), method: 'manual' } } : {}),
    status: 'present',
    ...fields,
  });
}

function report(token: string, id: unknown, query = '?from=2026-10-01&to=2026-10-31') {
  return request(app).get(`/api/v1/attendance/employee/${String(id)}/report${query}`).set(auth(token));
}

function summary(token: string, query = '?from=2026-10-01&to=2026-10-31') {
  return request(app).get(`/api/v1/attendance/summary${query}`).set(auth(token));
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(ist('2026-10-14', '20:00'));
  invalidateWeekOffRule();
  app = createApp();
});

afterEach(() => {
  vi.useRealTimers();
});

/**
 * An employee who joined Mon 5 Oct, with one day of every kind up to today:
 *   5 present 8h · 6 late (+20) 7.5h · 7 present but +5 → late, 8h, 0.5 OT ·
 *   8 half day 3h · 9 absent (label at IST midnight) · 10 Sat: no row ·
 *   11 Sun · 12 paid leave · 13 unpaid leave (stamped absent) ·
 *   14 checked in 10:00, still in (10 h so far at 20:00) · 20 public holiday.
 */
async function seededEmployee(fields: Record<string, unknown> = {}) {
  const hr = await actor('hr_manager');
  const emp = (await actor('employee', { joiningDate: label('2026-10-05'), ...fields })).employee;
  const cl = await LeaveType.create({ name: 'Casual Leave', code: 'CL', daysAllowed: 12 });
  const lwp = await LeaveType.create({ name: 'Leave Without Pay', code: 'LWP', daysAllowed: 0, paidLeave: false });
  const paidReq = await LeaveRequest.create({
    employeeId: emp._id,
    leaveTypeId: cl._id,
    startDate: label('2026-10-12'),
    endDate: label('2026-10-12'),
    days: 1,
    reason: 'Family function',
    status: 'approved',
    appliedAt: ist('2026-10-08', '10:42'),
  });
  const unpaidReq = await LeaveRequest.create({
    employeeId: emp._id,
    leaveTypeId: lwp._id,
    // Stored at IST midnight: still 13 Oct.
    startDate: istMidnight('2026-10-13'),
    endDate: istMidnight('2026-10-13'),
    days: 1,
    reason: 'Personal work',
    status: 'approved',
  });
  // Outside the period: not listed.
  await LeaveRequest.create({
    employeeId: emp._id,
    leaveTypeId: cl._id,
    startDate: label('2026-09-28'),
    endDate: label('2026-09-30'),
    days: 3,
    reason: 'Trip',
    status: 'approved',
  });

  await worked(emp, '2026-10-05', '10:00', '18:00', { totalWorkingHours: 8 });
  await worked(emp, '2026-10-06', '10:35', '18:05', { status: 'late', lateBy: 20, totalWorkingHours: 7.5 });
  await worked(emp, '2026-10-07', '10:20', '18:20', { lateBy: 5, totalWorkingHours: 8, overtimeHours: 0.5 });
  await worked(emp, '2026-10-08', '10:00', '13:00', { status: 'half_day', totalWorkingHours: 3 });
  await Attendance.create({ employeeId: emp._id, date: istMidnight('2026-10-09'), status: 'absent', source: 'auto_absent' });
  await Attendance.create({
    employeeId: emp._id,
    date: label('2026-10-12'),
    status: 'on_leave',
    source: 'leave',
    isPaidLeave: true,
    leaveRequestId: paidReq._id,
  });
  await Attendance.create({
    employeeId: emp._id,
    date: label('2026-10-13'),
    status: 'absent',
    source: 'leave',
    isPaidLeave: false,
    leaveRequestId: unpaidReq._id,
  });
  await worked(emp, '2026-10-14', '10:00', null);
  // Neighbours just outside the period, in both stored forms.
  await Attendance.create({ employeeId: emp._id, date: label('2026-09-30'), status: 'absent' });
  await Attendance.create({ employeeId: emp._id, date: istMidnight('2026-11-01'), status: 'absent' });
  await Holiday.create({ name: 'Dussehra', date: istMidnight('2026-10-20'), type: 'public' });
  await Holiday.create({ name: 'Optional day', date: label('2026-10-15'), type: 'optional' });
  return { hr, emp };
}

describe('GET /attendance/employee/:id/report', () => {
  it('lists every day of the period with what it was', async () => {
    const { hr, emp } = await seededEmployee();
    const res = await report(hr.token, emp._id);
    expect(res.status).toBe(200);
    const { days, period } = res.body.data as {
      days: { date: string; weekday: number; status: string; holidayName?: string; record: Record<string, unknown> | null }[];
      period: { from: string; to: string };
    };
    expect(period).toEqual({ from: '2026-10-01', to: '2026-10-31' });
    expect(days).toHaveLength(31);
    expect(days[0]!.date).toBe('2026-10-01');
    expect(days[30]!.date).toBe('2026-10-31');
    const status = Object.fromEntries(days.map((d) => [d.date.slice(8), d.status]));
    expect(status).toMatchObject({
      '01': 'before_joining',
      '04': 'before_joining',
      '05': 'present',
      '06': 'late',
      '07': 'late',
      '08': 'half_day',
      '09': 'absent',
      '10': 'no_record',
      '11': 'weekend',
      '12': 'paid_leave',
      '13': 'unpaid_leave',
      '14': 'present',
      '15': 'upcoming',
      '18': 'weekend',
      '20': 'holiday',
      '24': 'weekend',
      '31': 'upcoming',
    });
    const day = (dd: string) => days.find((d) => d.date === `2026-10-${dd}`)!;
    expect(day('20').holidayName).toBe('Dussehra');
    expect(day('11').weekday).toBe(0);
    // Today's open day reports the hours so far.
    expect(day('14').record).toMatchObject({ totalWorkingHours: 10 });
    expect(day('05').record).toMatchObject({ checkInArea: null });
    expect(day('10').record).toBeNull();
  });

  it('totals the period', async () => {
    const { hr, emp } = await seededEmployee();
    const res = await report(hr.token, emp._id);
    expect(res.status).toBe(200);
    expect(res.body.data.summary).toEqual({
      calendarDays: 31,
      // 5–31 Oct is 27 days, less Sundays 11/18/25, the 4th Saturday and the holiday.
      workingDays: 22,
      // 5–14 Oct less Sunday the 11th.
      workingDaysToDate: 9,
      present: 2,
      late: 2,
      halfDay: 1,
      absent: 1,
      paidLeave: 1,
      unpaidLeave: 1,
      holidays: 1,
      weekOffs: 4,
      noRecord: 1,
      workedDays: 5,
      totalHours: 36.5,
      avgHoursPerWorkedDay: 7.3,
      lateCount: 2,
      lateMinutes: 25,
      earlyLeaveCount: 0,
      earlyLeaveMinutes: 0,
      overtimeHours: 0.5,
    });
  });

  it('lists the leave requests that touch the period, paid or not, with when they were applied', async () => {
    const { hr, emp } = await seededEmployee();
    const res = await report(hr.token, emp._id);
    const leaves = res.body.data.leaves as { leaveType: { code: string }; paid: boolean; appliedAt: string }[];
    expect(leaves.map((l) => [l.leaveType.code, l.paid])).toEqual([
      ['CL', true],
      ['LWP', false],
    ]);
    expect(leaves[0]!.appliedAt).toBe(ist('2026-10-08', '10:42').toISOString());
  });

  it('describes the employee for the report header', async () => {
    const dept = await Department.create({ name: 'Sales', code: 'SAL' });
    const { hr, emp } = await seededEmployee({ department: dept._id, isFieldStaff: true });
    const res = await report(hr.token, emp._id);
    expect(res.body.data.employee).toMatchObject({
      _id: String(emp._id),
      employeeId: emp.employeeId,
      firstName: emp.firstName,
      department: { name: 'Sales' },
      isFieldStaff: true,
    });
    expect(new Date(res.body.data.employee.joiningDate).toISOString()).toBe(label('2026-10-05').toISOString());
  });

  it('marks days after the exit date as such', async () => {
    const { hr, emp } = await seededEmployee({ exitDate: label('2026-10-14'), status: 'resigned' });
    const res = await report(hr.token, emp._id);
    const days = res.body.data.days as { date: string; status: string }[];
    expect(days.find((d) => d.date === '2026-10-15')!.status).toBe('after_exit');
    // Holidays and week offs after the exit are outside the employment too.
    expect(days.find((d) => d.date === '2026-10-20')!.status).toBe('after_exit');
    expect(res.body.data.summary.workingDays).toBe(9);
  });

  it('HR reads anybody; a manager their reports; an employee only themselves', async () => {
    const hr = await actor('hr_manager');
    const manager = await actor('manager');
    const report1 = await actor('employee', { reportingManager: manager.employee._id });
    const other = await actor('employee');

    expect((await report(hr.token, other.employee._id)).status).toBe(200);
    expect((await report(manager.token, report1.employee._id)).status).toBe(200);
    expect((await report(manager.token, manager.employee._id)).status).toBe(200);
    const notMine = await report(manager.token, other.employee._id);
    expect(notMine.status).toBe(403);
    expect(notMine.body.error.code).toBe('NOT_YOUR_REPORT');
    expect((await report(report1.token, report1.employee._id)).status).toBe(200);
    expect((await report(report1.token, other.employee._id)).status).toBe(403);
  });

  it('rejects a malformed id, an unknown employee and a bad period', async () => {
    const hr = await actor('hr_manager');
    expect((await report(hr.token, 'nope')).status).toBe(400);
    expect((await report(hr.token, new Types.ObjectId())).status).toBe(404);
    expect((await report(hr.token, hr.employee._id, '?from=2026-10-31&to=2026-10-01')).status).toBe(400);
    expect((await report(hr.token, hr.employee._id, '?from=2025-01-01&to=2026-10-31')).status).toBe(400);
    expect((await report(hr.token, hr.employee._id, '?from=2026-10-01')).status).toBe(400);
  });
});

describe('GET /attendance/summary', () => {
  type Row = { employee: { _id: string }; summary: Record<string, number> };

  it("gives each employee the same totals as their own report", async () => {
    const { hr, emp } = await seededEmployee();
    const res = await summary(hr.token);
    expect(res.status).toBe(200);
    const row = (res.body.data.rows as Row[]).find((r) => r.employee._id === String(emp._id))!;
    const own = await report(hr.token, emp._id);
    expect(row.summary).toEqual(own.body.data.summary);
    expect(res.body.data.totals.present).toBeGreaterThanOrEqual(2);
  });

  it('is scoped like the records list and narrowed by department', async () => {
    const dept = await Department.create({ name: 'Ops', code: 'OPS' });
    const hr = await actor('hr_manager');
    const manager = await actor('manager');
    const mine = await actor('employee', { reportingManager: manager.employee._id, department: dept._id });
    const other = await actor('employee');
    await worked(other.employee, '2026-10-05', '10:00', '18:00', { totalWorkingHours: 8 });

    const ids = (body: { data: { rows: Row[] } }) => body.data.rows.map((r) => r.employee._id).sort();

    const forManager = await summary(manager.token);
    expect(forManager.status).toBe(200);
    expect(ids(forManager.body)).toEqual([String(manager.employee._id), String(mine.employee._id)].sort());

    const forHr = await summary(hr.token);
    expect(ids(forHr.body)).toEqual(
      expect.arrayContaining([String(manager.employee._id), String(mine.employee._id), String(other.employee._id)]),
    );
    const byDept = await summary(hr.token, `?from=2026-10-01&to=2026-10-31&departmentId=${String(dept._id)}`);
    expect(ids(byDept.body)).toEqual([String(mine.employee._id)]);

    expect((await summary(mine.token)).status).toBe(403);
  });

  it('leaves out a former employee with nothing in the period, keeps one who left during it', async () => {
    const hr = await actor('hr_manager');
    const goneLongAgo = await Employee.create({
      firstName: 'Gone',
      lastName: 'Before',
      email: `gone.${new Types.ObjectId().toHexString()}@test.local`,
      joiningDate: label('2024-01-15'),
      status: 'resigned',
      exitDate: label('2026-08-31'),
    });
    const leftInOctober = await Employee.create({
      firstName: 'Left',
      lastName: 'During',
      email: `left.${new Types.ObjectId().toHexString()}@test.local`,
      joiningDate: label('2024-01-15'),
      status: 'resigned',
      exitDate: label('2026-10-09'),
    });
    const res = await summary(hr.token);
    const ids = (res.body.data.rows as Row[]).map((r) => r.employee._id);
    expect(ids).not.toContain(String(goneLongAgo._id));
    expect(ids).toContain(String(leftInOctober._id));
    const left = (res.body.data.rows as Row[]).find((r) => r.employee._id === String(leftInOctober._id))!;
    // 1–9 Oct: 9 days less Sunday the 4th.
    expect(left.summary.workingDays).toBe(8);
    expect(left.summary.noRecord).toBe(8);
  });
});
