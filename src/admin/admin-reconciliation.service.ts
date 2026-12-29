import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from 'prisma/prisma.service';
import {
  parsePaystackReport,
  type PaystackAmountUnit,
} from './paystack-report.parser';

function isIsoDate(value: string | undefined): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function lagosDateBoundary(date: string) {
  return new Date(`${date}T00:00:00+01:00`);
}

function lagosDateKey(value: Date) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Lagos',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(value);
}

@Injectable()
export class AdminReconciliationService {
  constructor(private readonly prisma: PrismaService) {}

  async reconcile(
    csvText: string,
    amountUnit: PaystackAmountUnit,
    from: string,
    to: string,
  ) {
    if (!isIsoDate(from) || !isIsoDate(to) || from > to) {
      throw new BadRequestException('Select a valid date range in Africa/Lagos time.');
    }

    const start = lagosDateBoundary(from);
    const end = new Date(lagosDateBoundary(to).getTime() + 24 * 60 * 60 * 1000);
    const reportRows = parsePaystackReport(csvText, amountUnit);
    if (reportRows.length > 10000) {
      throw new BadRequestException(
        'The report contains too many rows. Split it into smaller date ranges.',
      );
    }
    const orders = await this.prisma.commerceOrder.findMany({
      where: {
        OR: [
          { paymentStatus: { equals: 'paid', mode: 'insensitive' } },
          { paymentStatus: { equals: 'refunded', mode: 'insensitive' } },
        ],
        createdAt: { gte: start, lt: end },
      },
      select: {
        id: true,
        createdAt: true,
        paymentReference: true,
        total: true,
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: 10001,
    });
    if (orders.length > 10000) {
      throw new BadRequestException(
        'The selected date range contains too many paid orders. Narrow the date range.',
      );
    }

    const ordersByReference = new Map(
      orders
        .filter((order) => order.paymentReference)
        .map((order) => [order.paymentReference!, order]),
    );
    const seenReferences = new Set<string>();
    const matchedOrderIds = new Set<string>();
    const rows = reportRows.map((row) => {
      const reportDate = row.date ? new Date(row.date) : null;
      if (reportDate && Number.isNaN(reportDate.getTime())) {
        throw new BadRequestException(
          `CSV row ${row.rowNumber} has an invalid transaction date.`,
        );
      }
      const duplicate = seenReferences.has(row.reference);
      seenReferences.add(row.reference);
      const order = ordersByReference.get(row.reference);
      if (order && !duplicate) matchedOrderIds.add(order.id);

      return {
        ...row,
        date: reportDate ? lagosDateKey(reportDate) : null,
        duplicate,
        orderId: order?.id ?? null,
        platformAmount: order ? order.total * 100 : null,
        difference: order ? row.amount - order.total * 100 : null,
        result: duplicate
          ? 'duplicate'
          : !order
            ? 'paystack_only'
            : row.amount === order.total * 100
              ? 'matched'
              : 'amount_mismatch',
      };
    });
    const platformOnly = orders
      .filter(
        (order) =>
          !order.paymentReference || !matchedOrderIds.has(order.id),
      )
      .map((order) => ({
        orderId: order.id,
        reference: order.paymentReference,
        createdAt: order.createdAt,
        amount: order.total * 100,
      }));
    const expectedTotal = orders.reduce(
      (total, order) => total + order.total * 100,
      0,
    );
    const reportTotal = reportRows.reduce((total, row) => total + row.amount, 0);
    const dailyTotalsAvailable =
      rows.length > 0 && rows.every((row) => row.date !== null);
    const dailyByDate = new Map<
      string,
      { platformAmount: number; reportAmount: number; platformOrders: number; reportRows: number }
    >();
    if (dailyTotalsAvailable) {
      for (const order of orders) {
        const date = lagosDateKey(order.createdAt);
        const daily = dailyByDate.get(date) ?? {
          platformAmount: 0,
          reportAmount: 0,
          platformOrders: 0,
          reportRows: 0,
        };
        daily.platformAmount += order.total * 100;
        daily.platformOrders += 1;
        dailyByDate.set(date, daily);
      }
      for (const row of rows) {
        const date = row.date!;
        const daily = dailyByDate.get(date) ?? {
          platformAmount: 0,
          reportAmount: 0,
          platformOrders: 0,
          reportRows: 0,
        };
        daily.reportAmount += row.amount;
        daily.reportRows += 1;
        dailyByDate.set(date, daily);
      }
    }
    const dailyTotals = [...dailyByDate]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([date, totals]) => ({
        date,
        ...totals,
        difference: totals.reportAmount - totals.platformAmount,
        result:
          totals.reportAmount === totals.platformAmount
            ? 'matched'
            : totals.platformAmount === 0
              ? 'paystack_only'
              : totals.reportAmount === 0
                ? 'whazzonline_only'
                : 'amount_mismatch',
      }));

    return {
      assumptions: [
        `Amounts are interpreted as ${amountUnit === 'major' ? 'major currency units and converted to minor units' : 'minor currency units'}.`,
        'Rows are matched by exact transaction reference; only paid Whazzonline orders created within the selected Africa/Lagos date range are considered.',
        'CSV amount is compared with the order gross total. Fees are displayed separately and are not subtracted.',
        'Only common transaction-level CSV exports with reference and amount columns are supported; payout-level aggregate exports may not reconcile row by row.',
      ],
      dateRange: { from, to, timeZone: 'Africa/Lagos' },
      dailyTotalsAvailable,
      dailyTotals,
      unassignedReportDateRows: dailyTotalsAvailable
        ? 0
        : rows.filter((row) => row.date === null).length,
      expectedTotal,
      reportTotal,
      difference: reportTotal - expectedTotal,
      counts: {
        reportRows: rows.length,
        matched: rows.filter((row) => row.result === 'matched').length,
        amountMismatches: rows.filter((row) => row.result === 'amount_mismatch').length,
        paystackOnly: rows.filter((row) => row.result === 'paystack_only').length,
        duplicateReferences: rows.filter((row) => row.result === 'duplicate').length,
        whazzonlineOnly: platformOnly.length,
      },
      rows,
      platformOnly,
    };
  }
}
