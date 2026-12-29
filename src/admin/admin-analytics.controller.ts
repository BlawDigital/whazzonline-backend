import { Controller, Get, Query, Req, UseGuards, UseInterceptors } from '@nestjs/common';
import type { AuthenticatedRequest } from '../auth/guards/authenticated-request';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { AdminAnalyticsService } from './admin-analytics.service';
import { AdminAuthorizationService } from './admin-authorization.service';
import { AdminSessionGuard } from '../auth/guards/admin-session.guard';
import { AdminPermissionGuard } from '../auth/guards/admin-permission.guard';
import { RequireAdminPermission } from '../auth/guards/admin-permission.decorator';
import { AdminPiiRedactionInterceptor } from '../auth/guards/admin-pii-redaction.interceptor';
import { AdminDateRangeDto } from './admin-date-range.dto';

@Controller('analytics/admin')
@UseGuards(JwtAuthGuard, AdminSessionGuard, AdminPermissionGuard)
@RequireAdminPermission('analytics:read')
@UseInterceptors(AdminPiiRedactionInterceptor)
export class AdminAnalyticsController {
  constructor(
    private readonly authorization: AdminAuthorizationService,
    private readonly analytics: AdminAnalyticsService,
  ) {}

  @Get('users')
  async users(
    @Req() request: AuthenticatedRequest,
    @Query() query: AdminDateRangeDto,
  ) {
    await this.authorization.assertAdmin(request.user.sub);
    return this.analytics.users(query);
  }

  @Get('purchasers')
  async purchasers(
    @Req() request: AuthenticatedRequest,
    @Query() query: AdminDateRangeDto,
  ) {
    await this.authorization.assertAdmin(request.user.sub);
    return this.analytics.purchasers(query);
  }
}
