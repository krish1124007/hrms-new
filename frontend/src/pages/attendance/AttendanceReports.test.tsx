/**
 * The records list's link to an employee's report and its export of every
 * matching row (not just the page), and the employee-wise summary page.
 */
import type { ReactElement } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { attendanceApi, type Attendance, type AttendanceSummaryTotals } from '@/lib/attendance.api';
import { downloadCsv, downloadXlsx } from '@/lib/sheet-export';
import AttendanceListPage from './AttendanceListPage';
import AttendanceSummaryPage from './AttendanceSummaryPage';

vi.mock('@/lib/attendance.api', () => ({
  attendanceApi: { list: vi.fn(), summary: vi.fn() },
}));
vi.mock('@/lib/sheet-export', () => ({ downloadXlsx: vi.fn(), downloadCsv: vi.fn() }));
vi.mock('@/hooks/use-systemcore', () => ({
  useDepartments: () => ({ data: { data: [{ _id: 'd1', name: 'Sales' }] } }),
}));
vi.mock('@/hooks/use-employee-picker', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/use-employee-picker')>()),
  useActiveEmployees: () => ({ data: [] }),
}));

const list = vi.mocked(attendanceApi.list);
const summary = vi.mocked(attendanceApi.summary);

function record(i: number): Attendance {
  return {
    _id: `a${i}`,
    employeeId: { _id: 'e1', firstName: 'Asha', lastName: 'Rao', employeeId: 'EMP-007' },
    date: '2026-10-05T00:00:00.000Z',
    checkIn: { time: '2026-10-05T04:30:00.000Z' },
    breaks: [],
    totalWorkingHours: 8,
    overtimeHours: 0,
    status: 'present',
    lateBy: 0,
    earlyLeaveBy: 0,
    isRegularized: false,
    createdAt: '',
    updatedAt: '',
  } as Attendance;
}

function Where(): ReactElement {
  const loc = useLocation();
  return <p data-testid="where">{loc.pathname + loc.search}</p>;
}

function renderAt(url: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[url]}>
        <Routes>
          <Route path="/attendance/records" element={<AttendanceListPage />} />
          <Route path="/attendance/summary" element={<AttendanceSummaryPage />} />
          <Route path="*" element={<Where />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-10-14T06:00:00Z'));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('AttendanceListPage', () => {
  it("links a name to that employee's report", async () => {
    list.mockResolvedValue({ success: true, data: [record(1)], pagination: { page: 1, limit: 50, total: 1, pages: 1 } } as never);
    renderAt('/attendance/records');
    const link = await screen.findByRole('link', { name: /Asha Rao/ });
    expect(link.getAttribute('href')).toBe('/attendance/employee/e1');
  });

  it('exports every page of the filtered rows, not just the one on screen', async () => {
    // The table's own query (limit 50) and the export's pages (limit 200).
    list.mockImplementation(async (params) => {
      const p = params as { page: number; limit: number };
      if (p.limit !== 200) return { success: true, data: [record(1)], pagination: { page: 1, limit: 50, total: 250, pages: 5 } } as never;
      const size = p.page === 1 ? 200 : 50;
      return {
        success: true,
        data: Array.from({ length: size }, (_, i) => record(p.page * 1000 + i)),
        pagination: { page: p.page, limit: 200, total: 250, pages: 2 },
      } as never;
    });
    renderAt('/attendance/records');
    await screen.findByRole('link', { name: /Asha Rao/ });

    fireEvent.click(screen.getByRole('button', { name: /Export Excel/ }));
    await vi.waitFor(() => expect(downloadXlsx).toHaveBeenCalled());
    const exportCalls = list.mock.calls.filter(([p]) => (p as { limit: number }).limit === 200);
    expect(exportCalls.map(([p]) => (p as { page: number }).page)).toEqual([1, 2]);
    // The records list's own filters ride along: leave and absent days stay out.
    expect(exportCalls[0]![0]).toMatchObject({ hideLeave: true, hideAbsent: true });
    const [, sheets] = vi.mocked(downloadXlsx).mock.calls[0]!;
    // Header + 250 rows.
    expect(sheets[0]!.rows).toHaveLength(251);

    fireEvent.click(screen.getByRole('button', { name: /Export CSV/ }));
    await vi.waitFor(() => expect(downloadCsv).toHaveBeenCalled());
  });
});

const ZERO: AttendanceSummaryTotals = {
  calendarDays: 31,
  workingDays: 0,
  workingDaysToDate: 0,
  present: 0,
  late: 0,
  halfDay: 0,
  absent: 0,
  paidLeave: 0,
  unpaidLeave: 0,
  holidays: 0,
  weekOffs: 0,
  noRecord: 0,
  workedDays: 0,
  totalHours: 0,
  avgHoursPerWorkedDay: 0,
  lateCount: 0,
  lateMinutes: 0,
  earlyLeaveCount: 0,
  earlyLeaveMinutes: 0,
  overtimeHours: 0,
};

describe('AttendanceSummaryPage', () => {
  it('lists one row per employee for the month and opens their report over the same period', async () => {
    const s = { ...ZERO, workingDays: 22, present: 9, late: 2, unpaidLeave: 1.5, totalHours: 88.25, lateMinutes: 75 };
    summary.mockResolvedValue({
      success: true,
      data: {
        period: { from: '2026-10-01', to: '2026-10-31' },
        rows: [
          {
            employee: {
              _id: 'e1',
              employeeId: 'EMP-007',
              firstName: 'Asha',
              lastName: 'Rao',
              department: { _id: 'd1', name: 'Sales' },
              designation: null,
              isFieldStaff: false,
            },
            summary: s,
          },
        ],
        totals: s,
      },
    });
    renderAt('/attendance/summary');

    const name = await screen.findByText('Asha Rao');
    expect(summary).toHaveBeenCalledWith({ from: '2026-10-01', to: '2026-10-31', departmentId: undefined, search: undefined });
    const row = name.closest('tr')!;
    expect(within(row).getByText('1.5')).toBeInTheDocument();
    expect(within(row).getByText('88.25h')).toBeInTheDocument();
    expect(within(row).getByText('1h 15m')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Export Excel/ }));
    await vi.waitFor(() => expect(downloadXlsx).toHaveBeenCalled());

    fireEvent.click(row);
    expect(screen.getByTestId('where').textContent).toBe('/attendance/employee/e1?from=2026-10-01&to=2026-10-31');
  });
});
