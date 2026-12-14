/**
 * apply-probation-leave-rule: balances created before the probation rule were
 * pro-rated from joining (or given in full). The script lowers `allocated` to
 * the figure pro-rated from the end of probation — never below what was
 * already used, never raising anything — and only with --apply.
 */
import { describe, it, expect } from 'vitest';
import { Types } from 'mongoose';
import { Employee } from '../models/employee.model.js';
import { LeaveBalance } from '../models/leave-balance.model.js';
import { LeaveRequest } from '../models/leave-request.model.js';
import { LeaveType } from '../models/leave-type.model.js';
import { runProbationLeaveRule } from './apply-probation-leave-rule.js';

let seq = 0;
async function employee(joiningDate: string) {
  seq += 1;
  return Employee.create({
    firstName: 'Prob',
    lastName: `Case${seq}`,
    email: `prob.${seq}.${new Types.ObjectId().toHexString()}@test.local`,
    joiningDate: new Date(joiningDate),
  });
}

const quiet = (): void => {};
const allocatedOf = async (employeeId: unknown, leaveTypeId: unknown) =>
  (await LeaveBalance.findOne({ employeeId, leaveTypeId, year: 2026 }).lean().orFail().exec()).allocated;

describe('apply-probation-leave-rule', () => {
  it('lowers a June joiner to 2 days, keeps used leave covered, leaves veterans and unpaid types alone', async () => {
    const pl = await LeaveType.create({ name: 'Paid Leave', code: 'PL', daysAllowed: 24 });
    const lwp = await LeaveType.create({ name: 'Un-Paid Leaves', code: 'LWP', daysAllowed: 100, paidLeave: false });
    const june = await employee('2026-06-10');
    const usedSome = await employee('2026-06-10');
    const veteran = await employee('2023-04-01');
    await LeaveBalance.create({ employeeId: june._id, leaveTypeId: pl._id, year: 2026, allocated: 14 });
    await LeaveBalance.create({ employeeId: june._id, leaveTypeId: lwp._id, year: 2026, allocated: 100 });
    await LeaveBalance.create({ employeeId: usedSome._id, leaveTypeId: pl._id, year: 2026, allocated: 14, used: 5 });
    await LeaveBalance.create({ employeeId: veteran._id, leaveTypeId: pl._id, year: 2026, allocated: 24 });

    const dry = await runProbationLeaveRule(['--year=2026'], quiet);
    expect(dry.applied).toBe(false);
    expect(dry.changes).toHaveLength(2);
    expect(await allocatedOf(june._id, pl._id)).toBe(14);

    const run = await runProbationLeaveRule(['--year=2026', '--apply'], quiet);
    expect(run.applied).toBe(true);
    expect(await allocatedOf(june._id, pl._id)).toBe(2);
    expect(await allocatedOf(usedSome._id, pl._id)).toBe(5);
    expect(await allocatedOf(june._id, lwp._id)).toBe(100);
    expect(await allocatedOf(veteran._id, pl._id)).toBe(24);

    // A second run finds nothing left to do.
    expect((await runProbationLeaveRule(['--year=2026', '--apply'], quiet)).changes).toHaveLength(0);
  });

  it('lists pending paid leave that starts during probation without changing it', async () => {
    const pl = await LeaveType.create({ name: 'Paid Leave', code: 'PL', daysAllowed: 24 });
    const joiner = await employee('2026-10-15');
    const req = await LeaveRequest.create({
      employeeId: joiner._id,
      leaveTypeId: pl._id,
      startDate: new Date('2026-12-05'),
      endDate: new Date('2026-12-05'),
      days: 1,
      reason: 'Errand',
      status: 'pending',
    });

    const run = await runProbationLeaveRule(['--year=2026', '--apply'], quiet);

    expect(run.pending).toEqual([expect.objectContaining({ requestId: String(req._id), probationEnds: '2027-04-15' })]);
    expect((await LeaveRequest.findById(req._id).lean().orFail().exec()).status).toBe('pending');
  });

  it('rejects unknown arguments', async () => {
    await expect(runProbationLeaveRule(['--yes'], quiet)).rejects.toThrow(/Unknown argument/);
  });
});
