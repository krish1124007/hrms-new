/**
 * People & access — `GET /users/access`: every login with the person behind
 * it, their role, the extra permissions given to them personally, and
 * whether the caller may change them. One request, the whole company (about
 * a hundred logins), so the page searches and filters in the browser.
 *
 * It also answers "who manages a team but cannot approve it?": an employee
 * other active employees report to (`reportingManager`) whose role and own
 * permissions lack leave or expense approval sees nothing in the approval
 * queues, and their team's requests wait for HR. Each such row carries a
 * suggestion — the Manager or Field Manager role when that only adds access,
 * else the missing permissions as extra access — for HR to apply. Nothing
 * here changes data.
 */
import type { Request, Response } from 'express';
/** What a team manager needs to decide their direct reports' requests (`lib/approvals.ts`). */
export declare const APPROVER_PERMISSIONS: readonly ["leaves.approve", "expenses.approve"];
export type ApproverSuggestion = {
    kind: 'role';
    roleId: string;
    roleName: string;
    roleSlug: string;
    allowed: boolean;
} | {
    kind: 'permissions';
    permissions: string[];
    allowed: boolean;
};
export declare function listAccess(req: Request, res: Response): Promise<void>;
//# sourceMappingURL=access.controller.d.ts.map