import {
  BadRequestException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from 'prisma/prisma.service';
import type {
  AdminUsersQueryDto,
  AdminUserAuditQueryDto,
  AdminUserMessageDto,
  AdminUserNotesQueryDto,
  AdminUserOrdersQueryDto,
  AdminUserSupportTicketsQueryDto,
  AdminUserStatusDto,
  CreateAdminNoteDto,
  UpdateAdminNoteDto,
} from './admin-users.dto';

@Injectable()
export class AdminUsersService {
  constructor(private readonly prisma: PrismaService) {}

  async list(query: AdminUsersQueryDto) {
    if (
      query.createdFrom &&
      query.createdTo &&
      new Date(query.createdFrom) > new Date(query.createdTo)
    ) {
      throw new BadRequestException('The start date must be before the end date.');
    }
    if (
      query.minSpend !== undefined &&
      query.maxSpend !== undefined &&
      query.minSpend > query.maxSpend
    ) {
      throw new BadRequestException('Minimum spend cannot exceed maximum spend.');
    }

    const conditions: Prisma.UserWhereInput[] = [
      { role: { not: 'ADMIN' } },
    ];
    if (query.type === 'buyers') {
      conditions.push({
        OR: [
          { registrationType: 'BUYER' },
          { registrationType: null, role: 'CUSTOMER' },
        ],
      });
    } else if (query.type === 'vendors') {
      conditions.push({
        OR: [
          { registrationType: 'SELLER' },
          { registrationType: 'BUSINESS' },
          { role: { in: ['VENDOR', 'BUSINESS'] } },
        ],
      });
    }

    if (query.search?.trim()) {
      const search = query.search.trim();
      conditions.push({
        OR: [
          { id: { contains: search, mode: 'insensitive' } },
          { firstName: { contains: search, mode: 'insensitive' } },
          { lastName: { contains: search, mode: 'insensitive' } },
          { email: { contains: search, mode: 'insensitive' } },
          { phone: { contains: search, mode: 'insensitive' } },
        ],
      });
    }
    if (query.city?.trim()) {
      conditions.push({
        city: { contains: query.city.trim(), mode: 'insensitive' },
      });
    }
    if (query.state?.trim()) {
      conditions.push({
        state: { contains: query.state.trim(), mode: 'insensitive' },
      });
    }
    if (query.createdFrom || query.createdTo) {
      conditions.push({
        createdAt: {
          ...(query.createdFrom ? { gte: new Date(query.createdFrom) } : {}),
          ...(query.createdTo ? { lte: new Date(query.createdTo) } : {}),
        },
      });
    }

    if (query.status === 'active') {
      conditions.push({
        OR: [
          { adminStatus: { is: { status: 'ACTIVE' } } },
          { adminStatus: { is: null }, isActive: true },
        ],
      });
    } else if (query.status === 'suspended') {
      conditions.push({
        OR: [
          { adminStatus: { is: { status: 'SUSPENDED' } } },
          { adminStatus: { is: null }, isActive: false },
        ],
      });
    } else if (query.status === 'closed') {
      conditions.push({ adminStatus: { is: { status: 'CLOSED' } } });
    }

    if (query.minSpend !== undefined || query.maxSpend !== undefined) {
      const spendGroups = await this.prisma.commerceOrder.groupBy({
        by: ['userId'],
        where: { userId: { not: null }, paymentStatus: 'paid' },
        _sum: { total: true },
      });
      const matchingUserIds = spendGroups
        .filter((group) => {
          const total = group._sum.total ?? 0;
          return (
            (query.minSpend === undefined || total >= query.minSpend) &&
            (query.maxSpend === undefined || total <= query.maxSpend)
          );
        })
        .map((group) => group.userId)
        .filter((userId): userId is string => userId !== null);
      conditions.push({ id: { in: matchingUserIds } });
    }

    const where: Prisma.UserWhereInput = { AND: conditions };
    const [users, total] = await this.prisma.$transaction([
      this.prisma.user.findMany({
        where,
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
          phone: true,
          avatarUrl: true,
          role: true,
          registrationType: true,
          isActive: true,
          createdAt: true,
          city: true,
          state: true,
          adminStatus: { select: { status: true } },
          _count: { select: { orders: true, referrals: true } },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.user.count({ where }),
    ]);
    const spendRows = users.length
      ? await this.prisma.commerceOrder.groupBy({
          by: ['userId'],
          where: {
            userId: { in: users.map((user) => user.id) },
            paymentStatus: 'paid',
          },
          _count: { _all: true },
          _sum: { total: true },
          _max: { createdAt: true },
        })
      : [];
    const spendByUser = new Map(
      spendRows.map((row) => [
        row.userId,
        {
          paidOrders: row._count._all,
          totalSpent: row._sum.total ?? 0,
          lastPurchaseAt: row._max.createdAt,
        },
      ]),
    );

    return {
      users: users.map((user) => ({
        ...user,
        status:
          user.adminStatus?.status ?? (user.isActive ? 'ACTIVE' : 'SUSPENDED'),
        ...(spendByUser.get(user.id) ?? {
          paidOrders: 0,
          totalSpent: 0,
          lastPurchaseAt: null,
        }),
      })),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  async getProfile(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        createdAt: true,
        updatedAt: true,
        firstName: true,
        lastName: true,
        dateOfBirth: true,
        address: true,
        city: true,
        state: true,
        countryCode: true,
        avatarUrl: true,
        email: true,
        phone: true,
        role: true,
        registrationType: true,
        isActive: true,
        isVerified: true,
        emailVerified: true,
        adminStatus: {
          select: { status: true, reason: true, updatedAt: true },
        },
        wallet: {
          select: {
            availableBalance: true,
            mainBalance: true,
            referralBonus: true,
          },
        },
        _count: { select: { orders: true, referrals: true } },
      },
    });
    if (!user) throw new NotFoundException('User not found.');

    const [paidOrderStats, cancelledOrders, referralCounts, statusHistory] = await Promise.all([
      this.prisma.commerceOrder.aggregate({
        where: { userId, paymentStatus: 'paid' },
        _count: { _all: true },
        _sum: { total: true },
        _max: { createdAt: true },
      }),
      this.prisma.commerceOrder.count({
        where: {
          userId,
          status: {
            in: ['cancelled', 'canceled', 'rejected'],
            mode: 'insensitive',
          },
        },
      }),
      this.prisma.referral.groupBy({
        by: ['status'],
        where: { referrerUserId: userId },
        _count: { _all: true },
      }),
      this.prisma.adminAuditEvent.findMany({
        where: {
          entityType: 'USER',
          entityId: userId,
          action: { in: ['USER_SUSPENDED', 'USER_CLOSED', 'USER_REACTIVATED'] },
        },
        select: { id: true, action: true, reason: true, createdAt: true },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      }),
    ]);
    const paidOrders = paidOrderStats._count._all;
    const totalSpent = paidOrderStats._sum.total ?? 0;

    return {
      ...user,
      status:
        user.adminStatus?.status ?? (user.isActive ? 'ACTIVE' : 'SUSPENDED'),
      statusUpdatedAt: user.adminStatus?.updatedAt ?? null,
      statusReason: user.adminStatus?.reason ?? null,
      paidOrders,
      totalSpent,
      lastPurchaseAt: paidOrderStats._max.createdAt,
      statusHistory,
      lastLoginAt: null,
      kpis: {
        totalOrders: user._count.orders,
        paidOrders,
        cancelledOrders,
        totalSpent,
        averageOrderValue: paidOrders ? Math.round(totalSpent / paidOrders) : 0,
        walletBalance: user.wallet?.availableBalance ?? null,
      },
      referralCounts: Object.fromEntries(
        referralCounts.map(({ status, _count }) => [status, _count._all]),
      ),
      dataCoverage: { lastLogin: false },
    };
  }

  async listReferrals(userId: string) {
    await this.requireUser(userId);
    return this.prisma.referral.findMany({
      where: { OR: [{ referrerUserId: userId }, { refereeUserId: userId }] },
      select: {
        id: true,
        createdAt: true,
        refereeName: true,
        status: true,
        statusReason: true,
        qualifiedAt: true,
        completedAt: true,
        flaggedAt: true,
        flagReason: true,
        referrer: {
          select: { id: true, firstName: true, lastName: true, email: true },
        },
        referee: {
          select: { id: true, firstName: true, lastName: true, email: true },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
  }

  async listOrders(userId: string, query: AdminUserOrdersQueryDto) {
    await this.requireUser(userId);
    const conditions: Prisma.CommerceOrderWhereInput[] = [{ userId }];
    const search = query.search?.trim();
    if (search) {
      conditions.push({
        OR: [
          { id: { contains: search, mode: 'insensitive' } },
          { status: { contains: search, mode: 'insensitive' } },
          { paymentStatus: { contains: search, mode: 'insensitive' } },
          { paymentMethod: { contains: search, mode: 'insensitive' } },
          {
            items: {
              some: { name: { contains: search, mode: 'insensitive' } },
            },
          },
        ],
      });
    }
    if (query.status && query.status !== 'all') {
      conditions.push({
        status: { equals: query.status, mode: 'insensitive' },
      });
    }
    if (query.paymentStatus && query.paymentStatus !== 'all') {
      conditions.push({
        paymentStatus: { equals: query.paymentStatus, mode: 'insensitive' },
      });
    }
    const where: Prisma.CommerceOrderWhereInput = { AND: conditions };
    const [orders, total] = await Promise.all([
      this.prisma.commerceOrder.findMany({
        where,
        select: {
          id: true,
          createdAt: true,
          status: true,
          paymentStatus: true,
          total: true,
          paymentMethod: true,
          items: {
            select: { id: true, name: true, quantity: true, unitPrice: true },
          },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.commerceOrder.count({ where }),
    ]);
    return {
      orders,
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  async listSupportTickets(
    userId: string,
    query: AdminUserSupportTicketsQueryDto,
  ) {
    await this.requireUser(userId);
    const where = { ownerUserId: userId };
    const [tickets, total] = await Promise.all([
      this.prisma.supportTicket.findMany({
        where,
        select: {
          id: true,
          subject: true,
          category: true,
          status: true,
          orderId: true,
          createdAt: true,
          updatedAt: true,
        },
        orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.supportTicket.count({ where }),
    ]);
    return {
      tickets,
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  async getActivity(userId: string) {
    const user = await this.requireUser(userId);
    const [orders, referralEvents] = await Promise.all([
      this.prisma.commerceOrder.findMany({
        where: { userId },
        select: { id: true, createdAt: true, status: true, paymentStatus: true },
        orderBy: { createdAt: 'desc' },
        take: 100,
      }),
      this.prisma.referralEvent.findMany({
        where: { referrerUserId: userId },
        select: { id: true, createdAt: true, type: true, metadata: true },
        orderBy: { createdAt: 'desc' },
        take: 100,
      }),
    ]);
    const events = [
      {
        id: `joined-${user.id}`,
        kind: 'ACCOUNT_CREATED',
        createdAt: user.createdAt,
        summary: 'Account created',
      },
      ...orders.map((order) => ({
        id: `order-${order.id}`,
        kind: 'ORDER',
        createdAt: order.createdAt,
        summary: `Order ${order.id}: ${order.status} (${order.paymentStatus})`,
      })),
      ...referralEvents.map((event) => ({
        id: `referral-${event.id}`,
        kind: 'REFERRAL',
        createdAt: event.createdAt,
        summary: event.type,
      })),
    ].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

    return {
      events: events.slice(0, 100),
      sessionTrackingAvailable: false,
    };
  }

  async listNotes(userId: string, query: AdminUserNotesQueryDto = {}) {
    await this.requireUser(userId);
    return this.prisma.adminNote.findMany({
      where: {
        targetUserId: userId,
        deletedAt: null,
        ...(query.tag ? { tag: query.tag } : {}),
      },
      include: {
        author: {
          select: { id: true, firstName: true, lastName: true, email: true },
        },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 100,
    });
  }

  async messageUser(
    actorUserId: string,
    userId: string,
    dto: AdminUserMessageDto,
    ipAddress?: string,
  ) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, role: true, email: true },
    });
    if (!user || user.role === 'ADMIN') {
      throw new NotFoundException('User not found.');
    }
    if (!user.email) {
      throw new BadRequestException('This account has no email address.');
    }

    const subject = dto.subject.trim();
    const message = dto.message.trim();
    if (subject.length < 3 || message.length < 5) {
      throw new BadRequestException('Add a subject and message before sending.');
    }
    const apiKey = process.env.RESEND_API_KEY?.trim();
    const from = process.env.EMAIL_FROM?.trim();
    if (!apiKey || !from) {
      throw new ServiceUnavailableException(
        'Customer email delivery is not configured. Set RESEND_API_KEY and EMAIL_FROM.',
      );
    }

    let response: Response;
    try {
      response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        signal: AbortSignal.timeout(12000),
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': `admin-user-message-${randomUUID()}`,
        },
        body: JSON.stringify({
          from,
          to: [user.email],
          subject,
          text: message,
        }),
      });
    } catch {
      throw new ServiceUnavailableException(
        'Customer email provider could not be reached.',
      );
    }
    if (!response.ok) {
      throw new ServiceUnavailableException(
        `Customer email provider returned ${response.status}.`,
      );
    }

    await this.prisma.adminAuditEvent.create({
      data: {
        actorUserId,
        action: 'USER_MESSAGE_SENT',
        entityType: 'USER',
        entityId: userId,
        reason: subject,
        ipAddress: ipAddress ?? null,
      },
    });
    return { userId, sent: true };
  }

  async createNote(
    actorUserId: string,
    userId: string,
    dto: CreateAdminNoteDto,
  ) {
    await this.requireUser(userId);
    const content = dto.content.trim();
    if (!content) throw new BadRequestException('Note content is required.');

    return this.prisma.$transaction(async (tx) => {
      const note = await tx.adminNote.create({
        data: {
          targetUserId: userId,
          authorUserId: actorUserId,
          tag: dto.tag,
          content,
        },
        include: {
          author: {
            select: { id: true, firstName: true, lastName: true, email: true },
          },
        },
      });
      await tx.adminAuditEvent.create({
        data: {
          actorUserId,
          action: 'USER_NOTE_CREATED',
          entityType: 'USER_NOTE',
          entityId: note.id,
          afterData: { targetUserId: userId, tag: dto.tag },
        },
      });
      return note;
    });
  }

  async updateNote(
    actorUserId: string,
    userId: string,
    noteId: string,
    dto: UpdateAdminNoteDto,
  ) {
    const existing = await this.prisma.adminNote.findFirst({
      where: {
        id: noteId,
        targetUserId: userId,
        authorUserId: actorUserId,
        deletedAt: null,
      },
    });
    if (!existing) throw new NotFoundException('Note not found.');
    const content = dto.content?.trim();
    if (dto.content !== undefined && !content) {
      throw new BadRequestException('Note content is required.');
    }

    return this.prisma.$transaction(async (tx) => {
      const note = await tx.adminNote.update({
        where: { id: noteId },
        data: {
          ...(dto.tag ? { tag: dto.tag } : {}),
          ...(content ? { content } : {}),
        },
        include: {
          author: {
            select: { id: true, firstName: true, lastName: true, email: true },
          },
        },
      });
      await tx.adminAuditEvent.create({
        data: {
          actorUserId,
          action: 'USER_NOTE_UPDATED',
          entityType: 'USER_NOTE',
          entityId: noteId,
          beforeData: { tag: existing.tag },
          afterData: { tag: note.tag },
        },
      });
      return note;
    });
  }

  async deleteNote(actorUserId: string, userId: string, noteId: string) {
    const existing = await this.prisma.adminNote.findFirst({
      where: {
        id: noteId,
        targetUserId: userId,
        authorUserId: actorUserId,
        deletedAt: null,
      },
      select: { id: true, tag: true },
    });
    if (!existing) throw new NotFoundException('Note not found.');

    await this.prisma.$transaction([
      this.prisma.adminNote.update({
        where: { id: noteId },
        data: { deletedAt: new Date() },
      }),
      this.prisma.adminAuditEvent.create({
        data: {
          actorUserId,
          action: 'USER_NOTE_DELETED',
          entityType: 'USER_NOTE',
          entityId: noteId,
          beforeData: { targetUserId: userId, tag: existing.tag },
        },
      }),
    ]);
    return { id: noteId, deleted: true };
  }

  async setStatus(
    actorUserId: string,
    userId: string,
    dto: AdminUserStatusDto,
  ) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, role: true, isActive: true, adminStatus: true },
    });
    if (!user) throw new NotFoundException('User not found.');
    if (user.role === 'ADMIN') {
      throw new BadRequestException('Admin accounts cannot be changed here.');
    }
    const reason = dto.reason.trim();
    if (reason.length < 3) {
      throw new BadRequestException('Provide a reason of at least 3 characters.');
    }

    const status =
      dto.action === 'CLOSE'
        ? 'CLOSED'
        : dto.action === 'SUSPEND'
          ? 'SUSPENDED'
          : 'ACTIVE';
    const active = status === 'ACTIVE';
    const beforeStatus =
      user.adminStatus?.status ?? (user.isActive ? 'ACTIVE' : 'SUSPENDED');

    return this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: userId },
        data: { isActive: active },
      });
      await tx.adminUserStatus.upsert({
        where: { targetUserId: userId },
        create: {
          targetUserId: userId,
          status,
          reason,
          changedByUserId: actorUserId,
        },
        update: { status, reason, changedByUserId: actorUserId },
      });
      await tx.adminAuditEvent.create({
        data: {
          actorUserId,
          action: `USER_${status}`,
          entityType: 'USER',
          entityId: userId,
          reason,
          beforeData: { status: beforeStatus, isActive: user.isActive },
          afterData: { status, isActive: active },
        },
      });
      return { userId, status, isActive: active };
    });
  }

  async listAudit(
    userId: string,
    query: AdminUserAuditQueryDto = {
      page: 1,
      pageSize: 25,
      category: 'all',
    },
  ) {
    await this.requireUser(userId);
    const categoryActions: Record<
      'ACCOUNT' | 'COMMUNICATION' | 'NOTES',
      string[]
    > = {
      ACCOUNT: ['USER_SUSPENDED', 'USER_CLOSED', 'USER_ACTIVE'],
      COMMUNICATION: ['USER_MESSAGE_SENT'],
      NOTES: ['USER_NOTE_CREATED', 'USER_NOTE_UPDATED', 'USER_NOTE_DELETED'],
    };
    const baseWhere: Prisma.AdminAuditEventWhereInput = {
      entityType: 'USER',
      entityId: userId,
    };
    const where: Prisma.AdminAuditEventWhereInput = {
      ...baseWhere,
      ...(query.category && query.category !== 'all'
        ? { action: { in: categoryActions[query.category] } }
        : {}),
    };
    const [events, total, accountCount, communicationCount, notesCount] =
      await Promise.all([
        this.prisma.adminAuditEvent.findMany({
          where,
          include: {
            actor: {
              select: { id: true, firstName: true, lastName: true, email: true },
            },
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          skip: (query.page - 1) * query.pageSize,
          take: query.pageSize,
        }),
        this.prisma.adminAuditEvent.count({ where }),
        this.prisma.adminAuditEvent.count({
          where: { ...baseWhere, action: { in: categoryActions.ACCOUNT } },
        }),
        this.prisma.adminAuditEvent.count({
          where: { ...baseWhere, action: { in: categoryActions.COMMUNICATION } },
        }),
        this.prisma.adminAuditEvent.count({
          where: { ...baseWhere, action: { in: categoryActions.NOTES } },
        }),
      ]);
    return {
      events,
      total,
      page: query.page,
      pageSize: query.pageSize,
      categoryCounts: {
        ACCOUNT: accountCount,
        COMMUNICATION: communicationCount,
        NOTES: notesCount,
      },
    };
  }

  async listLoginSessions(userId: string, currentSessionId?: string) {
    const sessions = await this.prisma.adminLoginSession.findMany({
      where: { userId },
      select: {
        id: true,
        createdAt: true,
        lastActivityAt: true,
        ipAddress: true,
        userAgent: true,
        revokedAt: true,
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 20,
    });
    return sessions.map((session) => ({
      ...session,
      current: session.id === currentSessionId,
    }));
  }

  private async requireUser(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, createdAt: true },
    });
    if (!user) throw new NotFoundException('User not found.');
    return user;
  }
}
