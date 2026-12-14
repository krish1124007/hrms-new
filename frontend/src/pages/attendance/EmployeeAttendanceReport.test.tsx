import { fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { attendanceApi, type EmployeeAttendanceReport, type ReportDay } from '@/lib/attendance.api';
import EmployeeAttendancePage from './EmployeeAttendancePage';

vi.mock('@/lib/attendance.api', () => ({
  attendanceApi: { employeeReport: vi.fn(), monthly: vi.fn(), getConfig: vi.fn() },
}));
vi.mock('@/lib/sheet-export', () => ({ downloadXlsx: vi.fn(), downloadCsv: vi.fn() }));

const employeeReport = vi.mocked(attendanceApi.employeeReport);

function day(date: string, status: ReportDay['status'], record: Partial<NonNullable<ReportDay['record']>> | null = null): ReportDay {
  return {
    date,
    weekday: new Date(`${date}T00:00:00Z`).getUTCDay(),
    kind: status === 'weekend' ? 'weekend' : 'working',
    status,
    record: record
      ? ({
          _id: `a-${date}`,
          employeeId: 'e1',
          date: `${date}T00:00:00.000Z`,
          breaks: [],
          totalWorkingHours: 0,
          overtimeHours: 0,
          status: 'present',
          lateBy: 0,
          earlyLeaveBy: 0,
          isRegularized: false,
          createdAt: date,
          updatedAt: date,
          ...record,
        } as NonNullable<ReportDay['record']>)
      : null,
  };
}

const REPORT: EmployeeAttendanceReport = {
  employee: {
    _id: 'e1',
    employeeId: 'EMP-007',
    firstName: 'Asha',
    lastName: 'Rao',
    department: { _id: 'd1', name: 'Sales' },
    designation: { _id: 'g1', name: 'Executive' },
    shift: { _id: 's1', name: 'General', startTime: '10:00', endTime: '18:30' },
    reportingManager: { _id: 'm1', firstName: 'Ravi', lastName: 'Shah' },
    joiningDate: '2026-10-05T00:00:00.000Z',
    isFieldStaff: true,
  },
  period: { from: '2026-10-05', to: '2026-10-09' },
  summary: {
    calendarDays: 5,
    workingDays: 5,
    workingDaysToDate: 5,
    present: 1,
    late: 1,
    halfDay: 0,
    absent: 0,
    paidLeave: 0,
    unpaidLeave: 1,
    holidays: 0,
    weekOffs: 0,
    noRecord: 1,
    workedDays: 2,
    totalHours: 15.5,
    avgHoursPerWorkedDay: 7.75,
    lateCount: 1,
    lateMinutes: 20,
    earlyLeaveCount: 0,
    earlyLeaveMinutes: 0,
    overtimeHours: 0,
  },
  days: [
    day('2026-10-05', 'present', {
      checkIn: { time: '2026-10-05T04:30:00.000Z', location: { lat: 23.09, lng: 72.52 } },
      checkOut: { time: '2026-10-05T12:30:00.000Z' },
      totalWorkingHours: 8,
      checkInArea: { name: 'Head Office', distance: 40, inside: true },
    }),
    day('2026-10-06', 'late', {
      status: 'late',
      lateBy: 20,
      checkIn: { time: '2026-10-06T04:50:00.000Z' },
      checkOut: { time: '2026-10-06T12:20:00.000Z' },
      totalWorkingHours: 7.5,
      regularization: { requestedAt: '2026-10-06', reason: 'Traffic jam', status: 'pending' },
    }),
    day('2026-10-07', 'unpaid_leave', { status: 'absent', source: 'leave', isPaidLeave: false, leaveRequestId: 'l1' }),
    day('2026-10-08', 'no_record'),
    day('2026-10-09', 'upcoming'),
  ],
  leaves: [
    {
      _id: 'l1',
      leaveType: { _id: 't1', name: 'Leave Without Pay', code: 'LWP' },
      startDate: '2026-10-07T00:00:00.000Z',
      endDate: '2026-10-07T00:00:00.000Z',
      days: 1,
      paid: false,
      status: 'approved',
      appliedAt: '2026-10-01T05:12:00.000Z',
    },
  ],
};

function renderAt(url: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[url]}>
        <Routes>
          <Route path="/attendance/employee/:id" element={<EmployeeAttendancePage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('EmployeeAttendancePage — employee report', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-09T06:00:00Z'));
    employeeReport.mockResolvedValue({ success: true, data: REPORT });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('asks for the period in the URL and shows header, totals, every day and the leaves', async () => {
    renderAt('/attendance/employee/e1?from=2026-10-05&to=2026-10-09');

    expect(await screen.findByText('Asha Rao — Attendance report')).toBeInTheDocument();
    expect(employeeReport).toHaveBeenCalledWith('e1', '2026-10-05', '2026-10-09');
    expect(screen.getByText('EMP-007')).toBeInTheDocument();
    expect(screen.getByText('General · 10:00–18:30')).toBeInTheDocument();
    expect(screen.getByText('Ravi Shah')).toBeInTheDocument();

    const table = screen.getByRole('table', { name: 'Day-by-day attendance' });
    const rows = within(table).getAllByRole('row');
    // Header + one row per day of the period.
    expect(rows).toHaveLength(6);
    // Unpaid leave is not shown as an absence.
    expect(within(rows[3]!).getByText('Unpaid leave')).toBeInTheDocument();
    expect(within(rows[4]!).getByText('No record')).toBeInTheDocument();
    expect(within(rows[2]!).getByText('+20 min late')).toBeInTheDocument();
    expect(within(rows[2]!).getByText(/Regularization pending.*Traffic jam/)).toBeInTheDocument();
    expect(within(rows[1]!).getByText(/Head Office/)).toBeInTheDocument();

    // Leaves with when they were applied (IST).
    expect(screen.getByText('Leave Without Pay')).toBeInTheDocument();
    expect(screen.getByText(/01 Oct 2026, 10:42/)).toBeInTheDocument();
  });

  it('opens on the current IST month without a period in the URL, and switches months', async () => {
    renderAt('/attendance/employee/e1');
    await screen.findByText('Asha Rao — Attendance report');
    expect(employeeReport).toHaveBeenLastCalledWith('e1', '2026-10-01', '2026-10-31');

    fireEvent.click(screen.getByRole('button', { name: 'Previous month' }));
    await vi.waitFor(() => expect(employeeReport).toHaveBeenLastCalledWith('e1', '2026-09-01', '2026-09-30'));

    fireEvent.click(screen.getByRole('button', { name: 'This year' }));
    await vi.waitFor(() => expect(employeeReport).toHaveBeenLastCalledWith('e1', '2026-01-01', '2026-10-09'));
  });

  it('shows the same days as a calendar', async () => {
    renderAt('/attendance/employee/e1?from=2026-10-05&to=2026-10-09');
    await screen.findByText('Asha Rao — Attendance report');
    fireEvent.click(screen.getByRole('button', { name: /Calendar/ }));
    expect(screen.getByLabelText(/^7 October 2026: Unpaid leave/)).toBeInTheDocument();
    expect(screen.getByLabelText(/^8 October 2026: No record/)).toBeInTheDocument();
  });

  it('says why when the report cannot be loaded', async () => {
    employeeReport.mockRejectedValue(new Error("You can only view your direct reports' attendance"));
    renderAt('/attendance/employee/e9');
    expect(await screen.findByText("Couldn't load this attendance report")).toBeInTheDocument();
  });
});
