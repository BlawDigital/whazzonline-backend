import {
  Body,
  Controller,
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
  AdminTransactionReviewDto,
  AdminTransactionsQueryDto,
  CreateDeliveryPartnerDto,
  ReassignDeliveryDto,
  ReviewDeliveryPartnerDto,
} from './admin-operations.dto';
import { AdminOperationsService } from './admin-operations.service';
import { AdminDateRangeDto } from './admin-date-range.dto';
import { AdminSessionGuard } from '../auth/guards/admin-session.guard';
import { AdminPermissionGuard } from '../auth/guards/admin-permission.guard';
import { RequireAdminPermission } from '../auth/guards/admin-permission.decorator';
import { AdminPiiRedactionInterceptor } from '../auth/guards/admin-pii-redaction.interceptor';

@Controller('transactions/admin')
@UseGuards(JwtAuthGuard, AdminSessionGuard, AdminPermissionGuard)
@RequireAdminPermission('transactions:read')
@UseInterceptors(AdminPiiRedactionInterceptor)
export class AdminTransactionsController {
  constructor(
    private readonly authorization: AdminAuthorizationService,
    private readonly operations: AdminOperationsService,
  ) {}

  @Get('summary')
  async summary(
    @Req() request: AuthenticatedRequest,
    @Query() query: AdminDateRangeDto,
  ) {
    await this.authorization.assertAdmin(request.user.sub);
    return this.operations.financeSummary(query);
  }

  @Get()
  async list(
    @Req() request: AuthenticatedRequest,
    @Query() query: AdminTransactionsQueryDto,
  ) {
    await this.authorization.assertAdmin(request.user.sub);
    return this.operations.listTransactions(query);
  }

  @Get('refunds')
  async refunds(@Req() request: AuthenticatedRequest) {
    await this.authorization.assertAdmin(request.user.sub);
    return this.operations.listRefundRequests();
  }

  @Patch(':orderId/review')
  @RequireAdminPermission('transactions:write')
  async flag(
    @Req() request: AuthenticatedRequest,
    @Param('orderId') orderId: string,
    @Body() dto: AdminTransactionReviewDto,
  ) {
    await this.authorization.assertAdmin(request.user.sub);
    return this.operations.flagTransaction(request.user.sub, orderId, dto);
  }
}

@Controller('deliveries/admin')
@UseGuards(JwtAuthGuard, AdminSessionGuard, AdminPermissionGuard)
@RequireAdminPermission('deliveries:read')
@UseInterceptors(AdminPiiRedactionInterceptor)
export class AdminDeliveriesController {
  constructor(
    private readonly authorization: AdminAuthorizationService,
    private readonly operations: AdminOperationsService,
  ) {}

  @Get('export')
  @RequireAdminPermission('deliveries:export')
  async export(
    @Req() request: AuthenticatedRequest,
    @Query('status') status?: string,
  ) {
    await this.authorization.assertAdmin(request.user.sub);
    return this.operations.exportDeliveries(status);
  }

  @Get('board')
  async board(
    @Req() request: AuthenticatedRequest,
    @Query('status') status?: string,
  ) {
    await this.authorization.assertAdmin(request.user.sub);
    return this.operations.listDeliveries(status);
  }

  @Get('metrics')
  async metrics(@Req() request: AuthenticatedRequest) {
    await this.authorization.assertAdmin(request.user.sub);
    return this.operations.deliveryMetrics();
  }

  @Get('partners')
  async partners(@Req() request: AuthenticatedRequest) {
    await this.authorization.assertAdmin(request.user.sub);
    return this.operations.partners();
  }

  @Post('partners')
  @RequireAdminPermission('deliveries:write')
  async createPartner(
    @Req() request: AuthenticatedRequest,
    @Body() dto: CreateDeliveryPartnerDto,
  ) {
    await this.authorization.assertAdmin(request.user.sub);
    return this.operations.createPartner(request.user.sub, dto);
  }

  @Patch('partners/:partnerId')
  @RequireAdminPermission('deliveries:write')
  async reviewPartner(
    @Req() request: AuthenticatedRequest,
    @Param('partnerId') partnerId: string,
    @Body() dto: ReviewDeliveryPartnerDto,
  ) {
    await this.authorization.assertAdmin(request.user.sub);
    return this.operations.reviewPartner(request.user.sub, partnerId, dto);
  }

  @Patch(':deliveryRequestId/reassign')
  @RequireAdminPermission('deliveries:write')
  async reassign(
    @Req() request: AuthenticatedRequest,
    @Param('deliveryRequestId') deliveryRequestId: string,
    @Body() dto: ReassignDeliveryDto,
  ) {
    await this.authorization.assertAdmin(request.user.sub);
    return this.operations.reassignDelivery(
      request.user.sub,
      deliveryRequestId,
      dto,
    );
  }
}
