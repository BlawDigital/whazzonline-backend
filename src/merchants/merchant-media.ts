import { BadGatewayException, BadRequestException } from '@nestjs/common';
import {
  cloudinaryClient,
  validFileSignature,
} from '../storage/cloudinary-storage';
import { randomUUID } from 'node:crypto';
import { withCloudinaryClock } from '../storage/cloudinary-clock';

type MerchantVideoClip = { start: number; duration: number; cover: number };

function videoTransformation(clip: MerchantVideoClip) {
  return {
    format: 'mp4',
    transformation: [
      {
        start_offset: clip.start,
        duration: clip.duration,
        video_codec: 'h264',
        audio_codec: 'aac',
      },
    ],
  };
}

function videoCover(mediaUrl: string, clip: MerchantVideoClip) {
  return mediaUrl
    .replace('/video/upload/', `/video/upload/so_${clip.cover}/`)
    .replace(/\.[^.]+$/, '.jpg');
}

/** Reprocess only the stored asset selected by an authorized owner lookup. */
export async function reprocessMerchantVideo(
  storedPublicId: string,
  clip: MerchantVideoClip,
) {
  if (!/^whazzonline\/merchant-content\/[A-Za-z0-9_-]+$/.test(storedPublicId))
    throw new BadRequestException(
      'This video cannot be edited. Choose a new video.',
    );
  const client = cloudinaryClient();
  const publicId = `whazzonline/merchant-content/${randomUUID()}`;
  const source = client.url(storedPublicId, {
    resource_type: 'video',
    secure: true,
    format: 'mp4',
  });
  const result = await withCloudinaryClock((timestamp) =>
    client.uploader.upload(source, {
      resource_type: 'video',
      public_id: publicId,
      ...videoTransformation(clip),
      overwrite: false,
      timeout: 60000,
      ...(timestamp ? { timestamp } : {}),
    }),
  ).catch(() => {
    throw new BadGatewayException(
      'We couldn’t save your video. Please try again.',
    );
  });
  return {
    coverUrl: videoCover(result.secure_url, clip),
    mediaUrl: result.secure_url,
    mediaType: 'VIDEO',
    publicId,
    resourceType: 'video' as const,
  };
}

export function validMerchantMedia(buffer: Buffer, mime: string) {
  if (mime.startsWith('image/')) return validFileSignature(buffer, mime);
  if (mime === 'video/mp4' || mime === 'video/quicktime')
    return buffer.toString('ascii', 4, 8) === 'ftyp';
  return (
    mime === 'video/webm' &&
    buffer.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))
  );
}
export async function uploadMerchantMedia(
  file: Express.Multer.File,
  clip?: MerchantVideoClip,
) {
  if (!validMerchantMedia(file.buffer, file.mimetype))
    throw new BadRequestException(
      'Choose a JPEG, PNG, WebP, MP4, MOV or WebM file.',
    );
  const resourceType = file.mimetype.startsWith('video/') ? 'video' : 'image';
  const publicId = `whazzonline/merchant-content/${randomUUID()}`;
  const result = await withCloudinaryClock(
    (timestamp) =>
      new Promise<{ secure_url: string }>((resolve, reject) => {
        const stream = cloudinaryClient().uploader.upload_stream(
          {
            resource_type: resourceType,
            public_id: publicId,
            ...(clip ? videoTransformation(clip) : {}),
            overwrite: false,
            timeout: 60000,
            ...(timestamp ? { timestamp } : {}),
          },
          (error, value) => {
            if (error || !value)
              reject(error ?? new Error('Storage returned no media.'));
            else resolve(value);
          },
        );
        stream.on('error', reject);
        stream.end(file.buffer);
      }),
  ).catch(() => {
    throw new BadGatewayException(
      'We couldn’t upload your photo or video. Please try again.',
    );
  });
  return {
    ...(clip
      ? {
          coverUrl: result.secure_url
            .replace(
              '/video/upload/',
              '/video/upload/so_' +
                Math.min(clip.cover, clip.duration - 1) +
                '/',
            )
            .replace(/\.[^.]+$/, '.jpg'),
        }
      : {}),
    mediaUrl: result.secure_url,
    mediaType: resourceType.toUpperCase(),
    publicId,
    resourceType,
  };
}

export async function uploadStoryMusic(file: Express.Multer.File) {
  const b = file.buffer;
  const valid =
    (file.mimetype === 'audio/mpeg' &&
      (b.toString('ascii', 0, 3) === 'ID3' ||
        (b[0] === 0xff && (b[1] & 0xe0) === 0xe0))) ||
    (['audio/mp4', 'audio/x-m4a'].includes(file.mimetype) &&
      b.toString('ascii', 4, 8) === 'ftyp') ||
    (['audio/wav', 'audio/x-wav'].includes(file.mimetype) &&
      b.toString('ascii', 0, 4) === 'RIFF' &&
      b.toString('ascii', 8, 12) === 'WAVE') ||
    (file.mimetype === 'audio/ogg' && b.toString('ascii', 0, 4) === 'OggS');
  if (!valid || b.length > 10 * 1024 * 1024)
    throw new BadRequestException(
      'Choose an MP3, M4A, WAV or OGG file smaller than 10 MB.',
    );
  const publicId = `whazzonline/story-music/${randomUUID()}`;
  const result = await withCloudinaryClock(
    (timestamp) =>
      new Promise<{ secure_url: string }>((resolve, reject) => {
        const stream = cloudinaryClient().uploader.upload_stream(
          {
            resource_type: 'video',
            public_id: publicId,
            overwrite: false,
            timeout: 60000,
            ...(timestamp ? { timestamp } : {}),
          },
          (error, value) =>
            error || !value
              ? reject(error ?? new Error('Storage returned no music.'))
              : resolve(value),
        );
        stream.on('error', reject);
        stream.end(b);
      }),
  ).catch(() => {
    throw new BadGatewayException(
      'We couldn’t upload your music. Please try again.',
    );
  });
  return { url: result.secure_url, publicId };
}
