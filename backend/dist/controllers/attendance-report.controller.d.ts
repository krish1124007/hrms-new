/**
 * Attendance reports for HR and managers:
 *
 *   GET /attendance/employee/:id/report?from&to — one employee, every day of
 *       the period (leave, absent, holiday, week off and "no record" days
 *       included), the period's totals and the leave requests that touch it;
 *   GET /attendance/summary?from&to[&departmentId][&search] — one row of
 *       totals per employee, from one aggregate over the period.
 *
 * Both count a day through `lib/attendance-report.ts`, so an employee's row in
 * the summary always matches the totals of their own report.
 *
 * Who sees whom is the records list's rule (`lib/approvals.ts`): HR
 * (`attendance.manage`) everybody, a manager their direct reports and
 * themselves; an employee only ever their own report.
 *
 * `from` / `to` are IST calendar days (`YYYY-MM-DD`). Rows are matched by the
 * business day their `date` names, so a label stored at UTC midnight and one
 * stored at IST midnight both land on the right day.
 */
import type { Request, Response } from 'express';
import { z } from 'zod';
export declare const employeeReportQuerySchema: z.ZodEffects<z.ZodEffects<z.ZodObject<{
    from: z.ZodString;
    to: z.ZodString;
}, "strip", z.ZodTypeAny, {
    from: string;
    to: string;
}, {
    from: string;
    to: string;
}>, {
    from: string;
    to: string;
}, {
    from: string;
    to: string;
}>, {
    from: string;
    to: string;
}, {
    from: string;
    to: string;
}>;
export declare const attendanceSummaryQuerySchema: z.ZodEffects<z.ZodEffects<z.ZodObject<{
    from: z.ZodString;
    to: z.ZodString;
    departmentId: z.ZodEffects<z.ZodOptional<z.ZodString>, string | undefined, unknown>;
    search: z.ZodEffects<z.ZodOptional<z.ZodString>, string | undefined, unknown>;
}, "strip", z.ZodTypeAny, {
    from: string;
    to: string;
    search?: string | undefined;
    departmentId?: string | undefined;
}, {
    from: string;
    to: string;
    search?: unknown;
    departmentId?: unknown;
}>, {
    from: string;
    to: string;
    search?: string | undefined;
    departmentId?: string | undefined;
}, {
    from: string;
    to: string;
    search?: unknown;
    departmentId?: unknown;
}>, {
    from: string;
    to: string;
    search?: string | undefined;
    departmentId?: string | undefined;
}, {
    from: string;
    to: string;
    search?: unknown;
    departmentId?: unknown;
}>;
export declare function employeeAttendanceReport(req: Request, res: Response): Promise<void>;
export declare function attendanceSummary(req: Request, res: Response): Promise<void>;
//# sourceMappingURL=attendance-report.controller.d.ts.map