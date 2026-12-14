/**
 * The one rule for how many days of a leave type's annual allowance an
 * employee is allocated for a year, and the one test for "that row already
 * exists". Pure — no models — so the leave-year service (opening a year) and
 * the leave-attendance service (first use of a balance) share it without
 * importing each other.
 */
import { startOfBusinessDay } from './business-day.js';
import { probationEndOf, type ProbationFields } from './probation.js';

/**
 * The day an employee's paid leave starts to accrue: the end of their
 * probation (company rule — during probation every leave is unpaid, and the
 * paid allowance is pro-rated from the month probation ends). Falls back to
 * the joining date when probation cannot be worked out; null when neither is
 * known.
 */
export function paidLeaveFrom(employee: ProbationFields): Date | null {
  return probationEndOf(employee) ?? employee.joiningDate ?? null;
}

/**
 * The days of `daysAllowed` an employee whose paid leave starts on
 * `joiningDate` (callers pass {@link paidLeaveFrom}: the end of probation) is
 * allocated for `year`:
 *   • started before the year → the full allowance;
 *   • started in January → the full allowance (12/12);
 *   • started later in the year → `daysAllowed × (12 − startMonthIndex) / 12`,
 *     the starting month counting in full, rounded half-up to 0.5 day
 *     (24 days, probation ending 10 Dec → 2 days);
 *   • started after the year → 0.
 * The month is read in the business timezone.
 */
export function proRataAllocation(daysAllowed: number, joiningDate: Date, year: number): number {
  const joined = startOfBusinessDay(joiningDate);
  const joinedYear = joined.getUTCFullYear();
  if (joinedYear < year) return daysAllowed;
  if (joinedYear > year) return 0;
  const monthsLeft = 12 - joined.getUTCMonth();
  if (monthsLeft === 12) return daysAllowed;
  return Math.round((daysAllowed * monthsLeft * 2) / 12) / 2;
}

/** Is `err` MongoDB's duplicate-key error (E11000)? */
export const isDuplicateKey = (err: unknown): boolean => (err as { code?: number } | null)?.code === 11000;
