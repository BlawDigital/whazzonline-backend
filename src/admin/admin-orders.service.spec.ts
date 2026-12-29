import { ConflictException, BadRequestException } from '@nestjs/common';
import { AdminOrdersService } from './admin-orders.service';

describe('AdminOrdersService', () => {
  const transaction = {
    $queryRaw: jest.fn(),
    commerceOrder: {
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    sellerFulfillment: {
      findUnique: jest.fn(),
      updateMany: jest.fn(),
      findMany: jest.fn(),
    },
    sellerFulfillmentEvent: {
      create: jest.fn(),
    },
    goodsInvoice: {
      findFirst: jest.fn(),
    },
    deliveryRequest: {
      updateMany: jest.fn(),
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    adminAuditEvent: {
      create: jest.fn(),
    },
  };
  const prisma = {
    $transaction: jest.fn(),
    returnRequest: {
      count: jest.fn(),
    },
    commerceOrder: {
      groupBy: jest.fn(),
      findMany: jest.fn(),
      findUnique: jest.fn(),
      count: jest.fn(),
    },
  };
  const service = new AdminOrdersService(prisma as never);

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.$transaction.mockImplementation(
      (callback: (tx: typeof transaction) => Promise<unknown>) =>
        callback(transaction),
    );
  });

  it('summarizes normalized order states and recent daily activity', async () => {
    prisma.commerceOrder.groupBy.mockResolvedValue([
      { status: 'confirmed', _count: { _all: 2 } },
      { status: 'delivered', _count: { _all: 1 } },
    ]);
    prisma.returnRequest.count.mockResolvedValue(2);
    prisma.commerceOrder.findMany.mockResolvedValue([
      {
        createdAt: new Date(),
        status: 'delivered',
        paymentStatus: 'paid',
        total: 2500,
      },
    ]);

    await expect(service.summary()).resolves.toMatchObject({
      totalOrders: 3,
      statusCounts: { pending: 2, delivered: 1 },
      returnRequests: 2,
      trend: expect.arrayContaining([
        expect.objectContaining({ orders: 1, delivered: 1, paidRevenue: 2500 }),
      ]),
    });
  });

  it('limits summary counts and trends to an explicit reporting period', async () => {
    prisma.commerceOrder.groupBy.mockResolvedValue([
      { status: 'delivered', _count: { _all: 1 } },
    ]);
    prisma.returnRequest.count.mockResolvedValue(0);
    prisma.commerceOrder.findMany.mockResolvedValue([]);

    await expect(
      service.summary({ from: '2026-04-02', to: '2026-04-04' }),
    ).resolves.toMatchObject({
      totalOrders: 1,
      trend: expect.arrayContaining([
        { date: '2026-04-02', orders: 0, delivered: 0, paidRevenue: 0 },
        { date: '2026-04-04', orders: 0, delivered: 0, paidRevenue: 0 },
      ]),
    });

    const expectedRange = {
      gte: new Date('2026-04-02T00:00:00.000Z'),
      lt: new Date('2026-04-05T00:00:00.000Z'),
    };
    expect(prisma.commerceOrder.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({ where: { createdAt: expectedRange } }),
    );
    expect(prisma.returnRequest.count).toHaveBeenCalledWith({
      where: { createdAt: expectedRange },
    });
    expect(prisma.commerceOrder.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { createdAt: expectedRange } }),
    );
  });

  it('rejects invalid amount ranges before querying orders', async () => {
    await expect(
      service.list({ page: 1, pageSize: 25, minAmount: 100, maxAmount: 50 }),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(prisma.commerceOrder.findMany).not.toHaveBeenCalled();
  });

  it('rejects fulfillment transitions that skip required states', async () => {
    transaction.commerceOrder.findUnique.mockResolvedValue({
      id: 'order-1',
      status: 'processing',
      userId: null,
      items: [
        {
          productId: 'product-1',
          vendorId: 'vendor-1',
          quantity: 1,
        },
      ],
    });
    transaction.sellerFulfillment.findUnique.mockResolvedValue({
      id: 'fulfillment-1',
      status: 'processing',
    });

    await expect(
      service.updateStatus('admin-1', 'order-1', {
        vendorId: 'vendor-1',
        status: 'delivered',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('updates tracking and returns email notification status after a valid transition', async () => {
    const previousApiKey = process.env.RESEND_API_KEY;
    const previousFrom = process.env.EMAIL_FROM;
    const fetchSpy = jest
      .spyOn(global, 'fetch')
      .mockResolvedValue({ ok: true } as Response);
    process.env.RESEND_API_KEY = 'test-resend-key';
    process.env.EMAIL_FROM = 'Admin <admin@example.com>';

    transaction.commerceOrder.findUnique.mockResolvedValue({
      id: 'order-1',
      status: 'ready',
      userId: 'customer-1',
      items: [{ productId: 'product-1', vendorId: 'vendor-1', quantity: 1 }],
    });
    transaction.sellerFulfillment.findUnique.mockResolvedValue({
      id: 'fulfillment-1',
      status: 'ready',
    });
    transaction.goodsInvoice.findFirst.mockResolvedValue(null);
    transaction.sellerFulfillment.updateMany.mockResolvedValue({ count: 1 });
    transaction.deliveryRequest.updateMany.mockResolvedValue({ count: 1 });
    transaction.deliveryRequest.findUnique.mockResolvedValue({ id: 'delivery-1' });
    transaction.deliveryRequest.update.mockResolvedValue({});
    transaction.sellerFulfillmentEvent.create.mockResolvedValue({});
    transaction.sellerFulfillment.findMany.mockResolvedValue([
      { status: 'out_for_delivery' },
    ]);
    transaction.commerceOrder.update.mockResolvedValue({});
    transaction.adminAuditEvent.create.mockResolvedValue({});
    prisma.commerceOrder.findUnique.mockResolvedValue({
      id: 'order-1',
      status: 'out_for_delivery',
      guestEmail: null,
      user: {
        id: 'customer-1',
        firstName: 'Test',
        lastName: 'Customer',
        email: 'customer@example.com',
        phone: null,
      },
      items: [],
      fulfillments: [
        {
          id: 'fulfillment-1',
          vendorId: 'vendor-1',
          status: 'out_for_delivery',
          history: [],
          deliveryRequest: {
            id: 'delivery-1',
            trackingCode: 'TRACK-123',
          },
        },
      ],
    });

    try {
      await expect(
        service.updateStatus('admin-1', 'order-1', {
          vendorId: 'vendor-1',
          status: 'out_for_delivery',
          trackingCode: 'TRACK-123',
          notifyCustomer: true,
        }),
      ).resolves.toMatchObject({
        customerNotification: { status: 'sent' },
        fulfillments: [
          { deliveryRequest: { trackingCode: 'TRACK-123' } },
        ],
      });
      expect(transaction.deliveryRequest.update).toHaveBeenCalledWith({
        where: { id: 'delivery-1' },
        data: { trackingCode: 'TRACK-123' },
      });
      expect(fetchSpy).toHaveBeenCalledWith(
        'https://api.resend.com/emails',
        expect.objectContaining({ method: 'POST' }),
      );
    } finally {
      fetchSpy.mockRestore();
      if (previousApiKey === undefined) delete process.env.RESEND_API_KEY;
      else process.env.RESEND_API_KEY = previousApiKey;
      if (previousFrom === undefined) delete process.env.EMAIL_FROM;
      else process.env.EMAIL_FROM = previousFrom;
    }
  });
});
