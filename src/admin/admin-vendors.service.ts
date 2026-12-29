import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from 'prisma/prisma.service';
import type {
  AdminVendorActivityQueryDto,
  AdminVendorReviewDto,
  AdminVendorsQueryDto,
} from './admin-vendors.dto';

const vendorUserSelect = {
  id: true,
  firstName: true,
  lastName: true,
  email: true,
  phone: true,
  avatarUrl: true,
  countryCode: true,
  isActive: true,
  isVerified: true,
  createdAt: true,
} satisfies Prisma.UserSelect;

@Injectable()
export class AdminVendorsService {
  constructor(private readonly prisma: PrismaService) {}

  async analytics() {
    const now = new Date();
    const start = new Date(now);
    start.setUTCHours(0, 0, 0, 0);
    start.setUTCDate(start.getUTCDate() - 29);
    const [
      totalVendors,
      activeVendors,
      reviewGroups,
      recentProfiles,
      salesTrendRows,
      vendorSalesRows,
    ] = await Promise.all([
      this.prisma.vendorProfile.count(),
      this.prisma.vendorProfile.count({
        where: {
          reviewStatus: 'APPROVED',
          user: { is: { isActive: true } },
        },
      }),
      this.prisma.vendorProfile.groupBy({
        by: ['reviewStatus'],
        _count: { _all: true },
      }),
      this.prisma.vendorProfile.findMany({
        where: { createdAt: { gte: start } },
        select: { createdAt: true },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 10001,
      }),
      this.prisma.$queryRaw<
        Array<{ date: string; sales: bigint; units: bigint }>
      >(Prisma.sql`
        SELECT
          TO_CHAR(o."createdAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS "date",
          COALESCE(SUM(i."quantity"::bigint * i."unitPrice"::bigint), 0)::bigint AS "sales",
          COALESCE(SUM(i."quantity"), 0)::bigint AS "units"
        FROM "CommerceOrderItem" AS i
        INNER JOIN "CommerceOrder" AS o ON o."id" = i."orderId"
        WHERE LOWER(o."paymentStatus") = 'paid'
          AND o."createdAt" >= ${start}
        GROUP BY 1
        ORDER BY 1
      `),
      this.prisma.$queryRaw<
        Array<{
          vendorId: string;
          vendorName: string;
          paidUnits: bigint;
          paidOrders: bigint;
          paidSales: bigint;
          allPaidUnits: bigint;
          allPaidSales: bigint;
        }>
      >(Prisma.sql`
        WITH vendor_totals AS (
          SELECT
            i."vendorId",
            (ARRAY_AGG(i."vendorName" ORDER BY i."createdAt" DESC, i."id" DESC))[1] AS "vendorName",
            COALESCE(SUM(i."quantity"), 0)::bigint AS "paidUnits",
            COUNT(DISTINCT i."orderId")::bigint AS "paidOrders",
            COALESCE(SUM(i."quantity"::bigint * i."unitPrice"::bigint), 0)::bigint AS "paidSales"
          FROM "CommerceOrderItem" AS i
          INNER JOIN "CommerceOrder" AS o ON o."id" = i."orderId"
          WHERE LOWER(o."paymentStatus") = 'paid'
          GROUP BY i."vendorId"
        )
        SELECT
          "vendorId",
          "vendorName",
          "paidUnits",
          "paidOrders",
          "paidSales",
          SUM("paidUnits") OVER () AS "allPaidUnits",
          SUM("paidSales") OVER () AS "allPaidSales"
        FROM vendor_totals
        ORDER BY "paidSales" DESC
        LIMIT 5
      `),
    ]);

    const statusCounts: Record<string, number> = {};
    for (const row of reviewGroups) {
      statusCounts[row.reviewStatus] = row._count._all;
    }
    const signupByDate = new Map<string, number>();
    const salesByDate = new Map<string, { sales: number; units: number }>();
    for (let offset = 0; offset < 30; offset += 1) {
      const date = new Date(start);
      date.setUTCDate(date.getUTCDate() + offset);
      const key = date.toISOString().slice(0, 10);
      signupByDate.set(key, 0);
      salesByDate.set(key, { sales: 0, units: 0 });
    }
    for (const profile of recentProfiles.slice(0, 10000)) {
      const key = profile.createdAt.toISOString().slice(0, 10);
      signupByDate.set(key, (signupByDate.get(key) ?? 0) + 1);
    }

    for (const row of salesTrendRows) {
      salesByDate.set(row.date, {
        sales: Number(row.sales),
        units: Number(row.units),
      });
    }
    const allPaidUnits = Number(vendorSalesRows[0]?.allPaidUnits ?? 0);
    const allPaidSales = Number(vendorSalesRows[0]?.allPaidSales ?? 0);

    return {
      totalVendors,
      activeVendors,
      statusCounts,
      signupTrend: [...signupByDate].map(([date, count]) => ({ date, count })),
      salesTrend: [...salesByDate].map(([date, values]) => ({ date, ...values })),
      paidUnits: allPaidUnits,
      paidSales: allPaidSales,
      topVendors: vendorSalesRows.map((vendor) => ({
        vendorId: vendor.vendorId,
        vendorName: vendor.vendorName,
        paidUnits: Number(vendor.paidUnits),
        paidOrders: Number(vendor.paidOrders),
        paidSales: Number(vendor.paidSales),
      })),
      dataTruncated: recentProfiles.length > 10000,
    };
  }

  async list(query: AdminVendorsQueryDto) {
    const conditions: Prisma.VendorProfileWhereInput[] = [];
    if (query.status) conditions.push({ reviewStatus: query.status });
    if (query.search?.trim()) {
      const search = query.search.trim();
      conditions.push({
        OR: [
          { storeName: { contains: search, mode: 'insensitive' } },
          { city: { contains: search, mode: 'insensitive' } },
          { state: { contains: search, mode: 'insensitive' } },
          {
            user: {
              is: {
                OR: [
                  { firstName: { contains: search, mode: 'insensitive' } },
                  { lastName: { contains: search, mode: 'insensitive' } },
                  { email: { contains: search, mode: 'insensitive' } },
                ],
              },
            },
          },
        ],
      });
    }

    const where: Prisma.VendorProfileWhereInput = { AND: conditions };
    const [vendors, total] = await this.prisma.$transaction([
      this.prisma.vendorProfile.findMany({
        where,
        include: {
          user: { select: vendorUserSelect },
          _count: { select: { products: true } },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.vendorProfile.count({ where }),
    ]);

    const orderCountRows = vendors.length
      ? await this.prisma.$queryRaw<
          Array<{ vendorId: string; orderCount: bigint }>
        >(Prisma.sql`
          SELECT i."vendorId" AS "vendorId", COUNT(DISTINCT i."orderId")::bigint AS "orderCount"
          FROM "CommerceOrderItem" AS i
          WHERE i."vendorId" IN (${Prisma.join(vendors.map((vendor) => vendor.userId))})
          GROUP BY i."vendorId"
        `)
      : [];
    const orderCounts = new Map(
      orderCountRows.map((row) => [row.vendorId, Number(row.orderCount)]),
    );

    return {
      vendors: vendors.map((vendor) => ({
        id: vendor.id,
        userId: vendor.userId,
        storeName: vendor.storeName,
        category: vendor.category,
        subCategory: vendor.subCategory,
        city: vendor.city,
        state: vendor.state,
        reviewStatus: vendor.reviewStatus,
        setupCompleted: vendor.setupCompleted,
        createdAt: vendor.createdAt,
        productCount: vendor._count.products,
        orderCount: orderCounts.get(vendor.userId) ?? 0,
        user: vendor.user,
      })),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  async profile(userId: string) {
    const vendor = await this.prisma.vendorProfile.findUnique({
      where: { userId },
      include: {
        user: { select: vendorUserSelect },
        products: { select: { status: true } },
      },
    });
    if (!vendor) throw new NotFoundException('Vendor not found.');

    const orders = await this.vendorOrders(userId, 10000);
    const paidOrders = orders.orders.filter(
      (order) => order.paymentStatus.toLowerCase() === 'paid',
    );
    const productsByStatus = new Map<string, number>();
    for (const product of vendor.products) {
      productsByStatus.set(
        product.status,
        (productsByStatus.get(product.status) ?? 0) + 1,
      );
    }

    return {
      ...vendor,
      productCount: vendor.products.length,
      orderCount: orders.total,
      metrics: {
        totalOrders: orders.total,
        paidOrders: paidOrders.length,
        grossSales: paidOrders.reduce((sum, order) => sum + order.vendorTotal, 0),
        productCount: vendor.products.length,
        productsByStatus: Object.fromEntries(productsByStatus),
        orderMetricsTruncated: orders.truncated,
      },
    };
  }

  async activity(userId: string, query: AdminVendorActivityQueryDto) {
    const vendor = await this.prisma.vendorProfile.findUnique({
      where: { userId },
      select: { id: true, createdAt: true },
    });
    if (!vendor) throw new NotFoundException('Vendor not found.');

    const since = query.days
      ? new Date(Date.now() - query.days * 24 * 60 * 60 * 1000)
      : undefined;
    const [orders, products, auditEvents] = await Promise.all([
      this.prisma.commerceOrder.findMany({
        where: {
          items: { some: { vendorId: userId } },
          ...(since ? { createdAt: { gte: since } } : {}),
        },
        select: {
          id: true,
          createdAt: true,
          status: true,
          paymentStatus: true,
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 101,
      }),
      this.prisma.product.findMany({
        where: {
          vendorProfileId: vendor.id,
          ...(since
            ? {
                OR: [
                  { createdAt: { gte: since } },
                  { updatedAt: { gte: since } },
                ],
              }
            : {}),
        },
        select: {
          id: true,
          name: true,
          status: true,
          createdAt: true,
          updatedAt: true,
        },
        orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
        take: 101,
      }),
      this.prisma.adminAuditEvent.findMany({
        where: {
          entityType: 'VENDOR',
          entityId: vendor.id,
          ...(since ? { createdAt: { gte: since } } : {}),
        },
        include: {
          actor: {
            select: { id: true, firstName: true, lastName: true, email: true },
          },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 101,
      }),
    ]);

    const events: Array<{
      id: string;
      kind: string;
      createdAt: Date;
      summary: string;
      actor?: {
        id: string;
        firstName: string | null;
        lastName: string | null;
        email: string | null;
      };
      details?: string;
    }> = [];
    if (!since || vendor.createdAt >= since) {
      events.push({
        id: `vendor-created-${vendor.id}`,
        kind: 'BUSINESS_PROFILE',
        createdAt: vendor.createdAt,
        summary: 'Business profile created',
      });
    }
    for (const order of orders) {
      events.push({
        id: `vendor-order-${order.id}`,
        kind: 'ORDER',
        createdAt: order.createdAt,
        summary: `Order ${order.id}: ${order.status} (${order.paymentStatus})`,
      });
    }
    for (const product of products) {
      if (!since || product.createdAt >= since) {
        events.push({
          id: `vendor-product-created-${product.id}`,
          kind: 'PRODUCT',
          createdAt: product.createdAt,
          summary: `Product added: ${product.name} (${product.status})`,
        });
      }
      if (
        product.updatedAt > product.createdAt &&
        (!since || product.updatedAt >= since)
      ) {
        events.push({
          id: `vendor-product-updated-${product.id}`,
          kind: 'PRODUCT',
          createdAt: product.updatedAt,
          summary: `Product updated: ${product.name} (${product.status})`,
        });
      }
    }
    for (const event of auditEvents) {
      events.push({
        id: `vendor-audit-${event.id}`,
        kind: 'ADMIN_ACTION',
        createdAt: event.createdAt,
        summary: event.action.replace(/_/g, ' '),
        actor: event.actor,
        details: event.reason ?? undefined,
      });
    }

    events.sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime());
    return {
      events: events.slice(0, 100),
      total: events.length,
      truncated:
        events.length > 100 ||
        orders.length > 100 ||
        products.length > 100 ||
        auditEvents.length > 100,
      sessionTrackingAvailable: false,
    };
  }

  async products(userId: string) {
    const vendor = await this.requireVendor(userId);
    return this.prisma.product.findMany({
      where: { vendorProfileId: vendor.id },
      select: {
        id: true,
        createdAt: true,
        updatedAt: true,
        name: true,
        category: true,
        mainCategory: true,
        brand: true,
        unitPrice: true,
        quantity: true,
        status: true,
        imageUrls: true,
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 200,
    });
  }

  async orders(userId: string) {
    await this.requireVendor(userId);
    return this.vendorOrders(userId, 100);
  }

  async referrals(userId: string) {
    await this.requireVendor(userId);
    const referrals = await this.prisma.referral.findMany({
      where: { referrerUserId: userId },
      select: {
        id: true,
        createdAt: true,
        refereeName: true,
        status: true,
        qualifiedAt: true,
        completedAt: true,
        flagReason: true,
        referee: {
          select: { id: true, firstName: true, lastName: true, email: true },
        },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 200,
    });
    const counts: Record<string, number> = {};
    for (const referral of referrals) {
      counts[referral.status] = (counts[referral.status] ?? 0) + 1;
    }
    return { referrals, counts, truncated: referrals.length === 200 };
  }

  async reports(userId: string) {
    await this.requireVendor(userId);
    const result = await this.vendorOrders(userId, 10000);
    const daily = new Map<string, { orders: number; sales: number }>();
    const start = new Date();
    start.setUTCHours(0, 0, 0, 0);
    start.setUTCDate(start.getUTCDate() - 29);
    for (let offset = 0; offset < 30; offset += 1) {
      const date = new Date(start);
      date.setUTCDate(date.getUTCDate() + offset);
      daily.set(date.toISOString().slice(0, 10), { orders: 0, sales: 0 });
    }
    for (const order of result.orders) {
      if (order.paymentStatus.toLowerCase() !== 'paid') continue;
      const date = daily.get(order.createdAt.toISOString().slice(0, 10));
      if (!date) continue;
      date.orders += 1;
      date.sales += order.vendorTotal;
    }
    return {
      totalOrders: result.total,
      paidOrders: result.orders.filter(
        (order) => order.paymentStatus.toLowerCase() === 'paid',
      ).length,
      grossSales: result.orders.reduce(
        (sum, order) =>
          sum + (order.paymentStatus.toLowerCase() === 'paid' ? order.vendorTotal : 0),
        0,
      ),
      trend: [...daily].map(([date, values]) => ({ date, ...values })),
      truncated: result.truncated,
    };
  }

  async updateReview(
    actorUserId: string,
    userId: string,
    dto: AdminVendorReviewDto,
  ) {
    const vendor = await this.requireVendor(userId);
    const reason = dto.reason?.trim();
    if (dto.status === 'REJECTED' && (!reason || reason.length < 3)) {
      throw new BadRequestException('Provide a reason of at least 3 characters.');
    }
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.vendorProfile.update({
        where: { userId },
        data: { reviewStatus: dto.status },
      });
      await tx.adminAuditEvent.create({
        data: {
          actorUserId,
          action: `VENDOR_REVIEW_${dto.status}`,
          entityType: 'VENDOR',
          entityId: vendor.id,
          reason: reason ?? null,
          beforeData: { reviewStatus: vendor.reviewStatus },
          afterData: { reviewStatus: updated.reviewStatus },
        },
      });
      return { userId, reviewStatus: updated.reviewStatus };
    });
  }

  private async requireVendor(userId: string) {
    const vendor = await this.prisma.vendorProfile.findUnique({
      where: { userId },
      select: { id: true, reviewStatus: true },
    });
    if (!vendor) throw new NotFoundException('Vendor not found.');
    return vendor;
  }

  private async vendorOrders(userId: string, take: number) {
    const where = { items: { some: { vendorId: userId } } };
    const [rows, total] = await Promise.all([
      this.prisma.commerceOrder.findMany({
        where,
        select: {
          id: true,
          createdAt: true,
          status: true,
          paymentStatus: true,
          paymentMethod: true,
          user: {
            select: { id: true, firstName: true, lastName: true, email: true },
          },
          items: {
            where: { vendorId: userId },
            select: { id: true, name: true, quantity: true, unitPrice: true },
          },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take,
      }),
      this.prisma.commerceOrder.count({ where }),
    ]);
    return {
      orders: rows.map((order) => ({
        ...order,
        vendorTotal: order.items.reduce(
          (sum, item) => sum + item.unitPrice * item.quantity,
          0,
        ),
      })),
      total,
      truncated: total > take,
    };
  }
}
