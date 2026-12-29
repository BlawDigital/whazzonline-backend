import { BadRequestException } from '@nestjs/common';
import { AdminVendorsService } from './admin-vendors.service';

describe('AdminVendorsService', () => {
  it('aggregates vendor signups, paid sales, and top performers for analytics', async () => {
    const now = new Date();
    const service = new AdminVendorsService({
      vendorProfile: {
        count: jest.fn().mockResolvedValueOnce(4).mockResolvedValueOnce(2),
        groupBy: jest.fn().mockResolvedValue([
          { reviewStatus: 'APPROVED', _count: { _all: 2 } },
          { reviewStatus: 'PENDING', _count: { _all: 2 } },
        ]),
        findMany: jest.fn().mockResolvedValue([{ createdAt: now }]),
      },
      $queryRaw: jest.fn()
        .mockResolvedValueOnce([{
          date: now.toISOString().slice(0, 10),
          sales: 4250,
          units: 4,
        }])
        .mockResolvedValueOnce([{
          vendorId: 'vendor-1',
          vendorName: 'Business One',
          paidUnits: 4,
          paidOrders: 2,
          paidSales: 4250,
          allPaidUnits: 4,
          allPaidSales: 4250,
        }]),
    } as never);

    await expect(service.analytics()).resolves.toMatchObject({
      totalVendors: 4,
      activeVendors: 2,
      statusCounts: { APPROVED: 2, PENDING: 2 },
      signupTrend: expect.arrayContaining([
        expect.objectContaining({ date: now.toISOString().slice(0, 10), count: 1 }),
      ]),
      salesTrend: expect.arrayContaining([
        expect.objectContaining({
          date: now.toISOString().slice(0, 10),
          sales: 4250,
          units: 4,
        }),
      ]),
      paidUnits: 4,
      paidSales: 4250,
      topVendors: [
        {
          vendorId: 'vendor-1',
          vendorName: 'Business One',
          paidUnits: 4,
          paidOrders: 2,
          paidSales: 4250,
        },
      ],
      dataTruncated: false,
    });
  });

  it('marks analytics as truncated when a capped dataset has more than 10,000 rows', async () => {
    const service = new AdminVendorsService({
      vendorProfile: {
        count: jest.fn().mockResolvedValueOnce(10001).mockResolvedValueOnce(0),
        groupBy: jest.fn().mockResolvedValue([]),
        findMany: jest.fn().mockResolvedValue(
          Array.from({ length: 10001 }, () => ({ createdAt: new Date() })),
        ),
      },
      $queryRaw: jest.fn().mockResolvedValue([]),
    } as never);

    await expect(service.analytics()).resolves.toMatchObject({
      totalVendors: 10001,
      dataTruncated: true,
    });
  });

  it('loads vendor order counts with one grouped query instead of per-vendor counts', async () => {
    const now = new Date();
    const vendor = {
      id: 'profile-1',
      userId: 'vendor-1',
      storeName: 'Business One',
      category: 'Retail',
      subCategory: 'General',
      city: 'Lagos',
      state: 'Lagos',
      reviewStatus: 'APPROVED',
      setupCompleted: true,
      createdAt: now,
      _count: { products: 4 },
      user: {
        id: 'vendor-1',
        firstName: 'Vendor',
        lastName: 'One',
        email: 'vendor@example.com',
        phone: null,
        avatarUrl: null,
        countryCode: 'NG',
        isActive: true,
        isVerified: true,
        createdAt: now,
      },
    };
    const findMany = jest.fn().mockResolvedValue([vendor]);
    const count = jest.fn().mockResolvedValue(1);
    const queryRaw = jest.fn().mockResolvedValue([
      { vendorId: 'vendor-1', orderCount: 7 },
    ]);
    const service = new AdminVendorsService({
      vendorProfile: { findMany, count },
      $transaction: jest.fn((queries: Promise<unknown>[]) => Promise.all(queries)),
      $queryRaw: queryRaw,
    } as never);

    await expect(service.list({ page: 1, pageSize: 15 })).resolves.toMatchObject({
      vendors: [{ userId: 'vendor-1', orderCount: 7 }],
      total: 1,
    });
    expect(queryRaw).toHaveBeenCalledTimes(1);
  });

  it('calculates report sales from the vendor’s paid order items', async () => {
    const now = new Date();
    const service = new AdminVendorsService({
      vendorProfile: {
        findUnique: jest.fn().mockResolvedValue({ id: 'profile-1', reviewStatus: 'APPROVED' }),
      },
      commerceOrder: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'order-1',
            createdAt: now,
            status: 'delivered',
            paymentStatus: 'paid',
            paymentMethod: 'card',
            user: null,
            items: [
              { id: 'item-1', name: 'Item', quantity: 2, unitPrice: 1250 },
            ],
          },
        ]),
        count: jest.fn().mockResolvedValue(1),
      },
    } as never);

    await expect(service.reports('vendor-1')).resolves.toMatchObject({
      totalOrders: 1,
      paidOrders: 1,
      grossSales: 2500,
      trend: expect.arrayContaining([
        expect.objectContaining({ date: now.toISOString().slice(0, 10), orders: 1, sales: 2500 }),
      ]),
      truncated: false,
    });
  });

  it('builds vendor activity only from recorded profile, order, product, and audit events', async () => {
    const createdAt = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const actor = {
      id: 'admin-1',
      firstName: 'Admin',
      lastName: 'User',
      email: 'admin@example.com',
    };
    const service = new AdminVendorsService({
      vendorProfile: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'profile-1',
          createdAt,
        }),
      },
      commerceOrder: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'order-1',
            createdAt,
            status: 'delivered',
            paymentStatus: 'paid',
          },
        ]),
      },
      product: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'product-1',
            name: 'Recorded product',
            status: 'ACTIVE',
            createdAt,
            updatedAt: createdAt,
          },
        ]),
      },
      adminAuditEvent: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'audit-1',
            action: 'VENDOR_REVIEW_APPROVED',
            createdAt,
            reason: null,
            actor,
          },
        ]),
      },
    } as never);

    await expect(service.activity('vendor-user-1', { days: 30 })).resolves.toMatchObject({
      total: 4,
      truncated: false,
      sessionTrackingAvailable: false,
      events: expect.arrayContaining([
        expect.objectContaining({ kind: 'BUSINESS_PROFILE', summary: 'Business profile created' }),
        expect.objectContaining({ kind: 'ORDER', summary: 'Order order-1: delivered (paid)' }),
        expect.objectContaining({ kind: 'PRODUCT', summary: 'Product added: Recorded product (ACTIVE)' }),
        expect.objectContaining({
          kind: 'ADMIN_ACTION',
          summary: 'VENDOR REVIEW APPROVED',
          actor,
        }),
      ]),
    });
  });

  it('requires a reason before rejecting a vendor profile', async () => {
    const transaction = jest.fn();
    const service = new AdminVendorsService({
      vendorProfile: {
        findUnique: jest.fn().mockResolvedValue({ id: 'profile-1', reviewStatus: 'PENDING' }),
      },
      $transaction: transaction,
    } as never);

    await expect(
      service.updateReview('admin-1', 'vendor-1', { status: 'REJECTED' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(transaction).not.toHaveBeenCalled();
  });
});
