import type { Request, Response } from 'express';
import { z } from 'zod';
export declare const inviteUserSchema: z.ZodObject<{
    email: z.ZodString;
    firstName: z.ZodString;
    lastName: z.ZodString;
    roleId: z.ZodString;
}, "strip", z.ZodTypeAny, {
    email: string;
    roleId: string;
    firstName: string;
    lastName: string;
}, {
    email: string;
    roleId: string;
    firstName: string;
    lastName: string;
}>;
export declare const updateUserSchema: z.ZodObject<{
    firstName: z.ZodOptional<z.ZodString>;
    lastName: z.ZodOptional<z.ZodString>;
    avatar: z.ZodOptional<z.ZodString>;
    roleId: z.ZodOptional<z.ZodString>;
    customPermissions: z.ZodOptional<z.ZodEffects<z.ZodArray<z.ZodString, "many">, string[], string[]>>;
}, "strip", z.ZodTypeAny, {
    roleId?: string | undefined;
    firstName?: string | undefined;
    lastName?: string | undefined;
    avatar?: string | undefined;
    customPermissions?: string[] | undefined;
}, {
    roleId?: string | undefined;
    firstName?: string | undefined;
    lastName?: string | undefined;
    avatar?: string | undefined;
    customPermissions?: string[] | undefined;
}>;
export declare const updateStatusSchema: z.ZodObject<{
    status: z.ZodEnum<["active", "inactive"]>;
}, "strip", z.ZodTypeAny, {
    status: "active" | "inactive";
}, {
    status: "active" | "inactive";
}>;
export declare const setPasswordSchema: z.ZodObject<{
    password: z.ZodString;
}, "strip", z.ZodTypeAny, {
    password: string;
}, {
    password: string;
}>;
export declare const listQuerySchema: z.ZodObject<{
    page: z.ZodDefault<z.ZodNumber>;
    limit: z.ZodDefault<z.ZodNumber>;
    search: z.ZodOptional<z.ZodString>;
    status: z.ZodOptional<z.ZodEnum<["active", "inactive", "invited"]>>;
    sort: z.ZodOptional<z.ZodString>;
}, "strip", z.ZodTypeAny, {
    page: number;
    limit: number;
    status?: "active" | "inactive" | "invited" | undefined;
    sort?: string | undefined;
    search?: string | undefined;
}, {
    status?: "active" | "inactive" | "invited" | undefined;
    sort?: string | undefined;
    page?: number | undefined;
    limit?: number | undefined;
    search?: string | undefined;
}>;
export declare function listUsers(req: Request, res: Response): Promise<void>;
export declare function inviteUser(req: Request, res: Response): Promise<void>;
export declare function getUser(req: Request, res: Response): Promise<void>;
export declare function updateUser(req: Request, res: Response): Promise<void>;
export declare const bulkRoleSchema: z.ZodObject<{
    userIds: z.ZodEffects<z.ZodArray<z.ZodString, "many">, string[], string[]>;
    roleId: z.ZodString;
}, "strip", z.ZodTypeAny, {
    roleId: string;
    userIds: string[];
}, {
    roleId: string;
    userIds: string[];
}>;
/** One login's outcome in a bulk role change. */
export type BulkRoleResult = {
    userId: string;
    ok: true;
    changed: boolean;
} | {
    userId: string;
    ok: false;
    code: string;
    message: string;
};
/**
 * `POST /users/bulk-role` `{ userIds, roleId }` — give many logins one role
 * (the People & access page). Every login goes through exactly the checks of
 * `PATCH /users/:id`: never your own role, never a user holding permissions
 * you lack, never a role carrying permissions you lack; each change is
 * audit-logged on its own. A refused or missing login does not stop the
 * others — the answer is always 200 with one result per id, in the order
 * sent. Only a missing role (404) or one the caller cannot hand out at all
 * (403, the same for every row) refuses the whole request.
 */
export declare function bulkSetRole(req: Request, res: Response): Promise<void>;
export declare function deleteUser(req: Request, res: Response): Promise<void>;
/**
 * Admin-driven password reset. Sets `password` on the target user (the User
 * model's pre-save hook hashes it), bumps `sessionVersion` and revokes any
 * active sessions so the target is forced to log in again with the new one.
 */
export declare function setUserPassword(req: Request, res: Response): Promise<void>;
export declare function updateUserStatus(req: Request, res: Response): Promise<void>;
//# sourceMappingURL=users.controller.d.ts.map