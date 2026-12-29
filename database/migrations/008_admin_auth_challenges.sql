DO $$
BEGIN
  CREATE TYPE "AdminAuthChallengePurpose" AS ENUM (
    'ADMIN_LOGIN',
    'PASSWORD_RESET'
  );
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "AdminAuthChallenge" (
  "id" TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
  "email" TEXT NOT NULL,
  "purpose" "AdminAuthChallengePurpose" NOT NULL,
  "codeHash" TEXT NOT NULL,
  "expiresAt" TIMESTAMPTZ NOT NULL,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "verifiedAt" TIMESTAMPTZ,
  "consumedAt" TIMESTAMPTZ,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastSentAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "AdminAuthChallenge_userId_purpose_createdAt_idx"
  ON "AdminAuthChallenge" ("userId", "purpose", "createdAt" DESC);
CREATE INDEX IF NOT EXISTS "AdminAuthChallenge_expiresAt_consumedAt_idx"
  ON "AdminAuthChallenge" ("expiresAt", "consumedAt");
