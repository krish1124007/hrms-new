import { api } from './axios';

interface ApiOk<T> {
  success: true;
  data: T;
}

export interface Role {
  _id: string;
  tenantId: string;
  name: string;
  slug: string;
  description?: string;
  permissions: string[];
  isSystem: boolean;
  createdAt: string;
  updatedAt: string;
}

/**
 * A role as a role picker sees it (`GET /roles/assignable`) — no permission
 * list, but what matters when choosing one.
 */
export interface AssignableRole {
  _id: string;
  name: string;
  slug: string;
  description: string;
  isSystem: boolean;
  /** False when it carries a permission the signed-in user does not hold (saving it would be refused). */
  assignable: boolean;
  /** Opens Field Visits (`field.view`): own visits, plus direct reports' when people report to them. */
  fieldAccess: boolean;
  /** Sees everybody's field visits and the field settings (`field.manage`). */
  fieldManage: boolean;
  /** Admin-like: manages logins, roles or system settings (or holds everything). */
  privileged: boolean;
}

/** What a role opens in Field Visits, in a few words — or null when it opens nothing. */
export function roleFieldScope(role: Pick<AssignableRole, 'slug' | 'fieldAccess' | 'fieldManage'>): string | null {
  if (!role.fieldAccess) return null;
  if (role.fieldManage) return 'Field Visits: everyone';
  if (role.slug === 'field_manager') return 'Field Visits: their team';
  return 'Field Visits: own visits';
}

/** Names of the seeded (system) roles — backend `DEFAULT_ROLES`. */
const SEEDED_ROLE_NAMES = new Set(
  ['Admin', 'HR Manager', 'HR Executive', 'Manager', 'Employee', 'Field Employee', 'Field Manager'].map((n) =>
    n.toLowerCase(),
  ),
);

type NamedRole = { _id: string; name: string; isSystem?: boolean };

/**
 * A role's name as people should see it: a custom role that shares its name
 * with another role (an old custom "HR Manager" beside the system one) gets
 * "(custom)", so the two can be told apart in pickers and lists. With `all`
 * the check is against the actual roles; without it (a screen that cannot
 * list roles) against the seeded names.
 */
export function roleDisplayName(role: NamedRole, all?: readonly NamedRole[]): string {
  if (role.isSystem !== false) return role.name;
  const name = role.name.trim().toLowerCase();
  const twin = all
    ? all.some((other) => other._id !== role._id && other.name.trim().toLowerCase() === name)
    : SEEDED_ROLE_NAMES.has(name);
  return twin ? `${role.name} (custom)` : role.name;
}

/** Badge colours of the seeded roles; custom roles get a neutral badge. */
export function roleBadgeClass(slug: string | undefined): string {
  switch (slug) {
    case 'admin':
      return 'border-blue-500/20 bg-blue-500/10 text-blue-600 dark:text-blue-400';
    case 'hr_manager':
    case 'hr_executive':
      return 'border-pink-500/20 bg-pink-500/10 text-pink-600 dark:text-pink-400';
    case 'manager':
    case 'field_manager':
      return 'border-amber-500/20 bg-amber-500/10 text-amber-600 dark:text-amber-400';
    case 'employee':
    case 'field_employee':
      return 'border-emerald-500/20 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400';
    default:
      return 'border-border bg-muted text-muted-foreground';
  }
}

/** The seeded role a field employee should have. */
export const FIELD_EMPLOYEE_SLUG = 'field_employee';
/** The seeded role a new login gets by default. */
export const DEFAULT_EMPLOYEE_SLUG = 'employee';

export const rolesApi = {
  list: async (): Promise<Role[]> => {
    const { data } = await api.get<ApiOk<Role[]>>('/roles');
    return data.data;
  },
  /** Every role for a picker — needs roles.view, users.create, users.update or employees.create. */
  assignable: async (): Promise<AssignableRole[]> => {
    const { data } = await api.get<ApiOk<AssignableRole[]>>('/roles/assignable');
    return data.data;
  },
  /** Module → permission strings, sourced from the API so it stays in sync as we add features. */
  permissions: async (): Promise<Record<string, string[]>> => {
    const { data } = await api.get<ApiOk<Record<string, string[]>>>('/permissions');
    return data.data;
  },
  create: async (input: {
    name: string;
    description?: string;
    permissions: string[];
  }): Promise<Role> => {
    const { data } = await api.post<ApiOk<Role>>('/roles', input);
    return data.data;
  },
  update: async (
    id: string,
    input: { name?: string; description?: string; permissions?: string[] },
  ): Promise<Role> => {
    const { data } = await api.patch<ApiOk<Role>>(`/roles/${id}`, input);
    return data.data;
  },
  delete: async (id: string): Promise<void> => {
    await api.delete(`/roles/${id}`);
  },
};
