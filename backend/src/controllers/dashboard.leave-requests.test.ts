/**
 * The dashboard's leave-request card (`GET /dashboard/leave-requests`): when
 * each request was submitted, pending ones first, scoped like the leave
 * request list, never the caller's own. And the applied time on the
 * "On leave" list (`GET /dashboard/upcoming`).
 *
 * The clock is pinned to Wed 14 Oct 2026, 12:00 IST.
 */
import request from 'supertest';
import type { Express } from 'express';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { Types } from 'mongoose';
import { createApp } from '../app.js';
import { createUser, createEmployeeFor, type RoleSlug } from '../test/factories.js';
import { LeaveRequest, type LeaveStatus } from '../models/leave-request.model.js';
import { LeaveType } from '../models/leave-type.model.js';
import type { IEmployee } from '../models/employee.model.js';

const NOW = new Date('2026-10-14T06:30:00.000Z');
const ist = (iso: string, hhmm: string): Date => new Date(`${iso}T${hhmm}:00.000+05:30`);
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

let app: Express;
let leaveTypeId: Types.ObjectId;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  app = createApp();
  leaveTypeId = (await LeaveType.create({ name: 'Casual Leave', code: 'CL', daysAllowed: 12 }))._id as Types.ObjectId;
});

afterEach(() => {
  vi.useRealTimers();
});

async function actor(role: RoleSlug, fields: Record<string, unknown> = {}) {
  const { user, token } = await createUser({ roleSlug: role });
  return { token, employee: await createEmployeeFor(user, fields) };
}

function leave(emp: IEmployee, status: LeaveStatus, appliedAt: Date, fields: Record<string, unknown> = {}) {
  return LeaveRequest.create({
    employeeId: emp._id,
    leaveTypeId,
    startDate: new Date('2026-10-20T00:00:00.000Z'),
    endDate: new Date('2026-10-21T00:00:00.000Z'),
    days: 2,
    reason: 'Family function',
    status,
    appliedAt,
    ...fields,
  });
}

const list = (token: string, query = '') =>
  request(app).get(`/api/v1/dashboard/leave-requests${query}`).set(auth(token));

describe('GET /dashboard/leave-requests', () => {
  it("lists a manager's reports' requests — pending first, newest first — with when they were applied", async () => {
    const manager = await actor('manager');
    const a = await actor('employee', { reportingManager: manager.employee._id });
    const b = await actor('employee', { reportingManager: manager.employee._id });
    const stranger = await actor('employee');

    const decided = await leave(a.employee, 'approved', ist('2026-10-01', '09:00'), { approvedAt: ist('2026-10-02', '11:00') });
    const olderPending = await leave(a.employee, 'pending', ist('2026-10-12', '10:42'));
    const newerPending = await leave(b.employee, 'pending', ist('2026-10-13', '16:05'));
    await leave(stranger.employee, 'pending', ist('2026-10-13', '17:00'));
    await leave(manager.employee, 'pending', ist('2026-10-13', '18:00'));

    const res = await list(manager.token);
    expect(res.status).toBe(200);
    expect(res.body.data.pendingCount).toBe(2);
    const items = res.body.data.items as { _id: string; status: string; appliedAt: string; decidedAt?: string; employee: { _id: string } }[];
    expect(items.map((i) => i._id)).toEqual([String(newerPending._id), String(olderPending._id), String(decided._id)]);
    expect(items[1]!.appliedAt).toBe(ist('2026-10-12', '10:42').toISOString());
    expect(items[1]!.decidedAt).toBeUndefined();
    expect(items[2]!.decidedAt).toBe(ist('2026-10-02', '11:00').toISOString());
  });

  it('HR sees everybody but themselves; the limit caps the list', async () => {
    const hr = await actor('hr_manager');
    const x = await actor('employee');
    const y = await actor('employee');
    await leave(x.employee, 'pending', ist('2026-10-10', '09:00'));
    await leave(y.employee, 'rejected', ist('2026-10-09', '09:00'));
    await leave(hr.employee, 'pending', ist('2026-10-11', '09:00'));

    const all = await list(hr.token);
    expect(all.body.data.pendingCount).toBe(1);
    expect(all.body.data.items).toHaveLength(2);
    const one = await list(hr.token, '?limit=1');
    expect(one.body.data.items).toHaveLength(1);
    expect(one.body.data.items[0].status).toBe('pending');
  });

  it('falls back to createdAt for a request with no appliedAt', async () => {
    const hr = await actor('hr_manager');
    const x = await actor('employee');
    const doc = await leave(x.employee, 'pending', NOW);
    await LeaveRequest.collection.updateOne({ _id: doc._id }, { $unset: { appliedAt: 1 } });
    const res = await list(hr.token);
    expect(res.body.data.items[0].appliedAt).toBe(new Date(doc.createdAt).toISOString());
  });

  it('is for approvers only', async () => {
    const emp = await actor('employee');
    expect((await list(emp.token)).status).toBe(403);
  });
});

describe('GET /dashboard/upcoming', () => {
  it('carries when each leave on the list was applied', async () => {
    const emp = await actor('employee');
    await leave(emp.employee, 'approved', ist('2026-10-05', '14:20'));
    const res = await request(app).get('/api/v1/dashboard/upcoming').set(auth(emp.token));
    expect(res.status).toBe(200);
    expect(res.body.data.leaves[0].appliedAt).toBe(ist('2026-10-05', '14:20').toISOString());
  });
});
