import { UnauthorizedException } from '@nestjs/common';
import { AdminSessionGuard } from './admin-session.guard';

describe('AdminSessionGuard', () => {
  it('refreshes last activity only for the matching active session', async () => {
    const updateMany = jest.fn().mockResolvedValue({ count: 1 });
    const userFindUnique = jest
      .fn()
      .mockResolvedValue({ role: 'ADMIN', isActive: true });
    const guard = new AdminSessionGuard({
      user: { findUnique: userFindUnique },
      adminLoginSession: { updateMany },
    } as never);
    const context = {
      switchToHttp: () => ({
        getRequest: () => ({
          user: { sub: 'admin-1', adminSessionId: 'session-1' },
        }),
      }),
    };

    await expect(guard.canActivate(context as never)).resolves.toBe(true);
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: 'session-1',
          userId: 'admin-1',
          revokedAt: null,
          lastActivityAt: { gt: expect.any(Date) },
        }),
        data: { lastActivityAt: expect.any(Date) },
      }),
    );
  });

  it('rejects missing and expired admin sessions', async () => {
    const updateMany = jest.fn().mockResolvedValue({ count: 0 });
    const userFindUnique = jest
      .fn()
      .mockResolvedValue({ role: 'ADMIN', isActive: true });
    const guard = new AdminSessionGuard({
      user: { findUnique: userFindUnique },
      adminLoginSession: { updateMany },
    } as never);
    const requestContext = (adminSessionId?: string) => ({
      switchToHttp: () => ({
        getRequest: () => ({
          user: { sub: 'admin-1', adminSessionId },
        }),
      }),
    });

    await expect(
      guard.canActivate(requestContext() as never),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(
      guard.canActivate(requestContext('expired-session') as never),
    ).rejects.toThrow('Admin session expired. Sign in again.');
  });

  it('rejects a deactivated administrator before refreshing their session', async () => {
    const updateMany = jest.fn();
    const guard = new AdminSessionGuard({
      user: {
        findUnique: jest.fn().mockResolvedValue({
          role: 'ADMIN',
          isActive: false,
        }),
      },
      adminLoginSession: { updateMany },
    } as never);
    const context = {
      switchToHttp: () => ({
        getRequest: () => ({
          user: { sub: 'admin-1', adminSessionId: 'session-1' },
        }),
      }),
    };

    await expect(guard.canActivate(context as never)).rejects.toThrow(
      'Administrator account is inactive.',
    );
    expect(updateMany).not.toHaveBeenCalled();
  });
});
