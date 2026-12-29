import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from 'prisma/prisma.service';
import type {
  AdminTransactionReviewDto,
  AdminTransactionsQueryDto,
  CreateDeliveryPartnerDto,
  ReassignDeliveryDto,
  ReviewDeliveryPartnerDto,
} from './admin-operations.dto';
import { resolveAdminDateRange } from './admin-date-range';
import type { AdminDateRangeDto } from './admin-date-range.dto';

function jsonObject(value: Prisma.JsonValue): Prisma.JsonObject {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    return value;
  }
  return {};
}

function lagosDateKey(value: Date) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Lagos',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(value);
}

function isCancelled(value: string) {
  return value.toLowerCase().includes('cancel');
}

function hasAssignedRider(rider: Prisma.JsonObject) {
  return ['id', 'name', 'phone'].some(
    (key) => typeof rider[key] === 'string' && rider[key].trim().length > 0,
  );
}

function elapsedMinutes(start: Date, end: Date) {
  return Math.max(0, Math.floor((end.getTime() - start.getTime()) / 60000));
}

function isStuckDelivery(status: string, ageMs: number, hasRider: boolean) {
  const terminal = ['delivered', 'completed', 'cancelled', 'canceled'].includes(
    status.toLowerCase(),
  );
  return (
    !terminal &&
    (ageMs > 2 * 60 * 60 * 1000 ||
      (!hasRider && ageMs > 30 * 60 * 1000))
  );
}

function deliveryStatusWhere(status?: string): Prisma.DeliveryRequestWhereInput {
  const normalized = status?.toLowerCase().replace(/[-\s]/g, '_');
  if (normalized === 'picked_up') {
    return {
      status: { in: ['picked-up', 'picked_up'], mode: 'insensitive' },
    };
  }
  if (normalized === 'out_for_delivery' || normalized === 'on_the_way') {
    return {
      status: {
        in: ['out_for_delivery', 'on_the_way', 'on-the-way'],
        mode: 'insensitive',
      },
    };
  }
  return status
    ? { status: { equals: status, mode: 'insensitive' } }
    : {};
}

@Injectable()
export class AdminOperationsService {
  constructor(private readonly prisma: PrismaService) {}

  async financeSummary(query: AdminDateRangeDto = {}) {
    const range = resolveAdminDateRange(query, 30);
    const now = new Date();
    const todayKey = lagosDateKey(now);
    const todayStart = new Date(`${todayKey}T00:00:00+01:00`);
    const trendStart = new Date(todayStart.getTime() - 29 * 24 * 60 * 60 * 1000);
    const monthStart = new Date(`${todayKey.slice(0, 7)}-01T00:00:00+01:00`);
    const paidWhere: Prisma.CommerceOrderWhereInput = {
      OR: [
        { paymentStatus: { equals: 'paid', mode: 'insensitive' } },
        { paymentStatus: { equals: 'refunded', mode: 'insensitive' } },
      ],
    };
    const refundsWhere: Prisma.CommerceOrderWhereInput = {
      OR: [
        { paymentStatus: { equals: 'refunded', mode: 'insensitive' } },
        {
          AND: [
            { status: { contains: 'cancel', mode: 'insensitive' } },
            paidWhere,
          ],
        },
      ],
    };
    const rangeWhere: Prisma.CommerceOrderWhereInput = range.explicit
      ? { createdAt: { gte: range.start, lt: range.endExclusive } }
      : {};
    const paidInRange: Prisma.CommerceOrderWhereInput = {
      ...paidWhere,
      ...rangeWhere,
    };
    const refundsInRange: Prisma.CommerceOrderWhereInput = {
      ...refundsWhere,
      ...rangeWhere,
    };
    const [
      statusGroups,
      methodGroups,
      total,
      paid,
      gross,
      refunds,
      failed,
      newThisMonth,
      paidThisMonth,
      grossThisMonth,
      refundsThisMonth,
      trendOrders,
    ] = await Promise.all([
        this.prisma.commerceOrder.groupBy({
          by: ['paymentStatus', 'status'],
          ...(range.explicit ? { where: rangeWhere } : {}),
          _count: { _all: true },
        }),
        this.prisma.commerceOrder.groupBy({
          by: ['paymentMethod', 'paymentStatus'],
          ...(range.explicit ? { where: rangeWhere } : {}),
          _count: { _all: true },
        }),
        range.explicit
          ? this.prisma.commerceOrder.count({ where: rangeWhere })
          : this.prisma.commerceOrder.count(),
        this.prisma.commerceOrder.count({ where: paidInRange }),
        this.prisma.commerceOrder.aggregate({
          where: paidInRange,
          _sum: { total: true },
        }),
        this.prisma.commerceOrder.aggregate({
          where: refundsInRange,
          _sum: { total: true },
        }),
        this.prisma.commerceOrder.count({
          where: {
            paymentStatus: { equals: 'failed', mode: 'insensitive' },
            ...rangeWhere,
          },
        }),
        this.prisma.commerceOrder.count({
          where: { createdAt: { gte: monthStart } },
        }),
        this.prisma.commerceOrder.count({
          where: { ...paidWhere, createdAt: { gte: monthStart } },
        }),
        this.prisma.commerceOrder.aggregate({
          where: { ...paidWhere, createdAt: { gte: monthStart } },
          _sum: { total: true },
        }),
        this.prisma.commerceOrder.aggregate({
          where: { ...refundsWhere, createdAt: { gte: monthStart } },
          _sum: { total: true },
        }),
        this.prisma.commerceOrder.findMany({
          where: range.explicit
            ? rangeWhere
            : { createdAt: { gte: trendStart } },
          select: {
            createdAt: true,
            status: true,
            paymentStatus: true,
            total: true,
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: 10001,
        }),
      ]);

    const grossMerchandiseValue = gross._sum.total ?? 0;
    const recordedRefundsAndCancellations = refunds._sum?.total ?? 0;
    const netRevenue = Math.max(
      0,
      grossMerchandiseValue - recordedRefundsAndCancellations,
    );
    const paymentMethods = new Map<
      string,
      { attempts: number; successful: number; failed: number }
    >();
    for (const row of methodGroups) {
      const method = row.paymentMethod || 'Unknown';
      const item = paymentMethods.get(method) ?? {
        attempts: 0,
        successful: 0,
        failed: 0,
      };
      item.attempts += row._count._all;
      if (['paid', 'refunded'].includes(row.paymentStatus.toLowerCase())) {
        item.successful += row._count._all;
      }
      if (row.paymentStatus.toLowerCase() === 'failed') {
        item.failed += row._count._all;
      }
      paymentMethods.set(method, item);
    }

    const statusCounts: Record<string, number> = {
      PENDING: 0,
      PAID: 0,
      FAILED: 0,
      REFUNDED: 0,
      CANCELLED: 0,
      OTHER: 0,
    };
    const orderStatusCounts: Record<string, number> = {};
    for (const row of statusGroups) {
      const paymentStatus = row.paymentStatus.toLowerCase();
      const orderStatus = row.status.toLowerCase();
      const bucket = paymentStatus.includes('refund')
        ? 'REFUNDED'
        : isCancelled(orderStatus) || paymentStatus.includes('cancel')
          ? 'CANCELLED'
          : paymentStatus === 'paid'
            ? 'PAID'
            : paymentStatus === 'failed'
              ? 'FAILED'
              : paymentStatus === 'pending'
                ? 'PENDING'
                : 'OTHER';
      statusCounts[bucket] += row._count._all;
      const normalizedOrderStatus = row.status.toUpperCase();
      orderStatusCounts[normalizedOrderStatus] =
        (orderStatusCounts[normalizedOrderStatus] ?? 0) + row._count._all;
    }

    const revenueByDate = new Map<
      string,
      { transactions: number; paidOrders: number; gmv: number; netRevenue: number }
    >();
    const trendDays = range.explicit ? range.dayCount : 30;
    const trendStartDate = range.explicit ? range.start : trendStart;
    for (let offset = 0; offset < trendDays; offset += 1) {
      const key = lagosDateKey(
        new Date(trendStartDate.getTime() + offset * 24 * 60 * 60 * 1000),
      );
      revenueByDate.set(key, {
        transactions: 0,
        paidOrders: 0,
        gmv: 0,
        netRevenue: 0,
      });
    }
    for (const order of trendOrders.slice(0, 10000)) {
      const day = revenueByDate.get(lagosDateKey(order.createdAt));
      if (!day) continue;
      day.transactions += 1;
      const paymentStatus = order.paymentStatus.toLowerCase();
      if (paymentStatus === 'paid' || paymentStatus === 'refunded') {
        day.paidOrders += 1;
        day.gmv += order.total;
        if (
          !isCancelled(order.status) &&
          paymentStatus !== 'refunded'
        ) {
          day.netRevenue += order.total;
        }
      }
    }
    const grossMerchandiseValueThisMonth = grossThisMonth._sum.total ?? 0;
    const netRevenueThisMonth = Math.max(
      0,
      grossMerchandiseValueThisMonth - (refundsThisMonth._sum.total ?? 0),
    );

    return {
      transactionCount: total,
      statusCounts,
      orderStatusCounts,
      paidOrders: paid,
      grossMerchandiseValue,
      recordedRefundsAndCancellations,
      netRevenue,
      averageOrderValue: paid ? Math.round(netRevenue / paid) : 0,
      failedPaymentRate: total ? Math.round((failed / total) * 10000) / 100 : 0,
      newTransactionsThisMonth: newThisMonth,
      paidOrdersThisMonth: paidThisMonth,
      grossMerchandiseValueThisMonth,
      netRevenueThisMonth,
      revenueTrend: [...revenueByDate].map(([date, values]) => ({
        date,
        ...values,
      })),
      revenueTrendTruncated: trendOrders.length > 10000,
      paymentMethods: [...paymentMethods].map(([method, values]) => ({
        method,
        ...values,
        successRate: values.attempts
          ? Math.round((values.successful / values.attempts) * 10000) / 100
          : 0,
      })),
      dataCoverage: {
        failureReasons: false,
        retryStatus: false,
        refundApprover: false,
        refundAmounts: false,
        paymentProof: false,
      },
    };
  }

  async listTransactions(query: AdminTransactionsQueryDto) {
    if (
      query.from &&
      query.to &&
      new Date(query.from) > new Date(query.to)
    ) {
      throw new BadRequestException('The start date must be before the end date.');
    }
    if (
      query.minAmount !== undefined &&
      query.maxAmount !== undefined &&
      query.minAmount > query.maxAmount
    ) {
      throw new BadRequestException(
        'Minimum amount cannot exceed maximum amount.',
      );
    }

    const conditions: Prisma.CommerceOrderWhereInput[] = [];
    if (query.status?.toLowerCase() === 'cancelled') {
      conditions.push({
        OR: [
          { paymentStatus: { contains: 'cancel', mode: 'insensitive' } },
          { status: { contains: 'cancel', mode: 'insensitive' } },
        ],
      });
    } else if (query.status) {
      conditions.push({
        paymentStatus: { equals: query.status, mode: 'insensitive' },
      });
    }
    if (query.from || query.to) {
      const dateOnly = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value);
      const startDate = query.from
        ? dateOnly(query.from)
          ? new Date(`${query.from}T00:00:00+01:00`)
          : new Date(query.from)
        : undefined;
      const toDate = query.to
        ? dateOnly(query.to)
          ? new Date(
              new Date(`${query.to}T00:00:00+01:00`).getTime() +
                24 * 60 * 60 * 1000,
            )
          : new Date(query.to)
        : undefined;
      conditions.push({
        createdAt: {
          ...(startDate ? { gte: startDate } : {}),
          ...(toDate
            ? dateOnly(query.to!)
              ? { lt: toDate }
              : { lte: toDate }
            : {}),
        },
      });
    }
    if (query.minAmount !== undefined || query.maxAmount !== undefined) {
      conditions.push({
        total: {
          ...(query.minAmount !== undefined ? { gte: query.minAmount } : {}),
          ...(query.maxAmount !== undefined ? { lte: query.maxAmount } : {}),
        },
      });
    }
    if (query.search?.trim()) {
      const search = query.search.trim();
      conditions.push({
        OR: [
          { id: { contains: search, mode: 'insensitive' } },
          { paymentReference: { contains: search, mode: 'insensitive' } },
          { user: { is: { firstName: { contains: search, mode: 'insensitive' } } } },
          { user: { is: { lastName: { contains: search, mode: 'insensitive' } } } },
          { user: { is: { email: { contains: search, mode: 'insensitive' } } } },
          { items: { some: { vendorName: { contains: search, mode: 'insensitive' } } } },
        ],
      });
    }
    const where: Prisma.CommerceOrderWhereInput = { AND: conditions };
    const [transactions, total] = await this.prisma.$transaction([
      this.prisma.commerceOrder.findMany({
        where,
        select: {
          id: true,
          createdAt: true,
          status: true,
          paymentStatus: true,
          paymentMethod: true,
          paymentReference: true,
          subtotal: true,
          deliveryFee: true,
          serviceFee: true,
          total: true,
          user: {
            select: { id: true, firstName: true, lastName: true, email: true },
          },
          items: {
            select: {
              id: true,
              name: true,
              quantity: true,
              unitPrice: true,
              vendorId: true,
              vendorName: true,
            },
          },
          fulfillments: {
            select: {
              id: true,
              status: true,
              updatedAt: true,
              deliveryRequest: {
                select: {
                  id: true,
                  status: true,
                  provider: true,
                  serviceLevel: true,
                  trackingCode: true,
                  updatedAt: true,
                },
              },
            },
          },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.commerceOrder.count({ where }),
    ]);
    const reviews = transactions.length
      ? await this.prisma.adminTransactionReview.findMany({
          where: { orderId: { in: transactions.map(({ id }) => id) } },
        })
      : [];
    const reviewByOrder = new Map(reviews.map((review) => [review.orderId, review]));

    return {
      transactions: transactions.map((transaction) => ({
        ...transaction,
        review: reviewByOrder.get(transaction.id) ?? null,
      })),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  async listRefundRequests() {
    return this.prisma.returnRequest.findMany({
      select: {
        id: true,
        createdAt: true,
        reason: true,
        description: true,
        status: true,
        order: {
          select: {
            id: true,
            total: true,
            user: {
              select: { id: true, firstName: true, lastName: true, email: true },
            },
            items: { select: { vendorName: true, unitPrice: true, quantity: true } },
          },
        },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 200,
    });
  }

  async flagTransaction(
    actorUserId: string,
    orderId: string,
    dto: AdminTransactionReviewDto,
  ) {
    const reason = dto.reason.trim();
    if (reason.length < 3) {
      throw new BadRequestException('Provide a review reason of at least 3 characters.');
    }
    const order = await this.prisma.commerceOrder.findUnique({
      where: { id: orderId },
      select: { id: true, status: true, paymentStatus: true },
    });
    if (!order) throw new NotFoundException('Transaction not found.');

    return this.prisma.$transaction(async (tx) => {
      const review = await tx.adminTransactionReview.upsert({
        where: { orderId },
        create: { orderId, reason, flaggedByUserId: actorUserId },
        update: {
          reason,
          flaggedByUserId: actorUserId,
          flaggedAt: new Date(),
          resolvedAt: null,
          resolvedByUserId: null,
        },
      });
      await tx.adminAuditEvent.create({
        data: {
          actorUserId,
          action: 'TRANSACTION_FLAGGED',
          entityType: 'TRANSACTION',
          entityId: orderId,
          reason,
          beforeData: { status: order.status, paymentStatus: order.paymentStatus },
          afterData: { reviewStatus: 'OPEN' },
        },
      });
      return review;
    });
  }

  async listDeliveries(status?: string, skip = 0, take = 500) {
    const requests = await this.prisma.deliveryRequest.findMany({
      where: deliveryStatusWhere(status),
      select: {
        id: true,
        provider: true,
        serviceLevel: true,
        status: true,
        fee: true,
        etaMinutes: true,
        trackingCode: true,
        rider: true,
        createdAt: true,
        updatedAt: true,
        fulfillment: {
          select: {
            status: true,
            updatedAt: true,
            order: {
              select: {
                id: true,
                status: true,
                deliveryAddress: true,
                user: {
                  select: { id: true, firstName: true, lastName: true, phone: true },
                },
                items: { select: { name: true, vendorName: true, vendorId: true } },
              },
            },
          },
        },
      },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      skip,
      take,
    });
    const now = Date.now();

    return requests.map((request) => {
      const rider = jsonObject(request.rider);
      const hasRider = hasAssignedRider(rider);
      const ageMs = now - request.updatedAt.getTime();
      return {
        ...request,
        rider,
        minutesInStatus: Math.max(0, Math.floor(ageMs / 60000)),
        unassigned: !hasRider,
        stuck: isStuckDelivery(request.status, ageMs, hasRider),
      };
    });
  }

  async exportDeliveries(status?: string) {
    const pageSize = 100;
    const deliveries = await this.listDeliveries(status, 0, pageSize);
    if (deliveries.length < pageSize) return deliveries;
    for (let skip = pageSize; ; skip += pageSize) {
      const page = await this.listDeliveries(status, skip, pageSize);
      deliveries.push(...page);
      if (page.length < pageSize) return deliveries;
    }
  }

  async deliveryMetrics() {
    const [total, requests] = await Promise.all([
      this.prisma.deliveryRequest.count(),
      this.prisma.deliveryRequest.findMany({
        select: {
          status: true,
          etaMinutes: true,
          createdAt: true,
          updatedAt: true,
          rider: true,
        },
        orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
        take: 10001,
      }),
    ]);
    const deliveries = requests.slice(0, 10000);
    const statusCounts = new Map<string, number>();
    for (const delivery of deliveries) {
      const status = delivery.status.toUpperCase();
      statusCounts.set(status, (statusCounts.get(status) ?? 0) + 1);
    }
    const completed = deliveries.filter((delivery) =>
      ['delivered', 'completed'].includes(delivery.status.toLowerCase()),
    );
    const onTimeEligible = completed.filter(
      (delivery) => delivery.etaMinutes > 0,
    );
    const onTimeCount = onTimeEligible.filter(
      (delivery) =>
        elapsedMinutes(delivery.createdAt, delivery.updatedAt) <=
        delivery.etaMinutes,
    ).length;
    return {
      totalDeliveries: total,
      delayedDeliveries: deliveries.filter((delivery) => {
        const rider = jsonObject(delivery.rider);
        const age = Date.now() - delivery.updatedAt.getTime();
        return isStuckDelivery(
          delivery.status,
          age,
          hasAssignedRider(rider),
        );
      }).length,
      cancelledDeliveries: deliveries.filter(({ status }) =>
        status.toLowerCase().includes('cancel'),
      ).length,
      statusCounts: Object.fromEntries(statusCounts),
      onTimeRate: onTimeEligible.length
        ? Math.round((onTimeCount / onTimeEligible.length) * 10000) / 100
        : null,
      averagePickupToDeliveryMinutes: null,
      dataCoverage: {
        deliveryCompletionTimestamps: false,
        pickupTimestamps: false,
        statusHistory: false,
        onTimeUsesRequestEta: true,
        metricsTruncated: requests.length > 10000,
      },
      metricsTruncated: requests.length > 10000,
    };
  }

  async partners() {
    const [partners, requests] = await Promise.all([
      this.prisma.adminDeliveryPartner.findMany({
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      }),
      this.prisma.deliveryRequest.findMany({
        select: {
          status: true,
          etaMinutes: true,
          createdAt: true,
          updatedAt: true,
          rider: true,
        },
        orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
        take: 10001,
      }),
    ]);
    const performance = new Map<
      string,
      {
        deliveries: number;
        completed: number;
        onTimeEligible: number;
        activeRiders: Set<string>;
        durations: number[];
        onTime: number;
      }
    >();
    for (const partner of partners) {
      performance.set(partner.id, {
        deliveries: 0,
        completed: 0,
        onTimeEligible: 0,
        activeRiders: new Set<string>(),
        durations: [],
        onTime: 0,
      });
    }
    for (const request of requests.slice(0, 10000)) {
      const rider = jsonObject(request.rider);
      const riderId = typeof rider.id === 'string' ? rider.id : '';
      const agency = jsonObject(rider.agency as Prisma.JsonValue);
      const agencyId = typeof agency.id === 'string' ? agency.id : '';
      const requestStatus = request.status.toLowerCase().replace(/[-\s]/g, '_');
      const active =
        requestStatus === 'picked_up' ||
        requestStatus === 'out_for_delivery' ||
        requestStatus === 'on_the_way';
      const completed =
        requestStatus === 'delivered' || requestStatus === 'completed';
      for (const [partnerId, assigned] of [
        [riderId, true],
        [agencyId, false],
      ] as const) {
        const metrics = performance.get(partnerId);
        if (!metrics || (!assigned && !agencyId)) continue;
        metrics.deliveries += 1;
        if (active && riderId) metrics.activeRiders.add(riderId);
        if (completed) {
          const duration = elapsedMinutes(request.createdAt, request.updatedAt);
          metrics.completed += 1;
          metrics.durations.push(duration);
          if (request.etaMinutes > 0) {
            metrics.onTimeEligible += 1;
            if (duration <= request.etaMinutes) metrics.onTime += 1;
          }
        }
      }
    }
    return partners.map((partner) => {
      const metrics = performance.get(partner.id)!;
      return {
        ...partner,
        metrics: {
          deliveries: metrics.deliveries,
          completedDeliveries: metrics.completed,
          activeRiders:
            partner.type === 'RIDER'
              ? metrics.activeRiders.size > 0
                ? 1
                : 0
              : metrics.activeRiders.size,
          averageDeliveryMinutes: metrics.durations.length
            ? Math.round(
                metrics.durations.reduce((sum, duration) => sum + duration, 0) /
                  metrics.durations.length,
              )
            : null,
          onTimeRate: metrics.onTimeEligible
            ? Math.round((metrics.onTime / metrics.onTimeEligible) * 10000) / 100
            : null,
          rating: null,
          metricsTruncated: requests.length > 10000,
        },
      };
    });
  }

  async createPartner(
    actorUserId: string,
    dto: CreateDeliveryPartnerDto,
  ) {
    const name = dto.name.trim();
    if (!name) throw new BadRequestException('Partner name is required.');
    return this.prisma.$transaction(async (tx) => {
      const partner = await tx.adminDeliveryPartner.create({
        data: {
          type: dto.type,
          name,
          email: dto.email?.trim().toLowerCase() || null,
          phone: dto.phone?.trim() || null,
          createdByUserId: actorUserId,
        },
      });
      await tx.adminAuditEvent.create({
        data: {
          actorUserId,
          action: 'DELIVERY_PARTNER_CREATED',
          entityType: 'DELIVERY_PARTNER',
          entityId: partner.id,
          afterData: { type: partner.type, name: partner.name },
        },
      });
      return partner;
    });
  }

  async reviewPartner(
    actorUserId: string,
    partnerId: string,
    dto: ReviewDeliveryPartnerDto,
  ) {
    const reason = dto.reason.trim();
    if (reason.length < 3) {
      throw new BadRequestException('Provide a review reason of at least 3 characters.');
    }
    const existing = await this.prisma.adminDeliveryPartner.findUnique({
      where: { id: partnerId },
    });
    if (!existing) throw new NotFoundException('Delivery partner not found.');
    return this.prisma.$transaction(async (tx) => {
      const partner = await tx.adminDeliveryPartner.update({
        where: { id: partnerId },
        data: { status: dto.status, reviewReason: reason, reviewedByUserId: actorUserId },
      });
      await tx.adminAuditEvent.create({
        data: {
          actorUserId,
          action: `DELIVERY_PARTNER_${dto.status}`,
          entityType: 'DELIVERY_PARTNER',
          entityId: partnerId,
          reason,
          beforeData: { status: existing.status },
          afterData: { status: partner.status },
        },
      });
      return partner;
    });
  }

  async reassignDelivery(
    actorUserId: string,
    deliveryRequestId: string,
    dto: ReassignDeliveryDto,
  ) {
    const reason = dto.reason.trim();
    if (reason.length < 3) {
      throw new BadRequestException('Provide a reassignment reason of at least 3 characters.');
    }
    const [delivery, rider, agency] = await Promise.all([
      this.prisma.deliveryRequest.findUnique({
        where: { id: deliveryRequestId },
      }),
      this.prisma.adminDeliveryPartner.findUnique({
        where: { id: dto.riderId },
      }),
      dto.agencyId
        ? this.prisma.adminDeliveryPartner.findUnique({
            where: { id: dto.agencyId },
          })
        : Promise.resolve(null),
    ]);
    if (!delivery) throw new NotFoundException('Delivery not found.');
    if (!rider || rider.type !== 'RIDER' || rider.status !== 'APPROVED') {
      throw new BadRequestException('Select an approved rider.');
    }
    if (dto.agencyId && (!agency || agency.type !== 'AGENCY' || agency.status !== 'APPROVED')) {
      throw new BadRequestException('Select an approved delivery agency.');
    }
    const beforeRider = jsonObject(delivery.rider);
    const assignedRider: Prisma.JsonObject = {
      ...beforeRider,
      id: rider.id,
      name: rider.name,
      phone: rider.phone,
      agency: agency
        ? { id: agency.id, name: agency.name, phone: agency.phone }
        : null,
    };

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.deliveryRequest.update({
        where: { id: deliveryRequestId },
        data: { rider: assignedRider },
      });
      await tx.adminAuditEvent.create({
        data: {
          actorUserId,
          action: 'DELIVERY_REASSIGNED',
          entityType: 'DELIVERY',
          entityId: deliveryRequestId,
          reason,
          beforeData: { rider: beforeRider },
          afterData: { rider: assignedRider },
        },
      });
      return updated;
    });
  }
}
