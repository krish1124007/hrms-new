import { api } from './axios';
import type { ListResponse, ItemResponse } from './systemcore.api';
import type { WeekOffRule } from './week-off';

/** `face` is legacy: still accepted by the API, no longer offered in the UI. */
export type AttendanceMethod =
  | 'face'
  | 'qr'
  | 'dynamic_qr'
  | 'ip'
  | 'site'
  | 'geofence'
  | 'device'
  | 'manual';

export type AttendanceStatus =
  | 'present'
  | 'absent'
  | 'half_day'
  | 'late'
  | 'on_leave'
  | 'holiday'
  | 'weekend';

export type BreakType = 'tea' | 'lunch' | 'personal' | 'other';
export type RegularizationStatus = 'pending' | 'approved' | 'rejected';

export interface LocationPoint {
  lat?: number;
  lng?: number;
  accuracy?: number;
  address?: string;
}

export interface CheckinRecord {
  time?: string;
  method?: AttendanceMethod;
  location?: LocationPoint;
  photo?: string;
  metadata?: Record<string, unknown>;
}

export interface BreakRecord {
  _id?: string;
  startTime: string;
  endTime?: string;
  duration?: number;
  type: BreakType;
}

/**
 * Where a punch happened, resolved by the server: the office area it fell
 * inside, else the nearest of the employee's own field sites, else the
 * nearest configured site / geofence.
 */
export interface AttendanceArea {
  name: string;
  /** Metres from the area's centre. */
  distance: number;
  /** Whether the punch fell inside that area's radius. */
  inside: boolean;
}

export interface AttendanceRegularization {
  requestedAt: string;
  reason: string;
  status: RegularizationStatus;
  /** The punches asked for; neither means a reason-only request (HR vouches for the day). */
  requestedCheckIn?: string;
  requestedCheckOut?: string;
  approvedAt?: string;
  approvedBy?: string;
}

/** An employee's request to have a day's punches corrected. Times are ISO datetimes. */
export interface RegularizationRequestInput {
  /** The day, `YYYY-MM-DD`. */
  date: string;
  reason: string;
  checkIn?: string;
  checkOut?: string;
}

export interface Attendance {
  _id: string;
  /** Present on the admin records feed only. */
  checkInArea?: AttendanceArea | null;
  checkOutArea?: AttendanceArea | null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  employeeId: string | { _id: string; firstName: string; lastName: string; employeeId?: string };
  date: string;
  checkIn?: CheckinRecord;
  checkOut?: CheckinRecord;
  breaks: BreakRecord[];
  totalWorkingHours: number;
  overtimeHours: number;
  status: AttendanceStatus;
  lateBy: number;
  /** Records feed only: minutes an on-time check-in came before shift start + grace. */
  earlyBy?: number;
  earlyLeaveBy: number;
  isRegularized: boolean;
  regularization?: AttendanceRegularization;
  /** How the row came to be — `auto_absent` / `auto_checkout` are the nightly job's. */
  source?: 'punch' | 'leave' | 'auto_absent' | 'auto_checkout' | 'regularization' | 'correction';
  createdAt: string;
  updatedAt: string;
}

export type ExpenseBeforeCheckout = 'all' | 'field' | 'none';

export interface AttendanceConfig {
  _id: string;
  enabledMethods: AttendanceMethod[];
  settings: {
    autoCheckoutTime?: string;
    overtimeThresholdMinutes: number;
    lateMarkAfterMinutes: number;
    halfDayThresholdHours: number;
    requirePhotoOnCheckIn: boolean;
    requireLocation: boolean;
    requireNoteOnLateCheckIn: boolean;
    freeLateDaysPerMonth: number;
    /** Who must file the day's expenses before checking out. */
    expenseBeforeCheckout?: ExpenseBeforeCheckout;
  };
  /** Which days the company doesn't work. See `lib/week-off.ts`. */
  weekOff?: WeekOffRule;
}

export interface CheckInPayload {
  method: AttendanceMethod;
  location?: LocationPoint;
  photo?: string;
  qrCode?: string;
  siteId?: string;
  geofenceId?: string;
  deviceId?: string;
  faceConfidence?: number;
  liveness?: boolean;
  note?: string;
  deviceInfo?: { model?: string; os?: string; appVersion?: string };
}

export interface AttendanceSite {
  _id: string;
  name: string;
  address?: string;
  location: { lat: number; lng: number };
  radius: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  assignedEmployees: any[];
  isActive: boolean;
}

export interface SiteInput {
  name: string;
  address?: string;
  location: { lat: number; lng: number };
  radius?: number;
  assignedEmployees?: string[];
  isActive?: boolean;
}

export interface GeofenceZone {
  _id: string;
  name: string;
  type: 'circle' | 'polygon';
  center?: { lat: number; lng: number };
  radius?: number;
  coordinates: { lat: number; lng: number }[];
  autoCheckIn: boolean;
  autoCheckOut: boolean;
  isActive: boolean;
}

export interface GeofenceInput {
  name: string;
  type: 'circle' | 'polygon';
  center?: { lat: number; lng: number };
  radius?: number;
  coordinates?: { lat: number; lng: number }[];
  autoCheckIn?: boolean;
  autoCheckOut?: boolean;
  isActive?: boolean;
}

export interface QRCodeRecord {
  _id: string;
  code: string;
  type: 'static' | 'dynamic';
  locationId?: string;
  expiresAt?: string;
  isActive: boolean;
  createdAt: string;
}

export interface AllowedIP {
  _id: string;
  label: string;
  ipAddress?: string;
  ipRangeStart?: string;
  ipRangeEnd?: string;
  locationId?: string;
  isActive: boolean;
}

export interface AllowedIPInput {
  label: string;
  ipAddress?: string;
  ipRangeStart?: string;
  ipRangeEnd?: string;
  locationId?: string;
  isActive?: boolean;
}

export interface AttendanceDashboard {
  totals: {
    totalEmployees: number;
    present: number;
    late: number;
    halfDay: number;
    onLeave: number;
    absent: number;
  };
  heatmap: { _id: string; present: number; absent: number }[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  lateComers: any[];
  /** True on a week off (Sunday / 4th Saturday) or a public holiday. */
  isNonWorkingDay?: boolean;
}

/* ── Reports ───────────────────────────────────────────────────────────────
 * `GET /attendance/employee/:id/report` and `GET /attendance/summary`. Days
 * are IST calendar days, `YYYY-MM-DD`.
 */

/**
 * What a day of the period was. Unpaid leave is stamped `absent` on the row
 * but reported as `unpaid_leave`; `no_record` is a past working day with no
 * row at all (never assumed to be an absence); `upcoming` is today (not yet
 * punched) or later.
 */
export type ReportDayStatus =
  | 'present'
  | 'late'
  | 'half_day'
  | 'absent'
  | 'paid_leave'
  | 'unpaid_leave'
  | 'holiday'
  | 'weekend'
  | 'no_record'
  | 'before_joining'
  | 'after_exit'
  | 'upcoming';

export interface AttendanceSummaryTotals {
  calendarDays: number;
  /** Working days (not a week off / holiday for this employee) while employed. */
  workingDays: number;
  workingDaysToDate: number;
  present: number;
  late: number;
  halfDay: number;
  absent: number;
  /** In days; a half-day leave counts 0.5. */
  paidLeave: number;
  unpaidLeave: number;
  holidays: number;
  weekOffs: number;
  noRecord: number;
  workedDays: number;
  totalHours: number;
  avgHoursPerWorkedDay: number;
  lateCount: number;
  lateMinutes: number;
  earlyLeaveCount: number;
  earlyLeaveMinutes: number;
  overtimeHours: number;
}

export interface ReportDay {
  /** `YYYY-MM-DD`. */
  date: string;
  /** 0 = Sunday … 6 = Saturday. */
  weekday: number;
  /** The day classifier's verdict for this employee. */
  kind: 'working' | 'weekend' | 'holiday';
  holidayName?: string;
  status: ReportDayStatus;
  record: (Attendance & { leaveRequestId?: string; isPaidLeave?: boolean }) | null;
}

export interface ReportLeave {
  _id: string;
  leaveType: { _id: string; name: string; code?: string; color?: string } | null;
  startDate: string;
  endDate: string;
  days: number;
  isHalfDay?: boolean;
  halfDayType?: 'first_half' | 'second_half';
  paid: boolean;
  status: 'pending' | 'approved' | 'rejected' | 'cancelled';
  reason?: string;
  appliedAt: string;
}

export interface ReportEmployee {
  _id: string;
  employeeId: string;
  firstName: string;
  lastName: string;
  email?: string;
  phone?: string;
  profileImage?: string;
  department: { _id: string; name: string; code?: string } | null;
  designation: { _id: string; name: string } | null;
  shift: { _id: string; name: string; startTime: string; endTime: string; workDays?: number[] } | null;
  reportingManager: { _id: string; firstName: string; lastName: string; employeeId?: string } | null;
  joiningDate?: string;
  exitDate?: string;
  status?: string;
  isFieldStaff: boolean;
  employmentType?: string;
  workLocation?: string;
}

export interface EmployeeAttendanceReport {
  employee: ReportEmployee;
  period: { from: string; to: string };
  summary: AttendanceSummaryTotals;
  days: ReportDay[];
  leaves: ReportLeave[];
}

export interface AttendanceSummaryRow {
  employee: {
    _id: string;
    employeeId: string;
    firstName: string;
    lastName: string;
    profileImage?: string;
    department: { _id: string; name: string } | null;
    designation: { _id: string; name: string } | null;
    status?: string;
    isFieldStaff: boolean;
  };
  summary: AttendanceSummaryTotals;
}

export interface AttendanceSummaryReport {
  period: { from: string; to: string };
  rows: AttendanceSummaryRow[];
  totals: AttendanceSummaryTotals;
}

export const attendanceApi = {
  // config
  getConfig: async (): Promise<ItemResponse<AttendanceConfig>> =>
    (await api.get('/attendance/config')).data,
  updateConfig: async (input: Partial<AttendanceConfig>): Promise<ItemResponse<AttendanceConfig>> =>
    (await api.put('/attendance/config', input)).data,

  // check-in/out
  checkIn: async (payload: CheckInPayload): Promise<ItemResponse<Attendance>> =>
    (await api.post('/attendance/check-in', payload)).data,
  checkOut: async (payload: CheckInPayload): Promise<ItemResponse<Attendance>> =>
    (await api.post('/attendance/check-out', payload)).data,
  startBreak: async (type: BreakType = 'other'): Promise<ItemResponse<Attendance>> =>
    (await api.post('/attendance/breaks/start', { type })).data,
  endBreak: async (): Promise<ItemResponse<Attendance>> =>
    (await api.post('/attendance/breaks/end')).data,

  // records
  list: async (params?: Record<string, unknown>): Promise<ListResponse<Attendance>> =>
    (await api.get('/attendance/records', { params })).data,
  my: async (params?: Record<string, unknown>): Promise<ListResponse<Attendance>> =>
    (await api.get('/attendance/my', { params })).data,
  /* `checkInArea` / `checkOutArea` on a record: nearest configured site or
     geofence to the punch, resolved server-side. See AttendanceArea below. */

  /** HR fix-up for a mis-punched record — typically a missing check-out. */
  correctRecord: async (
    id: string,
    body: { checkIn?: string; checkOut?: string; reason: string },
  ): Promise<ItemResponse<Attendance>> =>
    (await api.patch(`/attendance/records/${id}`, body)).data,
  myShift: async (): Promise<ItemResponse<any>> =>
    (await api.get('/attendance/my-shift')).data,
  today: async (): Promise<ItemResponse<Attendance | null>> =>
    (await api.get('/attendance/today')).data,
  monthly: async (
    year: number,
    month: number,
    employeeId?: string,
  ): Promise<{ success: boolean; data: Attendance[] }> =>
    (await api.get('/attendance/monthly', { params: { year, month, employeeId } })).data,
  regularize: async (input: RegularizationRequestInput): Promise<ItemResponse<Attendance>> =>
    (await api.post('/attendance/regularize', input)).data,
  /** The approval queue — HR sees everyone's, a manager their direct reports'. */
  listRegularizations: async (params: {
    status: RegularizationStatus;
    page?: number;
    limit?: number;
  }): Promise<ListResponse<Attendance>> =>
    (await api.get('/attendance/regularizations', { params })).data,
  decideRegularization: async (
    id: string,
    status: 'approved' | 'rejected',
  ): Promise<ItemResponse<Attendance>> =>
    (await api.patch(`/attendance/regularize/${id}`, { status })).data,
  dashboard: async (
    departmentId?: string,
  ): Promise<{ success: boolean; data: AttendanceDashboard }> =>
    (await api.get('/attendance/dashboard', { params: { departmentId } })).data,
  report: async (
    from: string,
    to: string,
    departmentId?: string,
  ): Promise<{ success: boolean; data: Attendance[] }> =>
    (await api.get('/attendance/report', { params: { from, to, departmentId } })).data,

  /** One employee's period, every day of it, with totals and leaves. */
  employeeReport: async (
    employeeId: string,
    from: string,
    to: string,
  ): Promise<ItemResponse<EmployeeAttendanceReport>> =>
    (await api.get(`/attendance/employee/${employeeId}/report`, { params: { from, to } })).data,
  /** One row of totals per employee in scope for the period. */
  summary: async (params: {
    from: string;
    to: string;
    departmentId?: string;
    search?: string;
  }): Promise<ItemResponse<AttendanceSummaryReport>> =>
    (await api.get('/attendance/summary', { params })).data,

  // sites
  listSites: async (params?: Record<string, unknown>): Promise<ListResponse<AttendanceSite>> =>
    (await api.get('/attendance/sites', { params })).data,
  getSite: async (id: string): Promise<ItemResponse<AttendanceSite>> =>
    (await api.get(`/attendance/sites/${id}`)).data,
  createSite: async (input: SiteInput): Promise<ItemResponse<AttendanceSite>> =>
    (await api.post('/attendance/sites', input)).data,
  updateSite: async (id: string, input: Partial<SiteInput>): Promise<ItemResponse<AttendanceSite>> =>
    (await api.patch(`/attendance/sites/${id}`, input)).data,
  deleteSite: async (id: string): Promise<{ success: boolean; message: string }> =>
    (await api.delete(`/attendance/sites/${id}`)).data,
  assignEmployees: async (
    id: string,
    employeeIds: string[],
  ): Promise<ItemResponse<AttendanceSite>> =>
    (await api.post(`/attendance/sites/${id}/assign`, { employeeIds })).data,

  // geofences
  listGeofences: async (params?: Record<string, unknown>): Promise<ListResponse<GeofenceZone>> =>
    (await api.get('/attendance/geofences', { params })).data,
  createGeofence: async (input: GeofenceInput): Promise<ItemResponse<GeofenceZone>> =>
    (await api.post('/attendance/geofences', input)).data,
  updateGeofence: async (
    id: string,
    input: Partial<GeofenceInput>,
  ): Promise<ItemResponse<GeofenceZone>> =>
    (await api.patch(`/attendance/geofences/${id}`, input)).data,
  deleteGeofence: async (id: string): Promise<{ success: boolean; message: string }> =>
    (await api.delete(`/attendance/geofences/${id}`)).data,

  // qr codes
  listQRCodes: async (params?: Record<string, unknown>): Promise<ListResponse<QRCodeRecord>> =>
    (await api.get('/attendance/qr-codes', { params })).data,
  createQRCode: async (input: {
    type: 'static' | 'dynamic';
    locationId?: string;
    expiresAt?: string;
  }): Promise<ItemResponse<QRCodeRecord>> => (await api.post('/attendance/qr-codes', input)).data,
  rotateDynamicQR: async (): Promise<{
    success: boolean;
    data: { code: string; expiresAt: string; ttlSeconds: number };
  }> => (await api.post('/attendance/qr-codes/rotate')).data,
  deleteQRCode: async (id: string): Promise<{ success: boolean; message: string }> =>
    (await api.delete(`/attendance/qr-codes/${id}`)).data,

  // allowed ips
  listAllowedIPs: async (params?: Record<string, unknown>): Promise<ListResponse<AllowedIP>> =>
    (await api.get('/attendance/allowed-ips', { params })).data,
  createAllowedIP: async (input: AllowedIPInput): Promise<ItemResponse<AllowedIP>> =>
    (await api.post('/attendance/allowed-ips', input)).data,
  updateAllowedIP: async (
    id: string,
    input: Partial<AllowedIPInput>,
  ): Promise<ItemResponse<AllowedIP>> =>
    (await api.patch(`/attendance/allowed-ips/${id}`, input)).data,
  deleteAllowedIP: async (id: string): Promise<{ success: boolean; message: string }> =>
    (await api.delete(`/attendance/allowed-ips/${id}`)).data,
};
