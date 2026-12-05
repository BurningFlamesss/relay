-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "AnalysisTier" AS ENUM ('LOW', 'MID', 'HIGH');

-- CreateEnum
CREATE TYPE "JobStatus" AS ENUM ('QUEUED', 'RUNNING', 'ITERATING', 'COMPLETED', 'FAILED', 'CANCELLED', 'REFUNDED');

-- CreateEnum
CREATE TYPE "PhaseStatus" AS ENUM ('PENDING', 'RUNNING', 'COMPLETED', 'FAILED', 'SKIPPED');

-- CreateEnum
CREATE TYPE "PhaseType" AS ENUM ('PREFLIGHT', 'QUERY_ARCHITECTURE', 'SIGNAL_SCRAPING', 'SIGNAL_PREPROCESSING', 'PROBLEM_CLUSTER_SYNTHESIS', 'ITERATION_GATE', 'OPPORTUNITY_QUALIFICATION', 'COMPETITIVE_DEEP_DIVE', 'MARKET_SIZING', 'SCORING', 'SYNTHESIS', 'REPORT_ASSEMBLY', 'DELIVERY', 'RESEARCH_PLANNING', 'RESEARCH_DISCOVERY', 'RESEARCH_CRAWLING', 'RESEARCH_EXTRACTION', 'RESEARCH_ANALYSIS', 'RESEARCH_SYNTHESIS', 'RESEARCH_CITATION');

-- CreateEnum
CREATE TYPE "ScrapingSourceType" AS ENUM ('REDDIT', 'HACKER_NEWS', 'CAPTERRA', 'TRUSTPILOT', 'GITHUB', 'GITHUB_ISSUES', 'STACK_OVERFLOW', 'DEV_TO', 'LINKEDIN_JOBS', 'PRODUCT_HUNT', 'APP_STORE');

-- CreateEnum
CREATE TYPE "SignalIntentLabel" AS ENUM ('COMPLAINT', 'WORKAROUND', 'DEMAND', 'COMPETITOR', 'FAILURE_POST', 'FEATURE_REQUEST');

-- CreateEnum
CREATE TYPE "AuthorType" AS ENUM ('DEVELOPER', 'BUSINESS_OWNER', 'CONSUMER', 'STUDENT', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "IdeaStatus" AS ENUM ('PENDING', 'APPROVED', 'HELD', 'DISCARDED');

-- CreateEnum
CREATE TYPE "CandidateStatus" AS ENUM ('ACTIVE', 'STASHED', 'PROMOTED', 'ELIMINATED');

-- CreateEnum
CREATE TYPE "CouponType" AS ENUM ('FIXED_CREDITS', 'PERCENT_DISCOUNT', 'FIXED_DISCOUNT');

-- CreateEnum
CREATE TYPE "CouponRedemptionType" AS ENUM ('DIRECT_REDEEM', 'CHECKOUT');

-- CreateEnum
CREATE TYPE "CouponStatus" AS ENUM ('ACTIVE', 'EXHAUSTED', 'EXPIRED', 'DISABLED');

-- CreateEnum
CREATE TYPE "PaymentStatus" AS ENUM ('CREATED', 'PENDING', 'REQUIRES_ACTION', 'SUCCEEDED', 'FAILED', 'CANCELLED', 'REFUNDED', 'PARTIALLY_REFUNDED');

-- CreateEnum
CREATE TYPE "CreditTransactionType" AS ENUM ('PURCHASE', 'COUPON', 'JOB_RESERVE', 'JOB_SPEND', 'JOB_RELEASE', 'JOB_REFUND', 'ADMIN_GRANT', 'PAYMENT_REFUND', 'ADJUSTMENT');

-- CreateEnum
CREATE TYPE "Currency" AS ENUM ('USD', 'NPR', 'EUR');

-- CreateEnum
CREATE TYPE "PaymentProvider" AS ENUM ('STRIPE', 'PAYPAL', 'ESEWA', 'MANUAL');

-- CreateEnum
CREATE TYPE "ResearchStatus" AS ENUM ('QUEUED', 'PLANNING', 'DISCOVERING', 'CRAWLING', 'EXTRACTING', 'ANALYZING', 'SYNTHESIZING', 'COMPLETED', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ResearchDepth" AS ENUM ('QUICK', 'STANDARD', 'DEEP');

-- CreateEnum
CREATE TYPE "SourceCategory" AS ENUM ('OFFICIAL', 'DOCUMENTATION', 'ACADEMIC', 'RESEARCH', 'NEWS', 'TECHNICAL', 'COMPANY', 'FINANCIAL', 'COMMUNITY');

-- CreateEnum
CREATE TYPE "SourceType" AS ENUM ('WEB', 'API', 'RSS', 'DOCUMENT', 'REPOSITORY');

-- CreateEnum
CREATE TYPE "DocumentStatus" AS ENUM ('PENDING', 'CRAWLING', 'COMPLETED', 'FAILED', 'SKIPPED');

-- CreateEnum
CREATE TYPE "EvidenceType" AS ENUM ('DIRECT_QUOTE', 'PARAPHRASE', 'STATISTICAL', 'CITATION', 'OPINION');

-- CreateTable
CREATE TABLE "users" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "emailVerified" BOOLEAN NOT NULL DEFAULT false,
    "image" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "session" (
    "id" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "token" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "userId" TEXT NOT NULL,

    CONSTRAINT "session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "account" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "accessToken" TEXT,
    "refreshToken" TEXT,
    "idToken" TEXT,
    "accessTokenExpiresAt" TIMESTAMP(3),
    "refreshTokenExpiresAt" TIMESTAMP(3),
    "scope" TEXT,
    "password" TEXT,
    "issuer" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "account_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "verification" (
    "id" TEXT NOT NULL,
    "identifier" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "verification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "credit_wallets" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "balance" INTEGER NOT NULL DEFAULT 0,
    "reserved" INTEGER NOT NULL DEFAULT 0,
    "lifetimeEarned" INTEGER NOT NULL DEFAULT 0,
    "lifetimeSpent" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "credit_wallets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "credit_transactions" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "type" "CreditTransactionType" NOT NULL,
    "amount" INTEGER NOT NULL,
    "balanceAfter" INTEGER NOT NULL,
    "reservedAfter" INTEGER NOT NULL,
    "description" TEXT,
    "referenceId" TEXT,
    "source" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "credit_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "credit_packs" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "creditAmount" INTEGER NOT NULL,
    "price" INTEGER NOT NULL,
    "currency" "Currency" NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "credit_packs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payments" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "provider" "PaymentProvider" NOT NULL,
    "status" "PaymentStatus" NOT NULL DEFAULT 'PENDING',
    "providerTransactionId" TEXT,
    "orderId" INTEGER NOT NULL,
    "creditPackId" TEXT NOT NULL,
    "currency" "Currency" NOT NULL,
    "subTotal" INTEGER NOT NULL,
    "discount" INTEGER NOT NULL DEFAULT 0,
    "total" INTEGER NOT NULL,
    "creditsGranted" INTEGER NOT NULL,
    "couponUsageId" TEXT,
    "metadata" JSONB,
    "paidAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "coupons" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "type" "CouponType" NOT NULL,
    "redemptionType" "CouponRedemptionType" NOT NULL,
    "status" "CouponStatus" NOT NULL DEFAULT 'ACTIVE',
    "creditAmount" INTEGER,
    "percentDiscount" INTEGER,
    "fixedDiscount" INTEGER,
    "maxUses" INTEGER,
    "usedCount" INTEGER NOT NULL DEFAULT 0,
    "perUserLimit" INTEGER NOT NULL DEFAULT 1,
    "minimumPurchaseAmount" INTEGER,
    "startsAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "applicationCreditPackIds" TEXT[],
    "metadata" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "coupons_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "coupon_usages" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "couponId" TEXT NOT NULL,
    "discountApplied" INTEGER,
    "creditsGranted" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "coupon_usages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "topic_cache" (
    "id" TEXT NOT NULL,
    "topicHash" TEXT NOT NULL,
    "topicNormalised" TEXT NOT NULL,
    "lastAnalysedAt" TIMESTAMP(3) NOT NULL,
    "cacheExpiresAt" TIMESTAMP(3) NOT NULL,
    "representativeJobId" TEXT NOT NULL,
    "hitCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "topic_cache_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "analysis_job" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "topic" TEXT NOT NULL,
    "topicHash" TEXT NOT NULL,
    "filters" JSONB,
    "tier" "AnalysisTier" NOT NULL,
    "maxIterations" INTEGER NOT NULL DEFAULT 1,
    "fromCandidateId" TEXT,
    "servedFromCacheId" TEXT,
    "creditsReserved" INTEGER NOT NULL,
    "creditsFinalCost" INTEGER NOT NULL DEFAULT 0,
    "creditsRefunded" INTEGER NOT NULL DEFAULT 0,
    "status" "JobStatus" NOT NULL DEFAULT 'QUEUED',
    "currentPhase" "PhaseType" NOT NULL DEFAULT 'PREFLIGHT',
    "iterationsDone" INTEGER NOT NULL DEFAULT 0,
    "bullJobId" TEXT,
    "isRerun" BOOLEAN NOT NULL DEFAULT false,
    "parentJobId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "analysis_job_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "job_phase" (
    "id" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "phase" "PhaseType" NOT NULL,
    "status" "PhaseStatus" NOT NULL DEFAULT 'PENDING',
    "input" JSONB,
    "output" JSONB,
    "summary" JSONB,
    "errorMessage" TEXT,
    "errorStack" TEXT,
    "retryCount" INTEGER NOT NULL DEFAULT 0,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "job_phase_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "scrape_job" (
    "id" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "source" "ScrapingSourceType" NOT NULL,
    "queries" TEXT[],
    "status" "PhaseStatus" NOT NULL DEFAULT 'PENDING',
    "signalCount" INTEGER NOT NULL DEFAULT 0,
    "bullJobId" TEXT,
    "errorMessage" TEXT,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "scrape_job_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "signal" (
    "id" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "source" "ScrapingSourceType" NOT NULL,
    "url" TEXT NOT NULL,
    "urlHash" TEXT NOT NULL,
    "title" TEXT,
    "quote" TEXT NOT NULL,
    "authorHandle" TEXT,
    "authorType" "AuthorType" NOT NULL DEFAULT 'UNKNOWN',
    "publishedAt" TIMESTAMP(3),
    "intentLabel" "SignalIntentLabel",
    "intensityScore" DOUBLE PRECISION,
    "isDemandSignal" BOOLEAN NOT NULL DEFAULT false,
    "clusterId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "signal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "signal_cluster" (
    "id" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "frequency" INTEGER NOT NULL,
    "intensityScore" DOUBLE PRECISION NOT NULL,
    "demandSignalCount" INTEGER NOT NULL DEFAULT 0,
    "personaSketches" JSONB NOT NULL,
    "failedWorkarounds" JSONB NOT NULL,
    "evidenceChain" JSONB NOT NULL,
    "compositeScore" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "signal_cluster_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "idea_candidate" (
    "id" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "userId" TEXT,
    "stashedByUserId" TEXT,
    "stashedAt" TIMESTAMP(3),
    "clusterId" TEXT,
    "problemLabel" TEXT NOT NULL,
    "problemSummary" TEXT NOT NULL,
    "targetPersona" TEXT,
    "competitorMap" JSONB,
    "featureGaps" JSONB,
    "deadCompetitors" JSONB,
    "communitySize" JSONB,
    "jobPostingVolume" INTEGER,
    "fundingSignals" JSONB,
    "trendDirection" TEXT,
    "whyNow" TEXT,
    "problemScore" DOUBLE PRECISION,
    "competitionScore" DOUBLE PRECISION,
    "marketScore" DOUBLE PRECISION,
    "timingScore" DOUBLE PRECISION,
    "compositeScore" DOUBLE PRECISION,
    "scoringBreakdown" JSONB,
    "status" "CandidateStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "idea_candidate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "idea" (
    "id" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "problemStatement" TEXT NOT NULL,
    "targetPersona" TEXT NOT NULL,
    "solutionHypothesis" TEXT NOT NULL,
    "mvpScope" TEXT NOT NULL,
    "differentiationAngle" TEXT NOT NULL,
    "goToMarketChannel" TEXT NOT NULL,
    "riskFactors" JSONB NOT NULL,
    "confidenceLevels" JSONB NOT NULL,
    "compositeScore" DOUBLE PRECISION NOT NULL,
    "scoringBreakdown" JSONB NOT NULL,
    "signalTimelineChart" JSONB,
    "competitorLandscape" JSONB,
    "browsableSignals" JSONB,
    "status" "IdeaStatus" NOT NULL DEFAULT 'PENDING',
    "userFeedback" TEXT,
    "actionAt" TIMESTAMP(3),
    "approvedDomain" TEXT,
    "approvedAt" TIMESTAMP(3),
    "isResuable" BOOLEAN NOT NULL DEFAULT false,
    "reusableContext" JSONB,
    "reusableAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "idea_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "approved_domain_exclusion" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "ideaId" TEXT NOT NULL,
    "domainLabel" TEXT NOT NULL,
    "domainHash" TEXT NOT NULL,
    "excludeSince" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "approved_domain_exclusion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reusable_idea_context" (
    "id" TEXT NOT NULL,
    "ideaId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "topicTags" TEXT[],
    "topicHash" TEXT NOT NULL,
    "problemLabel" TEXT NOT NULL,
    "whyDiscarded" TEXT,
    "userFeedback" TEXT,
    "qualitySignal" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reusable_idea_context_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "link" TEXT,
    "read" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "research_job" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "question" TEXT NOT NULL,
    "questionHash" TEXT NOT NULL,
    "depth" "ResearchDepth" NOT NULL DEFAULT 'STANDARD',
    "maxIterations" INTEGER NOT NULL DEFAULT 3,
    "maxSources" INTEGER NOT NULL DEFAULT 30,
    "maxPages" INTEGER NOT NULL DEFAULT 100,
    "status" "ResearchStatus" NOT NULL DEFAULT 'QUEUED',
    "currentStage" TEXT,
    "plan" JSONB,
    "iterationsDone" INTEGER NOT NULL DEFAULT 0,
    "creditsUsed" INTEGER NOT NULL DEFAULT 0,
    "errorMessage" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "research_job_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "research_source" (
    "id" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "domain" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "category" "SourceCategory" NOT NULL,
    "priority" INTEGER NOT NULL DEFAULT 5,
    "sourceType" "SourceType" NOT NULL DEFAULT 'WEB',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "crawlPolicy" JSONB,
    "crawlStatus" "DocumentStatus" NOT NULL DEFAULT 'PENDING',
    "crawlError" TEXT,
    "crawledAt" TIMESTAMP(3),
    "pagesCrawled" INTEGER NOT NULL DEFAULT 0,
    "relevanceScore" DOUBLE PRECISION,
    "authorityScore" DOUBLE PRECISION,
    "freshnessScore" DOUBLE PRECISION,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "research_source_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "research_document" (
    "id" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "sourceId" TEXT,
    "url" TEXT NOT NULL,
    "canonicalUrl" TEXT,
    "title" TEXT,
    "description" TEXT,
    "author" TEXT,
    "publishedAt" TIMESTAMP(3),
    "crawledAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "domain" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "markdown" TEXT,
    "headings" TEXT[],
    "language" TEXT,
    "wordCount" INTEGER NOT NULL DEFAULT 0,
    "contentHash" TEXT NOT NULL,
    "metadata" JSONB,
    "status" "DocumentStatus" NOT NULL DEFAULT 'PENDING',
    "errorMessage" TEXT,

    CONSTRAINT "research_document_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "evidence" (
    "id" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "claim" TEXT NOT NULL,
    "supportingText" TEXT NOT NULL,
    "evidenceType" "EvidenceType" NOT NULL DEFAULT 'DIRECT_QUOTE',
    "relevance" DOUBLE PRECISION NOT NULL DEFAULT 0.5,
    "confidence" DOUBLE PRECISION NOT NULL DEFAULT 0.5,
    "location" TEXT,
    "startOffset" INTEGER,
    "endOffset" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "evidence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "citation" (
    "id" TEXT NOT NULL,
    "evidenceId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "title" TEXT,
    "domain" TEXT NOT NULL,
    "publishedAt" TIMESTAMP(3),
    "snippet" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "citation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "research_finding" (
    "id" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "claim" TEXT NOT NULL,
    "explanation" TEXT NOT NULL,
    "evidenceIds" TEXT[],
    "confidence" TEXT NOT NULL DEFAULT 'medium',
    "category" TEXT,
    "order" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "research_finding_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "research_report" (
    "id" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "executiveSummary" TEXT NOT NULL,
    "keyFindings" JSONB NOT NULL,
    "detailedAnalysis" JSONB NOT NULL,
    "disagreements" JSONB NOT NULL,
    "limitations" TEXT[],
    "conclusion" TEXT NOT NULL,
    "sources" JSONB NOT NULL,
    "wordCount" INTEGER NOT NULL DEFAULT 0,
    "readingTimeMinutes" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "research_report_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "model_invocation" (
    "id" TEXT NOT NULL,
    "jobId" TEXT,
    "model" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "task" TEXT NOT NULL,
    "promptTokens" INTEGER NOT NULL,
    "completionTokens" INTEGER NOT NULL,
    "totalTokens" INTEGER NOT NULL,
    "latencyMs" INTEGER NOT NULL,
    "success" BOOLEAN NOT NULL DEFAULT true,
    "errorMessage" TEXT,
    "fallbackFrom" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "model_invocation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE INDEX "session_userId_idx" ON "session"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "session_token_key" ON "session"("token");

-- CreateIndex
CREATE INDEX "account_userId_idx" ON "account"("userId");

-- CreateIndex
CREATE INDEX "verification_identifier_idx" ON "verification"("identifier");

-- CreateIndex
CREATE UNIQUE INDEX "credit_wallets_userId_key" ON "credit_wallets"("userId");

-- CreateIndex
CREATE INDEX "credit_transactions_userId_idx" ON "credit_transactions"("userId");

-- CreateIndex
CREATE INDEX "credit_transactions_referenceId_idx" ON "credit_transactions"("referenceId");

-- CreateIndex
CREATE INDEX "credit_packs_isActive_sortOrder_idx" ON "credit_packs"("isActive", "sortOrder");

-- CreateIndex
CREATE UNIQUE INDEX "payments_orderId_key" ON "payments"("orderId");

-- CreateIndex
CREATE UNIQUE INDEX "payments_couponUsageId_key" ON "payments"("couponUsageId");

-- CreateIndex
CREATE INDEX "payments_userId_idx" ON "payments"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "coupons_code_key" ON "coupons"("code");

-- CreateIndex
CREATE INDEX "coupon_usages_couponId_userId_idx" ON "coupon_usages"("couponId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "topic_cache_topicHash_key" ON "topic_cache"("topicHash");

-- CreateIndex
CREATE INDEX "topic_cache_topicHash_idx" ON "topic_cache"("topicHash");

-- CreateIndex
CREATE INDEX "topic_cache_cacheExpiresAt_idx" ON "topic_cache"("cacheExpiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "analysis_job_bullJobId_key" ON "analysis_job"("bullJobId");

-- CreateIndex
CREATE INDEX "analysis_job_userId_idx" ON "analysis_job"("userId");

-- CreateIndex
CREATE INDEX "analysis_job_status_idx" ON "analysis_job"("status");

-- CreateIndex
CREATE INDEX "analysis_job_topicHash_idx" ON "analysis_job"("topicHash");

-- CreateIndex
CREATE INDEX "analysis_job_fromCandidateId_idx" ON "analysis_job"("fromCandidateId");

-- CreateIndex
CREATE INDEX "job_phase_jobId_idx" ON "job_phase"("jobId");

-- CreateIndex
CREATE UNIQUE INDEX "job_phase_jobId_phase_key" ON "job_phase"("jobId", "phase");

-- CreateIndex
CREATE UNIQUE INDEX "scrape_job_bullJobId_key" ON "scrape_job"("bullJobId");

-- CreateIndex
CREATE INDEX "scrape_job_jobId_idx" ON "scrape_job"("jobId");

-- CreateIndex
CREATE INDEX "scrape_job_status_idx" ON "scrape_job"("status");

-- CreateIndex
CREATE INDEX "signal_jobId_idx" ON "signal"("jobId");

-- CreateIndex
CREATE INDEX "signal_clusterId_idx" ON "signal"("clusterId");

-- CreateIndex
CREATE INDEX "signal_urlHash_idx" ON "signal"("urlHash");

-- CreateIndex
CREATE INDEX "signal_isDemandSignal_idx" ON "signal"("isDemandSignal");

-- CreateIndex
CREATE INDEX "signal_cluster_jobId_idx" ON "signal_cluster"("jobId");

-- CreateIndex
CREATE INDEX "idea_candidate_jobId_idx" ON "idea_candidate"("jobId");

-- CreateIndex
CREATE INDEX "idea_candidate_userId_idx" ON "idea_candidate"("userId");

-- CreateIndex
CREATE INDEX "idea_candidate_status_idx" ON "idea_candidate"("status");

-- CreateIndex
CREATE INDEX "idea_candidate_compositeScore_idx" ON "idea_candidate"("compositeScore");

-- CreateIndex
CREATE INDEX "idea_candidate_clusterId_idx" ON "idea_candidate"("clusterId");

-- CreateIndex
CREATE UNIQUE INDEX "idea_jobId_key" ON "idea"("jobId");

-- CreateIndex
CREATE INDEX "idea_userId_idx" ON "idea"("userId");

-- CreateIndex
CREATE INDEX "idea_status_idx" ON "idea"("status");

-- CreateIndex
CREATE INDEX "idea_approvedDomain_idx" ON "idea"("approvedDomain");

-- CreateIndex
CREATE INDEX "idea_isResuable_idx" ON "idea"("isResuable");

-- CreateIndex
CREATE UNIQUE INDEX "approved_domain_exclusion_ideaId_key" ON "approved_domain_exclusion"("ideaId");

-- CreateIndex
CREATE UNIQUE INDEX "approved_domain_exclusion_domainHash_key" ON "approved_domain_exclusion"("domainHash");

-- CreateIndex
CREATE INDEX "approved_domain_exclusion_userId_idx" ON "approved_domain_exclusion"("userId");

-- CreateIndex
CREATE INDEX "approved_domain_exclusion_domainHash_idx" ON "approved_domain_exclusion"("domainHash");

-- CreateIndex
CREATE UNIQUE INDEX "reusable_idea_context_ideaId_key" ON "reusable_idea_context"("ideaId");

-- CreateIndex
CREATE INDEX "reusable_idea_context_topicHash_idx" ON "reusable_idea_context"("topicHash");

-- CreateIndex
CREATE INDEX "reusable_idea_context_topicTags_idx" ON "reusable_idea_context"("topicTags");

-- CreateIndex
CREATE INDEX "notification_userId_read_idx" ON "notification"("userId", "read");

-- CreateIndex
CREATE UNIQUE INDEX "research_job_questionHash_key" ON "research_job"("questionHash");

-- CreateIndex
CREATE INDEX "research_job_userId_idx" ON "research_job"("userId");

-- CreateIndex
CREATE INDEX "research_job_status_idx" ON "research_job"("status");

-- CreateIndex
CREATE INDEX "research_job_questionHash_idx" ON "research_job"("questionHash");

-- CreateIndex
CREATE INDEX "research_source_jobId_idx" ON "research_source"("jobId");

-- CreateIndex
CREATE INDEX "research_source_domain_idx" ON "research_source"("domain");

-- CreateIndex
CREATE INDEX "research_source_category_idx" ON "research_source"("category");

-- CreateIndex
CREATE UNIQUE INDEX "research_document_contentHash_key" ON "research_document"("contentHash");

-- CreateIndex
CREATE INDEX "research_document_jobId_idx" ON "research_document"("jobId");

-- CreateIndex
CREATE INDEX "research_document_sourceId_idx" ON "research_document"("sourceId");

-- CreateIndex
CREATE INDEX "research_document_domain_idx" ON "research_document"("domain");

-- CreateIndex
CREATE INDEX "research_document_contentHash_idx" ON "research_document"("contentHash");

-- CreateIndex
CREATE INDEX "research_document_publishedAt_idx" ON "research_document"("publishedAt");

-- CreateIndex
CREATE INDEX "evidence_jobId_idx" ON "evidence"("jobId");

-- CreateIndex
CREATE INDEX "evidence_documentId_idx" ON "evidence"("documentId");

-- CreateIndex
CREATE INDEX "evidence_relevance_idx" ON "evidence"("relevance");

-- CreateIndex
CREATE INDEX "evidence_confidence_idx" ON "evidence"("confidence");

-- CreateIndex
CREATE INDEX "citation_evidenceId_idx" ON "citation"("evidenceId");

-- CreateIndex
CREATE INDEX "research_finding_jobId_idx" ON "research_finding"("jobId");

-- CreateIndex
CREATE UNIQUE INDEX "research_report_jobId_key" ON "research_report"("jobId");

-- CreateIndex
CREATE INDEX "model_invocation_jobId_idx" ON "model_invocation"("jobId");

-- CreateIndex
CREATE INDEX "model_invocation_model_idx" ON "model_invocation"("model");

-- CreateIndex
CREATE INDEX "model_invocation_role_idx" ON "model_invocation"("role");

-- CreateIndex
CREATE INDEX "model_invocation_createdAt_idx" ON "model_invocation"("createdAt");

-- AddForeignKey
ALTER TABLE "session" ADD CONSTRAINT "session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "account" ADD CONSTRAINT "account_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "credit_wallets" ADD CONSTRAINT "credit_wallets_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "credit_transactions" ADD CONSTRAINT "credit_transactions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_creditPackId_fkey" FOREIGN KEY ("creditPackId") REFERENCES "credit_packs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_couponUsageId_fkey" FOREIGN KEY ("couponUsageId") REFERENCES "coupon_usages"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coupon_usages" ADD CONSTRAINT "coupon_usages_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coupon_usages" ADD CONSTRAINT "coupon_usages_couponId_fkey" FOREIGN KEY ("couponId") REFERENCES "coupons"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "analysis_job" ADD CONSTRAINT "analysis_job_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "analysis_job" ADD CONSTRAINT "analysis_job_fromCandidateId_fkey" FOREIGN KEY ("fromCandidateId") REFERENCES "idea_candidate"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "analysis_job" ADD CONSTRAINT "analysis_job_parentJobId_fkey" FOREIGN KEY ("parentJobId") REFERENCES "analysis_job"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_phase" ADD CONSTRAINT "job_phase_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "analysis_job"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scrape_job" ADD CONSTRAINT "scrape_job_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "analysis_job"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "signal" ADD CONSTRAINT "signal_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "analysis_job"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "signal" ADD CONSTRAINT "signal_clusterId_fkey" FOREIGN KEY ("clusterId") REFERENCES "signal_cluster"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "idea_candidate" ADD CONSTRAINT "idea_candidate_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "analysis_job"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "idea_candidate" ADD CONSTRAINT "idea_candidate_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "idea_candidate" ADD CONSTRAINT "idea_candidate_stashedByUserId_fkey" FOREIGN KEY ("stashedByUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "idea_candidate" ADD CONSTRAINT "idea_candidate_clusterId_fkey" FOREIGN KEY ("clusterId") REFERENCES "signal_cluster"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "idea" ADD CONSTRAINT "idea_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "analysis_job"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "idea" ADD CONSTRAINT "idea_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification" ADD CONSTRAINT "notification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "research_job" ADD CONSTRAINT "research_job_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "research_source" ADD CONSTRAINT "research_source_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "research_job"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "research_document" ADD CONSTRAINT "research_document_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "research_job"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "research_document" ADD CONSTRAINT "research_document_sourceId_fkey" FOREIGN KEY ("sourceId") REFERENCES "research_source"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evidence" ADD CONSTRAINT "evidence_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "research_job"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evidence" ADD CONSTRAINT "evidence_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "research_document"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "citation" ADD CONSTRAINT "citation_evidenceId_fkey" FOREIGN KEY ("evidenceId") REFERENCES "evidence"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "research_finding" ADD CONSTRAINT "research_finding_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "research_job"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "research_report" ADD CONSTRAINT "research_report_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "research_job"("id") ON DELETE CASCADE ON UPDATE CASCADE;
