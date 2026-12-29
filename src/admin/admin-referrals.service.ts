import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from 'prisma/prisma.service';
import type { AdminReferralsQueryDto } from './admin-referrals.dto';

@Injectable()
export class AdminReferralsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(query: AdminReferralsQueryDto) {
    if (query.from && query.to && new Date(query.from) > new Date(query.to)) {
      throw new BadRequestException('The start date must be before the end date.');
    }

    const conditions: Prisma.ReferralWhereInput[] = [];
    if (query.status) conditions.push({ status: query.status });
    if (query.flagged === 'flagged') {
      conditions.push({ flaggedAt: { not: null } });
    } else if (query.flagged === 'unflagged') {
      conditions.push({ flaggedAt: null });
    }
    if (query.from || query.to) {
      conditions.push({
        createdAt: {
          ...(query.from ? { gte: new Date(query.from) } : {}),
          ...(query.to ? { lte: new Date(query.to) } : {}),
        },
      });
    }
    if (query.search?.trim()) {
      const search = query.search.trim();
      conditions.push({
        OR: [
          { id: { contains: search, mode: 'insensitive' } },
          { refereeName: { contains: search, mode: 'insensitive' } },
          {
            referrer: {
              is: {
                OR: [
                  { id: { contains: search, mode: 'insensitive' } },
                  { firstName: { contains: search, mode: 'insensitive' } },
                  { lastName: { contains: search, mode: 'insensitive' } },
                  { email: { contains: search, mode: 'insensitive' } },
                  { phone: { contains: search, mode: 'insensitive' } },
                ],
              },
            },
          },
          {
            referee: {
              is: {
                OR: [
                  { id: { contains: search, mode: 'insensitive' } },
                  { firstName: { contains: search, mode: 'insensitive' } },
                  { lastName: { contains: search, mode: 'insensitive' } },
                  { email: { contains: search, mode: 'insensitive' } },
                  { phone: { contains: search, mode: 'insensitive' } },
                ],
              },
            },
          },
        ],
      });
    }

    const where: Prisma.ReferralWhereInput = { AND: conditions };
    const [referrals, total, statusGroups, flaggedCount] = await Promise.all([
        this.prisma.referral.findMany({
          where,
          select: {
            id: true,
            createdAt: true,
            refereeName: true,
            status: true,
            rewardAmount: true,
            statusReason: true,
            qualifiedAt: true,
            completedAt: true,
            flaggedAt: true,
            flagReason: true,
            reviewedAt: true,
            referrer: {
              select: {
                id: true,
                firstName: true,
                lastName: true,
                email: true,
                phone: true,
              },
            },
            referee: {
              select: {
                id: true,
                firstName: true,
                lastName: true,
                email: true,
                phone: true,
              },
            },
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          skip: (query.page - 1) * query.pageSize,
          take: query.pageSize,
        }),
        this.prisma.referral.count({ where }),
        this.prisma.referral.groupBy({
          by: ['status'],
          where,
          orderBy: { status: 'asc' },
          _count: { _all: true },
        }),
        this.prisma.referral.count({
          where: { AND: [...conditions, { flaggedAt: { not: null } }] },
        }),
      ]);

    return {
      referrals,
      total,
      page: query.page,
      pageSize: query.pageSize,
      statusCounts: Object.fromEntries(
        statusGroups.map(({ status, _count }) => [status, _count._all]),
      ),
      flaggedCount,
    };
  }

  listFlagged() {
    return this.prisma.referral.findMany({
      where: { flaggedAt: { not: null }, reviewedAt: null },
      select: {
        id: true,
        createdAt: true,
        flaggedAt: true,
        flagReason: true,
        refereeName: true,
        status: true,
        referrer: {
          select: { id: true, firstName: true, email: true, phone: true },
        },
        referee: {
          select: { id: true, firstName: true, email: true, phone: true },
        },
      },
      orderBy: { flaggedAt: 'asc' },
      take: 100,
    });
  }
}
