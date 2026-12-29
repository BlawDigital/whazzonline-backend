import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PrismaService } from 'prisma/prisma.service';
import { ADMIN_ROLE_PERMISSIONS } from '../../admin/admin-authorization.service';
import type { AuthenticatedRequest } from './authenticated-request';
import {
  ADMIN_PERMISSION_KEY,
  type AdminPermission,
} from './admin-permission.decorator';

@Injectable()
export class AdminPermissionGuard implements CanActivate {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const permission = this.reflector.getAllAndOverride<AdminPermission>(
      ADMIN_PERMISSION_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!permission) return true;

    const user = await this.prisma.user.findUnique({
      where: { id: request.user.sub },
      select: {
        role: true,
        isActive: true,
        email: true,
        adminRoleAssignment: { select: { role: true } },
      },
    });
    if (!user?.isActive || user.role !== 'ADMIN') {
      throw new ForbiddenException('Administrator access is required.');
    }

    const bootstrapEmail = process.env.ADMIN_INITIAL_SUPER_EMAIL
      ?.trim()
      .toLowerCase();
    const role =
      user.adminRoleAssignment?.role ??
      (bootstrapEmail && user.email?.toLowerCase() === bootstrapEmail
        ? 'SUPER_ADMIN'
        : 'READ_ONLY_VIEWER');
    request.adminRole = role;
    if (!ADMIN_ROLE_PERMISSIONS[role].includes(permission)) {
      throw new ForbiddenException('Your administrator role cannot perform this action.');
    }
    return true;
  }
}
