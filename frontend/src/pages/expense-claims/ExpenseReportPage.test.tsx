import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { expenseClaimsApi, type ExpenseReports } from '@/lib/expense-claims.api';
import { createAppQueryClient } from '@/lib/query-client';
import { todayIST } from '@/lib/format';
import ExpenseReportPage from './ExpenseReportPage';

vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), info: vi.fn() }) }));

vi.mock('@/lib/expense-claims.api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/expense-claims.api')>();
  return {
    ...actual,
    expenseClaimsApi: { ...actual.expenseClaimsApi, reports: vi.fn() },
    expenseCategoriesApi: {
      ...actual.expenseCategoriesApi,
      list: vi.fn(async () => ({ success: true, data: [], pagination: { page: 1, limit: 100, total: 0, pages: 1 } })),
    },
  };
});
vi.mock('@/hooks/use-employee-picker', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/hooks/use-employee-picker')>();
  return { ...actual, useActiveEmployees: () => ({ data: [] }) };
});
vi.mock('@/hooks/use-systemcore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/hooks/use-systemcore')>();
  return { ...actual, useDepartments: () => ({ data: { data: [] } }) };
});

const reports = vi.mocked(expenseClaimsApi.reports);

const money = (claimed: number, approved = 0) => ({
  n: 1,
  claimed,
  approved,
  reimbursed: 0,
  pending: claimed - approved,
  rejected: 0,
});

const report: ExpenseReports = {
  year: null,
  from: '2026-01-01',
  to: '2026-12-31',
  totals: { n: 2, claimed: 1500, approved: 1000, reimbursed: 0, pending: 500, rejected: 0 },
  byStatus: [],
  byCategory: [{ categoryId: 'cat-1', name: 'Travel', amount: 1000, ...money(1500, 1000) }],
  byMonth: [{ year: 2026, month: 3, amount: 1000, ...money(1500, 1000) }],
  byEmployee: [
    { employeeId: 'e-small', firstName: 'Asha', lastName: 'Rao', employeeCode: 'EMP-7', department: 'Ops', ...money(500) },
    { employeeId: 'e-big', firstName: 'Ravi', lastName: 'Kumar', employeeCode: 'EMP-1', department: 'Sales', ...money(1000, 1000) },
  ],
  totalApproved: 1000,
};

function renderPage(): void {
  render(
    <QueryClientProvider client={createAppQueryClient()}>
      <MemoryRouter>
        <ExpenseReportPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  reports.mockResolvedValue({ success: true, data: report });
});

describe('ExpenseReportPage', () => {
  it('asks for this calendar year by default', async () => {
    renderPage();
    await screen.findByText('Ravi Kumar');
    const year = todayIST().slice(0, 4);
    expect(reports).toHaveBeenCalledWith({ from: `${year}-01-01`, to: `${year}-12-31` });
  });

  it('lists employees by amount claimed and re-sorts on a header click', async () => {
    renderPage();
    await screen.findByText('Ravi Kumar');
    const names = (): string[] =>
      screen.getAllByText(/^(Ravi Kumar|Asha Rao)$/).map((el) => el.textContent ?? '');
    expect(names()).toEqual(['Ravi Kumar', 'Asha Rao']);
    expect(screen.getByText('EMP-1')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Sort by Claimed' }));
    expect(names()).toEqual(['Asha Rao', 'Ravi Kumar']);
  });

  it('clicking an employee narrows the report to them', async () => {
    renderPage();
    const row = (await screen.findByText('Asha Rao')).closest('tr') as HTMLElement;
    await userEvent.click(within(row).getByText('EMP-7'));
    expect(reports).toHaveBeenLastCalledWith(expect.objectContaining({ employeeId: 'e-small' }));
  });

  it('a year preset asks for that whole year', async () => {
    renderPage();
    await screen.findByText('Ravi Kumar');
    const last = Number(todayIST().slice(0, 4)) - 1;
    await userEvent.click(screen.getByRole('button', { name: 'Last year' }));
    expect(reports).toHaveBeenLastCalledWith({ from: `${last}-01-01`, to: `${last}-12-31` });
  });
});
