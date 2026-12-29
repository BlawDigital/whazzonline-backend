import { AdminReferralsService } from './admin-referrals.service';

describe('AdminReferralsService', () => {
  it('returns a filtered, paginated referral list with database-derived counts', async () => {
    const referrals = [{ id: 'referral-1', status: 'PENDING' }];
    const findMany = jest.fn().mockResolvedValue(referrals);
    const count = jest.fn()
      .mockResolvedValueOnce(1)
      .mockResolvedValueOnce(1);
    const groupBy = jest.fn().mockResolvedValue([
      { status: 'PENDING', _count: { _all: 1 } },
    ]);
    const service = new AdminReferralsService({
      referral: { findMany, count, groupBy },
    } as never);

    await expect(service.list({
      page: 2,
      pageSize: 10,
      search: 'buyer@example.com',
      status: 'PENDING',
      flagged: 'unflagged',
      from: undefined,
      to: undefined,
    })).resolves.toMatchObject({
      referrals,
      total: 1,
      page: 2,
      pageSize: 10,
      statusCounts: { PENDING: 1 },
      flaggedCount: 1,
    });
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      skip: 10,
      take: 10,
      where: expect.objectContaining({
        AND: expect.arrayContaining([
          { status: 'PENDING' },
          { flaggedAt: null },
        ]),
      }),
    }));
    expect(groupBy).toHaveBeenCalledWith(expect.objectContaining({
      by: ['status'],
      orderBy: { status: 'asc' },
      _count: { _all: true },
    }));
  });

  it('lists only flagged referrals that have not been reviewed', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const service = new AdminReferralsService({
      referral: { findMany },
    } as never);

    await service.listFlagged();

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { flaggedAt: { not: null }, reviewedAt: null },
        orderBy: { flaggedAt: 'asc' },
        take: 100,
      }),
    );
  });
});
