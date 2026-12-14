/**
 * Apply the probation leave rule to balances that already exist.
 *
 *   npm run leave:probation-rule                          dry run for the current leave year
 *   npm run leave:probation-rule -- --year=2026 --apply   writes the changes
 *   node dist/scripts/apply-probation-leave-rule.js [--year=YYYY] [--apply]   (from a built deploy)
 *
 * Company rule (Dec 2026): the first six months after joining are probation
 * (or until HR's `probationEndDate` / `confirmationDate`), every leave taken
 * then is unpaid, and the paid allowance is pro-rated from the month probation
 * ends. New allocations follow it on their own (`paidLeaveFrom`), but rows
 * created earlier were pro-rated from the joining month — or given in full —
 * and allocation never overwrites a row.
 *
 * For every active / on-notice employee whose probation ends in or after
 * `year`, and every balance row of that year for an active paid type:
 *   target   = proRataAllocation(daysAllowed, probation end, year)
 *   floor    = max(used − carried − adjusted, 0)   — leave already taken is never clawed back
 *   new      = max(target, floor)
 * and `allocated` is lowered to `new` when it is higher. It is never raised
 * (HR may have set a figure by hand). Nothing else on the row changes.
 *
 * It also lists pending requests for paid types that start before the
 * employee's probation ends — the new rule refuses those on application, but
 * ones filed earlier are still waiting; HR decides them (reject and re-apply
 * as Unpaid Leave). They are only listed, never changed.
 *
 * Re-running is harmless: rows already at the target are not listed.
 * Reads MONGODB_URI (backend/.env or the shell) like the other scripts.
 */
import 'dotenv/config';
export interface ProbationBalanceChange {
    employeeId?: string;
    name: string;
    probationEnds: string;
    leaveType: string;
    allocatedBefore: number;
    allocatedAfter: number;
    used: number;
}
export interface ProbationPendingRequest {
    requestId: string;
    employeeId?: string;
    name: string;
    probationEnds: string;
    leaveType: string;
    startDate: string;
    days: number;
}
export interface ProbationRuleResult {
    applied: boolean;
    year: number;
    changes: ProbationBalanceChange[];
    pending: ProbationPendingRequest[];
}
export declare function runProbationLeaveRule(argv: readonly string[], print?: (line: string) => void): Promise<ProbationRuleResult>;
//# sourceMappingURL=apply-probation-leave-rule.d.ts.map