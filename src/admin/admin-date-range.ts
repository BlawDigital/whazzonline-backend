import { BadRequestException } from '@nestjs/common';
import type { AdminDateRangeDto } from './admin-date-range.dto';

export interface AdminDateRange {
  start: Date;
  endExclusive: Date;
  dayCount: number;
  explicit: boolean;
}

function parseDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new BadRequestException('Select a valid start and end date.');
  }
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new BadRequestException('Select a valid start and end date.');
  }
  return date;
}

export function resolveAdminDateRange(
  query: AdminDateRangeDto,
  defaultDays: number,
): AdminDateRange {
  const hasFrom = Boolean(query.from);
  const hasTo = Boolean(query.to);
  if (hasFrom !== hasTo) {
    throw new BadRequestException('Choose both a start and end date.');
  }

  const explicit = hasFrom && hasTo;
  const endExclusive = explicit
    ? parseDate(query.to!)
    : new Date();
  if (!explicit) {
    endExclusive.setUTCHours(0, 0, 0, 0);
    endExclusive.setUTCDate(endExclusive.getUTCDate() + 1);
  } else {
    endExclusive.setUTCDate(endExclusive.getUTCDate() + 1);
  }

  const start = explicit ? parseDate(query.from!) : new Date(endExclusive);
  if (!explicit) start.setUTCDate(start.getUTCDate() - defaultDays);
  if (start >= endExclusive) {
    throw new BadRequestException('The start date must be on or before the end date.');
  }

  const dayCount = Math.ceil(
    (endExclusive.getTime() - start.getTime()) / 86_400_000,
  );
  if (dayCount > 366) {
    throw new BadRequestException('Choose a reporting period of 366 days or fewer.');
  }

  return { start, endExclusive, dayCount, explicit };
}
