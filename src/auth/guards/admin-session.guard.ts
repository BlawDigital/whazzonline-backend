import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { AuthenticatedRequest } from './authenticated-request';
import { PrismaService } from 'prisma/prisma.service';

export const ADMIN_IDLE_TIMEOUT_MINUTES = 30;
export const ADMIN_IDLE_TIMEOUT_MS = ADMIN_IDLE_TIMEOUT_MINUTES * 60 * 1000;

@Injectable()
export class AdminSessionGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const sessionId = request.user.adminSessionId;
    if (!sessionId) throw new UnauthorizedException('Admin session required.');

    const now = new Date();
    const activeSince = new Date(now.getTime() - ADMIN_IDLE_TIMEOUT_MS);
    const user = await this.prisma.user.findUnique({
      where: { id: request.user.sub },
      select: { role: true, isActive: true },
    });
    if (!user?.isActive || user.role !== 'ADMIN') {
      throw new UnauthorizedException('Administrator account is inactive.');
    }
    const updated = await this.prisma.adminLoginSession.updateMany({
      where: {
        id: sessionId,
        userId: request.user.sub,
        revokedAt: null,
        lastActivityAt: { gt: activeSince },
      },
      data: { lastActivityAt: now },
    });
    if (updated.count !== 1) {
      throw new UnauthorizedException('Admin session expired. Sign in again.');
    }
    return true;
  }
}
