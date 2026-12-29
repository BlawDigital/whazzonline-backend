import { AdminAccessController } from './admin-access.controller';
import { ADMIN_IDLE_TIMEOUT_MINUTES } from '../auth/guards/admin-session.guard';

describe('AdminAccessController security policy', () => {
  it('requires security read permission and reports the configured policy', async () => {
    const authorization = {
      assertPermission: jest.fn().mockResolvedValue('READ_ONLY_VIEWER'),
    };
    const controller = new AdminAccessController(
      authorization as never,
      {} as never,
    );

    await expect(
      controller.securityPolicy({ user: { sub: 'admin-1' } } as never),
    ).resolves.toEqual({
      emailAndPasswordRequired: true,
      emailVerificationCodeRequired: true,
      sessionTimeoutMinutes: ADMIN_IDLE_TIMEOUT_MINUTES,
      logoutOnInactivity: true,
      successfulLoginsRecorded: true,
    });
    expect(authorization.assertPermission).toHaveBeenCalledWith(
      'admin-1',
      'security:read',
    );
  });
});
