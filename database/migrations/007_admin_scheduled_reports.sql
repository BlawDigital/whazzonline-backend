CREATE TYPE "AdminReportScheduleType" AS ENUM ('DAILY', 'WEEKLY');

CREATE TABLE "AdminReportSettings" (
  "id" INTEGER PRIMARY KEY DEFAULT 1 CHECK ("id" = 1),
  "recipients" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "updatedByUserId" TEXT,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE "AdminReportDelivery" (
  "id" TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "scheduleType" "AdminReportScheduleType" NOT NULL,
  "periodKey" TEXT NOT NULL,
  "recipients" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "lastAttemptAt" TIMESTAMPTZ,
  "sentAt" TIMESTAMPTZ,
  "lastError" TEXT,
  "providerId" TEXT,
  "reportData" TEXT,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AdminReportDelivery_scheduleType_periodKey_key"
    UNIQUE ("scheduleType", "periodKey")
);
CREATE INDEX "AdminReportDelivery_status_lastAttemptAt_idx"
  ON "AdminReportDelivery" ("status", "lastAttemptAt");
