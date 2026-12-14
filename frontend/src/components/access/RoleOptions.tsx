import type { ReactElement } from 'react';
import { Badge } from '@/components/ui/badge';
import { roleDisplayName, roleFieldScope, type AssignableRole } from '@/lib/roles.api';
import { cn } from '@/lib/utils';

/**
 * The role picker's list: every role with its description and what it opens,
 * everyday roles first and admin-level ones last. Roles carrying permissions
 * the signed-in user does not hold are listed but cannot be chosen (the
 * server would refuse them). Used by the profile's Change role dialog and the
 * People & access page.
 */
export function RoleOptions({
  roles,
  selected,
  onSelect,
  currentRoleId = null,
  name = 'login-role',
}: {
  roles: AssignableRole[];
  selected: string;
  onSelect: (roleId: string) => void;
  /** Marked "Current" and always selectable (keeping it is no change). */
  currentRoleId?: string | null;
  /** The radio group's input name. */
  name?: string;
}): ReactElement {
  return (
    <div role="radiogroup" aria-label="Role" className="space-y-2">
      {[...roles]
        .sort((a, b) => Number(a.privileged) - Number(b.privileged))
        .map((r) => {
          const isCurrent = r._id === currentRoleId;
          const disabled = !r.assignable && !isCurrent;
          const field = roleFieldScope(r);
          const label = roleDisplayName(r, roles);
          return (
            <label
              key={r._id}
              className={cn(
                'flex items-start gap-3 rounded-md border p-3 transition-colors',
                selected === r._id ? 'border-primary bg-primary/5' : 'border-border',
                disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer hover:bg-muted/40',
              )}
            >
              <input
                type="radio"
                name={name}
                className="mt-1"
                value={r._id}
                checked={selected === r._id}
                disabled={disabled}
                onChange={() => onSelect(r._id)}
              />
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-1.5">
                  <span className="text-sm font-medium">{label}</span>
                  {label !== r.name && <span className="font-mono text-[11px] text-muted-foreground">{r.slug}</span>}
                  {isCurrent && <Badge variant="secondary">Current</Badge>}
                  {r.privileged && <Badge variant="warning">Admin-level</Badge>}
                  {field && <Badge variant="outline">{field}</Badge>}
                </span>
                {r.description && <span className="mt-0.5 block text-xs text-muted-foreground">{r.description}</span>}
                {disabled && (
                  <span className="mt-0.5 block text-xs text-muted-foreground">
                    Includes permissions you do not have, so you cannot give it.
                  </span>
                )}
              </span>
            </label>
          );
        })}
    </div>
  );
}
