import { Types } from 'mongoose';
import { z } from 'zod';
import { ExpenseCategory, ExpenseClaim, Employee, Visit } from '../models/index.js';
import { AppError, NotFoundError, ValidationAppError } from '../lib/errors.js';
import { audit } from '../services/audit.service.js';
import { cycleHoldingClaim } from '../services/payroll-compute.service.js';
import { cycleLabel } from '../lib/payroll-cycle.js';
import { logger } from '../config/logger.js';
import { formatInr, notifyEmployeeDecision, notifyExpenseRequest, reportingManagerUserId, } from '../services/notification.service.js';
import { getUserId } from '../lib/async-context.js';
import { atBusinessTime, BUSINESS_TZ, DAY_MS, startOfBusinessDay } from '../lib/business-day.js';
import { assertNotSelfApproval, currentEmployeeId } from '../lib/access.js';
import { assertCanDecide, assertOwnOrCanDecide, isApprover, scopeFilterFor, } from '../lib/approvals.js';
const objectId = z.string().regex(/^[0-9a-f]{24}$/i, 'Invalid id');
/**
 * HR (`expenses.approve_all`) sees and acts on everyone's claims; a manager
 * (`expenses.approve`) on their direct reports' and their own; everyone else
 * only on their own.
 */
const SELF_APPROVAL_MESSAGE = 'You cannot approve or reject your own claim';
const DECIDED_MEANWHILE_MESSAGE = 'This claim was decided meanwhile — reload and try again';
/**
 * Tell the claimant's reporting manager about a claim waiting for them — not
 * when the manager is the one who filed it. Never throws. (Also used by the
 * field travel allowance claim.)
 */
export async function notifyManagerOfClaim(claim) {
    try {
        const emp = await Employee.findById(claim.employeeId).select('firstName lastName userId reportingManager').lean().exec();
        if (!emp)
            return;
        const managerUserId = await reportingManagerUserId(emp);
        if (!managerUserId || managerUserId === getUserId())
            return;
        await notifyExpenseRequest(managerUserId, `${emp.firstName} ${emp.lastName}`, claim.amount, {
            claimId: String(claim._id),
        });
    }
    catch (err) {
        logger.warn({ err, claimId: String(claim._id) }, 'expense claim: manager notification failed');
    }
}
/** Tell the claimant how their claim was decided — in-app and by e-mail. Never throws. */
function notifyClaimant(claim, status, outcome) {
    return notifyEmployeeDecision(claim.employeeId, {
        module: 'expense',
        status,
        title: `Expense claim ${status}`,
        message: `Your expense claim of ${formatInr(claim.amount)} ${outcome}`,
        link: '/expense-claims',
        metadata: { claimId: String(claim._id) },
    });
}
async function getCurrentEmployee() {
    const userId = getUserId();
    if (!userId)
        return null;
    return Employee.findOne({ userId: new Types.ObjectId(userId) }).exec();
}
// ---------- Expense Category ----------
export const createCategorySchema = z.object({
    name: z.string().min(1),
    code: z.string().min(1),
    description: z.string().optional(),
    limit: z.coerce.number().min(0).optional(),
    requiresReceipt: z.boolean().default(true),
    isActive: z.boolean().default(true),
});
export const updateCategorySchema = createCategorySchema.partial();
export const categoryQuerySchema = z.object({
    page: z.coerce.number().int().positive().default(1),
    limit: z.coerce.number().int().positive().max(200).default(50),
    isActive: z.coerce.boolean().optional(),
});
export async function listCategories(req, res) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const q = req.query;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const filter = {};
    if (typeof q.isActive === 'boolean')
        filter.isActive = q.isActive;
    const result = await ExpenseCategory.paginate(filter, {
        page: q.page,
        limit: q.limit,
        sort: 'name',
    });
    res.json({ success: true, data: result.data, pagination: result.pagination });
}
export async function createCategory(req, res) {
    const body = req.body;
    const doc = await ExpenseCategory.create(body);
    void audit({ action: 'create', entity: 'ExpenseCategory', entityId: String(doc._id) });
    res.status(201).json({ success: true, data: doc });
}
export async function getCategory(req, res) {
    const doc = await ExpenseCategory.findById(String(req.params.id)).exec();
    if (!doc)
        throw new NotFoundError('Expense category not found');
    res.json({ success: true, data: doc });
}
export async function updateCategory(req, res) {
    const doc = await ExpenseCategory.findByIdAndUpdate(String(req.params.id), req.body, {
        new: true,
    }).exec();
    if (!doc)
        throw new NotFoundError('Expense category not found');
    void audit({ action: 'update', entity: 'ExpenseCategory', entityId: String(doc._id) });
    res.json({ success: true, data: doc });
}
export async function deleteCategory(req, res) {
    const doc = await ExpenseCategory.findById(String(req.params.id)).exec();
    if (!doc)
        throw new NotFoundError('Expense category not found');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await doc.softDelete();
    void audit({ action: 'delete', entity: 'ExpenseCategory', entityId: String(doc._id) });
    res.json({ success: true, message: 'Expense category deleted' });
}
// ---------- Expense Claim ----------
export const createClaimSchema = z
    .object({
    employeeId: objectId.optional(),
    category: z.string(),
    amount: z.coerce.number().min(0),
    currency: z.string().default('INR'),
    date: z.coerce.date(),
    description: z.string().optional(),
    receiptUrls: z
        .array(z.object({
        name: z.string(),
        fileUrl: z.string(),
    }))
        .default([]),
    paymentMethod: z.enum(['cash', 'bank', 'card', 'upi', 'cheque', 'other']).optional(),
    status: z.enum(['draft', 'pending']).default('pending'),
    /** The field visit the expense was incurred at (one of the claimant's own visits). */
    visitId: objectId.optional(),
})
    // A claim without a bill can't be verified, so it must not reach an
    // approver. Two exemptions: drafts are the employee's own scratch space,
    // and zero-amount entries claim no money at all — they're the "no expense
    // today" marker the check-out flow requires, so there is no bill to attach.
    .superRefine((v, ctx) => {
    if (v.status !== 'draft' && v.amount > 0 && v.receiptUrls.length === 0) {
        ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['receiptUrls'],
            message: 'A receipt or bill photo is required to claim an amount',
        });
    }
});
export const updateClaimSchema = createClaimSchema
    .innerType()
    .partial()
    .omit({ employeeId: true });
/** A blank query value (`?status=`) is no filter, not a validation error. */
const blankQuery = (v) => (v === '' ? undefined : v);
const YMD = /^\d{4}-\d{2}-\d{2}$/;
/**
 * A `from` / `to` query date, normalised to the IST calendar day it names
 * (`YYYY-MM-DD`). The pages send `YYYY-MM-DD`; any other date the old
 * `z.coerce.date()` accepted (a full ISO instant) still works and stands for
 * the IST day it falls on.
 */
const dayQuery = z.preprocess((v) => {
    if (v === '' || v === undefined)
        return undefined;
    if (typeof v === 'string' && YMD.test(v))
        return v;
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? v : startOfBusinessDay(d).toISOString().slice(0, 10);
}, z
    .string()
    .regex(YMD, 'Use YYYY-MM-DD')
    .refine((s) => {
    const d = new Date(`${s}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s);
}, 'Not a calendar date')
    .optional());
const claimStatus = z.enum(['draft', 'pending', 'approved', 'rejected', 'reimbursed']);
/** The filters shared by the claim list and the reports. */
const claimFilterFields = {
    status: z.preprocess(blankQuery, claimStatus.optional()),
    employeeId: z.preprocess(blankQuery, objectId.optional()),
    /** Claims of the employees in this department (within the caller's scope). */
    department: z.preprocess(blankQuery, objectId.optional()),
    category: z.preprocess(blankQuery, objectId.optional()),
    /** First IST day, inclusive. */
    from: dayQuery,
    /** Last IST day, inclusive — the whole day. */
    to: dayQuery,
};
export const claimQuerySchema = z.object({
    page: z.coerce.number().int().positive().default(1),
    limit: z.coerce.number().int().positive().max(100).default(20),
    ...claimFilterFields,
    sort: z.string().optional(),
});
/**
 * `[from, to)` instants of the IST days `from` … `to` (both inclusive).
 * Claim dates are day labels — normally UTC midnight of the calendar date
 * (what `YYYY-MM-DD` coerces to, and what travel claims store), which is
 * 05:30 IST on that date. Bounding by the IST day rather than `$lte` the UTC
 * midnight of `to` takes in the whole last day whatever time a date carries,
 * and matches the day the pages show (`formatDate` renders in IST).
 */
function istDayRange(from, to) {
    if (!from && !to)
        return undefined;
    const range = {};
    if (from)
        range.$gte = atBusinessTime(new Date(`${from}T00:00:00Z`), '00:00');
    if (to)
        range.$lt = atBusinessTime(new Date(new Date(`${to}T00:00:00Z`).getTime() + DAY_MS), '00:00');
    return range;
}
/**
 * The claims a list or report covers: the caller's scope (HR everybody, a
 * manager their direct reports and themselves, anyone else their own),
 * narrowed by the query. Zero-amount "no expense today" markers are never
 * claims. A department only narrows the scope — its employee ids are ANDed
 * with the scope's, never in place of them.
 */
async function claimFilter(req, q) {
    const filter = {
        amount: { $gt: 0 },
        ...(await scopeFilterFor(req, 'expenses', q.employeeId)),
    };
    if (q.status)
        filter.status = q.status;
    if (q.category)
        filter.category = new Types.ObjectId(q.category);
    const date = istDayRange(q.from, q.to);
    if (date)
        filter.date = date;
    if (q.department) {
        // `distinct` skips the soft-delete hook, so a removed employee's past
        // claims still count under their department.
        const ids = await Employee.distinct('_id', { department: new Types.ObjectId(q.department) }).exec();
        filter.$and = [{ employeeId: { $in: ids } }];
    }
    return filter;
}
/** The amount an approved / reimbursed claim pays: payroll pays `acceptedAmount ?? amount`. */
const PAID_AMOUNT = { $ifNull: ['$acceptedAmount', '$amount'] };
const amountWhen = (statuses, amount = '$amount') => ({
    $sum: { $cond: [{ $in: ['$status', statuses] }, amount, 0] },
});
/**
 * Money columns of a `$group` over claims: how many, the amount claimed, the
 * amount approved (approved + reimbursed, as accepted), of which reimbursed,
 * and the amounts still pending and rejected.
 */
const MONEY_COLUMNS = {
    n: { $sum: 1 },
    claimed: { $sum: '$amount' },
    approved: amountWhen(['approved', 'reimbursed'], PAID_AMOUNT),
    reimbursed: amountWhen(['reimbursed'], PAID_AMOUNT),
    pending: amountWhen(['pending']),
    rejected: amountWhen(['rejected']),
};
const MONEY_FIELDS = { n: 1, claimed: 1, approved: 1, reimbursed: 1, pending: 1, rejected: 1 };
/** 400 `INVALID_VISIT` unless `visitId` is one of `employeeId`'s visits. */
async function assertOwnVisit(visitId, employeeId) {
    if (!(await Visit.exists({ _id: visitId, employeeId }).exec())) {
        throw new AppError("visitId must be one of the claimant's own field visits", 400, 'INVALID_VISIT');
    }
}
/**
 * What a travel allowance claim lets the expense form change: its km and
 * amount come from the day's route (POST /field/travel/claims), so only the
 * description may be edited; anything else is withdrawn and claimed again.
 */
const TRAVEL_CLAIM_EDITABLE = new Set(['description']);
export const rejectClaimSchema = z.object({
    reason: z.string().min(1),
});
export const reimburseClaimSchema = z.object({
    reimbursementRef: z.string().optional(),
});
export async function listClaims(req, res) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const q = req.query;
    const filter = await claimFilter(req, q);
    const [result, totals] = await Promise.all([
        ExpenseClaim.paginate(filter, {
            page: q.page,
            limit: q.limit,
            sort: q.sort ?? '-date',
            populate: [
                // The department name rides along for the table and the export.
                {
                    path: 'employeeId',
                    select: 'firstName lastName employeeId department',
                    populate: { path: 'department', select: 'name' },
                },
                { path: 'category', select: 'name code' },
                { path: 'approvedBy', select: 'firstName lastName email' },
            ],
        }),
        // Totals of the whole filtered set, not just this page. Aggregations skip
        // the soft-delete query hook, hence `isDeleted`.
        ExpenseClaim.aggregate([
            { $match: { ...filter, isDeleted: { $ne: true } } },
            { $group: { _id: null, ...MONEY_COLUMNS } },
        ]),
    ]);
    const t = totals[0];
    res.json({
        success: true,
        data: result.data,
        pagination: result.pagination,
        summary: {
            count: t?.n ?? 0,
            totalAmount: t?.claimed ?? 0,
            approvedAmount: t?.approved ?? 0,
            reimbursedAmount: t?.reimbursed ?? 0,
            pendingAmount: t?.pending ?? 0,
            rejectedAmount: t?.rejected ?? 0,
        },
    });
}
/** `GET /requests/my`: the caller's own claims, optionally by status, category and IST day range. */
export const myClaimQuerySchema = z.object({
    page: z.coerce.number().int().positive().default(1),
    // The paginate plugin caps a page at 100; a larger ask is clamped, not refused
    // (the mobile app pages through this list).
    limit: z.coerce.number().int().positive().default(20),
    status: claimFilterFields.status,
    category: claimFilterFields.category,
    from: dayQuery,
    to: dayQuery,
});
export async function myClaims(req, res) {
    const employee = await getCurrentEmployee();
    if (!employee)
        throw new NotFoundError('Employee profile not found');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const q = req.query;
    // Only ever the caller's own claims, whatever else the query says.
    const filter = { employeeId: employee._id };
    if (q.status)
        filter.status = q.status;
    if (q.category)
        filter.category = new Types.ObjectId(q.category);
    const date = istDayRange(q.from, q.to);
    if (date)
        filter.date = date;
    const result = await ExpenseClaim.paginate(filter, {
        page: Number(q.page ?? 1),
        limit: Number(q.limit ?? 20),
        sort: '-date',
        populate: [{ path: 'category', select: 'name code' }],
    });
    res.json({ success: true, data: result.data, pagination: result.pagination });
}
export async function teamClaims(req, res) {
    const manager = await getCurrentEmployee();
    if (!manager)
        throw new NotFoundError('Employee profile not found');
    const team = await Employee.find({ reportingManager: manager._id }).select('_id').lean().exec();
    const teamIds = team.map((t) => t._id);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const q = req.query;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const filter = { employeeId: { $in: teamIds }, amount: { $gt: 0 } };
    if (q.status)
        filter.status = q.status;
    const result = await ExpenseClaim.paginate(filter, {
        page: Number(q.page ?? 1),
        limit: Number(q.limit ?? 20),
        sort: '-date',
        populate: [
            { path: 'employeeId', select: 'firstName lastName employeeId' },
            { path: 'category', select: 'name code' },
        ],
    });
    res.json({ success: true, data: result.data, pagination: result.pagination });
}
export async function createClaim(req, res) {
    const body = req.body;
    // Only an approver may file a claim on someone else's behalf — and only for
    // someone they could decide for (a direct report, or anyone for HR); for
    // anyone else a body `employeeId` is ignored and the claim is theirs.
    const me = await currentEmployeeId(req);
    let employeeId;
    if (body.employeeId && isApprover(req, 'expenses') && !me?.equals(body.employeeId)) {
        await assertCanDecide(req, body.employeeId, 'expenses');
        employeeId = new Types.ObjectId(body.employeeId);
    }
    else {
        if (!me)
            throw new NotFoundError('Employee profile not found');
        employeeId = me;
    }
    // Validate against category limit + receipt requirement
    const cat = await ExpenseCategory.findById(body.category).exec();
    if (!cat)
        throw new NotFoundError('Expense category not found');
    if (cat.limit && body.amount > cat.limit) {
        throw new ValidationAppError(`Amount exceeds category limit of ${cat.limit}`);
    }
    // Category-level receipt rule applies only when money is actually claimed —
    // a zero-amount entry has no bill to produce.
    if (cat.requiresReceipt && body.amount > 0 && body.receiptUrls.length === 0) {
        throw new ValidationAppError('Receipt is required for this category');
    }
    if (body.visitId)
        await assertOwnVisit(body.visitId, employeeId);
    const status = body.amount === 0 ? 'approved' : body.status;
    const doc = await ExpenseClaim.create({
        employeeId,
        category: new Types.ObjectId(body.category),
        amount: body.amount,
        currency: body.currency,
        date: body.date,
        description: body.description,
        receiptUrls: body.receiptUrls.map((r) => ({ ...r, uploadedAt: new Date() })),
        paymentMethod: body.paymentMethod,
        status,
        ...(body.visitId ? { visitId: new Types.ObjectId(body.visitId) } : {}),
        ...(body.amount === 0 ? { approvedAt: new Date() } : {}),
    });
    void audit({ action: 'create', entity: 'ExpenseClaim', entityId: String(doc._id) });
    // A draft is still the claimant's own; a zero-amount entry needs no approval.
    if (doc.status === 'pending')
        await notifyManagerOfClaim(doc);
    res.status(201).json({ success: true, data: doc });
}
export async function getClaim(req, res) {
    const doc = await ExpenseClaim.findById(String(req.params.id))
        .populate('employeeId', 'firstName lastName employeeId')
        .populate('category', 'name code')
        .populate('approvedBy', 'firstName lastName email')
        .exec();
    if (!doc)
        throw new NotFoundError('Expense claim not found');
    await assertOwnOrCanDecide(req, doc.employeeId, 'expenses');
    res.json({ success: true, data: doc });
}
export async function updateClaim(req, res) {
    const doc = await ExpenseClaim.findById(String(req.params.id)).exec();
    if (!doc)
        throw new NotFoundError('Expense claim not found');
    await assertOwnOrCanDecide(req, doc.employeeId, 'expenses');
    if (doc.status !== 'draft' && doc.status !== 'pending') {
        throw new ValidationAppError(`Cannot edit a ${doc.status} claim`);
    }
    // A form that sends every field back unchanged is not changing them.
    const changes = Object.entries(req.body).filter(([key, value]) => value !== undefined && JSON.stringify(value) !== JSON.stringify(doc.get(key) ?? null));
    if (doc.travel && changes.some(([key]) => !TRAVEL_CLAIM_EDITABLE.has(key))) {
        throw new AppError("A travel allowance claim's km and amount come from the day's route — withdraw it and claim the day again", 400, 'TRAVEL_CLAIM_LOCKED');
    }
    const visitId = req.body.visitId;
    if (visitId)
        await assertOwnVisit(visitId, doc.employeeId);
    const submitting = doc.status === 'draft';
    Object.assign(doc, req.body);
    // Same rule as create: a claim for an amount can only leave draft with a
    // bill attached, so editing can't be used to strip the receipt off a
    // pending claim — or to raise a zero-amount entry into a billed one.
    // (A travel claim has no bill: its km are the evidence.)
    if (!doc.travel && doc.status !== 'draft' && doc.amount > 0 && doc.receiptUrls.length === 0) {
        throw new ValidationAppError('A receipt or bill photo is required to claim an amount');
    }
    await doc.save();
    void audit({ action: 'update', entity: 'ExpenseClaim', entityId: String(doc._id) });
    // A draft the claimant has just submitted is news for their manager, like a new claim.
    if (submitting && doc.status === 'pending' && doc.amount > 0)
        await notifyManagerOfClaim(doc);
    res.json({ success: true, data: doc });
}
export async function deleteClaim(req, res) {
    const doc = await ExpenseClaim.findById(String(req.params.id)).exec();
    if (!doc)
        throw new NotFoundError('Expense claim not found');
    await assertOwnOrCanDecide(req, doc.employeeId, 'expenses');
    // Once decided (approved / rejected / reimbursed) a claim is part of the
    // money trail and can no longer be withdrawn.
    if (doc.status !== 'draft' && doc.status !== 'pending') {
        throw new ValidationAppError(`Cannot delete a ${doc.status} claim`);
    }
    // A withdrawn travel claim frees its day for a new one.
    if (doc.travel)
        await ExpenseClaim.updateOne({ _id: doc._id }, { $unset: { travelKey: '' } }).exec();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await doc.softDelete();
    void audit({ action: 'delete', entity: 'ExpenseClaim', entityId: String(doc._id) });
    res.json({ success: true, message: 'Expense claim deleted' });
}
/** A bodyless approve (no `acceptedAmount`) approves the full amount. */
export const approveClaimSchema = z
    .object({
    acceptedAmount: z.coerce.number().min(0).optional(),
})
    .default({});
/**
 * Record a decision on a still-pending claim — one conditional write, so of
 * two deciders racing only one lands; the other gets 409 `DECIDED_MEANWHILE`
 * and nobody is notified twice.
 */
async function decidePendingClaim(id, set, unset = {}) {
    const userId = getUserId();
    const decided = await ExpenseClaim.findOneAndUpdate({ _id: id, status: 'pending' }, {
        $set: { ...set, approvedAt: new Date(), ...(userId ? { approvedBy: new Types.ObjectId(userId) } : {}) },
        ...(Object.keys(unset).length > 0 ? { $unset: unset } : {}),
    }, { new: true, runValidators: true }).exec();
    if (!decided)
        throw new AppError(DECIDED_MEANWHILE_MESSAGE, 409, 'DECIDED_MEANWHILE');
    return decided;
}
export async function approveClaim(req, res) {
    const body = (req.body ?? {});
    const doc = await ExpenseClaim.findById(String(req.params.id)).exec();
    if (!doc)
        throw new NotFoundError('Expense claim not found');
    await assertNotSelfApproval(req, doc.employeeId, SELF_APPROVAL_MESSAGE);
    await assertCanDecide(req, doc.employeeId, 'expenses');
    if (doc.status !== 'pending') {
        throw new ValidationAppError(`Cannot approve a ${doc.status} claim`);
    }
    // Payroll pays `acceptedAmount ?? amount`: approving more than was claimed
    // would pay out money nobody asked for.
    if (body.acceptedAmount !== undefined && body.acceptedAmount > doc.amount) {
        throw new ValidationAppError(`The accepted amount (${formatInr(body.acceptedAmount)}) cannot exceed the amount claimed (${formatInr(doc.amount)})`);
    }
    const decided = await decidePendingClaim(doc._id, {
        status: 'approved',
        ...(body.acceptedAmount !== undefined ? { acceptedAmount: body.acceptedAmount } : {}),
    });
    void audit({ action: 'update', entity: 'ExpenseClaim', entityId: String(decided._id), after: { status: 'approved' } });
    const accepted = decided.acceptedAmount;
    await notifyClaimant(decided, 'approved', accepted !== undefined && accepted !== decided.amount ? `was approved for ${formatInr(accepted)}.` : 'was approved.');
    res.json({ success: true, data: decided });
}
export async function rejectClaim(req, res) {
    const body = req.body;
    const doc = await ExpenseClaim.findById(String(req.params.id)).exec();
    if (!doc)
        throw new NotFoundError('Expense claim not found');
    await assertNotSelfApproval(req, doc.employeeId, SELF_APPROVAL_MESSAGE);
    await assertCanDecide(req, doc.employeeId, 'expenses');
    if (doc.status !== 'pending') {
        throw new ValidationAppError(`Cannot reject a ${doc.status} claim`);
    }
    // A rejected travel claim frees its day: the employee may claim it again.
    const decided = await decidePendingClaim(doc._id, { status: 'rejected', rejectedReason: body.reason }, doc.travel ? { travelKey: '' } : {});
    void audit({ action: 'update', entity: 'ExpenseClaim', entityId: String(decided._id), after: { status: 'rejected' } });
    await notifyClaimant(decided, 'rejected', `was rejected. Reason: ${body.reason}`);
    res.json({ success: true, data: decided });
}
/**
 * Manual reimbursement (cash, a separate transfer). Approved claims are
 * otherwise paid with payroll: a payroll record that counted the claim holds
 * it until its cycle is paid and settled, and meanwhile it is refused here —
 * 409 `CLAIM_IN_PAYROLL` — rather than paid twice.
 */
export async function reimburseClaim(req, res) {
    const body = req.body;
    const doc = await ExpenseClaim.findById(String(req.params.id)).exec();
    if (!doc)
        throw new NotFoundError('Expense claim not found');
    await assertNotSelfApproval(req, doc.employeeId, 'You cannot reimburse your own claim');
    await assertCanDecide(req, doc.employeeId, 'expenses');
    if (doc.status !== 'approved') {
        throw new ValidationAppError(`Can only reimburse approved claims (current: ${doc.status})`);
    }
    const payroll = await cycleHoldingClaim(doc._id);
    if (payroll) {
        throw new AppError(`This claim is held by the ${cycleLabel(payroll)} payroll until that payroll is paid and settled.`, 409, 'CLAIM_IN_PAYROLL');
    }
    doc.status = 'reimbursed';
    doc.reimbursedAt = new Date();
    doc.reimbursementRef = body.reimbursementRef;
    await doc.save();
    void audit({ action: 'update', entity: 'ExpenseClaim', entityId: String(doc._id), after: { status: 'reimbursed' } });
    await notifyClaimant(doc, 'reimbursed', body.reimbursementRef ? `has been reimbursed (ref ${body.reimbursementRef}).` : 'has been reimbursed.');
    res.json({ success: true, data: doc });
}
// ---------- Reports ----------
export const reportQuerySchema = z.object({
    /** A calendar year (IST) — used when neither `from` nor `to` is given. */
    year: z.preprocess(blankQuery, z.coerce.number().int().min(2000).max(2100).optional()),
    ...claimFilterFields,
});
/** The current IST calendar year. */
const currentYear = () => startOfBusinessDay(new Date()).getUTCFullYear();
/**
 * Expense analytics over one filtered set of claims: by status, category,
 * month and employee, with totals. The period is `from`/`to` (IST days, both
 * inclusive) or, without them, the calendar `year` (default: this year) —
 * `?year=` alone keeps answering as it always did.
 *
 * Drafts are the claimant's scratch space, not claims yet, so they are left
 * out unless `status=draft` is asked for; zero-amount markers never count.
 */
export async function expenseReports(req, res) {
    const q = req.query;
    const byPeriod = !q.from && !q.to;
    const year = q.year ?? currentYear();
    const from = byPeriod ? `${year}-01-01` : q.from;
    const to = byPeriod ? `${year}-12-31` : q.to;
    // Whose claims the figures cover: everybody for `expenses.approve_all`, a
    // manager's direct reports and their own otherwise (`?employeeId=` outside
    // that matches nothing). Aggregations skip the soft-delete query hook, so
    // deleted claims are excluded here.
    const match = {
        ...(await claimFilter(req, { ...q, from, to })),
        ...(q.status ? {} : { status: { $ne: 'draft' } }),
        isDeleted: { $ne: true },
    };
    // Months on the IST calendar: a date stored at IST midnight is that day, not the one before.
    const istDate = { date: '$date', timezone: BUSINESS_TZ };
    const [facets] = await ExpenseClaim.aggregate([
        { $match: match },
        {
            $facet: {
                totals: [{ $group: { _id: null, ...MONEY_COLUMNS } }, { $project: { _id: 0, ...MONEY_FIELDS } }],
                byStatus: [{ $group: { _id: '$status', n: { $sum: 1 }, amount: { $sum: '$amount' } } }, { $sort: { _id: 1 } }],
                byCategory: [
                    { $group: { _id: '$category', ...MONEY_COLUMNS } },
                    { $lookup: { from: 'expensecategories', localField: '_id', foreignField: '_id', as: 'cat' } },
                    { $unwind: { path: '$cat', preserveNullAndEmptyArrays: true } },
                    // `amount` is the approved amount, as before.
                    { $project: { _id: 0, categoryId: '$_id', name: '$cat.name', amount: '$approved', ...MONEY_FIELDS } },
                    { $sort: { claimed: -1 } },
                ],
                byMonth: [
                    { $group: { _id: { year: { $year: istDate }, month: { $month: istDate } }, ...MONEY_COLUMNS } },
                    { $project: { _id: 0, year: '$_id.year', month: '$_id.month', amount: '$approved', ...MONEY_FIELDS } },
                    { $sort: { year: 1, month: 1 } },
                ],
                byEmployee: [
                    { $group: { _id: '$employeeId', ...MONEY_COLUMNS } },
                    {
                        $lookup: {
                            from: 'employees',
                            localField: '_id',
                            foreignField: '_id',
                            as: 'emp',
                            pipeline: [{ $project: { firstName: 1, lastName: 1, employeeId: 1, department: 1, status: 1 } }],
                        },
                    },
                    { $unwind: { path: '$emp', preserveNullAndEmptyArrays: true } },
                    {
                        $lookup: {
                            from: 'departments',
                            localField: 'emp.department',
                            foreignField: '_id',
                            as: 'dept',
                            pipeline: [{ $project: { name: 1 } }],
                        },
                    },
                    { $unwind: { path: '$dept', preserveNullAndEmptyArrays: true } },
                    {
                        $project: {
                            _id: 0,
                            employeeId: '$_id',
                            firstName: '$emp.firstName',
                            lastName: '$emp.lastName',
                            employeeCode: '$emp.employeeId',
                            employeeStatus: '$emp.status',
                            departmentId: '$emp.department',
                            department: '$dept.name',
                            ...MONEY_FIELDS,
                        },
                    },
                    { $sort: { claimed: -1 } },
                ],
            },
        },
    ]);
    const totals = facets.totals[0] ?? { n: 0, claimed: 0, approved: 0, reimbursed: 0, pending: 0, rejected: 0 };
    res.json({
        success: true,
        data: {
            year: byPeriod ? year : null,
            from: from ?? null,
            to: to ?? null,
            totals,
            byStatus: facets.byStatus,
            byCategory: facets.byCategory,
            byMonth: facets.byMonth,
            byEmployee: facets.byEmployee,
            totalApproved: totals.approved,
        },
    });
}
//# sourceMappingURL=expense-claims.controller.js.map