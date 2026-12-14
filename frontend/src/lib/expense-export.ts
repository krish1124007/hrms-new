import * as XLSX from 'xlsx';
import type { ListResponse } from './systemcore.api';
import type { ExpenseClaim } from './expense-claims.api';
import { formatDateTime, toISTDateKey } from './format';

/**
 * Expense claim exports: page through a filtered claim list, turn claims into
 * spreadsheet rows, and save them as Excel (.xlsx) or CSV.
 */

/** The API's page-size cap for claim lists. */
const EXPORT_PAGE_SIZE = 100;
/** A safety stop for one export: 100 pages × 100 = 10 000 claims. */
const EXPORT_MAX_PAGES = 100;

/**
 * Every claim `fetchPage` returns for `params`, read page by page. `truncated`
 * says the safety stop was hit and there were more claims than were read.
 */
export async function fetchAllClaims(
  fetchPage: (params: Record<string, unknown>) => Promise<ListResponse<ExpenseClaim>>,
  params: Record<string, unknown>,
): Promise<{ rows: ExpenseClaim[]; truncated: boolean }> {
  const rows: ExpenseClaim[] = [];
  for (let page = 1; page <= EXPORT_MAX_PAGES; page++) {
    // Pages are read in order so the loop can stop at the last one.
    const res = await fetchPage({ ...params, page, limit: EXPORT_PAGE_SIZE });
    const data = res?.data ?? [];
    rows.push(...data);
    const pages = res?.pagination?.pages ?? 1;
    if (data.length < EXPORT_PAGE_SIZE || page >= pages) return { rows, truncated: false };
  }
  return { rows, truncated: true };
}

/** A spreadsheet row: column header → cell. Amounts stay numbers so Excel can sum them. */
export type SheetRow = Record<string, string | number>;

const personName = (p: { firstName: string; lastName: string } | null | undefined): string =>
  p ? `${p.firstName} ${p.lastName}`.trim() : '';
const when = (d: string | undefined): string => (d ? formatDateTime(d) : '');

/**
 * One row per claim. `withEmployee` adds the employee columns (left out of an
 * employee's own export). Dates are IST days as `YYYY-MM-DD`, which sort
 * correctly in Excel.
 */
export function claimRows(claims: ExpenseClaim[], { withEmployee = true } = {}): SheetRow[] {
  return claims.map((c) => {
    const emp = typeof c.employeeId === 'object' ? c.employeeId : null;
    const dept = emp && typeof emp.department === 'object' ? emp.department : null;
    const cat = typeof c.category === 'object' ? c.category : null;
    const approver = typeof c.approvedBy === 'object' ? c.approvedBy : null;
    const accepted =
      c.status === 'approved' || c.status === 'reimbursed' ? (c.acceptedAmount ?? c.amount) : '';
    return {
      ...(withEmployee
        ? { 'Employee ID': emp?.employeeId ?? '', Employee: personName(emp), Department: dept?.name ?? '' }
        : {}),
      Date: c.date ? toISTDateKey(c.date) : '',
      Category: cat?.name ?? '',
      Description: c.description ?? '',
      Amount: c.amount,
      'Approved Amount': accepted,
      Currency: c.currency,
      Status: c.status,
      'Payment Method': c.paymentMethod ?? '',
      'Travel km': c.travel ? c.travel.claimedKm : '',
      Receipts: c.receiptUrls?.length ?? 0,
      'Approved By': personName(approver),
      'Decided At': when(c.approvedAt),
      'Rejected Reason': c.rejectedReason ?? '',
      'Reimbursed At': when(c.reimbursedAt),
      'Reimbursement Ref': c.reimbursementRef ?? '',
      'Submitted At': when(c.createdAt),
    };
  });
}

/** Column widths that fit the header and the longest value (capped). */
function columnWidths(rows: SheetRow[]): XLSX.ColInfo[] {
  const headers = Object.keys(rows[0] ?? {});
  return headers.map((h) => ({
    wch: Math.min(50, Math.max(h.length, ...rows.map((r) => String(r[h] ?? '').length)) + 2),
  }));
}

/** Save one or more sheets as an .xlsx workbook. */
export function downloadXlsx(sheets: Array<{ name: string; rows: SheetRow[] }>, filename: string): void {
  const wb = XLSX.utils.book_new();
  for (const sheet of sheets) {
    const ws = XLSX.utils.json_to_sheet(sheet.rows);
    ws['!cols'] = columnWidths(sheet.rows);
    // Sheet names: at most 31 characters, no []:*?/\ .
    XLSX.utils.book_append_sheet(wb, ws, sheet.name.replace(/[[\]:*?/\\]/g, ' ').slice(0, 31));
  }
  XLSX.writeFile(wb, filename);
}

/** Save rows as CSV. */
export function downloadCsv(rows: SheetRow[], filename: string): void {
  const headers = Object.keys(rows[0] ?? {});
  const cell = (v: unknown): string => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const csv = [headers.map(cell).join(','), ...rows.map((r) => headers.map((h) => cell(r[h])).join(','))].join('\n');
  // A BOM so Excel opens the file as UTF-8 instead of mangling ₹ and accented names.
  const blob = new Blob(['﻿', csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

/** `expense-claims-2026-03-01_to_2026-03-31-2026-12-14` style file name parts. */
export function exportFileStem(base: string, parts: Array<string | undefined | false>): string {
  return [base, ...parts.filter(Boolean)].join('-').replace(/[^\w.-]+/g, '_');
}
