import { useMemo, useState, type ReactElement, type ReactNode } from 'react';
import { RotateCcw } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { EmployeeFilterOptions } from '@/components/common/EmployeeFilterOptions';
import { useActiveEmployees } from '@/hooks/use-employee-picker';
import { useDepartments } from '@/hooks/use-systemcore';
import { useExpenseCategories } from '@/hooks/use-expense-claims';
import { CLAIM_STATUS_OPTIONS, NO_EXPENSE_FILTERS, type DateRange, type ExpenseFilters } from '@/lib/expense-filters';

interface ExpenseFilterBarProps {
  value: ExpenseFilters;
  onChange: (next: ExpenseFilters) => void;
  /** Quick range chips. */
  ranges: DateRange[];
  /** What "Clear all" goes back to (default: no filters). */
  reset?: ExpenseFilters;
  statuses?: Array<{ value: string; label: string }>;
  /** Hide the employee and department filters (an employee's own claims). */
  ownOnly?: boolean;
  /** Extra controls after the range chips (e.g. a year picker). */
  extra?: ReactNode;
  /** Prefix for the inputs' ids, when two bars could share a page. */
  idPrefix?: string;
}

/**
 * The filter panel of the expense pages: quick ranges, Clear all, then
 * employee (search + select, former employees included), department,
 * category, status and From/To. Every change goes through `onChange`, so the
 * page can reset its pagination.
 */
export function ExpenseFilterBar({
  value,
  onChange,
  ranges,
  reset = NO_EXPENSE_FILTERS,
  statuses = CLAIM_STATUS_OPTIONS,
  ownOnly = false,
  extra,
  idPrefix = 'exp',
}: ExpenseFilterBarProps): ReactElement {
  const [employeeSearch, setEmployeeSearch] = useState('');
  // A filter over history: ex-employees stay selectable, in their own group.
  const { data: allEmployees = [] } = useActiveEmployees({ includeFormer: true, enabled: !ownOnly });
  const { data: deptData } = useDepartments({ limit: 100 }, { enabled: !ownOnly });
  const { data: catData } = useExpenseCategories({ limit: 100 });

  const employeeOptions = useMemo(() => {
    const q = employeeSearch.trim().toLowerCase();
    return allEmployees.filter((e) => {
      // Picking a department narrows the people offered to that department.
      if (value.department && e.department?._id !== value.department && e._id !== value.employeeId) return false;
      if (!q) return true;
      return `${e.firstName} ${e.lastName} ${e.employeeId} ${e.email ?? ''}`.toLowerCase().includes(q);
    });
  }, [allEmployees, employeeSearch, value.department, value.employeeId]);

  const set = (patch: Partial<ExpenseFilters>): void => onChange({ ...value, ...patch });
  const hasFilters =
    !!employeeSearch || (Object.keys(reset) as Array<keyof ExpenseFilters>).some((k) => value[k] !== reset[k]);
  const clearAll = (): void => {
    setEmployeeSearch('');
    onChange(reset);
  };
  const id = (name: string): string => `${idPrefix}-${name}`;

  return (
    <div className="space-y-3 rounded-lg border border-border bg-card p-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Quick range</span>
        {ranges.map((qr) => {
          const isActive = value.from === qr.from && value.to === qr.to;
          return (
            <button
              key={qr.label}
              type="button"
              aria-pressed={isActive}
              onClick={() => set({ from: qr.from, to: qr.to })}
              className={
                'rounded-full border px-3 py-1 text-xs transition-colors ' +
                (isActive ? 'border-primary bg-primary/10 text-primary' : 'border-input hover:bg-accent')
              }
            >
              {qr.label}
            </button>
          );
        })}
        {extra}
        {hasFilters && (
          <button
            type="button"
            onClick={clearAll}
            className="ml-auto inline-flex items-center gap-1 rounded-full border border-input px-3 py-1 text-xs hover:bg-accent"
          >
            <RotateCcw className="size-3" /> Clear all
          </button>
        )}
      </div>

      <div className={`grid grid-cols-1 gap-3 sm:grid-cols-2 ${ownOnly ? 'lg:grid-cols-4' : 'lg:grid-cols-6'}`}>
        {!ownOnly && (
          <>
            <div>
              <Label htmlFor={id('emp-search')}>Employee</Label>
              <Input
                id={id('emp-search')}
                placeholder="Search by name or ID…"
                value={employeeSearch}
                onChange={(e) => setEmployeeSearch(e.target.value)}
              />
              <Select
                className="mt-2"
                aria-label="Employee"
                value={value.employeeId}
                onChange={(e) => set({ employeeId: e.target.value })}
              >
                <option value="">All employees</option>
                <EmployeeFilterOptions employees={employeeOptions} />
              </Select>
            </div>

            <div>
              <Label htmlFor={id('dept')}>Department</Label>
              <Select id={id('dept')} value={value.department} onChange={(e) => set({ department: e.target.value })}>
                <option value="">All departments</option>
                {(deptData?.data ?? []).map((d) => (
                  <option key={d._id} value={d._id}>
                    {d.name}
                  </option>
                ))}
              </Select>
            </div>
          </>
        )}

        <div>
          <Label htmlFor={id('cat')}>Category</Label>
          <Select id={id('cat')} value={value.category} onChange={(e) => set({ category: e.target.value })}>
            <option value="">All categories</option>
            {(catData?.data ?? []).map((c) => (
              <option key={c._id} value={c._id}>
                {c.name}
                {c.isActive ? '' : ' (inactive)'}
              </option>
            ))}
          </Select>
        </div>

        <div>
          <Label htmlFor={id('status')}>Status</Label>
          <Select id={id('status')} value={value.status} onChange={(e) => set({ status: e.target.value })}>
            <option value="">All statuses</option>
            {statuses.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </Select>
        </div>

        <div>
          <Label htmlFor={id('from')}>From</Label>
          <Input
            id={id('from')}
            type="date"
            value={value.from}
            max={value.to || undefined}
            onChange={(e) => set({ from: e.target.value })}
          />
        </div>

        <div>
          <Label htmlFor={id('to')}>To</Label>
          <Input
            id={id('to')}
            type="date"
            value={value.to}
            min={value.from || undefined}
            onChange={(e) => set({ to: e.target.value })}
          />
        </div>
      </div>
    </div>
  );
}
