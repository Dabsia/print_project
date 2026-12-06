import type { RequestHandler } from 'express';
import { randomBytes } from 'node:crypto';
import type { Printer } from '../../generated/prisma/client.js';
import { AppError } from '../../lib/errors.js';
import type { PrismaClient } from '../../lib/prisma.js';
import { hashToken } from '../../lib/tokens.js';

declare module 'express-serve-static-core' {
  interface Locals {
    printer?: Printer;
  }
}

/** Every printer key starts with this, so a leaked one is easy to recognise. */
export const PRINTER_KEY_PREFIX = 'ysp_prn_';
const PRINTER_HEADER = /^Printer (ysp_prn_[A-Za-z0-9_-]{43})$/;

/** A new printer key: 256 random bits. Only its hash is stored. */
export function newPrinterKey(): string {
  return PRINTER_KEY_PREFIX + randomBytes(32).toString('base64url');
}

function printerUnauthenticated(): AppError {
  return new AppError(401, 'PRINTER_UNAUTHENTICATED', 'This printer is not registered, or its key was switched off.');
}

/**
 * For the printer's screen and its agent: `Authorization: Printer <key>`.
 * A disabled printer is refused straight away, so a stolen device can be cut off.
 */
export function requirePrinter(prisma: PrismaClient): RequestHandler {
  return async (req, res, next) => {
    const match = PRINTER_HEADER.exec(req.headers.authorization ?? '');
    if (!match) {
      next(printerUnauthenticated());
      return;
    }
    const printer = await prisma.printer.findUnique({ where: { keyHash: hashToken(match[1]!) } });
    if (!printer || !printer.enabled) {
      next(printerUnauthenticated());
      return;
    }
    res.locals.printer = printer;
    next();
  };
}

/** The signed-in printer. Only use after requirePrinter. */
export function printerOf(res: { locals: { printer?: Printer } }): Printer {
  if (!res.locals.printer) throw printerUnauthenticated();
  return res.locals.printer;
}
