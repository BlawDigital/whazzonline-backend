import {
  BadRequestException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { isUUID } from 'class-validator';
import { PrismaService } from 'prisma/prisma.service';
import { cloudinaryClient } from '../storage/cloudinary-storage';
import { reprocessMerchantVideo, uploadMerchantMedia } from './merchant-media';
import { ScrollEditDto } from './scroll-edit.dto';

@Injectable()
export class ScrollManagementService {
  constructor(private readonly db: PrismaService) {}

  private async removeVideo(publicId: string) {
    if (!/^whazzonline\/merchant-content\/[A-Za-z0-9_-]+$/.test(publicId))
      return;
    try {
      await cloudinaryClient().uploader.destroy(publicId, {
        resource_type: 'video',
        invalidate: true,
      });
    } catch {
      // Storage cleanup must not undo a successful edit or mask its failure.
    }
  }

  async update(
    userId: string,
    id: string,
    dto: ScrollEditDto,
    file?: Express.Multer.File,
  ) {
    if (!userId) throw new UnauthorizedException();
    const owner = { userId, setupCompleted: true, user: { isActive: true } };
    const content = await this.db.merchantContent.findFirst({
      where: { id, kind: 'SCROLL', merchant: owner },
      select: {
        merchantId: true,
        mediaPublicId: true,
        products: { select: { id: true } },
      },
    });
    if (!content) throw new NotFoundException('This Scroll is unavailable.');
    if (dto.title !== undefined && dto.title.trim().length < 2)
      throw new BadRequestException(
        'Add a title with at least two characters.',
      );
    if (file && !file.mimetype.startsWith('video/'))
      throw new BadRequestException('Choose a video for your Scroll.');
    const ids =
      dto.productIds === undefined
        ? content.products.map((product) => product.id)
        : [...new Set(dto.productIds.split(',').map((value) => value.trim()))];
    if (!ids.length || ids.length > 10 || ids.some((value) => !isUUID(value)))
      throw new BadRequestException(
        'Tag one to ten available products from your store.',
      );
    const productFilter = {
      id: { in: ids },
      vendorProfileId: content.merchantId,
      status: 'ACTIVE' as const,
      quantity: { gt: 0 },
    };
    if ((await this.db.product.count({ where: productFilter })) !== ids.length)
      throw new BadRequestException(
        'Tag one to ten available products from your store.',
      );
    const transform =
      !!file ||
      dto.start !== undefined ||
      dto.duration !== undefined ||
      dto.cover !== undefined;
    const clip = {
      start: dto.start ?? 0,
      duration: dto.duration ?? 60,
      cover: dto.cover ?? 0,
    };
    if (clip.cover >= clip.duration)
      throw new BadRequestException('Choose a cover within the trimmed video.');
    const media = file
      ? await uploadMerchantMedia(file, clip)
      : transform
        ? await reprocessMerchantVideo(content.mediaPublicId, clip)
        : undefined;
    let updated: Awaited<ReturnType<typeof this.save>>;
    try {
      updated = await this.save(
        id,
        owner,
        content.mediaPublicId,
        productFilter,
        ids,
        dto,
        media,
      );
    } catch (error) {
      if (media) await this.removeVideo(media.publicId);
      throw error;
    }
    if (media) await this.removeVideo(content.mediaPublicId);
    return updated;
  }

  private save(
    id: string,
    owner: {
      userId: string;
      setupCompleted: boolean;
      user: { isActive: boolean };
    },
    previousMedia: string,
    productFilter: {
      id: { in: string[] };
      vendorProfileId: string;
      status: 'ACTIVE';
      quantity: { gt: number };
    },
    ids: string[],
    dto: ScrollEditDto,
    media: Awaited<ReturnType<typeof uploadMerchantMedia>> | undefined,
  ) {
    return this.db.$transaction(async (tx) => {
      // Check again after media processing; the owner, products or video may change.
      const current = await tx.merchantContent.findFirst({
        where: {
          id,
          kind: 'SCROLL',
          merchant: owner,
          mediaPublicId: previousMedia,
        },
        select: { id: true },
      });
      if (!current)
        throw new NotFoundException('This Scroll has changed. Reload it.');
      if ((await tx.product.count({ where: productFilter })) !== ids.length)
        throw new BadRequestException(
          'Tag one to ten available products from your store.',
        );
      return tx.merchantContent.update({
        where: { id, mediaPublicId: previousMedia, merchant: owner },
        data: {
          ...(dto.title !== undefined ? { title: dto.title.trim() } : {}),
          ...(dto.caption !== undefined ? { caption: dto.caption.trim() } : {}),
          products: { set: ids.map((productId) => ({ id: productId })) },
          ...(media
            ? {
                mediaUrl: media.mediaUrl,
                mediaPublicId: media.publicId,
                mediaType: media.mediaType,
                coverUrl: media.coverUrl,
              }
            : {}),
        },
        select: {
          id: true,
          title: true,
          caption: true,
          createdAt: true,
          mediaUrl: true,
          mediaType: true,
          coverUrl: true,
          scrollStatus: true,
          shareCount: true,
          products: {
            select: { id: true, name: true, imageUrls: true, unitPrice: true },
          },
          _count: { select: { likes: true, comments: true } },
        },
      });
    });
  }
}
