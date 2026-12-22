-- CreateTable
CREATE TABLE "Case" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "repo" TEXT NOT NULL,
    "prNumber" INTEGER NOT NULL,
    "baseSha" TEXT NOT NULL,
    "headSha" TEXT NOT NULL,
    "headRef" TEXT NOT NULL,
    "prTitle" TEXT NOT NULL,
    "prBody" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "currentTurn" INTEGER NOT NULL DEFAULT 0,
    "nextRole" TEXT NOT NULL DEFAULT 'PROSECUTOR',
    "verdictSource" TEXT,
    "retryCount" INTEGER NOT NULL DEFAULT 0,
    "nextRetryAt" DATETIME,
    "lastError" TEXT,
    "lockedAt" DATETIME,
    "githubReviewId" BIGINT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "resolvedAt" DATETIME
);

-- CreateTable
CREATE TABLE "Claim" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "caseId" INTEGER NOT NULL,
    "code" TEXT NOT NULL,
    "filePath" TEXT NOT NULL,
    "startLine" INTEGER,
    "endLine" INTEGER,
    "subjectType" TEXT NOT NULL DEFAULT 'line',
    "severity" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "objection" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "defenseText" TEXT,
    "defenseCitation" TEXT,
    "judgeRationale" TEXT,
    "githubRootCommentId" BIGINT,
    "githubThreadId" TEXT,
    "isThreadResolved" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Claim_caseId_fkey" FOREIGN KEY ("caseId") REFERENCES "Case" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "CaseEvent" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "caseId" INTEGER NOT NULL,
    "turn" INTEGER NOT NULL,
    "role" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CaseEvent_caseId_fkey" FOREIGN KEY ("caseId") REFERENCES "Case" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "Case_repo_prNumber_idx" ON "Case"("repo", "prNumber");

-- CreateIndex
CREATE INDEX "Case_status_nextRetryAt_idx" ON "Case"("status", "nextRetryAt");

-- CreateIndex
CREATE UNIQUE INDEX "Claim_caseId_code_key" ON "Claim"("caseId", "code");

-- CreateIndex
CREATE UNIQUE INDEX "CaseEvent_caseId_turn_key" ON "CaseEvent"("caseId", "turn");
