import { useState, type ReactElement } from 'react';
import { Lock, Plus, X } from 'lucide-react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { PageHeader } from '@/components/ui/page-header';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { DataTable, Pagination, type DataTableColumn } from '@/components/ui/data-table';
import { RejectionReason } from '@/components/common/RejectionReason';
import { ExpandableText } from '@/components/common/ExpandableText';
import {
  Dialog,
  DialogBody,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  useMyLeaveBalances,
  useMyLeaveRequests,
  useApplyLeave,
  useCancelLeave,
  useLeaveTypes,
} from '@/hooks/use-leaves';
import type { LeaveRequest, LeaveStatus } from '@/lib/leaves.api';
import { businessDayKey, todayKey } from '@/lib/business-day';
import { formatDate } from '@/lib/format';
import { isNoEmployeeProfileError } from '@/lib/api-error';
import { useMyEmployeeProfile } from '@/hooks/use-my-profile';
import { NoEmployeeProfileNotice } from '@/components/common/NoEmployeeProfile';

const PAGE_SIZE = 20;

const STATUS_VARIANT: Record<LeaveStatus, 'success' | 'warning' | 'destructive' | 'secondary'> = {
  approved: 'success',
  pending: 'warning',
  rejected: 'destructive',
  cancelled: 'secondary',
};

/**
 * An approved leave can be withdrawn by its owner only until the day it
 * starts — after that only HR can cancel it. A pending one can always be.
 */
function withdrawBlockedReason(r: LeaveRequest): string | null {
  if (r.status !== 'approved') return null;
  return businessDayKey(r.startDate) <= todayKey()
    ? 'This leave has started — ask HR to cancel it'
    : null;
}

const schema = z.object({
  leaveTypeId: z.string().min(1, 'Select a leave type'),
  startDate: z.string().min(1),
  endDate: z.string().min(1),
  isHalfDay: z.boolean().default(false),
  halfDayType: z.enum(['first_half', 'second_half']).optional(),
  reason: z.string().min(1, 'Reason is required'),
});
type FormValues = z.infer<typeof schema>;

export default function MyLeavesPage(): ReactElement {
  // The business (IST) year.
  const year = Number(todayKey().slice(0, 4));
  const [page, setPage] = useState(1);
  const { data: balances } = useMyLeaveBalances(year);
  // The server marks paid balances while the employee is on probation.
  const probationUntil = (balances?.data ?? []).find((b) => b.lockedUntil)?.lockedUntil;
  const {
    data: requests,
    isLoading,
    error,
    refetch,
  } = useMyLeaveRequests({ page, limit: PAGE_SIZE });
  const me = useMyEmployeeProfile();
  // Someone without an employee record (e.g. the seeded admin) has no leaves.
  const noProfile = me.noProfile || isNoEmployeeProfileError(error);
  const { data: types } = useLeaveTypes({ isActive: true, limit: 100 });
  const apply = useApplyLeave();
  const cancel = useCancelLeave();

  const [open, setOpen] = useState(false);
  const {
    register,
    handleSubmit,
    reset,
    watch,
    formState: { errors },
  } = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: { isHalfDay: false },
  });
  const isHalfDay = watch('isHalfDay');

  const openDialog = (): void => {
    reset({ leaveTypeId: '', startDate: '', endDate: '', isHalfDay: false, reason: '' });
    setOpen(true);
  };

  const onSubmit = (v: FormValues): void => {
    apply.mutate(
      {
        leaveTypeId: v.leaveTypeId,
        startDate: v.startDate,
        endDate: v.endDate,
        isHalfDay: v.isHalfDay,
        halfDayType: v.isHalfDay ? v.halfDayType : undefined,
        reason: v.reason,
      },
      { onSuccess: () => setOpen(false) },
    );
  };

  const columns: DataTableColumn<LeaveRequest>[] = [
    {
      key: 'type',
      header: 'Type',
      cell: (r) => {
        const lt = typeof r.leaveTypeId === 'object' ? r.leaveTypeId : null;
        return lt ? (
          <span className="flex items-center gap-2">
            <span className="size-2 rounded-full" style={{ backgroundColor: lt.color }} />
            {lt.name}
          </span>
        ) : (
          '—'
        );
      },
    },
    {
      key: 'period',
      header: 'Period',
      cell: (r) =>
        `${formatDate(r.startDate)} → ${formatDate(r.endDate)}`,
    },
    { key: 'days', header: 'Days', cell: (r) => r.days },
    {
      key: 'reason',
      header: 'Reason',
      cell: (r) => <ExpandableText text={r.reason} title="Leave reason" />,
    },
    {
      key: 'status',
      header: 'Status',
      cell: (r) => (
        <div className="flex flex-col gap-1">
          <Badge variant={STATUS_VARIANT[r.status]}>{r.status}</Badge>
          {r.status === 'rejected' && (
            <RejectionReason reason={r.rejectedReason} title="Why your leave was rejected" />
          )}
          {r.status === 'cancelled' && (
            <RejectionReason reason={r.cancelReason} title="Why your leave was cancelled" />
          )}
        </div>
      ),
    },
    {
      key: 'actions',
      header: '',
      width: '90px',
      cell: (r) => {
        if (r.status !== 'pending' && r.status !== 'approved') return null;
        const blocked = withdrawBlockedReason(r);
        return (
          <button
            onClick={() => {
              if (confirm('Cancel this leave request?')) cancel.mutate({ id: r._id });
            }}
            disabled={!!blocked || (cancel.isPending && cancel.variables?.id === r._id)}
            className="rounded-md p-1.5 text-muted-foreground hover:bg-destructive/10 hover:text-destructive disabled:cursor-not-allowed disabled:opacity-40"
            title={blocked ?? 'Cancel'}
            aria-label="Cancel leave"
          >
            <X className="size-4" />
          </button>
        );
      },
    },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title="My Leaves"
        description={`Apply and track your leave requests for ${year}`}
        breadcrumbs={[{ label: 'Home', to: '/dashboard' }, { label: 'My Leaves' }]}
        actions={
          noProfile ? undefined : (
            <Button size="sm" onClick={openDialog}>
              <Plus className="size-4" /> Apply Leave
            </Button>
          )
        }
      />

      {noProfile ? (
        <NoEmployeeProfileNotice feature="leave" />
      ) : (
        <>
          {probationUntil && (
            <div className="flex items-start gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 p-4 text-sm">
              <Lock className="mt-0.5 size-4 shrink-0 text-amber-600" />
              <div>
                <p className="font-medium text-foreground">You are on probation until {formatDate(probationUntil)}</p>
                <p className="text-muted-foreground">
                  Until then every leave is unpaid — apply as Unpaid Leave. Your paid leave below is counted from
                  the month probation ends and can be used from {formatDate(probationUntil)}.
                </p>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {(balances?.data ?? []).map((b) => {
              const lt = typeof b.leaveTypeId === 'object' ? b.leaveTypeId : null;
              const isUnpaid = lt
                ? lt.paidLeave === false ||
                  /unpaid|un-paid|lwp|loss of pay/i.test(lt.name) ||
                  ['LWP', 'LOP', 'UL', 'UNPAID'].includes((lt.code || '').toUpperCase())
                : false;
              const total = (b.allocated ?? 0) + (b.carried ?? 0) + (b.adjusted ?? 0);
              const remaining = isUnpaid ? '∞' : total - (b.used ?? 0);
              return (
                <div
                  key={b._id}
                  className="rounded-lg border border-border bg-card p-4 shadow-card"
                >
                  <div className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
                    {lt && <span className="size-2 rounded-full" style={{ backgroundColor: lt.color }} />}
                    {lt?.name ?? 'Leave'}
                    {isUnpaid && <span className="ml-auto text-xs font-normal text-amber-500">(Unpaid)</span>}
                    {b.lockedUntil && (
                      <span
                        className="ml-auto inline-flex items-center gap-1 text-xs font-normal text-amber-600"
                        title="Paid leave can be used once probation ends"
                      >
                        <Lock className="size-3" /> from {formatDate(b.lockedUntil)}
                      </span>
                    )}
                  </div>
                  <div className="mt-2 text-2xl font-semibold text-foreground">{remaining}</div>
                  <div className="text-xs text-muted-foreground">
                    {isUnpaid ? `${b.used} days taken` : `${b.used} used of ${total}`}
                  </div>
                </div>
              );
            })}
            {(balances?.data ?? []).length === 0 && (
              <div className="col-span-full rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
                No leave balances allocated for this year.
              </div>
            )}
          </div>

          <DataTable
            columns={columns}
            data={requests?.data ?? []}
            loading={isLoading}
            error={error}
            onRetry={() => void refetch()}
            rowKey={(r) => r._id}
            emptyTitle="No leave requests"
            emptyDescription="Click 'Apply Leave' to submit your first request"
          />
          <Pagination page={page} pages={requests?.pagination?.pages ?? 1} onPageChange={setPage} />
        </>
      )}

      <Dialog open={open} onClose={() => setOpen(false)} size="md">
        <DialogHeader>
          <DialogTitle>Apply for leave</DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit(onSubmit)}>
          <DialogBody className="space-y-4">
            {probationUntil && (
              <p className="rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-xs text-amber-700 dark:text-amber-400">
                On probation until {formatDate(probationUntil)}: leave starting before then can only be taken as
                Unpaid Leave.
              </p>
            )}
            <div>
              <Label htmlFor="lr-type">Leave type *</Label>
              <Select id="lr-type" {...register('leaveTypeId')}>
                <option value="">Select leave type…</option>
                {(types?.data ?? []).map((lt) => (
                  <option key={lt._id} value={lt._id}>
                    {lt.name} ({lt.code})
                  </option>
                ))}
              </Select>
              {errors.leaveTypeId && (
                <p className="mt-1 text-xs text-destructive">{errors.leaveTypeId.message}</p>
              )}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label htmlFor="lr-start">Start date *</Label>
                <Input id="lr-start" type="date" {...register('startDate')} />
              </div>
              <div>
                <Label htmlFor="lr-end">End date *</Label>
                <Input id="lr-end" type="date" {...register('endDate')} />
              </div>
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" {...register('isHalfDay')} /> Half day
            </label>
            {isHalfDay && (
              <div>
                <Label htmlFor="lr-half">Half day session</Label>
                <Select id="lr-half" {...register('halfDayType')}>
                  <option value="first_half">First half</option>
                  <option value="second_half">Second half</option>
                </Select>
              </div>
            )}
            <div>
              <Label htmlFor="lr-reason">Reason *</Label>
              <Textarea id="lr-reason" rows={3} {...register('reason')} />
              {errors.reason && (
                <p className="mt-1 text-xs text-destructive">{errors.reason.message}</p>
              )}
            </div>
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" loading={apply.isPending}>
              Submit
            </Button>
          </DialogFooter>
        </form>
      </Dialog>
    </div>
  );
}
