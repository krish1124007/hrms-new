import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expenseClaimsApi, type ExpenseClaim } from '@/lib/expense-claims.api';
import { createAppQueryClient } from '@/lib/query-client';
import { useAuthStore } from '@/stores/auth.store';
import ExpenseListPage from './ExpenseListPage';

vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), info: vi.fn() }) }));

vi.mock('@/lib/expense-claims.api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/expense-claims.api')>();
  return {
    ...actual,
    expenseClaimsApi: { ...actual.expenseClaimsApi, list: vi.fn() },
    expenseCategoriesApi: {
      ...actual.expenseCategoriesApi,
      list: vi.fn(async () => ({
        success: true,
        data: [{ _id: 'cat-fuel', name: 'Fuel', code: 'FUEL', requiresReceipt: true, isActive: true }],
        pagination: { page: 1, limit: 100, total: 1, pages: 1 },
      })),
    },
  };
});

// The filter panel's employee and department lists.
vi.mock('@/hooks/use-employee-picker', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/hooks/use-employee-picker')>();
  return {
    ...actual,
    useActiveEmployees: () => ({
      data: [
        { _id: 'e1', firstName: 'Ravi', lastName: 'Kumar', employeeId: 'EMP-1', status: 'active', department: { _id: 'd-sales', name: 'Sales', code: 'SAL' } },
        { _id: 'e2', firstName: 'Old', lastName: 'Timer', employeeId: 'EMP-2', status: 'resigned', department: { _id: 'd-ops', name: 'Ops', code: 'OPS' } },
      ],
    }),
  };
});
vi.mock('@/hooks/use-systemcore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/hooks/use-systemcore')>();
  return {
    ...actual,
    useDepartments: () => ({
      data: { data: [{ _id: 'd-sales', name: 'Sales', code: 'SAL' }, { _id: 'd-ops', name: 'Ops', code: 'OPS' }] },
    }),
  };
});

const list = vi.mocked(expenseClaimsApi.list);

const base: ExpenseClaim = {
  _id: 'c1',
  employeeId: { _id: 'e1', firstName: 'Ravi', lastName: 'Kumar', employeeId: 'EMP-1' },
  category: { _id: 'cat-ta', name: 'Travel allowance', code: 'TA' },
  amount: 250,
  currency: 'INR',
  date: '2026-10-22T00:00:00.000Z',
  receiptUrls: [],
  status: 'pending',
  createdAt: '2026-10-22T13:00:00.000Z',
  updatedAt: '2026-10-22T13:00:00.000Z',
};

const travelClaim: ExpenseClaim = {
  ...base,
  travel: {
    date: '2026-10-22',
    vehicleType: 'bike',
    ratePerKm: 5,
    computedKm: 42.3,
    claimedKm: 50,
    estimated: true,
    reason: 'Road closed, took the bypass',
    points: [
      { lat: 19.0, lng: 72.8, at: '2026-10-22T03:30:00.000Z', kind: 'day_in' },
      { lat: 19.03, lng: 72.84, at: '2026-10-22T04:30:00.000Z', kind: 'visit_in', siteName: 'Acme Plant' },
      { lat: 19.031, lng: 72.841, at: '2026-10-22T05:30:00.000Z', kind: 'visit_out', siteName: 'Acme Plant' },
      { lat: 19.2, lng: 72.95, at: '2026-10-22T07:00:00.000Z', kind: 'visit_in', siteName: 'Depot 4' },
      { lat: 19.1, lng: 72.9, at: '2026-10-22T12:00:00.000Z', kind: 'day_out' },
    ],
    legs: [
      { fromIndex: 0, toIndex: 1, distanceM: 12_000, estimated: false },
      { fromIndex: 2, toIndex: 3, distanceM: 20_300, estimated: true },
      { fromIndex: 3, toIndex: 4, distanceM: 10_000, estimated: false },
    ],
  },
};

function renderPage(): void {
  render(
    <QueryClientProvider client={createAppQueryClient()}>
      <MemoryRouter>
        <ExpenseListPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function signIn(permissions: string[]): void {
  useAuthStore.getState().setSession({
    user: { _id: 'u1', email: 'approver@example.com', role: { slug: 'x', name: 'X', permissions } },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  useAuthStore.getState().clear();
});

describe('ExpenseListPage — travel allowance', () => {
  it('shows the travel breakdown in the claim details', async () => {
    signIn(['expenses.view', 'expenses.approve', 'field.view']);
    list.mockResolvedValue({
      success: true,
      data: [{ ...travelClaim, visitId: 'v7' }],
      pagination: { page: 1, limit: 25, total: 1, pages: 1 },
    } as never);
    renderPage();
    // The row already says how far.
    expect(await screen.findByText(/50 km · Two-wheeler/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /details/i }));
    const breakdown = await screen.findByTestId('travel-breakdown');
    const value = (label: string): string =>
      within(breakdown).getByText(label).nextElementSibling?.textContent ?? '';
    expect(value('Calculated')).toContain('42.3 km');
    expect(value('Calculated')).toContain('Estimated');
    expect(value('Claimed')).toContain('50.0 km');
    expect(value('Claimed')).toContain('+18 %');
    expect(value('Rate')).toContain('₹5 / km');
    expect(value('Vehicle')).toBe('Two-wheeler');
    expect(value('Reason')).toBe('Road closed, took the bypass');
    expect(value('Amount')).toContain('₹250');
    expect(value('Route')).toContain('Acme Plant → Depot 4');
    expect(value('Route')).toContain('5 points, 3 legs');

    const visit = screen.getByRole('link', { name: 'View visit' });
    expect(visit).toHaveAttribute('href', '/field/visits/v7');
  });

  it('describes the linked visit without a link for an approver without field access', async () => {
    signIn(['expenses.view', 'expenses.approve']);
    list.mockResolvedValue({
      success: true,
      data: [{ ...travelClaim, visitId: 'v7' }],
      pagination: { page: 1, limit: 25, total: 1, pages: 1 },
    } as never);
    renderPage();
    await screen.findByText(/50 km · Two-wheeler/);
    await userEvent.click(screen.getByRole('button', { name: /details/i }));
    const linked = await screen.findByTestId('linked-visit');
    // The visit page would refuse them: no link, but the day and the sites the claim names.
    expect(within(linked).queryByRole('link')).not.toBeInTheDocument();
    expect(linked).toHaveTextContent('Field visit');
    expect(linked).toHaveTextContent('22 Oct 2026');
    expect(linked).toHaveTextContent('Acme Plant → Depot 4');
  });

  it('shows the breakdown when approving a travel claim', async () => {
    list.mockResolvedValue({
      success: true,
      data: [travelClaim],
      pagination: { page: 1, limit: 25, total: 1, pages: 1 },
    } as never);
    renderPage();
    await screen.findByText(/50 km · Two-wheeler/);
    await userEvent.click(screen.getByTitle('Approve'));
    const breakdown = await screen.findByTestId('travel-breakdown');
    // What the approver weighs: calculated vs claimed km, the estimate flag, vehicle, rate and reason.
    expect(breakdown).toHaveTextContent('42.3 km');
    expect(breakdown).toHaveTextContent('50.0 km');
    expect(breakdown).toHaveTextContent('Estimated');
    expect(breakdown).toHaveTextContent('Two-wheeler');
    expect(breakdown).toHaveTextContent('₹5 / km');
    expect(breakdown).toHaveTextContent('Road closed, took the bypass');
  });

  it('leaves ordinary claims as they were', async () => {
    list.mockResolvedValue({
      success: true,
      data: [{ ...base, category: { _id: 'cat-food', name: 'Food', code: 'FOOD' } }],
      pagination: { page: 1, limit: 25, total: 1, pages: 1 },
    } as never);
    renderPage();
    await screen.findByText('Food');
    await userEvent.click(screen.getByRole('button', { name: /details/i }));
    expect(await screen.findByText('Expense claim')).toBeInTheDocument();
    expect(screen.queryByTestId('travel-breakdown')).not.toBeInTheDocument();
  });
});

describe('ExpenseListPage — filters and totals', () => {
  const page = (summary?: object) =>
    ({
      success: true,
      data: [{ ...base, category: { _id: 'cat-food', name: 'Food', code: 'FOOD' } }],
      pagination: { page: 1, limit: 25, total: 1, pages: 1 },
      summary,
    }) as never;
  const lastParams = (): Record<string, unknown> => list.mock.calls.at(-1)?.[0] as Record<string, unknown>;

  it('shows the employee code under the name and the totals of the filtered set', async () => {
    list.mockResolvedValue(
      page({ count: 42, totalAmount: 12500, approvedAmount: 8000, reimbursedAmount: 3000, pendingAmount: 4500, rejectedAmount: 0 }),
    );
    renderPage();
    await screen.findByText('Food');
    expect(screen.getByText('EMP-1')).toBeInTheDocument();
    const summary = screen.getByTestId('expense-summary');
    expect(within(summary).getByText('Claims')).toBeInTheDocument();
    expect(within(summary).getByText('Total claimed')).toBeInTheDocument();
  });

  it('sends every filter to the API and goes back to page 1 when one changes', async () => {
    list.mockResolvedValue({ ...(page() as object), pagination: { page: 1, limit: 25, total: 60, pages: 3 } } as never);
    renderPage();
    await screen.findByText('Food');

    await userEvent.click(screen.getByRole('button', { name: '2' }));
    expect(lastParams()).toMatchObject({ page: 2 });

    await userEvent.selectOptions(screen.getByLabelText('Status'), 'approved');
    expect(lastParams()).toMatchObject({ page: 1, status: 'approved' });

    await userEvent.selectOptions(screen.getByLabelText('Department'), 'd-sales');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Employee' }), 'e1');
    await userEvent.selectOptions(await screen.findByLabelText('Category'), 'cat-fuel');
    await userEvent.type(screen.getByLabelText('From'), '2026-03-01');
    await userEvent.type(screen.getByLabelText('To'), '2026-03-31');
    expect(lastParams()).toMatchObject({
      page: 1,
      status: 'approved',
      department: 'd-sales',
      employeeId: 'e1',
      category: 'cat-fuel',
      from: '2026-03-01',
      to: '2026-03-31',
    });

    // Clear all goes back to the unfiltered first page (already cached, so no new call).
    await userEvent.click(screen.getByRole('button', { name: /clear all/i }));
    expect(screen.getByLabelText('Status')).toHaveValue('');
    expect(screen.getByLabelText('Department')).toHaveValue('');
    expect(screen.getByLabelText('From')).toHaveValue('');
    expect(screen.queryByRole('button', { name: /clear all/i })).not.toBeInTheDocument();
    expect(list.mock.calls.some(([p]) => JSON.stringify(p) === JSON.stringify({ page: 1, limit: 25 }))).toBe(true);
  });

  it('former employees stay selectable, in their own group', async () => {
    list.mockResolvedValue(page());
    renderPage();
    await screen.findByText('Food');
    const select = screen.getByRole('combobox', { name: 'Employee' });
    expect(within(select).getByRole('group', { name: 'Former employees' })).toHaveTextContent('Old Timer');
  });
});
