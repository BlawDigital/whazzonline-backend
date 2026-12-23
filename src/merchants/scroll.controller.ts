import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  Redirect,
  UseGuards,
  UnauthorizedException,
} from '@nestjs/common';
import { IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { PrismaService } from 'prisma/prisma.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthenticatedRequest } from '../auth/guards/authenticated-request';
import { FeedDto } from './merchant.dto';
class CommentDto {
  @IsString() @MaxLength(500) body!: string;
  @IsOptional() @IsUUID() parentId?: string;
}
class CommentsQueryDto extends FeedDto {
  @IsOptional() @IsUUID() parentId?: string;
  @IsOptional() @IsIn(['top', 'newest']) sort?: 'top' | 'newest';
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
  parentId: true,
  userId: true,
  user: {
    select: {
      firstName: true,
      avatarUrl: true,
      vendorProfile: { select: { logoUrl: true } },
    },
  },
  _count: { select: { likes: true, replies: true } },
};

function commentIdentity(
  user: {
    firstName: string | null;
    avatarUrl: string | null;
    vendorProfile: { logoUrl: string | null } | null;
  },
  authorId: string,
  merchant: {
    userId: string;
    storeName: string;
    logoUrl: string | null;
    reviewStatus: string;
  },
  viewerId?: string,
) {
  const isCreator = authorId === merchant.userId;
  return {
    user: {
      firstName: user.firstName,
      avatarUrl:
        user.avatarUrl?.trim() || user.vendorProfile?.logoUrl?.trim() || null,
    },
    isMine: authorId === viewerId,
    canDelete: authorId === viewerId || merchant.userId === viewerId,
    isCreator,
    ...(isCreator && {
      creator: {
        storeName: merchant.storeName,
        logoUrl: merchant.logoUrl,
        reviewStatus: merchant.reviewStatus,
      },
    }),
  };
}

@Controller('merchants/scrolls')
export class ScrollController {
  constructor(private readonly db: PrismaService) {}
  private async check(id: string) {
    const content = await this.db.merchantContent.findFirst({
      where: { ...live, id },
      select: {
        id: true,
        merchant: {
          select: {
            userId: true,
            storeName: true,
            logoUrl: true,
            reviewStatus: true,
          },
        },
      },
    });
    if (!content)
      throw new NotFoundException('This Scroll is no longer available.');
    return content;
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
          ? { kind: 'SCROLL', merchant: { userId, user: { isActive: true } } }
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
        title: true,
        createdAt: true,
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
          ...(mode === 'mine'
            ? {}
            : { where: { status: 'ACTIVE' as const, quantity: { gt: 0 } } }),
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
    if (!r.user.sub) throw new UnauthorizedException();
    return this.list(q, r.user.sub, 'mine');
  }
  @UseGuards(JwtAuthGuard) @Get(':id/likes') async likers(
    @Req() r: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() q: FeedDto,
  ) {
    if (!r.user.sub) throw new UnauthorizedException();
    const owned = await this.db.merchantContent.findFirst({
      where: {
        id,
        kind: 'SCROLL',
        merchant: { userId: r.user.sub, user: { isActive: true } },
      },
      select: { id: true },
    });
    if (!owned) throw new NotFoundException('This Scroll is unavailable.');
    const rows = await this.db.scrollLike.findMany({
      where: { contentId: id },
      orderBy: { userId: 'asc' },
      skip: q.offset,
      take: q.limit + 1,
      select: {
        user: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            avatarUrl: true,
          },
        },
      },
    });
    return {
      items: rows.slice(0, q.limit).map((row) => row.user),
      hasMore: rows.length > q.limit,
    };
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
  @Get(':id/comments') comments(
    @Param('id') id: string,
    @Query() q: CommentsQueryDto,
  ) {
    return this.listComments(id, q);
  }
  @UseGuards(JwtAuthGuard) @Get(':id/comments/member') memberComments(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
    @Query() q: CommentsQueryDto,
  ) {
    return this.listComments(id, q, r.user.sub);
  }
  private async listComments(id: string, q: CommentsQueryDto, userId?: string) {
    const content = await this.check(id);
    const rows = await this.db.scrollComment.findMany({
      where: { contentId: id, parentId: q.parentId ?? null },
      orderBy:
        q.sort === 'top'
          ? [
              { likes: { _count: 'desc' } },
              { createdAt: 'desc' },
              { id: 'desc' },
            ]
          : [{ createdAt: 'desc' }, { id: 'desc' }],
      select: {
        ...commentFields,
        likes: { where: { userId: userId ?? '' }, select: { userId: true } },
      },
      take: q.limit,
      skip: q.offset,
    });
    const roots = q.parentId
      ? []
      : rows.filter((row) => row._count.replies > 0).map((row) => row.id);
    const counts = roots.length
      ? await this.db.scrollComment.groupBy({
          by: ['parentId'],
          where: {
            contentId: id,
            userId: content.merchant.userId,
            parentId: { in: roots },
          },
          _count: { _all: true },
        })
      : [];
    const creatorReplies = new Map(
      counts.map((c) => [c.parentId, c._count._all]),
    );
    return rows.map(({ likes, user, userId: authorId, ...row }) => ({
      ...row,
      ...commentIdentity(user, authorId, content.merchant, userId),
      liked: likes.length > 0,
      creatorReplyCount: creatorReplies.get(row.id) ?? 0,
    }));
  }
  @UseGuards(JwtAuthGuard) @Post(':id/comments') async comment(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
    @Body() dto: CommentDto,
  ) {
    const content = await this.check(id);
    if (!dto.body.trim()) throw new BadRequestException('Write a comment.');
    if (dto.parentId) {
      const parent = await this.db.scrollComment.findFirst({
        where: { id: dto.parentId, contentId: id, parentId: null },
        select: { id: true },
      });
      if (!parent)
        throw new BadRequestException('This comment is no longer available.');
    }
    const { userId, user, ...row } = await this.db.scrollComment.create({
      data: {
        contentId: id,
        userId: r.user.sub,
        body: dto.body.trim(),
        parentId: dto.parentId,
      },
      select: commentFields,
    });
    return {
      ...row,
      ...commentIdentity(user, userId, content.merchant, r.user.sub),
      liked: false,
      creatorReplyCount: 0,
    };
  }
  private async checkComment(contentId: string, commentId: string) {
    await this.check(contentId);
    const comment = await this.db.scrollComment.findFirst({
      where: { id: commentId, contentId },
      select: { id: true },
    });
    if (!comment)
      throw new NotFoundException('This comment is no longer available.');
  }
  @UseGuards(JwtAuthGuard)
  @Post(':id/comments/:commentId/like')
  async likeComment(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
    @Param('commentId', ParseUUIDPipe) commentId: string,
  ) {
    await this.checkComment(id, commentId);
    await this.db.scrollCommentLike.createMany({
      data: [{ commentId, userId: r.user.sub }],
      skipDuplicates: true,
    });
    return { liked: true };
  }
  @UseGuards(JwtAuthGuard)
  @Delete(':id/comments/:commentId/like')
  async unlikeComment(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
    @Param('commentId', ParseUUIDPipe) commentId: string,
  ) {
    await this.checkComment(id, commentId);
    await this.db.scrollCommentLike.deleteMany({
      where: { commentId, userId: r.user.sub },
    });
    return { liked: false };
  }
  @UseGuards(JwtAuthGuard)
  @Delete(':id/comments/:commentId')
  async deleteComment(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
    @Param('commentId', ParseUUIDPipe) commentId: string,
  ) {
    const content = await this.check(id);
    const comment = await this.db.scrollComment.findFirst({
      where: { id: commentId, contentId: id },
      select: { userId: true, _count: { select: { replies: true } } },
    });
    if (!comment)
      throw new NotFoundException('This comment is no longer available.');
    if (comment.userId !== r.user.sub && content.merchant.userId !== r.user.sub)
      throw new ForbiddenException('You cannot delete this comment.');
    await this.db.scrollComment.delete({ where: { id: commentId } });
    return { deleted: 1 + comment._count.replies };
  }
  @Get(':id/watch')
  @Redirect()
  watch(@Param('id', ParseUUIDPipe) id: string) {
    return {
      url: `https://whazzonline.com/scrolls/${encodeURIComponent(id)}`,
      statusCode: 302,
    };
  }
}
