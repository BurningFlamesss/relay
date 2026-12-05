-- CreateEnum
CREATE TYPE "ResearchFailureCode" AS ENUM ('NO_EVIDENCE', 'VALIDATION_FAILURE', 'BUDGET_EXHAUSTED', 'PROVIDER_UNAVAILABLE', 'CONFIGURATION_ERROR');

-- AlterTable
ALTER TABLE "research_job" ADD COLUMN     "failureCode" "ResearchFailureCode";

-- CreateIndex
CREATE INDEX "research_job_failureCode_idx" ON "research_job"("failureCode");
