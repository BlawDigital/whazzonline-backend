import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import type { OtpProvider } from './otp.provider';
import twilio from 'twilio';
@Injectable()
export class TwilioSmsOtpProvider implements OtpProvider {
    private readonly client: ReturnType<typeof twilio>;


    constructor(accountSid: string, authToken: string, private readonly servicesSid: string,) {
        this.client = twilio(accountSid, authToken);
    }
    async sendOtp(phone: string): Promise<{ pinId: string; }> {

        try {
            await this.client.verify.v2.services(this.servicesSid).verifications.create({ to: phone, channel: 'sms', });

            //twilio identifies verificatio by the destination number
            return { pinId: phone };
        } catch (error: unknown) {
            const details = typeof error === 'object' && error !== null

                ? (error as {
                    code?: unknown;
                    status?: unknown;
                    message?: unknown;
                })
                : {};
            console.error('[Twilio verify] SMS send failed:', {
                code: details.code,
                status: details.status,
                message: details.message,
            });

            throw new ServiceUnavailableException('We could not send the verificatio SMS. Please try again later.',);
        }
    }

    async verifyOtp(pinId: string, code: string): Promise<boolean> {

        try {
            const result = await this.client.verify.v2.services(this.servicesSid).verificationChecks.create({
                to: pinId,
                code,
            });
            return result.status === 'approved';
        } catch (error: unknown) {
            const errorCode = typeof error === 'object' && error !== null && 'code' in error ? (error as { code?: unknown }).code : undefined;
            if (errorCode == 20404 || errorCode === 60431 || errorCode === 60202) {
                return false;
            }
            console.error('[Twilio Verify] SMS verificaion failed:', {
                code: errorCode,
            });
            throw new ServiceUnavailableException('SMS verification is temporarily unavailable. Please try again.',);
        }
    }
}