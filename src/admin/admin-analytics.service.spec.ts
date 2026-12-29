import { AdminAnalyticsService } from './admin-analytics.service';

describe('AdminAnalyticsService', () => {
  it('uses the default signup count for the last-30-days metric', async () => {
    const service = new AdminAnalyticsService({
      user: {
        count: jest.fn()
          .mockResolvedValueOnce(10)
          .mockResolvedValueOnce(8)
          .mockResolvedValueOnce(6)
          .mockResolvedValueOnce(2)
          .mockResolvedValueOnce(3),
        findMany: jest.fn().mockResolvedValue([]),
      },
      commerceOrder: {
        groupBy: jest.fn().mockResolvedValue([]),
      },
    } as never);

    await expect(service.users()).resolves.toMatchObject({
      newUsersLast30Days: 3,
      newUsersInRange: 3,
    });
  });

  it('marks product-view and cart funnel steps unavailable when they are not stored', async () => {
    const service = new AdminAnalyticsService({
      user: {
        count: jest.fn()
          .mockResolvedValueOnce(6)
          .mockResolvedValueOnce(5),
      },
      commerceOrder: {
        groupBy: jest.fn()
          .mockResolvedValueOnce([
            { userId: 'buyer-1', _count: { _all: 2 } },
            { userId: 'buyer-2', _count: { _all: 1 } },
            { userId: 'buyer-3', _count: { _all: 1 } },
          ])
          .mockResolvedValueOnce([
            { userId: 'buyer-1', _count: { _all: 2 } },
            { userId: 'buyer-2', _count: { _all: 1 } },
          ]),
        count: jest.fn().mockResolvedValue(3),
        aggregate: jest.fn().mockResolvedValue({ _sum: { total: 25000 } }),
      },
      $queryRaw: jest.fn().mockResolvedValue([{
        date: new Date().toISOString().slice(0, 10),
        orders: 3,
        sales: 25000,
      }]),
    } as never);

    await expect(service.purchasers()).resolves.toMatchObject({
      totalBuyers: 6,
      uniquePurchasers: 2,
      paidOrders: 3,
      repeatPurchasers: 1,
      funnel: {
        activeUsers: 5,
        viewedProduct: null,
        addedToCart: null,
        ordered: 3,
        paid: 2,
      },
      dataCoverage: { productViews: false, cartEvents: false },
      purchaseTrend: expect.arrayContaining([
        expect.objectContaining({ orders: 3, sales: 25000 }),
      ]),
    });
  });
});
