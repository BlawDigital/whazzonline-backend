import { BadRequestException } from '@nestjs/common';

export type PaystackAmountUnit = 'major' | 'minor';

export interface PaystackReportRow {
  rowNumber: number;
  reference: string;
  amount: number;
  fee: number | null;
  status: string | null;
  date?: string;
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (quoted) {
      if (character === '"' && text[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (character === '"') {
        quoted = false;
      } else {
        cell += character;
      }
    } else if (character === '"' && cell.length === 0) {
      quoted = true;
    } else if (character === ',') {
      row.push(cell);
      cell = '';
    } else if (character === '\n') {
      row.push(cell.replace(/\r$/, ''));
      if (row.some((value) => value.trim())) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += character;
    }
  }

  if (quoted) throw new BadRequestException('The CSV contains an unclosed quoted field.');
  row.push(cell.replace(/\r$/, ''));
  if (row.some((value) => value.trim())) rows.push(row);
  return rows;
}

function normalizeHeader(value: string) {
  return value
    .replace(/^\uFEFF/, '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function findColumn(headers: string[], aliases: string[]) {
  return headers.findIndex((header) => aliases.includes(header));
}

function parseAmount(value: string, unit: PaystackAmountUnit) {
  const cleaned = value
    .trim()
    .replace(/[₦,\s]/g, '')
    .replace(/^\((.*)\)$/, '-$1');
  if (!/^-?\d+(?:\.\d{1,2})?$/.test(cleaned)) return null;
  const number = Number(cleaned);
  if (!Number.isFinite(number)) return null;
  if (unit === 'minor' && !Number.isInteger(number)) return null;
  return unit === 'major' ? Math.round(number * 100) : number;
}

const successfulStatuses = new Set([
  'success',
  'successful',
  'paid',
  'settled',
  'completed',
]);

export function parsePaystackReport(
  csvText: string,
  amountUnit: PaystackAmountUnit,
): PaystackReportRow[] {
  const rows = parseCsv(csvText);
  if (rows.length < 2) throw new BadRequestException('The CSV has no transaction rows.');

  const headers = rows[0].map(normalizeHeader);
  const referenceColumn = findColumn(headers, [
    'reference',
    'transaction reference',
    'payment reference',
    'paystack reference',
    'transaction ref',
  ]);
  const amountColumn = findColumn(headers, [
    'amount',
    'gross amount',
    'transaction amount',
    'gross transaction amount',
  ]);
  const feeColumn = findColumn(headers, ['fee', 'transaction fee', 'charges']);
  const statusColumn = findColumn(headers, ['status', 'transaction status']);
  const dateColumn = findColumn(headers, [
    'date',
    'transaction date',
    'paid at',
    'created at',
    'transaction created at',
  ]);

  if (referenceColumn < 0 || amountColumn < 0) {
    throw new BadRequestException(
      'CSV needs a transaction reference column and an amount or gross amount column.',
    );
  }

  const parsed: PaystackReportRow[] = [];
  rows.slice(1).forEach((values, index) => {
    const reference = values[referenceColumn]?.trim() ?? '';
    if (!reference) return;
    const status = statusColumn >= 0 ? values[statusColumn]?.trim() || null : null;
    if (status && !successfulStatuses.has(status.toLowerCase())) return;

    const amountValue = values[amountColumn] ?? '';
    const amount = parseAmount(amountValue, amountUnit);
    if (amount === null) {
      throw new BadRequestException(
        `CSV row ${index + 2} has an invalid amount.`,
      );
    }
    const feeValue = feeColumn >= 0 ? values[feeColumn] ?? '' : '';
    const fee = feeValue.trim() ? parseAmount(feeValue, amountUnit) : null;
    if (feeValue.trim() && fee === null) {
      throw new BadRequestException(`CSV row ${index + 2} has an invalid fee.`);
    }
    const date = dateColumn >= 0 ? values[dateColumn]?.trim() : undefined;
    parsed.push({
      rowNumber: index + 2,
      reference,
      amount,
      fee,
      status,
      ...(date ? { date } : {}),
    });
  });

  if (parsed.length === 0) {
    throw new BadRequestException('The CSV has no successful transactions to reconcile.');
  }
  return parsed;
}
