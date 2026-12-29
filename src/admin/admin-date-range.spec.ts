import { BadRequestException } from '@nestjs/common';
import { resolveAdminDateRange } from './admin-date-range';

describe('resolveAdminDateRange', () => {
  it('creates an inclusive date range with an exclusive upper database bound', () => {
    expect(
      resolveAdminDateRange(
        { from: '2026-04-02', to: '2026-04-04' },
        30,
      ),
    ).toMatchObject({
      start: new Date('2026-04-02T00:00:00.000Z'),
      endExclusive: new Date('2026-04-05T00:00:00.000Z'),
      dayCount: 3,
      explicit: true,
    });
  });

  it('rejects partial, reversed, and overlong custom ranges', () => {
    expect(() =>
      resolveAdminDateRange({ from: '2026-04-02' }, 30),
    ).toThrow(BadRequestException);
    expect(() =>
      resolveAdminDateRange(
        { from: '2026-04-04', to: '2026-04-02' },
        30,
      ),
    ).toThrow(BadRequestException);
    expect(() =>
      resolveAdminDateRange(
        { from: '2025-01-01', to: '2026-01-02' },
        30,
      ),
    ).toThrow(BadRequestException);
  });
});
