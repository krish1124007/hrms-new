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
/* eslint-disable no-console -- CLI script: its result must print regardless of LOG_LEVEL */
import 'dotenv/config';
import type { Types } from 'mongoose';
import { connectDatabase, disconnectDatabase } from '../config/database.js';
import { isMainModule } from '../lib/is-main-module.js';
import { paidLeaveFrom, proRataAllocation } from '../lib/leave-allocation.js';
import { Employee } from '../models/employee.model.js';
import { LeaveBalance } from '../models/leave-balance.model.js';
import { LeaveRequest } from '../models/leave-request.model.js';
import { LeaveType } from '../models/leave-type.model.js';
import { isUnpaidLeaveType, leaveYear } from '../services/leave-attendance.service.js';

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

interface RuleEmployee {
  _id: Types.ObjectId;
  employeeId?: string;
  firstName?: string;
  lastName?: string;
  joiningDate: Date;
  probationEndDate?: Date;
  confirmationDate?: Date;
}

function parseArgs(argv: readonly string[]): { apply: boolean; year: number } {
  let apply = false;
  let year = leaveYear(new Date());
  for (const arg of argv) {
    if (arg === '--apply') apply = true;
    else if (arg === '--dry-run') apply = false;
    else if (/^--year=\d{4}$/.test(arg)) year = Number(arg.slice('--year='.length));
    else throw new Error(`Unknown argument "${arg}". Usage: apply-probation-leave-rule [--year=YYYY] [--apply]`);
  }
  return { apply, year };
}

/** A business-day label as YYYY-MM-DD. */
const dayOf = (date: Date): string => date.toISOString().slice(0, 10);

export async function runProbationLeaveRule(
  argv: readonly string[],
  print: (line: string) => void = console.log,
): Promise<ProbationRuleResult> {
  const { apply, year } = parseArgs(argv);
  print(
    apply
      ? `Probation leave rule for ${year} — applying changes`
      : `Probation leave rule for ${year} — dry run (nothing is written; re-run with --apply to write)`,
  );

  const types = (await LeaveType.find({ isActive: true }).lean().exec()).filter((t) => !isUnpaidLeaveType(t));
  const typeById = new Map(types.map((t) => [String(t._id), t]));

  const employees = (await Employee.find({ status: { $in: ['active', 'onNotice'] } })
    .select('employeeId firstName lastName joiningDate probationEndDate confirmationDate')
    .sort({ employeeId: 1, _id: 1 })
    .lean()
    .exec()) as unknown as RuleEmployee[];

  const changes: ProbationBalanceChange[] = [];
  const pending: ProbationPendingRequest[] = [];
  const startOfYear = new Date(Date.UTC(year, 0, 1));

  for (const emp of employees) {
    const from = paidLeaveFrom(emp);
    // Probation ended before the year: the full allowance, as before.
    if (!from || from < startOfYear) continue;
    const name = [emp.firstName, emp.lastName].filter(Boolean).join(' ');

    // eslint-disable-next-line no-await-in-loop
    const rows = await LeaveBalance.find({ employeeId: emp._id, year, leaveTypeId: { $in: types.map((t) => t._id) } })
      .lean()
      .exec();
    for (const row of rows) {
      const type = typeById.get(String(row.leaveTypeId));
      if (!type) continue;
      const target = proRataAllocation(type.daysAllowed ?? 0, from, year);
      const floor = Math.max((row.used ?? 0) - (row.carried ?? 0) - (row.adjusted ?? 0), 0);
      const next = Math.max(target, floor);
      const before = row.allocated ?? 0;
      if (!(next < before)) continue;
      changes.push({
        employeeId: emp.employeeId,
        name,
        probationEnds: dayOf(from),
        leaveType: type.code ?? type.name,
        allocatedBefore: before,
        allocatedAfter: next,
        used: row.used ?? 0,
      });
      if (apply) {
        // Only while the row is still as read, so a concurrent change is not overwritten.
        // eslint-disable-next-line no-await-in-loop
        await LeaveBalance.updateOne({ _id: row._id, allocated: before }, { $set: { allocated: next } }).exec();
      }
    }

    // Pending paid leave that starts while still on probation.
    // eslint-disable-next-line no-await-in-loop
    const waiting = await LeaveRequest.find({
      employeeId: emp._id,
      status: 'pending',
      leaveTypeId: { $in: types.map((t) => t._id) },
      startDate: { $lt: from },
    })
      .lean()
      .exec();
    for (const req of waiting) {
      const type = typeById.get(String(req.leaveTypeId));
      pending.push({
        requestId: String(req._id),
        employeeId: emp.employeeId,
        name,
        probationEnds: dayOf(from),
        leaveType: type?.code ?? type?.name ?? '?',
        startDate: dayOf(req.startDate),
        days: req.days,
      });
    }
  }

  for (const c of changes) {
    print(
      `  ${c.employeeId ?? '—'}  ${c.name}  (probation ends ${c.probationEnds})  ${c.leaveType}: ` +
        `allocated ${c.allocatedBefore} → ${c.allocatedAfter}` +
        (c.used > 0 ? `  (used ${c.used}, kept)` : ''),
    );
  }
  print(
    `Balances lowered: ${changes.length}` +
      (apply ? ' — applied.' : changes.length > 0 ? ' — dry run, nothing written.' : '.'),
  );
  if (pending.length > 0) {
    print('Pending paid leave starting during probation (decide these by hand; not changed):');
    for (const p of pending) {
      print(`  ${p.employeeId ?? '—'}  ${p.name}  ${p.leaveType} from ${p.startDate}, ${p.days} day(s) — probation ends ${p.probationEnds}`);
    }
  }
  return { applied: apply, year, changes, pending };
}

async function main(): Promise<void> {
  await connectDatabase();
  try {
    await runProbationLeaveRule(process.argv.slice(2));
  } finally {
    await disconnectDatabase();
  }
}

// Run only when executed (tsx / node), never when imported (tests).
if (isMainModule(import.meta.url)) {
  main()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('apply-probation-leave-rule failed:', err instanceof Error ? err.message : err);
      process.exit(1);
    });
}
