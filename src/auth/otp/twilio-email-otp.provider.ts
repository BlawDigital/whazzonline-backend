import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import twilio from 'twilio';
import type { EmailOtpProvider } from './email-otp.provider';


export class TwilioEmailOtpProvider implements EmailOtpProvider {
  private readonly client: ReturnType<typeof twilio>;

  constructor(
    accountSid: string,
    authToken: string,
    private readonly serviceSid: string,
  ) {
    this.client = twilio(accountSid, authToken);
  }

  async sendOtp(email: string): Promise<void> {
    try {
      await this.client.verify.v2
        .services(this.serviceSid)
        .verifications.create({
          to: email,
          channel: 'email',
        });
    } catch (error: unknown) {
      const details =
        typeof error === 'object' && error !== null
          ? (error as {
            code?: unknown;
            status?: unknown;
            message?: unknown;
          })
          : {};

      console.error('[Twilio Verify] Email send failed:', {
        code: details.code,
        status: details.status,
        message: details.message,
      });

      throw new ServiceUnavailableException(
        'We could not send the verification email. Please try again later.',
      );
    }
  }

  async verifyOtp(email: string, code: string): Promise<boolean> {
    try {
      const result = await this.client.verify.v2
        .services(this.serviceSid)
        .verificationChecks.create({
          to: email,
          code,
        });

      return result.status === 'approved';
    } catch (error: unknown) {
      const errorCode =
        typeof error === 'object' && error !== null && 'code' in error
          ? (error as { code?: unknown }).code
          : undefined;

      // Verification no longer exists, has expired,
      // or has reached Twilio's maximum check attempts.
      if (
        errorCode === 20404 ||
        errorCode === 60431 ||
        errorCode === 60202
      ) {
        return false;
      }

      throw new ServiceUnavailableException(
        'Email verification is temporarily unavailable. Please try again.',
      );
    }
  }
}