import { type ProbationFields } from './probation.js';
/**
 * The day an employee's paid leave starts to accrue: the end of their
 * probation (company rule — during probation every leave is unpaid, and the
 * paid allowance is pro-rated from the month probation ends). Falls back to
 * the joining date when probation cannot be worked out; null when neither is
 * known.
 */
export declare function paidLeaveFrom(employee: ProbationFields): Date | null;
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
export declare function proRataAllocation(daysAllowed: number, joiningDate: Date, year: number): number;
/** Is `err` MongoDB's duplicate-key error (E11000)? */
export declare const isDuplicateKey: (err: unknown) => boolean;
//# sourceMappingURL=leave-allocation.d.ts.map