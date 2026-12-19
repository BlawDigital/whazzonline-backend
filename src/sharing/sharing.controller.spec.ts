import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { PrismaService } from 'prisma/prisma.service';
import { SharingController } from './sharing.controller';

describe('public shared links', () => {
  let app: INestApplication;
  const user = { findFirst: jest.fn() };
  const merchantContent = { findFirst: jest.fn() };
  const id = '9a8ee28c-63aa-4335-8d0e-7f7595f49215';
  const scroll = {
    id,
    caption: 'Our newest summer collection',
    mediaUrl: 'https://media.example.com/video.mp4',
    coverUrl: 'https://media.example.com/cover.jpg',
    merchant: { userId: 'merchant', storeName: 'Oden & Sons', logoUrl: null },
    products: [
      {
        id: 'shoe',
        name: 'Summer shoes',
        unitPrice: 1000,
        imageUrls: ['https://media.example.com/shoe.jpg'],
      },
    ],
    _count: { likes: 12, comments: 2 },
  };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [SharingController],
      providers: [
        { provide: PrismaService, useValue: { user, merchantContent } },
      ],
    }).compile();
    app = module.createNestApplication();
    await app.init();
  });
  afterAll(async () => app.close());
  beforeEach(() => jest.resetAllMocks());

  it('serves personalized referral metadata with a public invitation destination', async () => {
    user.findFirst.mockResolvedValue({
      referralCode: 'ABCD2345',
      firstName: '<Ada>',
      avatarUrl: 'https://media.example.com/ada.jpg',
      vendorProfile: null,
    });
    const response = await request(app.getHttpServer())
      .get('/share/referrals/abcd2345')
      .expect(200)
      .expect('Content-Type', /html/);
    expect(response.text).toContain(
      'content="&lt;Ada&gt; invited you to Whazzonline"',
    );
    expect(response.text).toContain(
      'content="https://media.example.com/ada.jpg"',
    );
    expect(response.text).toContain(
      'content="https://whazzonline.com/ref/ABCD2345"',
    );
    expect(response.text).not.toContain('<Ada>');
    expect(user.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          referralCode: { in: ['abcd2345', 'ABCD2345'] },
          isActive: true,
          isVerified: true,
        },
      }),
    );
  });

  it('uses the merchant public name and logo in referral previews', async () => {
    user.findFirst.mockResolvedValue({
      referralCode: 'ABCD2345',
      firstName: 'Ada',
      avatarUrl: null,
      vendorProfile: { storeName: 'Oden Store', logoUrl: '/uploads/logo.jpg' },
    });
    const response = await request(app.getHttpServer())
      .get('/share/referrals/ABCD2345')
      .expect(200);
    expect(response.text).toContain('Oden Store invited you to Whazzonline');
    expect(response.text).toContain(
      'https://api.whazzonline.com/uploads/logo.jpg',
    );
  });

  it('serves Scroll metadata and the exact same video and available products to the public page', async () => {
    merchantContent.findFirst.mockResolvedValue(scroll);
    const preview = await request(app.getHttpServer())
      .get(`/share/scrolls/${id}`)
      .expect(200)
      .expect('Content-Type', /html/);
    expect(preview.text).toContain('Oden &amp; Sons on Scrolls');
    expect(preview.text).toContain('https://media.example.com/cover.jpg');
    expect(preview.text).toContain(
      `content="https://whazzonline.com/scrolls/${id}"`,
    );
    expect(preview.text).toContain(
      'property="og:video" content="https://media.example.com/video.mp4"',
    );
    const details = await request(app.getHttpServer())
      .get(`/share/scrolls/${id}/data`)
      .expect(200);
    expect(details.body).toEqual(scroll);
    expect(merchantContent.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          kind: 'SCROLL',
          scrollStatus: 'LIVE',
          merchant: { setupCompleted: true, user: { isActive: true } },
          products: { some: { status: 'ACTIVE', quantity: { gt: 0 } } },
        }),
      }),
    );
  });

  it('falls back to the tagged product image and copy when a Scroll has no cover or caption', async () => {
    merchantContent.findFirst.mockResolvedValue({
      ...scroll,
      coverUrl: null,
      caption: '',
    });
    const preview = await request(app.getHttpServer())
      .get(`/share/scrolls/${id}`)
      .expect(200);
    expect(preview.text).toContain('https://media.example.com/shoe.jpg');
    expect(preview.text).toContain('Watch Summer shoes from Oden &amp; Sons');
  });

  it('returns 404 for unavailable invitations and Scrolls rather than generic metadata', async () => {
    user.findFirst.mockResolvedValue(null);
    merchantContent.findFirst.mockResolvedValue(null);
    await request(app.getHttpServer())
      .get('/share/referrals/missing-invitation')
      .expect(404);
    await request(app.getHttpServer()).get(`/share/scrolls/${id}`).expect(404);
    await request(app.getHttpServer())
      .get(`/share/scrolls/${id}/data`)
      .expect(404);
  });
});
