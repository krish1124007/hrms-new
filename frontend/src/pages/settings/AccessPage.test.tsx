import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '@/lib/query-client';
import { rolesApi, type AssignableRole } from '@/lib/roles.api';
import { usersApi, type AccessRow } from '@/lib/users.api';
import { useAuthStore } from '@/stores/auth.store';
import AccessPage from './AccessPage';

vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), warning: vi.fn() }) }));
vi.mock('@/lib/roles.api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/roles.api')>();
  return { ...actual, rolesApi: { ...actual.rolesApi, assignable: vi.fn(), permissions: vi.fn() } };
});
vi.mock('@/lib/users.api', () => ({
  usersApi: { access: vi.fn(), bulkSetRole: vi.fn(), setRole: vi.fn(), setCustomPermissions: vi.fn(), get: vi.fn() },
}));

const role = (slug: string, name: string, extra: Partial<AssignableRole> = {}): AssignableRole => ({
  _id: `r-${slug}`,
  name,
  slug,
  description: `${name} description`,
  isSystem: true,
  assignable: true,
  fieldAccess: false,
  fieldManage: false,
  privileged: false,
  ...extra,
});

const ROLES: AssignableRole[] = [
  role('admin', 'Admin', { privileged: true }),
  role('hr_manager', 'HR Manager', { privileged: true }),
  role('hr-manager', 'HR Manager', { isSystem: false, privileged: true }),
  role('manager', 'Manager'),
  role('employee', 'Employee'),
  role('field_employee', 'Field Employee', { fieldAccess: true }),
  role('field_manager', 'Field Manager', { fieldAccess: true }),
];

const roleRef = (slug: string, privileged = false) => {
  const r = ROLES.find((x) => x.slug === slug)!;
  return { _id: r._id, name: r.name, slug: r.slug, isSystem: r.isSystem, privileged };
};

function row(name: string, extra: Partial<AccessRow> = {}): AccessRow {
  const id = name.toLowerCase().replace(/\s+/g, '-');
  return {
    userId: `u-${id}`,
    name,
    email: `${id}@example.com`,
    status: 'active',
    lastLogin: '2026-12-10T10:00:00.000Z',
    role: roleRef('employee'),
    customPermissions: [],
    extraPermissions: [],
    employee: {
      _id: `e-${id}`,
      employeeId: `EMP-${id.slice(0, 3).toUpperCase()}`,
      status: 'active',
      isFieldStaff: false,
      isDeleted: false,
      department: { _id: 'd-sales', name: 'Sales' },
      designation: { _id: 'g-exec', name: 'Executive' },
    },
    directReports: 0,
    canApprove: { leaves: false, expenses: false },
    approverGap: null,
    editable: true,
    lockedReason: null,
    ...extra,
  };
}

const ROWS: AccessRow[] = [
  row('Owner Admin', { role: roleRef('admin', true), employee: null, lockedReason: 'self', editable: false }),
  row('Ajay Danidhariya', {
    directReports: 1,
    approverGap: {
      missing: ['leaves.approve', 'expenses.approve'],
      suggestion: { kind: 'role', roleId: 'r-manager', roleName: 'Manager', roleSlug: 'manager', allowed: true },
    },
  }),
  row('Parth Savajadiya', {
    role: roleRef('field_employee'),
    customPermissions: ['assets.view'],
    extraPermissions: ['assets.view'],
    employee: { ...row('x').employee!, _id: 'e-parth', employeeId: 'EMP-0025', isFieldStaff: true, department: { _id: 'd-field', name: 'Field' } },
    directReports: 2,
    approverGap: {
      missing: ['leaves.approve', 'expenses.approve'],
      suggestion: { kind: 'role', roleId: 'r-field_manager', roleName: 'Field Manager', roleSlug: 'field_manager', allowed: true },
    },
  }),
  row('Accounts Head', {
    customPermissions: ['payroll.process'],
    role: { _id: 'r-hr-manager', name: 'HR Manager', slug: 'hr-manager', isSystem: false, privileged: true },
    directReports: 1,
    canApprove: { leaves: true, expenses: false },
    approverGap: { missing: ['expenses.approve'], suggestion: { kind: 'permissions', permissions: ['expenses.approve'], allowed: true } },
  }),
  row('Ravi Kumar'),
];

function signIn(permissions: string[], userId = 'u-owner-admin'): void {
  useAuthStore.getState().setSession({
    user: { _id: userId, email: 'me@example.com', role: { slug: 'x', name: 'X', permissions } },
  });
}

function renderPage(): void {
  render(
    <QueryClientProvider client={createAppQueryClient()}>
      <MemoryRouter>
        <AccessPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const table = (): HTMLElement => screen.getByRole('table');

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(usersApi.access).mockResolvedValue({ rows: ROWS, managersWithoutLogin: [] });
  vi.mocked(rolesApi.assignable).mockResolvedValue(ROLES);
  vi.mocked(rolesApi.permissions).mockResolvedValue({ assets: ['assets.view', 'assets.manage'] });
  vi.mocked(usersApi.setRole).mockResolvedValue({} as never);
  vi.mocked(usersApi.setCustomPermissions).mockResolvedValue({} as never);
});

afterEach(() => {
  useAuthStore.getState().clear();
});

describe('AccessPage', () => {
  it('lists every login with role, extra access and login status; your own login cannot be selected', async () => {
    signIn(['*']);
    renderPage();
    const ravi = (await within(await screen.findByRole('table')).findByText('Ravi Kumar')).closest('tr')!;
    expect(within(ravi).getByText('Employee')).toBeInTheDocument();
    expect(within(ravi).getByText('Sales')).toBeInTheDocument();
    expect(within(ravi).getByText('Can sign in')).toBeInTheDocument();

    const parth = within(table()).getByText('Parth Savajadiya').closest('tr')!;
    expect(parth).toHaveTextContent('Assets: View');

    // The duplicate "HR Manager": the custom one says so.
    const accounts = within(table()).getByText('Accounts Head').closest('tr')!;
    expect(within(accounts).getByText('HR Manager (custom)')).toBeInTheDocument();

    expect(screen.getByRole('checkbox', { name: 'Select Owner Admin' })).toBeDisabled();
    expect(screen.getByText('5 people with a login')).toBeInTheDocument();
  });

  it('filters by role and search', async () => {
    signIn(['*']);
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('Ravi Kumar', { selector: 'a' });

    await user.selectOptions(screen.getByRole('combobox', { name: /filter by role/i }), 'r-field_employee');
    expect(within(table()).queryByText('Ravi Kumar')).toBeNull();
    expect(within(table()).getByText('Parth Savajadiya')).toBeInTheDocument();
    expect(screen.getByText('1 of 5 people')).toBeInTheDocument();

    await user.selectOptions(screen.getByRole('combobox', { name: /filter by role/i }), '');
    await user.type(screen.getByRole('textbox', { name: /search people/i }), 'ravi');
    expect(within(table()).getByText('Ravi Kumar')).toBeInTheDocument();
    expect(within(table()).queryByText('Parth Savajadiya')).toBeNull();
  });

  it('gives several people a role at once and shows who was not changed', async () => {
    signIn(['*']);
    vi.mocked(usersApi.bulkSetRole).mockResolvedValue({
      role: { _id: 'r-field_employee', name: 'Field Employee', slug: 'field_employee' },
      changed: 1,
      unchanged: 0,
      failed: 1,
      results: [
        { userId: 'u-ravi-kumar', ok: true, changed: true },
        { userId: 'u-ajay-danidhariya', ok: false, code: 'FORBIDDEN', message: 'You cannot modify a user who holds permissions you do not have' },
      ],
    });
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole('checkbox', { name: 'Select Ravi Kumar' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select Ajay Danidhariya' }));
    expect(screen.getByText('2 selected')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^change role$/i }));

    const dialog = await screen.findByRole('dialog', { name: /change role — 2 people/i });
    // Both HR Manager roles are offered, told apart.
    expect(within(dialog).getByText('HR Manager (custom)')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('radio', { name: /field employee/i }));
    await user.click(within(dialog).getByRole('button', { name: /give 2 people field employee/i }));

    await waitFor(() =>
      // In the table's order.
      expect(usersApi.bulkSetRole).toHaveBeenCalledWith(['u-ajay-danidhariya', 'u-ravi-kumar'], 'r-field_employee'),
    );
    const result = await screen.findByRole('dialog', { name: /role change — field employee/i });
    expect(result).toHaveTextContent('1 person now has the Field Employee role');
    const notChanged = within(result).getByRole('list', { name: /not changed/i });
    expect(notChanged).toHaveTextContent('Ajay Danidhariya');
    expect(notChanged).toHaveTextContent(/permissions you do not have/);
  });

  it('asks before giving an admin-level role in bulk', async () => {
    signIn(['*']);
    vi.mocked(usersApi.bulkSetRole).mockResolvedValue({
      role: { _id: 'r-hr_manager', name: 'HR Manager', slug: 'hr_manager' },
      changed: 1,
      unchanged: 0,
      failed: 0,
      results: [{ userId: 'u-ravi-kumar', ok: true, changed: true }],
    });
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('checkbox', { name: 'Select Ravi Kumar' }));
    await user.click(screen.getByRole('button', { name: /^change role$/i }));
    const dialog = await screen.findByRole('dialog', { name: /change role — ravi kumar/i });
    const radios = within(dialog).getAllByRole('radio', { name: /hr manager/i });
    await user.click(radios.find((r) => (r as HTMLInputElement).value === 'r-hr_manager')!);
    await user.click(within(dialog).getByRole('button', { name: /save role/i }));

    const confirm = await screen.findByRole('dialog', { name: /give ravi kumar an admin-level role/i });
    expect(usersApi.bulkSetRole).not.toHaveBeenCalled();
    await user.click(within(confirm).getByRole('button', { name: /change role/i }));
    await waitFor(() => expect(usersApi.bulkSetRole).toHaveBeenCalledWith(['u-ravi-kumar'], 'r-hr_manager'));
  });

  it('flags team managers who cannot approve, with the one-click fix', async () => {
    signIn(['*']);
    const user = userEvent.setup();
    renderPage();
    expect(await screen.findByText(/3 people manage a team/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Give Manager role' }));
    await waitFor(() => expect(usersApi.setRole).toHaveBeenCalledWith('u-ajay-danidhariya', 'r-manager'));

    // Field staff get Field Manager.
    expect(screen.getByRole('button', { name: 'Give Field Manager role' })).toBeInTheDocument();

    // A custom role the Manager role would shrink: the missing approval is added as extra access, keeping the rest.
    await user.click(screen.getByRole('button', { name: /add approval access/i }));
    await waitFor(() =>
      expect(usersApi.setCustomPermissions).toHaveBeenCalledWith('u-accounts-head', ['payroll.process', 'expenses.approve']),
    );
  });

  it('is read-only without users.update', async () => {
    signIn(['users.view']);
    renderPage();
    await screen.findByText('Ravi Kumar', { selector: 'a' });
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('button', { name: /give manager role/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /extra access/i })).toBeNull();
    expect(rolesApi.assignable).not.toHaveBeenCalled();
  });
});
