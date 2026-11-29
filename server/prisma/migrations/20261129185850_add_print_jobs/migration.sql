-- CreateEnum
CREATE TYPE "PrintJobStatus" AS ENUM ('AWAITING_PAYMENT', 'QUEUED', 'PRINTING', 'PRINTED', 'FAILED', 'CANCELLED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "ColorMode" AS ENUM ('BW', 'COLOR');

-- CreateEnum
CREATE TYPE "PaperSize" AS ENUM ('A4', 'A3', 'LETTER');

-- CreateTable
CREATE TABLE "PrintJob" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "status" "PrintJobStatus" NOT NULL DEFAULT 'AWAITING_PAYMENT',
    "colorMode" "ColorMode" NOT NULL,
    "paperSize" "PaperSize" NOT NULL,
    "copies" INTEGER NOT NULL,
    "doubleSided" BOOLEAN NOT NULL,
    "pagesPerCopy" INTEGER NOT NULL,
    "totalPages" INTEGER NOT NULL,
    "sheets" INTEGER NOT NULL,
    "unitPriceKobo" INTEGER NOT NULL,
    "totalKobo" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'NGN',
    "idempotencyKey" TEXT,
    "requestHash" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "cancelledAt" TIMESTAMP(3),

    CONSTRAINT "PrintJob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PrintJobItem" (
    "id" UUID NOT NULL,
    "jobId" UUID NOT NULL,
    "documentId" UUID,
    "position" INTEGER NOT NULL,
    "documentName" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "documentPageCount" INTEGER NOT NULL,
    "pageRange" TEXT,
    "pagesSelected" INTEGER NOT NULL,

    CONSTRAINT "PrintJobItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PrintJob_userId_createdAt_idx" ON "PrintJob"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "PrintJob_status_expiresAt_idx" ON "PrintJob"("status", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "PrintJob_userId_idempotencyKey_key" ON "PrintJob"("userId", "idempotencyKey");

-- CreateIndex
CREATE INDEX "PrintJobItem_documentId_idx" ON "PrintJobItem"("documentId");

-- CreateIndex
CREATE UNIQUE INDEX "PrintJobItem_jobId_position_key" ON "PrintJobItem"("jobId", "position");

-- AddForeignKey
ALTER TABLE "PrintJob" ADD CONSTRAINT "PrintJob_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PrintJobItem" ADD CONSTRAINT "PrintJobItem_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "PrintJob"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PrintJobItem" ADD CONSTRAINT "PrintJobItem_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "Document"("id") ON DELETE SET NULL ON UPDATE CASCADE;
