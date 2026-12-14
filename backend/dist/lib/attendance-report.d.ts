/**
 * Attendance reports — what one day of an employee's period "was", and the
 * period's totals. Shared by the per-employee report
 * (`GET /attendance/employee/:id/report`) and the employee-wise summary
 * (`GET /attendance/summary`) so the two never count a day differently.
 *
 * A stored row speaks for itself, with two refinements the raw `status`
 * cannot express:
 *   • unpaid leave is stamped `absent` (payroll docks it like an absence) but
 *     carries the `leaveRequestId` of the leave behind it — reported as
 *     `unpaid_leave`, not as an unexplained absence;
 *   • a `present` row with `lateBy > 0` is a late arrival (older rows were
 *     never re-stamped `late`), the same rule the calendar uses.
 *
 * A day without a row is never made into an absence (the "No record" rule of
 * the calendar): it is a week off / holiday by the day classifier, outside
 * the employment, still to come, or `no_record`.
 */
import type { DayKind } from './day-classifier.js';
export type ReportDayStatus = 'present' | 'late' | 'half_day' | 'absent' | 'paid_leave' | 'unpaid_leave' | 'holiday' | 'weekend' | 'no_record' | 'before_joining' | 'after_exit' | 'upcoming';
/** The fields of an attendance row the report reads. */
export interface ReportRow {
    status: string;
    lateBy?: number | null;
    earlyLeaveBy?: number | null;
    totalWorkingHours?: number | null;
    overtimeHours?: number | null;
    checkIn?: {
        time?: Date | string | null;
    } | null;
    leaveRequestId?: unknown;
    isPaidLeave?: boolean | null;
}
/** What a stored row says the day was. */
export declare function rowDayStatus(row: ReportRow): ReportDayStatus;
/**
 * Days of leave a row stands for, paid and unpaid: a whole day for an
 * `on_leave` / unpaid-`absent` row, half a day for a half-day leave row
 * (`half_day` stamped by a leave, nobody punched). A day the person worked
 * despite a leave tag counts as worked, not as leave.
 */
export declare function leaveShare(row: ReportRow): {
    paid: number;
    unpaid: number;
};
/** What a day with no row was. Keys are `YYYY-MM-DD` business days. */
export declare function emptyDayStatus(key: string, ctx: {
    kind: DayKind;
    todayKey: string;
    joiningKey: string | null;
    exitKey: string | null;
}): ReportDayStatus;
export interface AttendanceSummary {
    /** Calendar days in the period. */
    calendarDays: number;
    /** Working days (not a week off / holiday for this employee) while employed. */
    workingDays: number;
    /** The working days up to and including today. */
    workingDaysToDate: number;
    present: number;
    late: number;
    halfDay: number;
    absent: number;
    /** Days; a half-day leave counts 0.5. */
    paidLeave: number;
    unpaidLeave: number;
    holidays: number;
    weekOffs: number;
    /** Past working days with no attendance row at all. */
    noRecord: number;
    /** Days with a check-in. */
    workedDays: number;
    totalHours: number;
    /** `totalHours / workedDays`, 2 decimals; 0 without worked days. */
    avgHoursPerWorkedDay: number;
    /** Days checked in after the late mark, and the minutes past it in total. */
    lateCount: number;
    lateMinutes: number;
    earlyLeaveCount: number;
    earlyLeaveMinutes: number;
    overtimeHours: number;
}
export declare function emptySummary(): AttendanceSummary;
/**
 * Add one day of the period to `summary` (mutated). `kind` is the
 * classifier's verdict for the employee; `employed` whether the day falls
 * between joining and exit; `elapsed` whether it is today or earlier.
 */
export declare function addDay(summary: AttendanceSummary, day: {
    status: ReportDayStatus;
    kind: DayKind;
    employed: boolean;
    elapsed: boolean;
    row: ReportRow | null;
}): void;
/** Round the running sums and work out the average (mutates and returns `summary`). */
export declare function finishSummary(summary: AttendanceSummary): AttendanceSummary;
/** Field-wise sum of several summaries (for the summary report's totals row). */
export declare function sumSummaries(all: AttendanceSummary[]): AttendanceSummary;
//# sourceMappingURL=attendance-report.d.ts.map