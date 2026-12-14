/**
 * The leave year: opening it, pro-rating a joiner's allowance, carrying
 * unused days forward.
 *
 * Balances are one row per (employee, leave type, year). Nothing used to
 * create next year's rows or move December's remainder across — it vanished
 * on 1 January — and anyone who joined mid-year was lazily given a full
 * year's `daysAllowed` the first time they applied.
 *
 *   • Pro-rata from the end of probation (company rule: the first six
 *     months are unpaid; `paidLeaveFrom`). Probation ended before the year →
 *     the full allowance. Ends during it → `daysAllowed × (12 − monthIndex) / 12`,
 *     that month counting in full (January is 12/12, December 1/12), rounded
 *     half-up to the nearest 0.5 day: joined 10 Jun, probation to 10 Dec →
 *     24 days × 1/12 = 2 that year, the full 24 the next. The month is read
 *     in the business timezone.
 *   • Allocation never overwrites. A balance row is only created where none
 *     exists, so HR's hand-set figures, `used` and `adjusted` survive any
 *     re-run. Unpaid and inactive types get no allocation; neither does a
 *     pro-rated figure of 0 (no row is better than a 0 row HR cannot top up).
 *   • Carry-forward. For types with `carryForward.enabled`, the new year's
 *     `carried` is `min(max(remaining, 0), carryForward.maxDays)`, where
 *     `remaining = allocated + carried + adjusted − used` of the year before.
 *     Balances are allocated lazily, so an employee who never applied for a
 *     type has no row for it: their previous-year allocation was never
 *     materialised, but it was theirs and entirely unused, so `remaining` is
 *     then `proRataAllocation(daysAllowed, from, year − 1)`, where `from` is
 *     the later of their joining date and the leave type's creation date
 *     (a type that did not exist yet allocated nothing; 0 if either is after
 *     that year). A row that exists always wins over that figure.
 *     It is set only while `carried` is still 0, so it is applied once.
 *   • `openLeaveYear` is idempotent and safe to repeat — by the 1 Jan job, by
 *     HR from the UI, or to finish a run that failed part way.
 *
 * `proRataAllocation` lives in lib/leave-allocation (shared with the
 * leave-attendance service's first-use allocation, so there is one rule).
 * This module depends on leave-attendance.service (the unpaid-type rules);
 * that module does not import this one.
 */
import { Types } from 'mongoose';
import { logger } from '../config/logger.js';
import { AppError } from '../lib/errors.js';
import { isDuplicateKey, paidLeaveFrom, proRataAllocation } from '../lib/leave-allocation.js';
import { Employee } from '../models/employee.model.js';
import { LeaveBalance } from '../models/leave-balance.model.js';
import { LeaveType, type ILeaveType } from '../models/leave-type.model.js';
import { isUnpaidLeaveType } from './leave-attendance.service.js';

export { proRataAllocation };

/**
 * What allocation needs of an employee: who they are, when they joined and
 * when their probation ends (paid leave is pro-rated from then — see
 * `paidLeaveFrom`).
 */
export interface AllocatableEmployee {
  _id: Types.ObjectId | string;
  joiningDate: Date;
  probationEndDate?: Date;
  confirmationDate?: Date;
}

type AllocatableType = Pick<ILeaveType, '_id' | 'daysAllowed' | 'carryForward'> & { createdAt?: Date };

export interface OpenLeaveYearCounts {
  /** Balance rows created. */
  created: number;
  /** Balances that received a carried-forward figure. */
  carried: number;
  /** (employee, leave type) pairs left as they were: the balance already existed, or there was nothing to allocate. */
  skipped: number;
}

/**
 * A run that did not finish: `failed` employees could not be processed; every
 * other employee was. `counts` is what was written before and around the
 * failures. Running the year again finishes it.
 */
export class LeaveYearIncompleteError extends AppError {
  public readonly year: number;
  public readonly failed: number;
  public readonly counts: OpenLeaveYearCounts;

  constructor(year: number, failed: number, counts: OpenLeaveYearCounts) {
    super(
      `Opening leave year ${year} failed for ${failed} employee(s); the rest were done — run it again to finish`,
      500,
      'LEAVE_YEAR_INCOMPLETE',
      { year, failed, ...counts },
    );
    this.year = year;
    this.failed = failed;
    this.counts = { ...counts };
  }
}

/** Active, paid leave types: the ones that carry an annual allocation. */
async function allocatableTypes(): Promise<AllocatableType[]> {
  const types = await LeaveType.find({ isActive: true, paidLeave: { $ne: false } })
    .lean<(AllocatableType & Pick<ILeaveType, 'code' | 'name' | 'paidLeave'>)[]>()
    .exec();
  return types.filter((type) => !isUnpaidLeaveType(type));
}

/**
 * Create the (employee, type, year) balance with its pro-rated allocation
 * unless one exists. True only if this call created it.
 */
export async function allocateLeaveType(
  employee: AllocatableEmployee,
  leaveType: Pick<ILeaveType, '_id' | 'daysAllowed'>,
  year: number,
): Promise<boolean> {
  const key = { employeeId: employee._id, leaveTypeId: leaveType._id, year };
  if (await LeaveBalance.exists(key)) return false;
  const from = paidLeaveFrom(employee);
  const allocated = from ? proRataAllocation(leaveType.daysAllowed ?? 0, from, year) : 0;
  if (!(allocated > 0)) return false;
  try {
    // An insert, not an upsert: an upsert that finds the row would still bump
    // its `updatedAt`, and a repeat run must touch nothing.
    await LeaveBalance.create({ ...key, allocated });
    return true;
  } catch (err) {
    // The balance already exists (or a concurrent allocation just created it).
    if (isDuplicateKey(err)) return false;
    throw err;
  }
}

/**
 * Allocate every type for one employee, keeping `counts` current as each row
 * is written (so a failure part way still leaves it accurate).
 */
async function allocateTypes(
  employee: AllocatableEmployee,
  types: readonly AllocatableType[],
  year: number,
  counts: OpenLeaveYearCounts,
): Promise<void> {
  for (const type of types) {
    // eslint-disable-next-line no-await-in-loop
    if (await allocateLeaveType(employee, type, year)) counts.created += 1;
    else counts.skipped += 1;
  }
}

/**
 * Give `employee` a balance for `year` for every active paid leave type that
 * has none, pro-rated to when they joined. Never overwrites. Returns the
 * number of rows created.
 */
export async function allocateForEmployee(employee: AllocatableEmployee, year: number): Promise<number> {
  const counts: OpenLeaveYearCounts = { created: 0, carried: 0, skipped: 0 };
  await allocateTypes(employee, await allocatableTypes(), year, counts);
  return counts.created;
}

/**
 * What `employee` was due of `type` in `year` when no balance row was ever
 * made: the pro-rated allowance from the later of their joining and the type
 * being created, so a type that did not exist yet (or was created in or
 * after `year`) allocated nothing.
 */
function impliedAllocation(type: AllocatableType, employee: AllocatableEmployee, year: number): number {
  const createdAt = type.createdAt;
  const eligible = paidLeaveFrom(employee);
  if (!eligible) return 0;
  const from = createdAt && createdAt > eligible ? createdAt : eligible;
  return proRataAllocation(type.daysAllowed ?? 0, from, year);
}

/**
 * Carry the previous year's remainder into `year` for the given
 * carry-forward types, adding to `counts.carried` for each balance that
 * receives one.
 */
async function carryForward(
  employee: AllocatableEmployee,
  types: readonly AllocatableType[],
  year: number,
  counts: OpenLeaveYearCounts,
): Promise<void> {
  if (types.length === 0) return;
  const previous = await LeaveBalance.find({
    employeeId: employee._id,
    leaveTypeId: { $in: types.map((type) => type._id) },
    year: year - 1,
  })
    .lean()
    .exec();

  for (const type of types) {
    const before = previous.find((balance) => String(balance.leaveTypeId) === String(type._id));
    // No row: nothing of the previous year's allocation was used (a row appears
    // with the first application), so all of what they were due is left.
    const remaining = before
      ? (before.allocated ?? 0) + (before.carried ?? 0) + (before.adjusted ?? 0) - (before.used ?? 0)
      : impliedAllocation(type, employee, year - 1);
    const amount = Math.min(Math.max(remaining, 0), type.carryForward?.maxDays ?? 0);
    if (!(amount > 0)) continue;
    // Only while nothing has been carried yet, so a re-run leaves it be. An
    // upsert: when allocation made no new-year row (nothing allocated this
    // year) the carry still lands, in a row of its own. If the row exists
    // with a carry already, the filter misses and the insert hits the unique
    // (employee, type, year) index — nothing to do.
    try {
      // eslint-disable-next-line no-await-in-loop
      const result = await LeaveBalance.updateOne(
        { employeeId: employee._id, leaveTypeId: type._id, year, carried: { $in: [0, null] } },
        { $set: { carried: amount }, $setOnInsert: { allocated: 0 } },
        { upsert: true },
      ).exec();
      if (result.modifiedCount > 0 || result.upsertedCount > 0) counts.carried += 1;
    } catch (err) {
      if (!isDuplicateKey(err)) throw err;
    }
  }
}

/**
 * Open `year` for every active employee (or just `opts.employeeIds`): create
 * the balances that are missing, pro-rated for mid-year joiners, then carry
 * the previous year's remainder forward for types that allow it.
 *
 * Idempotent. One employee failing does not stop the rest; the run then
 * throws (a retry finishes the job) once everyone else has been done.
 */
export async function openLeaveYear(
  year: number,
  opts: { employeeIds?: string[] } = {},
): Promise<OpenLeaveYearCounts> {
  const types = await allocatableTypes();
  const carryTypes = types.filter((type) => type.carryForward?.enabled);
  // Employees on notice still work and apply; only those who have left are out.
  const filter: Record<string, unknown> = { status: { $in: ['active', 'onNotice'] } };
  if (opts.employeeIds) filter._id = { $in: opts.employeeIds.map((id) => new Types.ObjectId(id)) };
  const employees = await Employee.find(filter)
    .select('_id joiningDate probationEndDate confirmationDate')
    .lean<AllocatableEmployee[]>()
    .exec();

  const counts: OpenLeaveYearCounts = { created: 0, carried: 0, skipped: 0 };
  let failed = 0;
  for (const employee of employees) {
    try {
      // eslint-disable-next-line no-await-in-loop
      await allocateTypes(employee, types, year, counts);
      // eslint-disable-next-line no-await-in-loop
      await carryForward(employee, carryTypes, year, counts);
    } catch (err) {
      failed += 1;
      logger.error({ err, year, employeeId: String(employee._id) }, 'openLeaveYear: employee failed');
    }
  }

  logger.info({ year, ...counts, failed }, 'openLeaveYear: complete');
  if (failed > 0) throw new LeaveYearIncompleteError(year, failed, counts);
  return counts;
}
