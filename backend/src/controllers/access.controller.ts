/**
 * People & access — `GET /users/access`: every login with the person behind
 * it, their role, the extra permissions given to them personally, and
 * whether the caller may change them. One request, the whole company (about
 * a hundred logins), so the page searches and filters in the browser.
 *
 * It also answers "who manages a team but cannot approve it?": an employee
 * other active employees report to (`reportingManager`) whose role and own
 * permissions lack leave or expense approval sees nothing in the approval
 * queues, and their team's requests wait for HR. Each such row carries a
 * suggestion — the Manager or Field Manager role when that only adds access,
 * else the missing permissions as extra access — for HR to apply. Nothing
 * here changes data.
 */
import type { Request, Response } from 'express';
import type { Types } from 'mongoose';
import { User } from '../models/user.model.js';
import { Role } from '../models/role.model.js';
import { Employee } from '../models/employee.model.js';
import { ALL_PERMISSIONS } from '../config/permissions.js';
import { hasPermission } from '../lib/access.js';
import { canAssignRole } from '../lib/permission-grants.js';
import { isPrivilegedRole } from './roles.controller.js';

/** What a team manager needs to decide their direct reports' requests (`lib/approvals.ts`). */
export const APPROVER_PERMISSIONS = ['leaves.approve', 'expenses.approve'] as const;

/** Employees still employed — the ones whose requests need deciding. */
const EMPLOYED = ['active', 'onNotice'];

interface LeanRole {
  _id: Types.ObjectId;
  name: string;
  slug: string;
  isSystem?: boolean;
  permissions: string[];
}

/** What a stored list actually confers: `*` and catalogued names (retired names grant nothing). */
const effective = (permissions: readonly string[]): string[] =>
  [...new Set(permissions)].filter((p) => p === '*' || ALL_PERMISSIONS.has(p));

const holds = (permissions: readonly string[], permission: string): boolean =>
  permissions.includes('*') || permissions.includes(permission);

export type ApproverSuggestion =
  | { kind: 'role'; roleId: string; roleName: string; roleSlug: string; allowed: boolean }
  | { kind: 'permissions'; permissions: string[]; allowed: boolean };

/**
 * How to let a team manager approve: the Manager role (Field Manager for field
 * staff and anyone whose access opens Field Visits) when it holds everything
 * their current role does — so switching only adds — otherwise the missing
 * approval permissions as extra access, which never takes anything away.
 * `allowed` says whether the caller could apply it.
 */
function approverSuggestion(
  caller: Request['user'],
  opts: { rolePermissions: string[]; fieldy: boolean; missing: string[]; manager?: LeanRole; fieldManager?: LeanRole },
): ApproverSuggestion {
  const candidate = opts.fieldy ? opts.fieldManager : opts.manager;
  if (candidate) {
    const offered = effective(candidate.permissions);
    const onlyAdds = opts.rolePermissions.every((p) => holds(offered, p));
    if (onlyAdds) {
      return {
        kind: 'role',
        roleId: String(candidate._id),
        roleName: candidate.name,
        roleSlug: candidate.slug,
        allowed: canAssignRole(caller, candidate),
      };
    }
  }
  return {
    kind: 'permissions',
    permissions: opts.missing,
    allowed: opts.missing.every((p) => hasPermission(caller, p)),
  };
}

export async function listAccess(req: Request, res: Response): Promise<void> {
  const caller = req.user;
  const [users, roles, reportCounts] = await Promise.all([
    User.find()
      .select('email firstName lastName status lastLogin role customPermissions')
      .sort({ firstName: 1, lastName: 1 })
      .lean()
      .exec(),
    Role.find().select('name slug isSystem permissions').lean<LeanRole[]>().exec(),
    // Direct reports per manager: employed, not deleted (the default filter).
    Employee.aggregate<{ _id: Types.ObjectId; count: number }>([
      { $match: { status: { $in: EMPLOYED }, isDeleted: { $ne: true }, reportingManager: { $ne: null } } },
      { $group: { _id: '$reportingManager', count: { $sum: 1 } } },
    ]).exec(),
  ]);

  // A login's employee record, deleted ones included (their login is still listed).
  const employees = await Employee.find({ userId: { $in: users.map((u) => u._id) } })
    .setOptions({ withDeleted: true })
    .select('employeeId firstName lastName status isFieldStaff isDeleted userId department designation')
    .populate('department', 'name')
    .populate('designation', 'name')
    .lean()
    .exec();

  const roleById = new Map(roles.map((r) => [String(r._id), r]));
  const employeeByUser = new Map(employees.map((e) => [String(e.userId), e]));
  const reportsOf = new Map(reportCounts.map((r) => [String(r._id), r.count]));
  const manager = roles.find((r) => r.slug === 'manager');
  const fieldManager = roles.find((r) => r.slug === 'field_manager');

  const rows = users.map((user) => {
    const role = roleById.get(String(user.role)) ?? null;
    const rolePermissions = effective(role?.permissions ?? []);
    const custom = user.customPermissions ?? [];
    const all = effective([...rolePermissions, ...custom]);
    const employee = employeeByUser.get(String(user._id)) ?? null;
    const directReports = employee && !employee.isDeleted ? (reportsOf.get(String(employee._id)) ?? 0) : 0;

    const isSelf = String(user._id) === String(caller?._id);
    // Same rule as every user change (lib/permission-grants assertCanManageUser).
    const beyondCaller = all.some((p) => !hasPermission(caller, p));
    const lockedReason = isSelf ? 'self' : beyondCaller ? 'more_access' : null;

    const missing = APPROVER_PERMISSIONS.filter((p) => !holds(all, p));
    const approverGap =
      directReports > 0 && missing.length > 0
        ? {
            missing,
            suggestion: approverSuggestion(caller, {
              rolePermissions,
              fieldy: !!employee?.isFieldStaff || holds(all, 'field.view'),
              missing,
              manager,
              fieldManager,
            }),
          }
        : null;

    const ref = (value: unknown): { _id: string; name: string } | null => {
      const doc = value as { _id?: unknown; name?: string } | null | undefined;
      return doc?._id ? { _id: String(doc._id), name: doc.name ?? '' } : null;
    };

    return {
      userId: String(user._id),
      name: employee
        ? `${employee.firstName} ${employee.lastName}`.trim()
        : `${user.firstName} ${user.lastName}`.trim(),
      email: user.email,
      status: user.status,
      lastLogin: user.lastLogin ?? null,
      role: role
        ? {
            _id: String(role._id),
            name: role.name,
            slug: role.slug,
            isSystem: !!role.isSystem,
            privileged: isPrivilegedRole(role.permissions),
          }
        : null,
      // As stored — what PATCH /users/:id { customPermissions } replaces.
      customPermissions: custom,
      // Given to this person on top of their role (names the role already gives are left out).
      extraPermissions: effective(custom).filter((p) => p !== '*' && !holds(rolePermissions, p)),
      employee: employee
        ? {
            _id: String(employee._id),
            employeeId: employee.employeeId,
            status: employee.status,
            isFieldStaff: !!employee.isFieldStaff,
            isDeleted: !!employee.isDeleted,
            department: ref(employee.department),
            designation: ref(employee.designation),
          }
        : null,
      directReports,
      canApprove: { leaves: holds(all, 'leaves.approve'), expenses: holds(all, 'expenses.approve') },
      approverGap,
      editable: lockedReason === null,
      lockedReason,
    };
  });

  // Managers whose team cannot be approved by them because they have no login at all.
  const managerIds = reportCounts.map((r) => r._id);
  const withoutLogin = await Employee.find({ _id: { $in: managerIds }, userId: null, status: { $in: EMPLOYED } })
    .select('employeeId firstName lastName')
    .lean()
    .exec();
  const managersWithoutLogin = withoutLogin.map((e) => ({
    _id: String(e._id),
    employeeId: e.employeeId,
    name: `${e.firstName} ${e.lastName}`.trim(),
    directReports: reportsOf.get(String(e._id)) ?? 0,
  }));

  res.json({ success: true, data: { rows, managersWithoutLogin } });
}
