import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { dashboardApi, type DashboardLeaveRequest } from '@/lib/dashboard.api';
import { LeaveRequestsCard } from './LeaveRequestsCard';

vi.mock('@/lib/dashboard.api', () => ({ dashboardApi: { leaveRequests: vi.fn() } }));

const leaveRequests = vi.mocked(dashboardApi.leaveRequests);

const item = (over: Partial<DashboardLeaveRequest>): DashboardLeaveRequest => ({
  _id: 'l1',
  employee: { _id: 'e1', firstName: 'Asha', lastName: 'Rao', employeeId: 'EMP-007' },
  leaveType: { name: 'Casual Leave' },
  startDate: '2026-12-15T00:00:00.000Z',
  endDate: '2026-12-16T00:00:00.000Z',
  days: 2,
  status: 'pending',
  appliedAt: '2026-12-12T05:12:00.000Z',
  ...over,
});

function renderCard(props: { pendingOnly?: boolean } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <LeaveRequestsCard {...props} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('LeaveRequestsCard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    leaveRequests.mockResolvedValue({
      pendingCount: 3,
      items: [
        item({}),
        item({ _id: 'l2', status: 'approved', employee: { _id: 'e2', firstName: 'Ravi', lastName: 'Shah' }, appliedAt: '2026-12-01T12:00:00.000Z' }),
      ],
    });
  });

  it('lists who asked for what and when they applied, with a link to all requests', async () => {
    renderCard();
    expect(await screen.findByText('Asha Rao')).toBeInTheDocument();
    expect(screen.getByText('EMP-007')).toBeInTheDocument();
    expect(screen.getByText(/Applied: 12 Dec 2026, 10:42/)).toBeInTheDocument();
    expect(screen.getByText('3 pending')).toBeInTheDocument();
    expect(screen.getByText('Ravi Shah')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'View all' }).getAttribute('href')).toBe('/leaves/requests');
  });

  it('shows only pending requests in the compact form', async () => {
    renderCard({ pendingOnly: true });
    expect(await screen.findByText('Asha Rao')).toBeInTheDocument();
    expect(screen.queryByText('Ravi Shah')).not.toBeInTheDocument();
  });
});
