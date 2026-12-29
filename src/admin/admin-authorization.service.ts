import { ForbiddenException, Injectable } from '@nestjs/common';
import { AdminAccessRole } from '../../generated/prisma/client';
import { PrismaService } from 'prisma/prisma.service';

export type AdminPermission =
  | 'analytics:read'
  | 'users:read'
  | 'users:write'
  | 'transactions:read'
  | 'transactions:write'
  | 'transactions:export'
  | 'orders:read'
  | 'orders:write'
  | 'deliveries:read'
  | 'deliveries:write'
  | 'deliveries:export'
  | 'referrals:read'
  | 'referrals:write'
  | 'support:read'
  | 'support:write'
  | 'support:attachment'
  | 'reports:read'
  | 'reports:write'
  | 'audit:read'
  | 'audit:export'
  | 'security:read'
  | 'admin:manage';

export const ADMIN_ROLE_PERMISSIONS: Record<
  AdminAccessRole,
  AdminPermission[]
> = {
  SUPER_ADMIN: [
    'analytics:read',
    'users:read',
    'users:write',
    'transactions:read',
    'transactions:write',
    'transactions:export',
    'orders:read',
    'orders:write',
    'deliveries:read',
    'deliveries:write',
    'deliveries:export',
    'referrals:read',
    'referrals:write',
    'support:read',
    'support:write',
    'support:attachment',
    'reports:read',
    'reports:write',
    'audit:read',
    'audit:export',
    'security:read',
    'admin:manage',
  ],
  OPERATIONS: [
    'analytics:read',
    'orders:read',
    'orders:write',
    'deliveries:read',
    'deliveries:write',
    'deliveries:export',
    'reports:read',
    'audit:read',
    'audit:export',
    'security:read',
  ],
  MODERATION: [
    'analytics:read',
    'users:read',
    'users:write',
    'referrals:read',
    'referrals:write',
    'audit:read',
    'audit:export',
    'security:read',
  ],
  FINANCE: [
    'analytics:read',
    'transactions:read',
    'transactions:write',
    'transactions:export',
    'reports:read',
    'audit:read',
    'audit:export',
    'security:read',
  ],
  SUPPORT_ADMIN: [
    'users:read',
    'orders:read',
    'support:read',
    'support:write',
    'support:attachment',
    'security:read',
  ],
  READ_ONLY_VIEWER: [
    'analytics:read',
    'users:read',
    'transactions:read',
    'orders:read',
    'deliveries:read',
    'referrals:read',
    'support:read',
    'reports:read',
    'audit:read',
    'security:read',
  ],
};

@Injectable()
export class AdminAuthorizationService {
  constructor(private readonly prisma: PrismaService) {}

  async assertAdmin(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { role: true, isActive: true },
    });
    if (!user?.isActive || user.role !== 'ADMIN') {
      throw new ForbiddenException('Administrator access is required.');
    }
  }

  async getRole(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { role: true, isActive: true, email: true },
    });
    if (!user?.isActive || user.role !== 'ADMIN') {
      throw new ForbiddenException('Administrator access is required.');
    }

    const assignment = await this.prisma.adminRoleAssignment.findUnique({
      where: { userId },
      select: { role: true },
    });
    if (assignment) return assignment.role;

    const bootstrapEmail = process.env.ADMIN_INITIAL_SUPER_EMAIL
      ?.trim()
      .toLowerCase();
    if (bootstrapEmail && user.email?.toLowerCase() === bootstrapEmail) {
      const created = await this.prisma.adminRoleAssignment.upsert({
        where: { userId },
        create: {
          userId,
          role: 'SUPER_ADMIN',
          assignedByUserId: userId,
        },
        update: {},
        select: { role: true },
      });
      return created.role;
    }

    return 'READ_ONLY_VIEWER';
  }

  async assertPermission(userId: string, permission: AdminPermission) {
    const role = await this.getRole(userId);
    if (!ADMIN_ROLE_PERMISSIONS[role].includes(permission)) {
      throw new ForbiddenException('Your administrator role cannot perform this action.');
    }
    return role;
  }

  async currentAccess(userId: string) {
    const role = await this.getRole(userId);
    return {
      role,
      permissions: ADMIN_ROLE_PERMISSIONS[role],
      canManageAdmins: role === 'SUPER_ADMIN',
    };
  }

  roleMatrix() {
    return Object.entries(ADMIN_ROLE_PERMISSIONS).map(([role, permissions]) => ({
      role,
      permissions,
      canManageAdmins: permissions.includes('admin:manage'),
    }));
  }
}
