import type { ReactElement } from 'react';
import { roleBadgeClass, roleDisplayName } from '@/lib/roles.api';
import { cn } from '@/lib/utils';

/**
 * A login's role as a small coloured badge. `roles` (when the screen has the
 * role list) tells a custom role apart from a system role of the same name.
 */
export function RoleBadge({
  role,
  roles,
  className,
}: {
  role: { _id: string; name: string; slug: string; isSystem?: boolean } | null | undefined;
  roles?: ReadonlyArray<{ _id: string; name: string; isSystem?: boolean }>;
  className?: string;
}): ReactElement {
  if (!role) {
    return (
      <span className={cn('inline-flex items-center rounded-full border border-dashed px-2 py-0.5 text-xs text-muted-foreground', className)}>
        No role
      </span>
    );
  }
  return (
    <span
      title={role.slug}
      className={cn(
        'inline-flex items-center whitespace-nowrap rounded-full border px-2 py-0.5 text-xs font-medium',
        roleBadgeClass(role.isSystem === false ? undefined : role.slug),
        className,
      )}
    >
      {roleDisplayName(role, roles)}
    </span>
  );
}
