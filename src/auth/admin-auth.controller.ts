import { Body, Controller, Get, Post, Req, UseGuards } from '@nestjs/common';
import type { AuthenticatedRequest } from './guards/authenticated-request';
import { AdminSessionGuard } from './guards/admin-session.guard';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import {
  AdminChallengeDto,
  AdminChallengeIdDto,
  AdminInvitationAcceptDto,
  AdminLoginDto,
  AdminPasswordResetRequestDto,
  AdminPasswordResetUpdateDto,
} from './admin-auth.dto';
import { AdminAuthService } from './admin-auth.service';

@Controller('admin/auth')
export class AdminAuthController {
  constructor(private readonly auth: AdminAuthService) {}

  @Post('login')
  login(@Body() dto: AdminLoginDto) {
    return this.auth.login(dto);
  }

  @Post('admin-login/resend')
  resendLoginCode(@Body() dto: AdminChallengeIdDto) {
    return this.auth.resendLoginCode(dto.challengeId);
  }

  @Post('admin-login/verify')
  verifyLogin(
    @Body() dto: AdminChallengeDto,
    @Req() request: AuthenticatedRequest,
  ) {
    const userAgent = request.headers['user-agent'];
    return this.auth.verifyLogin(dto, {
      ipAddress: request.ip,
      userAgent: Array.isArray(userAgent) ? userAgent[0] : userAgent,
    });
  }

  @Post('password-reset/request')
  requestPasswordReset(@Body() dto: AdminPasswordResetRequestDto) {
    return this.auth.requestPasswordReset(dto.email);
  }

  @Post('password-reset/resend')
  resendPasswordResetCode(@Body() dto: AdminChallengeIdDto) {
    return this.auth.resendPasswordResetCode(dto.challengeId);
  }

  @Post('password-reset/verify')
  verifyPasswordReset(@Body() dto: AdminChallengeDto) {
    return this.auth.verifyPasswordReset(dto);
  }

  @Post('password-reset/update')
  updatePassword(@Body() dto: AdminPasswordResetUpdateDto) {
    return this.auth.updatePassword(dto);
  }

  @Post('admin-invitation/accept')
  acceptInvitation(@Body() dto: AdminInvitationAcceptDto) {
    return this.auth.acceptInvitation(dto);
  }

  @Get('me')
  @UseGuards(JwtAuthGuard, AdminSessionGuard)
  currentAdmin(@Req() request: AuthenticatedRequest) {
    return this.auth.currentAdmin(request.user.sub);
  }

  @Post('admin-session/logout')
  @UseGuards(JwtAuthGuard, AdminSessionGuard)
  logout(@Req() request: AuthenticatedRequest) {
    return this.auth.logout(request.user.sub, request.user.adminSessionId);
  }
}
