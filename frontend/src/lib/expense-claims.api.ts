import { api } from './axios';
import type { VehicleType } from './field.api';
import type { RouteLeg, RoutePoint } from './field-route';
import type { ListResponse, ItemResponse } from './systemcore.api';

export type ExpenseClaimStatus = 'draft' | 'pending' | 'approved' | 'rejected' | 'reimbursed';
export type ExpensePaymentMethod = 'cash' | 'bank' | 'card' | 'upi' | 'cheque' | 'other';

/* ── Category ── */
export interface ExpenseCategory {
  _id: string;
  name: string;
  code: string;
  description?: string;
  limit?: number;
  requiresReceipt: boolean;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ExpenseCategoryInput {
  name: string;
  code: string;
  description?: string;
  limit?: number;
  requiresReceipt?: boolean;
  isActive?: boolean;
}

export const expenseCategoriesApi = {
  list: async (params?: Record<string, unknown>): Promise<ListResponse<ExpenseCategory>> =>
    (await api.get('/expense-claims/categories', { params })).data,
  get: async (id: string): Promise<ItemResponse<ExpenseCategory>> =>
    (await api.get(`/expense-claims/categories/${id}`)).data,
  create: async (input: ExpenseCategoryInput): Promise<ItemResponse<ExpenseCategory>> =>
    (await api.post('/expense-claims/categories', input)).data,
  update: async (
    id: string,
    input: Partial<ExpenseCategoryInput>,
  ): Promise<ItemResponse<ExpenseCategory>> =>
    (await api.patch(`/expense-claims/categories/${id}`, input)).data,
  remove: async (id: string): Promise<{ success: boolean; message: string }> =>
    (await api.delete(`/expense-claims/categories/${id}`)).data,
};

/* ── Claim ── */
export interface ExpenseReceipt {
  name: string;
  fileUrl: string;
  uploadedAt: string;
}

/** How a travel allowance claim was worked out (claims made from `POST /field/travel/claims`). */
export interface ExpenseTravel {
  /** The IST day travelled, `YYYY-MM-DD`. */
  date: string;
  vehicleType: VehicleType;
  ratePerKm: number;
  /** Km measured between the day's check-in/out points. */
  computedKm: number;
  /** Km the employee claimed (equal to `computedKm` unless corrected). */
  claimedKm: number;
  /** Road distance was unavailable for part of the day — straight line × 1.3. */
  estimated: boolean;
  /** Why the claimed km differs from the calculation (required above 5 %). */
  reason?: string;
  /** The day's check-in/out points as measured when the claim was made. */
  points: RoutePoint[];
  /** The legs measured between those points (indices into `points`). */
  legs: RouteLeg[];
}

export interface ExpenseClaim {
  _id: string;
  employeeId:
    | string
    | {
        _id: string;
        firstName: string;
        lastName: string;
        employeeId?: string;
        /** Populated by the claim list (`GET /expense-claims/requests`). */
        department?: string | { _id: string; name: string } | null;
      };
  category: string | { _id: string; name: string; code: string };
  amount: number;
  acceptedAmount?: number;
  currency: string;
  date: string;
  description?: string;
  receiptUrls: ExpenseReceipt[];
  paymentMethod?: ExpensePaymentMethod;
  status: ExpenseClaimStatus;
  approvedBy?: string | { _id: string; firstName: string; lastName: string; email: string };
  approvedAt?: string;
  rejectedReason?: string;
  reimbursedAt?: string;
  reimbursementRef?: string;
  /** Set on travel allowance claims. */
  travel?: ExpenseTravel;
  /** The id of the field visit this expense was incurred at, if linked (never populated). */
  visitId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ExpenseClaimInput {
  employeeId?: string;
  category: string;
  amount: number;
  currency?: string;
  date: string;
  description?: string;
  receiptUrls?: { name: string; fileUrl: string }[];
  paymentMethod?: ExpensePaymentMethod;
  status?: 'draft' | 'pending';
  /** Link the expense to the field visit it belongs to. */
  visitId?: string;
}

/** Filters shared by the claim list and the reports. Dates are IST days, `YYYY-MM-DD`, both inclusive. */
export interface ExpenseClaimFilters {
  employeeId?: string;
  department?: string;
  category?: string;
  status?: ExpenseClaimStatus;
  from?: string;
  to?: string;
}

/** Totals of the whole filtered set (`GET /expense-claims/requests`), not just the page. */
export interface ExpenseClaimSummary {
  count: number;
  totalAmount: number;
  /** Approved + reimbursed, at the accepted amount. */
  approvedAmount: number;
  reimbursedAmount: number;
  pendingAmount: number;
  rejectedAmount: number;
}

export type ExpenseClaimListResponse = ListResponse<ExpenseClaim> & { summary?: ExpenseClaimSummary };

/**
 * Money columns of a report row: how many claims, the amount claimed, the
 * amount approved (approved + reimbursed, at the accepted amount), of which
 * reimbursed, and the amounts pending and rejected.
 */
export interface ExpenseMoney {
  n: number;
  claimed: number;
  approved: number;
  reimbursed: number;
  pending: number;
  rejected: number;
}

export interface ExpenseReportEmployeeRow extends ExpenseMoney {
  employeeId: string;
  firstName?: string;
  lastName?: string;
  employeeCode?: string;
  employeeStatus?: string;
  departmentId?: string;
  department?: string;
}

export interface ExpenseReports {
  /** The year asked for (or defaulted to); `null` when a from/to range was given. */
  year: number | null;
  from: string | null;
  to: string | null;
  totals: ExpenseMoney;
  byStatus: { _id: ExpenseClaimStatus; n: number; amount: number }[];
  /** `amount` is the approved amount. */
  byCategory: (ExpenseMoney & { categoryId: string; name?: string; amount: number })[];
  /** IST calendar months; `amount` is the approved amount. */
  byMonth: (ExpenseMoney & { year: number; month: number; amount: number })[];
  byEmployee: ExpenseReportEmployeeRow[];
  totalApproved: number;
}

export type ExpenseReportParams = ExpenseClaimFilters & { year?: number };

export const expenseClaimsApi = {
  list: async (params?: Record<string, unknown>): Promise<ExpenseClaimListResponse> =>
    (await api.get('/expense-claims/requests', { params })).data,
  my: async (params?: Record<string, unknown>): Promise<ListResponse<ExpenseClaim>> =>
    (await api.get('/expense-claims/requests/my', { params })).data,
  team: async (params?: Record<string, unknown>): Promise<ListResponse<ExpenseClaim>> =>
    (await api.get('/expense-claims/requests/team', { params })).data,
  get: async (id: string): Promise<ItemResponse<ExpenseClaim>> =>
    (await api.get(`/expense-claims/requests/${id}`)).data,
  create: async (input: ExpenseClaimInput): Promise<ItemResponse<ExpenseClaim>> =>
    (await api.post('/expense-claims/requests', input)).data,
  update: async (
    id: string,
    input: Partial<ExpenseClaimInput>,
  ): Promise<ItemResponse<ExpenseClaim>> =>
    (await api.patch(`/expense-claims/requests/${id}`, input)).data,
  remove: async (id: string): Promise<{ success: boolean; message: string }> =>
    (await api.delete(`/expense-claims/requests/${id}`)).data,
  approve: async (id: string, acceptedAmount?: number): Promise<ItemResponse<ExpenseClaim>> =>
    (await api.patch(`/expense-claims/requests/${id}/approve`, { acceptedAmount })).data,
  reject: async (id: string, reason: string): Promise<ItemResponse<ExpenseClaim>> =>
    (await api.patch(`/expense-claims/requests/${id}/reject`, { reason })).data,
  reimburse: async (
    id: string,
    reimbursementRef?: string,
  ): Promise<ItemResponse<ExpenseClaim>> =>
    (await api.patch(`/expense-claims/requests/${id}/reimburse`, { reimbursementRef })).data,
  reports: async (params?: ExpenseReportParams): Promise<{ success: boolean; data: ExpenseReports }> =>
    (await api.get('/expense-claims/reports', { params })).data,
};
