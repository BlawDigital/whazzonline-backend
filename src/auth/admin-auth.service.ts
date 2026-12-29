import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
  OnModuleInit,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import {
  AdminAuthChallengePurpose,
  AdminAuthVerificationProvider,
} from '../../generated/prisma/client';
import {
  createHash,
  createHmac,
  randomInt,
  randomUUID,
  timingSafeEqual,
} from 'crypto';
import * as bcrypt from 'bcrypt';
import { PrismaService } from 'prisma/prisma.service';
import {
  AdminChallengeDto,
  AdminInvitationAcceptDto,
  AdminLoginDto,
  AdminPasswordResetUpdateDto,
} from './admin-auth.dto';

const CHALLENGE_EXPIRY_MS = 10 * 60 * 1000;
const RESEND_COOLDOWN_MS = 30 * 1000;
const MAX_CHALLENGE_ATTEMPTS = 5;

@Injectable()
export class AdminAuthService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
  ) {}

  onModuleInit() {
    this.isOtpTurnedOn();
  }

  async login(dto: AdminLoginDto) {
    const email = dto.email.trim().toLowerCase();
    const user = await this.prisma.user.findUnique({
      where: { email },
      select: {
        id: true,
        email: true,
        role: true,
        isActive: true,
        passwordHash: true,
      },
    });

    if (
      !user ||
      user.role !== 'ADMIN' ||
      !user.isActive ||
      !user.email ||
      !user.passwordHash ||
      !(await bcrypt.compare(dto.password, user.passwordHash))
    ) {
      throw new UnauthorizedException('Invalid email or password.');
    }

    const pending = await this.prisma.adminAuthChallenge.findFirst({
      where: {
        userId: user.id,
        purpose: AdminAuthChallengePurpose.ADMIN_LOGIN,
        consumedAt: null,
        verifiedAt: null,
        attempts: { lt: MAX_CHALLENGE_ATTEMPTS },
        expiresAt: { gt: new Date() },
      },
      orderBy: { createdAt: 'desc' },
      select: { id: true },
    });
    const challenge = pending
      ? { id: pending.id }
      : await this.issueChallenge(
          user.id,
          user.email,
          AdminAuthChallengePurpose.ADMIN_LOGIN,
        );

    return {
      requiresTwoFactor: true as const,
      challengeId: challenge.id,
      email: this.maskEmail(user.email),
      message: this.isOtpTurnedOn()
        ? 'A verification code has been sent to your administrator email.'
        : 'Local OTP bypass is active. Enter any six-digit code to continue.',
    };
  }

  async resendLoginCode(challengeId: string) {
    const challenge = await this.loadChallenge(
      challengeId,
      AdminAuthChallengePurpose.ADMIN_LOGIN,
    );
    if (
      challenge.user.role !== 'ADMIN' ||
      !challenge.user.isActive ||
      !challenge.user.email
    ) {
      throw new UnauthorizedException(
        'This sign-in challenge is no longer valid.',
      );
    }
    await this.resendChallenge(challenge);
    return {
      message: this.isOtpTurnedOn()
        ? 'A new verification code has been sent.'
        : 'Local OTP bypass is active. Enter any six-digit code to continue.',
    };
  }

  async verifyLogin(
    dto: AdminChallengeDto,
    metadata: { ipAddress?: string; userAgent?: string } = {},
  ) {
    const challenge = await this.loadChallenge(
      dto.challengeId,
      AdminAuthChallengePurpose.ADMIN_LOGIN,
    );
    if (
      challenge.user.role !== 'ADMIN' ||
      !challenge.user.isActive ||
      !challenge.user.email
    ) {
      throw new UnauthorizedException('Invalid verification code.');
    }
    await this.verifyChallengeCode(challenge, dto.code);

    const now = new Date();
    const session = await this.prisma.$transaction(async (transaction) => {
      const consumed = await transaction.adminAuthChallenge.updateMany({
        where: {
          id: challenge.id,
          purpose: AdminAuthChallengePurpose.ADMIN_LOGIN,
          verifiedAt: null,
          consumedAt: null,
          expiresAt: { gt: now },
          attempts: { lt: MAX_CHALLENGE_ATTEMPTS },
        },
        data: { verifiedAt: now, consumedAt: now },
      });
      if (consumed.count !== 1) {
        throw new BadRequestException(
          'The verification code is invalid or expired.',
        );
      }

      return transaction.adminLoginSession.create({
        data: {
          id: randomUUID(),
          userId: challenge.user.id,
          createdAt: now,
          lastActivityAt: now,
          ipAddress: metadata.ipAddress ?? null,
          userAgent: metadata.userAgent ?? null,
        },
      });
    });

    const accessToken = await this.jwtService.signAsync({
      sub: challenge.user.id,
      email: challenge.user.email,
      adminSessionId: session.id,
    });
    return {
      accessToken,
      message: 'Login successful.',
      user: this.toAdminUser(challenge.user),
    };
  }

  async requestPasswordReset(emailAddress: string) {
    const email = emailAddress.trim().toLowerCase();
    const user = await this.prisma.user.findUnique({
      where: { email },
      select: {
        id: true,
        email: true,
        role: true,
        isActive: true,
        passwordHash: true,
      },
    });
    const genericMessage =
      'If these details are linked to an administrator account, a reset code has been sent.';

    if (
      !user ||
      user.role !== 'ADMIN' ||
      !user.isActive ||
      !user.email ||
      !user.passwordHash
    ) {
      return { challengeId: randomUUID(), message: genericMessage };
    }

    const pending = await this.prisma.adminAuthChallenge.findFirst({
      where: {
        userId: user.id,
        purpose: AdminAuthChallengePurpose.PASSWORD_RESET,
        consumedAt: null,
        verifiedAt: null,
        attempts: { lt: MAX_CHALLENGE_ATTEMPTS },
        expiresAt: { gt: new Date() },
      },
      orderBy: { createdAt: 'desc' },
      select: { id: true },
    });
    const challenge = pending
      ? { id: pending.id }
      : await this.issueChallenge(
          user.id,
          user.email,
          AdminAuthChallengePurpose.PASSWORD_RESET,
        );

    return { challengeId: challenge.id, message: genericMessage };
  }

  async resendPasswordResetCode(challengeId: string) {
    const genericMessage =
      'If these details are linked to an administrator account, a reset code has been sent.';
    let challenge;
    try {
      challenge = await this.loadChallenge(
        challengeId,
        AdminAuthChallengePurpose.PASSWORD_RESET,
      );
    } catch (error) {
      if (error instanceof NotFoundException) {
        return { message: genericMessage };
      }
      throw error;
    }

    if (
      challenge.user.role !== 'ADMIN' ||
      !challenge.user.isActive ||
      !challenge.user.email
    ) {
      return { message: genericMessage };
    }
    try {
      await this.resendChallenge(challenge);
    } catch (error) {
      if (
        error instanceof HttpException &&
        error.getStatus() === HttpStatus.TOO_MANY_REQUESTS
      ) {
        return { message: genericMessage };
      }
      throw error;
    }
    return { message: genericMessage };
  }

  async verifyPasswordReset(dto: AdminChallengeDto) {
    const challenge = await this.loadChallenge(
      dto.challengeId,
      AdminAuthChallengePurpose.PASSWORD_RESET,
    );
    if (
      challenge.user.role !== 'ADMIN' ||
      !challenge.user.isActive ||
      !challenge.user.email
    ) {
      throw new BadRequestException(
        'The reset code is invalid or has expired.',
      );
    }
    await this.verifyChallengeCode(challenge, dto.code);

    const updated = await this.prisma.adminAuthChallenge.updateMany({
      where: {
        id: challenge.id,
        purpose: AdminAuthChallengePurpose.PASSWORD_RESET,
        verifiedAt: null,
        consumedAt: null,
        expiresAt: { gt: new Date() },
        attempts: { lt: MAX_CHALLENGE_ATTEMPTS },
      },
      data: { verifiedAt: new Date() },
    });
    if (updated.count !== 1) {
      throw new BadRequestException(
        'The reset code is invalid or has expired.',
      );
    }
    return { verified: true };
  }

  async updatePassword(dto: AdminPasswordResetUpdateDto) {
    const challenge = await this.loadChallenge(
      dto.challengeId,
      AdminAuthChallengePurpose.PASSWORD_RESET,
    );
    if (
      challenge.user.role !== 'ADMIN' ||
      !challenge.user.isActive ||
      !challenge.user.email ||
      !challenge.verifiedAt
    ) {
      throw new BadRequestException(
        'Verify a valid reset code before continuing.',
      );
    }
    if (
      this.isOtpTurnedOn() &&
      challenge.verificationProvider === AdminAuthVerificationProvider.RESEND
    ) {
      await this.assertCode(challenge, dto.code);
    }

    const now = new Date();
    const passwordHash = await bcrypt.hash(dto.password, 12);
    await this.prisma.$transaction(async (transaction) => {
      const consumed = await transaction.adminAuthChallenge.updateMany({
        where: {
          id: challenge.id,
          purpose: AdminAuthChallengePurpose.PASSWORD_RESET,
          verifiedAt: { not: null },
          consumedAt: null,
          expiresAt: { gt: now },
          attempts: { lt: MAX_CHALLENGE_ATTEMPTS },
        },
        data: { consumedAt: now },
      });
      if (consumed.count !== 1) {
        throw new BadRequestException(
          'The reset code is invalid or has expired.',
        );
      }
      await transaction.user.update({
        where: { id: challenge.user.id },
        data: { passwordHash },
      });
      await transaction.adminLoginSession.updateMany({
        where: { userId: challenge.user.id, revokedAt: null },
        data: { revokedAt: now },
      });
    });
    return { message: 'Your password has been updated. You can now sign in.' };
  }

  async acceptInvitation(dto: AdminInvitationAcceptDto) {
    const email = dto.email.trim().toLowerCase();
    const tokenHash = createHash('sha256').update(dto.token).digest('hex');
    const now = new Date();

    await this.prisma.$transaction(async (transaction) => {
      const invitation = await transaction.adminInvitation.findFirst({
        where: {
          email,
          tokenHash,
          acceptedAt: null,
          revokedAt: null,
          expiresAt: { gt: now },
        },
      });
      if (!invitation) {
        throw new UnauthorizedException(
          'This administrator invitation is invalid or expired.',
        );
      }

      const existing = await transaction.user.findUnique({ where: { email } });
      if (existing) {
        throw new ConflictException(
          'An account already uses this email. Ask a Super Admin to assign its role instead.',
        );
      }

      const claimed = await transaction.adminInvitation.updateMany({
        where: {
          id: invitation.id,
          acceptedAt: null,
          revokedAt: null,
          expiresAt: { gt: now },
        },
        data: { acceptedAt: now },
      });
      if (claimed.count !== 1) {
        throw new UnauthorizedException(
          'This administrator invitation is no longer available.',
        );
      }

      const passwordHash = await bcrypt.hash(dto.password, 12);
      const user = await transaction.user.create({
        data: {
          email,
          passwordHash,
          role: 'ADMIN',
          isActive: true,
          isVerified: true,
          emailVerified: true,
        },
        select: { id: true },
      });
      await transaction.adminRoleAssignment.create({
        data: {
          userId: user.id,
          role: invitation.role,
          assignedByUserId: invitation.createdByUserId,
        },
      });
      await transaction.adminInvitation.update({
        where: { id: invitation.id },
        data: { acceptedByUserId: user.id },
      });
    });
    return {
      message:
        'Administrator account created. Sign in with your email and password.',
    };
  }

  async currentAdmin(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        role: true,
        isActive: true,
        email: true,
        firstName: true,
        lastName: true,
      },
    });
    if (!user || user.role !== 'ADMIN' || !user.isActive) {
      throw new UnauthorizedException(
        'Active administrator access is required.',
      );
    }
    return this.toAdminUser(user);
  }

  async logout(userId: string, sessionId?: string) {
    if (sessionId) {
      await this.prisma.adminLoginSession.updateMany({
        where: { id: sessionId, userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    }
    return { loggedOut: true };
  }

  private async issueChallenge(
    userId: string,
    email: string,
    purpose: AdminAuthChallengePurpose,
  ) {
    const now = new Date();
    const id = randomUUID();
    const verificationProvider = this.isOtpTurnedOn()
      ? this.resolveVerificationProvider()
      : AdminAuthVerificationProvider.DEV_BYPASS;
    const code =
      verificationProvider === AdminAuthVerificationProvider.RESEND
        ? this.generateCode()
        : null;
    const codeHash = code ? this.hashCode(id, userId, purpose, code) : null;

    await this.prisma.$transaction(async (transaction) => {
      await transaction.adminAuthChallenge.updateMany({
        where: { userId, purpose, consumedAt: null },
        data: { consumedAt: now },
      });
      await transaction.adminAuthChallenge.create({
        data: {
          id,
          userId,
          email,
          purpose,
          verificationProvider,
          codeHash,
          expiresAt: new Date(now.getTime() + CHALLENGE_EXPIRY_MS),
          attempts: 0,
          lastSentAt: now,
        },
      });
    });

    try {
      await this.deliverChallenge(
        email,
        purpose,
        verificationProvider,
        code,
      );
    } catch (error) {
      await this.prisma.adminAuthChallenge.updateMany({
        where: { id, consumedAt: null },
        data: { consumedAt: new Date() },
      });
      throw error;
    }
    return { id };
  }

  private async loadChallenge(id: string, purpose: AdminAuthChallengePurpose) {
    const challenge = await this.prisma.adminAuthChallenge.findUnique({
      where: { id },
      include: {
        user: {
          select: {
            id: true,
            email: true,
            role: true,
            isActive: true,
            firstName: true,
            lastName: true,
          },
        },
      },
    });
    if (
      !challenge ||
      challenge.purpose !== purpose ||
      challenge.consumedAt ||
      challenge.expiresAt <= new Date() ||
      challenge.attempts >= MAX_CHALLENGE_ATTEMPTS
    ) {
      throw new NotFoundException(
        'The verification challenge is invalid or expired.',
      );
    }
    return challenge;
  }

  private async resendChallenge(
    challenge: Awaited<ReturnType<AdminAuthService['loadChallenge']>>,
  ) {
    const now = new Date();
    if (now.getTime() - challenge.lastSentAt.getTime() < RESEND_COOLDOWN_MS) {
      const waitSeconds = Math.ceil(
        (RESEND_COOLDOWN_MS -
          (now.getTime() - challenge.lastSentAt.getTime())) /
          1000,
      );
      throw new HttpException(
        `Please wait ${waitSeconds} seconds before requesting another code.`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const otpEnabled = this.isOtpTurnedOn();
    const verificationProvider = otpEnabled
      ? challenge.verificationProvider ===
        AdminAuthVerificationProvider.DEV_BYPASS
        ? this.resolveVerificationProvider()
        : challenge.verificationProvider
      : AdminAuthVerificationProvider.DEV_BYPASS;
    const code =
      verificationProvider === AdminAuthVerificationProvider.RESEND
        ? this.generateCode()
        : null;
    const updated = await this.prisma.adminAuthChallenge.updateMany({
      where: {
        id: challenge.id,
        purpose: challenge.purpose,
        consumedAt: null,
        verifiedAt: null,
        expiresAt: { gt: now },
        attempts: { lt: MAX_CHALLENGE_ATTEMPTS },
        lastSentAt: challenge.lastSentAt,
      },
      data: {
        verificationProvider,
        codeHash: code
          ? this.hashCode(
              challenge.id,
              challenge.userId,
              challenge.purpose,
              code,
            )
          : null,
        attempts: 0,
        expiresAt: new Date(now.getTime() + CHALLENGE_EXPIRY_MS),
        lastSentAt: now,
      },
    });
    if (updated.count !== 1) {
      throw new HttpException(
        'The verification code can no longer be resent. Request a new code.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    try {
      await this.deliverChallenge(
        challenge.email,
        challenge.purpose,
        verificationProvider,
        code,
      );
    } catch (error) {
      await this.prisma.adminAuthChallenge.updateMany({
        where: { id: challenge.id, lastSentAt: now, consumedAt: null },
        data: { consumedAt: new Date() },
      });
      throw error;
    }
  }

  private async assertCode(
    challenge: Awaited<ReturnType<AdminAuthService['loadChallenge']>>,
    code: string,
  ) {
    if (!challenge.codeHash) {
      throw new ServiceUnavailableException(
        'The verification challenge is not configured correctly.',
      );
    }
    const expected = Buffer.from(challenge.codeHash, 'hex');
    const actual = Buffer.from(
      this.hashCode(challenge.id, challenge.userId, challenge.purpose, code),
      'hex',
    );
    if (
      expected.length !== actual.length ||
      !timingSafeEqual(expected, actual)
    ) {
      await this.prisma.adminAuthChallenge.updateMany({
        where: {
          id: challenge.id,
          consumedAt: null,
          attempts: { lt: MAX_CHALLENGE_ATTEMPTS },
        },
        data: { attempts: { increment: 1 } },
      });
      throw new BadRequestException('The verification code is incorrect.');
    }
  }

  private async verifyChallengeCode(
    challenge: Awaited<ReturnType<AdminAuthService['loadChallenge']>>,
    code: string,
  ) {
    if (!/^\d{6}$/.test(code)) {
      throw new BadRequestException('Enter a valid six-digit code.');
    }
    if (!this.isOtpTurnedOn()) {
      return;
    }
    if (
      challenge.verificationProvider ===
      AdminAuthVerificationProvider.DEV_BYPASS
    ) {
      throw new BadRequestException(
        'This local bypass challenge has expired. Request a new code.',
      );
    }
    if (
      challenge.verificationProvider ===
      AdminAuthVerificationProvider.TWILIO_VERIFY
    ) {
      const approved = await this.checkTwilioVerification(
        challenge.email,
        code,
      );
      if (!approved) {
        await this.incrementChallengeAttempts(challenge.id);
        throw new BadRequestException('The verification code is incorrect.');
      }
      return;
    }
    await this.assertCode(challenge, code);
  }

  private async incrementChallengeAttempts(challengeId: string) {
    await this.prisma.adminAuthChallenge.updateMany({
      where: {
        id: challengeId,
        consumedAt: null,
        attempts: { lt: MAX_CHALLENGE_ATTEMPTS },
      },
      data: { attempts: { increment: 1 } },
    });
  }

  private resolveVerificationProvider() {
    if (this.getTwilioConfiguration()) {
      return AdminAuthVerificationProvider.TWILIO_VERIFY;
    }
    if (
      process.env.RESEND_API_KEY?.trim() &&
      process.env.EMAIL_FROM?.trim()
    ) {
      return AdminAuthVerificationProvider.RESEND;
    }
    throw new ServiceUnavailableException(
      'Admin verification delivery is not configured. Set TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_VERIFY_SERVICE_SID.',
    );
  }

  private isOtpTurnedOn() {
    const setting = process.env.OTP_TURN_ON?.trim().toLowerCase();
    if (!setting || setting === 'true') {
      return true;
    }
    if (setting !== 'false') {
      throw new Error('OTP_TURN_ON must be set to true or false.');
    }

    const host = process.env.HOST?.trim().toLowerCase();
    if (
      process.env.NODE_ENV !== 'development' ||
      !['127.0.0.1', 'localhost', '::1'].includes(host ?? '')
    ) {
      throw new Error(
        'OTP_TURN_ON=false is allowed only in development when HOST is loopback.',
      );
    }
    return false;
  }

  private getTwilioConfiguration() {
    const accountSid = process.env.TWILIO_ACCOUNT_SID?.trim();
    const authToken = process.env.TWILIO_AUTH_TOKEN?.trim();
    const serviceSid = process.env.TWILIO_VERIFY_SERVICE_SID?.trim();
    const configuredCount = [accountSid, authToken, serviceSid].filter(
      Boolean,
    ).length;

    if (configuredCount === 0) {
      return null;
    }
    if (configuredCount !== 3) {
      throw new ServiceUnavailableException(
        'Twilio Verify is incompletely configured. Set TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_VERIFY_SERVICE_SID.',
      );
    }
    if (!accountSid || !authToken || !serviceSid) {
      throw new ServiceUnavailableException(
        'Twilio Verify is incompletely configured. Set TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_VERIFY_SERVICE_SID.',
      );
    }
    return { accountSid, authToken, serviceSid };
  }

  private async deliverChallenge(
    email: string,
    purpose: AdminAuthChallengePurpose,
    provider: AdminAuthVerificationProvider,
    code: string | null,
  ) {
    if (
      provider === AdminAuthVerificationProvider.DEV_BYPASS &&
      !this.isOtpTurnedOn()
    ) {
      return;
    }
    if (provider === AdminAuthVerificationProvider.DEV_BYPASS) {
      throw new ServiceUnavailableException(
        'A local OTP bypass challenge cannot be sent with OTP enabled.',
      );
    }
    if (provider === AdminAuthVerificationProvider.TWILIO_VERIFY) {
      await this.startTwilioVerification(email);
      return;
    }
    if (!code) {
      throw new ServiceUnavailableException(
        'The email verification code is unavailable.',
      );
    }
    await this.sendResendCodeEmail(email, code, purpose);
  }

  private async startTwilioVerification(email: string) {
    const config = this.getTwilioConfiguration();
    if (!config) {
      throw new ServiceUnavailableException(
        'Twilio Verify is not configured. Set TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_VERIFY_SERVICE_SID.',
      );
    }

    let response: Response;
    try {
      response = await fetch(
        `https://verify.twilio.com/v2/Services/${encodeURIComponent(config.serviceSid)}/Verifications`,
        {
          method: 'POST',
          signal: AbortSignal.timeout(12000),
          headers: {
            Authorization: `Basic ${Buffer.from(`${config.accountSid}:${config.authToken}`).toString('base64')}`,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: new URLSearchParams({ To: email, Channel: 'email' }),
        },
      );
    } catch (error) {
      throw new ServiceUnavailableException(
        'Twilio Verify is temporarily unavailable.',
        { cause: error },
      );
    }
    if (!response.ok) {
      if (response.status === 429) {
        throw new HttpException(
          'Twilio Verify rate limit reached. Try again later.',
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
      throw new ServiceUnavailableException(
        `Twilio Verify returned ${response.status} while sending a code.`,
      );
    }
  }

  private async checkTwilioVerification(email: string, code: string) {
    const config = this.getTwilioConfiguration();
    if (!config) {
      throw new ServiceUnavailableException(
        'Twilio Verify is not configured. Set TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_VERIFY_SERVICE_SID.',
      );
    }

    let response: Response;
    try {
      response = await fetch(
        `https://verify.twilio.com/v2/Services/${encodeURIComponent(config.serviceSid)}/VerificationCheck`,
        {
          method: 'POST',
          signal: AbortSignal.timeout(12000),
          headers: {
            Authorization: `Basic ${Buffer.from(`${config.accountSid}:${config.authToken}`).toString('base64')}`,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: new URLSearchParams({ To: email, Code: code }),
        },
      );
    } catch (error) {
      throw new ServiceUnavailableException(
        'Twilio Verify is temporarily unavailable.',
        { cause: error },
      );
    }

    if (response.status === 404) {
      return false;
    }
    if (response.status === 429) {
      throw new HttpException(
        'Twilio Verify rate limit reached. Try again later.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    if (!response.ok) {
      throw new ServiceUnavailableException(
        `Twilio Verify returned ${response.status} while checking a code.`,
      );
    }

    let result: { status?: string };
    try {
      result = (await response.json()) as { status?: string };
    } catch (error) {
      throw new ServiceUnavailableException(
        'Twilio Verify returned an unreadable verification response.',
        { cause: error },
      );
    }
    return result.status === 'approved';
  }

  private async sendResendCodeEmail(
    email: string,
    code: string,
    purpose: AdminAuthChallengePurpose,
  ) {
    const apiKey = process.env.RESEND_API_KEY?.trim();
    const from = process.env.EMAIL_FROM?.trim();
    if (!apiKey || !from) {
      throw new ServiceUnavailableException(
        'Admin email delivery is not configured. Set RESEND_API_KEY and EMAIL_FROM.',
      );
    }

    const isLogin = purpose === AdminAuthChallengePurpose.ADMIN_LOGIN;
    const action = isLogin ? 'sign-in' : 'password reset';
    let response: Response;
    try {
      response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        signal: AbortSignal.timeout(12000),
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from,
          to: [email],
          subject: `Your Whazzonline Admin Console ${action} code`,
          text: `Your ${action} verification code is ${code}. It expires in 10 minutes.`,
          html: `<p>Your ${action} verification code is <strong>${code}</strong>.</p><p>It expires in 10 minutes. If you did not request this code, you can ignore this email.</p>`,
        }),
      });
    } catch (error) {
      throw new ServiceUnavailableException(
        'Admin email delivery is temporarily unavailable.',
        { cause: error },
      );
    }

    if (!response.ok) {
      throw new ServiceUnavailableException(
        `Admin email provider returned ${response.status}.`,
      );
    }
  }

  private generateCode() {
    return randomInt(0, 1_000_000).toString().padStart(6, '0');
  }

  private hashCode(
    challengeId: string,
    userId: string,
    purpose: AdminAuthChallengePurpose,
    code: string,
  ) {
    const secret = process.env.JWT_SECRET;
    if (!secret) {
      throw new ServiceUnavailableException(
        'Admin authentication is not configured.',
      );
    }
    return createHmac('sha256', secret)
      .update(`${challengeId}:${userId}:${purpose}:${code}`)
      .digest('hex');
  }

  private maskEmail(email: string) {
    const [localPart, domain] = email.split('@');
    return localPart && domain ? `${localPart[0]}***@${domain}` : 'your email';
  }

  private toAdminUser(user: {
    id: string;
    email: string | null;
    role: string;
    firstName?: string | null;
    lastName?: string | null;
  }) {
    return {
      id: user.id,
      email: user.email,
      role: user.role,
      firstName: user.firstName,
      lastName: user.lastName,
    };
  }
}
