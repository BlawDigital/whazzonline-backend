import type { Server } from 'node:http';
import { Test } from '@nestjs/testing';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { JwtModule, JwtService } from '@nestjs/jwt';
import request from 'supertest';
import { PrismaService } from 'prisma/prisma.service';
import { ScrollController } from './scroll.controller';

describe('Scroll comments HTTP contract', () => {
  let app: INestApplication<Server>;
  let jwt: JwtService;
  const contentId = '730f07ac-59d1-48bf-9bc8-f2b9b96270b3';
  const commentId = '9e213ca3-c502-4d80-a640-58551d7dceab';
  const db = {
    merchantContent: { findFirst: jest.fn(), findMany: jest.fn() },
    scrollLike: { findMany: jest.fn() },
    scrollComment: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
      delete: jest.fn(),
    },
    scrollCommentLike: { createMany: jest.fn(), deleteMany: jest.fn() },
  };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [JwtModule.register({ global: true, secret: 'scroll-test' })],
      controllers: [ScrollController],
      providers: [{ provide: PrismaService, useValue: db }],
    }).compile();
    app = module.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    );
    await app.init();
    jwt = module.get(JwtService);
  });
  afterAll(async () => app.close());
  beforeEach(() => {
    jest.clearAllMocks();
    db.merchantContent.findFirst.mockResolvedValue({
      id: contentId,
      merchant: {
        userId: 'merchant',
        storeName: 'Ada Store',
        logoUrl: 'logo.jpg',
        reviewStatus: 'APPROVED',
      },
    });
    db.scrollComment.findMany.mockResolvedValue([
      {
        id: commentId,
        body: 'Available?',
        userId: 'buyer',
        parentId: null,
        user: { firstName: 'Ada' },
        likes: [{ userId: 'buyer' }],
        _count: { likes: 1, replies: 1 },
      },
    ]);
    db.scrollComment.findFirst.mockResolvedValue({
      id: commentId,
      userId: 'buyer',
      _count: { replies: 1 },
    });
    db.scrollComment.create.mockResolvedValue({
      id: 'reply',
      userId: 'buyer',
      body: 'Thanks',
      _count: { likes: 0, replies: 0 },
    });
  });
  const auth = (sub: string) => `Bearer ${jwt.sign({ sub })}`;
  it('only exposes actual liker profiles to the Scroll owner with bounded pagination', async () => {
    db.scrollLike.findMany.mockResolvedValue([
      {
        user: {
          id: 'buyer',
          firstName: 'Ada',
          lastName: 'Okafor',
          avatarUrl: null,
        },
      },
      {
        user: { id: 'other', firstName: null, lastName: null, avatarUrl: null },
      },
    ]);
    const response = await request(app.getHttpServer())
      .get(`/merchants/scrolls/${contentId}/likes?limit=1&offset=2`)
      .set('Authorization', auth('merchant'))
      .expect(200);
    expect(response.body).toEqual({
      items: [
        { id: 'buyer', firstName: 'Ada', lastName: 'Okafor', avatarUrl: null },
      ],
      hasMore: true,
    });
    expect(db.merchantContent.findFirst).toHaveBeenCalledWith({
      where: {
        id: contentId,
        kind: 'SCROLL',
        merchant: { userId: 'merchant', user: { isActive: true } },
      },
      select: { id: true },
    });
    expect(db.scrollLike.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { contentId },
        skip: 2,
        take: 2,
        orderBy: { userId: 'asc' },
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
      }),
    );
    await request(app.getHttpServer())
      .get(`/merchants/scrolls/${contentId}/likes`)
      .expect(401);
    await request(app.getHttpServer())
      .get(`/merchants/scrolls/${contentId}/likes?limit=51`)
      .set('Authorization', auth('merchant'))
      .expect(400);
    db.scrollLike.findMany.mockClear();
    db.merchantContent.findFirst.mockResolvedValue(null);
    await request(app.getHttpServer())
      .get(`/merchants/scrolls/${contentId}/likes`)
      .set('Authorization', auth('other'))
      .expect(404);
    expect(db.scrollLike.findMany).not.toHaveBeenCalled();
  });
  it('lists the owner Scrolls with edit metadata and all persisted product tags', async () => {
    db.merchantContent.findMany.mockResolvedValue([
      {
        id: contentId,
        title: 'My Scroll',
        createdAt: new Date('2026-12-16T10:00:00Z'),
        likes: [],
        products: [{ id: 'sold-out-product' }],
        _count: { likes: 3, comments: 2 },
        shareCount: 4,
      },
    ]);
    const response = await request(app.getHttpServer())
      .get('/merchants/scrolls/mine')
      .set('Authorization', auth('merchant'))
      .expect(200);
    expect(response.body.items[0]).toMatchObject({
      title: 'My Scroll',
      createdAt: '2026-12-16T10:00:00.000Z',
      _count: { likes: 3, comments: 2 },
      shareCount: 4,
    });
    expect(db.merchantContent.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          kind: 'SCROLL',
          merchant: { userId: 'merchant', user: { isActive: true } },
        },
        select: expect.objectContaining({
          title: true,
          createdAt: true,
          products: expect.not.objectContaining({ where: expect.anything() }),
        }),
      }),
    );
    const tokenWithoutSubject = `Bearer ${jwt.sign({ role: 'BUSINESS' })}`;
    await request(app.getHttpServer())
      .get('/merchants/scrolls/mine')
      .set('Authorization', tokenWithoutSubject)
      .expect(401);
  });
  it('includes real merchant identity for creator root comments and nested replies', async () => {
    db.scrollComment.findMany.mockResolvedValue([
      {
        id: commentId,
        userId: 'merchant',
        likes: [],
        parentId: contentId,
        user: { firstName: 'Person' },
      },
    ]);
    const response = await request(app.getHttpServer())
      .get(`/merchants/scrolls/${contentId}/comments?parentId=${commentId}`)
      .expect(200);
    expect(response.body[0]).toMatchObject({
      isCreator: true,
      creator: {
        storeName: 'Ada Store',
        logoUrl: 'logo.jpg',
        reviewStatus: 'APPROVED',
      },
      user: { firstName: 'Person' },
    });
  });
  it('lists root threads and personalized likes with sorting and validated pagination', async () => {
    const response = await request(app.getHttpServer())
      .get(
        `/merchants/scrolls/${contentId}/comments/member?sort=top&limit=4&offset=2`,
      )
      .set('Authorization', auth('buyer'))
      .expect(200);
    expect(db.scrollComment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { contentId, parentId: null },
        take: 4,
        skip: 2,
        orderBy: [
          { likes: { _count: 'desc' } },
          { createdAt: 'desc' },
          { id: 'desc' },
        ],
      }),
    );
    expect(response.body[0]).toEqual(
      expect.objectContaining({
        liked: true,
        canDelete: true,
        isCreator: false,
      }),
    );
    expect(response.body[0].userId).toBeUndefined();
    await request(app.getHttpServer())
      .get(`/merchants/scrolls/${contentId}/comments?limit=999`)
      .expect(400);
    await request(app.getHttpServer())
      .get(`/merchants/scrolls/${contentId}/comments/member`)
      .expect(401);
  });
  it('allows public reads but protects likes and reply creation', async () => {
    await request(app.getHttpServer())
      .get(`/merchants/scrolls/${contentId}/comments?parentId=${commentId}`)
      .expect(200);
    expect(db.scrollComment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { contentId, parentId: commentId } }),
    );
    await request(app.getHttpServer())
      .post(`/merchants/scrolls/${contentId}/comments/${commentId}/like`)
      .expect(401);
    await request(app.getHttpServer())
      .post(`/merchants/scrolls/${contentId}/comments`)
      .send({ body: 'hi' })
      .expect(401);
    expect(db.scrollCommentLike.createMany).not.toHaveBeenCalled();
  });
  it('uses idempotent comment likes and can remove the current viewer like', async () => {
    await request(app.getHttpServer())
      .post(`/merchants/scrolls/${contentId}/comments/${commentId}/like`)
      .set('Authorization', auth('buyer'))
      .expect(201, { liked: true });
    expect(db.scrollCommentLike.createMany).toHaveBeenCalledWith({
      data: [{ commentId, userId: 'buyer' }],
      skipDuplicates: true,
    });
    await request(app.getHttpServer())
      .delete(`/merchants/scrolls/${contentId}/comments/${commentId}/like`)
      .set('Authorization', auth('buyer'))
      .expect(200, { liked: false });
    expect(db.scrollCommentLike.deleteMany).toHaveBeenCalledWith({
      where: { commentId, userId: 'buyer' },
    });
  });
  it('only replies to roots in the same Scroll and trims text', async () => {
    await request(app.getHttpServer())
      .post(`/merchants/scrolls/${contentId}/comments`)
      .set('Authorization', auth('buyer'))
      .send({ body: ' Thanks ', parentId: commentId })
      .expect(201);
    expect(db.scrollComment.findFirst).toHaveBeenCalledWith({
      where: { id: commentId, contentId, parentId: null },
      select: { id: true },
    });
    expect(db.scrollComment.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          contentId,
          userId: 'buyer',
          body: 'Thanks',
          parentId: commentId,
        },
      }),
    );
    db.scrollComment.findFirst.mockResolvedValue(null);
    await request(app.getHttpServer())
      .post(`/merchants/scrolls/${contentId}/comments`)
      .set('Authorization', auth('buyer'))
      .send({ body: 'Thanks', parentId: commentId })
      .expect(400);
    await request(app.getHttpServer())
      .post(`/merchants/scrolls/${contentId}/comments`)
      .set('Authorization', auth('buyer'))
      .send({ body: '   ' })
      .expect(400);
  });
  it('restricts deletion to the author or merchant and returns thread count', async () => {
    await request(app.getHttpServer())
      .delete(`/merchants/scrolls/${contentId}/comments/${commentId}`)
      .set('Authorization', auth('other'))
      .expect(403);
    expect(db.scrollComment.delete).not.toHaveBeenCalled();
    await request(app.getHttpServer())
      .delete(`/merchants/scrolls/${contentId}/comments/${commentId}`)
      .set('Authorization', auth('merchant'))
      .expect(200, { deleted: 2 });
    expect(db.scrollComment.delete).toHaveBeenCalledWith({
      where: { id: commentId },
    });
  });
  it('redirects old API watch links to the frontend Scroll route', async () => {
    await request(app.getHttpServer())
      .get(`/merchants/scrolls/${contentId}/watch`)
      .expect(302)
      .expect('Location', `https://whazzonline.com/scrolls/${contentId}`);
  });
});
