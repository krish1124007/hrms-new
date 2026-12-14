/**
 * Words for permission names (`module.action`, backend `config/permissions.ts`)
 * where people pick or read them one by one — the Extra access editor and the
 * People & access table. The Roles page keeps the raw action names.
 */

/** What the less obvious permissions actually let someone do. */
const HINTS: Record<string, string> = {
  'attendance.checkin': 'Check in and out',
  'attendance.view': 'See attendance (managers: their team)',
  'attendance.approve': "Approve their team's attendance corrections",
  'attendance.manage': "Correct anyone's attendance",
  'attendance.config': 'Attendance settings, sites and geofences',
  'leaves.view': 'Own leave and balances',
  'leaves.create': 'Apply for leave',
  'leaves.update': 'Leave types and balances',
  'leaves.approve': "Approve their team's leave",
  'leaves.approve_all': "Approve anyone's leave",
  'expenses.view': 'Own expense claims',
  'expenses.create': 'Submit expense claims',
  'expenses.update': 'Edit own draft claims',
  'expenses.delete': 'Delete own draft claims',
  'expenses.approve': "Approve their team's expense claims",
  'expenses.approve_all': "Approve anyone's expense claims",
  'expenses.config': 'Expense categories and limits',
  'overtime.view': "See their team's overtime",
  'overtime.approve': "Approve their team's overtime",
  'overtime.approve_all': "Approve anyone's overtime",
  'payroll.view': 'Own payslips',
  'payroll.process': 'Run payroll',
  'payroll.config': 'Salary components and structures',
  'employees.view': 'See employees (managers: their team)',
  'employees.update': 'Edit employee records, pay included',
  'users.view': 'See logins and their access',
  'users.update': 'Change logins, roles, passwords and access',
  'field.view': 'Field Visits: own visits (and their team’s)',
  'field.manage': 'Field Visits: everyone, and the settings',
  'policies.view': 'Read HR policies',
  'settings.manage': 'System settings',
};

const MODULE_NAMES: Record<string, string> = {
  hr: 'HR',
  field: 'Field Visits',
  audit: 'Audit log',
};

const capitalise = (s: string): string => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

/** `leaves` → "Leaves", `field` → "Field Visits". */
export function moduleLabel(module: string): string {
  return MODULE_NAMES[module] ?? module.split(/[-_]/).map(capitalise).join(' ');
}

/** The action part in words: `leaves.approve_all` → "Approve all". */
export function actionLabel(permission: string): string {
  return capitalise(permission.split('.').slice(1).join('.').replace(/_/g, ' '));
}

/** A one-line explanation, or the action in words when there is none. */
export function permissionHint(permission: string): string {
  return HINTS[permission] ?? actionLabel(permission);
}

/** The module a permission belongs to: the catalogue's group, else the prefix before the dot. */
export function moduleOf(permission: string, catalogue?: Record<string, string[]>): string {
  if (catalogue) {
    for (const [module, names] of Object.entries(catalogue)) if (names.includes(permission)) return module;
  }
  return permission.split('.')[0] ?? permission;
}

/** Permissions grouped by module, in catalogue order when there is one: "Leaves: Approve · Expenses: Approve". */
export function summariseByModule(
  permissions: readonly string[],
  catalogue?: Record<string, string[]>,
): Array<{ module: string; label: string; actions: string[] }> {
  const groups = new Map<string, string[]>();
  for (const p of permissions) {
    const module = moduleOf(p, catalogue);
    groups.set(module, [...(groups.get(module) ?? []), actionLabel(p)]);
  }
  const order = catalogue ? Object.keys(catalogue) : [];
  return [...groups.entries()]
    .sort(([a], [b]) => {
      const ia = order.indexOf(a);
      const ib = order.indexOf(b);
      return (ia === -1 ? Infinity : ia) - (ib === -1 ? Infinity : ib) || a.localeCompare(b);
    })
    .map(([module, actions]) => ({ module, label: moduleLabel(module), actions }));
}

/** Admin-level permissions: they change who may do what, or the system itself (backend `isPrivilegedRole`). */
export function isPrivilegedPermission(permission: string): boolean {
  return (
    permission === '*' ||
    ['users.', 'roles.', 'settings.'].some((prefix) => permission.startsWith(prefix)) ||
    permission === 'backups.manage'
  );
}
