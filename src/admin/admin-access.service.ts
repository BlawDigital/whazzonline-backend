import {
  ConflictException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createHash, randomBytes } from 'crypto';
import { AdminAccessRole } from '../../generated/prisma/client';
import { PrismaService } from 'prisma/prisma.service';
import { AdminAuthorizationService } from './admin-authorization.service';
import type {
  ChangeAdminRoleDto,
  CreateAdminInvitationDto,
} from './admin-access.dto';

@Injectable()
export class AdminAccessService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authorization: AdminAuthorizationService,
  ) {}

  async listAdmins() {
    const admins = await this.prisma.user.findMany({
      where: { role: 'ADMIN' },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        isActive: true,
        createdAt: true,
        adminRoleAssignment: { select: { role: true } },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    const bootstrapEmail = process.env.ADMIN_INITIAL_SUPER_EMAIL
      ?.trim()
      .toLowerCase();
    return admins.map((admin) => ({
      ...admin,
      role:
        admin.adminRoleAssignment?.role ??
        (bootstrapEmail && admin.email?.toLowerCase() === bootstrapEmail
          ? 'SUPER_ADMIN'
          : 'READ_ONLY_VIEWER'),
    }));
  }

  async changeRole(
    actorUserId: string,
    userId: string,
    dto: ChangeAdminRoleDto,
  ) {
    await this.authorization.assertPermission(actorUserId, 'admin:manage');
    const target = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, role: true, isActive: true },
    });
    if (!target || target.role !== 'ADMIN') {
      throw new NotFoundException('Administrator account not found.');
    }

    await this.ensureSuperAdminCanBeChanged(userId, dto.role);
    await this.prisma.adminRoleAssignment.upsert({
      where: { userId },
      create: {
        userId,
        role: dto.role,
        assignedByUserId: actorUserId,
      },
      update: { role: dto.role, assignedByUserId: actorUserId },
    });
    await this.prisma.adminAuditEvent.create({
      data: {
        actorUserId,
        action: 'ADMIN_ROLE_CHANGED',
        entityType: 'ADMIN_USER',
        entityId: userId,
        afterData: { role: dto.role },
      },
    });
    return { userId, role: dto.role };
  }

  async deactivateAdmin(actorUserId: string, userId: string) {
    await this.authorization.assertPermission(actorUserId, 'admin:manage');
    if (actorUserId === userId) {
      throw new ConflictException('You cannot deactivate your own administrator account.');
    }
    const target = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, role: true, isActive: true },
    });
    if (!target || target.role !== 'ADMIN') {
      throw new NotFoundException('Administrator account not found.');
    }
    if (!target.isActive) return { userId, deactivated: false };

    await this.ensureSuperAdminCanBeChanged(userId, null);
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: userId },
        data: { isActive: false },
      }),
      this.prisma.adminLoginSession.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: new Date() },
      }),
      this.prisma.adminAuditEvent.create({
        data: {
          actorUserId,
          action: 'ADMIN_DEACTIVATED',
          entityType: 'ADMIN_USER',
          entityId: userId,
        },
      }),
    ]);
    return { userId, deactivated: true };
  }

  async listInvitations() {
    return this.prisma.adminInvitation.findMany({
      where: { acceptedAt: null, revokedAt: null },
      select: {
        id: true,
        email: true,
        role: true,
        createdAt: true,
        expiresAt: true,
        createdBy: {
          select: { id: true, firstName: true, lastName: true, email: true },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
  }

  async invite(actorUserId: string, dto: CreateAdminInvitationDto) {
    await this.authorization.assertPermission(actorUserId, 'admin:manage');
    const email = dto.email.trim().toLowerCase();
    const existing = await this.prisma.user.findUnique({ where: { email } });
    if (existing) {
      throw new ConflictException(
        'An account already uses this email. Change its role from the admin list instead.',
      );
    }

    const apiKey = process.env.RESEND_API_KEY?.trim();
    const from = process.env.EMAIL_FROM?.trim();
    const frontendOrigin = process.env.ADMIN_FRONTEND_ORIGIN?.trim();
    if (!apiKey || !from || !frontendOrigin) {
      throw new ServiceUnavailableException(
        'Admin invitation email is not configured. Set RESEND_API_KEY, EMAIL_FROM, and ADMIN_FRONTEND_ORIGIN.',
      );
    }

    const token = randomBytes(32).toString('hex');
    const tokenHash = createHash('sha256').update(token).digest('hex');
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    await this.prisma.adminInvitation.updateMany({
      where: { email, acceptedAt: null, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    const invitation = await this.prisma.adminInvitation.create({
      data: {
        email,
        role: dto.role,
        tokenHash,
        createdByUserId: actorUserId,
        expiresAt,
      },
      select: { id: true },
    });
    const link = new URL('/admin/accept-invite', frontendOrigin);
    link.searchParams.set('token', token);
    link.searchParams.set('email', email);

    try {
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        signal: AbortSignal.timeout(12000),
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': `admin-invitation-${invitation.id}`,
        },
        body: JSON.stringify({
          from,
          to: [email],
          subject: 'Your Whazzonline Admin Console invitation',
          text: `You have been invited to the Whazzonline Admin Console as ${dto.role}. Accept your invitation within 7 days: ${link.toString()}`,
          html: `<p>You have been invited to the Whazzonline Admin Console as <strong>${dto.role}</strong>.</p><p><a href="${link.toString()}">Accept your invitation</a>. This link expires in 7 days.</p>`,
        }),
      });
      if (!response.ok) {
        await this.prisma.adminInvitation.update({
          where: { id: invitation.id },
          data: { revokedAt: new Date() },
        });
        throw new ServiceUnavailableException(
          `Invitation email provider returned ${response.status}.`,
        );
      }
    } catch (error) {
      await this.prisma.adminInvitation.updateMany({
        where: { id: invitation.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      throw error;
    }

    await this.prisma.adminAuditEvent.create({
      data: {
        actorUserId,
        action: 'ADMIN_INVITED',
        entityType: 'ADMIN_INVITATION',
        entityId: invitation.id,
        afterData: { email, role: dto.role },
      },
    });
    return { id: invitation.id, email, role: dto.role, expiresAt };
  }

  async revokeInvitation(actorUserId: string, invitationId: string) {
    await this.authorization.assertPermission(actorUserId, 'admin:manage');
    const invitation = await this.prisma.adminInvitation.updateMany({
      where: { id: invitationId, acceptedAt: null, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (!invitation.count) {
      throw new NotFoundException('Pending invitation not found.');
    }
    await this.prisma.adminAuditEvent.create({
      data: {
        actorUserId,
        action: 'ADMIN_INVITATION_REVOKED',
        entityType: 'ADMIN_INVITATION',
        entityId: invitationId,
      },
    });
    return { id: invitationId, revoked: true };
  }

  private async ensureSuperAdminCanBeChanged(
    targetUserId: string,
    nextRole: AdminAccessRole | null,
  ) {
    const role = await this.authorization.getRole(targetUserId);
    if (role !== 'SUPER_ADMIN' || nextRole === 'SUPER_ADMIN') return;
    const activeSuperAdmins = await this.prisma.adminRoleAssignment.count({
      where: {
        role: 'SUPER_ADMIN',
        user: { is: { role: 'ADMIN', isActive: true } },
      },
    });
    if (activeSuperAdmins <= 1) {
      throw new ConflictException('The last active Super Admin cannot be demoted or deactivated.');
    }
  }
}
