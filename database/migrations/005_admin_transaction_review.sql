CREATE TABLE IF NOT EXISTS "AdminTransactionReview" (
  "orderId" TEXT PRIMARY KEY REFERENCES "CommerceOrder"("id") ON DELETE RESTRICT,
  "reason" TEXT NOT NULL,
  "flaggedByUserId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "flaggedAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "resolvedAt" TIMESTAMPTZ,
  "resolvedByUserId" TEXT REFERENCES "User"("id") ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS "AdminTransactionReview_flaggedAt_idx"
  ON "AdminTransactionReview" ("flaggedAt" DESC);
