import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { AuthenticatedRequest } from '../auth/guards/authenticated-request';
import { AdminSessionGuard } from '../auth/guards/admin-session.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { AdminAccessService } from './admin-access.service';
import { ChangeAdminRoleDto, CreateAdminInvitationDto } from './admin-access.dto';
import { AdminAuthorizationService } from './admin-authorization.service';
import { ADMIN_IDLE_TIMEOUT_MINUTES } from '../auth/guards/admin-session.guard';

@Controller('users/admin/access')
@UseGuards(JwtAuthGuard, AdminSessionGuard)
export class AdminAccessController {
  constructor(
    private readonly authorization: AdminAuthorizationService,
    private readonly access: AdminAccessService,
  ) {}

  @Get('me')
  async me(@Req() request: AuthenticatedRequest) {
    return this.authorization.currentAccess(request.user.sub);
  }

  @Get('roles')
  async roles(@Req() request: AuthenticatedRequest) {
    await this.authorization.assertAdmin(request.user.sub);
    return this.authorization.roleMatrix();
  }

  @Get('security-policy')
  async securityPolicy(@Req() request: AuthenticatedRequest) {
    await this.authorization.assertPermission(request.user.sub, 'security:read');
    return {
      emailAndPasswordRequired: true,
      emailVerificationCodeRequired: true,
      sessionTimeoutMinutes: ADMIN_IDLE_TIMEOUT_MINUTES,
      logoutOnInactivity: true,
      successfulLoginsRecorded: true,
    };
  }

  @Get('admins')
  async admins(@Req() request: AuthenticatedRequest) {
    await this.authorization.assertPermission(request.user.sub, 'admin:manage');
    return this.access.listAdmins();
  }

  @Patch('admins/:userId/role')
  async changeRole(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
    @Body() dto: ChangeAdminRoleDto,
  ) {
    return this.access.changeRole(request.user.sub, userId, dto);
  }

  @Post('admins/:userId/deactivate')
  async deactivate(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
  ) {
    return this.access.deactivateAdmin(request.user.sub, userId);
  }

  @Get('invitations')
  async invitations(@Req() request: AuthenticatedRequest) {
    await this.authorization.assertPermission(request.user.sub, 'admin:manage');
    return this.access.listInvitations();
  }

  @Post('invitations')
  async invite(
    @Req() request: AuthenticatedRequest,
    @Body() dto: CreateAdminInvitationDto,
  ) {
    return this.access.invite(request.user.sub, dto);
  }

  @Post('invitations/:invitationId/revoke')
  async revokeInvitation(
    @Req() request: AuthenticatedRequest,
    @Param('invitationId') invitationId: string,
  ) {
    return this.access.revokeInvitation(request.user.sub, invitationId);
  }
}
