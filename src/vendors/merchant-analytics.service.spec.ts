import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  ValidationPipe,
} from '@nestjs/common';
import type { AuthenticatedRequest } from '../auth/guards/authenticated-request';
import { MerchantAnalyticsController } from './merchant-analytics.controller';
import { MerchantAnalyticsQueryDto } from './dto/merchant-analytics-query.dto';
import {
  analyticsRange,
  analyticsStatus,
  MerchantAnalyticsService,
} from './merchant-analytics.service';

jest.mock('prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

const date = (value: string) => new Date(`${value}T12:00:00Z`);
const query = { from: '2026-12-10', to: '2026-12-16' };
function product(overrides: Record<string, unknown> = {}) {
  return {
    id: 'product-1',
    vendorProfileId: 'profile-1',
    category: 'Drinkware',
    mainCategory: null,
    subCategories: [],
    name: 'Mug',
    description: null,
    quantity: 3,
    unitPrice: 100,
    imageUrls: ['https://example.com/mug.png'],
    status: 'ACTIVE',
    createdAt: date('2026-10-01'),
    updatedAt: date('2026-12-01'),
    variants: [{ color: 'Sage', quantity: 3 }],
    specifications: {},
    _count: { likes: 8, reviews: 0 },
    reviews: [],
    offers: [],
    scrolls: [],
    ...overrides,
  };
}
function order(overrides: Record<string, unknown> = {}) {
  return {
    id: 'order-1',
    createdAt: date('2026-12-12'),
    status: 'confirmed',
    paymentStatus: 'paid',
    userId: 'buyer-1',
    user: { id: 'buyer-1', firstName: 'Maya', lastName: 'Patel' },
    guestFirstName: null,
    guestLastName: null,
    guestEmail: null,
    guestPhone: null,
    invoices: [],
    fulfillments: [{ status: 'processing' }],
    // The order itself may contain other merchants; the DB query selects only this merchant's lines.
    items: [
      {
        id: 'item-1',
        productId: 'product-1',
        name: 'Mug',
        subtitle: '300 ml / Sage',
        imageUri: 'https://example.com/order-mug.png',
        quantity: 2,
        unitPrice: 100,
        originalPrice: 120,
        selectedVariants: { Color: 'Sage' },
        selectedColor: null,
        selectedSize: null,
        appliedOfferId: null,
      },
    ],
    total: 99999,
    ...overrides,
  };
}

describe('MerchantAnalyticsService', () => {
  const prisma = {
    vendorProfile: { findUnique: jest.fn() },
    product: { findMany: jest.fn() },
    commerceOrder: { findMany: jest.fn() },
    commerceOrderItem: { groupBy: jest.fn() },
    productReview: { groupBy: jest.fn() },
    wallet: { findUnique: jest.fn() },
    offer: { findMany: jest.fn() },
    merchantContent: { findMany: jest.fn() },
  };
  const customerAnalytics = { snapshot: jest.fn() };
  const service = new MerchantAnalyticsService(
    prisma as never,
    customerAnalytics as never,
  );
  beforeEach(() => {
    jest.resetAllMocks();
    prisma.vendorProfile.findUnique.mockResolvedValue({ id: 'profile-1' });
    prisma.product.findMany.mockResolvedValue([product()]);
    prisma.commerceOrder.findMany.mockResolvedValue([]);
    prisma.commerceOrderItem.groupBy.mockResolvedValue([]);
    prisma.productReview.groupBy.mockResolvedValue([]);
    prisma.wallet.findUnique.mockResolvedValue(null);
    prisma.offer.findMany.mockResolvedValue([]);
    prisma.merchantContent.findMany.mockResolvedValue([]);
    customerAnalytics.snapshot.mockResolvedValue({
      summary: {
        totalCustomers: 0,
        newCustomers: 0,
        returningCustomers: 0,
        buyers: 0,
        previousBuyers: 0,
        averageSpend: 0,
        repeatRate: 0,
      },
      growth: [],
      customers: [],
      locations: [],
      engagement: {
        followers: null,
        newFollowers: null,
        lovedOrSaved: null,
        loyaltyPoints: null,
        redeemedPoints: null,
        endorsements: null,
        newEndorsements: null,
      },
      feedback: {
        averageRating: null,
        reviewCount: 0,
        reviews: [],
        needsResponse: [],
      },
    });
  });

  it('scopes every source to the owner and uses seller lines rather than the mixed order total', async () => {
    prisma.commerceOrder.findMany.mockResolvedValue([order()]);
    const result = await service.snapshot('seller-1', query);
    expect(result.summary).toMatchObject({
      revenue: 200,
      totalSales: 2,
      totalOrders: 1,
    });
    expect(result.orders[0].amount).toBe(200);
    expect(result.orders[0].items).toEqual([
      {
        id: 'item-1',
        name: 'Mug',
        subtitle: '300 ml / Sage',
        imageUrl: 'https://example.com/order-mug.png',
        unitPrice: 100,
        quantity: 2,
      },
    ]);
    expect(result.products[0].variants[0]).toMatchObject({
      label: 'Sage',
      unitsSold: 2,
      stock: 3,
    });
    expect(prisma.vendorProfile.findUnique).toHaveBeenCalledWith({
      where: { userId: 'seller-1' },
      select: { id: true },
    });
    expect(prisma.product.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { vendorProfileId: 'profile-1', status: { not: 'DELETED' } },
      }),
    );
    const [orderQuery] = prisma.commerceOrder.findMany.mock.calls[0] as [
      Record<string, unknown>,
    ];
    expect(orderQuery.where).toMatchObject({
      items: { some: { vendorId: 'seller-1' } },
    });
    expect(orderQuery.include).toMatchObject({
      items: { where: { vendorId: 'seller-1' } },
      invoices: { where: { vendorId: 'seller-1' } },
      fulfillments: { where: { vendorId: 'seller-1' } },
    });
    const [lastSaleQuery] = prisma.commerceOrderItem.groupBy.mock.calls[0] as [
      Record<string, unknown>,
    ];
    expect(lastSaleQuery.where).toMatchObject({
      vendorId: 'seller-1',
      order: {
        AND: expect.arrayContaining([
          {
            OR: [
              {
                fulfillments: {
                  some: {
                    vendorId: 'seller-1',
                    status: {
                      notIn: expect.arrayContaining([
                        'cancelled',
                        'returned',
                      ]) as unknown,
                      mode: 'insensitive',
                    },
                  },
                },
              },
              {
                fulfillments: { none: { vendorId: 'seller-1' } },
                status: {
                  notIn: expect.arrayContaining([
                    'cancelled',
                    'returned',
                  ]) as unknown,
                  mode: 'insensitive',
                },
              },
            ],
          },
        ]) as unknown,
      },
    });
  });

  it('exposes seller fulfilment milestones and invoice fees without crossing merchant boundaries', async () => {
    prisma.commerceOrder.findMany.mockResolvedValue([
      order({
        _count: { items: 2 },
        deliveryFee: 9000,
        invoices: [{ status: 'PAID', deliveryFee: 40 }],
        deliveryAddress: 'Warehouse, Lagos, Nigeria',
        issues: [
          { itemId: 'item-1', status: 'reported', type: 'damaged' },
          { itemId: 'other', type: 'unrelated', status: 'reported' },
          { itemId: null, type: 'whole-order', status: 'reported' },
        ],
        returnRequests: [{ reason: 'Damaged in transit', status: 'requested' }],
        fulfillments: [
          {
            status: 'ready_for_pickup',
            history: [{ status: 'accepted', createdAt: date('2026-12-12') }],
            deliveryRequest: {
              status: 'assigned',
              rider: { name: 'Maya', phone: 'private' },
              createdAt: date('2026-12-12'),
              etaMinutes: 30,
            },
          },
        ],
      }),
      order({ id: 'mixed', _count: { items: 2 }, deliveryFee: 2000 }),
      order({
        id: 'pickup',
        _count: { items: 1 },
        deliveryFee: 0,
        deliveryAddress: 'Store pickup',
      }),
      order({
        id: 'prior',
        createdAt: date('2026-12-05'),
        paymentStatus: 'pending',
        fulfillments: [{ status: 'cancelled' }],
      }),
    ]);
    const result = await service.snapshot('seller-1', query);
    expect(result.orders[0]).toMatchObject({
      amount: 200,
      deliveryMethod: 'delivery',
      deliveryArea: 'Lagos, Nigeria',
      deliveryFee: 40,
      rawStatus: 'ready',
      status: 'processing',
      history: [
        { status: 'processing', createdAt: '2026-12-12T12:00:00.000Z' },
      ],
      dueAt: '2026-12-12T12:30:00.000Z',
      rider: 'Maya',
      trackingStatus: 'assigned',
      issues: [{ type: 'damaged', status: 'reported' }],
      returns: [{ reason: 'Damaged in transit', status: 'requested' }],
    });
    expect(result.orders[1].deliveryFee).toBeNull();
    expect(result.orders[2]).toMatchObject({
      deliveryMethod: 'pickup',
      deliveryFee: 0,
    });
    expect(result.summary.previousOrders).toBe(1);
    expect(result.previousOrderSignals[0].rawStatus).toBe('rejected');
    expect(result.previousOrderSignals[0]).not.toHaveProperty('customerId');
    expect(prisma.commerceOrder.findMany.mock.calls[0][0]).toMatchObject({
      include: {
        returnRequests: {
          where: { items: { some: { orderItem: { vendorId: 'seller-1' } } } },
        },
      },
    });
  });

  it('excludes unpaid and rejected seller sales and counts a paid direct invoice even while other sellers await payment', async () => {
    prisma.commerceOrder.findMany.mockResolvedValue([
      order({ id: 'unpaid', paymentStatus: 'pending' }),
      order({ id: 'rejected', fulfillments: [{ status: 'rejected' }] }),
      order({ id: 'returned', fulfillments: [{ status: 'returned' }] }),
      order({
        id: 'direct-paid',
        paymentStatus: 'partial',
        invoices: [{ status: 'PAID' }],
      }),
      order({
        id: 'own-unpaid',
        paymentStatus: 'paid',
        invoices: [{ status: 'OPEN' }],
      }),
    ]);
    const result = await service.snapshot('seller-1', query);
    expect(result.summary).toMatchObject({
      revenue: 200,
      totalSales: 2,
      totalOrders: 5,
    });
    expect(result.customers).toHaveLength(1);
    expect(result.customers[0]).toMatchObject({ orders: 1, totalSpent: 200 });
    expect(
      result.orders.find((row) => row.id === 'own-unpaid')?.paymentStatus,
    ).toBe('pending');
    expect(result.orderStatuses.reduce((sum, row) => sum + row.count, 0)).toBe(
      5,
    );
    expect(
      result.orderStatuses.find((row) => row.status === 'returned_or_cancelled')
        ?.count,
    ).toBe(2);
  });

  it('compares the full immediately prior period, zero-fills daily chart data, and keeps current inventory separate', async () => {
    prisma.commerceOrder.findMany.mockResolvedValue([
      order(),
      order({ id: 'previous', createdAt: date('2026-12-05') }),
    ]);
    prisma.product.findMany.mockResolvedValue([
      product(),
      product({ id: 'draft', status: 'DRAFT', quantity: 0 }),
    ]);
    const result = await service.snapshot('seller-1', query);
    expect(result.range).toEqual({
      from: '2026-12-10',
      to: '2026-12-16',
      previousFrom: '2026-12-03',
      previousTo: '2026-12-09',
    });
    expect(result.summary).toMatchObject({
      revenue: 200,
      previousRevenue: 200,
      previousUnitsSold: 2,
      outOfStock: 0,
      lowStock: 1,
    });
    expect(result.products[0]).toMatchObject({
      unitsSold: 2,
      previousUnitsSold: 2,
    });
    expect(result.salesTrend).toHaveLength(7);
    expect(result.salesTrend[0]).toEqual({
      date: '2026-12-10',
      unitsSold: 0,
      revenue: 0,
      orders: 0,
    });
    expect(result.salesTrend[2]).toEqual({
      date: '2026-12-12',
      unitsSold: 2,
      revenue: 200,
      orders: 1,
    });
  });

  it('returns unavailable events as null and only exposes pending withdrawal amounts', async () => {
    prisma.wallet.findUnique.mockResolvedValue({
      transactions: [{ amount: -1200 }, { amount: 300 }],
    });
    const result = await service.snapshot('seller-1', query);
    expect(result.products[0]).toMatchObject({
      views: null,
      saves: null,
      addToCart: null,
      conversion: null,
      shares: null,
      stockHistory: null,
      loves: 8,
    });
    expect(result.payout).toEqual({ pendingAmount: 1500, nextPayoutAt: null });
    expect(prisma.wallet.findUnique).toHaveBeenCalledWith({
      where: { userId: 'seller-1' },
      select: {
        transactions: {
          where: { type: 'WITHDRAWAL', status: 'PENDING' },
          select: { amount: true },
        },
      },
    });
  });

  it('aggregates only paid, non-returned offer-attributed sales and keeps missing views unavailable', async () => {
    prisma.offer.findMany.mockResolvedValue([
      {
        id: 'offer-1',
        name: 'Mug discount',
        description: 'Summer promotion',
        stockLimit: 10,
        type: 'PRICE_DISCOUNT',
        status: 'ACTIVE',
        startsAt: date('2026-12-01'),
        endsAt: date('2026-12-31'),
        products: [{ product: { id: 'product-1', name: 'Mug' } }],
      },
    ]);
    prisma.commerceOrder.findMany.mockResolvedValue([
      order({ id: 'prior', createdAt: date('2026-12-04') }),
      order({
        items: [
          {
            id: 'item-1',
            productId: 'product-1',
            quantity: 2,
            unitPrice: 100,
            originalPrice: 120,
            selectedVariants: {},
            selectedColor: null,
            selectedSize: null,
            appliedOfferId: 'offer-1',
          },
        ],
      }),
      order({
        id: 'unpaid',
        paymentStatus: 'pending',
        items: [
          {
            id: 'item-2',
            productId: 'product-1',
            quantity: 5,
            unitPrice: 100,
            originalPrice: 120,
            selectedVariants: {},
            selectedColor: null,
            selectedSize: null,
            appliedOfferId: 'offer-1',
          },
        ],
      }),
      order({
        id: 'returned',
        fulfillments: [{ status: 'returned' }],
        items: [
          {
            id: 'item-3',
            productId: 'product-1',
            quantity: 3,
            unitPrice: 100,
            originalPrice: 120,
            selectedVariants: {},
            selectedColor: null,
            selectedSize: null,
            appliedOfferId: 'offer-1',
          },
        ],
      }),
    ]);
    const result = await service.snapshot('seller-1', query);
    expect(result.offers[0]).toMatchObject({
      id: 'offer-1',
      name: 'Mug discount',
      description: 'Summer promotion',
      stockLimit: 10,
      previousRevenue: 200,
      status: 'ACTIVE',
      productIds: ['product-1'],
      productNames: ['Mug'],
      views: null,
      orders: 1,
      unitsSold: 2,
      revenue: 200,
      discountGiven: 40,
      conversion: null,
    });
    expect(
      result.offers[0].dailyTrend.find((day) => day.date === '2026-12-12'),
    ).toMatchObject({
      orders: 1,
      unitsSold: 2,
      revenue: 200,
    });
    expect(result.offers[0].customers).toMatchObject([
      { id: 'buyer-1', name: 'Maya Patel', revenue: 200, unitsSold: 2 },
    ]);
    expect(result.orders[0].promotionTypes).toEqual(['offer']);
  });

  it('returns current Scroll engagement and approval history while leaving untracked performance null', async () => {
    prisma.merchantContent.findMany.mockResolvedValue([
      {
        id: 'scroll-1',
        title: 'Morning coffee',
        caption: 'A quiet morning',
        mediaUrl: 'https://example.test/video.mp4',
        coverUrl: 'https://example.test/cover.jpg',
        scrollStatus: 'LIVE',
        createdAt: date('2026-12-10'),
        reviewedAt: date('2026-12-11'),
        shareCount: 7,
        _count: { likes: 9, comments: 2 },
        products: [
          {
            id: 'product-1',
            name: 'Mug',
            unitPrice: 100,
            imageUrls: ['https://example.test/mug.jpg'],
          },
        ],
        comments: [
          {
            body: 'Lovely mug',
            createdAt: date('2026-12-12'),
            user: { firstName: 'Maya', lastName: 'Patel' },
          },
        ],
      },
    ]);
    const result = await service.snapshot('seller-1', query);
    expect(result.scrolls).toEqual([
      {
        id: 'scroll-1',
        title: 'Morning coffee',
        caption: 'A quiet morning',
        mediaUrl: 'https://example.test/video.mp4',
        coverUrl: 'https://example.test/cover.jpg',
        status: 'LIVE',
        createdAt: date('2026-12-10').toISOString(),
        reviewedAt: date('2026-12-11').toISOString(),
        products: [
          {
            id: 'product-1',
            name: 'Mug',
            unitPrice: 100,
            imageUrl: 'https://example.test/mug.jpg',
          },
        ],
        views: null,
        orders: null,
        revenue: null,
        watchThrough: null,
        likes: 9,
        shares: 7,
        comments: 2,
        topComments: [
          {
            customerName: 'Maya Patel',
            body: 'Lovely mug',
            createdAt: date('2026-12-12').toISOString(),
          },
        ],
        approvalHistory: [
          { label: 'Submitted', date: date('2026-12-10').toISOString() },
          {
            label: 'Approved and published',
            date: date('2026-12-11').toISOString(),
          },
        ],
      },
    ]);
    expect(prisma.merchantContent.findMany.mock.calls[0][0]).toMatchObject({
      where: { merchantId: 'profile-1', kind: 'SCROLL' },
      include: { _count: { select: { likes: true, comments: true } } },
    });
  });

  it('deduplicates guest customers using private identifiers without exposing their contact details', async () => {
    prisma.commerceOrder.findMany.mockResolvedValue([
      order({
        id: 'guest-1',
        userId: null,
        user: null,
        guestEmail: 'MAYA@example.com',
      }),
      order({
        id: 'guest-2',
        userId: null,
        user: null,
        guestEmail: 'maya@example.com',
      }),
    ]);
    const result = await service.snapshot('seller-1', query);
    expect(result.customers).toHaveLength(1);
    expect(result.customers[0].orders).toBe(2);
    expect(result.customers[0].id).not.toContain('@');
    expect(JSON.stringify(result)).not.toContain('@example.com');
  });

  it('includes customer analytics scoped to the seller and range through endExclusive', async () => {
    const range = analyticsRange(query);
    await service.snapshot('seller-1', query);
    expect(customerAnalytics.snapshot).toHaveBeenCalledWith(
      'seller-1',
      'profile-1',
      expect.objectContaining({
        start: range.start,
        endExclusive: range.endExclusive,
        previousStart: range.previousStart,
        from: range.from,
        days: range.days,
      }),
    );
  });

  it('rejects accounts without a vendor profile before fetching store data', async () => {
    prisma.vendorProfile.findUnique.mockResolvedValue(null);
    await expect(service.snapshot('buyer', query)).rejects.toThrow(
      NotFoundException,
    );
    expect(prisma.product.findMany).not.toHaveBeenCalled();
  });
});

describe('merchant analytics boundary', () => {
  it('normalizes cancelled and canceled legacy fulfillments consistently', () => {
    for (const status of [
      'cancelled',
      'canceled',
      'CANCELLED',
      'rejected',
      'returned',
    ]) {
      expect(analyticsStatus(status)).toBe('returned_or_cancelled');
    }
  });
  it('blocks another owner before calling the service', () => {
    const analytics = { snapshot: jest.fn() };
    const customers = { conversation: jest.fn() };
    const controller = new MerchantAnalyticsController(
      analytics as never,
      customers as never,
    );
    expect(() =>
      controller.get(
        { user: { sub: 'other' } } as AuthenticatedRequest,
        'seller-1',
        {},
      ),
    ).toThrow(ForbiddenException);
    expect(analytics.snapshot).not.toHaveBeenCalled();
    expect(() =>
      controller.conversation(
        { user: { sub: 'other' } } as AuthenticatedRequest,
        'seller-1',
        'buyer-1',
      ),
    ).toThrow(ForbiddenException);
    expect(customers.conversation).not.toHaveBeenCalled();
  });

  it('validates calendar dates and rejects reversed and excessive ranges', () => {
    expect(() => analyticsRange({ to: 'invalid' })).toThrow(
      BadRequestException,
    );
    expect(() =>
      analyticsRange({ from: '2026-02-30', to: '2026-03-04' }),
    ).toThrow(BadRequestException);
    expect(() =>
      analyticsRange({ from: '2026-12-17', to: '2026-12-16' }),
    ).toThrow(BadRequestException);
    expect(() =>
      analyticsRange({ from: '2025-01-01', to: '2026-12-16' }),
    ).toThrow(BadRequestException);
    expect(analyticsRange({ from: '2024-01-01', to: '2024-12-31' }).days).toBe(
      366,
    );
  });

  it('rejects unsupported query parameters and timestamp inputs at the HTTP validation boundary', async () => {
    const pipe = new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    });
    await expect(
      pipe.transform(
        { from: '2026-12-01T00:00:00Z' },
        { type: 'query', metatype: MerchantAnalyticsQueryDto },
      ),
    ).rejects.toThrow(BadRequestException);
    await expect(
      pipe.transform(
        { ownerId: 'other' },
        { type: 'query', metatype: MerchantAnalyticsQueryDto },
      ),
    ).rejects.toThrow(BadRequestException);
  });
});
