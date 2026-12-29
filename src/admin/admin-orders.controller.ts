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
import { AdminPermissionGuard } from '../auth/guards/admin-permission.guard';
import { AdminPiiRedactionInterceptor } from '../auth/guards/admin-pii-redaction.interceptor';
import { AdminSessionGuard } from '../auth/guards/admin-session.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RequireAdminPermission } from '../auth/guards/admin-permission.decorator';
import { AdminAuthorizationService } from './admin-authorization.service';
import {
  AdminOrderContactDto,
  AdminOrdersQueryDto,
  AdminOrderStatusDto,
} from './admin-orders.dto';
import { AdminOrdersService } from './admin-orders.service';
import { AdminDateRangeDto } from './admin-date-range.dto';

@Controller('orders/admin')
@UseGuards(JwtAuthGuard, AdminSessionGuard, AdminPermissionGuard)
@RequireAdminPermission('orders:read')
@UseInterceptors(AdminPiiRedactionInterceptor)
export class AdminOrdersController {
  constructor(
    private readonly authorization: AdminAuthorizationService,
    private readonly orders: AdminOrdersService,
  ) {}

  @Get('summary')
  async summary(
    @Req() request: AuthenticatedRequest,
    @Query() query: AdminDateRangeDto,
  ) {
    await this.authorization.assertAdmin(request.user.sub);
    return this.orders.summary(query);
  }

  @Get()
  async list(
    @Req() request: AuthenticatedRequest,
    @Query() query: AdminOrdersQueryDto,
  ) {
    await this.authorization.assertAdmin(request.user.sub);
    return this.orders.list(query);
  }

  @Get(':orderId')
  async detail(
    @Req() request: AuthenticatedRequest,
    @Param('orderId') orderId: string,
  ) {
    await this.authorization.assertAdmin(request.user.sub);
    return this.orders.detail(orderId);
  }

  @Patch(':orderId/status')
  @RequireAdminPermission('orders:write')
  async updateStatus(
    @Req() request: AuthenticatedRequest,
    @Param('orderId') orderId: string,
    @Body() dto: AdminOrderStatusDto,
  ) {
    await this.authorization.assertAdmin(request.user.sub);
    return this.orders.updateStatus(request.user.sub, orderId, dto);
  }

  @Post(':orderId/contact')
  @RequireAdminPermission('support:write')
  async contactCustomer(
    @Req() request: AuthenticatedRequest,
    @Param('orderId') orderId: string,
    @Body() dto: AdminOrderContactDto,
  ) {
    await this.authorization.assertAdmin(request.user.sub);
    return this.orders.contactCustomer(request.user.sub, orderId, dto);
  }
}
