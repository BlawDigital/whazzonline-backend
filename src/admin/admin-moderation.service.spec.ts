import { BadRequestException } from '@nestjs/common';
import { AdminModerationService } from './admin-moderation.service';

describe('AdminModerationService', () => {
  it('lists only persisted SCROLL records and reports unavailable metrics', async () => {
    const findMany = jest.fn().mockResolvedValue([{ id: 'scroll-1' }]);
    const count = jest.fn().mockResolvedValue(1);
    const transaction = jest
      .fn()
      .mockImplementation((queries: Promise<unknown>[]) => Promise.all(queries));
    const service = new AdminModerationService({
      merchantContent: { findMany, count },
      $transaction: transaction,
    } as never);

    const result = await service.listScrolls({
      search: 'spring',
      category: 'fashion',
      vendor: 'store',
      page: '1',
      pageSize: '25',
    });

    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        AND: expect.arrayContaining([
          { kind: 'SCROLL' },
          {
            merchant: {
              is: {
                category: { contains: 'fashion', mode: 'insensitive' },
              },
            },
          },
          {
            merchant: {
              is: {
                storeName: { contains: 'store', mode: 'insensitive' },
              },
            },
          },
          {
            OR: expect.arrayContaining([
              { title: { contains: 'spring', mode: 'insensitive' } },
            ]),
          },
        ]),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: 0,
      take: 25,
    }));
    expect(count).toHaveBeenCalledWith({ where: expect.any(Object) });
    expect(result).toMatchObject({
      scrolls: [{ id: 'scroll-1' }],
      total: 1,
      dataCoverage: {
        reviewStatus: false,
        views: false,
        likes: false,
        reports: false,
      },
    });
  });

  it('rejects invalid pagination instead of returning partial results', async () => {
    const findMany = jest.fn();
    const service = new AdminModerationService({
      merchantContent: { findMany, count: jest.fn() },
    } as never);

    await expect(
      service.listScrolls({ page: '1', pageSize: '101' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(findMany).not.toHaveBeenCalled();
  });
});
