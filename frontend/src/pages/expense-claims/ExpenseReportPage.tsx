import { useMemo, useState, type ReactElement } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ArrowDown, ArrowUp, ArrowUpDown, FileSpreadsheet } from 'lucide-react';
import { toast } from 'sonner';
import { PageHeader } from '@/components/ui/page-header';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/select';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { DataTable, type DataTableColumn } from '@/components/ui/data-table';
import { ExpenseFilterBar } from '@/components/expense-claims/ExpenseFilterBar';
import {
  CLAIM_STATUS_OPTIONS,
  NO_EXPENSE_FILTERS,
  expenseFilterParams,
  yearRange,
  type DateRange,
  type ExpenseFilters,
} from '@/lib/expense-filters';
import { useExpenseReports } from '@/hooks/use-expense-claims';
import {
  expenseClaimsApi,
  type ExpenseMoney,
  type ExpenseReportEmployeeRow,
  type ExpenseReports,
} from '@/lib/expense-claims.api';
import { addDaysToKey, dayKeyOf, partsOfKey } from '@/lib/business-day';
import { formatDate, todayIST } from '@/lib/format';
import { apiErrorMessage } from '@/lib/api-error';
import {
  claimRows,
  downloadXlsx,
  exportFileStem,
  fetchAllClaims,
  type SheetRow,
} from '@/lib/expense-export';

const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 });
const fmtINR = (n: number): string => inr.format(n);

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const COLORS = ['#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#06b6d4', '#84cc16', '#f97316'];
/** Drafts are not claims yet: the report leaves them out (the API does the same). */
const REPORT_STATUSES = CLAIM_STATUS_OPTIONS.filter((s) => s.value !== 'draft');
const EMPTY_MONEY: ExpenseMoney = { n: 0, claimed: 0, approved: 0, reimbursed: 0, pending: 0, rejected: 0 };

/** Period presets: this and last month, this and last calendar year (whole years). */
function reportRanges(today: string): DateRange[] {
  const { year, month } = partsOfKey(today);
  const startOfThisMonth = dayKeyOf(year, month, 1);
  const endOfLastMonth = addDaysToKey(startOfThisMonth, -1);
  const { year: ly, month: lm } = partsOfKey(endOfLastMonth);
  return [
    { label: 'This month', from: startOfThisMonth, to: today },
    { label: 'Last month', from: dayKeyOf(ly, lm, 1), to: endOfLastMonth },
    yearRange(year, 'This year'),
    yearRange(year - 1, 'Last year'),
  ];
}

/** The `from`/`to` of a calendar year, for the filters. */
function yearPeriod(year: number): Pick<ExpenseFilters, 'from' | 'to'> {
  const { from, to } = yearRange(year);
  return { from, to };
}

/** Every `{ year, month }` from `from` to `to` (IST day keys), or null when the span is open or too long to chart. */
function monthsBetween(from: string, to: string): Array<{ year: number; month: number }> | null {
  if (!from || !to || from > to) return null;
  const a = partsOfKey(from);
  const b = partsOfKey(to);
  const count = (b.year - a.year) * 12 + (b.month - a.month) + 1;
  if (count > 36) return null;
  return Array.from({ length: count }, (_, i) => {
    const m = a.month - 1 + i;
    return { year: a.year + Math.floor(m / 12), month: (m % 12) + 1 };
  });
}

const monthLabel = (year: number, month: number, withYear: boolean): string =>
  withYear ? `${MONTHS[month - 1]} ${year}` : MONTHS[month - 1];

const personName = (r: ExpenseReportEmployeeRow): string =>
  `${r.firstName ?? ''} ${r.lastName ?? ''}`.trim() || 'Unknown employee';

type SortKey = 'name' | keyof ExpenseMoney;

/** The money columns as spreadsheet cells. */
const moneyCells = (m: ExpenseMoney): SheetRow => ({
  Claims: m.n,
  'Total Claimed': m.claimed,
  Approved: m.approved,
  Reimbursed: m.reimbursed,
  Pending: m.pending,
  Rejected: m.rejected,
});

export default function ExpenseReportPage(): ReactElement {
  const today = todayIST();
  const thisYear = partsOfKey(today).year;
  const initial: ExpenseFilters = { ...NO_EXPENSE_FILTERS, ...yearPeriod(thisYear) };
  const [filters, setFilters] = useState<ExpenseFilters>(initial);
  const params = expenseFilterParams(filters);
  const { data, isLoading, isFetching } = useExpenseReports(params);
  const r: ExpenseReports | undefined = data?.data;
  const totals = r?.totals ?? EMPTY_MONEY;

  const [sort, setSort] = useState<{ key: SortKey; dir: 'asc' | 'desc' }>({ key: 'claimed', dir: 'desc' });
  const [exporting, setExporting] = useState<'summary' | 'claims' | null>(null);

  // The year picker shows a year only while the period is exactly that year.
  const selectedYear = useMemo(() => {
    const y = Number(filters.from.slice(0, 4));
    const yr = yearRange(y);
    return filters.from === yr.from && filters.to === yr.to ? String(y) : '';
  }, [filters.from, filters.to]);

  /** Months of the period, with empty months filled in so the chart reads as a timeline. */
  const monthRows = useMemo(() => {
    const byKey = new Map((r?.byMonth ?? []).map((m) => [`${m.year}-${m.month}`, m]));
    const span = monthsBetween(filters.from, filters.to) ?? (r?.byMonth ?? []).map((m) => ({ year: m.year, month: m.month }));
    const years = new Set(span.map((m) => m.year));
    return span.map(({ year, month }) => ({
      year,
      month,
      label: monthLabel(year, month, years.size > 1),
      ...(byKey.get(`${year}-${month}`) ?? EMPTY_MONEY),
    }));
  }, [r?.byMonth, filters.from, filters.to]);

  const pieData = (r?.byCategory ?? []).filter((c) => c.claimed > 0);

  const employees = useMemo(() => {
    const rows = [...(r?.byEmployee ?? [])];
    const { key, dir } = sort;
    const sign = dir === 'asc' ? 1 : -1;
    rows.sort((a, b) =>
      key === 'name' ? sign * personName(a).localeCompare(personName(b)) : sign * (a[key] - b[key]),
    );
    return rows;
  }, [r?.byEmployee, sort]);

  const toggleSort = (key: SortKey): void =>
    setSort((s) => (s.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: key === 'name' ? 'asc' : 'desc' }));

  /** A column header that sorts the employee table (click again to flip the direction). */
  const sortHeader = (label: string, k: SortKey): ReactElement => {
    const Icon = sort.key !== k ? ArrowUpDown : sort.dir === 'asc' ? ArrowUp : ArrowDown;
    return (
      <button
        type="button"
        onClick={() => toggleSort(k)}
        className="inline-flex items-center gap-1 uppercase hover:text-foreground"
        aria-label={`Sort by ${label}`}
      >
        {label}
        <Icon className={`size-3 ${sort.key === k ? 'text-primary' : 'opacity-50'}`} />
      </button>
    );
  };

  const moneyColumn = <T extends ExpenseMoney>(key: keyof ExpenseMoney, label: string, sortable: boolean): DataTableColumn<T> => ({
    key,
    header: sortable ? sortHeader(label, key) : label,
    className: 'text-right tabular-nums',
    cell: (row) => (key === 'n' ? row.n : fmtINR(row[key])),
  });

  const employeeColumns: DataTableColumn<ExpenseReportEmployeeRow>[] = [
    {
      key: 'name',
      header: sortHeader('Employee', 'name'),
      cell: (e) => (
        <div className="text-sm leading-tight">
          <p className="font-medium text-primary">{personName(e)}</p>
          {e.employeeCode && <p className="font-mono text-xs text-muted-foreground">{e.employeeCode}</p>}
        </div>
      ),
    },
    { key: 'dept', header: 'Department', cell: (e) => e.department ?? '—' },
    moneyColumn('n', 'Claims', true),
    moneyColumn('claimed', 'Claimed', true),
    moneyColumn('approved', 'Approved', true),
    moneyColumn('reimbursed', 'Reimbursed', true),
    moneyColumn('pending', 'Pending', true),
    moneyColumn('rejected', 'Rejected', true),
  ];

  type CategoryRow = ExpenseReports['byCategory'][number];
  const categoryColumns: DataTableColumn<CategoryRow>[] = [
    { key: 'name', header: 'Category', cell: (c) => c.name ?? '—' },
    moneyColumn('n', 'Claims', false),
    moneyColumn('claimed', 'Claimed', false),
    moneyColumn('approved', 'Approved', false),
    moneyColumn('reimbursed', 'Reimbursed', false),
    moneyColumn('pending', 'Pending', false),
    moneyColumn('rejected', 'Rejected', false),
  ];

  type MonthRow = (typeof monthRows)[number];
  const monthColumns: DataTableColumn<MonthRow>[] = [
    { key: 'month', header: 'Month', cell: (m) => monthLabel(m.year, m.month, true) },
    moneyColumn('n', 'Claims', false),
    moneyColumn('claimed', 'Claimed', false),
    moneyColumn('approved', 'Approved', false),
    moneyColumn('reimbursed', 'Reimbursed', false),
    moneyColumn('pending', 'Pending', false),
    moneyColumn('rejected', 'Rejected', false),
  ];

  const periodText =
    filters.from && filters.to
      ? `${formatDate(filters.from)} – ${formatDate(filters.to)}`
      : filters.from
        ? `from ${formatDate(filters.from)}`
        : filters.to
          ? `up to ${formatDate(filters.to)}`
          : 'all time';
  const fileStem = (base: string): string =>
    exportFileStem(base, [filters.from && `from_${filters.from}`, filters.to && `to_${filters.to}`, filters.status]);

  /** The employee, category and month tables as one workbook. */
  const exportSummary = (): void => {
    if (!r) return;
    setExporting('summary');
    try {
      downloadXlsx(
        [
          {
            name: 'By employee',
            rows: employees.map((e) => ({
              'Employee ID': e.employeeCode ?? '',
              Employee: personName(e),
              Department: e.department ?? '',
              ...moneyCells(e),
            })),
          },
          { name: 'By category', rows: r.byCategory.map((c) => ({ Category: c.name ?? '', ...moneyCells(c) })) },
          {
            name: 'By month',
            rows: monthRows.map((m) => ({ Month: monthLabel(m.year, m.month, true), ...moneyCells(m) })),
          },
          { name: 'Totals', rows: [{ Period: periodText, ...moneyCells(totals) }] },
        ],
        `${fileStem('expense-summary')}.xlsx`,
      );
    } finally {
      setExporting(null);
    }
  };

  /** Every claim in the report's filtered set, one row each. */
  const exportClaims = async (): Promise<void> => {
    if (exporting) return;
    setExporting('claims');
    try {
      const { rows, truncated } = await fetchAllClaims(expenseClaimsApi.list, params);
      // The claim list includes drafts when no status is picked; the report does not.
      const claims = filters.status ? rows : rows.filter((c) => c.status !== 'draft');
      if (claims.length === 0) {
        toast.info('No expense claims to export');
        return;
      }
      downloadXlsx([{ name: 'Expense claims', rows: claimRows(claims) }], `${fileStem('expense-claims')}.xlsx`);
      toast.success(`Exported ${claims.length} expense claim${claims.length === 1 ? '' : 's'}`);
      if (truncated) toast.info('The export stopped at 10,000 claims — narrow the filters to export the rest.');
    } catch (err: unknown) {
      toast.error(apiErrorMessage(err, 'Failed to export'));
    } finally {
      setExporting(null);
    }
  };

  const yearOptions = Array.from({ length: 6 }, (_, i) => thisYear - i);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Expense Reports"
        description={`Expense claims ${periodText} — by employee, category and month`}
        breadcrumbs={[
          { label: 'Home', to: '/dashboard' },
          { label: 'Expenses' },
          { label: 'Reports' },
        ]}
        actions={
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={exportSummary}
              loading={exporting === 'summary'}
              disabled={!r || !!exporting}
            >
              <FileSpreadsheet className="mr-2 size-4" />
              Summary (Excel)
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void exportClaims()}
              loading={exporting === 'claims'}
              disabled={!!exporting}
            >
              <FileSpreadsheet className="mr-2 size-4" />
              All claims (Excel)
            </Button>
          </div>
        }
      />

      <ExpenseFilterBar
        idPrefix="rep"
        value={filters}
        onChange={setFilters}
        ranges={reportRanges(today)}
        reset={initial}
        statuses={REPORT_STATUSES}
        extra={
          <Select
            aria-label="Year"
            className="h-7 w-28 py-0 text-xs"
            value={selectedYear}
            onChange={(e) => {
              if (e.target.value) setFilters({ ...filters, ...yearPeriod(Number(e.target.value)) });
            }}
          >
            <option value="">Year…</option>
            {yearOptions.map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </Select>
        }
      />

      <div
        className={`grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-6 ${isFetching ? 'opacity-70' : ''}`}
        data-testid="report-totals"
      >
        {(
          [
            ['Claims', String(totals.n)],
            ['Total claimed', fmtINR(totals.claimed)],
            ['Approved', fmtINR(totals.approved)],
            ['Reimbursed', fmtINR(totals.reimbursed)],
            ['Pending', fmtINR(totals.pending)],
            ['Rejected', fmtINR(totals.rejected)],
          ] as const
        ).map(([label, value]) => (
          <div key={label} className="rounded-lg border border-border bg-card p-4 shadow-card">
            <p className="text-sm font-medium text-muted-foreground">{label}</p>
            <p className="mt-1 text-2xl font-semibold tabular-nums">{value}</p>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Monthly trend</CardTitle>
          </CardHeader>
          <CardContent>
            <ResponsiveContainer width="100%" height={300}>
              <BarChart data={monthRows}>
                <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                <XAxis dataKey="label" stroke="hsl(var(--muted-foreground))" />
                <YAxis stroke="hsl(var(--muted-foreground))" />
                <Tooltip formatter={(v: number) => fmtINR(v)} />
                <Legend />
                <Bar dataKey="claimed" name="Claimed" fill="#94a3b8" radius={[6, 6, 0, 0]} />
                <Bar dataKey="approved" name="Approved" fill="#3b82f6" radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Claimed by category</CardTitle>
          </CardHeader>
          <CardContent>
            <ResponsiveContainer width="100%" height={300}>
              <PieChart>
                <Pie
                  data={pieData}
                  dataKey="claimed"
                  nameKey="name"
                  cx="50%"
                  cy="50%"
                  outerRadius={100}
                  label
                >
                  {pieData.map((_, i) => (
                    <Cell key={i} fill={COLORS[i % COLORS.length]} />
                  ))}
                </Pie>
                <Tooltip formatter={(v: number) => fmtINR(v)} />
              </PieChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>By employee</CardTitle>
          <p className="text-xs text-muted-foreground">
            Approved includes reimbursed, at the accepted amount. Click an employee to see only their claims.
          </p>
        </CardHeader>
        <CardContent>
          <DataTable
            columns={employeeColumns}
            data={employees}
            loading={isLoading}
            rowKey={(e) => e.employeeId}
            onRowClick={(e) => setFilters({ ...filters, employeeId: e.employeeId })}
            emptyTitle="No claims"
            emptyDescription="No expense claims match these filters"
          />
        </CardContent>
      </Card>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>By category</CardTitle>
          </CardHeader>
          <CardContent>
            <DataTable
              columns={categoryColumns}
              data={r?.byCategory ?? []}
              loading={isLoading}
              rowKey={(c) => String(c.categoryId)}
              onRowClick={(c) => setFilters({ ...filters, category: String(c.categoryId) })}
              emptyTitle="No claims"
            />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>By month</CardTitle>
          </CardHeader>
          <CardContent>
            <DataTable
              columns={monthColumns}
              data={monthRows}
              loading={isLoading}
              rowKey={(m) => `${m.year}-${m.month}`}
              emptyTitle="No claims"
            />
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
