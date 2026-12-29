import {
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsInt,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  Max,
  Min,
} from 'class-validator';
import { PrismaService } from 'prisma/prisma.service';
import type { AuthenticatedRequest } from '../auth/guards/authenticated-request';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { AdminSessionGuard } from '../auth/guards/admin-session.guard';
import { AdminPermissionGuard } from '../auth/guards/admin-permission.guard';
import { RequireAdminPermission } from '../auth/guards/admin-permission.decorator';
import { AdminPiiRedactionInterceptor } from '../auth/guards/admin-pii-redaction.interceptor';
import { ReferralRewardsService } from './referral-rewards.service';
import { MerchantBillingService } from './merchant-billing.service';

export class UpdateReferralRulesDto {
  @IsOptional() @IsBoolean() enabled?: boolean;
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100_000_000)
  minOrderValue?: number;
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10_000_000)
  rewardAmount?: number;
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(365)
  qualificationWindowDays?: number;
  @IsOptional() @IsBoolean() firstOrderOnly?: boolean;
}

export class ReverseOrderDto {
  @IsOptional() @IsString() @MaxLength(80) cause?: string;
}

export class ReviewReferralDto {
  @IsIn(['approve', 'reject']) decision!: 'approve' | 'reject';
  @IsOptional() @IsString() @MaxLength(300) reason?: string;
}

/** Back-office endpoints for the referral reward engine. */
@Controller('referrals/admin')
@UseGuards(JwtAuthGuard, AdminSessionGuard, AdminPermissionGuard)
@RequireAdminPermission('referrals:read')
@UseInterceptors(AdminPiiRedactionInterceptor)
export class ReferralAdminController {
  constructor(
    private readonly rewards: ReferralRewardsService,
    private readonly merchantBilling: MerchantBillingService,
    private readonly prisma: PrismaService,
  ) {}

  private async assertAdmin(request: AuthenticatedRequest) {
    const user = await this.prisma.user.findUnique({
      where: { id: request.user.sub },
      select: { role: true, isActive: true },
    });
    if (!user?.isActive || user.role !== 'ADMIN')
      throw new ForbiddenException('Administrator access is required.');
  }

  @Get('rules')
  async rules(@Req() request: AuthenticatedRequest) {
    await this.assertAdmin(request);
    return this.rewards.rules();
  }

  @Patch('rules')
  @RequireAdminPermission('referrals:write')
  async updateRules(
    @Req() request: AuthenticatedRequest,
    @Body() dto: UpdateReferralRulesDto,
  ) {
    await this.assertAdmin(request);
    return this.rewards.updateRules(dto);
  }

  @Get('flagged')
  async flagged(@Req() request: AuthenticatedRequest) {
    await this.assertAdmin(request);
    return this.prisma.referral.findMany({
      where: { flaggedAt: { not: null }, reviewedAt: null },
      include: {
        referrer: {
          select: { id: true, firstName: true, email: true, phone: true },
        },
        referee: {
          select: { id: true, firstName: true, email: true, phone: true },
        },
      },
      orderBy: { flaggedAt: 'asc' },
      take: 100,
    });
  }

  @Patch(':referralId/review')
  @RequireAdminPermission('referrals:write')
  async review(
    @Req() request: AuthenticatedRequest,
    @Param('referralId') referralId: string,
    @Body() dto: ReviewReferralDto,
  ) {
    await this.assertAdmin(request);
    const referral = await this.prisma.referral.findFirst({
      where: { id: referralId, flaggedAt: { not: null }, reviewedAt: null },
      select: {
        id: true,
        status: true,
        qualifyingOrderId: true,
        referee: { select: { registrationType: true } },
      },
    });
    if (!referral || !['PENDING', 'COMPLETED'].includes(referral.status))
      throw new ConflictException(
        'This referral is no longer awaiting review.',
      );

    const reviewedAt = new Date();
    const reason =
      dto.reason?.trim() ||
      (dto.decision === 'reject'
        ? 'Referral rejected after manual review.'
        : 'Referral approved after manual review.');
    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.referral.updateMany({
        where: {
          id: referral.id,
          status: referral.status,
          flaggedAt: { not: null },
          reviewedAt: null,
        },
        data: {
          reviewedAt,
          reviewedByUserId: request.user.sub,
          ...(dto.decision === 'reject'
            ? { status: 'VOIDED', statusReason: reason }
            : {}),
        },
      });
      if (!updated.count)
        throw new ConflictException(
          'This referral was reviewed by another administrator.',
        );

      await tx.referralAuditLog.create({
        data: {
          referralId: referral.id,
          event:
            dto.decision === 'approve'
              ? 'FLAG_REVIEW_APPROVED'
              : 'FLAG_REVIEW_REJECTED',
          details: { reason, reviewedBy: request.user.sub },
        },
      });
    });
    let rewardRelease: unknown = null;
    if (dto.decision === 'approve') {
      if (referral.referee?.registrationType === 'BUYER') {
        rewardRelease = referral.qualifyingOrderId
          ? await this.rewards.qualify(referral.qualifyingOrderId)
          : null;
      } else {
        rewardRelease =
          await this.merchantBilling.releaseApprovedReferralRewards(
            referral.id,
          );
      }
    }
    return {
      status: dto.decision === 'approve' ? 'APPROVED' : 'REJECTED',
      rewardRelease,
    };
  }

  /** Called when a refund or chargeback is confirmed for an order. */
  @Post('orders/:orderId/reverse')
  @RequireAdminPermission('referrals:write')
  async reverse(
    @Req() request: AuthenticatedRequest,
    @Param('orderId') orderId: string,
    @Body() dto: ReverseOrderDto,
  ) {
    await this.assertAdmin(request);
    return (
      (await this.rewards.onOrderReversed(orderId, dto.cause ?? 'manual')) ?? {
        status: 'UNCHANGED',
      }
    );
  }

  @Get('audit')
  async audit(
    @Req() request: AuthenticatedRequest,
    @Query('referralId') referralId?: string,
    @Query('event') event?: string,
  ) {
    await this.assertAdmin(request);
    return this.prisma.referralAuditLog.findMany({
      where: {
        ...(referralId ? { referralId } : {}),
        ...(event ? { event } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
  }
}
