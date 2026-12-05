-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "ScrapingSourceType" ADD VALUE 'G2';
ALTER TYPE "ScrapingSourceType" ADD VALUE 'HASHNODE';

-- DropIndex
DROP INDEX "research_job_questionHash_key";

-- AlterTable
ALTER TABLE "research_job" ADD COLUMN     "constraints" JSONB,
ADD COLUMN     "phaseState" JSONB,
ADD COLUMN     "requestKey" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "research_job_requestKey_key" ON "research_job"("requestKey");
