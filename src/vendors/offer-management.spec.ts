import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import request from 'supertest';
import { PrismaService } from 'prisma/prisma.service';
import { StoreCommunityService } from './store-community.service';
import { VendorsController } from './vendors.controller';
import { VendorsService } from './vendors.service';

describe('Offer management from merchant analytics', () => {
  const id = randomUUID();
  const path = `/vendors/seller/offers/${id}`;
  const db = {
    user: { findUnique: jest.fn() },
    offer: { updateMany: jest.fn() },
  };
  let app: INestApplication<Server>;
  let auth: string;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [JwtModule.register({ secret: randomUUID() })],
      controllers: [VendorsController],
      providers: [
        VendorsService,
        { provide: PrismaService, useValue: db },
        { provide: StoreCommunityService, useValue: {} },
      ],
    }).compile();
    app = module.createNestApplication({ logger: false });
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();
    auth = `Bearer ${app.get(JwtService).sign({ sub: 'seller' })}`;
  });

  beforeEach(() => {
    db.user.findUnique.mockReset().mockResolvedValue({ role: 'VENDOR' });
    db.offer.updateMany.mockReset().mockResolvedValue({ count: 1 });
  });

  afterAll(async () => app.close());

  it('only changes the text of an owned, unexpired published offer', async () => {
    await request(app.getHttpServer())
      .patch(path)
      .set('Authorization', auth)
      .send({ name: ' Weekend ', description: ' ' })
      .expect(200, { id });
    expect(db.offer.updateMany).toHaveBeenCalledWith({
      where: {
        id,
        vendorProfile: { userId: 'seller', user: { isActive: true } },
        status: { in: ['ACTIVE', 'SCHEDULED'] },
        endsAt: { gt: expect.any(Date) as unknown },
      },
      data: { name: 'Weekend', description: null },
    });
  });

  it('closes the live time window atomically, including scheduled offers that have started', async () => {
    const response = await request(app.getHttpServer())
      .post(path + '/end')
      .set('Authorization', auth)
      .expect(200);
    const endsAt = new Date((response.body as { endsAt: string }).endsAt);
    expect(db.offer.updateMany).toHaveBeenCalledWith({
      where: {
        id,
        vendorProfile: { userId: 'seller', user: { isActive: true } },
        status: { in: ['ACTIVE', 'SCHEDULED'] },
        startsAt: { lte: endsAt },
        endsAt: { gt: endsAt },
      },
      data: { status: 'ENDED', endsAt },
    });
  });

  it('rejects unauthenticated, other-owner and buyer requests before writing', async () => {
    const http = request(app.getHttpServer());
    await http.post(path + '/end').expect(401);
    const other = `/vendors/other/offers/${id}`;
    await http
      .post(other + '/end')
      .set('Authorization', auth)
      .expect(403);
    await http
      .patch(other)
      .set('Authorization', auth)
      .send({ name: 'Test' })
      .expect(403);
    db.user.findUnique.mockResolvedValue({ role: 'CUSTOMER' });
    await http
      .post(path + '/end')
      .set('Authorization', auth)
      .expect(403);
    expect(db.offer.updateMany).not.toHaveBeenCalled();
  });

  it('does not report success for a stale or foreign offer id', async () => {
    db.offer.updateMany.mockResolvedValue({ count: 0 });
    const http = request(app.getHttpServer());
    await http
      .patch(path)
      .set('Authorization', auth)
      .send({ name: 'Test' })
      .expect(404);
    await http
      .post(path + '/end')
      .set('Authorization', auth)
      .expect(404);
  });

  it.each([
    { name: '  ' },
    { name: 'x'.repeat(81) },
    { name: 'Deal', description: 'x'.repeat(201) },
    { name: 'Deal', discountValue: 60 },
  ])('rejects invalid text or price changes: %#', async (body) => {
    await request(app.getHttpServer())
      .patch(path)
      .set('Authorization', auth)
      .send(body)
      .expect(400);
    expect(db.offer.updateMany).not.toHaveBeenCalled();
  });
});
