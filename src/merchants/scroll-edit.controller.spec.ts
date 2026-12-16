import type { Server } from 'node:http';
import { Test } from '@nestjs/testing';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { JwtModule, JwtService } from '@nestjs/jwt';
import request from 'supertest';
import { ScrollEditController } from './scroll-edit.controller';
import { ScrollManagementService } from './scroll-management.service';

describe('Scroll edit HTTP contract', () => {
  let app: INestApplication<Server>;
  let jwt: JwtService;
  const id = '730f07ac-59d1-48bf-9bc8-f2b9b96270b3';
  const service = { update: jest.fn() };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [
        JwtModule.register({ global: true, secret: 'scroll-edit-test' }),
      ],
      controllers: [ScrollEditController],
      providers: [{ provide: ScrollManagementService, useValue: service }],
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
    jest.resetAllMocks();
    service.update.mockResolvedValue({ id });
  });
  const auth = () => `Bearer ${jwt.sign({ sub: 'merchant' })}`;
  it('accepts existing-video edits without media, coercing trim fields from multipart', async () => {
    await request(app.getHttpServer())
      .patch(`/merchants/scrolls/${id}`)
      .set('Authorization', auth())
      .field('title', 'A new title')
      .field('caption', '')
      .field('start', '2')
      .field('duration', '12')
      .field('cover', '3')
      .expect(200, { id });
    expect(service.update).toHaveBeenCalledWith(
      'merchant',
      id,
      expect.objectContaining({
        title: 'A new title',
        caption: '',
        start: 2,
        duration: 12,
        cover: 3,
      }),
      undefined,
    );
  });
  it('accepts one optional replacement media file', async () => {
    await request(app.getHttpServer())
      .patch(`/merchants/scrolls/${id}`)
      .set('Authorization', auth())
      .field('duration', '10')
      .attach('media', Buffer.from('video'), {
        filename: 'clip.mp4',
        contentType: 'video/mp4',
      })
      .expect(200);
    expect(service.update).toHaveBeenCalledWith(
      'merchant',
      id,
      expect.objectContaining({ duration: 10 }),
      expect.objectContaining({ mimetype: 'video/mp4' }),
    );
  });
  it('requires authentication and rejects invalid trim values or arbitrary media sources', async () => {
    await request(app.getHttpServer())
      .patch(`/merchants/scrolls/${id}`)
      .send({ caption: 'test' })
      .expect(401);
    for (const invalid of [
      { duration: 0 },
      { duration: 61 },
      { start: -1 },
      { start: 0.5 },
      { cover: 60 },
      { mediaUrl: 'https://other.test/video.mp4' },
      { mediaPublicId: 'other' },
    ]) {
      await request(app.getHttpServer())
        .patch(`/merchants/scrolls/${id}`)
        .set('Authorization', auth())
        .send(invalid)
        .expect(400);
    }
    expect(service.update).not.toHaveBeenCalled();
  });
});
