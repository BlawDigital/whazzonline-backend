import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import type { AuthenticatedRequest } from '../auth/guards/authenticated-request';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { AdminAuthorizationService } from './admin-authorization.service';
import { AdminAuditQueryDto, CreateAdminSavedViewDto } from './admin-saved-views.dto';
import { AdminOversightService } from './admin-oversight.service';
import { AdminSessionGuard } from '../auth/guards/admin-session.guard';
import { AdminPermissionGuard } from '../auth/guards/admin-permission.guard';
import { RequireAdminPermission } from '../auth/guards/admin-permission.decorator';
import { AdminPiiRedactionInterceptor } from '../auth/guards/admin-pii-redaction.interceptor';
import { AdminScheduledReportsService } from './admin-scheduled-reports.service';
import { UpdateAdminReportSettingsDto } from './admin-scheduled-reports.dto';

@Controller()
@UseGuards(JwtAuthGuard, AdminSessionGuard, AdminPermissionGuard)
@RequireAdminPermission('reports:read')
@UseInterceptors(AdminPiiRedactionInterceptor)
export class AdminOversightController {
  constructor(
    private readonly authorization: AdminAuthorizationService,
    private readonly oversight: AdminOversightService,
    private readonly scheduledReports: AdminScheduledReportsService,
  ) {}

  @Get('reports/admin/views')
  async views(@Req() request: AuthenticatedRequest) {
    await this.authorization.assertAdmin(request.user.sub);
    return this.oversight.listViews(request.user.sub);
  }

  @Post('reports/admin/views')
  @RequireAdminPermission('reports:write')
  async createView(
    @Req() request: AuthenticatedRequest,
    @Body() dto: CreateAdminSavedViewDto,
  ) {
    await this.authorization.assertAdmin(request.user.sub);
    return this.oversight.createView(request.user.sub, dto);
  }

  @Delete('reports/admin/views/:viewId')
  @RequireAdminPermission('reports:write')
  async deleteView(
    @Req() request: AuthenticatedRequest,
    @Param('viewId') viewId: string,
  ) {
    await this.authorization.assertAdmin(request.user.sub);
    return this.oversight.deleteView(request.user.sub, viewId);
  }

  @Get('audit/admin')
  @RequireAdminPermission('audit:read')
  async audit(
    @Req() request: AuthenticatedRequest,
    @Query() query: AdminAuditQueryDto,
  ) {
    await this.authorization.assertAdmin(request.user.sub);
    return this.oversight.listAudit(query);
  }

  @Get('audit/admin/export')
  @RequireAdminPermission('audit:export')
  async exportAudit(
    @Req() request: AuthenticatedRequest,
    @Query() query: AdminAuditQueryDto,
  ) {
    await this.authorization.assertAdmin(request.user.sub);
    return this.oversight.listAudit(query);
  }

  @Get('reports/admin/schedule')
  async reportSchedule(@Req() request: AuthenticatedRequest) {
    return this.scheduledReports.getSettings(request.user.sub);
  }

  @Put('reports/admin/schedule')
  @RequireAdminPermission('admin:manage')
  async updateReportSchedule(
    @Req() request: AuthenticatedRequest,
    @Body() dto: UpdateAdminReportSettingsDto,
  ) {
    return this.scheduledReports.updateSettings(request.user.sub, dto);
  }

  @Get('reports/admin/deliveries')
  @RequireAdminPermission('admin:manage')
  async reportDeliveries(@Req() request: AuthenticatedRequest) {
    return this.scheduledReports.listDeliveries(request.user.sub);
  }

  @Post('reports/admin/deliveries/:deliveryId/retry')
  @RequireAdminPermission('admin:manage')
  async retryReport(
    @Req() request: AuthenticatedRequest,
    @Param('deliveryId') deliveryId: string,
  ) {
    return this.scheduledReports.retryDelivery(request.user.sub, deliveryId);
  }
}
