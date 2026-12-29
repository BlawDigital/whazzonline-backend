import { BadRequestException } from '@nestjs/common';
import { AdminOversightService } from './admin-oversight.service';

describe('AdminOversightService', () => {
  it('stores only recognized string filters under the requesting admin', async () => {
    const create = jest.fn().mockResolvedValue({ id: 'view-1' });
    const service = new AdminOversightService({
      adminSavedView: { create },
    } as never);

    await service.createView('admin-1', {
      name: '  Pending  ',
      entity: 'TRANSACTIONS',
      filters: { search: '  order-1 ', status: '' },
    });

    expect(create).toHaveBeenCalledWith({
      data: {
        userId: 'admin-1',
        name: 'Pending',
        entity: 'TRANSACTIONS',
        filters: { search: 'order-1' },
      },
    });
  });

  it('accepts filters supported by transaction, user, and vendor exports', async () => {
    const create = jest.fn().mockResolvedValue({ id: 'view-2' });
    const service = new AdminOversightService({
      adminSavedView: { create },
    } as never);

    await service.createView('admin-1', {
      name: 'Failed today',
      entity: 'TRANSACTIONS',
      filters: { status: 'failed', from: '2025-01-01', to: '2025-01-01', minAmount: '0' },
    });
    await service.createView('admin-1', {
      name: 'Approved stores',
      entity: 'VENDORS',
      filters: { status: 'APPROVED', search: 'store' },
    });

    expect(create).toHaveBeenNthCalledWith(1, {
      data: {
        userId: 'admin-1',
        name: 'Failed today',
        entity: 'TRANSACTIONS',
        filters: { status: 'failed', from: '2025-01-01', to: '2025-01-01', minAmount: '0' },
      },
    });
    expect(create).toHaveBeenNthCalledWith(2, {
      data: {
        userId: 'admin-1',
        name: 'Approved stores',
        entity: 'VENDORS',
        filters: { status: 'APPROVED', search: 'store' },
      },
    });
  });

  it('rejects unknown or non-string saved filters', async () => {
    const create = jest.fn();
    const service = new AdminOversightService({
      adminSavedView: { create },
    } as never);

    await expect(
      service.createView('admin-1', {
        name: 'Invalid',
        entity: 'TRANSACTIONS',
        filters: { status: ['paid'], privateField: 'value' },
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(create).not.toHaveBeenCalled();
  });

  it('does not delete a view owned by a different user', async () => {
    const deleteMany = jest.fn().mockResolvedValue({ count: 0 });
    const service = new AdminOversightService({
      adminSavedView: { deleteMany },
    } as never);

    await expect(service.deleteView('admin-1', 'view-2')).rejects.toThrow(
      'Saved view not found.',
    );
    expect(deleteMany).toHaveBeenCalledWith({
      where: { id: 'view-2', userId: 'admin-1' },
    });
  });

  it('filters audit history by actor, target, type, action, and inclusive local dates', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const count = jest.fn().mockResolvedValue(0);
    const service = new AdminOversightService({
      adminAuditEvent: { findMany, count },
      $transaction: jest.fn((queries: Promise<unknown>[]) => Promise.all(queries)),
    } as never);

    await service.listAudit({
      page: '1',
      pageSize: '25',
      actor: 'admin@example.com',
      target: 'user-42',
      entityType: 'USER',
      action: 'role',
      from: '2025-01-01',
      to: '2025-01-01',
    });

    const where = findMany.mock.calls[0][0].where;
    expect(where.AND).toEqual(
      expect.arrayContaining([
        { entityType: { equals: 'USER', mode: 'insensitive' } },
        { action: { contains: 'role', mode: 'insensitive' } },
        { entityId: { contains: 'user-42', mode: 'insensitive' } },
        expect.objectContaining({
          OR: expect.arrayContaining([
            { actorUserId: { contains: 'admin@example.com', mode: 'insensitive' } },
            { actor: { is: { email: { contains: 'admin@example.com', mode: 'insensitive' } } } },
          ]),
        }),
        {
          createdAt: {
            gte: new Date('2024-12-31T23:00:00.000Z'),
            lt: new Date('2025-01-01T23:00:00.000Z'),
          },
        },
      ]),
    );
    expect(count).toHaveBeenCalledWith({ where });
  });
});
