CREATE TABLE IF NOT EXISTS "AdminUserStatus" (
  "targetUserId" TEXT PRIMARY KEY REFERENCES "User"("id") ON DELETE RESTRICT,
  "status" TEXT NOT NULL CHECK ("status" IN ('ACTIVE', 'SUSPENDED', 'CLOSED')),
  "reason" TEXT NOT NULL,
  "changedByUserId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS "AdminNote" (
  "id" TEXT PRIMARY KEY,
  "targetUserId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "authorUserId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "tag" TEXT NOT NULL CHECK ("tag" IN ('Support', 'Verification', 'Fraud Check', 'Follow-up', 'Payment Issue')),
  "content" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deletedAt" TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS "AdminNote_targetUserId_createdAt_idx"
  ON "AdminNote" ("targetUserId", "createdAt" DESC);

CREATE INDEX IF NOT EXISTS "AdminNote_authorUserId_createdAt_idx"
  ON "AdminNote" ("authorUserId", "createdAt" DESC);

CREATE TABLE IF NOT EXISTS "AdminAuditEvent" (
  "id" TEXT PRIMARY KEY,
  "actorUserId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "action" TEXT NOT NULL,
  "entityType" TEXT NOT NULL,
  "entityId" TEXT NOT NULL,
  "reason" TEXT,
  "beforeData" JSONB,
  "afterData" JSONB,
  "ipAddress" TEXT,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "AdminAuditEvent_entityType_entityId_createdAt_idx"
  ON "AdminAuditEvent" ("entityType", "entityId", "createdAt" DESC);

CREATE INDEX IF NOT EXISTS "AdminAuditEvent_actorUserId_createdAt_idx"
  ON "AdminAuditEvent" ("actorUserId", "createdAt" DESC);
