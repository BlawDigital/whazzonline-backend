import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from 'prisma/prisma.service';
import type { AdminScrollQueryDto } from './admin-moderation.dto';

@Injectable()
export class AdminModerationService {
  constructor(private readonly prisma: PrismaService) {}

  async listScrolls(query: AdminScrollQueryDto) {
    const page = Number(query.page);
    const pageSize = Number(query.pageSize);
    if (!Number.isInteger(page) || page < 1) {
      throw new BadRequestException('Page must be a positive integer.');
    }
    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
      throw new BadRequestException('Page size must be between 1 and 100.');
    }

    const conditions: Prisma.MerchantContentWhereInput[] = [
      { kind: 'SCROLL' },
    ];
    if (query.category?.trim()) {
      conditions.push({
        merchant: {
          is: {
            category: { contains: query.category.trim(), mode: 'insensitive' },
          },
        },
      });
    }
    if (query.vendor?.trim()) {
      conditions.push({
        merchant: {
          is: {
            storeName: { contains: query.vendor.trim(), mode: 'insensitive' },
          },
        },
      });
    }
    if (query.search?.trim()) {
      const search = query.search.trim();
      conditions.push({
        OR: [
          { title: { contains: search, mode: 'insensitive' } },
          { caption: { contains: search, mode: 'insensitive' } },
          {
            merchant: {
              is: {
                storeName: { contains: search, mode: 'insensitive' },
              },
            },
          },
        ],
      });
    }
    const where: Prisma.MerchantContentWhereInput = { AND: conditions };
    const [scrolls, total] = await this.prisma.$transaction([
      this.prisma.merchantContent.findMany({
        where,
        select: {
          id: true,
          createdAt: true,
          title: true,
          caption: true,
          mediaUrl: true,
          mediaType: true,
          topic: true,
          merchant: {
            select: {
              id: true,
              userId: true,
              storeName: true,
              category: true,
              subCategory: true,
              user: {
                select: { firstName: true, lastName: true, email: true },
              },
            },
          },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.merchantContent.count({ where }),
    ]);

    return {
      scrolls,
      total,
      page,
      pageSize,
      dataCoverage: {
        reviewStatus: false,
        views: false,
        likes: false,
        reports: false,
      },
    };
  }
}
