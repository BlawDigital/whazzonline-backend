import {
  BadRequestException,
  NotFoundException,
  type ExecutionContext,
  type INestApplication,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { v2 as cloudinary } from 'cloudinary';
import type { Server } from 'node:http';
import { Writable } from 'node:stream';
import request from 'supertest';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { buildPdf } from '../invoices/simple-pdf';
import { StoreCommunityService } from './store-community.service';
import { VendorsController } from './vendors.controller';
import { VendorsService } from './vendors.service';

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l1sAAAAASUVORK5CYII=',
  'base64',
);
const pdf = buildPdf([{ text: 'Business registration certificate' }]);
type IdentityUploads = {
  bannerUrl?: string;
  cacUrl?: string;
  logoUrl?: string;
};

describe('Vendor identity multipart uploads', () => {
  let app: INestApplication<Server>;
  const originalEnvironment = { ...process.env };
  const saveIdentity = jest.fn<
    Promise<IdentityUploads>,
    [string, IdentityUploads]
  >();
  const cacDownload = jest.fn<Promise<{ url: string }>, [string]>();

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [VendorsController],
      providers: [
        { provide: VendorsService, useValue: { saveIdentity, cacDownload } },
        { provide: StoreCommunityService, useValue: {} },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate(context: ExecutionContext) {
          context.switchToHttp().getRequest<{ user: { sub: string } }>().user =
            {
              sub: 'vendor-user',
            };
          return true;
        },
      })
      .compile();
    app = module.createNestApplication({ logger: false });
    await app.init();
  });

  beforeEach(() => {
    process.env.CLOUDINARY_CLOUD_NAME = 'test-cloud';
    process.env.CLOUDINARY_API_KEY = 'test-key';
    process.env.CLOUDINARY_API_SECRET = 'test-secret';
    saveIdentity
      .mockReset()
      .mockImplementation((_userId, uploads) => Promise.resolve(uploads));
    cacDownload.mockReset().mockResolvedValue({
      url: 'https://api.cloudinary.com/v1_1/test-cloud/raw/download?signed=test',
    });
    jest
      .spyOn(cloudinary.uploader, 'destroy')
      .mockResolvedValue({ result: 'ok' });
    jest
      .spyOn(cloudinary.uploader, 'upload_stream')
      .mockImplementation((...args: unknown[]) => {
        const options = args[0] as {
          public_id: string;
          resource_type: string;
          type: string;
        };
        const callback = args[1] as (error: unknown, result: unknown) => void;
        return new Writable({
          write(_chunk, _encoding, done) {
            done();
          },
          final(done) {
            callback(undefined, {
              public_id: options.public_id,
              resource_type: options.resource_type,
              type: options.type,
              version: 123,
              ...(options.resource_type === 'image' ? { format: 'png' } : {}),
              secure_url: `https://res.cloudinary.com/test-cloud/${options.resource_type}/${options.type}/v123/${options.public_id}`,
            });
            done();
          },
        }) as never;
      });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    process.env = { ...originalEnvironment };
  });

  afterAll(async () => {
    await app.close();
  });

  it('uploads a PDF CAC and saves its signed authenticated raw URL', async () => {
    const response = await request(app.getHttpServer())
      .post('/vendors/vendor-user/identity')
      .attach('cac', pdf, {
        filename: 'CAC certificate.pdf',
        contentType: 'application/pdf',
      })
      .expect(201);
    const body = response.body as IdentityUploads;

    expect(cloudinary.uploader.upload_stream).toHaveBeenCalledWith(
      expect.objectContaining({
        resource_type: 'raw',
        type: 'authenticated',
        public_id: expect.stringMatching(/^whazzonline\/vendors\/.+\.pdf$/),
      }),
      expect.any(Function),
    );
    const uploadedUrl = new URL(body.cacUrl ?? '');
    expect(uploadedUrl.origin).toBe('https://res.cloudinary.com');
    expect(uploadedUrl.pathname).toMatch(
      /^\/test-cloud\/raw\/authenticated\/s--[^/]+--\/v123\/whazzonline\/vendors\/.+\.pdf$/,
    );
    expect(saveIdentity).toHaveBeenCalledWith('vendor-user', {
      cacUrl: body.cacUrl,
      logoUrl: undefined,
      bannerUrl: undefined,
    });
  });

  it('continues to upload image CAC certificates privately', async () => {
    const response = await request(app.getHttpServer())
      .post('/vendors/vendor-user/identity')
      .attach('cac', png, { filename: 'cac.png', contentType: 'image/png' })
      .expect(201);
    expect(
      new URL((response.body as IdentityUploads).cacUrl ?? '').pathname,
    ).toMatch(
      /\/image\/authenticated\/s--[^/]+--\/v123\/whazzonline\/vendors\/.+\.png$/,
    );
    expect(saveIdentity).toHaveBeenCalledTimes(1);
  });

  it.each(['logo', 'banner', 'photo'])(
    'rejects a PDF for the %s image field',
    async (field) => {
      await request(app.getHttpServer())
        .post(
          `/vendors/vendor-user/${field === 'photo' ? 'representative-photo' : 'identity'}`,
        )
        .attach(field, pdf, {
          filename: 'certificate.pdf',
          contentType: 'application/pdf',
        })
        .expect(400);
      expect(cloudinary.uploader.upload_stream).not.toHaveBeenCalled();
      expect(saveIdentity).not.toHaveBeenCalled();
    },
  );

  it('rejects a fake PDF before sending bytes to storage', async () => {
    await request(app.getHttpServer())
      .post('/vendors/vendor-user/identity')
      .attach('cac', png, {
        filename: 'fake.pdf',
        contentType: 'application/pdf',
      })
      .expect(400);
    expect(cloudinary.uploader.upload_stream).not.toHaveBeenCalled();
    expect(saveIdentity).not.toHaveBeenCalled();
  });

  it('accepts a PDF of exactly the advertised 5 MB limit', async () => {
    const exact = Buffer.alloc(5 * 1024 * 1024);
    pdf.copy(exact);
    const response = await request(app.getHttpServer())
      .post('/vendors/vendor-user/identity')
      .attach('cac', exact, {
        filename: 'certificate.pdf',
        contentType: 'application/pdf',
      })
      .expect(201);

    expect(
      new URL((response.body as IdentityUploads).cacUrl ?? '').pathname,
    ).toMatch(/\.pdf$/);
    expect(saveIdentity).toHaveBeenCalledTimes(1);
  });

  it('rejects a PDF larger than the upload limit with an actionable message', async () => {
    const oversized = Buffer.alloc(5 * 1024 * 1024 + 1);
    pdf.copy(oversized);
    const response = await request(app.getHttpServer())
      .post('/vendors/vendor-user/identity')
      .attach('cac', oversized, {
        filename: 'large.pdf',
        contentType: 'application/pdf',
      })
      .expect(413);
    expect(response.body).toEqual({
      statusCode: 413,
      error: 'Payload Too Large',
      message:
        'Each file must be 5 MB or smaller. Choose a smaller file and try again.',
    });
    expect(cloudinary.uploader.upload_stream).not.toHaveBeenCalled();
    expect(saveIdentity).not.toHaveBeenCalled();
  });

  it('removes the raw PDF upload when saving the profile fails', async () => {
    saveIdentity.mockRejectedValueOnce(new BadRequestException('Save failed.'));
    await request(app.getHttpServer())
      .post('/vendors/vendor-user/identity')
      .attach('cac', pdf, {
        filename: 'certificate.pdf',
        contentType: 'application/pdf',
      })
      .expect(400);
    expect(cloudinary.uploader.destroy).toHaveBeenCalledWith(
      expect.stringMatching(/^whazzonline\/vendors\/.+\.pdf$/),
      { resource_type: 'raw', type: 'authenticated', invalidate: true },
    );
  });

  it('returns a fresh CAC download link only for the signed-in owner', async () => {
    const response = await request(app.getHttpServer())
      .get('/vendors/vendor-user/cac-download')
      .expect('Cache-Control', 'no-store')
      .expect(200);
    expect(response.body).toEqual({
      url: 'https://api.cloudinary.com/v1_1/test-cloud/raw/download?signed=test',
    });
    expect(cacDownload).toHaveBeenCalledWith('vendor-user');
  });

  it('blocks CAC downloads for another vendor account', async () => {
    await request(app.getHttpServer())
      .get('/vendors/another-user/cac-download')
      .expect(403);
    expect(cacDownload).not.toHaveBeenCalled();
  });

  it('returns not found when the owner has not uploaded a CAC', async () => {
    cacDownload.mockRejectedValueOnce(
      new NotFoundException('CAC certificate not found.'),
    );
    await request(app.getHttpServer())
      .get('/vendors/vendor-user/cac-download')
      .expect(404);
  });
});
