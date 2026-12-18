import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { PrismaService } from 'prisma/prisma.service';
import {
  storedVariants,
  variantIndex,
  variantValues,
} from '../common/product-options';
import { normalizeOrderStatus } from '../commerce/order-status';
import type {
  AnalyticsDay,
  AnalyticsOrderStatus,
  AnalyticsProduct,
  MerchantAnalytics,
} from './analytics.types';
import { MerchantAnalyticsQueryDto } from './dto/merchant-analytics-query.dto';

const DAY = 86_400_000;
const LOW_STOCK_THRESHOLD = 5;
const excludedStatuses = [
  'rejected',
  'cancelled',
  'canceled',
  'returned',
  'refunded',
];
const isoDay = (date: Date) => date.toISOString().slice(0, 10);

export function analyticsRange(
  query: MerchantAnalyticsQueryDto,
  now = new Date(),
) {
  const to = query.to ?? isoDay(now);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(to) || !Number.isFinite(Date.parse(to))) {
    throw new BadRequestException(
      'Choose a valid date range of up to 366 days.',
    );
  }
  const from = query.from ?? isoDay(new Date(Date.parse(to) - 6 * DAY));
  const start = new Date(`${from}T00:00:00.000Z`);
  const end = new Date(`${to}T00:00:00.000Z`);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(from) ||
    !/^\d{4}-\d{2}-\d{2}$/.test(to) ||
    !Number.isFinite(start.getTime()) ||
    !Number.isFinite(end.getTime()) ||
    isoDay(start) !== from ||
    isoDay(end) !== to ||
    end < start ||
    end.getTime() - start.getTime() >= 366 * DAY
  ) {
    throw new BadRequestException(
      'Choose a valid date range of up to 366 days.',
    );
  }
  const days = Math.round((end.getTime() - start.getTime()) / DAY) + 1;
  const previousStart = new Date(start.getTime() - days * DAY);
  return {
    from,
    to,
    previousFrom: isoDay(previousStart),
    previousTo: isoDay(new Date(start.getTime() - DAY)),
    start,
    endExclusive: new Date(end.getTime() + DAY),
    previousStart,
    days,
  };
}

function daysInRange(from: string, days: number): AnalyticsDay[] {
  return Array.from({ length: days }, (_, index) => ({
    date: isoDay(new Date(Date.parse(from) + index * DAY)),
    revenue: 0,
    unitsSold: 0,
    orders: 0,
  }));
}

export function analyticsStatus(status: string): AnalyticsOrderStatus {
  const normalized = normalizeOrderStatus(status);
  if (['rejected', 'returned', 'refunded'].includes(normalized))
    return 'returned_or_cancelled';
  if (normalized === 'delivered') return 'delivered';
  if (normalized === 'out_for_delivery') return 'out_for_delivery';
  if (['processing', 'ready'].includes(normalized)) return 'processing';
  return 'new';
}

function specifications(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string',
    ),
  );
}

@Injectable()
export class MerchantAnalyticsService {
  constructor(private readonly prisma: PrismaService) {}

  async snapshot(
    userId: string,
    query: MerchantAnalyticsQueryDto,
  ): Promise<MerchantAnalytics> {
    const now = new Date();
    const range = analyticsRange(query, now);
    const profile = await this.prisma.vendorProfile.findUnique({
      where: { userId },
      select: { id: true },
    });
    if (!profile) throw new NotFoundException('Vendor profile not found.');

    // A direct invoice settles independently of the other merchants in a mixed order.
    const paidOrderWhere = {
      createdAt: { lt: range.endExclusive },
      AND: [
        {
          OR: [
            { invoices: { some: { vendorId: userId, status: 'PAID' } } },
            { invoices: { none: { vendorId: userId } }, paymentStatus: 'paid' },
          ],
        },
        {
          OR: [
            {
              fulfillments: {
                some: {
                  vendorId: userId,
                  status: {
                    notIn: excludedStatuses,
                    mode: 'insensitive' as const,
                  },
                },
              },
            },
            {
              fulfillments: { none: { vendorId: userId } },
              status: {
                notIn: excludedStatuses,
                mode: 'insensitive' as const,
              },
            },
          ],
        },
      ],
    };
    const [products, orders, lastSales, ratings, wallet] = await Promise.all([
      this.prisma.product.findMany({
        where: { vendorProfileId: profile.id, status: { not: 'DELETED' } },
        include: {
          _count: { select: { likes: true, reviews: true } },
          reviews: {
            take: 1,
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            select: {
              comment: true,
              rating: true,
              createdAt: true,
              user: { select: { firstName: true, lastName: true } },
            },
          },
          offers: {
            where: {
              offer: {
                status: 'ACTIVE',
                startsAt: { lte: now },
                endsAt: { gt: now },
              },
            },
            include: { offer: true },
          },
          scrolls: {
            where: { kind: 'SCROLL' },
            select: {
              id: true,
              title: true,
              scrollStatus: true,
              shareCount: true,
              _count: { select: { likes: true } },
            },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          },
        },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
      }),
      this.prisma.commerceOrder.findMany({
        where: {
          createdAt: { gte: range.previousStart, lt: range.endExclusive },
          items: { some: { vendorId: userId } },
        },
        include: {
          items: { where: { vendorId: userId } },
          fulfillments: {
            where: { vendorId: userId },
            select: { status: true },
          },
          invoices: { where: { vendorId: userId }, select: { status: true } },
          user: { select: { id: true, firstName: true, lastName: true } },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      }),
      this.prisma.commerceOrderItem.groupBy({
        by: ['productId'],
        where: { vendorId: userId, order: paidOrderWhere },
        _max: { createdAt: true },
      }),
      this.prisma.productReview.groupBy({
        by: ['productId'],
        where: { product: { vendorProfileId: profile.id } },
        _avg: { rating: true },
      }),
      this.prisma.wallet.findUnique({
        where: { userId },
        select: {
          transactions: {
            where: { type: 'WITHDRAWAL', status: 'PENDING' },
            select: { amount: true },
          },
        },
      }),
    ]);

    const salesTrend = daysInRange(range.from, range.days);
    const trendByDate = new Map(salesTrend.map((day) => [day.date, day]));
    const productStats = new Map<
      string,
      {
        unitsSold: number;
        previousUnitsSold: number;
        revenue: number;
        dailyTrend: AnalyticsDay[];
        offerUnits: Map<string, number>;
        variantUnits: Map<number, number>;
      }
    >();
    const productById = new Map(
      products.map((product) => [product.id, product]),
    );
    const ratingsById = new Map(
      ratings.map((rating) => [rating.productId, rating._avg.rating]),
    );
    const lastSaleById = new Map(
      lastSales.map((sale) => [
        sale.productId,
        sale._max.createdAt?.toISOString() ?? null,
      ]),
    );
    const customerStats = new Map<
      string,
      MerchantAnalytics['customers'][number]
    >();
    const currentOrders: MerchantAnalytics['orders'] = [];
    let previousRevenue = 0;
    let previousUnitsSold = 0;

    for (const order of orders) {
      const current = order.createdAt >= range.start;
      const fulfillmentStatus = order.fulfillments[0]?.status ?? order.status;
      const status = analyticsStatus(fulfillmentStatus);
      const paid =
        order.invoices.length > 0
          ? order.invoices.some((invoice) => invoice.status === 'PAID')
          : order.paymentStatus === 'paid';
      const eligible = paid && status !== 'returned_or_cancelled';
      const amount = order.items.reduce(
        (sum, item) => sum + item.unitPrice * item.quantity,
        0,
      );
      const units = order.items.reduce((sum, item) => sum + item.quantity, 0);
      const customerName =
        [
          order.user?.firstName ?? order.guestFirstName,
          order.user?.lastName ?? order.guestLastName,
        ]
          .filter(Boolean)
          .join(' ') || 'Guest customer';
      // Hash guest contact identifiers so no email/phone is included in analytics payloads.
      const guestKey =
        order.guestEmail?.trim().toLowerCase() ||
        order.guestPhone?.trim() ||
        order.id;
      const customerKey =
        order.userId ??
        `guest-${createHash('sha256').update(guestKey).digest('hex').slice(0, 24)}`;
      if (current) {
        currentOrders.push({
          id: order.id,
          displayId: order.id.slice(0, 8).toUpperCase(),
          customerId: order.userId,
          customerName,
          createdAt: order.createdAt.toISOString(),
          amount,
          units,
          status,
          paymentStatus: paid
            ? 'paid'
            : order.invoices.length
              ? order.invoices.every((invoice) => invoice.status === 'VOID')
                ? 'cancelled'
                : 'pending'
              : order.paymentStatus,
        });
        const day = trendByDate.get(isoDay(order.createdAt));
        if (day) day.orders += 1;
        if (eligible) {
          const existing = customerStats.get(customerKey);
          customerStats.set(customerKey, {
            id: customerKey,
            name: customerName,
            orders: (existing?.orders ?? 0) + 1,
            totalSpent: (existing?.totalSpent ?? 0) + amount,
            lastOrderAt: existing?.lastOrderAt ?? order.createdAt.toISOString(),
          });
          if (day) {
            day.revenue += amount;
            day.unitsSold += units;
          }
        }
      } else if (eligible) {
        previousRevenue += amount;
        previousUnitsSold += units;
      }
      if (!eligible) continue;
      const seenProducts = new Set<string>();
      for (const item of order.items) {
        let stats = productStats.get(item.productId);
        if (!stats) {
          stats = {
            unitsSold: 0,
            previousUnitsSold: 0,
            revenue: 0,
            dailyTrend: daysInRange(range.from, range.days),
            offerUnits: new Map(),
            variantUnits: new Map(),
          };
          productStats.set(item.productId, stats);
        }
        if (!current) {
          stats.previousUnitsSold += item.quantity;
          continue;
        }
        stats.unitsSold += item.quantity;
        stats.revenue += item.quantity * item.unitPrice;
        if (item.appliedOfferId)
          stats.offerUnits.set(
            item.appliedOfferId,
            (stats.offerUnits.get(item.appliedOfferId) ?? 0) + item.quantity,
          );
        const product = productById.get(item.productId);
        if (product) {
          const index = variantIndex(
            storedVariants(product.variants),
            item.selectedVariants,
            item.selectedColor,
            item.selectedSize,
          );
          if (index >= 0)
            stats.variantUnits.set(
              index,
              (stats.variantUnits.get(index) ?? 0) + item.quantity,
            );
        }
        const day = stats.dailyTrend.find(
          (entry) => entry.date === isoDay(order.createdAt),
        );
        if (day) {
          day.unitsSold += item.quantity;
          day.revenue += item.quantity * item.unitPrice;
          if (!seenProducts.has(item.productId)) day.orders += 1;
        }
        seenProducts.add(item.productId);
      }
    }

    const analyticsProducts: AnalyticsProduct[] = products.map((product) => {
      const stats = productStats.get(product.id);
      const offer = product.offers
        .map((entry) => entry.offer)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
      const offerUnits = offer ? (stats?.offerUnits.get(offer.id) ?? 0) : 0;
      const review = product.reviews[0];
      const variants = storedVariants(product.variants);
      return {
        id: product.id,
        name: product.name,
        category: product.mainCategory || product.category,
        imageUrl: product.imageUrls[0] ?? null,
        status: product.status,
        stock: product.quantity,
        stockStatus:
          product.quantity <= 0
            ? 'out_of_stock'
            : product.quantity <= LOW_STOCK_THRESHOLD
              ? 'low'
              : 'in_stock',
        rating: ratingsById.get(product.id) ?? null,
        reviewCount: product._count.reviews,
        unitsSold: stats?.unitsSold ?? 0,
        previousUnitsSold: stats?.previousUnitsSold ?? 0,
        revenue: stats?.revenue ?? 0,
        views: null,
        conversion: null,
        saves: null,
        loves: product._count.likes,
        addToCart: null,
        shares: null,
        lastSoldAt: lastSaleById.get(product.id) ?? null,
        dailyTrend: stats?.dailyTrend ?? daysInRange(range.from, range.days),
        stockHistory: null,
        variants: variants.map((variant, index) => ({
          label:
            Object.values(variantValues(variant)).join(' · ') ||
            `Variant ${index + 1}`,
          stock: variant.quantity,
          unitsSold: stats?.variantUnits.get(index) ?? 0,
        })),
        activeOffer: offer
          ? {
              id: offer.id,
              name:
                offer.name ||
                (offer.type === 'FLASH_SALE' ? 'Flash sale' : 'Active offer'),
              type: offer.type,
              unitsSold: offerUnits,
              shareOfSales: stats?.unitsSold
                ? Math.round((offerUnits / stats.unitsSold) * 1000) / 10
                : 0,
            }
          : null,
        scrolls: product.scrolls.map((scroll) => ({
          id: scroll.id,
          title: scroll.title,
          status: scroll.scrollStatus,
          likes: scroll._count.likes,
          shares: scroll.shareCount,
          views: null,
          orders: null,
        })),
        latestReview: review
          ? {
              comment: review.comment,
              rating: review.rating,
              name:
                [review.user.firstName, review.user.lastName]
                  .filter(Boolean)
                  .join(' ') || 'Customer',
              createdAt: review.createdAt.toISOString(),
            }
          : null,
        product: {
          id: product.id,
          vendorProfileId: product.vendorProfileId,
          name: product.name,
          category: product.category,
          mainCategory: product.mainCategory,
          subCategories: product.subCategories,
          description: product.description,
          imageUrls: product.imageUrls,
          quantity: product.quantity,
          unitPrice: product.unitPrice,
          status: product.status,
          createdAt: product.createdAt.toISOString(),
          updatedAt: product.updatedAt.toISOString(),
          specifications: specifications(product.specifications),
          variants,
        },
      };
    });
    const stockAlerts: MerchantAnalytics['stockAlerts'] = analyticsProducts
      .filter(
        (product) =>
          product.status === 'ACTIVE' && product.stockStatus !== 'in_stock',
      )
      .map((product) => ({
        id: product.id,
        name: product.name,
        stock: product.stock,
        stockStatus: product.stockStatus as 'low' | 'out_of_stock',
      }))
      .sort((a, b) => a.stock - b.stock || a.name.localeCompare(b.name));
    const statusLabels: [AnalyticsOrderStatus, string][] = [
      ['new', 'New'],
      ['processing', 'Processing'],
      ['out_for_delivery', 'Out for delivery'],
      ['delivered', 'Delivered'],
      ['returned_or_cancelled', 'Returned or cancelled'],
    ];
    return {
      updatedAt: now.toISOString(),
      currency: 'NGN',
      range: {
        from: range.from,
        to: range.to,
        previousFrom: range.previousFrom,
        previousTo: range.previousTo,
      },
      lowStockThreshold: LOW_STOCK_THRESHOLD,
      summary: {
        totalProducts: products.length,
        activeProducts: products.filter(
          (product) => product.status === 'ACTIVE',
        ).length,
        inactiveProducts: products.filter(
          (product) => product.status !== 'ACTIVE',
        ).length,
        totalSales: salesTrend.reduce((sum, day) => sum + day.unitsSold, 0),
        topPerformingItems: analyticsProducts.filter(
          (product) => product.unitsSold > 0,
        ).length,
        totalOrders: currentOrders.length,
        revenue: salesTrend.reduce((sum, day) => sum + day.revenue, 0),
        previousRevenue,
        previousUnitsSold,
        outOfStock: stockAlerts.filter(
          (product) => product.stockStatus === 'out_of_stock',
        ).length,
        lowStock: stockAlerts.filter((product) => product.stockStatus === 'low')
          .length,
      },
      salesTrend,
      products: analyticsProducts,
      stockAlerts,
      orderStatuses: statusLabels.map(([status, label]) => ({
        status,
        label,
        count: currentOrders.filter((order) => order.status === status).length,
      })),
      orders: currentOrders,
      customers: [...customerStats.values()].sort(
        (a, b) => b.totalSpent - a.totalSpent || a.id.localeCompare(b.id),
      ),
      payout: {
        pendingAmount:
          wallet?.transactions.reduce(
            (sum, transaction) => sum + Math.abs(transaction.amount),
            0,
          ) ?? 0,
        nextPayoutAt: null,
      },
    };
  }
}
