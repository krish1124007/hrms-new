import { useEffect, useState, type ReactElement, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Link, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  FileSpreadsheet,
  Printer,
  RotateCw,
  Table2,
} from 'lucide-react';
import { PageHeader } from '@/components/ui/page-header';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Avatar } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { AreaLine, LocationLine } from '@/components/attendance/PunchPlace';
import { useEmployeeAttendanceReport } from '@/hooks/use-attendance';
import type { EmployeeAttendanceReport as Report, ReportDay } from '@/lib/attendance.api';
import {
  REPORT_STATUS_CLASS,
  REPORT_STATUS_LABEL,
  WEEKDAY_SHORT,
  areaText,
  arrivalText,
  dayNotes,
  dayStatusText,
  fmtDays,
  fmtHours,
  fmtMinutes,
  monthPeriod,
  periodLabel,
  periodPresets,
  reportDayRows,
  reportSummaryRows,
  summaryPairs,
  wholeMonthOf,
} from '@/lib/attendance-report';
import { dayKeyOf, daysInMonth, partsOfKey } from '@/lib/business-day';
import { formatDate, formatDateTime, formatTime, todayIST } from '@/lib/format';
import { apiErrorMessage } from '@/lib/api-error';
import { downloadXlsx } from '@/lib/sheet-export';
import { cn } from '@/lib/utils';

const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_NAME = (year: number, month: number): string =>
  formatDate(`${dayKeyOf(year, month, 1)}T00:00:00Z`, { day: undefined, month: 'long', year: 'numeric' });

/**
 * The period the report covers, kept in the URL (`?from=&to=`) so a link from
 * the records list opens on the same range and the page can be shared or
 * reloaded. Anything missing or malformed falls back to the current IST month.
 */
function usePeriod(): { from: string; to: string; setPeriod: (from: string, to: string) => void } {
  const [params, setParams] = useSearchParams();
  const today = todayIST();
  const fallback = monthPeriod(partsOfKey(today).year, partsOfKey(today).month);
  const qFrom = params.get('from') ?? '';
  const qTo = params.get('to') ?? '';
  const valid = DAY_KEY.test(qFrom) && DAY_KEY.test(qTo) && qFrom <= qTo;
  const setPeriod = (from: string, to: string): void => {
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set('from', from);
        next.set('to', to);
        return next;
      },
      { replace: true },
    );
  };
  return { from: valid ? qFrom : fallback.from, to: valid ? qTo : fallback.to, setPeriod };
}

function StatusPill({ day }: { day: ReportDay }): ReactElement | null {
  const text = dayStatusText(day);
  if (!text) return <span className="text-xs text-muted-foreground">—</span>;
  return (
    <span
      className={cn(
        'inline-flex items-center whitespace-nowrap rounded-full border px-2 py-0.5 text-xs font-medium',
        REPORT_STATUS_CLASS[day.status],
      )}
      title={day.status === 'no_record' ? 'A past working day with no attendance row — not counted as an absence' : undefined}
    >
      {text}
    </span>
  );
}

function Tile({ label, value, hint, tone }: { label: string; value: ReactNode; hint?: string; tone?: string }): ReactElement {
  return (
    <div className="rounded-lg border border-border bg-card p-3">
      <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className={cn('mt-1 text-xl font-semibold tabular-nums', tone)}>{value}</p>
      {hint && <p className="mt-0.5 text-[11px] text-muted-foreground">{hint}</p>}
    </div>
  );
}

function Detail({ label, children }: { label: string; children: ReactNode }): ReactElement {
  return (
    <div>
      <dt className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 text-sm">{children}</dd>
    </div>
  );
}

function EmployeeCard({ report }: { report: Report }): ReactElement {
  const e = report.employee;
  const name = `${e.firstName} ${e.lastName}`;
  return (
    <Card>
      <CardContent className="flex flex-col gap-5 p-5 md:flex-row md:items-start">
        <div className="flex items-center gap-4 md:w-72 md:shrink-0">
          <Avatar src={e.profileImage} name={name} size="lg" />
          <div className="min-w-0">
            <p className="truncate text-lg font-semibold">{name}</p>
            <p className="font-mono text-xs text-muted-foreground">{e.employeeId}</p>
            <div className="mt-1 flex flex-wrap gap-1">
              {e.isFieldStaff && <Badge variant="secondary">Field staff</Badge>}
              {e.status && e.status !== 'active' && (
                <Badge variant="outline" className="capitalize">
                  {e.status === 'onNotice' ? 'On notice' : e.status}
                </Badge>
              )}
            </div>
          </div>
        </div>
        <dl className="grid flex-1 grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-3">
          <Detail label="Department">{e.department?.name ?? '—'}</Detail>
          <Detail label="Designation">{e.designation?.name ?? '—'}</Detail>
          <Detail label="Shift">
            {e.shift ? `${e.shift.name} · ${e.shift.startTime}–${e.shift.endTime}` : 'No shift'}
          </Detail>
          <Detail label="Joined">{e.joiningDate ? formatDate(e.joiningDate) : '—'}</Detail>
          {e.exitDate && <Detail label="Exit date">{formatDate(e.exitDate)}</Detail>}
          <Detail label="Field staff">{e.isFieldStaff ? 'Yes' : 'No'}</Detail>
          <Detail label="Reporting manager">
            {e.reportingManager ? `${e.reportingManager.firstName} ${e.reportingManager.lastName}` : '—'}
          </Detail>
        </dl>
      </CardContent>
    </Card>
  );
}

function SummaryTiles({ report }: { report: Report }): ReactElement {
  const s = report.summary;
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5 xl:grid-cols-7">
      <Tile
        label="Working days"
        value={s.workingDays}
        hint={s.workingDaysToDate !== s.workingDays ? `${s.workingDaysToDate} so far` : undefined}
      />
      <Tile label="Present" value={s.present} tone="text-success" />
      <Tile label="Late" value={s.late} tone="text-orange-600" />
      <Tile label="Half day" value={s.halfDay} tone="text-amber-600" />
      <Tile label="Absent" value={s.absent} tone="text-destructive" />
      <Tile label="Paid leave" value={fmtDays(s.paidLeave)} tone="text-blue-600" hint="days" />
      <Tile label="Unpaid leave" value={fmtDays(s.unpaidLeave)} tone="text-rose-600" hint="days" />
      <Tile label="Holidays" value={s.holidays} />
      <Tile label="Week offs" value={s.weekOffs} />
      <Tile
        label="No record"
        value={s.noRecord}
        hint="past working days with no row"
      />
      <Tile label="Total hours" value={fmtHours(s.totalHours)} hint={`${s.workedDays} day${s.workedDays === 1 ? '' : 's'} worked`} />
      <Tile label="Avg hours / day" value={fmtHours(s.avgHoursPerWorkedDay)} hint="per day worked" />
      <Tile
        label="Late arrivals"
        value={s.lateCount}
        hint={s.lateMinutes > 0 ? `${fmtMinutes(s.lateMinutes)} in total` : undefined}
        tone={s.lateCount > 0 ? 'text-orange-600' : undefined}
      />
      <Tile label="Overtime" value={fmtHours(s.overtimeHours)} />
    </div>
  );
}

const LEAVE_STATUS_VARIANT = {
  approved: 'success',
  pending: 'warning',
  rejected: 'destructive',
  cancelled: 'secondary',
} as const;

function LeavesCard({ report }: { report: Report }): ReactElement | null {
  if (report.leaves.length === 0) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Leaves in this period</CardTitle>
      </CardHeader>
      <CardContent className="overflow-x-auto p-0">
        <table className="w-full text-sm">
          <thead className="border-y border-border bg-muted/40 text-left text-xs uppercase tracking-wide text-muted-foreground">
            <tr>
              <th className="px-4 py-2">Type</th>
              <th className="px-4 py-2">Dates</th>
              <th className="px-4 py-2">Days</th>
              <th className="px-4 py-2">Pay</th>
              <th className="px-4 py-2">Status</th>
              <th className="px-4 py-2">Applied on</th>
            </tr>
          </thead>
          <tbody>
            {report.leaves.map((l) => (
              <tr key={l._id} className="border-b border-border last:border-0">
                <td className="px-4 py-2">
                  <span className="flex items-center gap-2">
                    {l.leaveType?.color && (
                      <span className="size-2 rounded-full" style={{ backgroundColor: l.leaveType.color }} />
                    )}
                    {l.leaveType?.name ?? 'Leave'}
                  </span>
                </td>
                <td className="whitespace-nowrap px-4 py-2">
                  {formatDate(l.startDate)}
                  {formatDate(l.startDate) !== formatDate(l.endDate) && ` → ${formatDate(l.endDate)}`}
                  {l.isHalfDay && <span className="ml-1 text-xs text-muted-foreground">(half day)</span>}
                </td>
                <td className="px-4 py-2 tabular-nums">{fmtDays(l.days)}</td>
                <td className="px-4 py-2">{l.paid ? 'Paid' : <span className="text-rose-600">Unpaid</span>}</td>
                <td className="px-4 py-2">
                  <Badge variant={LEAVE_STATUS_VARIANT[l.status]} className="capitalize">
                    {l.status}
                  </Badge>
                </td>
                <td className="whitespace-nowrap px-4 py-2 text-muted-foreground">{formatDateTime(l.appliedAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </CardContent>
    </Card>
  );
}

/** Week offs, holidays and days outside the employment are greyed so the working days stand out. */
const quietRow = (d: ReportDay): boolean =>
  d.status === 'weekend' || d.status === 'holiday' || d.status === 'before_joining' || d.status === 'after_exit';

function DayTable({ report }: { report: Report }): ReactElement {
  return (
    <div className="overflow-hidden rounded-lg border border-border bg-card shadow-card">
      <div className="overflow-x-auto">
        <table className="w-full text-sm" aria-label="Day-by-day attendance">
          <thead className="border-b border-border bg-muted/40">
            <tr className="text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              <th className="px-3 py-2.5">Date</th>
              <th className="px-3 py-2.5">Status</th>
              <th className="px-3 py-2.5">Check-in</th>
              <th className="px-3 py-2.5">Check-out</th>
              <th className="px-3 py-2.5">Hours</th>
              <th className="px-3 py-2.5">Late / early</th>
              <th className="px-3 py-2.5">Place</th>
              <th className="px-3 py-2.5">Notes</th>
            </tr>
          </thead>
          <tbody>
            {report.days.map((d) => {
              const r = d.record;
              const notes = dayNotes(d);
              return (
                <tr
                  key={d.date}
                  data-status={d.status}
                  className={cn(
                    'border-b border-border align-top last:border-0',
                    quietRow(d) && 'bg-muted/30 text-muted-foreground',
                  )}
                >
                  <td className="whitespace-nowrap px-3 py-2">
                    <span className="font-medium">{formatDate(`${d.date}T00:00:00Z`)}</span>
                    <span className="ml-1.5 text-xs text-muted-foreground">{WEEKDAY_SHORT[d.weekday]}</span>
                  </td>
                  <td className="px-3 py-2">
                    <StatusPill day={d} />
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 tabular-nums">
                    {r?.checkIn?.time ? formatTime(r.checkIn.time) : '—'}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 tabular-nums">
                    {r?.checkOut?.time ? formatTime(r.checkOut.time) : r?.checkIn?.time ? 'Not yet' : '—'}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 tabular-nums">
                    {r?.checkIn?.time ? fmtHours(r.totalWorkingHours) : '—'}
                    {r?.overtimeHours ? (
                      <span className="block text-[11px] text-success">+{fmtHours(r.overtimeHours)} OT</span>
                    ) : null}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-xs">
                    {r?.lateBy ? (
                      <span className="text-orange-600">+{r.lateBy} min late</span>
                    ) : r?.checkIn?.time ? (
                      <span className={r.earlyBy ? 'text-success' : 'text-muted-foreground'}>{arrivalText(d)}</span>
                    ) : (
                      '—'
                    )}
                    {r?.earlyLeaveBy ? (
                      <span className="block text-amber-600">left {r.earlyLeaveBy} min early</span>
                    ) : null}
                  </td>
                  <td className="px-3 py-2">
                    {r?.checkIn?.time ? (
                      <div className="space-y-1">
                        <div>
                          <LocationLine prefix="In" loc={r.checkIn.location} />
                          <AreaLine area={r.checkInArea} />
                        </div>
                        {r.checkOut?.time && (
                          <div>
                            <LocationLine prefix="Out" loc={r.checkOut.location} />
                            <AreaLine area={r.checkOutArea} />
                          </div>
                        )}
                      </div>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </td>
                  <td className="max-w-[260px] px-3 py-2 text-xs text-muted-foreground">{notes || ''}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** The month grid of the existing calendar, one per month the period touches. */
function CalendarView({ report }: { report: Report }): ReactElement {
  const byKey = new Map(report.days.map((d) => [d.date, d]));
  const months: Array<{ year: number; month: number }> = [];
  for (let { year, month } = partsOfKey(report.period.from); ; ) {
    months.push({ year, month });
    if (dayKeyOf(year, month, 1) >= report.period.to.slice(0, 8) + '01') break;
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
  return (
    <div className="space-y-4">
      {months.map(({ year, month }) => {
        const name = MONTH_NAME(year, month);
        const lead = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
        const cells: (number | null)[] = [...Array<null>(lead).fill(null)];
        for (let d = 1; d <= daysInMonth(year, month); d++) cells.push(d);
        return (
          <Card key={`${year}-${month}`}>
            <CardContent className="p-4">
              {months.length > 1 && <p className="mb-2 text-sm font-semibold">{name}</p>}
              <div className="grid grid-cols-7 gap-2 text-center text-xs font-medium text-muted-foreground">
                {WEEKDAY_SHORT.map((w) => (
                  <div key={w} className="py-1">
                    {w}
                  </div>
                ))}
              </div>
              <div className="mt-2 grid grid-cols-7 gap-2">
                {cells.map((d, i) => {
                  if (d === null) return <div key={i} />;
                  const day = byKey.get(dayKeyOf(year, month, d));
                  if (!day) return <div key={i} className="h-20 rounded-md border border-transparent p-1.5 text-xs text-muted-foreground/40">{d}</div>;
                  const label = dayStatusText(day);
                  const r = day.record;
                  return (
                    <div
                      key={i}
                      aria-label={label ? `${d} ${name}: ${label}` : `${d} ${name}`}
                      title={[label, dayNotes(day)].filter(Boolean).join(' — ') || undefined}
                      className={cn('flex h-20 flex-col rounded-md border p-1.5 text-xs', REPORT_STATUS_CLASS[day.status])}
                    >
                      <span className="text-sm font-semibold">{d}</span>
                      {label && day.status !== 'before_joining' && day.status !== 'after_exit' && (
                        <span className="truncate text-[10px]">{REPORT_STATUS_LABEL[day.status]}</span>
                      )}
                      {r?.checkIn?.time && (
                        <span className="mt-auto truncate text-[10px] opacity-80">{formatTime(r.checkIn.time)}</span>
                      )}
                      {r?.lateBy ? <span className="text-[9px] font-bold text-orange-600">+{r.lateBy}m late</span> : null}
                      {r?.totalWorkingHours ? (
                        <span className="text-[9px] opacity-70">{r.totalWorkingHours.toFixed(1)}h</span>
                      ) : null}
                      {r?.regularization?.status === 'pending' && (
                        <span className="truncate text-[9px] font-semibold text-amber-600">Regularization pending</span>
                      )}
                    </div>
                  );
                })}
              </div>
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}

/**
 * What goes on paper: rendered straight into <body> while printing, so the
 * app's sidebar, header and scroll container never get in the way, and in
 * plain black on white whatever the screen theme.
 */
function PrintView({ report }: { report: Report }): ReactElement {
  const e = report.employee;
  const details: Array<[string, string]> = [
    ['Employee ID', e.employeeId],
    ['Department', e.department?.name ?? '—'],
    ['Designation', e.designation?.name ?? '—'],
    ['Shift', e.shift ? `${e.shift.name} (${e.shift.startTime}–${e.shift.endTime})` : 'No shift'],
    ['Joined', e.joiningDate ? formatDate(e.joiningDate) : '—'],
    ...(e.exitDate ? [['Exit date', formatDate(e.exitDate)] as [string, string]] : []),
    ['Field staff', e.isFieldStaff ? 'Yes' : 'No'],
    ['Reporting manager', e.reportingManager ? `${e.reportingManager.firstName} ${e.reportingManager.lastName}` : '—'],
  ];
  return (
    <div className="attendance-print text-black">
      <h1 className="text-lg font-bold">
        Attendance report — {e.firstName} {e.lastName}
      </h1>
      <p className="mb-2 text-xs">
        {periodLabel(report.period.from, report.period.to)} · printed {formatDateTime(new Date())} (IST)
      </p>
      <table className="mb-3 w-full text-[10px]">
        <tbody>
          <tr>
            {details.map(([k, v]) => (
              <td key={k} className="pr-3 align-top">
                <div className="font-semibold uppercase">{k}</div>
                <div>{v}</div>
              </td>
            ))}
          </tr>
        </tbody>
      </table>
      <div className="mb-3 grid grid-cols-5 gap-x-4 gap-y-0.5 text-[10px]">
        {summaryPairs(report.summary).map(([k, v]) => (
          <div key={k} className="flex justify-between border-b border-neutral-300">
            <span>{k}</span>
            <span className="font-semibold">{v}</span>
          </div>
        ))}
      </div>
      {report.leaves.length > 0 && (
        <p className="mb-2 text-[10px]">
          <span className="font-semibold">Leaves: </span>
          {report.leaves
            .map(
              (l) =>
                `${l.leaveType?.name ?? 'Leave'} ${formatDate(l.startDate)}–${formatDate(l.endDate)} (${fmtDays(l.days)} d, ${l.paid ? 'paid' : 'unpaid'}, ${l.status})`,
            )
            .join('; ')}
        </p>
      )}
      <table className="w-full border-collapse text-[9px]">
        <thead>
          <tr>
            {['Date', 'Day', 'Status', 'In', 'Out', 'Hours', 'Late / early', 'Check-in place', 'Check-out place', 'Notes'].map((h) => (
              <th key={h} className="border border-neutral-400 bg-neutral-100 px-1 py-0.5 text-left">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {report.days.map((d) => {
            const r = d.record;
            return (
              <tr key={d.date} className={quietRow(d) ? 'bg-neutral-100' : undefined}>
                <td className="border border-neutral-300 px-1">{formatDate(`${d.date}T00:00:00Z`)}</td>
                <td className="border border-neutral-300 px-1">{WEEKDAY_SHORT[d.weekday]}</td>
                <td className="border border-neutral-300 px-1">{dayStatusText(d)}</td>
                <td className="border border-neutral-300 px-1">{r?.checkIn?.time ? formatTime(r.checkIn.time) : ''}</td>
                <td className="border border-neutral-300 px-1">{r?.checkOut?.time ? formatTime(r.checkOut.time) : ''}</td>
                <td className="border border-neutral-300 px-1">{r?.checkIn?.time ? fmtHours(r.totalWorkingHours) : ''}</td>
                <td className="border border-neutral-300 px-1">
                  {[arrivalText(d), r?.earlyLeaveBy ? `left ${r.earlyLeaveBy} min early` : ''].filter(Boolean).join(', ')}
                </td>
                <td className="border border-neutral-300 px-1">{areaText(r?.checkInArea) || (r?.checkIn?.location?.address ?? '')}</td>
                <td className="border border-neutral-300 px-1">{areaText(r?.checkOutArea) || (r?.checkOut?.location?.address ?? '')}</td>
                <td className="border border-neutral-300 px-1">{dayNotes(d)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Only the print view goes on paper: everything else in <body> (the app root,
 * toasts) is hidden while printing, and the print view is hidden on screen.
 */
const PRINT_CSS = `
.attendance-print-root { display: none; }
@media print {
  @page { size: A4 landscape; margin: 10mm; }
  body > *:not(.attendance-print-root) { display: none !important; }
  .attendance-print-root { display: block !important; background: #fff; }
  .attendance-print tr { break-inside: avoid; }
}
`;

/**
 * HR's attendance report for one employee (`/attendance/employee/:id`): who
 * they are, the period's totals, every day of the period (leave, absent,
 * holiday, week off and "No record" days included) as a table or the month
 * calendar, the leaves that touch it, and Excel / print exports.
 */
export default function EmployeeAttendanceReport({ id }: { id: string }): ReactElement {
  const { from, to, setPeriod } = usePeriod();
  const [view, setView] = useState<'table' | 'calendar'>('table');
  const [printing, setPrinting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const { data, error, isLoading, isFetching, refetch } = useEmployeeAttendanceReport(id, from, to);
  const report = data?.data;
  const today = todayIST();
  const month = wholeMonthOf(from, to);

  // Render the print view, print, then drop it again (window.print blocks
  // until the dialog closes).
  useEffect(() => {
    if (!printing) return;
    window.print();
    setPrinting(false);
  }, [printing]);

  const shiftMonth = (delta: number): void => {
    const base = month ?? partsOfKey(from);
    let m = base.month + delta;
    let y = base.year;
    if (m < 1) {
      m = 12;
      y -= 1;
    } else if (m > 12) {
      m = 1;
      y += 1;
    }
    const p = monthPeriod(y, m);
    setPeriod(p.from, p.to);
  };

  const exportExcel = async (): Promise<void> => {
    if (!report) return;
    setExporting(true);
    try {
      await downloadXlsx(`attendance-${report.employee.employeeId}-${report.period.from}_to_${report.period.to}.xlsx`, [
        { name: 'Summary', rows: reportSummaryRows(report), widths: [30, 28, 14, 8, 8, 12, 22] },
        {
          name: 'Days',
          rows: reportDayRows(report),
          widths: [13, 6, 22, 10, 10, 8, 10, 12, 12, 11, 30, 36, 30, 36, 60],
        },
      ]);
    } catch (err) {
      toast.error(apiErrorMessage(err, 'Failed to export'));
    } finally {
      setExporting(false);
    }
  };

  const name = report ? `${report.employee.firstName} ${report.employee.lastName}` : 'Employee';

  return (
    <div className="space-y-6">
      <style>{PRINT_CSS}</style>
      <PageHeader
        title={report ? `${name} — Attendance report` : 'Attendance report'}
        description={periodLabel(from, to)}
        breadcrumbs={[
          { label: 'Home', to: '/dashboard' },
          { label: 'Attendance', to: '/attendance' },
          { label: 'Records', to: '/attendance/records' },
          { label: report ? name : 'Employee' },
        ]}
        actions={
          <>
            <Button variant="outline" onClick={() => void exportExcel()} disabled={!report} loading={exporting}>
              <FileSpreadsheet className="size-4" /> Export Excel
            </Button>
            <Button variant="outline" onClick={() => setPrinting(true)} disabled={!report}>
              <Printer className="size-4" /> Print
            </Button>
          </>
        }
      />

      {/* Period */}
      <div className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4 lg:flex-row lg:items-end lg:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => shiftMonth(-1)} aria-label="Previous month">
            <ChevronLeft className="size-4" />
          </Button>
          <span className="min-w-[160px] text-center text-sm font-semibold">
            {month ? MONTH_NAME(month.year, month.month) : 'Custom range'}
          </span>
          <Button variant="outline" size="sm" onClick={() => shiftMonth(1)} aria-label="Next month">
            <ChevronRight className="size-4" />
          </Button>
          {periodPresets(today).map((p) => {
            const active = p.from === from && p.to === to;
            return (
              <button
                key={p.label}
                type="button"
                onClick={() => setPeriod(p.from, p.to)}
                className={cn(
                  'rounded-full border px-3 py-1 text-xs transition-colors',
                  active ? 'border-primary bg-primary/10 text-primary' : 'border-input hover:bg-accent',
                )}
              >
                {p.label}
              </button>
            );
          })}
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <div>
            <Label htmlFor="report-from">From</Label>
            <Input
              id="report-from"
              type="date"
              value={from}
              max={to}
              onChange={(e) => {
                const v = e.target.value;
                if (DAY_KEY.test(v)) setPeriod(v, v > to ? v : to);
              }}
            />
          </div>
          <div>
            <Label htmlFor="report-to">To</Label>
            <Input
              id="report-to"
              type="date"
              value={to}
              min={from}
              onChange={(e) => {
                const v = e.target.value;
                if (DAY_KEY.test(v)) setPeriod(v < from ? v : from, v);
              }}
            />
          </div>
          <div className="inline-flex h-10 items-center rounded-lg bg-muted p-1" role="group" aria-label="View">
            {(
              [
                ['table', 'Table', Table2],
                ['calendar', 'Calendar', CalendarDays],
              ] as const
            ).map(([key, label, Icon]) => (
              <button
                key={key}
                type="button"
                aria-pressed={view === key}
                onClick={() => setView(key)}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium',
                  view === key ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
                )}
              >
                <Icon className="size-4" />
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {error && !report ? (
        <Card>
          <CardContent className="flex flex-col items-center gap-3 p-8 text-center text-sm">
            <p className="font-medium text-foreground">Couldn't load this attendance report</p>
            <p className="text-muted-foreground">{apiErrorMessage(error)}</p>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" onClick={() => void refetch()}>
                <RotateCw className="size-4" /> Retry
              </Button>
              <Button variant="outline" size="sm" asChild>
                <Link to="/attendance/records">Back to records</Link>
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : isLoading || !report ? (
        <div className="space-y-4">
          <Skeleton className="h-28 w-full" />
          <Skeleton className="h-40 w-full" />
          <Skeleton className="h-96 w-full" />
        </div>
      ) : (
        <div className={cn('space-y-6 transition-opacity', isFetching && 'opacity-70')}>
          <EmployeeCard report={report} />
          <SummaryTiles report={report} />
          <LeavesCard report={report} />
          {view === 'table' ? <DayTable report={report} /> : <CalendarView report={report} />}
        </div>
      )}

      {printing &&
        report &&
        createPortal(
          <div className="attendance-print-root">
            <PrintView report={report} />
          </div>,
          document.body,
        )}
    </div>
  );
}
