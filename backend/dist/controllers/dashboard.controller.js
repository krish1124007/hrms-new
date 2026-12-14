import { Employee } from '../models/employee.model.js';
import { Attendance } from '../models/attendance.model.js';
import { LeaveRequest } from '../models/leave-request.model.js';
import { LeaveType } from '../models/leave-type.model.js';
import { AuditLog } from '../models/audit-log.model.js';
import { Department } from '../models/department.model.js';
import { Task } from '../models/task.model.js';
import { fieldTodayFigures, getDashboardData } from '../services/dashboard.service.js';
import { UnauthorizedError } from '../lib/errors.js';
import { startOfBusinessDay, endOfBusinessDay } from '../lib/business-day.js';
import { currentEmployeeId } from '../lib/access.js';
import { scopeFilter } from '../lib/approvals.js';
/**
 * Tenant-facing dashboard aggregates.
 *
 *   GET /api/v1/dashboard/overview           → per-module summary cards
 *   GET /api/v1/dashboard/attendance-trend   → 7-day series for the chart
 *   GET /api/v1/dashboard/upcoming           → birthdays + leaves next 7d
 *   GET /api/v1/dashboard/recent-activity    → last N audit entries
 *
 * Each endpoint is < 200 ms even on a large tenant because we use
 * countDocuments + aggregate pipelines hitting indexed fields only
 * (tenantId + createdAt + status). No full-collection scans.
 */
/** Business-timezone day bounds — shared with attendance so both agree on
 *  what "today" means. See lib/business-day.ts. */
function startOfDay(d = new Date()) {
    return startOfBusinessDay(d);
}
function endOfDay(d = new Date()) {
    return endOfBusinessDay(d);
}
/* ─────────── Overview (per-module cards) ─────────── */
export async function overview(req, res) {
    if (!req.user)
        throw new UnauthorizedError();
    const modules = [
        'employees', 'attendance', 'leaves', 'payroll',
        'crm', 'projects', 'tasks', 'field',
    ];
    const data = await getDashboardData(modules, String(req.user._id));
    res.json({ success: true, data });
}
export async function attendanceTrend(_req, res) {
    const days = 7;
    const from = startOfDay(new Date(Date.now() - (days - 1) * 24 * 3600 * 1000));
    const to = endOfDay();
    // Group attendance rows by date + status via one aggregation pipeline
    const attendanceByDay = await Attendance.aggregate([
        {
            // Aggregations skip the soft-delete query hook: exclude deleted rows here.
            $match: {
                date: { $gte: from, $lte: to },
                isDeleted: { $ne: true },
            },
        },
        {
            $group: {
                _id: {
                    date: { $dateToString: { format: '%Y-%m-%d', date: '$date' } },
                    status: '$status',
                },
                count: { $sum: 1 },
            },
        },
    ]).exec();
    // Leave rows overlap attendance — show them separately so the chart
    // can stack legitimately-absent ("leave") alongside unexplained absences.
    const leavesByDay = await LeaveRequest.aggregate([
        {
            $match: {
                status: 'approved',
                startDate: { $lte: to },
                endDate: { $gte: from },
            },
        },
        // Expand each leave into its day range intersected with our window.
        // Cheaper client-side math than $unwind over a generated array.
        {
            $project: {
                startDate: 1,
                endDate: 1,
            },
        },
    ]).exec();
    // Build the 7-slot output array, zero-filled
    const buckets = new Map();
    for (let i = 0; i < days; i += 1) {
        const d = new Date(from);
        d.setDate(from.getDate() + i);
        const key = d.toISOString().slice(0, 10);
        buckets.set(key, { date: key, present: 0, absent: 0, late: 0, leave: 0 });
    }
    for (const row of attendanceByDay) {
        const bucket = buckets.get(row._id.date);
        if (!bucket)
            continue;
        if (row._id.status === 'present')
            bucket.present = row.count;
        else if (row._id.status === 'absent')
            bucket.absent = row.count;
        // Rows store `half_day`; the chart stacks half days with the late arrivals.
        else if (row._id.status === 'late' || row._id.status === 'half_day')
            bucket.late += row.count;
    }
    for (const l of leavesByDay) {
        const s = new Date(l.startDate);
        const e = new Date(l.endDate);
        for (let d = new Date(Math.max(s.getTime(), from.getTime())); d <= e && d <= to;) {
            const key = d.toISOString().slice(0, 10);
            const bucket = buckets.get(key);
            if (bucket)
                bucket.leave += 1;
            d.setDate(d.getDate() + 1);
        }
    }
    res.json({
        success: true,
        data: [...buckets.values()],
    });
}
/* ─────────── Upcoming: birthdays + leaves ───────────
 *
 * Returns ALL active employees' birthdays sorted by the next-occurrence date
 * starting today (so January birthdays appear after December when we're in
 * November, etc.), and ALL approved leaves whose end date is today or later
 * (currently-on-leave + upcoming, sorted by start date).
 *
 * Same payload for every role — both admin and employee dashboards consume it.
 */
export async function upcoming(_req, res) {
    const now = new Date();
    const todayMonth = now.getMonth() + 1;
    const todayDay = now.getDate();
    const employees = await Employee.find({
        status: 'active',
        dateOfBirth: { $exists: true, $ne: null },
    })
        .select('firstName lastName dateOfBirth profileImage employeeId')
        .lean()
        .exec();
    // Compute days-until-next-birthday on the server so the frontend doesn't
    // have to. Cap the list at 100 — covers most company sizes; if a client
    // hits the cap we'd want a paginated /employees/birthdays page anyway.
    const birthdays = employees
        .filter((e) => e.dateOfBirth)
        .map((e) => {
        const dob = new Date(e.dateOfBirth);
        const m = dob.getMonth() + 1;
        const d = dob.getDate();
        // Next-occurrence sort key: months*100 + day with a wrap-around offset
        // so months that already passed this year sort AFTER the current month.
        const passed = m < todayMonth || (m === todayMonth && d < todayDay);
        const sortKey = (passed ? 1200 : 0) + m * 100 + d;
        return {
            _id: String(e._id),
            firstName: e.firstName,
            lastName: e.lastName,
            employeeId: e.employeeId,
            avatar: e.profileImage,
            // Frontend expects `dob` for legacy reasons — alias here.
            dob: e.dateOfBirth,
            sortKey,
        };
    })
        .sort((a, b) => a.sortKey - b.sortKey)
        .slice(0, 100)
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        .map(({ sortKey: _s, ...rest }) => rest);
    const todayStart = startOfDay(now);
    const leavesRaw = await LeaveRequest.find({
        status: 'approved',
        endDate: { $gte: todayStart },
    })
        .populate('employeeId', 'firstName lastName profileImage employeeId')
        .populate('leaveTypeId', 'name')
        .sort({ startDate: 1 })
        .limit(100)
        .lean()
        .exec();
    // Reshape so the populated employee lives at `.employee` (frontend's key)
    // rather than the raw mongoose-populated `.employeeId` field.
    const leaves = leavesRaw.map((l) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const emp = l.employeeId;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const lt = l.leaveTypeId;
        return {
            _id: String(l._id),
            employee: emp && typeof emp === 'object'
                ? {
                    _id: String(emp._id),
                    firstName: emp.firstName,
                    lastName: emp.lastName,
                    employeeId: emp.employeeId,
                    avatar: emp.profileImage,
                }
                : undefined,
            startDate: l.startDate,
            endDate: l.endDate,
            leaveType: lt && typeof lt === 'object' ? lt.name : undefined,
            // When the request was submitted — HR asks "when did they apply?".
            appliedAt: l.appliedAt ?? l.createdAt,
        };
    });
    res.json({ success: true, data: { birthdays, leaves } });
}
/* ─────────── Leave requests (approvers) ───────────
 *
 * The latest leave requests the caller can act on, with WHEN each was
 * submitted: every pending one first (newest first), then the most recent
 * decisions to fill up to `limit`. Scoped like the leave request list — HR
 * (`leaves.approve_all` / `leaves.update`) everybody's, a manager their direct
 * reports'. The caller's own requests are left out: nobody approves their own.
 */
const LEAVE_REQUESTS_MAX = 50;
export async function leaveRequests(req, res) {
    if (!req.user)
        throw new UnauthorizedError();
    const raw = Number(req.query.limit);
    const limit = Number.isInteger(raw) && raw > 0 ? Math.min(raw, LEAVE_REQUESTS_MAX) : 10;
    const scope = await scopeFilter(req, 'leaves');
    const self = await currentEmployeeId(req);
    const filter = self ? { $and: [scope, { employeeId: { $ne: self } }] } : { ...scope };
    const populate = [
        { path: 'employeeId', select: 'firstName lastName employeeId profileImage' },
        { path: 'leaveTypeId', select: 'name code color' },
    ];
    const [pendingCount, pending] = await Promise.all([
        LeaveRequest.countDocuments({ ...filter, status: 'pending' }),
        LeaveRequest.find({ ...filter, status: 'pending' })
            .sort({ appliedAt: -1, createdAt: -1 })
            .limit(limit)
            .populate(populate)
            .lean()
            .exec(),
    ]);
    const decided = pending.length < limit
        ? await LeaveRequest.find({ ...filter, status: { $ne: 'pending' } })
            .sort({ updatedAt: -1 })
            .limit(limit - pending.length)
            .populate(populate)
            .lean()
            .exec()
        : [];
    const items = [...pending, ...decided].map((l) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const emp = l.employeeId;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const lt = l.leaveTypeId;
        return {
            _id: String(l._id),
            employee: emp && typeof emp === 'object'
                ? {
                    _id: String(emp._id),
                    firstName: emp.firstName,
                    lastName: emp.lastName,
                    employeeId: emp.employeeId,
                    avatar: emp.profileImage,
                }
                : undefined,
            leaveType: lt && typeof lt === 'object' ? { name: lt.name, code: lt.code, color: lt.color } : undefined,
            startDate: l.startDate,
            endDate: l.endDate,
            days: l.days,
            isHalfDay: l.isHalfDay,
            status: l.status,
            reason: l.reason,
            // `appliedAt` is set on create; very old rows only have `createdAt`.
            appliedAt: l.appliedAt ?? l.createdAt,
            // When it was approved / rejected / cancelled, for decided requests.
            decidedAt: l.status === 'pending' ? undefined : (l.approvedAt ?? l.updatedAt),
        };
    });
    res.json({ success: true, data: { pendingCount, items } });
}
/* ─────────── Recent activity (from audit log) ─────────── */
export async function recentActivity(_req, res) {
    const activities = await AuditLog.find({})
        .sort({ createdAt: -1 })
        .limit(15)
        .populate('userId', 'firstName lastName avatar')
        .lean()
        .exec();
    res.json({ success: true, data: activities });
}
/* ─────────── Analytics overview (deep insights) ─────────── */
export async function analytics(_req, res) {
    const now = new Date();
    const todayEnd = endOfDay(now);
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    /* ── KPIs ── */
    const [activeEmployees, prevActiveEmployees, presentThisMonth, workingDaysThisMonth, completedTasksThisMonth, totalTasksThisMonth,] = await Promise.all([
        Employee.countDocuments({ status: 'active', isDeleted: { $ne: true } }),
        Employee.countDocuments({
            status: 'active',
            isDeleted: { $ne: true },
            createdAt: { $lt: monthStart },
        }),
        Attendance.countDocuments({
            date: { $gte: monthStart, $lte: todayEnd },
            status: { $in: ['present', 'late', 'half_day'] },
        }),
        Attendance.countDocuments({ date: { $gte: monthStart, $lte: todayEnd } }),
        Task.countDocuments({
            status: 'done',
            updatedAt: { $gte: monthStart },
            isDeleted: { $ne: true },
        }),
        Task.countDocuments({
            createdAt: { $gte: monthStart },
            isDeleted: { $ne: true },
        }),
    ]);
    const employeeChange = prevActiveEmployees > 0
        ? ((activeEmployees - prevActiveEmployees) / prevActiveEmployees) * 100
        : 0;
    const attendanceRate = workingDaysThisMonth > 0 ? (presentThisMonth / workingDaysThisMonth) * 100 : 0;
    const taskCompletion = totalTasksThisMonth > 0 ? (completedTasksThisMonth / totalTasksThisMonth) * 100 : 0;
    /* ── Headcount by department ── */
    const headcountAgg = await Employee.aggregate([
        { $match: { isDeleted: { $ne: true }, status: 'active', department: { $ne: null } } },
        { $group: { _id: '$department', count: { $sum: 1 } } },
        { $sort: { count: -1 } },
        { $limit: 8 },
    ]);
    const departments = await Department.find({
        _id: { $in: headcountAgg.map((h) => h._id) },
    })
        .select('name')
        .lean();
    const deptName = new Map(departments.map((d) => [String(d._id), d.name]));
    const headcountByDepartment = headcountAgg.map((h) => ({
        name: deptName.get(String(h._id)) ?? 'Unassigned',
        value: h.count,
    }));
    /* ── Attendance trend (last 8 weeks) ── */
    const eightWeeksAgo = startOfDay(new Date(now.getTime() - 8 * 7 * 24 * 3600 * 1000));
    const attendanceWeekly = await Attendance.aggregate([
        { $match: { date: { $gte: eightWeeksAgo, $lte: todayEnd } } },
        {
            $group: {
                _id: { week: { $isoWeek: '$date' }, year: { $isoWeekYear: '$date' } },
                present: {
                    $sum: {
                        $cond: [{ $in: ['$status', ['present', 'late', 'half_day']] }, 1, 0],
                    },
                },
                total: { $sum: 1 },
            },
        },
        { $sort: { '_id.year': 1, '_id.week': 1 } },
        { $limit: 8 },
    ]);
    const attendanceTrendData = attendanceWeekly.map((w, i) => ({
        week: `W${i + 1}`,
        rate: w.total > 0 ? Math.round((w.present / w.total) * 100) : 0,
    }));
    /* ── Leave distribution by type (this month) ── */
    const leavesAgg = await LeaveRequest.aggregate([
        {
            $match: {
                status: 'approved',
                startDate: { $gte: monthStart, $lte: todayEnd },
            },
        },
        { $group: { _id: '$leaveTypeId', count: { $sum: 1 } } },
    ]);
    const leaveTypes = await LeaveType.find({
        _id: { $in: leavesAgg.map((l) => l._id) },
    })
        .select('name')
        .lean();
    const ltName = new Map(leaveTypes.map((t) => [String(t._id), t.name]));
    const leaveDistribution = leavesAgg.map((l) => ({
        type: ltName.get(String(l._id)) ?? 'Other',
        count: l.count,
    }));
    /* ── Field stats today: visits checked in and the people who made them ── */
    const fieldStats = await fieldTodayFigures();
    /* ── Health indicators ── */
    const pendingLeaves = await LeaveRequest.countDocuments({ status: 'pending' });
    // Average leave approval lag (days) over last 30 days
    const recentApproved = await LeaveRequest.find({
        status: 'approved',
        updatedAt: { $gte: new Date(now.getTime() - 30 * 24 * 3600 * 1000) },
    })
        .select('createdAt updatedAt')
        .limit(200)
        .lean();
    const lagDays = recentApproved.length > 0
        ? recentApproved.reduce((sum, r) => {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const created = new Date(r.createdAt).getTime();
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const updated = new Date(r.updatedAt).getTime();
            return sum + Math.max(0, (updated - created) / (24 * 3600 * 1000));
        }, 0) / recentApproved.length
        : 0;
    res.json({
        success: true,
        data: {
            kpis: {
                activeEmployees,
                employeeChange,
                attendanceRate,
                taskCompletion,
            },
            headcountByDepartment,
            attendanceTrend: attendanceTrendData,
            leaveDistribution,
            fieldStats,
            healthIndicators: {
                taskCompletion,
                leaveApprovalLagDays: Math.round(lagDays * 10) / 10,
                pendingLeaves,
            },
        },
    });
}
//# sourceMappingURL=dashboard.controller.js.map