import { addDaysToKey, dayKeyOf, partsOfKey, startOfWeekKey } from './business-day';

/* Filters of the expense pages (claims, reports, my expenses). */

/** What the expense pages filter claims by. Dates are IST days, `YYYY-MM-DD`; `''` is "any". */
export interface ExpenseFilters {
  employeeId: string;
  department: string;
  category: string;
  status: string;
  from: string;
  to: string;
}

export const NO_EXPENSE_FILTERS: ExpenseFilters = {
  employeeId: '',
  department: '',
  category: '',
  status: '',
  from: '',
  to: '',
};

export interface DateRange {
  label: string;
  from: string;
  to: string;
}

/** The calendar year `year` on the IST calendar. */
export const yearRange = (year: number, label = String(year)): DateRange => ({
  label,
  from: dayKeyOf(year, 1, 1),
  to: dayKeyOf(year, 12, 31),
});

/**
 * Quick date ranges as `<input type="date">` values, on the IST calendar —
 * worked out when the page renders (not when the bundle loaded) and right
 * between 00:00 and 05:30 IST too. Weeks start on Monday.
 */
export function quickRanges(today: string): DateRange[] {
  const { year, month } = partsOfKey(today);
  const startOfThisMonth = dayKeyOf(year, month, 1);
  const endOfLastMonth = addDaysToKey(startOfThisMonth, -1);
  const { year: ly, month: lm } = partsOfKey(endOfLastMonth);
  return [
    { label: 'Today', from: today, to: today },
    { label: 'This week', from: startOfWeekKey(today), to: today },
    { label: 'This month', from: startOfThisMonth, to: today },
    { label: 'Last month', from: dayKeyOf(ly, lm, 1), to: endOfLastMonth },
    { label: 'This year', from: dayKeyOf(year, 1, 1), to: today },
  ];
}

/** Query params for the API: blank filters are left out. */
export function expenseFilterParams(f: ExpenseFilters): Record<string, string> {
  return Object.fromEntries(Object.entries(f).filter(([, v]) => v !== '')) as Record<string, string>;
}

export const CLAIM_STATUS_OPTIONS = [
  { value: 'pending', label: 'Pending' },
  { value: 'approved', label: 'Approved' },
  { value: 'rejected', label: 'Rejected' },
  { value: 'reimbursed', label: 'Reimbursed' },
  { value: 'draft', label: 'Draft' },
];
