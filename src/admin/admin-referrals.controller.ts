import {
  Controller,
  Get,
  Query,
  Req,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import type { AuthenticatedRequest } from '../auth/guards/authenticated-request';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { AdminAuthorizationService } from './admin-authorization.service';
import { AdminReferralsService } from './admin-referrals.service';
import { AdminReferralsQueryDto } from './admin-referrals.dto';
import { AdminSessionGuard } from '../auth/guards/admin-session.guard';
import { AdminPermissionGuard } from '../auth/guards/admin-permission.guard';
import { RequireAdminPermission } from '../auth/guards/admin-permission.decorator';
import { AdminPiiRedactionInterceptor } from '../auth/guards/admin-pii-redaction.interceptor';

@Controller('referrals/admin')
@UseGuards(JwtAuthGuard, AdminSessionGuard, AdminPermissionGuard)
@RequireAdminPermission('referrals:read')
@UseInterceptors(AdminPiiRedactionInterceptor)
export class AdminReferralsController {
  constructor(
    private readonly referrals: AdminReferralsService,
    private readonly authorization: AdminAuthorizationService,
  ) {}

  @Get()
  async getAll(
    @Req() request: AuthenticatedRequest,
    @Query() query: AdminReferralsQueryDto,
  ) {
    await this.authorization.assertAdmin(request.user.sub);
    return this.referrals.list(query);
  }

  @Get('flagged')
  async getFlagged(@Req() request: AuthenticatedRequest) {
    await this.authorization.assertAdmin(request.user.sub);
    return this.referrals.listFlagged();
  }
}
