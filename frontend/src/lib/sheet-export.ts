/**
 * Download tabular data as CSV or Excel (.xlsx), straight from the browser.
 *
 * `xlsx` is loaded on first use (dynamic import), so pages that only offer an
 * export button don't carry the spreadsheet library in their bundle.
 */

export type SheetCell = string | number | boolean | null | undefined;

export interface Sheet {
  /** Tab name; Excel allows at most 31 characters. */
  name: string;
  /** First row is the header. */
  rows: SheetCell[][];
  /** Column widths in characters. */
  widths?: number[];
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

const csvCell = (v: SheetCell): string => `"${String(v ?? '').replace(/"/g, '""')}"`;

/** CSV text of `rows` (every cell quoted). */
export function toCsv(rows: SheetCell[][]): string {
  return rows.map((r) => r.map(csvCell).join(',')).join('\n');
}

/**
 * Download `rows` as a CSV file. A UTF-8 byte-order mark is prepended so
 * Excel reads names with non-ASCII characters correctly.
 */
export function downloadCsv(filename: string, rows: SheetCell[][]): void {
  triggerDownload(new Blob(['﻿', toCsv(rows)], { type: 'text/csv;charset=utf-8' }), filename);
}

/** Download one workbook with a tab per sheet. */
export async function downloadXlsx(filename: string, sheets: Sheet[]): Promise<void> {
  const XLSX = await import('xlsx');
  const wb = XLSX.utils.book_new();
  for (const sheet of sheets) {
    const ws = XLSX.utils.aoa_to_sheet(sheet.rows.map((r) => r.map((v) => (v === undefined ? null : v))));
    if (sheet.widths) ws['!cols'] = sheet.widths.map((wch) => ({ wch }));
    XLSX.utils.book_append_sheet(wb, ws, sheet.name.slice(0, 31));
  }
  XLSX.writeFile(wb, filename);
}
