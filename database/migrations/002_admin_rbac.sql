CREATE TYPE "AdminAccessRole" AS ENUM (
  'SUPER_ADMIN',
  'OPERATIONS',
  'MODERATION',
  'FINANCE',
  'SUPPORT_ADMIN',
  'READ_ONLY_VIEWER'
);

CREATE TABLE "AdminRoleAssignment" (
  "userId" TEXT PRIMARY KEY REFERENCES "User"("id") ON DELETE RESTRICT,
  "role" "AdminAccessRole" NOT NULL,
  "assignedByUserId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "AdminRoleAssignment_role_createdAt_idx"
  ON "AdminRoleAssignment" ("role", "createdAt");

CREATE TABLE "AdminInvitation" (
  "id" TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "email" TEXT NOT NULL,
  "role" "AdminAccessRole" NOT NULL,
  "tokenHash" TEXT NOT NULL UNIQUE,
  "createdByUserId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expiresAt" TIMESTAMPTZ NOT NULL,
  "acceptedAt" TIMESTAMPTZ,
  "acceptedByUserId" TEXT REFERENCES "User"("id") ON DELETE SET NULL,
  "revokedAt" TIMESTAMPTZ
);
CREATE INDEX "AdminInvitation_email_createdAt_idx"
  ON "AdminInvitation" ("email", "createdAt");
CREATE INDEX "AdminInvitation_expiresAt_acceptedAt_revokedAt_idx"
  ON "AdminInvitation" ("expiresAt", "acceptedAt", "revokedAt");
