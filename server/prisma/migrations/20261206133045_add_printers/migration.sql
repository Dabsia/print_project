-- CreateEnum
CREATE TYPE "TerminalSignIn" AS ENUM ('QR', 'CODE');

-- AlterTable
ALTER TABLE "PrintJob" ADD COLUMN     "failedAt" TIMESTAMP(3),
ADD COLUMN     "failureReason" TEXT,
ADD COLUMN     "printStartedAt" TIMESTAMP(3),
ADD COLUMN     "printedAt" TIMESTAMP(3),
ADD COLUMN     "printerId" UUID,
ADD COLUMN     "releasedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "Printer" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "keyHash" TEXT NOT NULL,
    "supportsColor" BOOLEAN NOT NULL DEFAULT true,
    "supportsDuplex" BOOLEAN NOT NULL DEFAULT true,
    "paperSizes" "PaperSize"[] DEFAULT ARRAY['A4']::"PaperSize"[],
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "lastSeenAt" TIMESTAMP(3),
    "state" TEXT,
    "stateReasons" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "codeFailures" INTEGER NOT NULL DEFAULT 0,
    "codeLockedUntil" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Printer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TerminalSession" (
    "id" UUID NOT NULL,
    "printerId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "method" "TerminalSignIn" NOT NULL,
    "jobId" UUID,
    "qrNonce" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "endedAt" TIMESTAMP(3),

    CONSTRAINT "TerminalSession_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Printer_code_key" ON "Printer"("code");

-- CreateIndex
CREATE UNIQUE INDEX "Printer_keyHash_key" ON "Printer"("keyHash");

-- CreateIndex
CREATE UNIQUE INDEX "TerminalSession_qrNonce_key" ON "TerminalSession"("qrNonce");

-- CreateIndex
CREATE INDEX "TerminalSession_printerId_endedAt_idx" ON "TerminalSession"("printerId", "endedAt");

-- CreateIndex
CREATE INDEX "TerminalSession_userId_endedAt_idx" ON "TerminalSession"("userId", "endedAt");

-- CreateIndex
CREATE INDEX "PrintJob_printerId_status_idx" ON "PrintJob"("printerId", "status");

-- AddForeignKey
ALTER TABLE "PrintJob" ADD CONSTRAINT "PrintJob_printerId_fkey" FOREIGN KEY ("printerId") REFERENCES "Printer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TerminalSession" ADD CONSTRAINT "TerminalSession_printerId_fkey" FOREIGN KEY ("printerId") REFERENCES "Printer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TerminalSession" ADD CONSTRAINT "TerminalSession_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
