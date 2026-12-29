import {
  Controller,
  Get,
  Query,
  Req,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import type { AuthenticatedRequest } from '../auth/guards/authenticated-request';
import { AdminPermissionGuard } from '../auth/guards/admin-permission.guard';
import { AdminPiiRedactionInterceptor } from '../auth/guards/admin-pii-redaction.interceptor';
import { AdminSessionGuard } from '../auth/guards/admin-session.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RequireAdminPermission } from '../auth/guards/admin-permission.decorator';
import { AdminAuthorizationService } from './admin-authorization.service';
import { AdminScrollQueryDto } from './admin-moderation.dto';
import { AdminModerationService } from './admin-moderation.service';

@Controller('moderation/admin')
@UseGuards(JwtAuthGuard, AdminSessionGuard, AdminPermissionGuard)
@RequireAdminPermission('users:read')
@UseInterceptors(AdminPiiRedactionInterceptor)
export class AdminModerationController {
  constructor(
    private readonly authorization: AdminAuthorizationService,
    private readonly moderation: AdminModerationService,
  ) {}

  @Get('scrolls')
  async scrolls(
    @Req() request: AuthenticatedRequest,
    @Query() query: AdminScrollQueryDto,
  ) {
    await this.authorization.assertAdmin(request.user.sub);
    return this.moderation.listScrolls(query);
  }
}
