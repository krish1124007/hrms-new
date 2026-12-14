const hasLeave = (row) => row.leaveRequestId != null;
/** What a stored row says the day was. */
export function rowDayStatus(row) {
    switch (row.status) {
        case 'on_leave':
            // Paid leave is the only kind stamped `on_leave`.
            return row.isPaidLeave === false ? 'unpaid_leave' : 'paid_leave';
        case 'absent':
            // Unpaid leave is stamped `absent` with the leave it came from.
            return hasLeave(row) && row.isPaidLeave !== true ? 'unpaid_leave' : 'absent';
        case 'present':
            return (row.lateBy ?? 0) > 0 ? 'late' : 'present';
        case 'late':
        case 'half_day':
        case 'holiday':
        case 'weekend':
            return row.status;
        default:
            return 'absent';
    }
}
/**
 * Days of leave a row stands for, paid and unpaid: a whole day for an
 * `on_leave` / unpaid-`absent` row, half a day for a half-day leave row
 * (`half_day` stamped by a leave, nobody punched). A day the person worked
 * despite a leave tag counts as worked, not as leave.
 */
export function leaveShare(row) {
    const status = rowDayStatus(row);
    if (status === 'paid_leave')
        return { paid: 1, unpaid: 0 };
    if (status === 'unpaid_leave')
        return { paid: 0, unpaid: 1 };
    if (status === 'half_day' && hasLeave(row) && !row.checkIn?.time) {
        return row.isPaidLeave === false ? { paid: 0, unpaid: 0.5 } : { paid: 0.5, unpaid: 0 };
    }
    return { paid: 0, unpaid: 0 };
}
/** What a day with no row was. Keys are `YYYY-MM-DD` business days. */
export function emptyDayStatus(key, ctx) {
    if (ctx.joiningKey && key < ctx.joiningKey)
        return 'before_joining';
    if (ctx.exitKey && key > ctx.exitKey)
        return 'after_exit';
    if (ctx.kind === 'weekend')
        return 'weekend';
    if (ctx.kind === 'holiday')
        return 'holiday';
    // Today with no punch yet is not missing — the day is not over.
    if (key >= ctx.todayKey)
        return 'upcoming';
    return 'no_record';
}
export function emptySummary() {
    return {
        calendarDays: 0,
        workingDays: 0,
        workingDaysToDate: 0,
        present: 0,
        late: 0,
        halfDay: 0,
        absent: 0,
        paidLeave: 0,
        unpaidLeave: 0,
        holidays: 0,
        weekOffs: 0,
        noRecord: 0,
        workedDays: 0,
        totalHours: 0,
        avgHoursPerWorkedDay: 0,
        lateCount: 0,
        lateMinutes: 0,
        earlyLeaveCount: 0,
        earlyLeaveMinutes: 0,
        overtimeHours: 0,
    };
}
const round2 = (n) => Math.round(n * 100) / 100;
/**
 * Add one day of the period to `summary` (mutated). `kind` is the
 * classifier's verdict for the employee; `employed` whether the day falls
 * between joining and exit; `elapsed` whether it is today or earlier.
 */
export function addDay(summary, day) {
    summary.calendarDays += 1;
    if (day.employed && day.kind === 'working') {
        summary.workingDays += 1;
        if (day.elapsed)
            summary.workingDaysToDate += 1;
    }
    switch (day.status) {
        case 'present':
            summary.present += 1;
            break;
        case 'late':
            summary.late += 1;
            break;
        case 'half_day':
            summary.halfDay += 1;
            break;
        case 'absent':
            summary.absent += 1;
            break;
        case 'holiday':
            summary.holidays += 1;
            break;
        case 'weekend':
            summary.weekOffs += 1;
            break;
        case 'no_record':
            summary.noRecord += 1;
            break;
        default:
            break;
    }
    const row = day.row;
    if (!row)
        return;
    const leave = leaveShare(row);
    summary.paidLeave += leave.paid;
    summary.unpaidLeave += leave.unpaid;
    if (row.checkIn?.time)
        summary.workedDays += 1;
    summary.totalHours += row.totalWorkingHours ?? 0;
    summary.overtimeHours += row.overtimeHours ?? 0;
    if ((row.lateBy ?? 0) > 0) {
        summary.lateCount += 1;
        summary.lateMinutes += row.lateBy ?? 0;
    }
    if ((row.earlyLeaveBy ?? 0) > 0) {
        summary.earlyLeaveCount += 1;
        summary.earlyLeaveMinutes += row.earlyLeaveBy ?? 0;
    }
}
/** Round the running sums and work out the average (mutates and returns `summary`). */
export function finishSummary(summary) {
    summary.totalHours = round2(summary.totalHours);
    summary.overtimeHours = round2(summary.overtimeHours);
    summary.avgHoursPerWorkedDay = summary.workedDays > 0 ? round2(summary.totalHours / summary.workedDays) : 0;
    return summary;
}
/** Field-wise sum of several summaries (for the summary report's totals row). */
export function sumSummaries(all) {
    const total = emptySummary();
    for (const s of all) {
        for (const k of Object.keys(total))
            total[k] += s[k];
    }
    total.totalHours = round2(total.totalHours);
    total.overtimeHours = round2(total.overtimeHours);
    total.avgHoursPerWorkedDay = total.workedDays > 0 ? round2(total.totalHours / total.workedDays) : 0;
    return total;
}
//# sourceMappingURL=attendance-report.js.map