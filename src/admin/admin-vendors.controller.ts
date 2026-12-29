import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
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
  AdminVendorActivityQueryDto,
  AdminVendorReviewDto,
  AdminVendorsQueryDto,
} from './admin-vendors.dto';
import { AdminVendorsService } from './admin-vendors.service';

@Controller('vendors/admin')
@UseGuards(JwtAuthGuard, AdminSessionGuard, AdminPermissionGuard)
@RequireAdminPermission('users:read')
@UseInterceptors(AdminPiiRedactionInterceptor)
export class AdminVendorsController {
  constructor(
    private readonly authorization: AdminAuthorizationService,
    private readonly vendors: AdminVendorsService,
  ) {}

  @Get('analytics')
  async analytics(@Req() request: AuthenticatedRequest) {
    await this.authorization.assertAdmin(request.user.sub);
    return this.vendors.analytics();
  }

  @Get()
  async list(
    @Req() request: AuthenticatedRequest,
    @Query() query: AdminVendorsQueryDto,
  ) {
    await this.authorization.assertAdmin(request.user.sub);
    return this.vendors.list(query);
  }

  @Get(':userId')
  async profile(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
  ) {
    await this.authorization.assertAdmin(request.user.sub);
    return this.vendors.profile(userId);
  }

  @Get(':userId/activity')
  async activity(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
    @Query() query: AdminVendorActivityQueryDto,
  ) {
    await this.authorization.assertAdmin(request.user.sub);
    return this.vendors.activity(userId, query);
  }

  @Get(':userId/products')
  async products(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
  ) {
    await this.authorization.assertAdmin(request.user.sub);
    return this.vendors.products(userId);
  }

  @Get(':userId/orders')
  async orders(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
  ) {
    await this.authorization.assertAdmin(request.user.sub);
    return this.vendors.orders(userId);
  }

  @Get(':userId/referrals')
  async referrals(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
  ) {
    await this.authorization.assertAdmin(request.user.sub);
    return this.vendors.referrals(userId);
  }

  @Get(':userId/reports')
  async reports(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
  ) {
    await this.authorization.assertAdmin(request.user.sub);
    return this.vendors.reports(userId);
  }

  @Patch(':userId/review')
  @RequireAdminPermission('users:write')
  async updateReview(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
    @Body() dto: AdminVendorReviewDto,
  ) {
    await this.authorization.assertAdmin(request.user.sub);
    return this.vendors.updateReview(request.user.sub, userId, dto);
  }
}
