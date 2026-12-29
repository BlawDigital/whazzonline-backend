import { BadRequestException } from '@nestjs/common';
import { AdminUsersService } from './admin-users.service';

describe('AdminUsersService', () => {
  it('returns profile order totals and a database-derived cancelled-order count', async () => {
    const user = {
      id: 'buyer-1',
      createdAt: new Date('2025-01-01T00:00:00.000Z'),
      updatedAt: new Date('2025-01-02T00:00:00.000Z'),
      role: 'CUSTOMER',
      isActive: true,
      adminStatus: null,
      _count: { orders: 4, referrals: 2 },
      wallet: { availableBalance: 1200, mainBalance: 1000, referralBonus: 200 },
    };
    const aggregate = jest.fn().mockResolvedValue({
      _count: { _all: 2 },
      _sum: { total: 5000 },
      _max: { createdAt: new Date('2026-12-01T10:00:00.000Z') },
    });
    const count = jest.fn().mockResolvedValue(1);
    const groupBy = jest.fn().mockResolvedValue([
      { status: 'PENDING', _count: { _all: 1 } },
      { status: 'QUALIFIED', _count: { _all: 1 } },
    ]);
    const statusHistory = jest.fn().mockResolvedValue([]);
    const service = new AdminUsersService({
      user: { findUnique: jest.fn().mockResolvedValue(user) },
      commerceOrder: { aggregate, count },
      referral: { groupBy },
      adminAuditEvent: { findMany: statusHistory },
    } as never);

    await expect(service.getProfile('buyer-1')).resolves.toMatchObject({
      kpis: {
        totalOrders: 4,
        paidOrders: 2,
        cancelledOrders: 1,
        totalSpent: 5000,
        averageOrderValue: 2500,
      },
      referralCounts: { PENDING: 1, QUALIFIED: 1 },
      statusHistory: [],
    });
    expect(count).toHaveBeenCalledWith({
      where: {
        userId: 'buyer-1',
        status: { in: ['cancelled', 'canceled', 'rejected'], mode: 'insensitive' },
      },
    });
  });

  it('filters and paginates a user’s orders with a matching total', async () => {
    const findMany = jest.fn().mockResolvedValue([
      {
        id: 'order-11',
        status: 'delivered',
        paymentStatus: 'paid',
        total: 2500,
        createdAt: new Date('2026-12-02T10:00:00.000Z'),
        paymentMethod: 'card',
        items: [],
      },
    ]);
    const count = jest.fn().mockResolvedValue(21);
    const service = new AdminUsersService({
      user: { findUnique: jest.fn().mockResolvedValue({ id: 'buyer-1' }) },
      commerceOrder: { findMany, count },
    } as never);

    await expect(service.listOrders('buyer-1', {
      search: 'item',
      status: 'delivered',
      paymentStatus: 'paid',
      page: 2,
      pageSize: 10,
    })).resolves.toMatchObject({
      orders: [{ id: 'order-11' }],
      total: 21,
      page: 2,
      pageSize: 10,
    });
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        AND: expect.arrayContaining([
          { userId: 'buyer-1' },
          { status: { equals: 'delivered', mode: 'insensitive' } },
          { paymentStatus: { equals: 'paid', mode: 'insensitive' } },
        ]),
      }),
      skip: 10,
      take: 10,
    }));
    expect(count).toHaveBeenCalledWith({
      where: findMany.mock.calls[0][0].where,
    });
  });

  it('paginates a user’s support ticket history', async () => {
    const findMany = jest.fn().mockResolvedValue([
      {
        id: 'ticket-11',
        subject: 'Order question',
        category: 'order',
        status: 'open',
        orderId: 'order-1',
        createdAt: new Date('2026-12-02T10:00:00.000Z'),
        updatedAt: new Date('2026-12-03T10:00:00.000Z'),
      },
    ]);
    const count = jest.fn().mockResolvedValue(24);
    const service = new AdminUsersService({
      user: { findUnique: jest.fn().mockResolvedValue({ id: 'buyer-1' }) },
      supportTicket: { findMany, count },
    } as never);

    await expect(service.listSupportTickets('buyer-1', {
      page: 2,
      pageSize: 10,
    })).resolves.toMatchObject({
      tickets: [{ id: 'ticket-11' }],
      total: 24,
      page: 2,
      pageSize: 10,
    });
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { ownerUserId: 'buyer-1' },
      skip: 10,
      take: 10,
    }));
    expect(count).toHaveBeenCalledWith({ where: { ownerUserId: 'buyer-1' } });
  });

  it('records a reasoned suspension and audit event atomically', async () => {
    const updateUser = jest.fn().mockResolvedValue({});
    const upsertStatus = jest.fn().mockResolvedValue({});
    const createAuditEvent = jest.fn().mockResolvedValue({});
    const tx = {
      user: { update: updateUser },
      adminUserStatus: { upsert: upsertStatus },
      adminAuditEvent: { create: createAuditEvent },
    };
    const findUser = jest.fn().mockResolvedValue({
      id: 'buyer-1',
      role: 'CUSTOMER',
      isActive: true,
      adminStatus: null,
    });
    const transaction = jest.fn((callback: (client: typeof tx) => unknown) =>
      callback(tx),
    );
    const service = new AdminUsersService({
      user: { findUnique: findUser },
      $transaction: transaction,
    } as never);

    await expect(
      service.setStatus('admin-1', 'buyer-1', {
        action: 'SUSPEND',
        reason: 'Policy review',
      }),
    ).resolves.toEqual({
      userId: 'buyer-1',
      status: 'SUSPENDED',
      isActive: false,
    });
    expect(updateUser).toHaveBeenCalledWith({
      where: { id: 'buyer-1' },
      data: { isActive: false },
    });
    expect(upsertStatus).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          status: 'SUSPENDED',
          reason: 'Policy review',
          changedByUserId: 'admin-1',
        }),
      }),
    );
    expect(createAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: 'USER_SUSPENDED',
          entityId: 'buyer-1',
          reason: 'Policy review',
        }),
      }),
    );
  });

  it('does not allow suspension of another admin account', async () => {
    const transaction = jest.fn();
    const service = new AdminUsersService({
      user: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'admin-2',
          role: 'ADMIN',
          isActive: true,
          adminStatus: null,
        }),
      },
      $transaction: transaction,
    } as never);

    await expect(
      service.setStatus('admin-1', 'admin-2', {
        action: 'CLOSE',
        reason: 'test',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(transaction).not.toHaveBeenCalled();
  });

  it('filters internal notes by the requested tag', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const service = new AdminUsersService({
      user: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'buyer-1',
          createdAt: new Date(),
        }),
      },
      adminNote: { findMany },
    } as never);

    await service.listNotes('buyer-1', { tag: 'Fraud Check' });

    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        targetUserId: 'buyer-1',
        deletedAt: null,
        tag: 'Fraud Check',
      },
      take: 100,
    }));
  });

  it('paginates account audit events by category and returns category counts', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const count = jest.fn()
      .mockResolvedValueOnce(2)
      .mockResolvedValueOnce(3)
      .mockResolvedValueOnce(1)
      .mockResolvedValueOnce(4);
    const service = new AdminUsersService({
      user: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'buyer-1',
          createdAt: new Date(),
        }),
      },
      adminAuditEvent: { findMany, count },
    } as never);

    await expect(service.listAudit('buyer-1', {
      page: 2,
      pageSize: 10,
      category: 'NOTES',
    })).resolves.toMatchObject({
      total: 2,
      page: 2,
      pageSize: 10,
      categoryCounts: { ACCOUNT: 3, COMMUNICATION: 1, NOTES: 4 },
    });
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        entityType: 'USER',
        entityId: 'buyer-1',
        action: { in: ['USER_NOTE_CREATED', 'USER_NOTE_UPDATED', 'USER_NOTE_DELETED'] },
      },
      skip: 10,
      take: 10,
    }));
  });

  it('sends an account message and records a successful audit event', async () => {
    const previousApiKey = process.env.RESEND_API_KEY;
    const previousFrom = process.env.EMAIL_FROM;
    process.env.RESEND_API_KEY = 'test-key';
    process.env.EMAIL_FROM = 'admin@example.com';
    const fetch = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(null, { status: 200 }),
    );
    const createAuditEvent = jest.fn().mockResolvedValue({});
    const service = new AdminUsersService({
      user: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'buyer-1',
          role: 'CUSTOMER',
          email: 'buyer@example.com',
        }),
      },
      adminAuditEvent: { create: createAuditEvent },
    } as never);

    try {
      await expect(service.messageUser('admin-1', 'buyer-1', {
        subject: 'Account update',
        message: 'Please review your account details.',
      }, '192.0.2.1')).resolves.toEqual({ userId: 'buyer-1', sent: true });
      expect(fetch).toHaveBeenCalledWith(
        'https://api.resend.com/emails',
        expect.objectContaining({
          method: 'POST',
          body: expect.stringContaining('"to":["buyer@example.com"]'),
        }),
      );
      expect(createAuditEvent).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({
          actorUserId: 'admin-1',
          action: 'USER_MESSAGE_SENT',
          entityId: 'buyer-1',
          reason: 'Account update',
          ipAddress: '192.0.2.1',
        }),
      }));
    } finally {
      fetch.mockRestore();
      if (previousApiKey === undefined) delete process.env.RESEND_API_KEY;
      else process.env.RESEND_API_KEY = previousApiKey;
      if (previousFrom === undefined) delete process.env.EMAIL_FROM;
      else process.env.EMAIL_FROM = previousFrom;
    }
  });
});
