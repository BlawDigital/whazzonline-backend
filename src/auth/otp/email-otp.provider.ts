export const EMAIL_OTP_PROVIDER = 'EMAIL_OTP_PROVIDER';

export interface EmailOtpProvider {
  sendOtp(email: string): Promise<void>;
  verifyOtp(email: string, code: string): Promise<boolean>;
}
