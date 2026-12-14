import { useMemo, useState, type ReactElement } from 'react';
import { Link } from 'react-router-dom';
import { KeyRound, Search, Shield, ShieldCheck, UserCog, Users, X } from 'lucide-react';
import { PageHeader } from '@/components/ui/page-header';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { DataTable, type DataTableColumn } from '@/components/ui/data-table';
import { RoleBadge } from '@/components/access/RoleBadge';
import { BulkRoleDialog, type RoleChangeTarget } from '@/components/access/BulkRoleDialog';
import { ExtraAccessDialog } from '@/components/access/ExtraAccessDialog';
import {
  useAssignableRoles,
  usePeopleAccess,
  usePermissionCatalogue,
  useSetExtraAccess,
  useSetLoginRole,
} from '@/hooks/use-access';
import { usePermissions } from '@/hooks/use-permissions';
import { NAV_ACCESS } from '@/config/navigation';
import { roleDisplayName } from '@/lib/roles.api';
import { actionLabel, summariseByModule } from '@/lib/permission-labels';
import type { AccessRow } from '@/lib/users.api';
import { formatDate } from '@/lib/format';

const STATUS: Record<AccessRow['status'], { label: string; variant: 'success' | 'secondary' | 'warning' }> = {
  active: { label: 'Can sign in', variant: 'success' },
  inactive: { label: 'Sign-in blocked', variant: 'secondary' },
  invited: { label: 'Invited', variant: 'warning' },
};

const LOCKED: Record<NonNullable<AccessRow['lockedReason']>, string> = {
  self: 'Your own login — another administrator has to change it',
  more_access: 'Has permissions you do not have, so you cannot change them',
};

const NO_ROLE = '__none';

const target = (row: AccessRow): RoleChangeTarget => ({
  userId: row.userId,
  name: row.name,
  role: row.role ? { _id: row.role._id, name: row.role.name, privileged: row.role.privileged } : null,
});

/**
 * People & access: everybody who can sign in, with their role and any extra
 * access given to them personally — one place to check and change who may
 * do what. Select people to give them a role together; open a person's extra
 * access to give them a single permission without a new role.
 *
 * It also flags team managers who cannot approve their team (their role and
 * extra access lack leave or expense approval), with the one change that
 * fixes it. Reading needs `users.view`; changing needs `users.update`, and
 * the server refuses your own login and anyone with more access than you.
 */
export default function AccessPage(): ReactElement {
  const { has, hasAny } = usePermissions();
  const canEdit = has('users.update');
  const access = usePeopleAccess();
  const roles = useAssignableRoles(canEdit);
  const catalogue = usePermissionCatalogue();
  const setRole = useSetLoginRole();
  const setExtra = useSetExtraAccess();

  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState('');
  const [department, setDepartment] = useState('');
  const [status, setStatus] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [roleDialog, setRoleDialog] = useState<RoleChangeTarget[] | null>(null);
  const [extraFor, setExtraFor] = useState<AccessRow | null>(null);
  const [fixing, setFixing] = useState<string | null>(null);

  const rows = useMemo(() => access.data?.rows ?? [], [access.data]);

  // The filters offer what is actually in the list.
  const roleChoices = useMemo(() => {
    const seen = new Map<string, NonNullable<AccessRow['role']>>();
    for (const r of rows) if (r.role) seen.set(r.role._id, r.role);
    const all = [...seen.values()];
    return all
      .map((r) => ({ _id: r._id, label: roleDisplayName(r, roles.data ?? all) }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [rows, roles.data]);
  const departments = useMemo(() => {
    const seen = new Map<string, string>();
    for (const r of rows) if (r.employee?.department) seen.set(r.employee.department._id, r.employee.department.name);
    return [...seen.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [rows]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((r) => {
      if (q && ![r.name, r.email, r.employee?.employeeId ?? ''].some((v) => v.toLowerCase().includes(q))) return false;
      if (roleFilter === NO_ROLE ? r.role !== null : roleFilter && r.role?._id !== roleFilter) return false;
      if (department && r.employee?.department?._id !== department) return false;
      if (status && r.status !== status) return false;
      return true;
    });
  }, [rows, search, roleFilter, department, status]);

  const gaps = rows.filter((r) => r.approverGap);
  const selectable = visible.filter((r) => r.editable);
  const allSelected = selectable.length > 0 && selectable.every((r) => selected.has(r.userId));
  const selectedRows = rows.filter((r) => selected.has(r.userId));

  const toggle = (userId: string): void =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(userId)) next.delete(userId);
      else next.add(userId);
      return next;
    });
  const toggleAll = (): void =>
    setSelected((current) => {
      const next = new Set(current);
      for (const r of selectable) {
        if (allSelected) next.delete(r.userId);
        else next.add(r.userId);
      }
      return next;
    });

  /** Applies a manager's suggested fix: the Manager / Field Manager role, or the missing approvals as extra access. */
  const fix = (row: AccessRow): void => {
    const suggestion = row.approverGap?.suggestion;
    if (!suggestion) return;
    setFixing(row.userId);
    const done = { onSettled: () => setFixing(null) };
    if (suggestion.kind === 'role') {
      setRole.mutate(
        { userId: row.userId, roleId: suggestion.roleId, employeeName: row.name, roleName: suggestion.roleName },
        done,
      );
    } else {
      setExtra.mutate(
        {
          userId: row.userId,
          permissions: [...new Set([...row.customPermissions, ...suggestion.permissions])],
          employeeName: row.name,
        },
        done,
      );
    }
  };

  const columns: DataTableColumn<AccessRow>[] = [
    ...(canEdit
      ? [
          {
            key: 'select',
            width: '40px',
            header: (
              <input
                type="checkbox"
                aria-label="Select everyone shown"
                checked={allSelected}
                disabled={selectable.length === 0}
                onChange={toggleAll}
              />
            ),
            cell: (row: AccessRow) => (
              <input
                type="checkbox"
                aria-label={`Select ${row.name}`}
                checked={selected.has(row.userId)}
                disabled={!row.editable}
                title={row.lockedReason ? LOCKED[row.lockedReason] : undefined}
                onChange={() => toggle(row.userId)}
              />
            ),
          },
        ]
      : []),
    {
      key: 'name',
      header: 'Person',
      cell: (row) => (
        <div className="min-w-0">
          {row.employee && !row.employee.isDeleted ? (
            <Link to={`/employees/${row.employee._id}`} className="font-medium text-foreground hover:text-primary">
              {row.name}
            </Link>
          ) : (
            <p className="font-medium text-foreground">{row.name}</p>
          )}
          <p className="truncate text-xs text-muted-foreground">{row.email}</p>
          {!row.employee && <p className="text-xs text-muted-foreground">No employee record</p>}
          {row.employee?.isDeleted && <p className="text-xs text-destructive">Employee record deleted</p>}
          {row.lockedReason && canEdit && (
            <p className="text-xs text-muted-foreground">{row.lockedReason === 'self' ? 'Your own login' : 'More access than you'}</p>
          )}
        </div>
      ),
    },
    {
      key: 'code',
      header: 'Code',
      cell: (row) => <span className="font-mono text-xs">{row.employee?.employeeId ?? '—'}</span>,
    },
    {
      key: 'department',
      header: 'Department',
      cell: (row) => (
        <div className="text-sm">
          <p>{row.employee?.department?.name ?? '—'}</p>
          {row.employee?.designation && (
            <p className="text-xs text-muted-foreground">{row.employee.designation.name}</p>
          )}
        </div>
      ),
    },
    {
      key: 'role',
      header: 'Role',
      cell: (row) => (
        <div className="flex flex-wrap items-center gap-1">
          <RoleBadge role={row.role} roles={roles.data} />
          {row.role?.privileged && <Badge variant="warning">Admin-level</Badge>}
          {row.approverGap && (
            <Badge variant="warning" title="Manages a team but cannot approve its requests">
              Cannot approve team
            </Badge>
          )}
        </div>
      ),
    },
    {
      key: 'extra',
      header: 'Extra access',
      cell: (row) =>
        row.extraPermissions.length === 0 ? (
          <span className="text-muted-foreground">—</span>
        ) : (
          <ul className="space-y-0.5 text-xs">
            {summariseByModule(row.extraPermissions, catalogue.data).map((g) => (
              <li key={g.module}>
                <span className="font-medium">{g.label}:</span> {g.actions.join(', ')}
              </li>
            ))}
          </ul>
        ),
    },
    {
      key: 'status',
      header: 'Login',
      cell: (row) => (
        <div className="space-y-0.5">
          <Badge variant={STATUS[row.status]?.variant ?? 'secondary'}>{STATUS[row.status]?.label ?? row.status}</Badge>
          <p className="text-xs text-muted-foreground">
            {row.lastLogin ? `Last sign-in ${formatDate(row.lastLogin)}` : 'Never signed in'}
          </p>
        </div>
      ),
    },
    ...(canEdit
      ? [
          {
            key: 'actions',
            header: '',
            width: '210px',
            cell: (row: AccessRow) => (
              <div className="flex justify-end gap-1">
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={!row.editable}
                  title={row.lockedReason ? LOCKED[row.lockedReason] : `Change ${row.name}'s role`}
                  onClick={() => setRoleDialog([target(row)])}
                >
                  <UserCog className="size-4" /> Role
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  title={row.lockedReason ? LOCKED[row.lockedReason] : `Give ${row.name} extra access`}
                  onClick={() => setExtraFor(row)}
                >
                  <KeyRound className="size-4" /> Extra access
                </Button>
              </div>
            ),
          },
        ]
      : []),
  ];

  const filtered = !!(search || roleFilter || department || status);

  return (
    <div className="space-y-6">
      <PageHeader
        title="People & access"
        description="Who can sign in, and what each person can see and do. Change one person's role or extra access, or give many people a role at once."
        icon={ShieldCheck}
        breadcrumbs={[{ label: 'Settings', to: '/settings' }, { label: 'People & access' }]}
        actions={
          hasAny(NAV_ACCESS.roles) ? (
            <Button variant="outline" size="sm" asChild>
              <Link to="/settings/roles">
                <Shield className="size-4" /> Roles & permissions
              </Link>
            </Button>
          ) : undefined
        }
      />

      {gaps.length > 0 && (
        <Card className="border-warning/40">
          <CardHeader>
            <CardTitle className="text-base">
              {gaps.length === 1 ? '1 person manages a team' : `${gaps.length} people manage a team`} but cannot
              approve it
            </CardTitle>
            <CardDescription>
              Employees report to them, but their role does not include approving leave or expenses — so their
              team&apos;s requests wait for HR. The Manager role (Field Manager for field staff) lets them approve
              their own team only.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="divide-y divide-border">
              {gaps.map((row) => {
                const s = row.approverGap!.suggestion;
                const allowed = canEdit && row.editable && s.allowed;
                return (
                  <li key={row.userId} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0 text-sm">
                      <p className="font-medium">
                        {row.name}{' '}
                        <span className="font-mono text-xs text-muted-foreground">{row.employee?.employeeId}</span>
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {row.directReports} direct {row.directReports === 1 ? 'report' : 'reports'} · role{' '}
                        {row.role ? roleDisplayName(row.role, roles.data) : 'none'} · cannot approve{' '}
                        {row.approverGap!.missing.map((p) => (p.startsWith('leaves') ? 'leave' : 'expenses')).join(' or ')}
                      </p>
                    </div>
                    {canEdit && (
                      <Button
                        size="sm"
                        className="shrink-0"
                        disabled={!allowed || (fixing !== null && fixing !== row.userId)}
                        loading={fixing === row.userId}
                        title={
                          row.lockedReason
                            ? LOCKED[row.lockedReason]
                            : !s.allowed
                              ? 'This includes permissions you do not have'
                              : undefined
                        }
                        onClick={() => fix(row)}
                      >
                        {s.kind === 'role'
                          ? `Give ${s.roleName} role`
                          : `Add approval access (${s.permissions.map(actionLabel).join(', ').toLowerCase()})`}
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          </CardContent>
        </Card>
      )}
      {(access.data?.managersWithoutLogin.length ?? 0) > 0 && (
        <p className="text-sm text-muted-foreground">
          Also managing a team without any login (so nobody approves for them):{' '}
          {access.data!.managersWithoutLogin.map((m, i) => (
            <span key={m._id}>
              {i > 0 && ', '}
              <Link to={`/employees/${m._id}`} className="text-primary hover:underline">
                {m.name}
              </Link>
            </span>
          ))}
          .
        </p>
      )}

      <div className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4 shadow-card">
        <div className="grid grid-cols-1 gap-2 md:grid-cols-4">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              placeholder="Search name, e-mail or code…"
              aria-label="Search people"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-9"
            />
          </div>
          <Select aria-label="Filter by role" value={roleFilter} onChange={(e) => setRoleFilter(e.target.value)}>
            <option value="">All roles</option>
            {roleChoices.map((r) => (
              <option key={r._id} value={r._id}>
                {r.label}
              </option>
            ))}
            <option value={NO_ROLE}>No role</option>
          </Select>
          <Select aria-label="Filter by department" value={department} onChange={(e) => setDepartment(e.target.value)}>
            <option value="">All departments</option>
            {departments.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </Select>
          <Select aria-label="Filter by login status" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">Any login status</option>
            <option value="active">Can sign in</option>
            <option value="inactive">Sign-in blocked</option>
            <option value="invited">Invited</option>
          </Select>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
          <span className="flex items-center gap-1.5">
            <Users className="size-4" />
            {filtered ? `${visible.length} of ${rows.length} people` : `${rows.length} people with a login`}
          </span>
          {canEdit && selected.size > 0 && (
            <span className="flex flex-wrap items-center gap-2">
              <span className="font-medium text-foreground">{selected.size} selected</span>
              <Button size="sm" onClick={() => setRoleDialog(selectedRows.map(target))}>
                <UserCog className="size-4" /> Change role
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setSelected(new Set())}>
                <X className="size-4" /> Clear
              </Button>
            </span>
          )}
        </div>
      </div>

      <DataTable
        columns={columns}
        data={visible}
        loading={access.isLoading}
        error={access.error}
        onRetry={() => void access.refetch()}
        rowKey={(r) => r.userId}
        emptyTitle={filtered ? 'Nobody matches these filters' : 'No logins yet'}
      />

      {roleDialog && (
        <BulkRoleDialog
          open
          onClose={() => {
            setRoleDialog(null);
            setSelected(new Set());
          }}
          people={roleDialog}
          roles={roles.data ?? []}
          loadingRoles={roles.isLoading}
        />
      )}
      {extraFor && (
        <ExtraAccessDialog
          open
          onClose={() => setExtraFor(null)}
          userId={extraFor.userId}
          name={extraFor.name}
          readOnly={!extraFor.editable}
        />
      )}
    </div>
  );
}
