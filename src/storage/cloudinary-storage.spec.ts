import { v2 as cloudinary } from 'cloudinary';
import { Readable, Writable } from 'node:stream';
import {
  cloudinaryImageOptions,
  downloadCloudinaryUrl,
  removeCloudinaryUrl,
  uploadCloudinary,
} from './cloudinary-storage';
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l1sAAAAASUVORK5CYII=',
  'base64',
);
describe('Cloudinary storage', () => {
  const original = { ...process.env };
  beforeEach(() => {
    process.env.CLOUDINARY_CLOUD_NAME = 'test-cloud';
    process.env.CLOUDINARY_API_KEY = 'test-key';
    process.env.CLOUDINARY_API_SECRET = 'test-secret';
  });
  afterEach(() => {
    jest.restoreAllMocks();
    process.env = { ...original };
  });
  it('rejects spoofed content before contacting Cloudinary', async () => {
    const spy = jest.spyOn(cloudinary.uploader, 'upload_stream');
    await expect(
      uploadCloudinary(Buffer.from('not an image'), 'image/png', 'products'),
    ).rejects.toThrow('File content');
    expect(spy).not.toHaveBeenCalled();
  });
  it('fails closed when Cloudinary is not configured', async () => {
    delete process.env.CLOUDINARY_API_SECRET;
    await expect(uploadCloudinary(png, 'image/png', 'users')).rejects.toThrow(
      'not configured',
    );
  });
  it('does not delete foreign accounts or assets outside our namespace', async () => {
    const spy = jest.spyOn(cloudinary.uploader, 'destroy');
    await removeCloudinaryUrl(
      'https://res.cloudinary.com/other/image/upload/whazzonline/users/id.png',
    );
    await removeCloudinaryUrl(
      'https://res.cloudinary.com/test-cloud/image/upload/unrelated.png',
    );
    await removeCloudinaryUrl(
      'https://res.cloudinary.com/other/raw/authenticated/whazzonline/vendors/id.pdf',
    );
    await removeCloudinaryUrl(
      'https://res.cloudinary.com/test-cloud/raw/authenticated/unrelated.pdf',
    );
    await removeCloudinaryUrl('/uploads/users/old.png');
    expect(spy).not.toHaveBeenCalled();
  });
  it('deletes the correct private asset after a failed save', async () => {
    const spy = jest
      .spyOn(cloudinary.uploader, 'destroy')
      .mockResolvedValue({ result: 'ok' });
    await removeCloudinaryUrl(
      'https://res.cloudinary.com/test-cloud/image/authenticated/s--signature--/v123/whazzonline/chat/id.png',
    );
    expect(spy).toHaveBeenCalledWith('whazzonline/chat/id', {
      type: 'authenticated',
      invalidate: true,
    });
  });
  it('deletes private raw PDFs using the full public ID and resource type', async () => {
    const spy = jest
      .spyOn(cloudinary.uploader, 'destroy')
      .mockResolvedValue({ result: 'ok' });
    await removeCloudinaryUrl(
      'https://res.cloudinary.com/test-cloud/raw/authenticated/s--signature--/v123/whazzonline/vendors/id.pdf',
    );
    expect(spy).toHaveBeenCalledWith('whazzonline/vendors/id.pdf', {
      resource_type: 'raw',
      type: 'authenticated',
      invalidate: true,
    });
  });
  it.each([
    ['products', 'images', 'upload'],
    ['users', 'avatar', 'upload'],
    ['vendors', 'logo', 'upload'],
    ['vendors', 'cac', 'authenticated'],
    ['chat', 'file', 'authenticated'],
    ['disputes', 'evidence', 'authenticated'],
  ])(
    'stores %s/%s with the required delivery type',
    async (folder, fieldname, type) => {
      const spy = jest
        .spyOn(cloudinary.uploader, 'upload_stream')
        .mockImplementation((...args: unknown[]) => {
          const callback = args[1] as (error: unknown, result: unknown) => void;
          return new Writable({
            write(_chunk, _encoding, done) {
              done();
            },
            final(done) {
              callback(undefined, {
                secure_url:
                  'https://res.cloudinary.com/test-cloud/image/upload/whazzonline/test.png',
                public_id: 'whazzonline/test',
                version: 123,
                format: 'png',
              });
              done();
            },
          }) as never;
        });
      const options = cloudinaryImageOptions(folder, 1);
      const file = {
        fieldname,
        mimetype: 'image/png',
        stream: Readable.from(png),
      } as Express.Multer.File;
      await new Promise<void>((resolve, reject) =>
        options.storage._handleFile({} as never, file, (error) =>
          error
            ? reject(
                error instanceof Error ? error : new Error('Upload failed.'),
              )
            : resolve(),
        ),
      );
      expect(spy.mock.calls[0][0]).toMatchObject({
        type,
        resource_type: 'image',
        overwrite: false,
      });
    },
  );
});

describe('Cloudinary document download links', () => {
  const originalEnvironment = { ...process.env };

  beforeEach(() => {
    process.env.CLOUDINARY_CLOUD_NAME = 'test-cloud';
    process.env.CLOUDINARY_API_KEY = 'test-key';
    process.env.CLOUDINARY_API_SECRET = 'test-secret';
  });

  afterEach(() => {
    jest.restoreAllMocks();
    process.env = { ...originalEnvironment };
  });

  it('creates a short-lived private raw download retaining the PDF public ID', () => {
    const before = Math.floor(Date.now() / 1000);
    const url = new URL(
      downloadCloudinaryUrl(
        'https://res.cloudinary.com/test-cloud/raw/authenticated/s--old-signature--/v123/whazzonline/vendors/certificate.pdf?_a=analytics',
      ),
    );
    expect(url.origin).toBe('https://api.cloudinary.com');
    expect(url.pathname).toBe('/v1_1/test-cloud/raw/download');
    expect(url.searchParams.get('public_id')).toBe(
      'whazzonline/vendors/certificate.pdf',
    );
    expect(url.searchParams.has('format')).toBe(false);
    expect(url.searchParams.get('type')).toBe('authenticated');
    expect(url.searchParams.get('attachment')).toBe('false');
    expect(url.searchParams.get('api_key')).toBe('test-key');
    expect(url.searchParams.get('signature')).toMatch(/^[0-9a-f]{40}$/);
    expect(Number(url.searchParams.get('expires_at'))).toBeGreaterThanOrEqual(
      before + 60,
    );
    expect(Number(url.searchParams.get('expires_at'))).toBeLessThanOrEqual(
      Math.floor(Date.now() / 1000) + 60,
    );
  });

  it('splits image public IDs from their format for existing CAC photos', () => {
    const url = new URL(
      downloadCloudinaryUrl(
        'https://res.cloudinary.com/test-cloud/image/authenticated/s--old-signature--/v123/whazzonline/vendors/certificate.png',
      ),
    );
    expect(url.pathname).toBe('/v1_1/test-cloud/image/download');
    expect(url.searchParams.get('public_id')).toBe(
      'whazzonline/vendors/certificate',
    );
    expect(url.searchParams.get('format')).toBe('png');
    expect(url.searchParams.get('type')).toBe('authenticated');
  });

  it.each([
    'not-a-url',
    '/uploads/vendors/certificate.pdf',
    'https://example.com/test-cloud/raw/authenticated/whazzonline/vendors/certificate.pdf',
    'https://res.cloudinary.com/other-cloud/raw/authenticated/whazzonline/vendors/certificate.pdf',
    'https://res.cloudinary.com/test-cloud/raw/authenticated/unrelated/certificate.pdf',
    'https://res.cloudinary.com/test-cloud/video/authenticated/whazzonline/vendors/certificate.mp4',
  ])('rejects unavailable or foreign document location %s', (value) => {
    const signer = jest.spyOn(cloudinary.utils, 'private_download_url');
    expect(() => downloadCloudinaryUrl(value)).toThrow(
      'This document is not available for download.',
    );
    expect(signer).not.toHaveBeenCalled();
  });
});
