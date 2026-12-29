DO $$
BEGIN
  CREATE TYPE "AdminAuthVerificationProvider" AS ENUM (
    'RESEND',
    'TWILIO_VERIFY'
  );
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE "AdminAuthChallenge"
  ADD COLUMN IF NOT EXISTS "verificationProvider"
  "AdminAuthVerificationProvider" NOT NULL DEFAULT 'RESEND';

ALTER TABLE "AdminAuthChallenge"
  ALTER COLUMN "codeHash" DROP NOT NULL;
