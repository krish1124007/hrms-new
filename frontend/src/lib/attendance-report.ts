/**
 * Display rules and spreadsheet layouts for the attendance reports (the
 * per-employee report and the employee-wise summary), kept in one place so
 * the screen, the Excel file and the print-out say the same thing.
 */
import type {
  AttendanceArea,
  AttendanceSummaryRow,
  LocationPoint,
  AttendanceSummaryTotals,
  EmployeeAttendanceReport,
  ReportDay,
  ReportDayStatus,
} from './attendance.api';
import { addDaysToKey, dayKeyOf, daysInMonth, partsOfKey } from './business-day';
import { formatDate, formatDateTime, formatTime } from './format';
import type { SheetCell } from './sheet-export';

/** Human-readable label for a captured check-in/out location. */
export function locationText(loc?: LocationPoint): string {
  if (!loc || (loc.lat == null && loc.lng == null && !loc.address)) return 'No location';
  if (loc.address) return loc.address;
  return `${loc.lat!.toFixed(5)}, ${loc.lng!.toFixed(5)}`;
}

/** Google-Maps link for a point, or null when there are no coordinates. */
export function mapsHref(loc?: LocationPoint): string | null {
  if (!loc || loc.lat == null || loc.lng == null) return null;
  return `https://maps.google.com/?q=${loc.lat},${loc.lng}`;
}

/** `40 m` / `2.3 km`. */
export const distanceText = (m: number): string => (m < 1000 ? `${m} m` : `${(m / 1000).toFixed(1)} km`);

/** "Head Office (within 40 m)" / "Cc Road Tpi (2.3 km away)" — the punch's place, for exports. */
export function areaText(area?: AttendanceArea | null): string {
  if (!area) return '';
  const near = distanceText(area.distance);
  return area.inside ? `${area.name} (within ${near})` : `${area.name} (${near} away)`;
}

export const REPORT_STATUS_LABEL: Record<ReportDayStatus, string> = {
  present: 'Present',
  late: 'Late',
  half_day: 'Half day',
  absent: 'Absent',
  paid_leave: 'Paid leave',
  unpaid_leave: 'Unpaid leave',
  holiday: 'Holiday',
  weekend: 'Week off',
  no_record: 'No record',
  before_joining: 'Before joining',
  after_exit: 'After exit',
  upcoming: '—',
};

/** Badge colours per day status (Tailwind classes, light and dark). */
export const REPORT_STATUS_CLASS: Record<ReportDayStatus, string> = {
  present: 'bg-success/15 text-success border-success/30',
  late: 'bg-orange-500/15 text-orange-600 border-orange-500/30',
  half_day: 'bg-amber-500/15 text-amber-600 border-amber-500/30',
  absent: 'bg-destructive/15 text-destructive border-destructive/30',
  paid_leave: 'bg-blue-500/15 text-blue-600 border-blue-500/30',
  unpaid_leave: 'bg-rose-500/15 text-rose-600 border-rose-500/30',
  holiday: 'bg-purple-500/15 text-purple-600 border-purple-500/30',
  weekend: 'bg-slate-300/60 text-slate-700 border-slate-400 dark:bg-slate-700 dark:text-slate-200',
  no_record: 'border-dashed border-muted-foreground/40 text-muted-foreground',
  before_joining: 'border-transparent text-muted-foreground/70',
  after_exit: 'border-transparent text-muted-foreground/70',
  upcoming: 'border-transparent text-muted-foreground',
};

export const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** `7.50h`. */
export const fmtHours = (h: number | undefined | null): string => `${(h ?? 0).toFixed(2)}h`;

/** `45 min` / `2h 05m`. */
export function fmtMinutes(min: number): string {
  if (min < 60) return `${min} min`;
  return `${Math.floor(min / 60)}h ${String(min % 60).padStart(2, '0')}m`;
}

/** `1.5` / `2` — leave days may be halves. */
export const fmtDays = (n: number): string => (Number.isInteger(n) ? String(n) : n.toFixed(1));

/** A calendar month of the business calendar as a `from` / `to` pair. */
export function monthPeriod(year: number, month: number): { from: string; to: string } {
  return { from: dayKeyOf(year, month, 1), to: dayKeyOf(year, month, daysInMonth(year, month)) };
}

/** The quick ranges both reports offer, on the IST calendar of `today`. */
export function periodPresets(today: string): Array<{ label: string; from: string; to: string }> {
  const { year, month } = partsOfKey(today);
  const lastMonthEnd = addDaysToKey(dayKeyOf(year, month, 1), -1);
  const lm = partsOfKey(lastMonthEnd);
  return [
    { label: 'This month', ...monthPeriod(year, month) },
    { label: 'Last month', ...monthPeriod(lm.year, lm.month) },
    { label: 'This year', from: dayKeyOf(year, 1, 1), to: today },
  ];
}

/** The month a period is exactly, or null for any other range. */
export function wholeMonthOf(from: string, to: string): { year: number; month: number } | null {
  const { year, month, day } = partsOfKey(from);
  if (day !== 1) return null;
  return monthPeriod(year, month).to === to ? { year, month } : null;
}

/** `1 Oct 2026 – 31 Oct 2026`. */
export const periodLabel = (from: string, to: string): string =>
  from === to ? formatDate(`${from}T00:00:00Z`) : `${formatDate(`${from}T00:00:00Z`)} – ${formatDate(`${to}T00:00:00Z`)}`;

/** The day's status, with what explains it (holiday name, half-day leave). */
export function dayStatusText(d: ReportDay): string {
  const base = REPORT_STATUS_LABEL[d.status];
  if (d.status === 'holiday' && d.holidayName) return `${base} — ${d.holidayName}`;
  if (d.status === 'half_day' && d.record?.leaveRequestId && !d.record.checkIn?.time) {
    return d.record.isPaidLeave === false ? 'Half day (unpaid leave)' : 'Half day (paid leave)';
  }
  if (d.status === 'upcoming') return '';
  return base;
}

/** Regularization, HR correction and automatic notes of a day, as one line. */
export function dayNotes(d: ReportDay): string {
  const r = d.record;
  if (!r) return '';
  const notes: string[] = [];
  if (r.source === 'auto_absent') notes.push('Marked absent by the day close (no punch)');
  if (r.source === 'auto_checkout' || r.checkOut?.metadata?.autoCheckout) notes.push('Checked out automatically');
  if (r.source === 'correction') notes.push('Times corrected by HR');
  if (r.regularization) {
    const reg = r.regularization;
    const asked = [
      reg.requestedCheckIn ? `in ${formatTime(reg.requestedCheckIn)}` : '',
      reg.requestedCheckOut ? `out ${formatTime(reg.requestedCheckOut)}` : '',
    ]
      .filter(Boolean)
      .join(', ');
    notes.push(
      `Regularization ${reg.status}${asked ? ` (${asked})` : ''}: ${reg.reason}` +
        (reg.approvedAt ? ` — decided ${formatDateTime(reg.approvedAt)}` : ''),
    );
  }
  return notes.join(' · ');
}

/** `+20 min late` / `5 min early` / `On time` / '' — arrival against the late mark. */
export function arrivalText(d: ReportDay): string {
  const r = d.record;
  if (!r?.checkIn?.time) return '';
  if (r.lateBy > 0) return `+${r.lateBy} min late`;
  if (r.earlyBy) return `${r.earlyBy} min early`;
  return 'On time';
}

const yesNo = (b: boolean): string => (b ? 'Yes' : 'No');

/** Spreadsheet: one row per day of the report. */
export function reportDayRows(report: EmployeeAttendanceReport): SheetCell[][] {
  const header = [
    'Date',
    'Day',
    'Status',
    'Check-in',
    'Check-out',
    'Hours',
    'Late (min)',
    'Early arrival (min)',
    'Left early (min)',
    'Overtime (h)',
    'Check-in place',
    'Check-in location',
    'Check-out place',
    'Check-out location',
    'Notes',
  ];
  const rows = report.days.map((d) => {
    const r = d.record;
    return [
      formatDate(`${d.date}T00:00:00Z`),
      WEEKDAY_SHORT[d.weekday],
      dayStatusText(d) || REPORT_STATUS_LABEL[d.status],
      r?.checkIn?.time ? formatTime(r.checkIn.time) : '',
      r?.checkOut?.time ? formatTime(r.checkOut.time) : '',
      r ? Number((r.totalWorkingHours ?? 0).toFixed(2)) : '',
      r?.lateBy ? r.lateBy : '',
      r?.earlyBy ? r.earlyBy : '',
      r?.earlyLeaveBy ? r.earlyLeaveBy : '',
      r?.overtimeHours ? Number(r.overtimeHours.toFixed(2)) : '',
      areaText(r?.checkInArea),
      r?.checkIn?.time ? locationText(r.checkIn.location) : '',
      areaText(r?.checkOutArea),
      r?.checkOut?.time ? locationText(r.checkOut.location) : '',
      dayNotes(d),
    ];
  });
  return [header, ...rows];
}

/** The totals as label/value pairs, in the order the screen shows them. */
export function summaryPairs(s: AttendanceSummaryTotals): Array<[string, string | number]> {
  return [
    ['Working days', s.workingDays],
    ['Working days so far', s.workingDaysToDate],
    ['Present', s.present],
    ['Late', s.late],
    ['Half day', s.halfDay],
    ['Absent', s.absent],
    ['Paid leave (days)', s.paidLeave],
    ['Unpaid leave (days)', s.unpaidLeave],
    ['Holidays', s.holidays],
    ['Week offs', s.weekOffs],
    ['No record', s.noRecord],
    ['Days worked', s.workedDays],
    ['Total hours', s.totalHours],
    ['Average hours per worked day', s.avgHoursPerWorkedDay],
    ['Late arrivals', s.lateCount],
    ['Late minutes (total)', s.lateMinutes],
    ['Early leaves', s.earlyLeaveCount],
    ['Early-leave minutes (total)', s.earlyLeaveMinutes],
    ['Overtime hours', s.overtimeHours],
  ];
}

/** Spreadsheet: the report's header and totals. */
export function reportSummaryRows(report: EmployeeAttendanceReport): SheetCell[][] {
  const e = report.employee;
  const rows: SheetCell[][] = [
    ['Employee', `${e.firstName} ${e.lastName}`],
    ['Employee ID', e.employeeId],
    ['Department', e.department?.name ?? ''],
    ['Designation', e.designation?.name ?? ''],
    ['Shift', e.shift ? `${e.shift.name} (${e.shift.startTime}–${e.shift.endTime})` : 'Default'],
    ['Joining date', e.joiningDate ? formatDate(e.joiningDate) : ''],
    ...(e.exitDate ? [['Exit date', formatDate(e.exitDate)] as SheetCell[]] : []),
    ['Field staff', yesNo(e.isFieldStaff)],
    ['Reporting manager', e.reportingManager ? `${e.reportingManager.firstName} ${e.reportingManager.lastName}` : ''],
    ['Period', periodLabel(report.period.from, report.period.to)],
    [],
    ['Summary', ''],
    ...summaryPairs(report.summary),
  ];
  if (report.leaves.length > 0) {
    rows.push([], ['Leave requests', '', '', '', '', '', ''], ['Type', 'From', 'To', 'Days', 'Paid', 'Status', 'Applied on']);
    for (const l of report.leaves) {
      rows.push([
        l.leaveType?.name ?? '',
        formatDate(l.startDate),
        formatDate(l.endDate),
        l.days,
        yesNo(l.paid),
        l.status,
        formatDateTime(l.appliedAt),
      ]);
    }
  }
  return rows;
}

/** Spreadsheet: the employee-wise summary, one row per employee plus a totals row. */
export function summaryTableRows(rows: AttendanceSummaryRow[], totals?: AttendanceSummaryTotals): SheetCell[][] {
  const header = [
    'Employee ID',
    'Employee',
    'Department',
    'Working days',
    'Present',
    'Late',
    'Half day',
    'Absent',
    'Paid leave',
    'Unpaid leave',
    'Holidays',
    'Week offs',
    'No record',
    'Days worked',
    'Total hours',
    'Avg hours / day',
    'Late arrivals',
    'Late minutes',
    'Overtime hours',
  ];
  const line = (id: string, name: string, dept: string, s: AttendanceSummaryTotals): SheetCell[] => [
    id,
    name,
    dept,
    s.workingDays,
    s.present,
    s.late,
    s.halfDay,
    s.absent,
    s.paidLeave,
    s.unpaidLeave,
    s.holidays,
    s.weekOffs,
    s.noRecord,
    s.workedDays,
    s.totalHours,
    s.avgHoursPerWorkedDay,
    s.lateCount,
    s.lateMinutes,
    s.overtimeHours,
  ];
  const body = rows.map((r) =>
    line(r.employee.employeeId, `${r.employee.firstName} ${r.employee.lastName}`, r.employee.department?.name ?? '', r.summary),
  );
  return [header, ...body, ...(totals ? [line('', 'Total', '', totals)] : [])];
}
