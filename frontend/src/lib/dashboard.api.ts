import { api } from './axios';

/**
 * Dashboard aggregates (tenant-scoped).
 *
 * All endpoints are cached 30-60s server-side (see dashboard.routes.ts),
 * so aggressive React Query refetch is safe.
 */

interface ApiOk<T> {
  success: true;
  data: T;
}

export interface OverviewData {
  employees?: { total: number; active: number; newThisMonth: number };
  attendance?: {
    presentToday: number;
    absentToday: number;
    lateToday: number;
    averageThisWeek: number;
  };
  leaves?: { pendingRequests: number; onLeaveToday: number };
  payroll?: { lastProcessedMonth: string; totalPayroll: number };
  crm?: { openDeals: number; totalRevenue: number; newLeadsThisMonth: number };
  projects?: { active: number; overdue: number; completedThisMonth: number };
  tasks?: { myPending: number; myOverdue: number; completedThisWeek: number };
}

export interface AttendanceDay {
  date: string;
  present: number;
  absent: number;
  late: number;
  leave: number;
}

export interface BirthdayRow {
  _id: string;
  firstName: string;
  lastName: string;
  employeeId?: string;
  avatar?: string;
  dob: string;
}

export interface UpcomingLeaveRow {
  _id: string;
  employee?: {
    _id: string;
    firstName: string;
    lastName: string;
    employeeId?: string;
    avatar?: string;
  };
  startDate: string;
  endDate: string;
  leaveType?: string;
  /** When the request was submitted. */
  appliedAt?: string;
}

/** One row of the approver's leave-request card (`GET /dashboard/leave-requests`). */
export interface DashboardLeaveRequest {
  _id: string;
  employee?: {
    _id: string;
    firstName: string;
    lastName: string;
    employeeId?: string;
    avatar?: string;
  };
  leaveType?: { name: string; code?: string; color?: string };
  startDate: string;
  endDate: string;
  days: number;
  isHalfDay?: boolean;
  status: 'pending' | 'approved' | 'rejected' | 'cancelled';
  reason?: string;
  /** When the employee submitted it. */
  appliedAt: string;
  /** When it was approved / rejected / cancelled; absent while pending. */
  decidedAt?: string;
}

export interface DashboardLeaveRequests {
  /** All pending requests in scope, not just the ones listed. */
  pendingCount: number;
  /** Pending first (newest first), then the latest decisions. */
  items: DashboardLeaveRequest[];
}

export interface ActivityRow {
  _id: string;
  action: string;
  entity: string;
  entityId?: string;
  userId?: { firstName: string; lastName: string; avatar?: string };
  ip?: string;
  createdAt: string;
}

export const dashboardApi = {
  overview: async (): Promise<OverviewData> => {
    const { data } = await api.get<ApiOk<OverviewData>>('/dashboard/overview');
    return data.data;
  },
  attendanceTrend: async (): Promise<AttendanceDay[]> => {
    const { data } = await api.get<ApiOk<AttendanceDay[]>>('/dashboard/attendance-trend');
    return data.data;
  },
  upcoming: async (): Promise<{ birthdays: BirthdayRow[]; leaves: UpcomingLeaveRow[] }> => {
    const { data } = await api.get<ApiOk<{ birthdays: BirthdayRow[]; leaves: UpcomingLeaveRow[] }>>(
      '/dashboard/upcoming',
    );
    return data.data;
  },
  /** Approvers only: the latest leave requests they can act on. */
  leaveRequests: async (limit = 10): Promise<DashboardLeaveRequests> => {
    const { data } = await api.get<ApiOk<DashboardLeaveRequests>>('/dashboard/leave-requests', {
      params: { limit },
    });
    return data.data;
  },
  recentActivity: async (): Promise<ActivityRow[]> => {
    const { data } = await api.get<ApiOk<ActivityRow[]>>('/dashboard/recent-activity');
    return data.data;
  },
};
