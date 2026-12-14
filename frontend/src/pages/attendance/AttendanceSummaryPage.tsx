import { useMemo, useState, type ReactElement } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { FileSpreadsheet, RotateCcw } from 'lucide-react';
import { PageHeader } from '@/components/ui/page-header';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { DataTable, type DataTableColumn } from '@/components/ui/data-table';
import { useAttendanceSummary } from '@/hooks/use-attendance';
import { useDepartments } from '@/hooks/use-systemcore';
import { useDebounced } from '@/hooks/use-debounced';
import type { AttendanceSummaryRow } from '@/lib/attendance.api';
import {
  fmtDays,
  fmtHours,
  fmtMinutes,
  monthPeriod,
  periodLabel,
  periodPresets,
  summaryTableRows,
} from '@/lib/attendance-report';
import { partsOfKey } from '@/lib/business-day';
import { todayIST } from '@/lib/format';
import { apiErrorMessage } from '@/lib/api-error';
import { downloadXlsx } from '@/lib/sheet-export';
import { cn } from '@/lib/utils';
import { AttendanceReportTabs } from './AttendanceReportTabs';

/** A number cell that fades zeros, so the days that matter stand out in a wide table. */
function N({ v, tone }: { v: number | string; tone?: string }): ReactElement {
  const zero = v === 0 || v === '0';
  return <span className={cn('tabular-nums', zero ? 'text-muted-foreground/60' : tone)}>{v}</span>;
}

/**
 * Employee-wise attendance summary (`/attendance/summary`): one row of totals
 * per employee for a period, worked out on the server in one pass over the
 * period (`GET /attendance/summary`), scoped like the records list. A row
 * opens that employee's day-by-day report over the same period.
 */
export default function AttendanceSummaryPage(): ReactElement {
  const navigate = useNavigate();
  const today = todayIST();
  const thisMonth = monthPeriod(partsOfKey(today).year, partsOfKey(today).month);
  const [from, setFrom] = useState(thisMonth.from);
  const [to, setTo] = useState(thisMonth.to);
  const [departmentId, setDepartmentId] = useState('');
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebounced(search.trim(), 300);
  const [exporting, setExporting] = useState(false);

  const { data: deptData } = useDepartments({ limit: 100 });
  const { data, isLoading, error, refetch, isFetching } = useAttendanceSummary({
    from,
    to,
    departmentId: departmentId || undefined,
    search: debouncedSearch || undefined,
  });
  const rows = useMemo(() => data?.data.rows ?? [], [data]);
  const totals = data?.data.totals;

  const reportHref = (r: AttendanceSummaryRow): string =>
    `/attendance/employee/${r.employee._id}?${new URLSearchParams({ from, to }).toString()}`;

  const exportExcel = async (): Promise<void> => {
    if (rows.length === 0) return;
    setExporting(true);
    try {
      await downloadXlsx(`attendance-summary-${from}_to_${to}.xlsx`, [
        {
          name: 'Summary',
          rows: summaryTableRows(rows, totals),
          widths: [12, 26, 18, 9, 8, 8, 8, 8, 9, 9, 9, 9, 9, 9, 10, 10, 9, 10, 10],
        },
      ]);
    } catch (err) {
      toast.error(apiErrorMessage(err, 'Failed to export'));
    } finally {
      setExporting(false);
    }
  };

  const columns: DataTableColumn<AttendanceSummaryRow>[] = [
    {
      key: 'employee',
      header: 'Employee',
      cell: (r) => (
        <div className="text-sm leading-tight">
          <p className="font-medium text-primary">{`${r.employee.firstName} ${r.employee.lastName}`}</p>
          <p className="font-mono text-xs text-muted-foreground">
            {r.employee.employeeId}
            {r.employee.department?.name ? ` · ${r.employee.department.name}` : ''}
          </p>
        </div>
      ),
    },
    { key: 'working', header: 'Working days', cell: (r) => <N v={r.summary.workingDays} /> },
    { key: 'present', header: 'Present', cell: (r) => <N v={r.summary.present} tone="text-success" /> },
    { key: 'late', header: 'Late', cell: (r) => <N v={r.summary.late} tone="text-orange-600" /> },
    { key: 'half', header: 'Half day', cell: (r) => <N v={r.summary.halfDay} tone="text-amber-600" /> },
    { key: 'absent', header: 'Absent', cell: (r) => <N v={r.summary.absent} tone="text-destructive" /> },
    { key: 'paid', header: 'Paid leave', cell: (r) => <N v={fmtDays(r.summary.paidLeave)} tone="text-blue-600" /> },
    { key: 'unpaid', header: 'Unpaid leave', cell: (r) => <N v={fmtDays(r.summary.unpaidLeave)} tone="text-rose-600" /> },
    {
      key: 'noRecord',
      header: <span title="Past working days with no attendance row">No record</span>,
      cell: (r) => <N v={r.summary.noRecord} />,
    },
    { key: 'hours', header: 'Total hours', cell: (r) => <N v={r.summary.totalHours ? fmtHours(r.summary.totalHours) : 0} /> },
    {
      key: 'lateMin',
      header: 'Late minutes',
      cell: (r) => <N v={r.summary.lateMinutes ? fmtMinutes(r.summary.lateMinutes) : 0} tone="text-orange-600" />,
    },
    { key: 'ot', header: 'Overtime', cell: (r) => <N v={r.summary.overtimeHours ? fmtHours(r.summary.overtimeHours) : 0} /> },
  ];

  const isMonth = from === thisMonth.from && to === thisMonth.to;
  const hasFilters = !!departmentId || !!search || !isMonth;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Attendance Records"
        description={`Employee-wise totals for ${periodLabel(from, to)}. Click an employee for the day-by-day report.`}
        breadcrumbs={[
          { label: 'Home', to: '/dashboard' },
          { label: 'Attendance', to: '/attendance' },
          { label: 'Records', to: '/attendance/records' },
          { label: 'Employee-wise summary' },
        ]}
        actions={
          <Button variant="outline" onClick={() => void exportExcel()} loading={exporting} disabled={rows.length === 0}>
            <FileSpreadsheet className="mr-2 size-4" />
            Export Excel
          </Button>
        }
      />

      <AttendanceReportTabs active="summary" />

      <div className="space-y-3 rounded-lg border border-border bg-card p-4">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Period</span>
          {periodPresets(today).map((p) => {
            const active = p.from === from && p.to === to;
            return (
              <button
                key={p.label}
                type="button"
                onClick={() => {
                  setFrom(p.from);
                  setTo(p.to);
                }}
                className={cn(
                  'rounded-full border px-3 py-1 text-xs transition-colors',
                  active ? 'border-primary bg-primary/10 text-primary' : 'border-input hover:bg-accent',
                )}
              >
                {p.label}
              </button>
            );
          })}
          {hasFilters && (
            <button
              type="button"
              onClick={() => {
                setFrom(thisMonth.from);
                setTo(thisMonth.to);
                setDepartmentId('');
                setSearch('');
              }}
              className="ml-auto inline-flex items-center gap-1 rounded-full border border-input px-3 py-1 text-xs hover:bg-accent"
            >
              <RotateCcw className="size-3" /> Reset
            </button>
          )}
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <Label htmlFor="sum-search">Employee</Label>
            <Input
              id="sum-search"
              placeholder="Search by name or ID…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="sum-dept">Department</Label>
            <Select id="sum-dept" value={departmentId} onChange={(e) => setDepartmentId(e.target.value)}>
              <option value="">All departments</option>
              {(deptData?.data ?? []).map((d) => (
                <option key={d._id} value={d._id}>
                  {d.name}
                </option>
              ))}
            </Select>
          </div>
          <div>
            <Label htmlFor="sum-from">From</Label>
            <Input
              id="sum-from"
              type="date"
              value={from}
              max={to}
              onChange={(e) => {
                const v = e.target.value;
                if (!v) return;
                setFrom(v);
                if (v > to) setTo(v);
              }}
            />
          </div>
          <div>
            <Label htmlFor="sum-to">To</Label>
            <Input
              id="sum-to"
              type="date"
              value={to}
              min={from}
              onChange={(e) => {
                const v = e.target.value;
                if (!v) return;
                setTo(v);
                if (v < from) setFrom(v);
              }}
            />
          </div>
        </div>
      </div>

      {totals && rows.length > 0 && (
        <p className="text-sm text-muted-foreground">
          {rows.length} employee{rows.length === 1 ? '' : 's'} · {totals.present + totals.late} days present (
          {totals.late} late) · {totals.absent} absent · {fmtDays(totals.paidLeave)} paid / {fmtDays(totals.unpaidLeave)}{' '}
          unpaid leave · {fmtHours(totals.totalHours)} worked
        </p>
      )}

      <div className={cn('transition-opacity', isFetching && !isLoading && 'opacity-70')}>
        <DataTable
          columns={columns}
          data={rows}
          loading={isLoading}
          error={error}
          onRetry={() => void refetch()}
          rowKey={(r) => r.employee._id}
          onRowClick={(r) => navigate(reportHref(r))}
          emptyTitle="No employees"
          emptyDescription="Nobody in your scope matches these filters for this period."
        />
      </div>
    </div>
  );
}
