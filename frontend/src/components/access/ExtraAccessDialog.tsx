import { useEffect, useMemo, useState, type ReactElement } from 'react';
import { AlertTriangle, Loader2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useLoginDetails, usePermissionCatalogue, useSetExtraAccess } from '@/hooks/use-access';
import { usePermissions } from '@/hooks/use-permissions';
import {
  actionLabel,
  isPrivilegedPermission,
  moduleLabel,
  permissionHint,
  summariseByModule,
} from '@/lib/permission-labels';
import { cn } from '@/lib/utils';

const sameSet = (a: ReadonlySet<string>, b: readonly string[]): boolean =>
  a.size === new Set(b).size && b.every((p) => a.has(p));

/**
 * "Extra access" for one person: permissions given to them on top of their
 * role (`customPermissions`), grouped by module. What the role already gives
 * is shown ticked and cannot be unticked here — change the role for that.
 * Permissions the signed-in user does not hold cannot be given (the server
 * refuses them); your own login is read-only.
 */
export function ExtraAccessDialog({
  open,
  onClose,
  userId,
  name,
  readOnly = false,
}: {
  open: boolean;
  onClose: () => void;
  userId: string;
  name: string;
  /** Your own login, or someone with more access than you: shown, not editable. */
  readOnly?: boolean;
}): ReactElement {
  const login = useLoginDetails(userId, open);
  const catalogue = usePermissionCatalogue(open);
  const { has } = usePermissions();
  const save = useSetExtraAccess();

  const stored = useMemo(() => login.data?.customPermissions ?? [], [login.data]);
  const [extra, setExtra] = useState<Set<string>>(new Set());
  useEffect(() => {
    if (open) setExtra(new Set(stored));
  }, [open, stored]);

  const rolePermissions = login.data?.role?.permissions ?? [];
  const wildcard = rolePermissions.includes('*');
  const fromRole = (p: string): boolean => wildcard || rolePermissions.includes(p);

  const added = [...extra].filter((p) => !stored.includes(p));
  const removed = stored.filter((p) => !extra.has(p));
  const changed = !sameSet(extra, stored);
  const addsAdminLevel = added.some(isPrivilegedPermission);

  const toggle = (p: string): void =>
    setExtra((current) => {
      const next = new Set(current);
      if (next.has(p)) next.delete(p);
      else next.add(p);
      return next;
    });

  const onSave = (): void =>
    save.mutate(
      // Names the role already gives, or retired ones, stay as they were stored.
      { userId, permissions: [...extra], employeeName: name },
      { onSuccess: onClose },
    );

  const loading = login.isLoading || catalogue.isLoading;

  return (
    <Dialog open={open} onClose={() => !save.isPending && onClose()} size="lg">
      <DialogHeader>
        <DialogTitle>Extra access — {name}</DialogTitle>
        <DialogDescription>
          Give {name} something their role does not include — for example approving their team&apos;s leave —
          without changing their role. Ticked and greyed out: already in their role
          {login.data?.role ? ` (${login.data.role.name})` : ''}.
        </DialogDescription>
      </DialogHeader>
      <DialogBody className="max-h-[60vh] space-y-4 overflow-y-auto">
        {loading && (
          <div className="flex h-32 items-center justify-center">
            <Loader2 className="size-5 animate-spin text-muted-foreground" />
          </div>
        )}
        {login.isError && <p className="text-sm text-destructive">Could not load {name}&apos;s access.</p>}
        {wildcard && (
          <p className="rounded-md border border-border bg-muted/40 p-3 text-sm text-muted-foreground">
            Their role ({login.data?.role?.name}) already gives full access to everything, so there is nothing
            extra to give.
          </p>
        )}
        {readOnly && !wildcard && login.data && (
          <p className="text-xs text-muted-foreground">
            You cannot change this login&apos;s access: it is your own, or it has permissions you do not have.
          </p>
        )}
        {!loading && login.data && catalogue.data && (
          <div className="space-y-4">
            {Object.entries(catalogue.data).map(([module, perms]) => (
              <fieldset key={module} className="space-y-1.5">
                <legend className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  {moduleLabel(module)}
                </legend>
                <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                  {perms.map((p) => {
                    const inRole = fromRole(p);
                    const held = has(p);
                    const checked = inRole || extra.has(p);
                    // Unticking is always allowed; ticking needs the permission yourself.
                    const disabled = readOnly || inRole || (!held && !extra.has(p));
                    const reason = inRole
                      ? 'Already in their role'
                      : !held && !extra.has(p)
                        ? 'You do not have this permission, so you cannot give it'
                        : undefined;
                    return (
                      <label
                        key={p}
                        title={reason ?? p}
                        className={cn(
                          'flex items-start gap-2 rounded-md border px-2.5 py-2 text-sm',
                          extra.has(p) && !inRole ? 'border-primary bg-primary/5' : 'border-border',
                          disabled ? 'cursor-not-allowed' : 'cursor-pointer hover:bg-muted/40',
                          disabled && !inRole && 'opacity-60',
                        )}
                      >
                        <input
                          type="checkbox"
                          className="mt-0.5"
                          checked={checked}
                          disabled={disabled}
                          onChange={() => toggle(p)}
                          aria-label={`${moduleLabel(module)}: ${actionLabel(p)}`}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="flex flex-wrap items-center gap-1.5">
                            <span className="font-medium">{actionLabel(p)}</span>
                            {inRole && <Badge variant="secondary">In role</Badge>}
                            {isPrivilegedPermission(p) && <Badge variant="warning">Admin-level</Badge>}
                          </span>
                          <span className="block text-xs text-muted-foreground">{permissionHint(p)}</span>
                        </span>
                      </label>
                    );
                  })}
                </div>
              </fieldset>
            ))}
          </div>
        )}
      </DialogBody>
      <DialogFooter className="flex-col items-stretch gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0 text-xs text-muted-foreground">
          {changed ? (
            <>
              {added.length > 0 && (
                <p>
                  Adds:{' '}
                  {summariseByModule(added, catalogue.data)
                    .map((g) => `${g.label} (${g.actions.join(', ')})`)
                    .join('; ')}
                </p>
              )}
              {removed.length > 0 && (
                <p>
                  Removes:{' '}
                  {summariseByModule(removed, catalogue.data)
                    .map((g) => `${g.label} (${g.actions.join(', ')})`)
                    .join('; ')}
                </p>
              )}
              {addsAdminLevel && (
                <p className="mt-1 flex items-center gap-1 text-warning">
                  <AlertTriangle className="size-3.5" /> Admin-level access lets them manage logins, roles or
                  settings. The change is recorded in the audit log.
                </p>
              )}
            </>
          ) : (
            <p>No changes.</p>
          )}
        </div>
        <div className="flex shrink-0 justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={save.isPending}>
            Cancel
          </Button>
          <Button onClick={onSave} disabled={!changed || readOnly || wildcard} loading={save.isPending}>
            Save extra access
          </Button>
        </div>
      </DialogFooter>
    </Dialog>
  );
}
