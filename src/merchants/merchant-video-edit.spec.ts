import { BadGatewayException, BadRequestException } from '@nestjs/common';
import { cloudinaryClient } from '../storage/cloudinary-storage';
import { reprocessMerchantVideo } from './merchant-media';

jest.mock('../storage/cloudinary-storage', () => ({
  cloudinaryClient: jest.fn(),
}));
jest.mock('../storage/cloudinary-clock', () => ({
  withCloudinaryClock: (run: (timestamp?: number) => Promise<unknown>) =>
    run(12345),
}));

describe('stored Scroll video processing', () => {
  const upload = jest.fn();
  const url = jest.fn();
  beforeEach(() => {
    jest.resetAllMocks();
    url.mockReturnValue(
      'https://res.cloudinary.com/our-cloud/video/upload/whazzonline/merchant-content/owned.mp4',
    );
    upload.mockResolvedValue({
      secure_url:
        'https://res.cloudinary.com/our-cloud/video/upload/v1/whazzonline/merchant-content/new.mp4',
    });
    jest
      .mocked(cloudinaryClient)
      .mockReturnValue({ url, uploader: { upload } } as unknown as ReturnType<
        typeof cloudinaryClient
      >);
  });
  it('uses the configured account and the stored asset, applying the existing trim pipeline', async () => {
    const result = await reprocessMerchantVideo(
      'whazzonline/merchant-content/owned',
      { start: 2, duration: 14, cover: 3 },
    );
    expect(url).toHaveBeenCalledWith('whazzonline/merchant-content/owned', {
      resource_type: 'video',
      secure: true,
      format: 'mp4',
    });
    expect(upload).toHaveBeenCalledWith(
      url.mock.results[0].value,
      expect.objectContaining({
        resource_type: 'video',
        overwrite: false,
        timestamp: 12345,
        format: 'mp4',
        transformation: [
          {
            start_offset: 2,
            duration: 14,
            video_codec: 'h264',
            audio_codec: 'aac',
          },
        ],
      }),
    );
    expect(result).toMatchObject({
      mediaType: 'VIDEO',
      coverUrl:
        'https://res.cloudinary.com/our-cloud/video/upload/so_3/v1/whazzonline/merchant-content/new.jpg',
    });
    expect(result.publicId).toMatch(
      /^whazzonline\/merchant-content\/[a-f0-9-]+$/,
    );
  });
  it('rejects arbitrary URLs, other namespaces and traversal before any provider request', async () => {
    for (const source of [
      'https://other.test/a.mp4',
      'other/content',
      'whazzonline/merchant-content/../secret',
      'whazzonline/merchant-content/a/b',
    ]) {
      await expect(
        reprocessMerchantVideo(source, { start: 0, duration: 10, cover: 0 }),
      ).rejects.toThrow(BadRequestException);
    }
    expect(upload).not.toHaveBeenCalled();
    expect(url).not.toHaveBeenCalled();
  });
  it('leaves persistence to the caller when media processing fails', async () => {
    upload.mockRejectedValue(new Error('provider failed'));
    await expect(
      reprocessMerchantVideo('whazzonline/merchant-content/owned', {
        start: 0,
        duration: 10,
        cover: 0,
      }),
    ).rejects.toThrow(BadGatewayException);
  });
});
