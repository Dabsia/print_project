import { randomBytes } from 'node:crypto';
import { errors, jwtVerify, SignJWT } from 'jose';
import { Prisma, type Printer, type TerminalSession } from '../../generated/prisma/client.js';
import { AppError } from '../../lib/errors.js';
import type { Logger } from '../../lib/logger.js';
import type { PrismaClient } from '../../lib/prisma.js';
import { cannotPrint, isOnline, problemsOf, toPrinterView } from './printerStatus.js';

const ISSUER = 'yoursmartprint-api';
const QR_AUDIENCE = 'yoursmartprint-terminal';

/** The screen shows a new QR code this often. */
export const QR_REFRESH_SECONDS = 30;
/** A QR code works a little longer than it's shown, so a scan at the last second still counts. */
export const QR_TTL_SECONDS = 45;
/** The screen signs the student out after this long without a tap (unless their pages are printing). */
export const SESSION_IDLE_MS = 60_000;
/** Wrong collection codes in a row before the keypad locks. */
export const MAX_CODE_FAILURES = 5;
export const CODE_LOCK_MS = 5 * 60_000;

const CODE = /^\d{7}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface TerminalServiceDeps {
  prisma: PrismaClient;
  logger: Logger;
  /** Signs the QR codes. Uses the same secret as access tokens, with its own audience. */
  secret: string;
  /** The frontend's address; QR codes open APP_URL/connect on the phone. */
  appUrl: string;
}

const jobForScreen = {
  items: { orderBy: { position: 'asc' }, select: { documentName: true, pagesSelected: true } },
} satisfies Prisma.PrintJobInclude;
type JobForScreen = Prisma.PrintJobGetPayload<{ include: typeof jobForScreen }>;

function activeSession(printerId: string, now: Date): Prisma.TerminalSessionWhereInput {
  return { printerId, endedAt: null, expiresAt: { gt: now } };
}

/**
 * The printer's screen and the student's phone. The screen shows a QR code
 * that changes every 30 seconds and a keypad for collection codes. Scanning
 * the QR with a signed-in phone, or typing a code, signs the student in at
 * that printer; their paid jobs then appear on the screen and they tap Print
 * there. Only one student is signed in at a printer at a time.
 */
export class TerminalService {
  private readonly key: Uint8Array;

  constructor(private readonly deps: TerminalServiceDeps) {
    this.key = new TextEncoder().encode(deps.secret);
  }

  // --- QR codes ---

  private async qrToken(printer: Printer): Promise<{ token: string; expiresAt: Date }> {
    const expiresAt = new Date(Date.now() + QR_TTL_SECONDS * 1000);
    const token = await new SignJWT({ prn: printer.id, nonce: randomBytes(12).toString('base64url') })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setIssuer(ISSUER)
      .setAudience(QR_AUDIENCE)
      .setIssuedAt()
      .setExpirationTime(Math.floor(expiresAt.getTime() / 1000))
      .sign(this.key);
    return { token, expiresAt };
  }

  private async readQr(token: string): Promise<{ printerId: string; nonce: string }> {
    const expired = () =>
      new AppError(410, 'QR_EXPIRED', 'That QR code has expired. Scan the one on the printer screen now.');
    try {
      const { payload } = await jwtVerify(token, this.key, {
        algorithms: ['HS256'],
        issuer: ISSUER,
        audience: QR_AUDIENCE,
        requiredClaims: ['exp'],
      });
      if (typeof payload.prn !== 'string' || typeof payload.nonce !== 'string') throw expired();
      return { printerId: payload.prn, nonce: payload.nonce };
    } catch (err) {
      if (err instanceof errors.JOSEError) throw expired();
      throw err;
    }
  }

  // --- What the printer's screen shows ---

  /**
   * Everything the screen needs, polled every couple of seconds: a QR code
   * when nobody is signed in, or the signed-in student's jobs and how their
   * printing is going.
   */
  async screen(printer: Printer) {
    const { prisma } = this.deps;
    const now = new Date();
    let session = await prisma.terminalSession.findFirst({
      where: activeSession(printer.id, now),
      include: { user: { select: { firstName: true } } },
    });

    if (!session) {
      const qr = await this.qrToken(printer);
      const lockedUntil = printer.codeLockedUntil && printer.codeLockedUntil > now ? printer.codeLockedUntil : null;
      return {
        printer: this.printerForScreen(printer, now),
        signedIn: null,
        qr: {
          url: `${this.deps.appUrl}/connect#t=${qr.token}`,
          expiresAt: qr.expiresAt.toISOString(),
          refreshInSeconds: QR_REFRESH_SECONDS,
        },
        keypadLockedUntil: lockedUntil?.toISOString() ?? null,
      };
    }

    const sent = await this.sentThisSession(session, printer);
    // Keep them signed in while their pages are printing, so they can watch it finish.
    if (sent.some((job) => job.status === 'QUEUED' || job.status === 'PRINTING')) {
      session = await prisma.terminalSession.update({
        where: { id: session.id },
        data: { expiresAt: new Date(now.getTime() + SESSION_IDLE_MS) },
        include: { user: { select: { firstName: true } } },
      });
    }
    const waiting = await this.waitingJobs(session);

    return {
      printer: this.printerForScreen(printer, now),
      signedIn: {
        firstName: session.user.firstName,
        method: session.method,
        expiresAt: session.expiresAt.toISOString(),
        jobs: waiting.map((job) => this.jobForScreen(job, printer)),
        sent: sent.map((job) => ({
          ...this.jobForScreen(job, printer),
          status: job.status,
          failureReason: job.failureReason,
        })),
      },
      qr: null,
      keypadLockedUntil: null,
    };
  }

  private printerForScreen(printer: Printer, now: Date) {
    return {
      ...toPrinterView(printer, now),
      /** Everything the printer reports, including warnings like low toner. */
      allProblems: isOnline(printer, now) ? problemsOf(printer.stateReasons) : [],
    };
  }

  private jobForScreen(job: JobForScreen, printer: Printer) {
    return {
      id: job.id,
      reference: job.id.slice(-8).toUpperCase(),
      documents: job.items.map((item) => item.documentName),
      colorMode: job.colorMode,
      paperSize: job.paperSize,
      doubleSided: job.doubleSided,
      copies: job.copies,
      totalPages: job.totalPages,
      sheets: job.sheets,
      cannotPrintReason: cannotPrint(printer, job),
    };
  }

  /** Paid jobs the student hasn't sent to a printer yet. Signed in with a code: just that job. */
  private waitingJobs(session: TerminalSession) {
    return this.deps.prisma.printJob.findMany({
      where: {
        userId: session.userId,
        status: 'QUEUED',
        printerId: null,
        ...(session.jobId ? { id: session.jobId } : {}),
      },
      orderBy: { paidAt: 'asc' },
      include: jobForScreen,
      take: 20,
    });
  }

  /** Jobs the student sent to this printer since signing in. */
  private sentThisSession(session: TerminalSession, printer: Printer) {
    return this.deps.prisma.printJob.findMany({
      where: { userId: session.userId, printerId: printer.id, releasedAt: { gte: session.createdAt } },
      orderBy: { releasedAt: 'asc' },
      include: jobForScreen,
    });
  }

  // --- Signing in at the printer ---

  /** The student scanned the screen's QR code with their phone (signed in to the app). */
  async connectWithQr(userId: string, token: string) {
    const { prisma } = this.deps;
    const { printerId, nonce } = await this.readQr(token);
    const printer = await prisma.printer.findUnique({ where: { id: printerId } });
    if (!printer || !printer.enabled) {
      throw new AppError(404, 'PRINTER_NOT_FOUND', "This printer isn't available any more.");
    }

    const now = new Date();
    const current = await prisma.terminalSession.findFirst({ where: activeSession(printer.id, now) });
    if (current && current.userId !== userId) throw this.busy();
    if (current) return { printer: toPrinterView(printer, now) };

    try {
      await prisma.terminalSession.create({
        data: {
          printerId: printer.id,
          userId,
          method: 'QR',
          qrNonce: nonce,
          expiresAt: new Date(now.getTime() + SESSION_IDLE_MS),
        },
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new AppError(410, 'QR_EXPIRED', 'That QR code was already used. Scan the one on the printer screen now.');
      }
      throw err;
    }
    // Two phones scanning at the same moment: only the first one keeps the printer.
    const winner = await prisma.terminalSession.findFirst({
      where: activeSession(printer.id, now),
      orderBy: { createdAt: 'asc' },
    });
    if (winner && winner.userId !== userId) {
      await prisma.terminalSession.updateMany({
        where: { printerId: printer.id, userId, endedAt: null },
        data: { endedAt: now },
      });
      throw this.busy();
    }
    return { printer: toPrinterView(printer, now) };
  }

  private busy(): AppError {
    return new AppError(
      409,
      'PRINTER_BUSY',
      'Someone else is using this printer right now. Wait for them to finish, then scan again.',
    );
  }

  /**
   * Someone typed a collection code on the printer's screen. Wrong codes are
   * counted per printer; too many in a row lock the keypad for a few minutes,
   * so codes can't be guessed.
   */
  async signInWithCode(printer: Printer, code: string) {
    const { prisma } = this.deps;
    const now = new Date();
    if (printer.codeLockedUntil && printer.codeLockedUntil > now) throw this.locked(printer.codeLockedUntil);
    if (await prisma.terminalSession.findFirst({ where: activeSession(printer.id, now) })) throw this.busy();

    const job = CODE.test(code)
      ? await prisma.printJob.findFirst({ where: { collectionCode: code, status: 'QUEUED', printerId: null } })
      : null;

    if (!job) {
      const failures = printer.codeFailures + 1;
      if (failures >= MAX_CODE_FAILURES) {
        const until = new Date(now.getTime() + CODE_LOCK_MS);
        await prisma.printer.update({ where: { id: printer.id }, data: { codeFailures: 0, codeLockedUntil: until } });
        this.deps.logger.warn({ printer: printer.code }, 'too many wrong collection codes; keypad locked');
        throw this.locked(until);
      }
      await prisma.printer.update({ where: { id: printer.id }, data: { codeFailures: failures } });
      throw new AppError(
        404,
        'CODE_NOT_FOUND',
        "That code doesn't match a paid job waiting to print. Check it in the app and try again.",
        { attemptsLeft: MAX_CODE_FAILURES - failures },
      );
    }

    await prisma.$transaction([
      prisma.printer.update({ where: { id: printer.id }, data: { codeFailures: 0, codeLockedUntil: null } }),
      prisma.terminalSession.create({
        data: {
          printerId: printer.id,
          userId: job.userId,
          method: 'CODE',
          jobId: job.id,
          expiresAt: new Date(now.getTime() + SESSION_IDLE_MS),
        },
      }),
    ]);
  }

  private locked(until: Date): AppError {
    return new AppError(429, 'KEYPAD_LOCKED', 'Too many wrong codes. The keypad is locked for a few minutes.', {
      lockedUntil: until.toISOString(),
    });
  }

  // --- At the printer, once signed in ---

  private async requireSession(printer: Printer): Promise<TerminalSession> {
    const session = await this.deps.prisma.terminalSession.findFirst({ where: activeSession(printer.id, new Date()) });
    if (!session) {
      throw new AppError(409, 'NOT_SIGNED_IN', 'You were signed out. Scan the QR code or type your code again.');
    }
    return session;
  }

  /** The screen was tapped: keep the student signed in a little longer. */
  async touch(printer: Printer): Promise<void> {
    const session = await this.requireSession(printer);
    await this.deps.prisma.terminalSession.update({
      where: { id: session.id },
      data: { expiresAt: new Date(Date.now() + SESSION_IDLE_MS) },
    });
  }

  /**
   * The student tapped Print. Each job is sent to this printer once: a job
   * already sent somewhere, cancelled, or not theirs is refused.
   */
  async print(printer: Printer, jobIds: readonly string[]): Promise<void> {
    const { prisma } = this.deps;
    const session = await this.requireSession(printer);
    if (!isOnline(printer)) {
      throw new AppError(503, 'PRINTER_OFFLINE', "This printer isn't connected right now. Your jobs haven't been sent.");
    }

    const allowed = (await this.waitingJobs(session)).filter((job) => jobIds.includes(job.id));
    if (allowed.length !== jobIds.length || jobIds.some((id) => !UUID.test(id))) {
      throw new AppError(409, 'JOB_NOT_AVAILABLE', 'One of these jobs is no longer waiting to print. Refresh and try again.');
    }
    for (const job of allowed) {
      const reason = cannotPrint(printer, job);
      if (reason) throw new AppError(422, 'PRINTER_CANNOT_PRINT', reason, { jobId: job.id });
    }

    const now = new Date();
    await prisma.$transaction(async (tx) => {
      for (const job of allowed) {
        const { count } = await tx.printJob.updateMany({
          where: { id: job.id, userId: session.userId, status: 'QUEUED', printerId: null },
          data: { printerId: printer.id, releasedAt: now },
        });
        if (count === 0) {
          throw new AppError(409, 'JOB_NOT_AVAILABLE', 'One of these jobs is no longer waiting to print. Refresh and try again.');
        }
      }
      await tx.terminalSession.update({
        where: { id: session.id },
        data: { expiresAt: new Date(now.getTime() + SESSION_IDLE_MS) },
      });
    });
  }

  /** Signs the student out at the printer's screen. Jobs already sent still print. */
  async signOut(printer: Printer): Promise<void> {
    await this.deps.prisma.terminalSession.updateMany({
      where: { printerId: printer.id, endedAt: null },
      data: { endedAt: new Date() },
    });
  }

  // --- On the student's phone ---

  /** The student tapped Disconnect on their phone. */
  async disconnect(userId: string): Promise<void> {
    await this.deps.prisma.terminalSession.updateMany({ where: { userId, endedAt: null }, data: { endedAt: new Date() } });
  }

  /** Which printer the student is signed in at, and how their printing is going. */
  async phoneStatus(userId: string) {
    const { prisma } = this.deps;
    const now = new Date();
    const session = await prisma.terminalSession.findFirst({
      where: { userId, endedAt: null, expiresAt: { gt: now } },
      include: { printer: true },
      orderBy: { createdAt: 'desc' },
    });
    if (!session) return { connected: false as const, printer: null, sent: [] };
    const sent = await this.sentThisSession(session, session.printer);
    return {
      connected: true as const,
      printer: toPrinterView(session.printer, now),
      sent: sent.map((job) => ({
        id: job.id,
        reference: job.id.slice(-8).toUpperCase(),
        documents: job.items.map((item) => item.documentName),
        totalPages: job.totalPages,
        status: job.status,
        failureReason: job.failureReason,
      })),
    };
  }

  /** Printers students can go to, for the map and list in the app. */
  async listPrinters() {
    const printers = await this.deps.prisma.printer.findMany({ where: { enabled: true }, orderBy: { code: 'asc' } });
    const now = new Date();
    return printers.map((printer) => toPrinterView(printer, now));
  }
}
