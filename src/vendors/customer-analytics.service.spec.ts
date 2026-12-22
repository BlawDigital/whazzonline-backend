import { BadRequestException, NotFoundException } from '@nestjs/common';
import { CustomerAnalyticsService } from './customer-analytics.service';
import { analyticsRange } from './merchant-analytics.service';

jest.mock('prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

const date = (day: string) => new Date(`${day}T12:00:00Z`);
const range = analyticsRange({ from: '2026-12-10', to: '2026-12-16' });

function order(overrides: Record<string, unknown> = {}) {
  return {
    id: 'order-1',
    createdAt: date('2026-12-12'),
    userId: 'buyer-1',
    user: {
      id: 'buyer-1',
      firstName: 'Maya',
      lastName: 'Patel',
      avatarUrl: 'https://example.com/avatar.png',
      city: 'Lagos',
      state: 'Lagos',
      createdAt: date('2025-01-01'),
    },
    guestFirstName: null,
    guestLastName: null,
    guestEmail: null,
    guestPhone: null,
    paymentStatus: 'paid',
    status: 'confirmed',
    invoices: [],
    fulfillments: [{ status: 'delivered' }],
    items: [
      {
        id: 'item-1',
        productId: 'product-1',
        name: 'Mug',
        quantity: 2,
        unitPrice: 100,
      },
    ],
    // Global totals and fees cannot be attributed to this merchant in mixed orders.
    total: 99999,
    deliveryFee: 9999,
    ...overrides,
  };
}

function review(overrides: Record<string, unknown> = {}) {
  return {
    id: 'review-1',
    userId: 'buyer-1',
    productId: 'product-1',
    mediaUrl: '/reviews/mug.png',
    mediaType: 'image',
    rating: 5,
    comment: 'Great mug',
    createdAt: date('2026-12-12'),
    product: { name: 'Mug' },
    user: { firstName: 'Maya', lastName: 'Patel' },
    ...overrides,
  };
}

describe('CustomerAnalyticsService', () => {
  const prisma = {
    vendorProfile: { findUnique: jest.fn() },
    commerceOrder: { findMany: jest.fn<Promise<unknown[]>, [unknown]>() },
    productReview: { findMany: jest.fn() },
    orderIssue: { findMany: jest.fn() },
    returnRequest: { findMany: jest.fn<Promise<unknown[]>, [unknown]>() },
    productLike: { findMany: jest.fn() },
    merchantContact: { findMany: jest.fn() },
    vendorTrustReview: { findMany: jest.fn() },
    chatMessage: { findMany: jest.fn() },
    conversation: { findFirst: jest.fn(), create: jest.fn() },
    $queryRaw: jest.fn(),
    $transaction: jest.fn(),
  };
  const service = new CustomerAnalyticsService(prisma as never);
  beforeEach(() => {
    jest.resetAllMocks();
    prisma.vendorProfile.findUnique.mockResolvedValue({ id: 'profile-1' });
    prisma.commerceOrder.findMany.mockResolvedValue([]);
    prisma.productReview.findMany.mockResolvedValue([]);
    prisma.orderIssue.findMany.mockResolvedValue([]);
    prisma.returnRequest.findMany.mockResolvedValue([]);
    prisma.productLike.findMany.mockResolvedValue([]);
    prisma.merchantContact.findMany.mockResolvedValue([]);
    prisma.vendorTrustReview.findMany.mockResolvedValue([]);
    prisma.chatMessage.findMany.mockResolvedValue([]);
    prisma.$transaction.mockImplementation(
      (callback: (tx: unknown) => unknown) => callback(prisma),
    );
  });

  it('uses all eligible history including inactive buyers, distinguishes new/returning by first order, and counts growth once', async () => {
    prisma.commerceOrder.findMany.mockResolvedValue([
      order({ id: 'current-repeat', createdAt: date('2026-12-15') }),
      order({ id: 'ancient', createdAt: date('2020-01-01') }),
      order({ id: 'current-first', createdAt: date('2026-12-10') }),
      order({ id: 'previous', createdAt: date('2026-12-09') }),
      order({ id: 'new-1', userId: 'new', createdAt: date('2026-12-11') }),
      order({ id: 'new-2', userId: 'new', createdAt: date('2026-12-14') }),
      order({
        id: 'inactive',
        userId: 'inactive',
        createdAt: date('2026-01-01'),
      }),
    ]);
    const result = await service.snapshot('seller-1', 'profile-1', range);
    expect(result.summary).toEqual({
      totalCustomers: 3,
      newCustomers: 1,
      returningCustomers: 1,
      buyers: 2,
      previousBuyers: 1,
      averageSpend: 400,
      repeatRate: 100,
    });
    expect(
      result.customers.find((customer) => customer.id === 'buyer-1'),
    ).toMatchObject({
      firstOrderAt: date('2020-01-01').toISOString(),
      lastOrderAt: date('2026-12-15').toISOString(),
      orders: 4,
      totalSpent: 800,
      periodOrders: 2,
      periodSpent: 400,
      memberSince: date('2025-01-01').toISOString(),
      mostPurchased: [{ name: 'Mug', units: 8 }],
      isTopBuyer: true,
    });
    expect(
      result.customers.find((customer) => customer.id === 'inactive'),
    ).toMatchObject({
      periodOrders: 0,
      periodSpent: 0,
      orders: 1,
      totalSpent: 200,
      isTopBuyer: false,
    });
    expect(result.growth).toHaveLength(7);
    expect(result.growth[0]).toEqual({
      date: '2026-12-10',
      newCustomers: 0,
      returningCustomers: 1,
    });
    expect(result.growth[1]).toEqual({
      date: '2026-12-11',
      newCustomers: 1,
      returningCustomers: 0,
    });
    expect(
      result.growth.reduce(
        (sum, day) => sum + day.newCustomers + day.returningCustomers,
        0,
      ),
    ).toBe(2);
    expect(result.locations).toEqual([
      { city: 'Lagos', customers: 3, orders: 7 },
    ]);
  });

  it('excludes ineligible normalized fulfillment statuses, unpaid invoices, and endExclusive orders', async () => {
    prisma.commerceOrder.findMany.mockResolvedValue([
      ...[
        'cancelled',
        'canceled',
        'CANCELLED',
        'rejected',
        'returned',
        'refunded',
      ].map((status) => order({ id: status, fulfillments: [{ status }] })),
      order({ id: 'global-cancelled', status: 'cancelled', fulfillments: [] }),
      order({ id: 'unpaid', paymentStatus: 'pending' }),
      order({
        id: 'open-invoice',
        invoices: [{ status: 'OPEN', deliveryFee: 10 }],
      }),
      order({ id: 'end', createdAt: range.endExclusive }),
      order({
        id: 'direct-paid',
        paymentStatus: 'partial',
        status: 'cancelled',
        invoices: [{ status: 'PAID', deliveryFee: 50 }],
        fulfillments: [{ status: 'in-transit' }],
      }),
    ]);
    const result = await service.snapshot('seller-1', 'profile-1', range);
    expect(result.summary.totalCustomers).toBe(1);
    expect(result.customers[0]).toMatchObject({ orders: 1, totalSpent: 200 });
    expect(result.customers[0].orderHistory).toEqual([
      {
        id: 'direct-paid',
        displayId: 'DIRECT-P',
        createdAt: date('2026-12-12').toISOString(),
        amount: 200,
        status: 'out_for_delivery',
        deliveryFee: 50,
        items: [{ id: 'item-1', name: 'Mug', quantity: 2, unitPrice: 100 }],
      },
    ]);
  });

  it('hashes normalized guest identifiers with no contact or full-address leakage', async () => {
    prisma.commerceOrder.findMany.mockResolvedValue([
      order({
        id: 'guest-order-a',
        userId: null,
        user: null,
        guestFirstName: 'Guest',
        guestEmail: ' MAYA@example.com ',
        guestPhone: '+234123',
      }),
      order({
        id: 'guest-order-b',
        userId: null,
        user: null,
        guestEmail: 'maya@example.com',
        deliveryAddress: 'private address',
      }),
    ]);
    const result = await service.snapshot('seller-1', 'profile-1', range);
    expect(result.customers).toHaveLength(1);
    expect(result.customers[0].id).toMatch(/^guest-[a-f0-9]{24}$/);
    expect(result.customers[0]).toMatchObject({
      userId: null,
      avatarUrl: null,
      city: null,
      state: null,
      memberSince: null,
      orders: 2,
    });
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('@example.com');
    expect(serialized).not.toContain('+234123');
    expect(serialized).not.toContain('private address');
    expect(result.customers[0].orderHistory[0].deliveryFee).toBeNull();
  });

  it('loads only seller-owned reviews, deduplicates likes, counts contacts and trust reviews, and leaves unavailable loyalty data null', async () => {
    prisma.commerceOrder.findMany.mockResolvedValue([order()]);
    prisma.productReview.findMany.mockResolvedValue([
      review(),
      review({ id: 'review-2', rating: 3 }),
      review({ id: 'future', createdAt: range.endExclusive }),
    ]);
    prisma.productLike.findMany.mockResolvedValue([
      { userId: 'a', createdAt: date('2026-12-01') },
      { userId: 'a', createdAt: date('2026-12-12') },
      { userId: 'b', createdAt: date('2026-12-15') },
    ]);
    prisma.merchantContact.findMany.mockResolvedValue([
      { userId: 'a', createdAt: date('2020-01-01') },
      { userId: 'b', createdAt: date('2026-12-12') },
    ]);
    prisma.vendorTrustReview.findMany.mockResolvedValue([
      {
        id: 'trust-1',
        reviewer: { firstName: 'Nina', vendorProfile: { id: 'v1' } },
        createdAt: date('2026-12-01'),
      },
      {
        id: 'trust-2',
        reviewer: { firstName: 'Joel' },
        createdAt: date('2026-12-12'),
      },
    ]);
    const result = await service.snapshot('seller-1', 'profile-1', range);
    expect(result.feedback).toMatchObject({ averageRating: 4, reviewCount: 2 });
    expect(result.customers[0].reviews).toEqual(result.feedback.reviews);
    expect(result.feedback.reviews[0]).toEqual({
      id: 'review-1',
      customerId: 'buyer-1',
      customerName: 'Maya Patel',
      productName: 'Mug',
      productId: 'product-1',
      mediaUrl: '/reviews/mug.png',
      mediaType: 'image',
      verifiedPurchase: true,
      orderDisplayId: 'ORDER-1',
      storeReply: null,
      rating: 5,
      comment: 'Great mug',
      createdAt: date('2026-12-12').toISOString(),
    });
    expect(result.engagement.loveTrend?.map((day) => day.total)).toEqual([
      1, 1, 2, 2, 2, 3, 3,
    ]);
    expect(result.engagement).toMatchObject({
      followers: 2,
      newFollowers: 1,
      lovedOrSaved: 2,
      loyaltyPoints: null,
      redeemedPoints: null,
      newLoves: 2,
      endorsements: 2,
      newEndorsements: 1,
      endorsementDetails: [
        { source: 'Merchant endorsement' },
        { source: 'Customer endorsement' },
      ],
    });
    expect(prisma.productReview.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          product: { vendorProfileId: 'profile-1' },
          createdAt: { lt: range.endExclusive },
        },
      }),
    );
    expect(prisma.merchantContact.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          merchantId: 'profile-1',
          createdAt: { lt: range.endExclusive },
        },
      }),
    );
    expect(prisma.productLike.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          product: { vendorProfileId: 'profile-1' },
          createdAt: { lt: range.endExclusive },
        },
        select: { userId: true, createdAt: true },
      }),
    );
    expect(prisma.vendorTrustReview.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          vendorProfileId: 'profile-1',
          createdAt: { lt: range.endExclusive },
        },
      }),
    );
  });

  it('does not leak mixed-order issues or returns belonging to another seller or unscoped order issues', async () => {
    prisma.commerceOrder.findMany.mockResolvedValue([order()]);
    const issue = {
      id: 'own-issue',
      orderId: 'order-1',
      itemId: 'item-1',
      type: 'Damaged',
      status: 'reported',
      createdAt: date('2026-12-12'),
    };
    prisma.orderIssue.findMany.mockResolvedValue([
      issue,
      { ...issue, id: 'other-item', itemId: 'another-seller-item' },
      { ...issue, id: 'no-item', itemId: null },
      { ...issue, id: 'closed', status: 'RESOLVED' },
      { ...issue, id: 'no-eligible-order', orderId: 'another-order' },
      { ...issue, id: 'future', createdAt: range.endExclusive },
    ]);
    const request = {
      id: 'own-return',
      orderId: 'order-1',
      reason: 'Damaged',
      status: 'requested',
      items: [{ orderItem: { id: 'item-1', vendorId: 'seller-1' } }],
      createdAt: date('2026-12-13'),
    };
    prisma.returnRequest.findMany.mockResolvedValue([
      request,
      {
        ...request,
        id: 'other-return',
        items: [{ orderItem: { id: 'other', vendorId: 'other-seller' } }],
      },
      { ...request, id: 'completed', status: 'COMPLETED' },
      { ...request, id: 'empty', items: [] },
    ]);
    const result = await service.snapshot('seller-1', 'profile-1', range);
    expect(result.feedback.caseSummary).toEqual({ resolved: 2, total: 4 });
    expect(result.feedback.needsResponse).toEqual([
      {
        id: 'own-issue',
        customerId: 'buyer-1',
        customerName: 'Maya Patel',
        orderId: 'order-1',
        label: 'Issue: Damaged',
      },
      {
        id: 'own-return',
        customerId: 'buyer-1',
        customerName: 'Maya Patel',
        orderId: 'order-1',
        label: 'Return: Damaged',
      },
    ]);
    expect(prisma.returnRequest.findMany.mock.calls[0][0]).toMatchObject({
      where: {
        items: { some: { orderItem: { vendorId: 'seller-1' } } },
      },
    });
  });

  it("scopes history without a start cutoff and selects only this seller's lines, fulfillments, and invoices", async () => {
    await service.snapshot('seller-1', 'profile-1', range);
    const query = prisma.commerceOrder.findMany.mock.calls[0][0] as {
      where: { AND: unknown[] };
    };
    expect(query.where.AND).toContainEqual({
      OR: [
        { invoices: { some: { vendorId: 'seller-1', status: 'PAID' } } },
        { invoices: { none: { vendorId: 'seller-1' } }, paymentStatus: 'paid' },
      ],
    });
    expect(query).toMatchObject({
      where: {
        createdAt: { lt: range.endExclusive },
        items: { some: { vendorId: 'seller-1' } },
      },
      include: {
        items: { where: { vendorId: 'seller-1' } },
        fulfillments: {
          where: { vendorId: 'seller-1' },
          select: { status: true },
        },
        invoices: {
          where: { vendorId: 'seller-1' },
          select: { status: true, deliveryFee: true },
        },
      },
    });
  });

  it('has deterministic top-buyer ranking with two-order minimum and no zero-spend top buyer', async () => {
    prisma.commerceOrder.findMany.mockResolvedValue([
      ...Array.from({ length: 6 }, (_, index) => [
        order({ id: `a-${index}`, userId: `buyer-${index}` }),
        order({ id: `b-${index}`, userId: `buyer-${index}` }),
      ]).flat(),
      order({
        id: 'one-order-rich',
        userId: 'rich',
        items: [
          { id: 'rich-item', name: 'Rich', quantity: 1, unitPrice: 999999 },
        ],
      }),
      order({ id: 'free-1', userId: 'free', items: [] }),
      order({ id: 'free-2', userId: 'free', items: [] }),
    ]);
    const result = await service.snapshot('seller-1', 'profile-1', range);
    expect(
      result.customers
        .filter((customer) => customer.isTopBuyer)
        .map((customer) => customer.id),
    ).toEqual(['buyer-0', 'buyer-1']);
  });

  it('returns zero-safe summaries and charts for sellers without sales', async () => {
    const result = await service.snapshot('seller-1', 'profile-1', range);
    expect(result.summary).toEqual({
      totalCustomers: 0,
      newCustomers: 0,
      returningCustomers: 0,
      buyers: 0,
      previousBuyers: 0,
      averageSpend: 0,
      repeatRate: 0,
    });
    expect(result.feedback).toEqual({
      averageRating: null,
      reviewCount: 0,
      reviews: [],
      needsResponse: [],
      caseSummary: { resolved: 0, total: 0 },
      responseMinutes: null,
      previousResponseMinutes: null,
      responseTrend: result.growth.map(({ date }) => ({ date, minutes: null })),
    });
    expect(result.customers).toEqual([]);
    expect(result.locations).toEqual([]);
    expect(
      result.growth.every(
        (day) => day.newCustomers === 0 && day.returningCustomers === 0,
      ),
    ).toBe(true);
  });

  it('matches review purchases by buyer, product and time; links only the intended conversation', async () => {
    prisma.commerceOrder.findMany.mockResolvedValue([
      order({
        id: 'order-2',
        status: 'delivered',
        createdAt: date('2026-12-15'),
      }),
      order({ status: 'delivered' }),
    ]);
    prisma.productReview.findMany.mockResolvedValue([
      review(),
      review({ id: 'wrong-product', productId: 'product-2' }),
      review({ id: 'wrong-buyer', userId: 'buyer-2' }),
      review({ id: 'too-early', createdAt: date('2026-12-11') }),
    ]);
    const message = {
      createdAt: date('2026-12-13'),
      conversation: { buyerUserId: 'buyer-1' },
    };
    prisma.chatMessage.findMany
      .mockResolvedValueOnce([
        {
          ...message,
          clientMessageId: 'review-reply:review-1:1',
          text: 'Thank you!',
        },
        {
          ...message,
          clientMessageId: 'review-reply:wrong-buyer:2',
          text: 'Not their message',
        },
        {
          ...message,
          clientMessageId: 'endorsement-request:order-1:3',
          text: 'Would you endorse us?',
        },
      ])
      .mockResolvedValueOnce([
        {
          conversationId: 'a',
          senderUserId: 'buyer-1',
          createdAt: new Date('2026-12-07T10:00Z'),
        },
        {
          conversationId: 'a',
          senderUserId: 'seller-1',
          createdAt: new Date('2026-12-07T10:45Z'),
        },
        {
          conversationId: 'a',
          senderUserId: 'buyer-1',
          createdAt: new Date('2026-12-13T10:00Z'),
        },
        {
          conversationId: 'a',
          senderUserId: 'buyer-1',
          createdAt: new Date('2026-12-13T10:10Z'),
        },
        {
          conversationId: 'b',
          senderUserId: 'seller-1',
          createdAt: new Date('2026-12-13T10:20Z'),
        },
        {
          conversationId: 'a',
          senderUserId: 'seller-1',
          createdAt: new Date('2026-12-13T11:20Z'),
        },
      ]);
    const result = await service.snapshot('seller-1', 'profile-1', range);
    expect(result.feedback.responseMinutes).toBe(80);
    expect(result.feedback.previousResponseMinutes).toBe(45);
    expect(result.feedback.responseTrend?.map((day) => day.minutes)).toEqual([
      null,
      null,
      null,
      80,
      80,
      80,
      80,
    ]);
    expect(result.feedback.reviews[0]).toMatchObject({
      orderDisplayId: 'ORDER-1',
      storeReply: { comment: 'Thank you!' },
    });
    for (const entry of result.feedback.reviews.slice(1)) {
      expect(entry).toMatchObject({
        verifiedPurchase: false,
        orderDisplayId: null,
        storeReply: null,
      });
    }
    expect(result.engagement.endorsementDetails).toMatchObject([
      { orderId: 'order-1', status: 'Pending' },
    ]);
    expect(result.engagement.endorsementCandidates).toEqual([
      { orderId: 'order-2', customerId: 'buyer-1' },
    ]);
  });

  describe('conversation', () => {
    it('rejects guests and customers without an eligible paid purchase', async () => {
      await expect(
        service.conversation('seller-1', 'guest-123'),
      ).rejects.toThrow(BadRequestException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
      await expect(
        service.conversation('seller-1', 'other-buyer'),
      ).rejects.toThrow(NotFoundException);
      expect(prisma.conversation.findFirst).not.toHaveBeenCalled();
      prisma.commerceOrder.findMany.mockResolvedValue([
        order({ invoices: [{ status: 'OPEN' }] }),
      ]);
      await expect(service.conversation('seller-1', 'buyer-1')).rejects.toThrow(
        NotFoundException,
      );
      prisma.commerceOrder.findMany.mockResolvedValue([
        order({ fulfillments: [{ status: 'CANCELLED' }] }),
      ]);
      await expect(service.conversation('seller-1', 'buyer-1')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('rejects missing sellers without opening a transaction', async () => {
      prisma.vendorProfile.findUnique.mockResolvedValue(null);
      await expect(service.conversation('seller-1', 'buyer-1')).rejects.toThrow(
        NotFoundException,
      );
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('reuses the active thread through the advisory-lock helper after checking a seller-paid purchase', async () => {
      prisma.commerceOrder.findMany.mockResolvedValue([
        order({ paymentStatus: 'partial', invoices: [{ status: 'PAID' }] }),
      ]);
      prisma.conversation.findFirst.mockResolvedValue({ id: 'thread-1' });
      expect(await service.conversation('seller-1', 'buyer-1')).toEqual({
        id: 'thread-1',
      });
      expect(prisma.commerceOrder.findMany.mock.calls[0][0]).toMatchObject({
        where: {
          userId: 'buyer-1',
          items: { some: { vendorId: 'seller-1' } },
        },
        select: {
          invoices: {
            where: { vendorId: 'seller-1' },
            select: { status: true },
          },
        },
      });
      expect(prisma.$queryRaw).toHaveBeenCalled();
      expect(prisma.conversation.findFirst).toHaveBeenCalledWith({
        where: {
          buyerUserId: 'buyer-1',
          vendorProfileId: 'profile-1',
          status: { in: ['OPEN', 'PENDING'] },
        },
        orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      });
      expect(prisma.conversation.create).not.toHaveBeenCalled();
    });

    it('creates a thread when there is no active one', async () => {
      prisma.commerceOrder.findMany.mockResolvedValue([order()]);
      prisma.conversation.findFirst.mockResolvedValue(null);
      prisma.conversation.create.mockResolvedValue({ id: 'new-thread' });
      expect(await service.conversation('seller-1', 'buyer-1')).toEqual({
        id: 'new-thread',
      });
      expect(prisma.conversation.create).toHaveBeenCalledWith({
        data: {
          buyerUserId: 'buyer-1',
          vendorProfileId: 'profile-1',
          subject: 'Store enquiry',
          productId: undefined,
          productName: undefined,
        },
      });
    });
  });
});
