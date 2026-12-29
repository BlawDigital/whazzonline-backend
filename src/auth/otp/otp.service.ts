import { randomBytes } from 'node:crypto';
import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { EmailOtpPurpose, PhoneOtpPurpose } from 'generated/prisma/enums';
import { PrismaService } from 'prisma/prisma.service';
import * as bcrypt from 'bcrypt';
import { OTP_PROVIDER, type OtpProvider } from './otp.provider';
import {
  EMAIL_OTP_PROVIDER,
  type EmailOtpProvider,
} from './email-otp.provider';
import { normalizePhone } from '../phone/normalize-phone';

@Injectable()
export class OtpService {
  private readonly PHONE_OTP_EXPIRY_MINUTES = 2;
  private readonly EMAIL_OTP_EXPIRY_MINUTES = 10;
  private readonly MAX_ATTEMPTS = 5;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(OTP_PROVIDER) private readonly otpProvider: OtpProvider,
    @Inject(EMAIL_OTP_PROVIDER)
    private readonly emailOtpProvider: EmailOtpProvider,
  ) { }

  async sendPhoneOtp(phone: string, purpose: PhoneOtpPurpose = 'REGISTRATION') {
    const normalizedPhone = normalizePhone(phone);

    const existingOtp = await this.prisma.phoneOtp.findFirst({
      where: {
        phone: normalizedPhone,
        verified: false,
        purpose,
        expiresAt: {
          gt: new Date(),
        },
      },
      orderBy: {
        createdAt: 'desc',
      },
    });

    if (existingOtp) {
      throw new BadRequestException(
        'A verification code has already been sent. Please wait before requesting another.',
      );
    }
    const { pinId } = await this.otpProvider.sendOtp(normalizedPhone);
    const expiresAt = new Date(
      Date.now() + this.PHONE_OTP_EXPIRY_MINUTES * 60 * 1000,
    );

    await this.prisma.phoneOtp.create({
      data: {
        phone: normalizedPhone,
        pinId,
        expiresAt,
        attempts: 0,
        verified: false,
        purpose,
      },
    });
    return {
      message: 'Verification code sent.',
      expiresIn: this.PHONE_OTP_EXPIRY_MINUTES * 60,
    };
  }

  async verifyPhoneOtp(
    phone: string,
    code: string,
    purpose: PhoneOtpPurpose = 'REGISTRATION',
  ) {
    const normalizedPhone = normalizePhone(phone);

    const otpRecord = await this.prisma.phoneOtp.findFirst({
      where: {
        phone: normalizedPhone,
        verified: false,
        purpose,
      },
      orderBy: {
        createdAt: 'desc',
      },
    });
    if (!otpRecord) {
      throw new BadRequestException('No verification code found.');
    }

    if (otpRecord.expiresAt < new Date()) {
      throw new BadRequestException(
        'Verification code has expired. Please request a new code.',
      );
    }
    if (otpRecord.attempts >= this.MAX_ATTEMPTS) {
      throw new BadRequestException(
        'Too many incorrect attempts. Please request a new code.',
      );
    }
    if (!otpRecord.pinId) {
      throw new BadRequestException(
        'This verification code is invalid. Please request a new code',
      );
    }
    const isValid = await this.otpProvider.verifyOtp(otpRecord.pinId, code);

    if (!isValid) {
      await this.prisma.phoneOtp.update({
        where: {
          id: otpRecord.id,
        },
        data: {
          attempts: {
            increment: 1,
          },
        },
      });
      throw new BadRequestException('The verification code is incorrect.');
    }

    await this.prisma.phoneOtp.update({
      where: {
        id: otpRecord.id,
      },
      data: {
        verified: true,
        ...(purpose === 'PASSWORD_RESET'
          ? { codeHash: await bcrypt.hash(code, 10) }
          : {}),
      },
    });

    return {
      message: 'Phone number verified successfully.',
      verified: true,
    };
  }

  async consumeVerifiedPhoneReset(phone: string, code: string) {
    const record = await this.prisma.phoneOtp.findFirst({
      where: {
        phone: normalizePhone(phone),
        purpose: 'PASSWORD_RESET',
        verified: true,
        consumedAt: null,
        expiresAt: { gt: new Date() },
      },
      orderBy: { createdAt: 'desc' },
    });
    if (
      !record ||
      record.attempts >= this.MAX_ATTEMPTS ||
      !record.codeHash ||
      !(await bcrypt.compare(code, record.codeHash))
    ) {
      if (record)
        await this.prisma.phoneOtp.update({
          where: { id: record.id },
          data: { attempts: { increment: 1 } },
        });
      throw new BadRequestException(
        'Verify a valid reset code before updating your password.',
      );
    }
    const consumed = await this.prisma.phoneOtp.updateMany({
      where: {
        id: record.id,
        consumedAt: null,
        expiresAt: { gt: new Date() },
        attempts: { lt: this.MAX_ATTEMPTS },
      },
      data: { consumedAt: new Date() },
    });
    if (consumed.count !== 1)
      throw new BadRequestException(
        'This reset code has expired or has already been used.',
      );
  }

  async consumeVerifiedPhoneRegistrationOtp(phone: string) {
    const consumed = await this.prisma.phoneOtp.updateMany({
      where: {
        phone: normalizePhone(phone),
        purpose: 'REGISTRATION',
        verified: true,
        consumedAt: null,
        expiresAt: { gt: new Date() },
        attempts: { lt: this.MAX_ATTEMPTS },
      },
      data: { consumedAt: new Date() },
    });

    if (consumed.count !== 1) {
      throw new BadRequestException(
        'Verify your phone number before creating your account.',
      );
    }
  }

  async sendEmailOtp(email: string, purpose: EmailOtpPurpose, userId?: string) {
    const normalizedEmail = email.trim().toLowerCase();


    const existingOtp = await this.prisma.emailOtp.findFirst({
      where: {
        email: normalizedEmail,
        purpose,
        ...(userId ? { userId } : {}),
        verified: false,
        consumedAt: null,
        expiresAt: { gt: new Date() },
      },
      orderBy: { createdAt: 'desc' },
    });

    if (existingOtp) {
      return {
        message: 'A verification code has already been sent.',
        expiresIn: Math.max(0, Math.ceil((existingOtp.expiresAt.getTime() - Date.now()) / 1000),),
      };
    }

    // Twilio generates the actual verification code.
    // This random value only satisfies the existing required database column.
    const codeHash = await bcrypt.hash(randomBytes(32).toString('hex'), 10);

    const expiresAt = new Date(
      Date.now() + this.EMAIL_OTP_EXPIRY_MINUTES * 60 * 1000,
    );

    const otpRecord = await this.prisma.emailOtp.create({
      data: {
        codeHash,
        email: normalizedEmail,
        expiresAt,
        purpose,
        userId,
      },
    });

    try {
      await this.emailOtpProvider.sendOtp(normalizedEmail);
    } catch (error) {
      // Expire the record so a failed delivery does not block another request.
      await this.prisma.emailOtp.update({
        where: { id: otpRecord.id },
        data: { expiresAt: new Date() },
      });

      throw error;
    }

    return {
      message: 'Verification code sent.',
      expiresIn: this.EMAIL_OTP_EXPIRY_MINUTES * 60,
    };
  }

  async verifyEmailOtp(
    email: string,
    code: string,
    purpose: EmailOtpPurpose,
    userId?: string,
  ) {
    const normalizedEmail = email.trim().toLowerCase();

    const otpRecord = await this.prisma.emailOtp.findFirst({
      where: {
        email: normalizedEmail,
        purpose,
        ...(userId ? { userId } : {}),
        verified: false,
        consumedAt: null,
      },
      orderBy: { createdAt: 'desc' },
    });

    if (!otpRecord) {
      throw new BadRequestException('No verification code found.');
    }

    if (otpRecord.expiresAt < new Date()) {
      throw new BadRequestException(
        'Verification code has expired. Please request a new code.',
      );
    }

    if (otpRecord.attempts >= this.MAX_ATTEMPTS) {
      throw new BadRequestException(
        'Too many incorrect attempts. Please request a new code.',
      );
    }

    const isValid = await this.emailOtpProvider.verifyOtp(
      normalizedEmail,
      code,
    );

    if (!isValid) {
      await this.prisma.emailOtp.update({
        where: { id: otpRecord.id },
        data: { attempts: { increment: 1 } },
      });

      throw new BadRequestException('The verification code is incorrect.');
    }

    const updated = await this.prisma.emailOtp.updateMany({
      where: {
        id: otpRecord.id,
        verified: false,
        consumedAt: null,
        expiresAt: { gt: new Date() },
        attempts: { lt: this.MAX_ATTEMPTS },
      },
      data: { verified: true },
    });

    if (updated.count !== 1) {
      throw new BadRequestException(
        'This verification code has expired or has already been used.',
      );
    }

    return otpRecord.id;
  }

  async consumeVerifiedEmailRegistrationOtp(email: string) {
    await this.consumeVerifiedEmailOtpRecord(email, 'REGISTRATION');
  }

  async consumeVerifiedEmailOtp(email: string, _code: string, purpose: EmailOtpPurpose, userId?: string,) {
    await this.consumeVerifiedEmailOtpRecord(email, purpose, userId);
  }

  private async consumeVerifiedEmailOtpRecord(
    email: string,
    purpose: EmailOtpPurpose,
    userId?: string,
  ) {
    const normalizedEmail = email.trim().toLowerCase();

    const otpRecord = await this.prisma.emailOtp.findFirst({
      where: {
        email: normalizedEmail,
        purpose,
        ...(userId ? { userId } : {}),
        verified: true,
        consumedAt: null,
        expiresAt: { gt: new Date() },
      },
      orderBy: { createdAt: 'desc' },
    });

    if (!otpRecord || otpRecord.attempts >= this.MAX_ATTEMPTS) {
      throw new BadRequestException(
        'Verify a valid code before continuing.',
      );
    }

    const consumed = await this.prisma.emailOtp.updateMany({
      where: {
        id: otpRecord.id,
        verified: true,
        consumedAt: null,
        expiresAt: { gt: new Date() },
        attempts: { lt: this.MAX_ATTEMPTS },
      },
      data: { consumedAt: new Date() },
    });

    if (consumed.count !== 1) {
      throw new BadRequestException(
        'This verification code has expired or has already been used.',
      );
    }
  }

}
