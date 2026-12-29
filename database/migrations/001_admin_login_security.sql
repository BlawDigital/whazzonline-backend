ALTER TYPE "EmailOtpPurpose" ADD VALUE IF NOT EXISTS 'ADMIN_LOGIN';

CREATE TABLE IF NOT EXISTS "AdminLoginSession" (
  "id" TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastActivityAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "ipAddress" TEXT,
  "userAgent" TEXT,
  "revokedAt" TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS "AdminLoginSession_userId_createdAt_idx"
  ON "AdminLoginSession" ("userId", "createdAt" DESC);

CREATE INDEX IF NOT EXISTS "AdminLoginSession_lastActivityAt_revokedAt_idx"
  ON "AdminLoginSession" ("lastActivityAt", "revokedAt");
