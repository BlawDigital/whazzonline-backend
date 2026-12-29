import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from 'prisma/prisma.service';
import { resolveAdminDateRange } from './admin-date-range';
import type { AdminDateRangeDto } from './admin-date-range.dto';

@Injectable()
export class AdminAnalyticsService {
  constructor(private readonly prisma: PrismaService) {}

  async users(query: AdminDateRangeDto = {}) {
    const range = resolveAdminDateRange(query, 30);
    const last30Days = range.explicit
      ? resolveAdminDateRange({}, 30)
      : range;
    const createdAtRange = {
      gte: range.start,
      lt: range.endExclusive,
    };

    const [
      totalUsers,
      activeUsers,
      buyers,
      vendors,
      newUsersCount,
      newUsers,
      paidUserCounts,
    ] =
      await Promise.all([
        this.prisma.user.count({ where: { role: { not: 'ADMIN' } } }),
        this.prisma.user.count({
          where: { role: { not: 'ADMIN' }, isActive: true },
        }),
        this.prisma.user.count({
          where: {
            OR: [
              { registrationType: 'BUYER' },
              { registrationType: null, role: 'CUSTOMER' },
            ],
          },
        }),
        this.prisma.user.count({
          where: {
            OR: [
              { registrationType: 'SELLER' },
              { registrationType: 'BUSINESS' },
              { role: { in: ['VENDOR', 'BUSINESS'] } },
            ],
          },
        }),
        this.prisma.user.count({
          where: { role: { not: 'ADMIN' }, createdAt: createdAtRange },
        }),
        this.prisma.user.findMany({
          where: { role: { not: 'ADMIN' }, createdAt: createdAtRange },
          select: { createdAt: true },
          orderBy: { createdAt: 'asc' },
          take: 10001,
        }),
        this.prisma.commerceOrder.groupBy({
          by: ['userId'],
          where: { userId: { not: null }, paymentStatus: 'paid' },
          _count: { _all: true },
        }),
      ]);

    const newUsersLast30Days = range.explicit
      ? await this.prisma.user.count({
          where: {
            role: { not: 'ADMIN' },
            createdAt: {
              gte: last30Days.start,
              lt: last30Days.endExclusive,
            },
          },
        })
      : newUsersCount;

    const trend = new Map<string, number>();
    for (let offset = 0; offset < range.dayCount; offset += 1) {
      const day = new Date(range.start);
      day.setUTCDate(day.getUTCDate() + offset);
      trend.set(day.toISOString().slice(0, 10), 0);
    }
    for (const user of newUsers.slice(0, 10000)) {
      const day = user.createdAt.toISOString().slice(0, 10);
      trend.set(day, (trend.get(day) ?? 0) + 1);
    }

    const purchasers = paidUserCounts.length;
    const returningUsers = paidUserCounts.filter(
      (row) => row._count._all > 1,
    ).length;

    return {
      totalUsers,
      activeUsers,
      buyers,
      vendors,
      newUsersLast30Days,
      newUsersInRange: newUsersCount,
      signupTrend: [...trend].map(([date, count]) => ({ date, count })),
      returningPurchasers: returningUsers,
      purchaserRepeatRate:
        purchasers === 0
          ? 0
          : Math.round((returningUsers / purchasers) * 10000) / 100,
      dataCoverage: {
        loginActivity: false,
        deviceAndLocationHistory: false,
        retention: false,
        signupTrendTruncated: newUsers.length > 10000,
      },
    };
  }

  async purchasers(query: AdminDateRangeDto = {}) {
    const range = resolveAdminDateRange(query, 30);
    const rangeWhere = range.explicit
      ? { createdAt: { gte: range.start, lt: range.endExclusive } }
      : {};
    const buyerWhere = {
      OR: [
        { registrationType: 'BUYER' as const },
        { registrationType: null, role: 'CUSTOMER' as const },
      ],
    };
    const [buyerCount, activeBuyers, orderedPurchasers, paidPurchasers, paidOrders, paidRevenue, paidOrderTrend] =
      await Promise.all([
        this.prisma.user.count({ where: buyerWhere }),
        this.prisma.user.count({ where: { ...buyerWhere, isActive: true } }),
        this.prisma.commerceOrder.groupBy({
          by: ['userId'],
          where: {
            ...rangeWhere,
            userId: { not: null },
            user: { is: buyerWhere },
          },
          _count: { _all: true },
        }),
        this.prisma.commerceOrder.groupBy({
          by: ['userId'],
          where: {
            ...rangeWhere,
            userId: { not: null },
            paymentStatus: 'paid',
            user: { is: buyerWhere },
          },
          _count: { _all: true },
        }),
        this.prisma.commerceOrder.count({
          where: {
            ...rangeWhere,
            paymentStatus: 'paid',
            user: { is: buyerWhere },
          },
        }),
        this.prisma.commerceOrder.aggregate({
          where: {
            ...rangeWhere,
            paymentStatus: 'paid',
            user: { is: buyerWhere },
          },
          _sum: { total: true },
        }),
        this.prisma.$queryRaw<
          Array<{ date: string; orders: bigint; sales: bigint }>
        >(Prisma.sql`
          SELECT
            TO_CHAR(o."createdAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS "date",
            COUNT(*)::bigint AS "orders",
            COALESCE(SUM(o."total"), 0)::bigint AS "sales"
          FROM "CommerceOrder" AS o
          INNER JOIN "User" AS u ON u."id" = o."userId"
          WHERE o."paymentStatus" = 'paid'
            AND o."createdAt" >= ${range.start}
            AND o."createdAt" < ${range.endExclusive}
            AND (
              u."registrationType" = 'BUYER'
              OR (u."registrationType" IS NULL AND u."role" = 'CUSTOMER')
            )
          GROUP BY 1
          ORDER BY 1
        `),
      ]);
    const repeatPurchasers = paidPurchasers.filter(
      (row) => row._count._all > 1,
    ).length;
    const trend = new Map<string, { orders: number; sales: number }>();
    for (let offset = 0; offset < range.dayCount; offset += 1) {
      const day = new Date(range.start);
      day.setUTCDate(day.getUTCDate() + offset);
      trend.set(day.toISOString().slice(0, 10), { orders: 0, sales: 0 });
    }
    for (const row of paidOrderTrend) {
      trend.set(row.date, { orders: Number(row.orders), sales: Number(row.sales) });
    }

    return {
      totalBuyers: buyerCount,
      uniquePurchasers: paidPurchasers.length,
      paidOrders,
      grossMerchandiseValue: paidRevenue._sum.total ?? 0,
      repeatPurchasers,
      repeatPurchaseRate:
        paidPurchasers.length === 0
          ? 0
          : Math.round((repeatPurchasers / paidPurchasers.length) * 10000) /
            100,
      funnel: {
        activeUsers: activeBuyers,
        viewedProduct: null,
        addedToCart: null,
        ordered: orderedPurchasers.length,
        paid: paidPurchasers.length,
      },
      purchaseTrend: [...trend].map(([date, values]) => ({ date, ...values })),
      dataCoverage: {
        productViews: false,
        cartEvents: false,
        refundAmounts: false,
      },
    };
  }
}
