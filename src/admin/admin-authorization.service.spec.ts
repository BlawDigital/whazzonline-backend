import { ForbiddenException } from '@nestjs/common';
import {
  ADMIN_ROLE_PERMISSIONS,
  AdminAuthorizationService,
} from './admin-authorization.service';

describe('AdminAuthorizationService', () => {
  const prisma = {
    user: { findUnique: jest.fn() },
    adminRoleAssignment: {
      findUnique: jest.fn(),
      upsert: jest.fn(),
    },
  };
  const service = new AdminAuthorizationService(prisma as never);

  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.ADMIN_INITIAL_SUPER_EMAIL;
  });

  it('keeps operational, finance, and viewer permissions within their roles', () => {
    expect(ADMIN_ROLE_PERMISSIONS.OPERATIONS).toContain('orders:write');
    expect(ADMIN_ROLE_PERMISSIONS.OPERATIONS).not.toContain('users:write');
    expect(ADMIN_ROLE_PERMISSIONS.OPERATIONS).not.toContain('transactions:read');

    expect(ADMIN_ROLE_PERMISSIONS.FINANCE).toContain('transactions:export');
    expect(ADMIN_ROLE_PERMISSIONS.FINANCE).not.toContain('orders:write');
    expect(ADMIN_ROLE_PERMISSIONS.FINANCE).not.toContain('admin:manage');

    expect(ADMIN_ROLE_PERMISSIONS.READ_ONLY_VIEWER).toContain('reports:read');
    expect(ADMIN_ROLE_PERMISSIONS.READ_ONLY_VIEWER).not.toContain('users:write');
    expect(ADMIN_ROLE_PERMISSIONS.READ_ONLY_VIEWER).not.toContain('transactions:export');
    expect(ADMIN_ROLE_PERMISSIONS.READ_ONLY_VIEWER).not.toContain('admin:manage');
  });

  it('exposes configured settings permissions without granting viewer exports or admin management', () => {
    const matrix = service.roleMatrix();

    expect(matrix).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: 'SUPER_ADMIN',
          canManageAdmins: true,
          permissions: expect.arrayContaining(['audit:export', 'security:read']),
        }),
        expect.objectContaining({
          role: 'READ_ONLY_VIEWER',
          canManageAdmins: false,
          permissions: expect.arrayContaining(['audit:read', 'security:read']),
        }),
      ]),
    );
    const viewer = matrix.find((entry) => entry.role === 'READ_ONLY_VIEWER');
    expect(viewer?.permissions).not.toContain('audit:export');
  });

  it('defaults unassigned administrators to the read-only role', async () => {
    prisma.user.findUnique.mockResolvedValue({
      role: 'ADMIN',
      isActive: true,
      email: 'admin@example.com',
    });
    prisma.adminRoleAssignment.findUnique.mockResolvedValue(null);

    await expect(service.getRole('admin-1')).resolves.toBe('READ_ONLY_VIEWER');
  });

  it('lazily assigns Super Admin only to the configured bootstrap email', async () => {
    process.env.ADMIN_INITIAL_SUPER_EMAIL = 'super@example.com';
    prisma.user.findUnique.mockResolvedValue({
      role: 'ADMIN',
      isActive: true,
      email: 'SUPER@example.com',
    });
    prisma.adminRoleAssignment.findUnique.mockResolvedValue(null);
    prisma.adminRoleAssignment.upsert.mockResolvedValue({ role: 'SUPER_ADMIN' });

    await expect(service.getRole('admin-1')).resolves.toBe('SUPER_ADMIN');
    expect(prisma.adminRoleAssignment.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: {
          userId: 'admin-1',
          role: 'SUPER_ADMIN',
          assignedByUserId: 'admin-1',
        },
      }),
    );
  });

  it('rejects inactive accounts before resolving permissions', async () => {
    prisma.user.findUnique.mockResolvedValue({
      role: 'ADMIN',
      isActive: false,
      email: 'admin@example.com',
    });

    await expect(
      service.assertPermission('admin-1', 'reports:read'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.adminRoleAssignment.findUnique).not.toHaveBeenCalled();
  });
});
