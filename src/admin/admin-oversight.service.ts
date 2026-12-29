import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from 'prisma/prisma.service';
import { AdminAuditQueryDto, CreateAdminSavedViewDto } from './admin-saved-views.dto';

const viewFilterKeys: Record<string, string[]> = {
  TRANSACTIONS: ['search', 'status', 'from', 'to', 'minAmount', 'maxAmount'],
  USERS: [
    'search',
    'type',
    'status',
    'city',
    'state',
    'createdFrom',
    'createdTo',
    'minSpend',
    'maxSpend',
  ],
  VENDORS: ['search', 'status'],
  DELIVERIES: ['status'],
};

@Injectable()
export class AdminOversightService {
  constructor(private readonly prisma: PrismaService) {}

  listViews(userId: string) {
    return this.prisma.adminSavedView.findMany({
      where: { userId },
      orderBy: [{ entity: 'asc' }, { name: 'asc' }],
    });
  }

  async createView(userId: string, dto: CreateAdminSavedViewDto) {
    const name = dto.name.trim();
    if (!name) throw new BadRequestException('View name is required.');
    const allowedKeys = viewFilterKeys[dto.entity];
    if (!allowedKeys) throw new BadRequestException('Unsupported view type.');
    const filters: Record<string, string> = {};
    for (const [key, value] of Object.entries(dto.filters)) {
      if (!allowedKeys.includes(key) || typeof value !== 'string' || value.length > 200) {
        throw new BadRequestException(`Invalid filter: ${key}.`);
      }
      if (value.trim()) filters[key] = value.trim();
    }
    return this.prisma.adminSavedView.create({
      data: { userId, name, entity: dto.entity, filters },
    });
  }

  async deleteView(userId: string, viewId: string) {
    const result = await this.prisma.adminSavedView.deleteMany({
      where: { id: viewId, userId },
    });
    if (!result.count) throw new NotFoundException('Saved view not found.');
    return { id: viewId, deleted: true };
  }

  async listAudit(query: AdminAuditQueryDto) {
    const page = Number(query.page);
    const pageSize = Number(query.pageSize);
    if (!Number.isInteger(page) || page < 1) {
      throw new BadRequestException('Page must be a positive integer.');
    }
    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
      throw new BadRequestException('Page size must be between 1 and 100.');
    }
    if (query.from && query.to && new Date(query.from) > new Date(query.to)) {
      throw new BadRequestException('The start date must be before the end date.');
    }
    const conditions: Prisma.AdminAuditEventWhereInput[] = [];
    if (query.entityType?.trim()) {
      conditions.push({ entityType: { equals: query.entityType.trim(), mode: 'insensitive' } });
    }
    if (query.action?.trim()) {
      conditions.push({ action: { contains: query.action.trim(), mode: 'insensitive' } });
    }
    if (query.actor?.trim()) {
      const actor = query.actor.trim();
      conditions.push({
        OR: [
          { actorUserId: { contains: actor, mode: 'insensitive' } },
          { actor: { is: { email: { contains: actor, mode: 'insensitive' } } } },
          { actor: { is: { firstName: { contains: actor, mode: 'insensitive' } } } },
          { actor: { is: { lastName: { contains: actor, mode: 'insensitive' } } } },
        ],
      });
    }
    if (query.target?.trim()) {
      conditions.push({
        entityId: { contains: query.target.trim(), mode: 'insensitive' },
      });
    }
    if (query.search?.trim()) {
      const search = query.search.trim();
      conditions.push({
        OR: [
          { entityId: { contains: search, mode: 'insensitive' } },
          { reason: { contains: search, mode: 'insensitive' } },
          { actor: { is: { email: { contains: search, mode: 'insensitive' } } } },
          { actor: { is: { firstName: { contains: search, mode: 'insensitive' } } } },
          { actor: { is: { lastName: { contains: search, mode: 'insensitive' } } } },
        ],
      });
    }
    if (query.from || query.to) {
      const isDateOnly = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value);
      const from = query.from
        ? isDateOnly(query.from)
          ? new Date(`${query.from}T00:00:00+01:00`)
          : new Date(query.from)
        : undefined;
      const to = query.to
        ? isDateOnly(query.to)
          ? new Date(
              new Date(`${query.to}T00:00:00+01:00`).getTime() +
                24 * 60 * 60 * 1000,
            )
          : new Date(query.to)
        : undefined;
      conditions.push({
        createdAt: {
          ...(from ? { gte: from } : {}),
          ...(to
            ? query.to && isDateOnly(query.to)
              ? { lt: to }
              : { lte: to }
            : {}),
        },
      });
    }
    const where: Prisma.AdminAuditEventWhereInput = { AND: conditions };
    const [events, total] = await this.prisma.$transaction([
      this.prisma.adminAuditEvent.findMany({
        where,
        include: {
          actor: {
            select: { id: true, firstName: true, lastName: true, email: true },
          },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.adminAuditEvent.count({ where }),
    ]);
    return { events, total, page, pageSize };
  }
}
