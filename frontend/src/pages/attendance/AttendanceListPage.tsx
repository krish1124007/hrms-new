import { useMemo, useState, type ReactElement } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import {
  Download,
  FileSpreadsheet,
  RotateCcw,
  Users,
  CheckCircle2,
  Clock,
} from 'lucide-react';
import { PageHeader } from '@/components/ui/page-header';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { Badge } from '@/components/ui/badge';
import { StatCard } from '@/components/ui/stat-card';
import { DataTable, Pagination, type DataTableColumn } from '@/components/ui/data-table';
import {
  Dialog,
  DialogBody,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useAttendanceList, useCorrectAttendanceRecord } from '@/hooks/use-attendance';
import { useDepartments } from '@/hooks/use-systemcore';
import { useActiveEmployees } from '@/hooks/use-employee-picker';
import { EmployeeFilterOptions } from '@/components/common/EmployeeFilterOptions';
import { formatDate, formatTime, todayIST, toISTDateKey } from '@/lib/format';
import { attendanceApi } from '@/lib/attendance.api';
import { apiErrorMessage } from '@/lib/api-error';
import { areaText, locationText } from '@/lib/attendance-report';
import { downloadCsv, downloadXlsx, type SheetCell } from '@/lib/sheet-export';
import { AreaLine, LocationLine } from '@/components/attendance/PunchPlace';
import { AttendanceReportTabs } from './AttendanceReportTabs';
import { addDaysToKey, dayKeyOf, partsOfKey, startOfWeekKey } from '@/lib/business-day';
import type { Attendance, AttendanceStatus } from '@/lib/attendance.api';

const STATUS_VARIANT: Record<
  AttendanceStatus,
  'success' | 'warning' | 'destructive' | 'secondary' | 'outline'
> = {
  present: 'success',
  late: 'warning',
  half_day: 'warning',
  absent: 'destructive',
  on_leave: 'secondary',
  holiday: 'outline',
  weekend: 'outline',
};


/**
 * "+5 min" late or "−5 min" early, both measured from the late mark (shift
 * start + grace) — one scale for the whole column.
 */
function ArrivalCell({ r }: { r: Attendance }): ReactElement | string {
  if (r.lateBy > 0) return <span className="text-amber-600">+{r.lateBy} min</span>;
  if (!r.checkIn?.time) return '—';
  if (!r.earlyBy) return <span className="text-muted-foreground">On time</span>;
  return (
    <span className="text-success" title={`${r.earlyBy} min before the late mark (shift start + grace)`}>
      −{r.earlyBy} min
    </span>
  );
}

/**
 * Quick date ranges as `<input type="date">` values, on the IST calendar —
 * worked out when the page renders (not when the bundle loaded) and right
 * between 00:00 and 05:30 IST too. Weeks start on Monday.
 */
function quickRanges(today: string): Array<{ label: string; from: string; to: string }> {
  const { year, month } = partsOfKey(today);
  const startOfThisMonth = dayKeyOf(year, month, 1);
  const endOfLastMonth = addDaysToKey(startOfThisMonth, -1);
  const { year: ly, month: lm } = partsOfKey(endOfLastMonth);
  return [
    { label: 'Today', from: today, to: today },
    { label: 'This week', from: startOfWeekKey(today), to: today },
    { label: 'This month', from: startOfThisMonth, to: today },
    { label: 'Last month', from: dayKeyOf(ly, lm, 1), to: endOfLastMonth },
  ];
}

/** Every row matching the filters is fetched this many at a time (the API's maximum). */
const EXPORT_PAGE_SIZE = 200;
/** 100 pages = 20,000 rows — a safety stop for an export, far above a year of records. */
const EXPORT_MAX_PAGES = 100;

/** The export's rows: one per record, the same columns as the table. */
function exportRows(rows: Attendance[]): SheetCell[][] {
  const headers = [
    'Employee ID',
    'Employee',
    'Date',
    'Check-in',
    'Check-out',
    'Check-in place',
    'Check-in location',
    'Check-out place',
    'Check-out location',
    'Hours',
    'Status',
    'Late (min)',
    'Early (min)',
  ];
  const lines = rows.map((r) => {
    const emp = typeof r.employeeId === 'object' ? r.employeeId : null;
    return [
      emp?.employeeId ?? '',
      emp ? `${emp.firstName} ${emp.lastName}` : '',
      formatDate(r.date),
      r.checkIn?.time ? formatTime(r.checkIn.time) : '',
      r.checkOut?.time ? formatTime(r.checkOut.time) : '',
      areaText(r.checkInArea),
      locationText(r.checkIn?.location),
      r.checkOut?.time ? areaText(r.checkOutArea) : '',
      r.checkOut?.time ? locationText(r.checkOut?.location) : '',
      Number(r.totalWorkingHours.toFixed(2)),
      r.status,
      r.lateBy,
      r.earlyBy ?? 0,
    ];
  });
  return [headers, ...lines];
}

/**
 * The employee report of a row's employee, over the filtered period when one
 * is set (an open end runs to today / from the 1st of that month); without a
 * date filter the report opens on the current month.
 */
function reportHref(employeeId: string, from: string, to: string): string {
  const base = `/attendance/employee/${employeeId}`;
  if (!from && !to) return base;
  const end = to || todayIST();
  const start = from || `${end.slice(0, 8)}01`;
  return `${base}?${new URLSearchParams({ from: start, to: end }).toString()}`;
}

export default function AttendanceListPage(): ReactElement {
  // ── Filters ──
  const [employeeId, setEmployeeId] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [status, setStatus] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [employeeSearch, setEmployeeSearch] = useState('');
  const [page, setPage] = useState(1);
  const limit = 50;

  // Reset pagination whenever a filter changes — otherwise you can be sat
  // on page 4 of an empty result set after switching employees.
  const resetPage = (): void => setPage(1);

  // A filter over history: ex-employees stay selectable, in their own group.
  const { data: allEmployees = [] } = useActiveEmployees({ includeFormer: true });
  const { data: deptData } = useDepartments({ limit: 100 });

  const filteredEmployees = useMemo(() => {
    const all = allEmployees;
    const q = employeeSearch.trim().toLowerCase();
    if (!q) return all;
    return all.filter((e) => {
      const haystack = `${e.firstName} ${e.lastName} ${e.employeeId} ${e.email ?? ''}`.toLowerCase();
      return haystack.includes(q);
    });
  }, [allEmployees, employeeSearch]);

  const filters = {
    employeeId: employeeId || undefined,
    departmentId: departmentId || undefined,
    search: employeeSearch || undefined,
    status: status || undefined,
    from: from || undefined,
    to: to || undefined,
    // Leave and absent days are left out of the list (unpaid leave is stamped
    // `absent` too). Picking Absent under Status still lists them.
    hideLeave: true,
    hideAbsent: true,
  };
  const { data, isLoading, error, refetch } = useAttendanceList({ page, limit, ...filters });

  // ── Export — every row matching the filters, not just this page ──
  const [exporting, setExporting] = useState<'csv' | 'xlsx' | null>(null);
  const handleExport = async (format: 'csv' | 'xlsx'): Promise<void> => {
    if (exporting) return;
    setExporting(format);
    try {
      const all: Attendance[] = [];
      for (let p = 1; p <= EXPORT_MAX_PAGES; p++) {
        const res = await attendanceApi.list({ ...filters, page: p, limit: EXPORT_PAGE_SIZE });
        const batch = res?.data ?? [];
        all.push(...batch);
        const pages = res?.pagination?.pages;
        if (batch.length < EXPORT_PAGE_SIZE || (pages !== undefined && p >= pages)) break;
      }
      if (all.length === 0) {
        toast.info('No attendance records to export');
        return;
      }
      const rowsOut = exportRows(all);
      const stamp = from || to ? `${from || 'start'}_to_${to || todayIST()}` : todayIST();
      if (format === 'csv') downloadCsv(`attendance-${stamp}.csv`, rowsOut);
      else {
        await downloadXlsx(`attendance-${stamp}.xlsx`, [
          { name: 'Attendance', rows: rowsOut, widths: [12, 24, 13, 10, 10, 28, 36, 28, 36, 8, 10, 10, 10] },
        ]);
      }
      toast.success(`Exported ${all.length} record${all.length === 1 ? '' : 's'}`);
    } catch (err: unknown) {
      toast.error(apiErrorMessage(err, 'Failed to export'));
    } finally {
      setExporting(null);
    }
  };

  // ── Time correction — admin can set clock-in and/or clock-out ──
  const correct = useCorrectAttendanceRecord();
  const [fixRow, setFixRow] = useState<Attendance | null>(null);
  const [fixIn, setFixIn] = useState('');
  const [fixOut, setFixOut] = useState('');
  const [fixReason, setFixReason] = useState('');

  /** `datetime-local` wants `YYYY-MM-DDTHH:mm` in local time. */
  const toLocalInput = (value: string | Date): string => {
    const d = new Date(value);
    const pad = (n: number): string => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };

  /** Pre-fill with what is on the record; default the missing side to a shift-like time. */
  const openFix = (r: Attendance): void => {
    // The record's IST day — a label stored at IST midnight is not the day before.
    const dayPrefix = toISTDateKey(r.date);
    setFixIn(r.checkIn?.time ? toLocalInput(r.checkIn.time) : `${dayPrefix}T10:00`);
    setFixOut(r.checkOut?.time ? toLocalInput(r.checkOut.time) : `${dayPrefix}T18:30`);
    setFixReason('');
    setFixRow(r);
  };

  const submitFix = (): void => {
    if (!fixRow || fixReason.trim().length < 3) return;
    const original = {
      in: fixRow.checkIn?.time ? toLocalInput(fixRow.checkIn.time) : '',
      out: fixRow.checkOut?.time ? toLocalInput(fixRow.checkOut.time) : '',
    };
    // Only send what actually changed, so an untouched side is left alone.
    const body: { checkIn?: string; checkOut?: string } = {};
    if (fixIn && fixIn !== original.in) body.checkIn = new Date(fixIn).toISOString();
    if (fixOut && fixOut !== original.out) body.checkOut = new Date(fixOut).toISOString();
    if (!body.checkIn && !body.checkOut) {
      setFixRow(null);
      return;
    }
    correct.mutate(
      { id: fixRow._id, ...body, reason: fixReason.trim() },
      { onSuccess: () => setFixRow(null) },
    );
  };

  // Stats over the current page only (the API doesn't return aggregates here).
  // Honest labels — "On this page" — so a paginated user knows it's not the
  // whole filter set's count.
  const rows = data?.data ?? [];
  const counts = useMemo(() => {
    const c = { present: 0, late: 0, halfDay: 0 };
    for (const r of rows) {
      if (r.status === 'present') c.present += 1;
      else if (r.status === 'late') c.late += 1;
      else if (r.status === 'half_day') c.halfDay += 1;
    }
    return c;
  }, [rows]);

  const hasFilters =
    !!employeeId || !!departmentId || !!status || !!from || !!to || !!employeeSearch;

  const clearFilters = (): void => {
    setEmployeeId('');
    setDepartmentId('');
    setStatus('');
    setFrom('');
    setTo('');
    setEmployeeSearch('');
    resetPage();
  };

  const applyQuickRange = (qr: { from: string; to: string }): void => {
    setFrom(qr.from);
    setTo(qr.to);
    resetPage();
  };

  const columns: DataTableColumn<Attendance>[] = [
    {
      key: 'employee',
      header: 'Employee',
      cell: (r) => {
        const emp = typeof r.employeeId === 'object' ? r.employeeId : null;
        return emp ? (
          <Link
            to={reportHref(emp._id, from, to)}
            className="group block text-sm leading-tight"
            title="Open this employee's attendance report"
          >
            <p className="font-medium text-primary group-hover:underline">{`${emp.firstName} ${emp.lastName}`}</p>
            {emp.employeeId && (
              <p className="font-mono text-xs text-muted-foreground">{emp.employeeId}</p>
            )}
          </Link>
        ) : (
          '—'
        );
      },
    },
    {
      key: 'date',
      header: 'Date',
      cell: (r) => formatDate(r.date),
    },
    {
      key: 'checkIn',
      header: 'Check-in',
      cell: (r) =>
        r.checkIn?.time ? formatTime(r.checkIn.time) : '—',
    },
    {
      key: 'checkOut',
      header: 'Check-out',
      cell: (r) =>
        r.checkOut?.time ? formatTime(r.checkOut.time) : '—',
    },
    {
      key: 'location',
      header: 'Location',
      cell: (r) => (
        <div className="space-y-1">
          <div>
            <LocationLine prefix="In" loc={r.checkIn?.location} />
            <AreaLine area={r.checkInArea} />
          </div>
          {r.checkOut?.time && (
            <div>
              <LocationLine prefix="Out" loc={r.checkOut?.location} />
              <AreaLine area={r.checkOutArea} />
            </div>
          )}
        </div>
      ),
    },
    {
      key: 'hours',
      header: 'Hours',
      cell: (r) => `${r.totalWorkingHours.toFixed(2)}h`,
    },
    {
      key: 'status',
      header: 'Status',
      cell: (r) => (
        <Badge variant={STATUS_VARIANT[r.status]} className="capitalize">
          {r.status.replace('_', ' ')}
        </Badge>
      ),
    },
    {
      key: 'lateBy',
      header: 'Late / early',
      cell: (r) => <ArrivalCell r={r} />,
    },
    {
      key: 'fix',
      header: '',
      width: '120px',
      // Employees mis-punch in both directions — a forgotten check-out leaves
      // the day at 0 hours, a forgotten check-in leaves no record of arrival.
      // /check-in and /check-out are self-service and cannot act on someone
      // else's record, so this is the only way to correct either.
      cell: (r) => (
        <Button size="sm" variant="outline" onClick={() => openFix(r)}>
          <Clock className="size-3" />
          {r.checkIn?.time && !r.checkOut?.time ? 'Close day' : 'Edit times'}
        </Button>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Attendance Records"
        description="Filter by employee, department, status, or date range — then export the result. Click a name for that employee's full report."
        breadcrumbs={[
          { label: 'Home', to: '/dashboard' },
          { label: 'Attendance', to: '/attendance' },
          { label: 'Records' },
        ]}
        actions={
          <>
            <Button
              variant="outline"
              onClick={() => void handleExport('csv')}
              loading={exporting === 'csv'}
              disabled={rows.length === 0 || exporting !== null}
              title="Every record matching the filters, not just this page"
            >
              <Download className="mr-2 size-4" />
              Export CSV
            </Button>
            <Button
              variant="outline"
              onClick={() => void handleExport('xlsx')}
              loading={exporting === 'xlsx'}
              disabled={rows.length === 0 || exporting !== null}
              title="Every record matching the filters, not just this page"
            >
              <FileSpreadsheet className="mr-2 size-4" />
              Export Excel
            </Button>
          </>
        }
      />

      <AttendanceReportTabs active="records" />

      {/* Stats — counts on the visible page */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
        <StatCard label="On this page" value={rows.length} icon={Users} />
        <StatCard label="Present" value={counts.present} icon={CheckCircle2} />
        <StatCard label="Late" value={counts.late} icon={Clock} />
      </div>

      {/* Filters */}
      <div className="space-y-3 rounded-lg border border-border bg-card p-4">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Quick range
          </span>
          {quickRanges(todayIST()).map((qr) => {
            const isActive = from === qr.from && to === qr.to;
            return (
              <button
                key={qr.label}
                type="button"
                onClick={() => applyQuickRange(qr)}
                className={
                  'rounded-full border px-3 py-1 text-xs transition-colors ' +
                  (isActive
                    ? 'border-primary bg-primary/10 text-primary'
                    : 'border-input hover:bg-accent')
                }
              >
                {qr.label}
              </button>
            );
          })}
          {hasFilters && (
            <button
              type="button"
              onClick={clearFilters}
              className="ml-auto inline-flex items-center gap-1 rounded-full border border-input px-3 py-1 text-xs hover:bg-accent"
            >
              <RotateCcw className="size-3" /> Clear all
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <div>
            <Label htmlFor="emp-search">Employee</Label>
            <Input
              id="emp-search"
              placeholder="Search by name or ID…"
              value={employeeSearch}
              onChange={(e) => {
                setEmployeeSearch(e.target.value);
                resetPage();
              }}
            />
            <Select
              className="mt-2"
              value={employeeId}
              onChange={(e) => {
                setEmployeeId(e.target.value);
                resetPage();
              }}
            >
              <option value="">All employees</option>
              <EmployeeFilterOptions employees={filteredEmployees} />
            </Select>
          </div>

          <div>
            <Label htmlFor="dept">Department</Label>
            <Select
              id="dept"
              value={departmentId}
              onChange={(e) => {
                setDepartmentId(e.target.value);
                resetPage();
              }}
            >
              <option value="">All departments</option>
              {(deptData?.data ?? []).map((d) => (
                <option key={d._id} value={d._id}>
                  {d.name}
                </option>
              ))}
            </Select>
          </div>

          <div>
            <Label htmlFor="status">Status</Label>
            <Select
              id="status"
              value={status}
              onChange={(e) => {
                setStatus(e.target.value);
                resetPage();
              }}
            >
              <option value="">All statuses</option>
              <option value="present">Present</option>
              <option value="late">Late</option>
              <option value="half_day">Half Day</option>
              <option value="absent">Absent</option>
              <option value="holiday">Holiday</option>
              <option value="weekend">Weekend</option>
            </Select>
          </div>

          <div>
            <Label htmlFor="from">From</Label>
            <Input
              id="from"
              type="date"
              value={from}
              max={to || undefined}
              onChange={(e) => {
                setFrom(e.target.value);
                resetPage();
              }}
            />
          </div>

          <div>
            <Label htmlFor="to">To</Label>
            <Input
              id="to"
              type="date"
              value={to}
              min={from || undefined}
              onChange={(e) => {
                setTo(e.target.value);
                resetPage();
              }}
            />
          </div>
        </div>
      </div>

      {/* Results */}
      <DataTable
        columns={columns}
        data={rows}
        loading={isLoading}
        error={error}
        onRetry={() => void refetch()}
        rowKey={(r) => r._id}
        emptyTitle="No records found"
        emptyDescription={
          hasFilters
            ? 'No attendance entries match these filters. Try widening the date range or clearing employee/department.'
            : 'No attendance records yet.'
        }
      />
      {data?.pagination && (
        <Pagination
          page={data.pagination.page}
          pages={data.pagination.pages}
          onPageChange={setPage}
        />
      )}

      <Dialog open={!!fixRow} onClose={() => setFixRow(null)} size="sm">
        <DialogHeader>
          <DialogTitle>Edit attendance times</DialogTitle>
        </DialogHeader>
        <DialogBody className="space-y-3">
          <p className="text-sm text-muted-foreground">
            Set the clock-in and clock-out for{' '}
            <strong>
              {fixRow && typeof fixRow.employeeId === 'object'
                ? `${fixRow.employeeId.firstName} ${fixRow.employeeId.lastName}`
                : 'this employee'}
            </strong>{' '}
            on{' '}
            {fixRow ? formatDate(fixRow.date) : ''}
            . Hours, overtime and half-day status are recalculated from the times you enter.
          </p>
          <div>
            <Label htmlFor="fix-in">Clock-in time</Label>
            <Input
              id="fix-in"
              type="datetime-local"
              value={fixIn}
              onChange={(e) => setFixIn(e.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="fix-out">Clock-out time</Label>
            <Input
              id="fix-out"
              type="datetime-local"
              value={fixOut}
              onChange={(e) => setFixOut(e.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="fix-reason">Reason *</Label>
            <Input
              id="fix-reason"
              placeholder="e.g. Forgot to check out — confirmed with employee"
              value={fixReason}
              onChange={(e) => setFixReason(e.target.value)}
            />
            <p className="mt-1 text-xs text-muted-foreground">
              Stored on the record and in the audit log.
            </p>
          </div>
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={() => setFixRow(null)}>
            Cancel
          </Button>
          <Button
            onClick={submitFix}
            loading={correct.isPending}
            disabled={(!fixIn && !fixOut) || fixReason.trim().length < 3}
          >
            Save
          </Button>
        </DialogFooter>
      </Dialog>
    </div>
  );
}
