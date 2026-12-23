// RFC 4180 CSV helpers (server-side). Amounts are integer centavos written as
// plain two-decimal peso text so spreadsheets read them as numbers.

import type { VercelResponse } from '@vercel/node';

export type CsvValue = string | number | null | undefined;

/** Integer centavos → plain peso decimal text, e.g. 123456 → "1234.56". */
export function csvPesos(centavos: number): string {
  const n = Math.round(centavos);
  const sign = n < 0 ? '-' : '';
  const abs = Math.abs(n);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

const NUMERIC_TEXT_RE = /^-?\d+(\.\d+)?$/;
// Cells starting with these characters can be evaluated as formulas by
// spreadsheet apps. Numeric-looking text (e.g. "-12.34") is safe as-is.
const FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;

/** One CSV cell: quotes when needed and guards against formula injection. */
export function csvCell(value: CsvValue): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  let text = value;
  if (FORMULA_PREFIX_RE.test(text) && !NUMERIC_TEXT_RE.test(text)) {
    text = `'${text}`;
  }
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export function csvLine(values: readonly CsvValue[]): string {
  return `${values.map(csvCell).join(',')}\r\n`;
}

/** Full CSV document: UTF-8 BOM (Excel) + CRLF-terminated lines. */
export function toCsv(rows: ReadonlyArray<readonly CsvValue[]>): string {
  return `\uFEFF${rows.map(csvLine).join('')}`;
}

/** Send a CSV download response. */
export function sendCsv(res: VercelResponse, filename: string, csv: string): void {
  res.status(200);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.setHeader('Cache-Control', 'no-store');
  res.end(csv);
}
