import { ConflictException } from '@nestjs/common';
import { AdminAccessService } from './admin-access.service';

describe('AdminAccessService', () => {
  const prisma = {
    user: {
      findUnique: jest.fn(),
    },
    adminRoleAssignment: {
      count: jest.fn(),
      upsert: jest.fn(),
    },
    $transaction: jest.fn(),
  };
  const authorization = {
    assertPermission: jest.fn(),
    getRole: jest.fn(),
  };
  const service = new AdminAccessService(
    prisma as never,
    authorization as never,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    authorization.assertPermission.mockResolvedValue('SUPER_ADMIN');
    authorization.getRole.mockResolvedValue('SUPER_ADMIN');
    prisma.user.findUnique.mockResolvedValue({
      id: 'target-admin',
      role: 'ADMIN',
      isActive: true,
    });
    prisma.adminRoleAssignment.count.mockResolvedValue(1);
  });

  it('prevents demotion or deactivation of the last active Super Admin', async () => {
    await expect(
      service.changeRole('actor-admin', 'target-admin', { role: 'FINANCE' }),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      service.deactivateAdmin('actor-admin', 'target-admin'),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(prisma.adminRoleAssignment.upsert).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
