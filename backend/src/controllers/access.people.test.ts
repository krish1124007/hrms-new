/**
 * People & access: the list of every login (GET /users/access) with the
 * "manages a team but cannot approve it" flag, the bulk role change
 * (POST /users/bulk-role), per-person extra access (PATCH /users/:id
 * { customPermissions }) and the login role on the employee list.
 */
import request from 'supertest';
import type { Express } from 'express';
import type { Types } from 'mongoose';
import { describe, it, expect, beforeEach } from 'vitest';
import { createApp } from '../app.js';
import { createRole, createUser, createEmployeeFor, type RoleSlug } from '../test/factories.js';
import { auth } from '../test/field-fixtures.js';
import { User } from '../models/user.model.js';
import { Role } from '../models/role.model.js';
import { Employee } from '../models/employee.model.js';
import { Department } from '../models/department.model.js';
import { AuditLog } from '../models/audit-log.model.js';

let app: Express;

beforeEach(() => {
  app = createApp();
});

let seq = 0;
/** A login with an employee record behind it. */
async function person(roleSlug: RoleSlug, employee: Record<string, unknown> = {}) {
  seq += 1;
  const names = { firstName: `Person${seq}`, lastName: 'Test' };
  const { user, token } = await createUser({ roleSlug });
  await User.updateOne({ _id: user._id }, { $set: names });
  const emp = await createEmployeeFor(user, { ...names, ...employee });
  return { user, token, employee: emp, userId: String(user._id) };
}

/** An employee who reports to `manager` (no login needed). */
async function reportTo(manager: { _id: unknown }, extra: Record<string, unknown> = {}) {
  seq += 1;
  return Employee.create({
    firstName: 'Report',
    lastName: `No${seq}`,
    email: `report.${seq}@test.local`,
    joiningDate: new Date('2024-01-15'),
    reportingManager: manager._id,
    ...extra,
  });
}

interface Row {
  userId: string;
  name: string;
  role: { slug: string; name: string; isSystem: boolean; privileged: boolean } | null;
  extraPermissions: string[];
  employee: { employeeId: string; department: { name: string } | null; isFieldStaff: boolean } | null;
  directReports: number;
  canApprove: { leaves: boolean; expenses: boolean };
  approverGap: null | {
    missing: string[];
    suggestion: { kind: 'role'; roleSlug: string; allowed: boolean } | { kind: 'permissions'; permissions: string[]; allowed: boolean };
  };
  editable: boolean;
  lockedReason: 'self' | 'more_access' | null;
}

async function accessList(token: string) {
  const res = await request(app).get('/api/v1/users/access').set(auth(token));
  expect(res.status).toBe(200);
  const rows = res.body.data.rows as Row[];
  return { rows, byUser: (id: string) => rows.find((r) => r.userId === id)!, body: res.body.data };
}

describe('GET /users/access', () => {
  it('lists every login with person, department, role and extra access; your own login and stronger ones are locked', async () => {
    const hr = await person('hr_manager');
    const admin = await createUser({ roleSlug: 'admin' });
    const sales = await Department.create({ name: 'Sales', code: 'SAL' });
    const ravi = await person('employee', { department: sales._id });
    await User.updateOne(
      { _id: ravi.user._id },
      // leaves.view is already in the role: not "extra". A retired name grants nothing.
      { $set: { customPermissions: ['assets.view', 'leaves.view', 'retired.permission'] } },
    );

    const { rows, byUser } = await accessList(hr.token);
    expect(rows).toHaveLength(3);

    const r = byUser(ravi.userId);
    expect(r).toMatchObject({
      name: ravi.employee.firstName + ' Test',
      role: { slug: 'employee', name: 'Employee', isSystem: true, privileged: false },
      extraPermissions: ['assets.view'],
      employee: { employeeId: ravi.employee.employeeId, department: { name: 'Sales' } },
      editable: true,
      lockedReason: null,
    });
    expect((r.role as Record<string, unknown>).permissions).toBeUndefined();

    // The admin login has no employee record; HR cannot touch it.
    expect(byUser(String(admin.user._id))).toMatchObject({
      employee: null,
      role: { slug: 'admin', privileged: true },
      editable: false,
      lockedReason: 'more_access',
    });
    expect(byUser(hr.userId)).toMatchObject({ editable: false, lockedReason: 'self' });
  });

  it('flags people who manage a team but cannot approve it, with the role that fixes it', async () => {
    const admin = await createUser({ roleSlug: 'admin' });
    await createRole('manager');
    await createRole('field_manager');

    // Office employee with two reports (one resigned — not counted).
    const ajay = await person('employee');
    await reportTo(ajay.employee);
    await reportTo(ajay.employee, { status: 'resigned' });
    // Field employee managing field staff.
    const parth = await person('field_employee', { isFieldStaff: true });
    await reportTo(parth.employee);
    await reportTo(parth.employee);
    // Already a Manager: not flagged.
    const meera = await person('manager');
    await reportTo(meera.employee);
    // Given both approvals as extra access: not flagged.
    const kiran = await person('employee');
    await reportTo(kiran.employee);
    await User.updateOne({ _id: kiran.user._id }, { $set: { customPermissions: ['leaves.approve', 'expenses.approve'] } });
    // Nobody reports to them: not flagged.
    const solo = await person('employee');

    const { byUser } = await accessList(admin.token);
    expect(byUser(ajay.userId)).toMatchObject({
      directReports: 1,
      canApprove: { leaves: false, expenses: false },
      approverGap: { missing: ['leaves.approve', 'expenses.approve'], suggestion: { kind: 'role', roleSlug: 'manager', allowed: true } },
    });
    expect(byUser(parth.userId)).toMatchObject({
      directReports: 2,
      approverGap: { suggestion: { kind: 'role', roleSlug: 'field_manager', allowed: true } },
    });
    expect(byUser(meera.userId)).toMatchObject({ directReports: 1, approverGap: null, canApprove: { leaves: true, expenses: true } });
    expect(byUser(kiran.userId).approverGap).toBeNull();
    expect(byUser(solo.userId)).toMatchObject({ directReports: 0, approverGap: null });
  });

  it('suggests extra access instead of a role when the Manager role would take something away', async () => {
    const admin = await createUser({ roleSlug: 'admin' });
    await createRole('manager');
    const accountant = await Role.create({
      name: 'Accountant',
      slug: 'accountant',
      permissions: ['leaves.view', 'payroll.view', 'payroll.process', 'leaves.approve'],
    });
    const { user } = await createUser({ roleSlug: 'employee' });
    await User.updateOne({ _id: user._id }, { $set: { role: accountant._id } });
    const emp = await createEmployeeFor(user);
    await reportTo(emp);

    const { byUser } = await accessList(admin.token);
    expect(byUser(String(user._id)).approverGap).toEqual({
      missing: ['expenses.approve'],
      suggestion: { kind: 'permissions', permissions: ['expenses.approve'], allowed: true },
    });
  });

  it('lists managers who have no login at all', async () => {
    const admin = await createUser({ roleSlug: 'admin' });
    const boss = await Employee.create({
      firstName: 'Nologin',
      lastName: 'Boss',
      email: 'boss@test.local',
      joiningDate: new Date('2024-01-15'),
    });
    await reportTo(boss);
    const { body } = await accessList(admin.token);
    expect(body.managersWithoutLogin).toEqual([
      { _id: String(boss._id), employeeId: boss.employeeId, name: 'Nologin Boss', directReports: 1 },
    ]);
  });

  it('403 without users.view', async () => {
    const hr = await person('hr_executive');
    expect((await request(app).get('/api/v1/users/access').set(auth(hr.token))).status).toBe(403);
  });
});

describe('POST /users/bulk-role', () => {
  const bulk = (token: string, body: Record<string, unknown>) =>
    request(app).post('/api/v1/users/bulk-role').set(auth(token)).send(body);
  const roleOf = async (userId: string | Types.ObjectId) =>
    (await User.findById(userId).populate<{ role: { slug: string } }>('role').lean())?.role.slug;

  it('changes each login through the PATCH guards and reports every row: changed, unchanged, own, stronger, missing', async () => {
    const hr = await person('hr_manager');
    const admin = await createUser({ roleSlug: 'admin' });
    const a = await person('employee');
    const b = await person('employee');
    const already = await person('field_employee');
    const fieldEmployee = String((await createRole('field_employee'))._id);
    const missing = '0123456789abcdef01234567';

    const res = await bulk(hr.token, {
      userIds: [a.userId, b.userId, already.userId, hr.userId, String(admin.user._id), missing],
      roleId: fieldEmployee,
    });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ role: { slug: 'field_employee' }, changed: 2, unchanged: 1, failed: 3 });
    expect(res.body.data.results).toEqual([
      { userId: a.userId, ok: true, changed: true },
      { userId: b.userId, ok: true, changed: true },
      { userId: already.userId, ok: true, changed: false },
      { userId: hr.userId, ok: false, code: 'SELF_ROLE_CHANGE', message: expect.any(String) },
      { userId: String(admin.user._id), ok: false, code: 'FORBIDDEN', message: expect.stringMatching(/permissions you do not have/) },
      { userId: missing, ok: false, code: 'NOT_FOUND', message: 'User not found' },
    ]);

    expect(await roleOf(a.userId)).toBe('field_employee');
    expect(await roleOf(b.userId)).toBe('field_employee');
    expect(await roleOf(hr.userId)).toBe('hr_manager');
    expect(await roleOf(admin.user._id)).toBe('admin');

    // One audit entry per changed login.
    await new Promise((resolve) => setTimeout(resolve, 20));
    const entries = await AuditLog.find({ entity: 'User', 'metadata.event': 'role.change' }).lean();
    expect(entries.map((e) => e.entityId).sort()).toEqual([a.userId, b.userId].sort());
    expect(entries[0]?.metadata).toMatchObject({ fromRole: 'employee', toRole: 'field_employee', bulk: true });
  });

  it('403 for the whole request when the role carries permissions the caller lacks; nothing changes', async () => {
    const hr = await person('hr_manager');
    const a = await person('employee');
    const res = await bulk(hr.token, { userIds: [a.userId], roleId: String((await createRole('admin'))._id) });
    expect(res.status).toBe(403);
    expect(res.body.error.details.missingPermissions).toContain('*');
    expect(await roleOf(a.userId)).toBe('employee');
  });

  it('a user administrator cannot use it to give a role above their own', async () => {
    // users.update alone, on top of the Employee role: Manager carries approvals they lack.
    const lead = await person('employee');
    await User.updateOne({ _id: lead.user._id }, { $set: { customPermissions: ['users.update'] } });
    const a = await person('employee');
    const res = await bulk(lead.token, { userIds: [a.userId], roleId: String((await createRole('manager'))._id) });
    expect(res.status).toBe(403);
    expect(res.body.error.details.missingPermissions).toEqual(expect.arrayContaining(['leaves.approve', 'expenses.approve']));
  });

  it('400 for an empty or malformed list, 404 for an unknown role, 403 without users.update', async () => {
    const admin = await createUser({ roleSlug: 'admin' });
    const a = await person('employee');
    const roleId = String((await createRole('manager'))._id);
    expect((await bulk(admin.token, { userIds: [], roleId })).status).toBe(400);
    expect((await bulk(admin.token, { userIds: ['nope'], roleId })).status).toBe(400);
    expect((await bulk(admin.token, { userIds: [a.userId], roleId: '0123456789abcdef01234567' })).status).toBe(404);
    const hrExec = await person('hr_executive');
    expect((await bulk(hrExec.token, { userIds: [a.userId], roleId })).status).toBe(403);
  });
});

describe('PATCH /users/:id { customPermissions } — extra access for one person', () => {
  it('HR gives approvals they hold, is refused ones they do not, and the change is audit-logged', async () => {
    const hr = await person('hr_manager');
    const ravi = await person('employee');

    const ok = await request(app)
      .patch(`/api/v1/users/${ravi.userId}`)
      .set(auth(hr.token))
      .send({ customPermissions: ['leaves.approve', 'expenses.approve'] });
    expect(ok.status).toBe(200);
    expect(ok.body.data.customPermissions).toEqual(['leaves.approve', 'expenses.approve']);

    await new Promise((resolve) => setTimeout(resolve, 20));
    const entry = await AuditLog.findOne({ entityId: ravi.userId, 'metadata.event': 'permissions.change' }).lean();
    expect(entry?.metadata).toMatchObject({ addedPermissions: ['leaves.approve', 'expenses.approve'], removedPermissions: [] });

    // HR Manager does not hold roles.update or settings.manage.
    const refused = await request(app)
      .patch(`/api/v1/users/${ravi.userId}`)
      .set(auth(hr.token))
      .send({ customPermissions: ['leaves.approve', 'roles.update'] });
    expect(refused.status).toBe(403);
    expect(refused.body.error.details.missingPermissions).toEqual(['roles.update']);

    // The flag clears once they can approve.
    const { byUser } = await accessList(hr.token);
    expect(byUser(ravi.userId).canApprove).toEqual({ leaves: true, expenses: true });
  });
});

describe('GET /employees — the login role', () => {
  it('names each login role (never its permissions) and filters by role', async () => {
    const hr = await person('hr_manager');
    const field = await person('field_employee');
    await person('employee'); // an office login, filtered out by ?role=field_employee
    const noLogin = await Employee.create({
      firstName: 'Nologin',
      lastName: 'Person',
      email: 'nologin@test.local',
      joiningDate: new Date('2024-01-15'),
    });

    const res = await request(app).get('/api/v1/employees?limit=100').set(auth(hr.token));
    expect(res.status).toBe(200);
    const byId = (id: unknown) => (res.body.data as Array<Record<string, unknown>>).find((e) => e._id === String(id))!;
    expect(byId(field.employee._id).login).toEqual({
      status: 'active',
      role: { _id: expect.any(String), name: 'Field Employee', slug: 'field_employee', isSystem: true },
    });
    // `userId` stays the bare id.
    expect(byId(field.employee._id).userId).toBe(field.userId);
    expect(byId(noLogin._id).login).toBeNull();

    const onlyField = await request(app).get('/api/v1/employees?role=field_employee').set(auth(hr.token));
    expect((onlyField.body.data as Array<{ _id: string }>).map((e) => e._id)).toEqual([String(field.employee._id)]);
    const fieldRoleId = String((await Role.findOne({ slug: 'field_employee' }).lean())!._id);
    const byRoleId = await request(app).get(`/api/v1/employees?role=${fieldRoleId}`).set(auth(hr.token));
    expect(byRoleId.body.pagination.total).toBe(1);
    const none = await request(app).get('/api/v1/employees?role=none').set(auth(hr.token));
    expect((none.body.data as Array<{ _id: string }>).map((e) => e._id)).toEqual([String(noLogin._id)]);
    const unknown = await request(app).get('/api/v1/employees?role=nobody').set(auth(hr.token));
    expect(unknown.body.data).toEqual([]);
  });

  it('a manager sees their report’s role name, without permissions', async () => {
    const boss = await person('manager');
    const report = await person('employee');
    await Employee.updateOne({ _id: report.employee._id }, { $set: { reportingManager: boss.employee._id } });

    const res = await request(app).get('/api/v1/employees').set(auth(boss.token));
    expect(res.status).toBe(200);
    const row = (res.body.data as Array<{ _id: string; login: { role: Record<string, unknown> } }>).find(
      (e) => e._id === String(report.employee._id),
    )!;
    expect(row.login.role).toMatchObject({ name: 'Employee', slug: 'employee' });
    expect(row.login.role.permissions).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain('leaves.view');
  });
});
