import { BadRequestException, NotFoundException } from '@nestjs/common';
import { PrismaService } from 'prisma/prisma.service';
import { cloudinaryClient } from '../storage/cloudinary-storage';
import { reprocessMerchantVideo, uploadMerchantMedia } from './merchant-media';
import { ScrollManagementService } from './scroll-management.service';

jest.mock('prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('./merchant-media', () => ({
  reprocessMerchantVideo: jest.fn(),
  uploadMerchantMedia: jest.fn(),
}));
jest.mock('../storage/cloudinary-storage', () => ({
  cloudinaryClient: jest.fn(),
}));

describe('Scroll edit persistence and authorization', () => {
  const productId = '30a74611-0100-4cbd-b0d8-3e34ad949d1d';
  const originalMedia = 'whazzonline/merchant-content/original';
  const replacementMedia = 'whazzonline/merchant-content/replacement';
  const db = {
    merchantContent: { findFirst: jest.fn(), update: jest.fn() },
    product: { count: jest.fn() },
    $transaction: jest.fn(),
  };
  const destroy = jest.fn();
  const service = new ScrollManagementService(db as unknown as PrismaService);
  const transformed = {
    mediaUrl: 'https://media.test/new.mp4',
    coverUrl: 'https://media.test/new.jpg',
    mediaType: 'VIDEO',
    publicId: replacementMedia,
    resourceType: 'video' as const,
  };
  beforeEach(() => {
    jest.resetAllMocks();
    db.merchantContent.findFirst.mockResolvedValue({
      merchantId: 'profile',
      mediaPublicId: originalMedia,
      products: [{ id: productId }],
    });
    db.product.count.mockResolvedValue(1);
    db.$transaction.mockImplementation((run: (tx: typeof db) => unknown) =>
      run(db),
    );
    db.merchantContent.update.mockResolvedValue({
      id: 'scroll',
      shareCount: 7,
      _count: { likes: 4, comments: 3 },
    });
    jest.mocked(reprocessMerchantVideo).mockResolvedValue(transformed);
    jest.mocked(uploadMerchantMedia).mockResolvedValue(transformed);
    destroy.mockResolvedValue({});
    jest
      .mocked(cloudinaryClient)
      .mockReturnValue({ uploader: { destroy } } as unknown as ReturnType<
        typeof cloudinaryClient
      >);
  });
  it('denies another owner or inactive/missing merchant before reading media or updating', async () => {
    db.merchantContent.findFirst.mockResolvedValue(null);
    await expect(
      service.update('other', 'scroll', { start: 2 }),
    ).rejects.toThrow(NotFoundException);
    expect(db.merchantContent.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: 'scroll',
          kind: 'SCROLL',
          merchant: {
            userId: 'other',
            setupCompleted: true,
            user: { isActive: true },
          },
        },
      }),
    );
    expect(reprocessMerchantVideo).not.toHaveBeenCalled();
    expect(uploadMerchantMedia).not.toHaveBeenCalled();
    expect(db.$transaction).not.toHaveBeenCalled();
  });
  it('trims the stored video and updates the same Scroll while preserving engagement', async () => {
    const result = await service.update('merchant', 'scroll', {
      title: '  New title  ',
      caption: '  Caption  ',
      productIds: productId,
      start: 3,
      duration: 12,
      cover: 2,
    });
    expect(reprocessMerchantVideo).toHaveBeenCalledWith(originalMedia, {
      start: 3,
      duration: 12,
      cover: 2,
    });
    expect(uploadMerchantMedia).not.toHaveBeenCalled();
    expect(db.merchantContent.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: 'scroll',
          mediaPublicId: originalMedia,
          merchant: {
            userId: 'merchant',
            setupCompleted: true,
            user: { isActive: true },
          },
        },
        data: {
          title: 'New title',
          caption: 'Caption',
          products: { set: [{ id: productId }] },
          mediaUrl: transformed.mediaUrl,
          mediaPublicId: replacementMedia,
          mediaType: 'VIDEO',
          coverUrl: transformed.coverUrl,
        },
        select: expect.objectContaining({
          _count: { select: { likes: true, comments: true } },
          shareCount: true,
        }),
      }),
    );
    expect(result).toEqual({
      id: 'scroll',
      shareCount: 7,
      _count: { likes: 4, comments: 3 },
    });
    expect(destroy).toHaveBeenCalledWith(originalMedia, {
      resource_type: 'video',
      invalidate: true,
    });
    expect(db.product.count).toHaveBeenCalledTimes(2);
  });
  it('edits metadata without replacing video and rejects invalid or unavailable tags', async () => {
    await service.update('merchant', 'scroll', { caption: '' });
    expect(reprocessMerchantVideo).not.toHaveBeenCalled();
    expect(uploadMerchantMedia).not.toHaveBeenCalled();
    expect(destroy).not.toHaveBeenCalled();
    expect(db.merchantContent.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { caption: '', products: { set: [{ id: productId }] } },
      }),
    );
    for (const productIds of [
      '',
      'bad-id',
      Array.from(
        { length: 11 },
        (_, index) =>
          `30a74611-0100-4cbd-b0d8-3e34ad949d${index.toString().padStart(2, '0')}`,
      ).join(','),
    ]) {
      await expect(
        service.update('merchant', 'scroll', { productIds }),
      ).rejects.toThrow(BadRequestException);
    }
    db.product.count.mockResolvedValue(0);
    await expect(
      service.update('merchant', 'scroll', { productIds: productId }),
    ).rejects.toThrow(BadRequestException);
  });
  it('accepts a replacement video and rejects nonvideo uploads or invalid cover', async () => {
    const file = { mimetype: 'video/mp4' } as Express.Multer.File;
    await service.update('merchant', 'scroll', { duration: 10 }, file);
    expect(uploadMerchantMedia).toHaveBeenCalledWith(file, {
      start: 0,
      duration: 10,
      cover: 0,
    });
    await expect(
      service.update('merchant', 'scroll', {}, {
        mimetype: 'image/jpeg',
      } as Express.Multer.File),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.update('merchant', 'scroll', { duration: 5, cover: 5 }),
    ).rejects.toThrow(BadRequestException);
  });
  it('cleans up only the fresh video after a database failure, preserving the previous media', async () => {
    db.merchantContent.update.mockRejectedValue(new Error('save failed'));
    await expect(
      service.update('merchant', 'scroll', { duration: 10 }),
    ).rejects.toThrow('save failed');
    expect(destroy).toHaveBeenCalledWith(replacementMedia, {
      resource_type: 'video',
      invalidate: true,
    });
    expect(destroy).not.toHaveBeenCalledWith(originalMedia, expect.anything());
  });
  it('rechecks changed media and product availability inside the transaction', async () => {
    db.merchantContent.findFirst
      .mockResolvedValueOnce({
        merchantId: 'profile',
        mediaPublicId: originalMedia,
        products: [{ id: productId }],
      })
      .mockResolvedValueOnce(null);
    await expect(
      service.update('merchant', 'scroll', { duration: 10 }),
    ).rejects.toThrow(NotFoundException);
    expect(db.merchantContent.update).not.toHaveBeenCalled();
    expect(destroy).toHaveBeenCalledWith(replacementMedia, expect.anything());
  });
});
