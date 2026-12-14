import { startOfBusinessDay } from './business-day.js';
export const DEFAULT_PROBATION_MONTHS = 6;
/**
 * The day label `months` calendar months after the business day `date`
 * falls on, clamped to the last day of the target month when it is shorter.
 */
export function addBusinessMonths(date, months) {
    const day = startOfBusinessDay(date);
    const target = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + months, 1));
    const lastOfTarget = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
    target.setUTCDate(Math.min(day.getUTCDate(), lastOfTarget));
    return target;
}
/**
 * The business day probation ends on (the first day the employee is
 * confirmed), by the same precedence as {@link isOnProbation}; null when none
 * of the three dates is known.
 */
export function probationEndOf(employee) {
    if (employee.probationEndDate)
        return startOfBusinessDay(employee.probationEndDate);
    if (employee.confirmationDate)
        return startOfBusinessDay(employee.confirmationDate);
    if (!employee.joiningDate)
        return null;
    return addBusinessMonths(employee.joiningDate, DEFAULT_PROBATION_MONTHS);
}
export function isOnProbation(employee, today = new Date()) {
    const end = probationEndOf(employee);
    return end !== null && end.getTime() > startOfBusinessDay(today).getTime();
}
//# sourceMappingURL=probation.js.map