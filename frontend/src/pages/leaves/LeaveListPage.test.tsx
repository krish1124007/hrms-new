import { fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { leaveRequestsApi, type LeaveRequest } from '@/lib/leaves.api';
import LeaveListPage from './LeaveListPage';

vi.mock('@/lib/leaves.api', () => ({ leaveRequestsApi: { list: vi.fn() } }));

const list = vi.mocked(leaveRequestsApi.list);

function request(over: Partial<LeaveRequest> = {}): LeaveRequest {
  return {
    _id: 'l1',
    employeeId: { _id: 'e1', firstName: 'Asha', lastName: 'Rao', employeeId: 'EMP-007' },
    leaveTypeId: { _id: 't1', name: 'Casual Leave', code: 'CL', color: '#3b82f6' },
    startDate: '2026-12-15T00:00:00.000Z',
    endDate: '2026-12-16T00:00:00.000Z',
    days: 2,
    isHalfDay: false,
    reason: 'Family function',
    attachments: [],
    status: 'pending',
    // 12 Dec 2026, 10:42 IST.
    appliedAt: '2026-12-12T05:12:00.000Z',
    createdAt: '2026-12-12T05:12:00.000Z',
    updatedAt: '2026-12-12T05:12:00.000Z',
    ...over,
  };
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <LeaveListPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('LeaveListPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    list.mockResolvedValue({ success: true, data: [request()], pagination: { page: 1, limit: 25, total: 1, pages: 1 } } as never);
  });

  it('shows when each request was applied (IST date and time), newest applications first', async () => {
    renderPage();
    const row = (await screen.findByText('Asha Rao')).closest('tr')!;
    expect(within(row).getByText(/12 Dec 2026, 10:42/)).toBeInTheDocument();
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ sort: '-appliedAt' }));
  });

  it('sorts by applied time from the column header', async () => {
    renderPage();
    await screen.findByText('Asha Rao');
    fireEvent.click(screen.getByRole('button', { name: /Applied on/ }));
    await vi.waitFor(() => expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ sort: 'appliedAt', page: 1 })));
  });
});
