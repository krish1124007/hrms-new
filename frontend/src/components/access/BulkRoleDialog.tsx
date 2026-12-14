import { useEffect, useState, type ReactElement } from 'react';
import { CheckCircle2, XCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { ConfirmDialog } from '@/components/common/ConfirmDialog';
import { useBulkSetRole } from '@/hooks/use-access';
import { roleDisplayName, type AssignableRole } from '@/lib/roles.api';
import type { BulkRoleOutcome } from '@/lib/users.api';
import { RoleOptions } from './RoleOptions';

export interface RoleChangeTarget {
  userId: string;
  name: string;
  role: { _id: string; name: string; privileged: boolean } | null;
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/**
 * "Change role" for one or many people at once (People & access). One pick,
 * one save; granting or removing an admin-level role is confirmed first.
 * Each login is checked by the server on its own, so the outcome is shown
 * per person — who changed, who already had the role, and who was refused
 * and why — rather than as a single toast.
 */
export function BulkRoleDialog({
  open,
  onClose,
  people,
  roles,
  loadingRoles = false,
}: {
  open: boolean;
  onClose: () => void;
  people: RoleChangeTarget[];
  roles: AssignableRole[];
  loadingRoles?: boolean;
}): ReactElement {
  const [selected, setSelected] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [outcome, setOutcome] = useState<BulkRoleOutcome | null>(null);
  const bulk = useBulkSetRole();

  // A single person starts on their current role, a group on nothing.
  const only = people.length === 1 ? people[0] : null;
  const currentRoleId = only?.role?._id ?? null;
  useEffect(() => {
    if (open) {
      setSelected(currentRoleId ?? '');
      setConfirming(false);
      setOutcome(null);
    }
  }, [open, currentRoleId]);

  const next = roles.find((r) => r._id === selected) ?? null;
  const changes = next ? people.filter((p) => p.role?._id !== next._id) : [];
  // Granting an admin-level role, or taking one away, is confirmed (and audit-logged on the server).
  const losingAdmin = changes.filter((p) => p.role?.privileged);
  const sensitive = !!next && changes.length > 0 && (next.privileged || losingAdmin.length > 0);
  const who = only ? only.name : plural(people.length, 'person', 'people');
  const nextName = next ? roleDisplayName(next, roles) : '';

  const save = (): void => {
    if (!next || changes.length === 0) return;
    bulk.mutate(
      { userIds: people.map((p) => p.userId), roleId: next._id },
      {
        onSuccess: (data) => {
          setConfirming(false);
          setOutcome(data);
        },
        onError: () => setConfirming(false),
      },
    );
  };

  const nameOf = (userId: string): string => people.find((p) => p.userId === userId)?.name ?? userId;

  if (outcome) {
    const failures = outcome.results.filter((r): r is Extract<typeof r, { ok: false }> => !r.ok);
    return (
      <Dialog open={open} onClose={onClose} size="md">
        <DialogHeader>
          <DialogTitle>Role change — {outcome.role.name}</DialogTitle>
          <DialogDescription>
            It applies straight away. Anyone with the app open should reload it to see their new menus.
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="max-h-[60vh] space-y-3 overflow-y-auto">
          <ul className="space-y-1 text-sm">
            <li className="flex items-center gap-2">
              <CheckCircle2 className="size-4 text-success" />
              {plural(outcome.changed, 'person', 'people')} now {outcome.changed === 1 ? 'has' : 'have'} the{' '}
              {outcome.role.name} role
            </li>
            {outcome.unchanged > 0 && (
              <li className="flex items-center gap-2 text-muted-foreground">
                <CheckCircle2 className="size-4" />
                {plural(outcome.unchanged, 'person', 'people')} already had it
              </li>
            )}
            {failures.length > 0 && (
              <li className="flex items-center gap-2 text-destructive">
                <XCircle className="size-4" />
                {plural(failures.length, 'person', 'people')} not changed
              </li>
            )}
          </ul>
          {failures.length > 0 && (
            <ul aria-label="Not changed" className="divide-y divide-border rounded-md border border-border text-sm">
              {failures.map((f) => (
                <li key={f.userId} className="px-3 py-2">
                  <span className="font-medium">{nameOf(f.userId)}</span>
                  <span className="block text-xs text-muted-foreground">{f.message}</span>
                </li>
              ))}
            </ul>
          )}
        </DialogBody>
        <DialogFooter>
          <Button onClick={onClose}>Done</Button>
        </DialogFooter>
      </Dialog>
    );
  }

  return (
    <>
      <Dialog open={open && !confirming} onClose={() => !bulk.isPending && onClose()} size="md">
        <DialogHeader>
          <DialogTitle>Change role — {who}</DialogTitle>
          <DialogDescription>
            The role decides what they can see and do. Extra access given to a person stays with them. It applies
            straight away; anyone with the app open should reload it to see the new menus.
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="max-h-[60vh] space-y-3 overflow-y-auto">
          {!only && (
            <p className="text-xs text-muted-foreground">
              {people.map((p) => p.name).join(', ')}
            </p>
          )}
          {loadingRoles && <p className="text-sm text-muted-foreground">Loading roles…</p>}
          <RoleOptions
            roles={roles}
            selected={selected}
            onSelect={setSelected}
            currentRoleId={currentRoleId}
            name="bulk-role"
          />
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={bulk.isPending}>
            Cancel
          </Button>
          <Button
            onClick={() => (sensitive ? setConfirming(true) : save())}
            disabled={changes.length === 0}
            loading={bulk.isPending && !sensitive}
          >
            {only || !next ? 'Save role' : `Give ${plural(changes.length, 'person', 'people')} ${nextName}`}
          </Button>
        </DialogFooter>
      </Dialog>
      <ConfirmDialog
        open={open && confirming}
        onClose={() => setConfirming(false)}
        onConfirm={save}
        loading={bulk.isPending}
        title={next?.privileged ? `Give ${who} an admin-level role?` : `Remove ${who}'s admin-level role?`}
        description={
          <>
            {only ? (
              <>
                {only.name} goes from <strong>{only.role?.name ?? 'no role'}</strong> to <strong>{nextName}</strong>.{' '}
              </>
            ) : (
              <>
                {plural(changes.length, 'person', 'people')} get <strong>{nextName}</strong>
                {losingAdmin.length > 0 && <> ({losingAdmin.map((p) => p.name).join(', ')} lose an admin-level role)</>}
                .{' '}
              </>
            )}
            {next?.privileged
              ? 'Admin-level roles can manage logins, roles or system settings.'
              : 'They lose what their admin-level role let them manage.'}{' '}
            The change is recorded in the audit log.
          </>
        }
        confirmLabel="Change role"
        destructive={!!next?.privileged}
      />
    </>
  );
}
