import type { Request, Response } from 'express';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { User, activateIfInvited } from '../models/user.model.js';
import { Role } from '../models/role.model.js';
import { AppError, ConflictError, NotFoundError } from '../lib/errors.js';
import { containsInsensitive } from '../lib/regex.js';
import { sendMail } from '../services/email.service.js';
import { audit } from '../services/audit.service.js';
import { appBaseUrl } from '../lib/app-url.js';
import {
  assertCanAssignRole,
  assertCanManageUser,
  assertCanSetPermissions,
  storedPermissionListSchema,
} from '../lib/permission-grants.js';

export const inviteUserSchema = z.object({
  email: z.string().email(),
  firstName: z.string().min(1),
  lastName: z.string().min(1),
  roleId: z.string().min(1),
});

export const updateUserSchema = z.object({
  firstName: z.string().min(1).optional(),
  lastName: z.string().min(1).optional(),
  avatar: z.string().url().optional(),
  roleId: z.string().regex(/^[0-9a-f]{24}$/i, 'roleId must be a role id').optional(),
  customPermissions: storedPermissionListSchema.optional(),
});

export const updateStatusSchema = z.object({
  status: z.enum(['active', 'inactive']),
});

export const setPasswordSchema = z.object({
  password: z.string().min(8).max(128),
});

export const listQuerySchema = z.object({
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().positive().max(100).default(20),
  search: z.string().optional(),
  status: z.enum(['active', 'inactive', 'invited']).optional(),
  sort: z.string().optional(),
});

export async function listUsers(req: Request, res: Response): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const q = req.query as any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const filter: Record<string, any> = {};
  if (q.status) filter.status = q.status;
  if (q.search) {
    filter.$or = [
      { email: containsInsensitive(q.search) },
      { firstName: containsInsensitive(q.search) },
      { lastName: containsInsensitive(q.search) },
    ];
  }
  const result = await User.paginate(filter, {
    page: q.page,
    limit: q.limit,
    sort: q.sort ?? '-createdAt',
    populate: 'role',
  });
  res.json({ success: true, data: result.data, pagination: result.pagination });
}

export async function inviteUser(req: Request, res: Response): Promise<void> {
  const body = req.body as z.infer<typeof inviteUserSchema>;

  const role = await Role.findById(body.roleId).exec();
  if (!role) throw new NotFoundError('Role not found');
  assertCanAssignRole(req.user, role);

  const existing = await User.findOne({ email: body.email.toLowerCase() }).exec();
  if (existing) throw new ConflictError('User with this email already exists');

  const tempPassword = randomBytes(16).toString('hex');
  const verificationToken = randomBytes(32).toString('hex');

  const user = await User.create({
    email: body.email,
    firstName: body.firstName,
    lastName: body.lastName,
    role: role._id,
    password: tempPassword,
    status: 'invited',
    emailVerificationToken: verificationToken,
  });

  void sendMail({
    to: user.email,
    subject: 'You have been invited',
    html: `<p>Hi ${user.firstName},</p><p>You've been invited. Click below to set up your account:</p><p><a href="${appBaseUrl()}/accept-invite?token=${verificationToken}">Accept invitation</a></p>`,
  });

  void audit({ action: 'create', entity: 'User', entityId: String(user._id) });
  res.status(201).json({ success: true, data: user });
}

export async function getUser(req: Request, res: Response): Promise<void> {
  const user = await User.findById(String(req.params.id))
    .populate('role')
    .exec();
  if (!user) throw new NotFoundError('User not found');
  res.json({ success: true, data: user });
}

export async function updateUser(req: Request, res: Response): Promise<void> {
  const body = req.body as z.infer<typeof updateUserSchema>;

  const target = await User.findById(String(req.params.id)).populate('role').exec();
  if (!target) throw new NotFoundError('User not found');

  // A lesser admin may not change a more privileged user at all — otherwise
  // they could demote them first (dropping permissions is always allowed) and
  // then reset their password, deactivate or delete them.
  assertCanManageUser(req.user, target);

  // Nobody can use this endpoint to give anyone (themselves included) more
  // than they hold. Only what actually changes is checked, so a stored list
  // with retired names can be re-saved.
  if (body.customPermissions !== undefined) {
    assertCanSetPermissions(
      req.user,
      'customPermissions',
      body.customPermissions,
      target.customPermissions ?? [],
    );
  }
  let roleChange: RoleChange | null = null;
  if (body.roleId !== undefined) {
    const role = await Role.findById(body.roleId).exec();
    if (!role) throw new NotFoundError('Role not found');
    roleChange = checkRoleChange(req.user, target, role);
  }
  const previousCustom = target.customPermissions ?? [];

  const update: Record<string, unknown> = {};
  if (body.firstName !== undefined) update.firstName = body.firstName;
  if (body.lastName !== undefined) update.lastName = body.lastName;
  if (body.avatar !== undefined) update.avatar = body.avatar;
  if (body.roleId !== undefined) update.role = body.roleId;
  if (body.customPermissions !== undefined) update.customPermissions = body.customPermissions;

  const user = await User.findByIdAndUpdate(String(req.params.id), update, {
    new: true,
  })
    .populate('role')
    .exec();
  if (!user) throw new NotFoundError('User not found');

  // Who gained or lost which extra (per-person) permission, so the audit log
  // answers "who gave Ravi expense approval?" without diffing lists by eye.
  const added = body.customPermissions?.filter((p) => !previousCustom.includes(p)) ?? [];
  const removed = body.customPermissions ? previousCustom.filter((p) => !body.customPermissions!.includes(p)) : [];
  const permissionsChanged = added.length > 0 || removed.length > 0;

  const before: Record<string, unknown> = {};
  if (roleChange) before.role = roleChange.fromId;
  if (permissionsChanged) before.customPermissions = previousCustom;
  void audit({
    action: 'update',
    entity: 'User',
    entityId: String(user._id),
    ...(Object.keys(before).length > 0 ? { before } : {}),
    after: update,
    // Permissions are read from the database on every request, so the new
    // role applies to the user's very next call — no new sign-in needed.
    ...(roleChange || permissionsChanged
      ? {
          metadata: {
            event: roleChange ? 'role.change' : 'permissions.change',
            ...(roleChange ? { fromRole: roleChange.from, toRole: roleChange.to } : {}),
            ...(permissionsChanged ? { addedPermissions: added, removedPermissions: removed } : {}),
          },
        }
      : {}),
  });
  res.json({ success: true, data: user });
}

/** A role change about to be made: the slugs for the audit log and the role it replaces. */
interface RoleChange {
  from: string | null;
  fromId: string | null;
  to: string;
}

/**
 * The checks every role change goes through — `PATCH /users/:id` and the bulk
 * change alike. `target.role` must be populated (null if its role document is
 * gone); the caller must already have passed {@link assertCanManageUser} for
 * `target`. Null when `role` is already theirs: re-sending it is no change,
 * even for your own login.
 */
function checkRoleChange(
  caller: Request['user'],
  target: { _id: unknown; role?: unknown },
  role: { _id: unknown; slug: string; permissions: readonly string[] },
): RoleChange | null {
  const currentRole = target.role as { _id?: unknown; slug?: string } | null | undefined;
  if (String(role._id) === String(currentRole?._id)) return null;
  // Nobody changes their own role — not even an admin, who could
  // otherwise lock the company out by demoting the last admin account.
  if (String(target._id) === String(caller?._id)) {
    throw new AppError('You cannot change your own role. Ask another administrator.', 403, 'SELF_ROLE_CHANGE');
  }
  assertCanAssignRole(caller, role);
  return {
    from: currentRole?.slug ?? null,
    fromId: currentRole?._id ? String(currentRole._id) : null,
    to: role.slug,
  };
}

const objectId = z.string().regex(/^[0-9a-f]{24}$/i, 'must be an id');

export const bulkRoleSchema = z.object({
  userIds: z
    .array(objectId)
    .min(1)
    .max(500)
    .transform((ids) => [...new Set(ids.map((id) => id.toLowerCase()))]),
  roleId: objectId,
});

/** One login's outcome in a bulk role change. */
export type BulkRoleResult =
  | { userId: string; ok: true; changed: boolean }
  | { userId: string; ok: false; code: string; message: string };

/**
 * `POST /users/bulk-role` `{ userIds, roleId }` — give many logins one role
 * (the People & access page). Every login goes through exactly the checks of
 * `PATCH /users/:id`: never your own role, never a user holding permissions
 * you lack, never a role carrying permissions you lack; each change is
 * audit-logged on its own. A refused or missing login does not stop the
 * others — the answer is always 200 with one result per id, in the order
 * sent. Only a missing role (404) or one the caller cannot hand out at all
 * (403, the same for every row) refuses the whole request.
 */
export async function bulkSetRole(req: Request, res: Response): Promise<void> {
  const body = req.body as z.infer<typeof bulkRoleSchema>;
  const role = await Role.findById(body.roleId).exec();
  if (!role) throw new NotFoundError('Role not found');
  assertCanAssignRole(req.user, role);

  const targets = await User.find({ _id: { $in: body.userIds } }).populate('role').exec();
  const byId = new Map(targets.map((u) => [String(u._id), u]));

  // Every row is checked first; the logins that pass change in one write.
  const results: BulkRoleResult[] = [];
  const changes: Array<{ userId: string; change: RoleChange }> = [];
  for (const userId of body.userIds) {
    const target = byId.get(userId);
    if (!target) {
      results.push({ userId, ok: false, code: 'NOT_FOUND', message: 'User not found' });
      continue;
    }
    try {
      assertCanManageUser(req.user, target);
      const change = checkRoleChange(req.user, target, role);
      if (change) changes.push({ userId, change });
      results.push({ userId, ok: true, changed: !!change });
    } catch (err) {
      // Guard refusals are per row; anything else is a real failure.
      if (!(err instanceof AppError) || err.statusCode >= 500) throw err;
      results.push({ userId, ok: false, code: err.code, message: err.message });
    }
  }

  if (changes.length > 0) {
    await User.updateMany({ _id: { $in: changes.map((c) => c.userId) } }, { $set: { role: role._id } }).exec();
    for (const { userId, change } of changes) {
      void audit({
        action: 'update',
        entity: 'User',
        entityId: userId,
        before: { role: change.fromId },
        after: { role: String(role._id) },
        metadata: { event: 'role.change', fromRole: change.from, toRole: change.to, bulk: true },
      });
    }
  }

  res.json({
    success: true,
    data: {
      role: { _id: String(role._id), name: role.name, slug: role.slug },
      changed: results.filter((r) => r.ok && r.changed).length,
      unchanged: results.filter((r) => r.ok && !r.changed).length,
      failed: results.filter((r) => !r.ok).length,
      results,
    },
  });
}

/**
 * The user a request wants to act on (password reset, status change, delete),
 * 404 if missing and 403 unless the caller holds every permission that user
 * holds — a lesser admin must not be able to lock out, take over or remove a
 * more privileged account. A `*` caller is unrestricted.
 */
async function loadManageableUser(req: Request, opts: { withPassword?: boolean } = {}) {
  const query = User.findById(String(req.params.id)).populate('role');
  if (opts.withPassword) query.select('+password +emailVerificationToken');
  const user = await query.exec();
  if (!user) throw new NotFoundError('User not found');
  assertCanManageUser(req.user, user);
  return user;
}

export async function deleteUser(req: Request, res: Response): Promise<void> {
  const user = await loadManageableUser(req);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await (user as any).softDelete();
  void audit({ action: 'delete', entity: 'User', entityId: String(user._id) });
  res.json({ success: true, message: 'User deleted' });
}

/**
 * Admin-driven password reset. Sets `password` on the target user (the User
 * model's pre-save hook hashes it), bumps `sessionVersion` and revokes any
 * active sessions so the target is forced to log in again with the new one.
 */
export async function setUserPassword(req: Request, res: Response): Promise<void> {
  const { password } = req.body as z.infer<typeof setPasswordSchema>;

  const { validatePasswordStrength } = await import('../lib/password-security.js');
  const strength = validatePasswordStrength(password);
  if (!strength.ok) {
    const { AppError } = await import('../lib/errors.js');
    throw new AppError(strength.reason ?? 'Password rejected', 400, 'WEAK_PASSWORD');
  }

  const user = await loadManageableUser(req, { withPassword: true });

  user.password = password;
  user.passwordChangedAt = new Date();
  user.sessionVersion = (user.sessionVersion ?? 0) + 1;
  // An admin handing an invited user a password is activating the account:
  // otherwise login keeps refusing it as "invited".
  const activated = activateIfInvited(user);
  await user.save();

  const { Session } = await import('../models/session.model.js');
  await Session.updateMany({ userId: user._id, isActive: true }, { isActive: false }).exec();

  const { revokeAllUserTokens } = await import('../lib/token-blacklist.js');
  await revokeAllUserTokens(String(user._id), user.sessionVersion);

  void audit({
    action: 'update',
    entity: 'User',
    entityId: String(user._id),
    metadata: {
      event: 'password.admin-reset',
      sessionVersion: user.sessionVersion,
      ...(activated ? { activated: true } : {}),
    },
  });

  res.json({ success: true, message: 'Password updated. The user must sign in again.' });
}

export async function updateUserStatus(req: Request, res: Response): Promise<void> {
  const { status } = req.body as { status: 'active' | 'inactive' };
  await loadManageableUser(req);
  const user = await User.findByIdAndUpdate(
    String(req.params.id),
    { status },
    { new: true },
  ).exec();
  if (!user) throw new NotFoundError('User not found');
  void audit({
    action: 'update',
    entity: 'User',
    entityId: String(user._id),
    after: { status },
  });
  res.json({ success: true, data: user });
}
