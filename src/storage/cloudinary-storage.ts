import {
  BadGatewayException,
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { v2 as cloudinary, type UploadApiResponse } from 'cloudinary';
import { randomUUID } from 'node:crypto';
import type { StorageEngine } from 'multer';
import { withCloudinaryClock } from './cloudinary-clock';

export function cloudinaryClient() {
  const { CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET } =
    process.env;
  if (!CLOUDINARY_CLOUD_NAME || !CLOUDINARY_API_KEY || !CLOUDINARY_API_SECRET)
    throw new ServiceUnavailableException('Cloud storage is not configured.');
  cloudinary.config({
    cloud_name: CLOUDINARY_CLOUD_NAME,
    api_key: CLOUDINARY_API_KEY,
    api_secret: CLOUDINARY_API_SECRET,
    secure: true,
  });
  return cloudinary;
}

export function validFileSignature(buffer: Buffer, mime: string) {
  if (mime === 'video/mp4' || mime === 'video/quicktime')
    return buffer.toString('ascii', 4, 8) === 'ftyp';
  if (mime === 'video/webm')
    return buffer.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
  if (mime === 'image/png')
    return buffer
      .subarray(0, 8)
      .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  if (mime === 'image/jpeg')
    return buffer.subarray(0, 3).equals(Buffer.from([255, 216, 255]));
  if (mime === 'image/webp')
    return (
      buffer.toString('ascii', 0, 4) === 'RIFF' &&
      buffer.toString('ascii', 8, 12) === 'WEBP'
    );
  return (
    mime === 'application/pdf' && buffer.toString('ascii', 0, 5) === '%PDF-'
  );
}

export async function uploadCloudinary(
  buffer: Buffer,
  mime: string,
  folder: string,
  privateAsset = false,
  id: string = randomUUID(),
): Promise<UploadApiResponse> {
  if (!validFileSignature(buffer, mime))
    throw new BadRequestException(
      'File content does not match its image or document type.',
    );
  const client = cloudinaryClient();
  const video = mime.startsWith('video/');
  return withCloudinaryClock(
    (timestamp) =>
      new Promise<UploadApiResponse>((resolve, reject) => {
        const stream = client.uploader.upload_stream(
          {
            public_id: `whazzonline/${folder}/${id}${mime === 'application/pdf' ? '.pdf' : ''}`,
            resource_type: video
              ? 'video'
              : mime === 'application/pdf'
                ? 'raw'
                : 'image',
            ...(video
              ? { transformation: [{ audio_codec: 'none' }], format: 'mp4' }
              : {}),
            type: privateAsset ? 'authenticated' : 'upload',
            overwrite: false,
            timeout: 60000,
            ...(timestamp ? { timestamp } : {}),
          },
          (error, result) => {
            if (error || !result)
              reject(error ?? new Error('Storage returned no file.'));
            else if (
              video &&
              (!Number.isFinite(result.duration) ||
                result.duration <= 0 ||
                result.duration > 7.1 ||
                !result.width ||
                !result.height)
            ) {
              void client.uploader
                .destroy(result.public_id, {
                  resource_type: 'video',
                  invalidate: true,
                })
                .catch(() => undefined)
                .finally(() =>
                  reject(
                    new BadRequestException(
                      'Product videos must be no longer than 7 seconds.',
                    ),
                  ),
                );
            } else resolve(result);
          },
        );
        stream.on('error', reject);
        stream.end(buffer);
      }),
  ).catch((error: unknown) => {
    if (error instanceof BadRequestException) throw error;
    throw new BadGatewayException(
      'We couldn’t upload your file. Please try again.',
    );
  });
}

/** Only our own account and application namespace may be accessed. */
function cloudinaryAsset(value?: string | null) {
  if (!value) return;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return;
  }
  const resourceType = /^\/[^/]+\/(image|video|raw)\//.exec(url.pathname)?.[1];
  if (!resourceType) return;
  const prefix = `/${process.env.CLOUDINARY_CLOUD_NAME}/${resourceType}/`;
  if (url.hostname !== 'res.cloudinary.com' || !url.pathname.startsWith(prefix))
    return;
  const path = url.pathname.slice(prefix.length);
  const type = path.startsWith('authenticated/') ? 'authenticated' : 'upload';
  if (!path.startsWith(`${type}/`)) return;
  const assetPath = path
    .slice(type.length + 1)
    .replace(/^s--[^/]+--\//, '')
    .replace(/^v\d+\//, '');
  // Raw public IDs include their file extension, unlike image and video IDs.
  const publicId =
    resourceType === 'raw' ? assetPath : assetPath.replace(/\.[^./]+$/, '');
  if (!publicId.startsWith('whazzonline/')) return;
  return {
    publicId,
    resourceType,
    type,
    format: /\.([^./]+)$/.exec(assetPath)?.[1] ?? '',
  };
}

export function downloadCloudinaryUrl(value: string) {
  const asset = cloudinaryAsset(value);
  if (!asset || !['image', 'raw'].includes(asset.resourceType)) {
    throw new BadRequestException(
      'This document is not available for download.',
    );
  }
  return cloudinaryClient().utils.private_download_url(
    asset.publicId,
    asset.resourceType === 'raw' ? '' : asset.format,
    {
      resource_type: asset.resourceType as 'image' | 'raw',
      type: asset.type as 'authenticated' | 'upload',
      expires_at: Math.floor(Date.now() / 1000) + 60,
      attachment: false,
    },
  );
}

export async function removeCloudinaryUrl(value?: string | null) {
  const asset = cloudinaryAsset(value);
  if (!asset) return;
  const { publicId, type, resourceType } = asset;
  await cloudinaryClient()
    .uploader.destroy(publicId, {
      type,
      invalidate: true,
      ...(resourceType !== 'image' ? { resource_type: resourceType } : {}),
    })
    .catch(() => undefined);
}

export function cloudinaryImageOptions(
  folder: string,
  files: number,
  maxMB = 5,
  allowVideo = false,
) {
  const maxBytes = maxMB * 1024 * 1024;
  const storage: StorageEngine = {
    _handleFile(_request, file, callback) {
      const chunks: Buffer[] = [];
      let size = 0;
      file.stream.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size <= maxBytes) chunks.push(chunk);
      });
      file.stream.on('error', callback);
      file.stream.on('end', () => {
        if (
          (file.stream as NodeJS.ReadableStream & { truncated?: boolean })
            .truncated ||
          size > maxBytes
        )
          return callback(
            new BadRequestException(
              `Each file must be ${maxMB} MB or smaller. Choose a smaller file and try again.`,
            ),
          );
        const privateAsset =
          folder === 'chat' ||
          folder === 'disputes' ||
          file.fieldname === 'cac';
        void uploadCloudinary(
          Buffer.concat(chunks),
          file.mimetype,
          folder,
          privateAsset,
        )
          .then((result) => {
            const path = privateAsset
              ? cloudinaryClient().url(result.public_id, {
                  type: 'authenticated',
                  sign_url: true,
                  secure: true,
                  version: result.version,
                  ...(file.mimetype === 'application/pdf'
                    ? { resource_type: 'raw' }
                    : { format: result.format }),
                })
              : result.secure_url;
            callback(null, { path, filename: result.public_id, size });
          })
          .catch(callback);
      });
    },
    _removeFile(_request, file, callback) {
      void removeCloudinaryUrl(file.path)
        .then(() => callback(null))
        .catch(callback);
    },
  };
  return {
    storage,
    limits: { fileSize: maxBytes + 1, files },
    fileFilter: (
      _request: unknown,
      file: Express.Multer.File,
      callback: (error: Error | null, accept: boolean) => void,
    ) => {
      const video = allowVideo && file.fieldname === 'video';
      const certificate = folder === 'vendors' && file.fieldname === 'cac';
      if (
        !(
          video
            ? ['video/mp4', 'video/webm', 'video/quicktime']
            : certificate
              ? ['image/jpeg', 'image/png', 'image/webp', 'application/pdf']
              : ['image/jpeg', 'image/png', 'image/webp']
        ).includes(file.mimetype)
      )
        return callback(
          new BadRequestException(
            video
              ? 'Use an MP4, WebM, or MOV video.'
              : certificate
                ? 'Use a PDF, PNG, JPEG, or WebP file for your CAC certificate.'
                : 'Only PNG, JPEG, and WebP images are allowed.',
          ),
          false,
        );
      callback(null, true);
    },
  };
}
