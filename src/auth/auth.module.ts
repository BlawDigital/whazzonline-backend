import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';

import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';

import { OtpService } from './otp/otp.service';
import { OTP_PROVIDER } from './otp/otp.provider';
import { TwilioSmsOtpProvider } from './otp/twilio-sms-otp.provider';
import { EMAIL_OTP_PROVIDER } from './otp/email-otp.provider';
import { TwilioEmailOtpProvider } from './otp/twilio-email-otp.provider';
import { AdminSessionGuard } from './guards/admin-session.guard';

@Module({
  imports: [
    ConfigModule,
    JwtModule.registerAsync({
      global: true,
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const secret = config.get<string>('JWT_SECRET')?.trim();

        if (!secret) {
          throw new Error(
            'JWT_SECRET is required. Configure it in the environment before starting the server.',
          );
        }

        if (secret.length < 32) {
          throw new Error('JWT_SECRET must contain at least 32 characters.');
        }

        return {
          secret,
          signOptions: { expiresIn: '7d' },
        };
      },
    }),
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    OtpService,
    AdminSessionGuard,

    {
      provide: EMAIL_OTP_PROVIDER,
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const accountSid = config
          .get<string>('TWILIO_ACCOUNT_SID')
          ?.trim();

        const authToken = config
          .get<string>('TWILIO_AUTH_TOKEN')
          ?.trim();

        const serviceSid = config
          .get<string>('TWILIO_VERIFY_SERVICE_SID')
          ?.trim();

        if (!accountSid || !authToken || !serviceSid) {
          throw new Error(
            'TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and TWILIO_VERIFY_SERVICE_SID are required for email OTP.',
          );
        }

        return new TwilioEmailOtpProvider(
          accountSid,
          authToken,
          serviceSid,
        );
      },
    },
    {
      provide: OTP_PROVIDER,
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const accountSid = config.get<string>('TWILIO_ACCOUNT_SID')?.trim();
        const authToken = config.get<string>('TWILIO_AUTH_TOKEN')?.trim();
        const serviceSid = config.get<string>('TWILIO_VERIFY_SERVICE_SID')?.trim();

        if (!accountSid || !authToken || !serviceSid) {
          throw new Error('TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN_ and TWILIO_VERIFY_SERVICE_SID are required for SMS OTP.',);
        }
        return new TwilioSmsOtpProvider(
          accountSid,
          authToken,
          serviceSid,
        );
      },
    },
  ],
  exports: [AuthService, OtpService],
})
export class AuthModule { }