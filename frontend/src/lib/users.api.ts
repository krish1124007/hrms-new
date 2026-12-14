import { api } from './axios';

/** A login (User) as `PATCH /users/:id` returns it, with its role populated. */
export interface LoginUser {
  _id: string;
  email: string;
  firstName: string;
  lastName: string;
  status: 'active' | 'inactive' | 'invited';
  role?: { _id: string; name: string; slug: string; description?: string } | null;
  customPermissions?: string[];
}

/** A login as `GET /users/:id` (users.view) returns it: its role with the permission list. */
export interface LoginDetails extends Omit<LoginUser, 'role'> {
  role?: { _id: string; name: string; slug: string; description?: string; permissions: string[] } | null;
  customPermissions: string[];
  lastLogin?: string;
}

/** How to let a team manager approve their team (see {@link AccessRow.approverGap}). */
export type ApproverSuggestion =
  | { kind: 'role'; roleId: string; roleName: string; roleSlug: string; allowed: boolean }
  | { kind: 'permissions'; permissions: string[]; allowed: boolean };

/** One login on the People & access page (`GET /users/access`). */
export interface AccessRow {
  userId: string;
  name: string;
  email: string;
  status: 'active' | 'inactive' | 'invited';
  lastLogin: string | null;
  role: { _id: string; name: string; slug: string; isSystem: boolean; privileged: boolean } | null;
  /** As stored — what saving extra access replaces. */
  customPermissions: string[];
  /** Given to this person on top of their role (what the role already gives is left out). */
  extraPermissions: string[];
  employee: {
    _id: string;
    employeeId: string;
    status: string;
    isFieldStaff: boolean;
    isDeleted: boolean;
    department: { _id: string; name: string } | null;
    designation: { _id: string; name: string } | null;
  } | null;
  /** Employed people whose reporting manager this person is. */
  directReports: number;
  canApprove: { leaves: boolean; expenses: boolean };
  /** Set when they manage a team but cannot approve its leave or expenses. */
  approverGap: { missing: string[]; suggestion: ApproverSuggestion } | null;
  /** False for your own login and for anyone holding permissions you do not have. */
  editable: boolean;
  lockedReason: 'self' | 'more_access' | null;
}

export interface AccessOverview {
  rows: AccessRow[];
  /** Team managers with no login at all — nobody can approve for them. */
  managersWithoutLogin: Array<{ _id: string; employeeId: string; name: string; directReports: number }>;
}

export type BulkRoleResult =
  | { userId: string; ok: true; changed: boolean }
  | { userId: string; ok: false; code: string; message: string };

export interface BulkRoleOutcome {
  role: { _id: string; name: string; slug: string };
  changed: number;
  unchanged: number;
  failed: number;
  results: BulkRoleResult[];
}

interface ApiOk<T> {
  success: true;
  data: T;
}

/** Login administration (`users.view` to read, `users.update` to change). */
export const usersApi = {
  /** One login with its role's permission list and its own extra permissions. */
  get: async (userId: string): Promise<LoginDetails> => {
    const { data } = await api.get<ApiOk<LoginDetails>>(`/users/${userId}`);
    return data.data;
  },
  /** Every login with the person behind it — the People & access page. */
  access: async (): Promise<AccessOverview> => {
    const { data } = await api.get<ApiOk<AccessOverview>>('/users/access');
    return data.data;
  },
  /**
   * Give a login another role. The server refuses your own role
   * (SELF_ROLE_CHANGE) and a role carrying permissions you do not hold.
   * It applies to the user's next request — no new sign-in.
   */
  setRole: async (userId: string, roleId: string): Promise<LoginUser> => {
    const { data } = await api.patch<ApiOk<LoginUser>>(`/users/${userId}`, { roleId });
    return data.data;
  },
  /**
   * One role for many logins. Each goes through the same checks as
   * {@link usersApi.setRole}; refused ones come back as failed results, the
   * rest still change.
   */
  bulkSetRole: async (userIds: string[], roleId: string): Promise<BulkRoleOutcome> => {
    const { data } = await api.post<ApiOk<BulkRoleOutcome>>('/users/bulk-role', { userIds, roleId });
    return data.data;
  },
  /**
   * Replace a login's extra (per-person) permissions. Only permissions you
   * hold yourself can be added; removing is always allowed.
   */
  setCustomPermissions: async (userId: string, customPermissions: string[]): Promise<LoginUser> => {
    const { data } = await api.patch<ApiOk<LoginUser>>(`/users/${userId}`, { customPermissions });
    return data.data;
  },
  /** Allow (`active`) or block (`inactive`) sign-in. */
  setStatus: async (userId: string, status: 'active' | 'inactive'): Promise<LoginUser> => {
    const { data } = await api.patch<ApiOk<LoginUser>>(`/users/${userId}/status`, { status });
    return data.data;
  },
};
