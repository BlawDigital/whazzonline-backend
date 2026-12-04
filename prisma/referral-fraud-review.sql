BEGIN;

ALTER TABLE "Referral"
  ADD COLUMN IF NOT EXISTS "flaggedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "flagReason" TEXT,
  ADD COLUMN IF NOT EXISTS "reviewedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "reviewedByUserId" TEXT;

CREATE INDEX IF NOT EXISTS "Referral_flaggedAt_reviewedAt_idx"
  ON "Referral"("flaggedAt", "reviewedAt");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'Referral_reviewedByUserId_fkey'
      AND conrelid = '"Referral"'::regclass
  ) THEN
    ALTER TABLE "Referral"
      ADD CONSTRAINT "Referral_reviewedByUserId_fkey"
      FOREIGN KEY ("reviewedByUserId") REFERENCES "User"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

COMMIT;
