import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from 'prisma/prisma.service';
import { existingOrNewThread } from '../messaging/conversation-thread';
import {
  analyticsCustomerId,
  analyticsOrderEligible,
  analyticsStatus,
  paidAnalyticsOrderWhere,
} from './analytics-orders';
import type {
  AnalyticsCustomer,
  AnalyticsCustomerOrder,
  AnalyticsCustomerReview,
  CustomerAnalytics,
} from './analytics.types';

const DAY = 86_400_000;
const CLOSED_ISSUE_STATUSES = [
  'resolved',
  'closed',
  'dismissed',
  'rejected',
  'cancelled',
  'canceled',
];
const CLOSED_RETURN_STATUSES = [
  'resolved',
  'closed',
  'completed',
  'rejected',
  'cancelled',
  'canceled',
];

export type CustomerAnalyticsRange = {
  from: string;
  start: Date;
  endExclusive: Date;
  previousStart: Date;
  days: number;
};

const round = (value: number, digits = 2) => {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
};
const isoDay = (date: Date) => date.toISOString().slice(0, 10);
const customerName = (order: {
  user?: { firstName: string | null; lastName: string | null } | null;
  guestFirstName: string | null;
  guestLastName: string | null;
}) =>
  [
    order.user?.firstName ?? order.guestFirstName,
    order.user?.lastName ?? order.guestLastName,
  ]
    .filter(Boolean)
    .join(' ') || 'Guest customer';

@Injectable()
export class CustomerAnalyticsService {
  constructor(private readonly prisma: PrismaService) {}

  async conversation(
    userId: string,
    customerId: string,
  ): Promise<{ id: string }> {
    if (customerId.startsWith('guest-')) {
      throw new BadRequestException(
        'Guest customers do not have account conversations.',
      );
    }
    const profile = await this.prisma.vendorProfile.findUnique({
      where: { userId },
      select: { id: true },
    });
    if (!profile) throw new NotFoundException('Vendor profile not found.');

    return this.prisma.$transaction(async (tx) => {
      const orders = await tx.commerceOrder.findMany({
        where: {
          ...paidAnalyticsOrderWhere(userId, new Date()),
          userId: customerId,
        },
        select: {
          status: true,
          paymentStatus: true,
          invoices: { where: { vendorId: userId }, select: { status: true } },
          fulfillments: {
            where: { vendorId: userId },
            select: { status: true },
          },
        },
      });
      if (!orders.some(analyticsOrderEligible)) {
        throw new NotFoundException(
          'Customer with an eligible paid purchase not found.',
        );
      }
      const thread = await existingOrNewThread(tx, customerId, profile.id);
      return { id: thread.id };
    });
  }

  async snapshot(
    userId: string,
    profileId: string,
    range: CustomerAnalyticsRange,
  ): Promise<CustomerAnalytics> {
    const [
      orders,
      productReviews,
      issues,
      returns,
      productLikes,
      contacts,
      endorsements,
      outreach,
      messages,
    ] = await Promise.all([
      this.prisma.commerceOrder.findMany({
        where: paidAnalyticsOrderWhere(userId, range.endExclusive),
        include: {
          items: { where: { vendorId: userId } },
          fulfillments: {
            where: { vendorId: userId },
            select: { status: true },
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
              avatarUrl: true,
              city: true,
              state: true,
              createdAt: true,
            },
          },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      }),
      this.prisma.productReview.findMany({
        where: {
          product: { vendorProfileId: profileId },
          createdAt: { lt: range.endExclusive },
        },
        select: {
          id: true,
          userId: true,
          productId: true,
          mediaUrl: true,
          mediaType: true,
          rating: true,
          comment: true,
          createdAt: true,
          product: { select: { name: true } },
          user: { select: { firstName: true, lastName: true } },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      }),
      this.prisma.orderIssue.findMany({
        where: {
          itemId: { not: null },
          createdAt: { lt: range.endExclusive },
          order: { items: { some: { vendorId: userId } } },
        },
        select: {
          id: true,
          orderId: true,
          itemId: true,
          type: true,
          status: true,
          createdAt: true,
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      }),
      this.prisma.returnRequest.findMany({
        where: {
          createdAt: { lt: range.endExclusive },
          items: { some: { orderItem: { vendorId: userId } } },
        },
        select: {
          id: true,
          orderId: true,
          reason: true,
          status: true,
          items: {
            select: { orderItem: { select: { id: true, vendorId: true } } },
          },
          createdAt: true,
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      }),
      this.prisma.productLike.findMany({
        where: {
          product: { vendorProfileId: profileId },
          createdAt: { lt: range.endExclusive },
        },
        select: { userId: true, createdAt: true },
      }),
      this.prisma.merchantContact.findMany({
        where: {
          merchantId: profileId,
          createdAt: { lt: range.endExclusive },
        },
        select: { userId: true, createdAt: true },
      }),
      this.prisma.vendorTrustReview.findMany({
        where: {
          vendorProfileId: profileId,
          createdAt: { lt: range.endExclusive },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: {
          id: true,
          orderId: true,
          reason: true,
          createdAt: true,
          reviewer: {
            select: {
              firstName: true,
              lastName: true,
              vendorProfile: { select: { id: true } },
            },
          },
        },
      }),
      // Only messages explicitly linked to a review or endorsement can be displayed.
      this.prisma.chatMessage.findMany({
        where: {
          conversation: { vendorProfileId: profileId },
          senderUserId: userId,
          createdAt: { lt: range.endExclusive },
          OR: [
            { clientMessageId: { startsWith: 'review-reply:' } },
            { clientMessageId: { startsWith: 'endorsement-request:' } },
          ],
        },
        select: {
          id: true,
          clientMessageId: true,
          text: true,
          createdAt: true,
          conversation: { select: { buyerUserId: true } },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      }),
      this.prisma.chatMessage.findMany({
        where: {
          conversation: { vendorProfileId: profileId },
          createdAt: { gte: range.previousStart, lt: range.endExclusive },
          OR: [
            { clientMessageId: null },
            { clientMessageId: { not: { startsWith: 'order-update:' } } },
          ],
        },
        select: { conversationId: true, senderUserId: true, createdAt: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }),
    ]);

    type CustomerAccumulator = AnalyticsCustomer & {
      firstOrderDate: Date;
      lastOrderDate: Date;
      purchased: Map<string, number>;
      previousOrders: number;
      firstPeriodOrderAt: Date | null;
    };
    const customers = new Map<string, CustomerAccumulator>();
    const purchases = new Map<string, { id: string; createdAt: Date }[]>();
    const delivered = new Map<string, string>();
    const sellerItemIds = new Set<string>();
    const eligibleOrders = new Map<
      string,
      { customerKey: string; customerName: string }
    >();

    for (const order of orders) {
      if (order.createdAt >= range.endExclusive) continue;
      if (!analyticsOrderEligible(order)) continue;
      const id = analyticsCustomerId(order);
      const name = customerName(order);
      eligibleOrders.set(order.id, { customerKey: id, customerName: name });
      const amount = order.items.reduce(
        (sum, item) => sum + item.unitPrice * item.quantity,
        0,
      );
      const current = order.createdAt >= range.start;
      const previous =
        order.createdAt >= range.previousStart && order.createdAt < range.start;
      if (order.userId && order.status === 'delivered')
        delivered.set(order.id, order.userId);
      for (const item of order.items) {
        sellerItemIds.add(item.id);
        if (!order.userId || !item.productId) continue;
        const key = order.userId + ':' + item.productId;
        const history = purchases.get(key) ?? [];
        history.push({ id: order.id, createdAt: order.createdAt });
        purchases.set(key, history);
      }

      let customer = customers.get(id);
      if (!customer) {
        customer = {
          id,
          userId: order.userId,
          name,
          avatarUrl: order.user?.avatarUrl ?? null,
          city: order.user?.city ?? null,
          state: order.user?.state ?? null,
          memberSince: order.user?.createdAt?.toISOString() ?? null,
          firstOrderAt: order.createdAt.toISOString(),
          lastOrderAt: order.createdAt.toISOString(),
          firstOrderDate: order.createdAt,
          lastOrderDate: order.createdAt,
          orders: 0,
          totalSpent: 0,
          periodOrders: 0,
          periodSpent: 0,
          isTopBuyer: false,
          orderHistory: [],
          mostPurchased: [],
          reviews: [],
          purchased: new Map(),
          previousOrders: 0,
          firstPeriodOrderAt: null,
        };
        customers.set(id, customer);
      }

      customer.orders += 1;
      customer.totalSpent += amount;
      customer.orderHistory.push(mapOrder(order, amount));
      if (order.createdAt < customer.firstOrderDate) {
        customer.firstOrderDate = order.createdAt;
        customer.firstOrderAt = order.createdAt.toISOString();
      }
      if (order.createdAt > customer.lastOrderDate) {
        customer.lastOrderDate = order.createdAt;
        customer.lastOrderAt = order.createdAt.toISOString();
      }
      if (current) {
        customer.periodOrders += 1;
        customer.periodSpent += amount;
        if (
          !customer.firstPeriodOrderAt ||
          order.createdAt < customer.firstPeriodOrderAt
        ) {
          customer.firstPeriodOrderAt = order.createdAt;
        }
      }
      if (previous) customer.previousOrders += 1;
      for (const item of order.items) {
        customer.purchased.set(
          item.name,
          (customer.purchased.get(item.name) ?? 0) + item.quantity,
        );
      }
    }

    const endorsementDetails: NonNullable<
      CustomerAnalytics['engagement']['endorsementDetails']
    > = endorsements.map(({ id, orderId, reviewer, reason, createdAt }) => ({
      id,
      orderId,
      reason,
      createdAt: createdAt.toISOString(),
      status: 'Confirmed',
      reviewerName:
        [reviewer.firstName, reviewer.lastName].filter(Boolean).join(' ') ||
        'Customer',
      source: reviewer.vendorProfile
        ? 'Merchant endorsement'
        : 'Customer endorsement',
    }));
    for (const endorsement of endorsements)
      delivered.delete(endorsement.orderId);
    const replies = new Map<string, (typeof outreach)[number]>();
    for (const message of outreach) {
      const [kind, target] = message.clientMessageId?.split(':') ?? [];
      if (!target || !message.text) continue;
      const buyer = message.conversation.buyerUserId;
      if (kind === 'review-reply') {
        const key = buyer + ':' + target;
        if (!replies.has(key)) replies.set(key, message);
      } else if (
        kind === 'endorsement-request' &&
        delivered.get(target) === buyer
      ) {
        delivered.delete(target);
        endorsementDetails.push({
          id: message.id,
          orderId: target,
          createdAt: message.createdAt.toISOString(),
          reviewerName: customers.get(buyer)?.name ?? 'Customer',
          status: 'Pending',
          reason: message.text,
          source: 'Customer endorsement',
        });
      }
    }
    const reviewsByCustomer = new Map<string, AnalyticsCustomerReview[]>();
    const feedbackReviews: AnalyticsCustomerReview[] = productReviews
      .filter((review) => review.createdAt < range.endExclusive)
      .map((review) => {
        const purchase = purchases
          .get(review.userId + ':' + review.productId)
          ?.find((order) => order.createdAt <= review.createdAt);
        const reply = replies.get(review.userId + ':' + review.id);
        const mapped: AnalyticsCustomerReview = {
          id: review.id,
          customerId: review.userId,
          customerName:
            [review.user.firstName, review.user.lastName]
              .filter(Boolean)
              .join(' ') || 'Customer',
          productName: review.product.name,
          productId: review.productId,
          mediaUrl: review.mediaUrl,
          mediaType: review.mediaType,
          verifiedPurchase: Boolean(purchase),
          orderDisplayId: purchase?.id.slice(0, 8).toUpperCase() ?? null,
          storeReply:
            reply?.text && reply.createdAt >= review.createdAt
              ? {
                  comment: reply.text,
                  createdAt: reply.createdAt.toISOString(),
                }
              : null,
          rating: review.rating,
          comment: review.comment,
          createdAt: review.createdAt.toISOString(),
        };
        const list = reviewsByCustomer.get(review.userId);
        if (list) list.push(mapped);
        else reviewsByCustomer.set(review.userId, [mapped]);
        return mapped;
      });

    const customerList = [...customers.values()].map((customer) => {
      const {
        firstOrderDate,
        lastOrderDate,
        purchased,
        previousOrders,
        firstPeriodOrderAt,
        ...rest
      } = customer;
      void firstOrderDate;
      void lastOrderDate;
      void previousOrders;
      void firstPeriodOrderAt;
      const mostPurchased = [...purchased.entries()]
        .map(([name, units]) => ({ name, units }))
        .sort((a, b) => b.units - a.units || a.name.localeCompare(b.name))
        .slice(0, 5);
      return {
        ...rest,
        mostPurchased,
        reviews: reviewsByCustomer.get(customer.userId ?? customer.id) ?? [],
      };
    });

    const qualified = customerList
      .filter((customer) => customer.orders >= 2 && customer.totalSpent > 0)
      .sort(
        (a, b) =>
          b.totalSpent - a.totalSpent ||
          b.orders - a.orders ||
          a.id.localeCompare(b.id),
      );
    // Top 20% of repeat buyers by lifetime spend, rounding up; ties use orders then id.
    const topCount = Math.ceil(qualified.length * 0.2);
    const topBuyerIds = new Set(qualified.slice(0, topCount).map((c) => c.id));
    for (const customer of customerList) {
      customer.isTopBuyer = topBuyerIds.has(customer.id);
    }
    customerList.sort(
      (a, b) => b.totalSpent - a.totalSpent || a.id.localeCompare(b.id),
    );

    const periodBuyers = [...customers.values()].filter(
      (customer) => customer.periodOrders > 0,
    );
    const newCustomers = periodBuyers.filter(
      (customer) => customer.firstOrderAt >= range.start.toISOString(),
    ).length;
    const returningCustomers = periodBuyers.length - newCustomers;
    const repeatCustomers = periodBuyers.filter(
      (customer) => customer.orders >= 2,
    ).length;
    const periodSpend = periodBuyers.reduce(
      (sum, customer) => sum + customer.periodSpent,
      0,
    );
    const growth = Array.from({ length: range.days }, (_, index) => ({
      date: isoDay(new Date(Date.parse(range.from) + index * DAY)),
      newCustomers: 0,
      returningCustomers: 0,
    }));
    const growthByDate = new Map(growth.map((day) => [day.date, day]));
    for (const customer of periodBuyers) {
      if (!customer.firstPeriodOrderAt) continue;
      const day = growthByDate.get(isoDay(customer.firstPeriodOrderAt));
      if (!day) continue;
      if (customer.firstOrderAt >= range.start.toISOString()) {
        day.newCustomers += 1;
      } else {
        day.returningCustomers += 1;
      }
    }

    const locations = new Map<
      string,
      { city: string; customers: number; orders: number }
    >();
    for (const customer of customerList) {
      const city = customer.city?.trim();
      if (!city) continue;
      const entry = locations.get(city) ?? { city, customers: 0, orders: 0 };
      entry.customers += 1;
      entry.orders += customer.orders;
      locations.set(city, entry);
    }

    const loveTrend = growth.map(({ date }) => ({ date, total: 0 }));
    const lovesByDay = new Map(loveTrend.map((day) => [day.date, day]));
    let newLoves = 0;
    for (const like of productLikes) {
      if (like.createdAt < range.start) continue;
      const day = lovesByDay.get(isoDay(like.createdAt));
      if (day) {
        day.total += 1;
        newLoves += 1;
      }
    }
    let cumulative = productLikes.length - newLoves;
    for (const day of loveTrend) {
      cumulative += day.total;
      day.total = cumulative;
    }

    // Consecutive buyer messages form one enquiry, timed from its first message.
    const waiting = new Map<string, number>();
    const responseTotals = new Map<string, { ms: number; replies: number }>();
    const previous = { ms: 0, replies: 0 };
    for (const message of messages) {
      const { conversationId, senderUserId, createdAt } = message;
      const key =
        (createdAt < range.start ? 'previous:' : 'current:') + conversationId;
      const since = waiting.get(key);
      if (senderUserId !== userId) {
        if (since === undefined) waiting.set(key, createdAt.getTime());
      } else if (since !== undefined) {
        const date = isoDay(createdAt);
        if (createdAt < range.start) {
          previous.ms += createdAt.getTime() - since;
          previous.replies++;
        } else {
          const day = responseTotals.get(date) ?? { ms: 0, replies: 0 };
          day.ms += createdAt.getTime() - since;
          day.replies++;
          responseTotals.set(date, day);
        }
        waiting.delete(key);
      }
    }
    let responseMs = 0;
    let responses = 0;
    const responseTrend = growth.map(({ date }) => {
      const day = responseTotals.get(date);
      responseMs += day?.ms ?? 0;
      responses += day?.replies ?? 0;
      return {
        date,
        minutes: responses ? Math.round(responseMs / responses / 60_000) : null,
      };
    });

    const caseSummary = { resolved: 0, total: 0 };
    const needsResponse: CustomerAnalytics['feedback']['needsResponse'] = [];
    for (const issue of issues) {
      if (issue.createdAt >= range.endExclusive) continue;
      const order = eligibleOrders.get(issue.orderId);
      if (!order) continue;
      // Unattributed order-wide issues are not safe to expose in mixed orders.
      if (!issue.itemId || !sellerItemIds.has(issue.itemId)) continue;
      const closed = CLOSED_ISSUE_STATUSES.includes(issue.status.toLowerCase());
      if (issue.createdAt >= range.start) {
        caseSummary.total++;
        if (closed) caseSummary.resolved++;
      }
      if (closed) continue;
      needsResponse.push({
        id: issue.id,
        customerId: order.customerKey,
        customerName: order.customerName,
        orderId: issue.orderId,
        label: `Issue: ${issue.type}`,
      });
    }
    for (const request of returns) {
      if (request.createdAt >= range.endExclusive) continue;
      const order = eligibleOrders.get(request.orderId);
      if (!order) continue;
      if (
        !request.items.some(
          (item) =>
            item.orderItem.vendorId === userId &&
            sellerItemIds.has(item.orderItem.id),
        )
      )
        continue;
      const closed = CLOSED_RETURN_STATUSES.includes(
        request.status.toLowerCase(),
      );
      if (request.createdAt >= range.start) {
        caseSummary.total++;
        if (closed) caseSummary.resolved++;
      }
      if (closed) continue;
      needsResponse.push({
        id: request.id,
        customerId: order.customerKey,
        customerName: order.customerName,
        orderId: request.orderId,
        label: `Return: ${request.reason}`,
      });
    }

    return {
      summary: {
        totalCustomers: customerList.length,
        newCustomers,
        returningCustomers,
        buyers: periodBuyers.length,
        previousBuyers: customerList.filter(
          (customer) => (customers.get(customer.id)?.previousOrders ?? 0) > 0,
        ).length,
        averageSpend: periodBuyers.length
          ? round(periodSpend / periodBuyers.length)
          : 0,
        repeatRate: periodBuyers.length
          ? round((repeatCustomers / periodBuyers.length) * 100, 1)
          : 0,
      },
      growth,
      customers: customerList,
      locations: [...locations.values()].sort(
        (a, b) =>
          b.customers - a.customers ||
          b.orders - a.orders ||
          a.city.localeCompare(b.city),
      ),
      engagement: {
        followers: contacts.length,
        newFollowers: contacts.filter(
          (contact) => contact.createdAt >= range.start,
        ).length,
        lovedOrSaved: new Set(productLikes.map((like) => like.userId)).size,
        loveTrend,
        newLoves,
        loyaltyPoints: null,
        redeemedPoints: null,
        endorsements: endorsements.length,
        newEndorsements: endorsements.filter(
          (review) => review.createdAt >= range.start,
        ).length,
        endorsementDetails,
        endorsementCandidates: [...delivered].map(([orderId, customerId]) => ({
          orderId,
          customerId,
        })),
      },
      feedback: {
        caseSummary,
        responseMinutes: responseTrend.at(-1)?.minutes ?? null,
        previousResponseMinutes: previous.replies
          ? Math.round(previous.ms / previous.replies / 60_000)
          : null,
        responseTrend,
        averageRating: feedbackReviews.length
          ? round(
              feedbackReviews.reduce((sum, review) => sum + review.rating, 0) /
                feedbackReviews.length,
            )
          : null,
        reviewCount: feedbackReviews.length,
        reviews: feedbackReviews,
        needsResponse,
      },
    };
  }
}

function mapOrder(
  order: {
    id: string;
    createdAt: Date;
    status: string;
    invoices: { deliveryFee: number }[];
    fulfillments: { status: string }[];
    items: {
      id: string;
      name: string;
      quantity: number;
      unitPrice: number;
    }[];
  },
  amount: number,
): AnalyticsCustomerOrder {
  return {
    id: order.id,
    displayId: order.id.slice(0, 8).toUpperCase(),
    createdAt: order.createdAt.toISOString(),
    amount,
    status: analyticsStatus(order.fulfillments[0]?.status ?? order.status),
    deliveryFee: order.invoices[0]?.deliveryFee ?? null,
    items: order.items.map((item) => ({
      id: item.id,
      name: item.name,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
    })),
  };
}
