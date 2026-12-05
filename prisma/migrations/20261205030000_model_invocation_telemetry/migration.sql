-- Additive telemetry for per-attempt inference accounting.
-- No column is dropped and no existing row is rewritten: rows recorded before this
-- migration keep their non-null token/latency values, and the new columns are null.

-- AlterTable
ALTER TABLE "model_invocation" ALTER COLUMN "promptTokens" DROP NOT NULL,
ALTER COLUMN "completionTokens" DROP NOT NULL,
ALTER COLUMN "totalTokens" DROP NOT NULL,
ALTER COLUMN "latencyMs" DROP NOT NULL,
ADD COLUMN "researchJobId" TEXT,
ADD COLUMN "phase" TEXT,
ADD COLUMN "logicalCallId" TEXT,
ADD COLUMN "attempt" INTEGER,
ADD COLUMN "usageKnown" BOOLEAN,
ADD COLUMN "costUsd" DECIMAL(14,8),
ADD COLUMN "costSource" TEXT,
ADD COLUMN "errorCode" TEXT,
ADD COLUMN "fallbackUsed" BOOLEAN;

-- CreateIndex
CREATE INDEX "model_invocation_researchJobId_idx" ON "model_invocation"("researchJobId");

-- CreateIndex
CREATE UNIQUE INDEX "model_invocation_logicalCallId_attempt_key" ON "model_invocation"("logicalCallId", "attempt");
