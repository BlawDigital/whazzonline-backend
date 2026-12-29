import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import type { AuthenticatedRequest } from '../auth/guards/authenticated-request';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { AdminAuthorizationService } from './admin-authorization.service';
import {
  AdminUsersQueryDto,
  AdminUserAuditQueryDto,
  AdminUserMessageDto,
  AdminUserNotesQueryDto,
  AdminUserOrdersQueryDto,
  AdminUserSupportTicketsQueryDto,
  AdminUserStatusDto,
  CreateAdminNoteDto,
  UpdateAdminNoteDto,
} from './admin-users.dto';
import { AdminUsersService } from './admin-users.service';
import { AdminSessionGuard } from '../auth/guards/admin-session.guard';
import { AdminPermissionGuard } from '../auth/guards/admin-permission.guard';
import { RequireAdminPermission } from '../auth/guards/admin-permission.decorator';
import { AdminPiiRedactionInterceptor } from '../auth/guards/admin-pii-redaction.interceptor';

@Controller('users/admin')
@UseGuards(JwtAuthGuard, AdminSessionGuard, AdminPermissionGuard)
@RequireAdminPermission('users:read')
@UseInterceptors(AdminPiiRedactionInterceptor)
export class AdminUsersController {
  constructor(
    private readonly authorization: AdminAuthorizationService,
    private readonly users: AdminUsersService,
  ) {}

  @Get('security/login-sessions')
  @RequireAdminPermission('security:read')
  async loginSessions(@Req() request: AuthenticatedRequest) {
    await this.authorization.assertAdmin(request.user.sub);
    return this.users.listLoginSessions(
      request.user.sub,
      request.user.adminSessionId,
    );
  }

  @Get()
  async list(
    @Req() request: AuthenticatedRequest,
    @Query() query: AdminUsersQueryDto,
  ) {
    await this.authorization.assertAdmin(request.user.sub);
    return this.users.list(query);
  }

  @Get(':userId')
  async profile(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
  ) {
    await this.authorization.assertAdmin(request.user.sub);
    return this.users.getProfile(userId);
  }

  @Get(':userId/referrals')
  async referrals(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
  ) {
    await this.authorization.assertAdmin(request.user.sub);
    return this.users.listReferrals(userId);
  }

  @Get(':userId/orders')
  async orders(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
    @Query() query: AdminUserOrdersQueryDto,
  ) {
    await this.authorization.assertAdmin(request.user.sub);
    return this.users.listOrders(userId, query);
  }

  @Get(':userId/support-tickets')
  async supportTickets(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
    @Query() query: AdminUserSupportTicketsQueryDto,
  ) {
    await this.authorization.assertAdmin(request.user.sub);
    return this.users.listSupportTickets(userId, query);
  }

  @Get(':userId/activity')
  async activity(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
  ) {
    await this.authorization.assertAdmin(request.user.sub);
    return this.users.getActivity(userId);
  }

  @Get(':userId/notes')
  async notes(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
    @Query() query: AdminUserNotesQueryDto,
  ) {
    await this.authorization.assertAdmin(request.user.sub);
    return this.users.listNotes(userId, query);
  }

  @Post(':userId/message')
  @RequireAdminPermission('support:write')
  async message(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
    @Body() dto: AdminUserMessageDto,
  ) {
    await this.authorization.assertAdmin(request.user.sub);
    return this.users.messageUser(request.user.sub, userId, dto, request.ip);
  }

  @Post(':userId/notes')
  @RequireAdminPermission('users:write')
  async createNote(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
    @Body() dto: CreateAdminNoteDto,
  ) {
    await this.authorization.assertAdmin(request.user.sub);
    return this.users.createNote(request.user.sub, userId, dto);
  }

  @Patch(':userId/notes/:noteId')
  @RequireAdminPermission('users:write')
  async updateNote(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
    @Param('noteId') noteId: string,
    @Body() dto: UpdateAdminNoteDto,
  ) {
    await this.authorization.assertAdmin(request.user.sub);
    return this.users.updateNote(request.user.sub, userId, noteId, dto);
  }

  @Delete(':userId/notes/:noteId')
  @RequireAdminPermission('users:write')
  async deleteNote(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
    @Param('noteId') noteId: string,
  ) {
    await this.authorization.assertAdmin(request.user.sub);
    return this.users.deleteNote(request.user.sub, userId, noteId);
  }

  @Patch(':userId/status')
  @RequireAdminPermission('users:write')
  async status(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
    @Body() dto: AdminUserStatusDto,
  ) {
    await this.authorization.assertAdmin(request.user.sub);
    return this.users.setStatus(request.user.sub, userId, dto);
  }

  @Get(':userId/audit')
  async audit(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
    @Query() query: AdminUserAuditQueryDto,
  ) {
    await this.authorization.assertAdmin(request.user.sub);
    return this.users.listAudit(userId, query);
  }
}
