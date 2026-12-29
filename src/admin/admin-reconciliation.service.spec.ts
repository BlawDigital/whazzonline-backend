import { BadRequestException } from '@nestjs/common';
import { AdminReconciliationService } from './admin-reconciliation.service';

describe('AdminReconciliationService', () => {
  it('compares dated report totals with WhazzOnline totals by Lagos day', async () => {
    const service = new AdminReconciliationService({
      commerceOrder: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'order-1',
            createdAt: new Date('2026-06-01T10:00:00Z'),
            paymentReference: 'ref-1',
            total: 1000,
          },
        ]),
      },
    } as never);

    const result = await service.reconcile(
      'Reference,Amount,Date\nref-1,1000,2026-06-01',
      'major',
      '2026-06-01',
      '2026-06-01',
    );

    expect(result.dailyTotalsAvailable).toBe(true);
    expect(result.dailyTotals).toEqual([
      {
        date: '2026-06-01',
        platformAmount: 100000,
        reportAmount: 100000,
        platformOrders: 1,
        reportRows: 1,
        difference: 0,
        result: 'matched',
      },
    ]);
  });

  it('matches exact references, reports amount differences, duplicates, and missing orders', async () => {
    const findMany = jest.fn().mockResolvedValue([
      {
        id: 'order-1',
        createdAt: new Date('2026-06-01T10:00:00Z'),
        paymentReference: 'ref-1',
        total: 1000,
      },
      {
        id: 'order-2',
        createdAt: new Date('2026-06-01T11:00:00Z'),
        paymentReference: 'ref-2',
        total: 2000,
      },
      {
        id: 'order-3',
        createdAt: new Date('2026-06-01T12:00:00Z'),
        paymentReference: 'ref-3',
        total: 500,
      },
    ]);
    const service = new AdminReconciliationService({
      commerceOrder: { findMany },
    } as never);

    const result = await service.reconcile(
      'Reference,Amount,Fee,Status\nref-1,1000,10,success\nref-2,19.00,1,paid\nref-1,1000,10,success\nunknown,500,0,settled',
      'major',
      '2026-06-01',
      '2026-06-01',
    );

    expect(result.counts).toEqual({
      reportRows: 4,
      matched: 1,
      amountMismatches: 1,
      paystackOnly: 1,
      duplicateReferences: 1,
      whazzonlineOnly: 1,
    });
    expect(result.difference).toBe(-98100);
    expect(result.platformOnly[0].orderId).toBe('order-3');
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          createdAt: {
            gte: new Date('2026-05-31T23:00:00.000Z'),
            lt: new Date('2026-06-01T23:00:00.000Z'),
          },
        }),
      }),
    );
  });

  it('rejects invalid date ranges before querying orders', async () => {
    const findMany = jest.fn();
    const service = new AdminReconciliationService({
      commerceOrder: { findMany },
    } as never);

    await expect(
      service.reconcile('Reference,Amount\nref,1', 'major', '2026-02-31', '2026-03-01'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(findMany).not.toHaveBeenCalled();
  });
});
