CREATE TABLE IF NOT EXISTS "AdminSavedView" (
  "id" TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "name" TEXT NOT NULL,
  "entity" TEXT NOT NULL,
  "filters" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AdminSavedView_userId_name_key" UNIQUE ("userId", "name")
);

CREATE INDEX IF NOT EXISTS "AdminSavedView_userId_entity_createdAt_idx"
  ON "AdminSavedView" ("userId", "entity", "createdAt" DESC);
