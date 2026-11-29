import type { LedgerEntryType, Prisma } from '../../generated/prisma/client.js';
import { AppError } from '../../lib/errors.js';
import { formatNaira } from './money.js';

type Tx = Prisma.TransactionClient;

interface Entry {
  userId: string;
  amountKobo: number;
  type: LedgerEntryType;
  description: string;
  paymentId?: string;
  jobId?: string;
}

/**
 * Adds credit and records it. Must run inside a transaction, so the balance
 * and the ledger entry are saved together or not at all.
 */
export async function creditWallet(tx: Tx, entry: Entry) {
  const wallet = await tx.wallet.upsert({
    where: { userId: entry.userId },
    create: { userId: entry.userId, balanceKobo: entry.amountKobo },
    update: { balanceKobo: { increment: entry.amountKobo } },
  });
  return tx.ledgerEntry.create({
    data: {
      userId: entry.userId,
      type: entry.type,
      amountKobo: entry.amountKobo,
      balanceAfterKobo: wallet.balanceKobo,
      description: entry.description,
      paymentId: entry.paymentId ?? null,
      jobId: entry.jobId ?? null,
    },
  });
}

/**
 * Spends credit and records it. The balance check and the deduction are one
 * statement, so two payments at the same moment can't both spend the same
 * money. Must run inside a transaction.
 */
export async function debitWallet(tx: Tx, entry: Entry) {
  const { count } = await tx.wallet.updateMany({
    where: { userId: entry.userId, balanceKobo: { gte: entry.amountKobo } },
    data: { balanceKobo: { decrement: entry.amountKobo } },
  });
  if (count === 0) {
    const balanceKobo = (await tx.wallet.findUnique({ where: { userId: entry.userId } }))?.balanceKobo ?? 0;
    throw new AppError(
      402,
      'INSUFFICIENT_FUNDS',
      `Your wallet has ${formatNaira(balanceKobo)}, but this costs ${formatNaira(entry.amountKobo)}. Top up to continue.`,
      { balanceKobo, requiredKobo: entry.amountKobo, shortfallKobo: entry.amountKobo - balanceKobo },
    );
  }
  const wallet = await tx.wallet.findUniqueOrThrow({ where: { userId: entry.userId } });
  return tx.ledgerEntry.create({
    data: {
      userId: entry.userId,
      type: entry.type,
      amountKobo: -entry.amountKobo,
      balanceAfterKobo: wallet.balanceKobo,
      description: entry.description,
      jobId: entry.jobId ?? null,
    },
  });
}
