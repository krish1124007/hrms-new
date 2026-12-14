/**
 * Expense claim filters, totals and reports.
 *
 * `GET /expense-claims/requests` narrows by employee, department, category,
 * status and an IST day range (`to` takes in the whole last day) and returns a
 * `summary` of the whole filtered set; a department never widens what the
 * caller may see. `GET /expense-claims/reports` takes the same filters (or the
 * old `?year=`) and adds an employee-wise breakdown. `GET /requests/my` filters
 * by status and dates but only ever over the caller's own claims.
 *
 * Cast: HR; manager M (Ops) with direct report A (Sales); B (Sales) reports
 * to somebody else.
 */
import request from 'supertest';
import type { Express } from 'express';
import { Types } from 'mongoose';
import { describe, it, expect, beforeEach } from 'vitest';
import { createApp } from '../app.js';
import { createUser, createEmployeeFor, type RoleSlug } from '../test/factories.js';
import type { IEmployee } from '../models/employee.model.js';
import { Department, type IDepartment } from '../models/department.model.js';
import { ExpenseCategory, type IExpenseCategory } from '../models/expense-category.model.js';
import { ExpenseClaim } from '../models/expense-claim.model.js';

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

interface Actor {
  token: string;
  employee: IEmployee;
}

async function actor(roleSlug: RoleSlug, overrides: Record<string, unknown> = {}): Promise<Actor> {
  const { user, token } = await createUser({ roleSlug });
  return { token, employee: await createEmployeeFor(user, overrides) };
}

let app: Express;
let hr: Actor;
let M: Actor;
let A: Actor;
let B: Actor;
let sales: IDepartment;
let ops: IDepartment;
let travel: IExpenseCategory;
let food: IExpenseCategory;

beforeEach(async () => {
  app = createApp();
  sales = await Department.create({ name: 'Sales', code: 'SAL' });
  ops = await Department.create({ name: 'Ops', code: 'OPS' });
  travel = await ExpenseCategory.create({ name: 'Travel', code: 'TRV', requiresReceipt: false });
  food = await ExpenseCategory.create({ name: 'Food', code: 'FOOD', requiresReceipt: false });
  hr = await actor('hr_executive');
  M = await actor('manager', { department: ops._id });
  A = await actor('employee', { reportingManager: M.employee._id, department: sales._id });
  B = await actor('employee', { reportingManager: new Types.ObjectId(), department: sales._id });
});

const claim = (owner: Actor, fields: Record<string, unknown> = {}) =>
  ExpenseClaim.create({
    employeeId: owner.employee._id,
    category: travel._id,
    amount: 100,
    // Day labels as the forms store them: UTC midnight of the calendar date.
    date: new Date('2026-03-10'),
    status: 'pending',
    ...fields,
  });

const list = (who: Actor, query: Record<string, string> = {}) =>
  request(app).get('/api/v1/expense-claims/requests').query(query).set(auth(who.token));
const reports = (who: Actor, query: Record<string, string> = {}) =>
  request(app).get('/api/v1/expense-claims/reports').query(query).set(auth(who.token));

const ownerIds = (rows: Array<{ employeeId: { _id: string } | string }>): string[] =>
  rows.map((r) => (typeof r.employeeId === 'object' ? String(r.employeeId._id) : String(r.employeeId))).sort();
const idsOf = (...actors: Actor[]): string[] => actors.map((a) => String(a.employee._id)).sort();

describe('GET /expense-claims/requests filters', () => {
  it('department narrows HR to that department', async () => {
    await Promise.all([claim(M), claim(A), claim(B)]);

    const res = await list(hr, { department: String(sales._id) });

    expect(res.status).toBe(200);
    expect(ownerIds(res.body.data)).toEqual(idsOf(A, B));
  });

  it("a department filter cannot widen a manager's scope", async () => {
    await Promise.all([claim(M), claim(A), claim(B)]);

    // B is in Sales but not M's report: only A comes back.
    const res = await list(M, { department: String(sales._id) });
    expect(res.status).toBe(200);
    expect(ownerIds(res.body.data)).toEqual(idsOf(A));
    expect(res.body.summary.count).toBe(1);

    // Asking for B by id as well still matches nothing.
    const both = await list(M, { department: String(sales._id), employeeId: String(B.employee._id) });
    expect(both.body.data).toEqual([]);
    expect(both.body.summary.count).toBe(0);
  });

  it('an employee asking for a department still gets only their own claims', async () => {
    await Promise.all([claim(A), claim(B)]);

    const res = await list(B, { department: String(sales._id) });

    expect(res.status).toBe(200);
    expect(ownerIds(res.body.data)).toEqual(idsOf(B));
  });

  it('`to` takes in the whole last IST day; `from` starts at its first minute', async () => {
    await claim(A, { date: new Date('2026-03-09') });
    const onTheDay = await claim(A, { date: new Date('2026-03-10') });
    // The same IST day stored at IST midnight, and an instant late that evening.
    const istMidnight = await claim(A, { date: new Date('2026-03-09T18:30:00.000Z') });
    const lateEvening = await claim(A, { date: new Date('2026-03-10T17:00:00.000Z') });
    await claim(A, { date: new Date('2026-03-11') });

    const res = await list(hr, { from: '2026-03-10', to: '2026-03-10' });

    expect(res.status).toBe(200);
    expect(res.body.data.map((c: { _id: string }) => c._id).sort()).toEqual(
      [onTheDay, istMidnight, lateEvening].map((c) => String(c._id)).sort(),
    );
  });

  it('filters by category and status together', async () => {
    await claim(A, { category: food._id, status: 'approved' });
    await claim(A, { category: food._id, status: 'pending' });
    await claim(A, { category: travel._id, status: 'approved' });

    const res = await list(hr, { category: String(food._id), status: 'approved' });

    expect(res.body.data).toHaveLength(1);
    expect(res.body.summary.count).toBe(1);
  });

  it('summary totals the whole filtered set, not just the page', async () => {
    await claim(A, { amount: 1000, status: 'approved', acceptedAmount: 800 });
    await claim(A, { amount: 500, status: 'reimbursed' });
    await claim(B, { amount: 300, status: 'pending' });
    await claim(B, { amount: 200, status: 'rejected' });
    // Zero-amount "no expense" markers are not claims; deleted claims are gone.
    await claim(B, { amount: 0, status: 'approved' });
    const deleted = await claim(B, { amount: 9999 });
    await ExpenseClaim.updateOne({ _id: deleted._id }, { isDeleted: true, deletedAt: new Date() }).setOptions({
      withDeleted: true,
    });

    const res = await list(hr, { limit: '2' });

    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(2);
    expect(res.body.pagination.total).toBe(4);
    expect(res.body.summary).toEqual({
      count: 4,
      totalAmount: 2000,
      // Approved pays the accepted amount: 800 + 500.
      approvedAmount: 1300,
      reimbursedAmount: 500,
      pendingAmount: 300,
      rejectedAmount: 200,
    });
  });

  it('refuses a malformed department or date (400)', async () => {
    expect((await list(hr, { department: 'sales' })).status).toBe(400);
    expect((await list(hr, { to: '2026-02-30' })).status).toBe(400);
  });

  it('ignores blank filters', async () => {
    await claim(A);
    const res = await list(hr, { status: '', department: '', from: '', to: '' });
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
  });
});

describe('GET /expense-claims/requests/my filters', () => {
  it('filters by status and dates, only over the caller\'s own claims', async () => {
    const mine = await claim(A, { status: 'approved', date: new Date('2026-03-10') });
    await claim(A, { status: 'pending', date: new Date('2026-03-10') });
    await claim(A, { status: 'approved', date: new Date('2026-04-01') });
    await claim(B, { status: 'approved', date: new Date('2026-03-10') });

    const res = await request(app)
      .get('/api/v1/expense-claims/requests/my')
      .query({ status: 'approved', from: '2026-03-01', to: '2026-03-31', employeeId: String(B.employee._id) })
      .set(auth(A.token));

    expect(res.status).toBe(200);
    expect(res.body.data.map((c: { _id: string }) => c._id)).toEqual([String(mine._id)]);
  });

  it('keeps answering a plain page/limit call', async () => {
    await claim(A);
    const res = await request(app)
      .get('/api/v1/expense-claims/requests/my')
      .query({ page: '1', limit: '20' })
      .set(auth(A.token));
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
  });
});

describe('GET /expense-claims/reports', () => {
  beforeEach(async () => {
    await claim(A, { amount: 1000, status: 'approved', acceptedAmount: 900, date: new Date('2026-01-15') });
    await claim(A, { amount: 400, status: 'pending', category: food._id, date: new Date('2026-02-10') });
    await claim(B, { amount: 700, status: 'reimbursed', date: new Date('2026-02-20') });
    await claim(B, { amount: 300, status: 'rejected', category: food._id, date: new Date('2026-03-05') });
    await claim(M, { amount: 250, status: 'approved', date: new Date('2026-03-31') });
    // Not counted: a draft, a claim from another year.
    await claim(A, { amount: 5000, status: 'draft', date: new Date('2026-03-01') });
    await claim(A, { amount: 5000, status: 'approved', date: new Date('2025-12-31') });
  });

  it('`?year=` keeps working: totals, months and categories of that year', async () => {
    const res = await reports(hr, { year: '2026' });

    expect(res.status).toBe(200);
    const d = res.body.data;
    expect(d.year).toBe(2026);
    expect(d.totalApproved).toBe(900 + 700 + 250);
    expect(d.totals).toEqual({ n: 5, claimed: 2650, approved: 1850, reimbursed: 700, pending: 400, rejected: 300 });
    expect(d.byMonth.map((m: { month: number; claimed: number }) => [m.month, m.claimed])).toEqual([
      [1, 1000],
      [2, 1100],
      [3, 550],
    ]);
    expect(d.byStatus.find((s: { _id: string }) => s._id === 'draft')).toBeUndefined();
    const foodRow = d.byCategory.find((c: { name: string }) => c.name === 'Food');
    expect(foodRow).toMatchObject({ n: 2, claimed: 700, pending: 400, rejected: 300, approved: 0 });
  });

  it('byEmployee breaks the money down per employee with code and department', async () => {
    const res = await reports(hr, { year: '2026' });

    const rows = res.body.data.byEmployee as Array<Record<string, unknown>>;
    expect(rows.map((r) => r.employeeId)).toEqual([String(A.employee._id), String(B.employee._id), String(M.employee._id)]);
    expect(rows[0]).toMatchObject({
      firstName: A.employee.firstName,
      employeeCode: A.employee.employeeId,
      department: 'Sales',
      n: 2,
      claimed: 1400,
      approved: 900,
      reimbursed: 0,
      pending: 400,
      rejected: 0,
    });
    expect(rows[1]).toMatchObject({ claimed: 1000, approved: 700, reimbursed: 700, rejected: 300 });
    expect(rows[2]).toMatchObject({ department: 'Ops', claimed: 250 });
  });

  it('honours from/to, employee, department, category and status', async () => {
    const range = await reports(hr, { from: '2026-02-01', to: '2026-03-05' });
    expect(range.body.data.year).toBeNull();
    expect(range.body.data.totals.claimed).toBe(400 + 700 + 300);

    const one = await reports(hr, { year: '2026', employeeId: String(B.employee._id) });
    expect(one.body.data.byEmployee).toHaveLength(1);
    expect(one.body.data.totals.claimed).toBe(1000);

    const dept = await reports(hr, { year: '2026', department: String(ops._id) });
    expect(dept.body.data.byEmployee.map((r: { employeeId: string }) => r.employeeId)).toEqual([String(M.employee._id)]);

    const cat = await reports(hr, { year: '2026', category: String(food._id) });
    expect(cat.body.data.totals.claimed).toBe(700);

    const pending = await reports(hr, { year: '2026', status: 'pending' });
    expect(pending.body.data.totals).toMatchObject({ n: 1, claimed: 400, approved: 0 });

    const drafts = await reports(hr, { year: '2026', status: 'draft' });
    expect(drafts.body.data.totals.claimed).toBe(5000);
  });

  it('keeps a manager to their reports and themselves, whatever the filters', async () => {
    const res = await reports(M, { year: '2026' });
    expect(res.status).toBe(200);
    expect(res.body.data.byEmployee.map((r: { employeeId: string }) => r.employeeId).sort()).toEqual(idsOf(A, M));

    const sales_ = await reports(M, { year: '2026', department: String(sales._id) });
    expect(sales_.body.data.byEmployee.map((r: { employeeId: string }) => r.employeeId)).toEqual([String(A.employee._id)]);

    const stranger = await reports(M, { year: '2026', employeeId: String(B.employee._id) });
    expect(stranger.body.data.byEmployee).toEqual([]);
    expect(stranger.body.data.totals.claimed).toBe(0);
  });

  it('refuses a malformed filter (400)', async () => {
    expect((await reports(hr, { year: 'abc' })).status).toBe(400);
    expect((await reports(hr, { employeeId: 'nobody' })).status).toBe(400);
  });
});
