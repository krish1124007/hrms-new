import { type ReactElement } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { CalendarClock } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { dashboardApi, type DashboardLeaveRequest } from '@/lib/dashboard.api';
import { formatDate, formatDateTime } from '@/lib/format';
import { apiErrorMessage } from '@/lib/api-error';

const STATUS_VARIANT: Record<DashboardLeaveRequest['status'], 'success' | 'warning' | 'destructive' | 'secondary'> = {
  approved: 'success',
  pending: 'warning',
  rejected: 'destructive',
  cancelled: 'secondary',
};

/** `21 Oct` — a day of the year on the business (IST) calendar. */
const dayMonth = (d: string): string => formatDate(d, { year: undefined, month: 'short', day: 'numeric' });

function period(r: DashboardLeaveRequest): string {
  const from = dayMonth(r.startDate);
  const to = dayMonth(r.endDate);
  return from === to ? from : `${from} → ${to}`;
}

/**
 * The approver's leave-request card: the latest requests they can act on —
 * pending first, then recent decisions — each with WHEN it was submitted
 * ("Applied: 12 Dec 2026, 10:42 am", IST). HR asked to see the time a request
 * came in, not just its dates.
 *
 * `pendingOnly` is the compact form (employee dashboard of an approver).
 * Render it only for users with `leaves.approve`; the endpoint is 403 otherwise.
 */
export function LeaveRequestsCard({
  limit = 8,
  pendingOnly = false,
  className,
}: {
  limit?: number;
  pendingOnly?: boolean;
  className?: string;
}): ReactElement {
  const query = useQuery({
    queryKey: ['dashboard', 'leave-requests', limit],
    queryFn: () => dashboardApi.leaveRequests(limit),
    refetchInterval: 60_000,
  });
  const items = (query.data?.items ?? []).filter((r) => !pendingOnly || r.status === 'pending');
  const pendingCount = query.data?.pendingCount ?? 0;

  return (
    <Card className={className}>
      <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0">
        <CardTitle className="flex items-center gap-2">
          <CalendarClock className="size-4 text-muted-foreground" />
          {pendingOnly ? 'Leave requests to review' : 'Leave requests'}
          {pendingCount > 0 && <Badge variant="warning">{pendingCount} pending</Badge>}
        </CardTitle>
        <Link to="/leaves/requests" className="text-xs font-medium text-primary hover:underline">
          View all
        </Link>
      </CardHeader>
      <CardContent>
        {query.isLoading ? (
          <div className="space-y-2">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-12 w-full" />
            ))}
          </div>
        ) : query.error ? (
          <p className="text-sm text-muted-foreground">{apiErrorMessage(query.error)}</p>
        ) : items.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {pendingOnly ? 'No leave requests waiting for you.' : 'No leave requests yet.'}
          </p>
        ) : (
          <ul
            className={
              pendingOnly
                ? 'max-h-80 overflow-y-auto pr-1'
                : 'grid max-h-96 grid-cols-1 gap-x-8 overflow-y-auto pr-1 md:grid-cols-2'
            }
          >
            {items.map((r) => (
              <li
                key={r._id}
                className="flex items-start justify-between gap-3 border-b border-border py-2.5 text-sm last:border-b-0"
              >
                <div className="min-w-0">
                  <p className="truncate font-medium">
                    {r.employee ? `${r.employee.firstName} ${r.employee.lastName}` : 'Team member'}
                    {r.employee?.employeeId && (
                      <span className="ml-1.5 font-mono text-xs font-normal text-muted-foreground">
                        {r.employee.employeeId}
                      </span>
                    )}
                  </p>
                  <p className="truncate text-xs text-muted-foreground">
                    {r.leaveType?.name ?? 'Leave'} · {period(r)} · {r.days} day{r.days === 1 ? '' : 's'}
                  </p>
                  <p className="text-xs text-muted-foreground" title="When the request was submitted (IST)">
                    Applied: {formatDateTime(r.appliedAt)}
                  </p>
                </div>
                <Badge variant={STATUS_VARIANT[r.status]} className="shrink-0 capitalize">
                  {r.status}
                </Badge>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
