import { AdminOperationsService } from './admin-operations.service';

describe('AdminOperationsService', () => {
  it('calculates status, monthly revenue, and payment method analytics', async () => {
    const now = new Date();
    const service = new AdminOperationsService({
      commerceOrder: {
        groupBy: jest
          .fn()
          .mockResolvedValueOnce([
            {
              paymentStatus: 'paid',
              status: 'delivered',
              _count: { _all: 2 },
            },
            {
              paymentStatus: 'paid',
              status: 'cancelled',
              _count: { _all: 1 },
            },
            {
              paymentStatus: 'pending',
              status: 'pending',
              _count: { _all: 1 },
            },
            {
              paymentStatus: 'refunded',
              status: 'delivered',
              _count: { _all: 1 },
            },
          ])
          .mockResolvedValueOnce([
            {
              paymentMethod: 'card',
              paymentStatus: 'paid',
              _count: { _all: 2 },
            },
            {
              paymentMethod: 'card',
              paymentStatus: 'failed',
              _count: { _all: 1 },
            },
          ]),
        count: jest
          .fn()
          .mockResolvedValueOnce(5)
          .mockResolvedValueOnce(4)
          .mockResolvedValueOnce(1)
          .mockResolvedValueOnce(2)
          .mockResolvedValueOnce(2),
        aggregate: jest
          .fn()
          .mockResolvedValueOnce({ _sum: { total: 1300 } })
          .mockResolvedValueOnce({ _sum: { total: 300 } })
          .mockResolvedValueOnce({ _sum: { total: 700 } })
          .mockResolvedValueOnce({ _sum: { total: 100 } }),
        findMany: jest.fn().mockResolvedValue([
          {
            createdAt: now,
            status: 'delivered',
            paymentStatus: 'paid',
            total: 400,
          },
        ]),
      },
    } as never);

    await expect(service.financeSummary()).resolves.toMatchObject({
      transactionCount: 5,
      statusCounts: {
        PAID: 2,
        CANCELLED: 1,
        PENDING: 1,
        REFUNDED: 1,
      },
      orderStatusCounts: { DELIVERED: 3, CANCELLED: 1, PENDING: 1 },
      paidOrders: 4,
      grossMerchandiseValue: 1300,
      recordedRefundsAndCancellations: 300,
      netRevenue: 1000,
      averageOrderValue: 250,
      failedPaymentRate: 20,
      newTransactionsThisMonth: 2,
      paidOrdersThisMonth: 2,
      grossMerchandiseValueThisMonth: 700,
      netRevenueThisMonth: 600,
      paymentMethods: [
        {
          method: 'card',
          attempts: 3,
          successful: 2,
          failed: 1,
          successRate: 66.67,
        },
      ],
      revenueTrend: expect.arrayContaining([
        expect.objectContaining({
          date: new Intl.DateTimeFormat('en-CA', {
            timeZone: 'Africa/Lagos',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
          }).format(now),
          transactions: 1,
          paidOrders: 1,
          gmv: 400,
          netRevenue: 400,
        }),
      ]),
      revenueTrendTruncated: false,
    });
  });

  it('filters cancelled orders and treats date-only end dates as inclusive Lagos days', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const transaction = jest.fn().mockResolvedValue([[], 0]);
    const service = new AdminOperationsService({
      commerceOrder: {
        findMany,
        count: jest.fn().mockResolvedValue(0),
      },
      adminTransactionReview: {
        findMany: jest.fn().mockResolvedValue([]),
      },
      $transaction: transaction,
    } as never);

    await service.listTransactions({
      status: 'cancelled',
      from: '2026-06-01',
      to: '2026-06-02',
      page: 1,
      pageSize: 25,
    });

    expect(findMany.mock.calls[0][0].where.AND).toEqual(
      expect.arrayContaining([
        {
          OR: [
            { paymentStatus: { contains: 'cancel', mode: 'insensitive' } },
            { status: { contains: 'cancel', mode: 'insensitive' } },
          ],
        },
        {
          createdAt: {
            gte: new Date('2026-05-31T23:00:00.000Z'),
            lt: new Date('2026-06-02T23:00:00.000Z'),
          },
        },
      ]),
    );
    expect(findMany.mock.calls[0][0].select.fulfillments.select.deliveryRequest).toBeDefined();
  });

  it('uses the recorded ETA and request timestamps for delivery metrics', async () => {
    const now = new Date();
    const service = new AdminOperationsService({
      deliveryRequest: {
        count: jest.fn().mockResolvedValue(2),
        findMany: jest.fn().mockResolvedValue([
          {
            status: 'delivered',
            etaMinutes: 45,
            createdAt: new Date(now.getTime() - 30 * 60 * 1000),
            updatedAt: now,
            rider: { id: 'rider-1' },
          },
          {
            status: 'pending',
            etaMinutes: 45,
            createdAt: new Date(now.getTime() - 60 * 60 * 1000),
            updatedAt: new Date(now.getTime() - 31 * 60 * 1000),
            rider: {},
          },
        ]),
      },
    } as never);

    await expect(service.deliveryMetrics()).resolves.toMatchObject({
      totalDeliveries: 2,
      delayedDeliveries: 1,
      cancelledDeliveries: 0,
      statusCounts: { DELIVERED: 1, PENDING: 1 },
      onTimeRate: 100,
      averagePickupToDeliveryMinutes: null,
      dataCoverage: {
        deliveryCompletionTimestamps: false,
        pickupTimestamps: false,
        onTimeUsesRequestEta: true,
        metricsTruncated: false,
      },
      metricsTruncated: false,
    });
  });

  it('flags only non-terminal deliveries that exceed the stuck-order thresholds', async () => {
    const now = new Date();
    const service = new AdminOperationsService({
      deliveryRequest: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'delivered-1',
            status: 'delivered',
            updatedAt: new Date(now.getTime() - 3 * 60 * 60 * 1000),
            rider: { id: 'rider-1' },
            fulfillment: { order: { id: 'order-1' } },
          },
          {
            id: 'unassigned-1',
            status: 'pending',
            updatedAt: new Date(now.getTime() - 31 * 60 * 1000),
            rider: {},
            fulfillment: { order: { id: 'order-2' } },
          },
          {
            id: 'unassigned-2',
            status: 'pending',
            updatedAt: new Date(now.getTime() - 20 * 60 * 1000),
            rider: {},
            fulfillment: { order: { id: 'order-3' } },
          },
        ]),
      },
    } as never);

    await expect(service.listDeliveries()).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'delivered-1', stuck: false }),
        expect.objectContaining({ id: 'unassigned-1', stuck: true, unassigned: true }),
        expect.objectContaining({ id: 'unassigned-2', stuck: false, unassigned: true }),
      ]),
    );
  });

  it('calculates partner delivery counts from assigned rider and agency records', async () => {
    const now = new Date();
    const service = new AdminOperationsService({
      adminDeliveryPartner: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'rider-1', type: 'RIDER', name: 'Rider One' },
          { id: 'agency-1', type: 'AGENCY', name: 'Agency One' },
        ]),
      },
      deliveryRequest: {
        findMany: jest.fn().mockResolvedValue([
          {
            status: 'delivered',
            etaMinutes: 60,
            createdAt: new Date(now.getTime() - 30 * 60 * 1000),
            updatedAt: now,
            rider: {
              id: 'rider-1',
              agency: { id: 'agency-1' },
            },
          },
          {
            status: 'out_for_delivery',
            etaMinutes: 60,
            createdAt: new Date(now.getTime() - 10 * 60 * 1000),
            updatedAt: now,
            rider: {
              id: 'rider-1',
              agency: { id: 'agency-1' },
            },
          },
        ]),
      },
    } as never);

    await expect(service.partners()).resolves.toEqual([
      expect.objectContaining({
        id: 'rider-1',
        metrics: expect.objectContaining({
          deliveries: 2,
          completedDeliveries: 1,
          activeRiders: 1,
          averageDeliveryMinutes: 30,
          onTimeRate: 100,
          rating: null,
        }),
      }),
      expect.objectContaining({
        id: 'agency-1',
        metrics: expect.objectContaining({
          deliveries: 2,
          completedDeliveries: 1,
          activeRiders: 1,
          averageDeliveryMinutes: 30,
          onTimeRate: 100,
          rating: null,
        }),
      }),
    ]);
  });
});
