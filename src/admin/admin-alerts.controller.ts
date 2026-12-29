import { Controller, Get, Req, UseGuards, UseInterceptors } from '@nestjs/common';
import type { AuthenticatedRequest } from '../auth/guards/authenticated-request';
import { AdminPermissionGuard } from '../auth/guards/admin-permission.guard';
import { AdminPiiRedactionInterceptor } from '../auth/guards/admin-pii-redaction.interceptor';
import { AdminSessionGuard } from '../auth/guards/admin-session.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RequireAdminPermission } from '../auth/guards/admin-permission.decorator';
import { AdminAlertsService } from './admin-alerts.service';
import { AdminAuthorizationService } from './admin-authorization.service';

@Controller('alerts/admin')
@UseGuards(JwtAuthGuard, AdminSessionGuard, AdminPermissionGuard)
@RequireAdminPermission('analytics:read')
@UseInterceptors(AdminPiiRedactionInterceptor)
export class AdminAlertsController {
  constructor(
    private readonly authorization: AdminAuthorizationService,
    private readonly alerts: AdminAlertsService,
  ) {}

  @Get()
  async list(@Req() request: AuthenticatedRequest) {
    await this.authorization.assertAdmin(request.user.sub);
    return this.alerts.list();
  }
}
