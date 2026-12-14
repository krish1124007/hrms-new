/**
 * Leave lifecycle end to end: apply → approve/reject → cancel/delete, through
 * the real routes.
 *
 * Approving leave writes the attendance rows payroll reads (paid → on_leave,
 * unpaid → absent, half day → half_day), charges the balance atomically, and
 * cancelling gives both back. Applications are checked against the leave
 * type's rules and against balance already promised to pending requests.
 * The reporting manager hears about applications; the employee hears about
 * decisions (in-app and by e-mail).
 *
 * The clock is pinned to Wed 14 Oct 2026, 12:00 IST. October 2026 under the
 * default week-off rule (Sunday + 4th Saturday):
 *   Mon 12 · Tue 13 · Wed 14 (today) · Thu 15 · Fri 16 · Sat 17 · Sun 18
 *   Mon 19 · Tue 20 · Wed 21 · Thu 22 · Fri 23 · Sat 24 (4th Sat, off) · Sun 25
 *   Mon 26 · Tue 27
 */
import request from 'supertest';
import type { Express } from 'express';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createApp } from '../app.js';
import { createUser, createEmployeeFor } from '../test/factories.js';
import { sendMail } from '../services/email.service.js';
import { invalidateWeekOffRule } from '../services/week-off.service.js';
import { logger } from '../config/logger.js';
import { Attendance } from '../models/attendance.model.js';
import { Employee, type IEmployee } from '../models/employee.model.js';
import { Holiday } from '../models/holiday.model.js';
import { LeaveBalance } from '../models/leave-balance.model.js';
import { LeaveRequest } from '../models/leave-request.model.js';
import { LeaveType, type ILeaveType } from '../models/leave-type.model.js';
import { Notification } from '../models/notification.model.js';
import { Shift } from '../models/shift.model.js';
import type { IUser } from '../models/user.model.js';

vi.mock('../services/email.service.js', () => ({
  sendMail: vi.fn(async () => true),
}));

const NOW = new Date('2026-10-14T06:30:00.000Z');
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const label = (iso: string): Date => new Date(`${iso}T00:00:00.000Z`);
const isoDay = (d: Date): string => d.toISOString().slice(0, 10);

interface Actor {
  user: IUser;
  token: string;
  employee: IEmployee;
}

async function actor(roleSlug: string, fields: Record<string, unknown> = {}): Promise<Actor> {
  const { user, token } = await createUser({ roleSlug });
  const created = await createEmployeeFor(user);
  const employee = Object.keys(fields).length
    ? (await Employee.findByIdAndUpdate(created._id, { $set: fields }, { new: true }).exec())!
    : created;
  return { user, token, employee };
}

let app: Express;
let hr: Actor;
let manager: Actor;
let emp: Actor;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  invalidateWeekOffRule();
  app = createApp();
  hr = await actor('hr_manager');
  manager = await actor('manager');
  emp = await actor('employee', {
    reportingManager: manager.employee._id,
    gender: 'male',
    confirmationDate: new Date('2025-01-01'),
  });
});

afterEach(() => {
  vi.useRealTimers();
});

async function leaveType(fields: Partial<Record<keyof ILeaveType, unknown>> = {}): Promise<ILeaveType> {
  return LeaveType.create({ name: 'Casual Leave', code: 'CL', daysAllowed: 12, ...fields });
}

function apply(who: Actor, body: Record<string, unknown>) {
  return request(app)
    .post('/api/v1/leaves/requests')
    .set(auth(who.token))
    .send({ reason: 'Family function', ...body });
}

function approve(id: string, who: Actor = hr) {
  return request(app).patch(`/api/v1/leaves/requests/${id}/approve`).set(auth(who.token));
}

async function appliedAndApproved(type: ILeaveType, startDate: string, endDate: string, extra: Record<string, unknown> = {}) {
  const applied = await apply(emp, { leaveTypeId: String(type._id), startDate, endDate, ...extra });
  expect(applied.status).toBe(201);
  const approved = await approve(applied.body.data._id);
  expect(approved.status).toBe(200);
  return applied.body.data._id as string;
}

async function rowsOf(who: Actor) {
  return Attendance.find({ employeeId: who.employee._id }).sort({ date: 1 }).lean().exec();
}

async function usedOf(type: ILeaveType, year = 2026): Promise<number | undefined> {
  const bal = await LeaveBalance.findOne({ employeeId: emp.employee._id, leaveTypeId: type._id, year }).lean().exec();
  return bal?.used;
}

describe('approval stamps attendance', () => {
  it('approving a 3-working-day paid leave writes 3 on_leave rows and charges 3 days', async () => {
    const type = await leaveType();
    const applied = await apply(emp, { leaveTypeId: String(type._id), startDate: '2026-10-23', endDate: '2026-10-27' });
    expect(applied.status).toBe(201);
    expect(applied.body.data.days).toBe(3);

    const res = await approve(applied.body.data._id);

    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('approved');
    const rows = await rowsOf(emp);
    expect(rows.map((r) => isoDay(r.date))).toEqual(['2026-10-23', '2026-10-26', '2026-10-27']);
    for (const row of rows) {
      expect(row.status).toBe('on_leave');
      expect(row.isPaidLeave).toBe(true);
      expect(row.source).toBe('leave');
      expect(String(row.leaveRequestId)).toBe(applied.body.data._id);
    }
    expect(await usedOf(type)).toBe(3);
  });

  it('an unpaid leave type writes absent rows with isPaidLeave false', async () => {
    const type = await leaveType({ name: 'Leave Without Pay', code: 'LWP', daysAllowed: 0, paidLeave: false });

    await appliedAndApproved(type, '2026-10-23', '2026-10-27');

    const rows = await rowsOf(emp);
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row.status).toBe('absent');
      expect(row.isPaidLeave).toBe(false);
      expect(row.source).toBe('leave');
    }
  });

  it('a half-day leave writes one half_day row', async () => {
    const type = await leaveType();

    await appliedAndApproved(type, '2026-10-19', '2026-10-19', { isHalfDay: true, halfDayType: 'first_half' });

    const rows = await rowsOf(emp);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe('half_day');
    expect(isoDay(rows[0]!.date)).toBe('2026-10-19');
    expect(await usedOf(type)).toBe(0.5);
  });

  it('a day that already has a punch keeps present; an auto-absent day becomes leave', async () => {
    const type = await leaveType();
    await Attendance.create({
      employeeId: emp.employee._id,
      date: label('2026-10-12'),
      checkIn: { time: new Date('2026-10-12T04:00:00.000Z'), method: 'manual' },
      status: 'present',
    });
    await Attendance.create({ employeeId: emp.employee._id, date: label('2026-10-13'), status: 'absent', source: 'auto_absent' });

    const id = await appliedAndApproved(type, '2026-10-12', '2026-10-13');

    const [mon, tue] = await rowsOf(emp);
    expect(mon!.status).toBe('present');
    expect(String(mon!.leaveRequestId)).toBe(id);
    expect(tue!.status).toBe('on_leave');
    expect(tue!.source).toBe('leave');
  });
});

describe('working days follow the default shift', () => {
  it('an employee without a shift on a Mon–Fri default shift: a leave over a weekend charges 5 days, not 6', async () => {
    await Shift.create({
      name: 'Default Mon-Fri',
      startTime: '09:30',
      endTime: '18:30',
      workDays: [1, 2, 3, 4, 5],
      isDefault: true,
    });
    const type = await leaveType();
    // Tue 27 · Wed 28 · Thu 29 · Fri 30 · Sat 31 (5th Sat: company working day, off this shift) · Sun 1 · Mon 2.
    const applied = await apply(emp, { leaveTypeId: String(type._id), startDate: '2026-10-27', endDate: '2026-11-02' });
    expect(applied.status).toBe(201);
    expect(applied.body.data.days).toBe(5);

    expect((await approve(applied.body.data._id)).status).toBe(200);

    const rows = await rowsOf(emp);
    expect(rows.map((r) => isoDay(r.date))).toEqual(['2026-10-27', '2026-10-28', '2026-10-29', '2026-10-30', '2026-11-02']);
    expect(await usedOf(type)).toBe(5);
  });
});

describe('balances', () => {
  it('cancelling an approved leave removes the stamped rows and restores used', async () => {
    const type = await leaveType();
    const id = await appliedAndApproved(type, '2026-10-23', '2026-10-27');
    expect(await rowsOf(emp)).toHaveLength(3);
    expect(await usedOf(type)).toBe(3);

    const res = await request(app).patch(`/api/v1/leaves/requests/${id}/cancel`).set(auth(emp.token));

    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('cancelled');
    expect(await rowsOf(emp)).toHaveLength(0);
    expect(await usedOf(type)).toBe(0);
  });

  it('deleting an approved leave also removes its rows and restores used', async () => {
    const type = await leaveType();
    const id = await appliedAndApproved(type, '2026-10-23', '2026-10-27');
    expect(await rowsOf(emp)).toHaveLength(3);

    const res = await request(app).delete(`/api/v1/leaves/requests/${id}`).set(auth(hr.token));

    expect(res.status).toBe(200);
    expect(await rowsOf(emp)).toHaveLength(0);
    expect(await usedOf(type)).toBe(0);
  });

  it('pending requests count against the balance: the second apply that would overdraw it → 400', async () => {
    const type = await leaveType({ daysAllowed: 4 });
    const first = await apply(emp, { leaveTypeId: String(type._id), startDate: '2026-10-19', endDate: '2026-10-21' });
    expect(first.status).toBe(201);

    const second = await apply(emp, { leaveTypeId: String(type._id), startDate: '2026-10-22', endDate: '2026-10-23' });

    expect(second.status).toBe(400);
    expect(second.body.error.message).toMatch(/available: 1/);
    expect(await LeaveRequest.countDocuments({ employeeId: emp.employee._id })).toBe(1);
  });

  it('approve re-checks the balance atomically: consumed meanwhile → 400 INSUFFICIENT_BALANCE, used unchanged', async () => {
    const type = await leaveType({ daysAllowed: 4 });
    const applied = await apply(emp, { leaveTypeId: String(type._id), startDate: '2026-10-19', endDate: '2026-10-21' });
    expect(applied.status).toBe(201);
    // Meanwhile two days are consumed elsewhere (another approval, an adjustment).
    await LeaveBalance.updateOne({ employeeId: emp.employee._id, leaveTypeId: type._id, year: 2026 }, { $set: { used: 2 } });

    const res = await approve(applied.body.data._id);

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INSUFFICIENT_BALANCE');
    expect(await usedOf(type)).toBe(2);
    expect((await LeaveRequest.findById(applied.body.data._id).lean())!.status).toBe('pending');
    expect(await rowsOf(emp)).toHaveLength(0);
  });

  it('approving the same request twice charges it once', async () => {
    const type = await leaveType();
    const id = await appliedAndApproved(type, '2026-10-19', '2026-10-21');

    const again = await approve(id);

    expect(again.status).toBe(400);
    expect(await usedOf(type)).toBe(3);
    expect(await rowsOf(emp)).toHaveLength(3);
  });
});

describe('leave type rules', () => {
  it("a female-only leave type applied by a male employee → 400 (a female employee may)", async () => {
    const type = await leaveType({ name: 'Maternity Leave', code: 'ML', daysAllowed: 180, applicableGender: 'female' });

    const res = await apply(emp, { leaveTypeId: String(type._id), startDate: '2026-10-19', endDate: '2026-10-19' });
    expect(res.status).toBe(400);

    await Employee.updateOne({ _id: emp.employee._id }, { $set: { gender: 'female' } });
    const ok = await apply(emp, { leaveTypeId: String(type._id), startDate: '2026-10-19', endDate: '2026-10-19' });
    expect(ok.status).toBe(201);
  });

  it('during probation every paid type is refused, whatever probationAllowed says → 400 PROBATION_UNPAID_ONLY', async () => {
    await Employee.updateOne({ _id: emp.employee._id }, { $set: { confirmationDate: new Date('2026-12-01') } });
    const closed = await leaveType({ probationAllowed: false });
    const open = await leaveType({ code: 'SL', name: 'Sick Leave', probationAllowed: true });

    for (const type of [closed, open]) {
      // eslint-disable-next-line no-await-in-loop
      const res = await apply(emp, { leaveTypeId: String(type._id), startDate: '2026-10-19', endDate: '2026-10-19' });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('PROBATION_UNPAID_ONLY');
      expect(res.body.error.message).toMatch(/On probation until 1 Dec 2026/);
      expect(res.body.error.message).toMatch(/Unpaid Leave/);
    }
  });

  it('is judged on the first day of the leave: paid leave starting on the day probation ends is allowed', async () => {
    await Employee.updateOne({ _id: emp.employee._id }, { $set: { confirmationDate: new Date('2026-10-19') } });
    const type = await leaveType();

    const before = await apply(emp, { leaveTypeId: String(type._id), startDate: '2026-10-16', endDate: '2026-10-16' });
    const onTheDay = await apply(emp, { leaveTypeId: String(type._id), startDate: '2026-10-19', endDate: '2026-10-19' });

    expect(before.status).toBe(400);
    expect(onTheDay.status).toBe(201);
  });

  it('leave types still default to probationAllowed: true (kept for old clients; the probation rule overrides it)', async () => {
    const byModel = await leaveType();
    const viaApi = await request(app)
      .post('/api/v1/leaves/types')
      .set(auth(hr.token))
      .send({ name: 'Sick Leave', code: 'SL', daysAllowed: 6 });
    expect(viaApi.status).toBe(201);
    expect(byModel.probationAllowed).toBe(true);
    expect(viaApi.body.data.probationAllowed).toBe(true);
  });

  it('an unpaid leave type is exempt from the probation rule, even with probationAllowed: false', async () => {
    await Employee.updateOne({ _id: emp.employee._id }, { $set: { confirmationDate: new Date('2026-12-01') } });
    const lwp = await leaveType({ name: 'Leave Without Pay', code: 'LWP', daysAllowed: 0, paidLeave: false, probationAllowed: false });

    const res = await apply(emp, { leaveTypeId: String(lwp._id), startDate: '2026-10-19', endDate: '2026-10-19' });

    expect(res.status).toBe(201);
  });

  it('attachmentRequired without attachments → 400; with one → 201', async () => {
    const type = await leaveType({ name: 'Sick Leave', code: 'SL', attachmentRequired: true });

    const res = await apply(emp, { leaveTypeId: String(type._id), startDate: '2026-10-19', endDate: '2026-10-19' });
    expect(res.status).toBe(400);

    const ok = await apply(emp, {
      leaveTypeId: String(type._id),
      startDate: '2026-10-19',
      endDate: '2026-10-19',
      attachments: [{ name: 'certificate.pdf', fileUrl: 'https://files.test.local/certificate.pdf' }],
    });
    expect(ok.status).toBe(201);
  });

  it('an inactive leave type → 400', async () => {
    const type = await leaveType({ isActive: false });

    const res = await apply(emp, { leaveTypeId: String(type._id), startDate: '2026-10-19', endDate: '2026-10-19' });

    expect(res.status).toBe(400);
    expect(await LeaveRequest.countDocuments()).toBe(0);
  });

  it('halfDayAllowed: false with isHalfDay → 400', async () => {
    const type = await leaveType({ halfDayAllowed: false });

    const res = await apply(emp, {
      leaveTypeId: String(type._id),
      startDate: '2026-10-19',
      endDate: '2026-10-19',
      isHalfDay: true,
    });

    expect(res.status).toBe(400);
  });

  it('a request spanning December → January → 400 "apply separately per year"', async () => {
    const type = await leaveType();

    const res = await apply(emp, { leaveTypeId: String(type._id), startDate: '2026-12-31', endDate: '2027-01-01' });

    expect(res.status).toBe(400);
    expect(res.body.error.message).toBe('Leave spanning two years must be applied separately per year');
  });
});

describe('cancel policy', () => {
  it('self-cancel of an approved leave that started yesterday → 403; HR cancel of the same needs a reason → 200', async () => {
    const type = await leaveType();
    const id = await appliedAndApproved(type, '2026-10-13', '2026-10-15');
    expect(await usedOf(type)).toBe(3);

    const self = await request(app).patch(`/api/v1/leaves/requests/${id}/cancel`).set(auth(emp.token));
    expect(self.status).toBe(403);
    expect((await LeaveRequest.findById(id).lean())!.status).toBe('approved');

    const noReason = await request(app).patch(`/api/v1/leaves/requests/${id}/cancel`).set(auth(hr.token));
    expect(noReason.status).toBe(400);

    const res = await request(app)
      .patch(`/api/v1/leaves/requests/${id}/cancel`)
      .set(auth(hr.token))
      .send({ reason: 'Employee was at work' });

    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('cancelled');
    expect(res.body.data.cancelReason).toBe('Employee was at work');
    expect(await usedOf(type)).toBe(0);
    expect((await Attendance.countDocuments({ leaveRequestId: id }))).toBe(0);
  });

  it('a pending request can still be withdrawn by its owner after its start date', async () => {
    const type = await leaveType();
    const applied = await apply(emp, { leaveTypeId: String(type._id), startDate: '2026-10-13', endDate: '2026-10-13' });
    expect(applied.status).toBe(201);

    const res = await request(app).patch(`/api/v1/leaves/requests/${applied.body.data._id}/cancel`).set(auth(emp.token));

    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('cancelled');
  });
});

describe('notifications', () => {
  it("on apply, the reporting manager's user is notified", async () => {
    const type = await leaveType();

    const res = await apply(emp, { leaveTypeId: String(type._id), startDate: '2026-10-19', endDate: '2026-10-19' });

    expect(res.status).toBe(201);
    const notes = await Notification.find({ userId: manager.user._id }).lean().exec();
    expect(notes).toHaveLength(1);
    expect(notes[0]!.type).toBe('leave_request');
    expect(notes[0]!.link).toBe('/leaves/requests');
    expect(await Notification.countDocuments({ userId: emp.user._id })).toBe(0);
  });

  it("on approve, the employee's user is notified and e-mailed", async () => {
    const type = await leaveType();

    await appliedAndApproved(type, '2026-10-19', '2026-10-19');

    const notes = await Notification.find({ userId: emp.user._id }).lean().exec();
    expect(notes).toHaveLength(1);
    expect(notes[0]!.link).toBe('/leaves');
    expect(notes[0]!.message).toMatch(/approved/);
    const mails = vi.mocked(sendMail).mock.calls.map(([m]) => m);
    expect(mails).toHaveLength(1);
    expect(mails[0]!.to).toBe(emp.user.email);
    expect(mails[0]!.subject).toMatch(/approved/i);
  });

  it("on reject, the employee's user is notified and e-mailed", async () => {
    const type = await leaveType();
    const applied = await apply(emp, { leaveTypeId: String(type._id), startDate: '2026-10-19', endDate: '2026-10-19' });

    const res = await request(app)
      .patch(`/api/v1/leaves/requests/${applied.body.data._id}/reject`)
      .set(auth(hr.token))
      .send({ reason: 'Quarter-end close' });

    expect(res.status).toBe(200);
    const notes = await Notification.find({ userId: emp.user._id }).lean().exec();
    expect(notes).toHaveLength(1);
    expect(notes[0]!.message).toMatch(/rejected/);
    const mails = vi.mocked(sendMail).mock.calls.map(([m]) => m);
    expect(mails).toHaveLength(1);
    expect(mails[0]!.to).toBe(emp.user.email);
    expect(mails[0]!.html).toContain('Quarter-end close');
  });
});

/**
 * Hold the first two `LeaveRequest.findById().exec()` reads until both have
 * returned, so two racing requests have both read the request before either
 * writes — the race is forced, not hoped for.
 */
function holdLeaveReads(count = 2): void {
  const original = LeaveRequest.findById.bind(LeaveRequest) as unknown as (
    ...args: unknown[]
  ) => { exec: () => Promise<unknown> };
  let held = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.spyOn(LeaveRequest, 'findById').mockImplementation(((...args: unknown[]) => {
    const query = original(...args);
    const exec = query.exec.bind(query);
    query.exec = async () => {
      const doc = await exec();
      if (held < count) {
        held += 1;
        if (held === count) release();
        await gate;
      }
      return doc;
    };
    return query;
  }) as never);
}

describe('races and partial failures', () => {
  async function pending(type: ILeaveType, startDate: string, endDate: string, days: number) {
    return LeaveRequest.create({
      employeeId: emp.employee._id,
      leaveTypeId: type._id,
      startDate: new Date(startDate),
      endDate: new Date(endDate),
      days,
      reason: 'Family function',
      status: 'pending',
    });
  }

  it('two concurrent approvals that together overdraw the balance: exactly one wins', async () => {
    const type = await leaveType({ daysAllowed: 3 });
    await LeaveBalance.create({ employeeId: emp.employee._id, leaveTypeId: type._id, year: 2026, allocated: 3 });
    const a = await pending(type, '2026-10-19', '2026-10-20', 2);
    const b = await pending(type, '2026-10-21', '2026-10-22', 2);

    const [resA, resB] = await Promise.all([approve(String(a._id)), approve(String(b._id))]);

    expect([resA.status, resB.status].sort()).toEqual([200, 400]);
    const [winner, loser] = resA.status === 200 ? [a, b] : [b, a];
    expect((resA.status === 400 ? resA : resB).body.error.code).toBe('INSUFFICIENT_BALANCE');
    expect(await usedOf(type)).toBe(2);
    expect(await Attendance.countDocuments({ leaveRequestId: winner._id })).toBe(2);
    expect(await Attendance.countDocuments({ leaveRequestId: loser._id })).toBe(0);
    expect((await LeaveRequest.findById(loser._id).lean())!.status).toBe('pending');
  });

  it('two concurrent deletes of an approved leave refund it once', async () => {
    const type = await leaveType();
    const id = await appliedAndApproved(type, '2026-10-23', '2026-10-27');
    const other = await appliedAndApproved(type, '2026-10-19', '2026-10-20');
    expect(await usedOf(type)).toBe(5);

    const results = await Promise.all([
      request(app).delete(`/api/v1/leaves/requests/${id}`).set(auth(hr.token)),
      request(app).delete(`/api/v1/leaves/requests/${id}`).set(auth(hr.token)),
    ]);

    const statuses = results.map((r) => r.status).sort();
    expect(statuses[0]).toBe(200);
    // The loser either finds it gone (404) or decided meanwhile (409).
    expect([404, 409]).toContain(statuses[1]);
    expect(await usedOf(type)).toBe(2);
    expect(await Attendance.countDocuments({ leaveRequestId: id })).toBe(0);
    expect(await Attendance.countDocuments({ leaveRequestId: other })).toBe(2);
  });

  it('an approve and a reject that both read the pending request: one 200, one 409 DECIDED_MEANWHILE, balance consistent', async () => {
    const type = await leaveType();
    const applied = await apply(emp, { leaveTypeId: String(type._id), startDate: '2026-10-23', endDate: '2026-10-27' });
    const id = applied.body.data._id as string;
    holdLeaveReads();

    const [a, r] = await Promise.all([
      approve(id),
      request(app).patch(`/api/v1/leaves/requests/${id}/reject`).set(auth(hr.token)).send({ reason: 'Short-staffed' }),
    ]);
    vi.restoreAllMocks();

    expect([a.status, r.status].sort()).toEqual([200, 409]);
    expect((a.status === 409 ? a : r).body.error.code).toBe('DECIDED_MEANWHILE');
    const stored = (await LeaveRequest.findById(id).lean())!;
    if (a.status === 200) {
      expect(stored.status).toBe('approved');
      expect(await usedOf(type)).toBe(3);
    } else {
      expect(stored.status).toBe('rejected');
      expect(await usedOf(type) ?? 0).toBe(0);
      expect(await Attendance.countDocuments({ leaveRequestId: id })).toBe(0);
    }
  });

  it("an approval landing between a delete's read and its write: the delete is 409 and no charged days are stranded", async () => {
    const type = await leaveType();
    const applied = await apply(emp, { leaveTypeId: String(type._id), startDate: '2026-10-23', endDate: '2026-10-27' });
    const id = applied.body.data._id as string;
    const original = LeaveRequest.findById.bind(LeaveRequest) as unknown as (
      ...args: unknown[]
    ) => { exec: () => Promise<unknown> };
    let approval: request.Response | undefined;
    // The delete reads the request (pending); the approval lands; then the delete writes.
    vi.spyOn(LeaveRequest, 'findById').mockImplementationOnce(((...args: unknown[]) => {
      const query = original(...args);
      const exec = query.exec.bind(query);
      query.exec = async () => {
        const doc = await exec();
        approval = await approve(id);
        return doc;
      };
      return query;
    }) as never);

    const deleted = await request(app).delete(`/api/v1/leaves/requests/${id}`).set(auth(hr.token));
    vi.restoreAllMocks();

    expect(approval!.status).toBe(200);
    expect(deleted.status).toBe(409);
    expect(deleted.body.error.code).toBe('DECIDED_MEANWHILE');
    const stored = await LeaveRequest.findById(id).setOptions({ withDeleted: true }).lean();
    expect(stored!.isDeleted).toBe(false);
    expect(stored!.status).toBe('approved');
    expect(await usedOf(type)).toBe(3);
    expect(await Attendance.countDocuments({ leaveRequestId: id })).toBe(3);
  });

  it('a cancel whose release fails leaves the request approved, and a retry completes it', async () => {
    const type = await leaveType();
    const id = await appliedAndApproved(type, '2026-10-23', '2026-10-27');
    const refund = vi
      .spyOn(LeaveBalance, 'updateOne')
      .mockImplementationOnce((() => ({ exec: () => Promise.reject(new Error('db unavailable')) })) as never);
    const logged = vi.spyOn(logger, 'error').mockImplementation(() => undefined);

    try {
      const failed = await request(app).patch(`/api/v1/leaves/requests/${id}/cancel`).set(auth(emp.token));
      expect(failed.status).toBe(500);
      expect((await LeaveRequest.findById(id).lean())!.status).toBe('approved');
      expect(await usedOf(type)).toBe(3);
    } finally {
      refund.mockRestore();
      logged.mockRestore();
    }

    const retry = await request(app).patch(`/api/v1/leaves/requests/${id}/cancel`).set(auth(emp.token));
    expect(retry.status).toBe(200);
    expect(retry.body.data.status).toBe('cancelled');
    expect(await usedOf(type)).toBe(0);
    expect(await Attendance.countDocuments({ employeeId: emp.employee._id })).toBe(0);
  });

  it('a cancel landing while approval is stamping: approve → 409 DECIDED_MEANWHILE and no rows stay tagged to the request', async () => {
    const type = await leaveType();
    const applied = await apply(emp, { leaveTypeId: String(type._id), startDate: '2026-10-23', endDate: '2026-10-27' });
    const id = applied.body.data._id as string;
    const realCreate = Attendance.create.bind(Attendance) as (...args: unknown[]) => Promise<unknown>;
    const create = vi.spyOn(Attendance, 'create').mockImplementationOnce((async (...args: unknown[]) => {
      // The employee withdraws between the approval's claim and its first row.
      await LeaveRequest.updateOne({ _id: id }, { $set: { status: 'cancelled' } });
      return realCreate(...args);
    }) as never);

    try {
      const res = await approve(id);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('DECIDED_MEANWHILE');
    } finally {
      create.mockRestore();
    }
    expect(await Attendance.countDocuments({ leaveRequestId: id })).toBe(0);
    expect(await Attendance.countDocuments({ employeeId: emp.employee._id })).toBe(0);
  });

  it('when stamping fails and so does the rollback, the stamping error is what surfaces; both are logged', async () => {
    const type = await leaveType();
    const applied = await apply(emp, { leaveTypeId: String(type._id), startDate: '2026-10-23', endDate: '2026-10-27' });
    const id = applied.body.data._id as string;
    const create = vi.spyOn(Attendance, 'create').mockRejectedValueOnce(new Error('stamp failed'));
    const revert = vi
      .spyOn(LeaveRequest, 'updateOne')
      .mockImplementationOnce((() => ({ exec: () => Promise.reject(new Error('revert failed')) })) as never);
    const logged = vi.spyOn(logger, 'error').mockImplementation(() => undefined);

    try {
      const res = await approve(id);

      expect(res.status).toBe(500);
      const logs = logged.mock.calls.map(([obj]) => obj as { err?: Error; cause?: Error });
      expect(logs.some((l) => l.err?.message === 'revert failed' && l.cause?.message === 'stamp failed')).toBe(true);
      // The request's own error handler saw the original error, not the rollback's.
      expect(logs.some((l) => l.err?.message === 'stamp failed')).toBe(true);
    } finally {
      create.mockRestore();
      revert.mockRestore();
      logged.mockRestore();
    }
  });

  it('warns (and still approves) when the days stamped differ from the days charged', async () => {
    const type = await leaveType();
    const applied = await apply(emp, { leaveTypeId: String(type._id), startDate: '2026-10-23', endDate: '2026-10-27' });
    // A holiday declared after the application was counted.
    await Holiday.create({ name: 'Declared later', date: new Date('2026-10-26'), type: 'public' });
    const warned = vi.spyOn(logger, 'warn');

    try {
      const res = await approve(applied.body.data._id);

      expect(res.status).toBe(200);
      expect(warned).toHaveBeenCalledWith(
        expect.objectContaining({ requestId: applied.body.data._id, expected: 3, stamped: 2 }),
        expect.any(String),
      );
    } finally {
      warned.mockRestore();
    }
  });
});
