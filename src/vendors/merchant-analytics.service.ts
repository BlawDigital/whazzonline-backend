import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from 'prisma/prisma.service';
import { normalizeOrderStatus } from '../commerce/order-status';
import {
  storedVariants,
  variantIndex,
  variantValues,
} from '../common/product-options';
import {
  analyticsCustomerId,
  analyticsOrderPaid,
  analyticsStatus,
  paidAnalyticsOrderWhere,
} from './analytics-orders';
import type {
  AnalyticsDay,
  AnalyticsOrderStatus,
  AnalyticsProduct,
  MerchantAnalytics,
} from './analytics.types';
import { CustomerAnalyticsService } from './customer-analytics.service';
import { MerchantAnalyticsQueryDto } from './dto/merchant-analytics-query.dto';

export { analyticsStatus } from './analytics-orders';

const DAY = 86_400_000;
const LOW_STOCK_THRESHOLD = 5;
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
  constructor(
    private readonly prisma: PrismaService,
    private readonly customerAnalytics: CustomerAnalyticsService,
  ) {}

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
    const paidOrderWhere = paidAnalyticsOrderWhere(userId, range.endExclusive);
    const [
      products,
      orders,
      lastSales,
      ratings,
      wallet,
      customerAnalytics,
      offers,
      scrolls,
    ] = await Promise.all([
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
          _count: { select: { items: true } },
          fulfillments: {
            where: { vendorId: userId },
            select: {
              status: true,
              history: {
                select: { status: true, createdAt: true },
                orderBy: { createdAt: 'asc' },
              },
              deliveryRequest: {
                select: {
                  status: true,
                  rider: true,
                  createdAt: true,
                  etaMinutes: true,
                },
              },
            },
          },
          issues: { select: { type: true, status: true, itemId: true } },
          returnRequests: {
            where: { items: { some: { orderItem: { vendorId: userId } } } },
            select: { status: true, reason: true },
          },
          invoices: {
            where: { vendorId: userId },
            select: { status: true, deliveryFee: true },
          },
          user: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              city: true,
              state: true,
            },
          },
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
      this.customerAnalytics.snapshot(userId, profile.id, range),
      this.prisma.offer.findMany({
        where: { vendorProfileId: profile.id },
        include: {
          products: {
            include: { product: { select: { id: true, name: true } } },
          },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      }),
      this.prisma.merchantContent.findMany({
        where: { merchantId: profile.id, kind: 'SCROLL' },
        include: {
          _count: { select: { likes: true, comments: true } },
          products: {
            select: { id: true, name: true, unitPrice: true, imageUrls: true },
          },
          comments: {
            take: 3,
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            select: {
              body: true,
              createdAt: true,
              user: { select: { firstName: true, lastName: true } },
            },
          },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      }),
    ]);

    const salesTrend = daysInRange(range.from, range.days);
    const offerTypeById = new Map(
      offers.map((offer) => [offer.id, offer.type]),
    );
    const trendByDate = new Map(salesTrend.map((day) => [day.date, day]));
    const productStats = new Map<
      string,
      {
        unitsSold: number;
        previousUnitsSold: number;
        previousRevenue: number;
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
    const previousOrderSignals: MerchantAnalytics['previousOrderSignals'] = [];
    const offerStats = new Map<
      string,
      {
        orders: number;
        unitsSold: number;
        revenue: number;
        discountGiven: number;
        dailyTrend: AnalyticsDay[];
        customers: Map<
          string,
          MerchantAnalytics['offers'][number]['customers'][number]
        >;
      }
    >();
    let previousRevenue = 0;
    let previousUnitsSold = 0;

    for (const order of orders) {
      const current = order.createdAt >= range.start;
      const fulfillment = order.fulfillments[0];
      const rawStatus = normalizeOrderStatus(
        fulfillment?.status ?? order.status,
      );
      const status = analyticsStatus(rawStatus);
      const paid = analyticsOrderPaid(order);
      const invoice = order.invoices[0];
      const paymentStatus = paid
        ? 'paid'
        : invoice
          ? invoice.status === 'VOID'
            ? 'cancelled'
            : invoice.status === 'REFUNDED'
              ? 'refunded'
              : 'pending'
          : order.paymentStatus;
      const delivery = fulfillment?.deliveryRequest;
      const singleMerchant = order._count?.items === order.items.length;
      const history = (fulfillment?.history ?? []).map((event) => ({
        status: normalizeOrderStatus(event.status),
        createdAt: event.createdAt.toISOString(),
      }));
      if (
        singleMerchant &&
        rawStatus === 'delivered' &&
        order.completedAt &&
        !history.some((event) => event.status === 'delivered')
      ) {
        history.push({
          status: 'delivered',
          createdAt: order.completedAt.toISOString(),
        });
      }
      const signals = {
        status,
        rawStatus,
        paymentStatus,
        history,
        createdAt: order.createdAt.toISOString(),
        dueAt:
          delivery && delivery.etaMinutes > 0
            ? new Date(
                delivery.createdAt.getTime() + delivery.etaMinutes * 60000,
              ).toISOString()
            : null,
        returns: order.returnRequests ?? [],
      };
      if (!current) previousOrderSignals.push(signals);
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
      const customerKey = analyticsCustomerId(order);
      if (current) {
        const promotionTypes = [
          ...new Set(
            order.items
              .filter((item) => item.appliedOfferId)
              .map((item) => offerTypeById.get(item.appliedOfferId!))
              .filter((type): type is Exclude<typeof type, undefined> =>
                Boolean(type),
              )
              .map((type) =>
                type === 'FLASH_SALE'
                  ? ('flash_sale' as const)
                  : ('offer' as const),
              ),
          ),
        ];
        const itemIds = new Set(order.items.map((item) => item.id));
        const address = order.deliveryAddress?.trim();
        const pickup = /^(?:store[ -])?pick[ -]?up(?:$|[ :,-])/i.test(
          address ?? '',
        );
        const area = [order.user?.city, order.user?.state]
          .filter(Boolean)
          .join(', ');
        currentOrders.push({
          id: order.id,
          displayId: order.id.slice(0, 8).toUpperCase(),
          customerId: order.userId,
          customerName,
          ...signals,
          amount,
          units,
          deliveryFee:
            invoice?.deliveryFee ?? (singleMerchant ? order.deliveryFee : null),
          deliveryArea:
            area ||
            (address?.includes(',')
              ? address
                  .split(',')
                  .slice(-2)
                  .map((part) => part.trim())
                  .join(', ')
              : ''),
          deliveryMethod: delivery
            ? 'delivery'
            : pickup
              ? 'pickup'
              : address
                ? 'delivery'
                : null,
          rider: specifications(delivery?.rider).name ?? null,
          trackingStatus: delivery?.status ?? null,
          issues: (order.issues ?? [])
            .filter((issue) =>
              issue.itemId ? itemIds.has(issue.itemId) : singleMerchant,
            )
            .map(({ type, status }) => ({ type, status })),
          source: promotionTypes.length ? 'offer' : null,
          promotionTypes,
          items: order.items.map((item) => ({
            id: item.id,
            name: item.name,
            subtitle: item.subtitle,
            imageUrl: item.imageUri,
            unitPrice: item.unitPrice,
            quantity: item.quantity,
          })),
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
      if (current) {
        const offerItems = order.items.filter((item) => item.appliedOfferId);
        const offersInOrder = new Set<string>();
        for (const item of offerItems) {
          const offerId = item.appliedOfferId!;
          let stats = offerStats.get(offerId);
          if (!stats) {
            stats = {
              orders: 0,
              unitsSold: 0,
              revenue: 0,
              discountGiven: 0,
              dailyTrend: daysInRange(range.from, range.days),
              customers: new Map(),
            };
            offerStats.set(offerId, stats);
          }
          const revenue = item.unitPrice * item.quantity;
          const discountGiven =
            Math.max(
              (item.originalPrice ?? item.unitPrice) - item.unitPrice,
              0,
            ) * item.quantity;
          stats.unitsSold += item.quantity;
          stats.revenue += revenue;
          stats.discountGiven += discountGiven;
          const firstItemForOffer = !offersInOrder.has(offerId);
          if (firstItemForOffer) {
            stats.orders += 1;
            offersInOrder.add(offerId);
          }
          const day = stats.dailyTrend.find(
            (entry) => entry.date === isoDay(order.createdAt),
          );
          if (day) {
            day.unitsSold += item.quantity;
            day.revenue += revenue;
            if (firstItemForOffer) day.orders += 1;
          }
          const customer = stats.customers.get(customerKey);
          stats.customers.set(customerKey, {
            id: order.userId,
            name: customerName,
            createdAt: customer?.createdAt ?? order.createdAt.toISOString(),
            revenue: (customer?.revenue ?? 0) + revenue,
            unitsSold: (customer?.unitsSold ?? 0) + item.quantity,
          });
        }
      }
      const seenProducts = new Set<string>();
      for (const item of order.items) {
        let stats = productStats.get(item.productId);
        if (!stats) {
          stats = {
            unitsSold: 0,
            previousUnitsSold: 0,
            previousRevenue: 0,
            revenue: 0,
            dailyTrend: daysInRange(range.from, range.days),
            offerUnits: new Map(),
            variantUnits: new Map(),
          };
          productStats.set(item.productId, stats);
        }
        if (!current) {
          stats.previousUnitsSold += item.quantity;
          stats.previousRevenue += item.quantity * item.unitPrice;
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
    const analyticsOffers: MerchantAnalytics['offers'] = offers.map((offer) => {
      const startsAt = offer.startsAt.toISOString();
      const endsAt = offer.endsAt.toISOString();
      const status =
        offer.status === 'DRAFT'
          ? 'DRAFT'
          : offer.startsAt > now
            ? 'SCHEDULED'
            : offer.endsAt <= now
              ? 'ENDED'
              : 'ACTIVE';
      const stats = offerStats.get(offer.id);
      return {
        id: offer.id,
        name:
          offer.name || (offer.type === 'FLASH_SALE' ? 'Flash sale' : 'Offer'),
        type: offer.type,
        description: offer.description ?? null,
        stockLimit: offer.stockLimit ?? null,
        previousRevenue: offer.products.reduce(
          (total, { product }) =>
            total + (productStats.get(product.id)?.previousRevenue ?? 0),
          0,
        ),
        status,
        startsAt,
        endsAt,
        productIds: offer.products.map(({ product }) => product.id),
        productNames: offer.products.map(({ product }) => product.name),
        views: null,
        orders: stats?.orders ?? 0,
        unitsSold: stats?.unitsSold ?? 0,
        revenue: stats?.revenue ?? 0,
        discountGiven: stats?.discountGiven ?? 0,
        conversion: null,
        dailyTrend: stats?.dailyTrend ?? daysInRange(range.from, range.days),
        customers: [...(stats?.customers.values() ?? [])].sort((a, b) =>
          b.createdAt.localeCompare(a.createdAt),
        ),
      };
    });
    const analyticsScrolls: MerchantAnalytics['scrolls'] = scrolls.map(
      (scroll) => ({
        id: scroll.id,
        title: scroll.title,
        caption: scroll.caption,
        mediaUrl: scroll.mediaUrl,
        coverUrl: scroll.coverUrl,
        status: scroll.scrollStatus,
        createdAt: scroll.createdAt.toISOString(),
        reviewedAt: scroll.reviewedAt?.toISOString() ?? null,
        products: scroll.products.map((product) => ({
          id: product.id,
          name: product.name,
          unitPrice: product.unitPrice,
          imageUrl: product.imageUrls[0] ?? null,
        })),
        views: null,
        orders: null,
        revenue: null,
        watchThrough: null,
        likes: scroll._count.likes,
        shares: scroll.shareCount,
        comments: scroll._count.comments,
        topComments: scroll.comments.map((comment) => ({
          customerName:
            [comment.user.firstName, comment.user.lastName]
              .filter(Boolean)
              .join(' ') || 'Customer',
          body: comment.body,
          createdAt: comment.createdAt.toISOString(),
        })),
        approvalHistory: [
          { label: 'Submitted', date: scroll.createdAt.toISOString() },
          ...(scroll.reviewedAt
            ? [
                {
                  label:
                    scroll.scrollStatus === 'REJECTED'
                      ? 'Rejected'
                      : 'Approved and published',
                  date: scroll.reviewedAt.toISOString(),
                },
              ]
            : []),
        ],
      }),
    );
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
        previousOrders: previousOrderSignals.length,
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
      previousOrderSignals,
      offers: analyticsOffers,
      scrolls: analyticsScrolls,
      customers: [...customerStats.values()].sort(
        (a, b) => b.totalSpent - a.totalSpent || a.id.localeCompare(b.id),
      ),
      customerAnalytics,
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
