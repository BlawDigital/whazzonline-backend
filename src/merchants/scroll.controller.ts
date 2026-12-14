import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Header,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { IsIn, IsString, MaxLength } from 'class-validator';
import { PrismaService } from 'prisma/prisma.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthenticatedRequest } from '../auth/guards/authenticated-request';
import { FeedDto } from './merchant.dto';
class CommentDto {
  @IsString() @MaxLength(500) body!: string;
}
class ReviewDto {
  @IsIn(['LIVE', 'REJECTED']) status!: 'LIVE' | 'REJECTED';
}
const live = {
  kind: 'SCROLL',
  scrollStatus: 'LIVE',
  merchant: { setupCompleted: true, user: { isActive: true } },
  products: { some: { status: 'ACTIVE' as const, quantity: { gt: 0 } } },
};
const commentFields = {
  id: true,
  body: true,
  createdAt: true,
  user: { select: { firstName: true } },
};
@Controller('merchants/scrolls')
export class ScrollController {
  constructor(private readonly db: PrismaService) {}
  private async check(id: string) {
    if (
      !(await this.db.merchantContent.findFirst({
        where: { ...live, id },
        select: { id: true },
      }))
    )
      throw new NotFoundException('This Scroll is no longer available.');
  }
  private async admin(id: string) {
    if (
      !(await this.db.user.findFirst({
        where: { id, role: 'ADMIN', isActive: true },
        select: { id: true },
      }))
    )
      throw new ForbiddenException();
  }
  private async list(
    q: FeedDto,
    userId?: string,
    mode: 'feed' | 'mine' | 'review' = 'feed',
  ) {
    const rows = await this.db.merchantContent.findMany({
      where:
        mode === 'mine'
          ? { kind: 'SCROLL', merchant: { userId } }
          : mode === 'review'
            ? { kind: 'SCROLL', scrollStatus: 'PENDING' }
            : {
                ...live,
                ...(q.merchantId
                  ? { merchant: { ...live.merchant, userId: q.merchantId } }
                  : {}),
              },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: q.offset,
      take: q.limit + 1,
      select: {
        id: true,
        caption: true,
        mediaUrl: true,
        coverUrl: true,
        shareCount: true,
        scrollStatus: true,
        merchant: {
          select: {
            userId: true,
            storeName: true,
            description: true,
            logoUrl: true,
            reviewStatus: true,
            city: true,
            state: true,
          },
        },
        products: {
          where: { status: 'ACTIVE', quantity: { gt: 0 } },
          select: { id: true, name: true, imageUrls: true, unitPrice: true },
          orderBy: { id: 'asc' },
        },
        likes: { where: { userId: userId ?? '' }, select: { userId: true } },
        _count: { select: { likes: true, comments: true } },
      },
    });
    return {
      items: rows
        .slice(0, q.limit)
        .map(({ likes, ...row }) => ({ ...row, liked: likes.length > 0 })),
      hasMore: rows.length > q.limit,
    };
  }
  @Get('public') browse(@Query() q: FeedDto) {
    return this.list(q);
  }
  @UseGuards(JwtAuthGuard) @Get() feed(
    @Req() r: AuthenticatedRequest,
    @Query() q: FeedDto,
  ) {
    return this.list(q, r.user.sub);
  }
  @UseGuards(JwtAuthGuard) @Get('mine') mine(
    @Req() r: AuthenticatedRequest,
    @Query() q: FeedDto,
  ) {
    return this.list(q, r.user.sub, 'mine');
  }
  @UseGuards(JwtAuthGuard) @Get('review') async queue(
    @Req() r: AuthenticatedRequest,
    @Query() q: FeedDto,
  ) {
    await this.admin(r.user.sub);
    return this.list(q, r.user.sub, 'review');
  }
  @UseGuards(JwtAuthGuard) @Patch(':id/review') async review(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
    @Body() dto: ReviewDto,
  ) {
    await this.admin(r.user.sub);
    const result = await this.db.merchantContent.updateMany({
      where: { id, kind: 'SCROLL', scrollStatus: 'PENDING' },
      data: { scrollStatus: dto.status, reviewedAt: new Date() },
    });
    if (!result.count) throw new NotFoundException();
    return result;
  }
  @UseGuards(JwtAuthGuard) @Post(':id/like') async like(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
  ) {
    await this.check(id);
    const data = { contentId: id, userId: r.user.sub };
    await this.db.scrollLike.createMany({ data: [data], skipDuplicates: true });
    return { liked: true };
  }
  @UseGuards(JwtAuthGuard) @Delete(':id/like') unlike(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
  ) {
    return this.db.scrollLike.deleteMany({
      where: { contentId: id, userId: r.user.sub },
    });
  }
  @UseGuards(JwtAuthGuard) @Post(':id/share') async share(
    @Param('id') id: string,
  ) {
    await this.check(id);
    return this.db.merchantContent.update({
      where: { id },
      data: { shareCount: { increment: 1 } },
      select: { shareCount: true },
    });
  }
  @Get(':id/comments') async comments(
    @Param('id') id: string,
    @Query() q: FeedDto,
  ) {
    await this.check(id);
    return this.db.scrollComment.findMany({
      where: { contentId: id },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: commentFields,
      take: q.limit,
      skip: q.offset,
    });
  }
  @UseGuards(JwtAuthGuard) @Post(':id/comments') async comment(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
    @Body() dto: CommentDto,
  ) {
    await this.check(id);
    if (!dto.body.trim()) throw new BadRequestException('Write a comment.');
    return this.db.scrollComment.create({
      data: { contentId: id, userId: r.user.sub, body: dto.body.trim() },
      select: commentFields,
    });
  }
  @Get(':id/watch')
  @Header('Content-Type', 'text/html; charset=utf-8')
  async watch(@Param('id', ParseUUIDPipe) id: string) {
    const item = await this.db.merchantContent.findFirst({
      where: { ...live, id },
      select: {
        mediaUrl: true,
        merchant: { select: { userId: true } },
        products: {
          where: { status: 'ACTIVE', quantity: { gt: 0 } },
          select: { id: true, name: true },
        },
      },
    });
    if (!item) throw new NotFoundException('Scroll unavailable');
    const escape = (s: string) =>
      s
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('"', '&quot;');
    return (
      '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Whazzonline Scroll</title><style>body{background:#111;text-align:center;font:16px system-ui}video{width:100%;height:75vh}a{display:block;margin:12px auto;background:#085e55;color:white;padding:16px;border-radius:30px;max-width:400px}</style><video playsinline controls src="' +
      escape(item.mediaUrl) +
      '"></video>' +
      item.products
        .map(
          (p) =>
            '<a href="https://whazzonline.com/marketplace/product/' +
            encodeURIComponent(item.merchant.userId) +
            '/' +
            encodeURIComponent(p.id) +
            '">Shop ' +
            escape(p.name) +
            '</a>',
        )
        .join('')
    );
  }
}
