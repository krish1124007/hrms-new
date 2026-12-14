import { describe, expect, it } from 'vitest';
import { actionLabel, isPrivilegedPermission, summariseByModule } from './permission-labels';
import { roleDisplayName } from './roles.api';

describe('permission labels', () => {
  it('summarises permissions by module, in catalogue order', () => {
    const catalogue = { leaves: ['leaves.approve', 'leaves.approve_all'], expenses: ['expenses.approve'] };
    expect(summariseByModule(['expenses.approve', 'leaves.approve_all', 'leaves.approve'], catalogue)).toEqual([
      { module: 'leaves', label: 'Leaves', actions: ['Approve all', 'Approve'] },
      { module: 'expenses', label: 'Expenses', actions: ['Approve'] },
    ]);
    // Without a catalogue: by the prefix before the dot.
    expect(summariseByModule(['field.view'])).toEqual([{ module: 'field', label: 'Field Visits', actions: ['View'] }]);
    expect(actionLabel('leaves.approve_all')).toBe('Approve all');
  });

  it('marks the admin-level ones', () => {
    expect(['users.update', 'roles.view', 'settings.manage', 'backups.manage', '*'].every(isPrivilegedPermission)).toBe(true);
    expect(['leaves.approve', 'backups.view', 'employees.update'].some(isPrivilegedPermission)).toBe(false);
  });
});

describe('roleDisplayName', () => {
  const system = { _id: 'a', name: 'HR Manager', isSystem: true };
  const custom = { _id: 'b', name: 'HR Manager', isSystem: false };
  const other = { _id: 'c', name: 'Accountant', isSystem: false };

  it('adds "(custom)" only to a custom role that shares its name', () => {
    const all = [system, custom, other];
    expect(roleDisplayName(system, all)).toBe('HR Manager');
    expect(roleDisplayName(custom, all)).toBe('HR Manager (custom)');
    expect(roleDisplayName(other, all)).toBe('Accountant');
    expect(roleDisplayName(custom, [custom])).toBe('HR Manager');
  });

  it('without the role list, compares with the seeded role names', () => {
    expect(roleDisplayName(custom)).toBe('HR Manager (custom)');
    expect(roleDisplayName(other)).toBe('Accountant');
    expect(roleDisplayName({ _id: 'd', name: 'Manager' })).toBe('Manager');
  });
});
