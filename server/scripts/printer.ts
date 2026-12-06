/**
 * Adds and manages print stations until the admin area (Phase 7) does it.
 *
 *   npm run printer -- add --code LAG-014 --name "Unilag library" [--no-color] [--no-duplex] [--paper A4,A3]
 *   npm run printer -- list
 *   npm run printer -- new-key LAG-014     (the old key stops working)
 *   npm run printer -- disable LAG-014     (its screen and agent are cut off at once)
 *   npm run printer -- enable LAG-014
 *
 * `add` and `new-key` print the printer's key once. Put it on the printer's
 * computer (see agent/README.md); it can't be shown again.
 */
import { parseArgs } from 'node:util';
import { PaperSize } from '../src/generated/prisma/enums.js';
import { createPrisma } from '../src/lib/prisma.js';
import { hashToken } from '../src/lib/tokens.js';
import { newPrinterKey } from '../src/modules/printers/printerAuth.js';
import { isOnline, problemsOf } from '../src/modules/printers/printerStatus.js';

const CODE = /^[A-Z0-9][A-Z0-9-]{1,19}$/;

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const url = process.env.DATABASE_URL ?? fail('DATABASE_URL is not set. Run this from server/ with a .env file.');
const prisma = createPrisma(url);

function showKey(code: string, key: string) {
  console.log(`\nPrinter ${code} key (shown once, keep it secret):\n\n  ${key}\n`);
  console.log('Put it in the printer computer\'s settings file. See agent/README.md.');
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  switch (command) {
    case 'add': {
      const { values } = parseArgs({
        args: rest,
        options: {
          code: { type: 'string' },
          name: { type: 'string' },
          'no-color': { type: 'boolean', default: false },
          'no-duplex': { type: 'boolean', default: false },
          paper: { type: 'string', default: 'A4' },
        },
      });
      const code = (values.code ?? '').toUpperCase();
      if (!CODE.test(code)) fail('--code must be 2-20 letters, digits or dashes, like LAG-014');
      const name = values.name?.trim();
      if (!name) fail('--name is required, like "Unilag library, ground floor"');
      const paperSizes = values.paper.split(',').map((p) => p.trim().toUpperCase());
      for (const size of paperSizes) {
        if (!(size in PaperSize)) fail(`--paper: ${size} is not one of ${Object.keys(PaperSize).join(', ')}`);
      }
      const key = newPrinterKey();
      await prisma.printer.create({
        data: {
          code,
          name,
          keyHash: hashToken(key),
          supportsColor: !values['no-color'],
          supportsDuplex: !values['no-duplex'],
          paperSizes: paperSizes as PaperSize[],
        },
      });
      console.log(`Added printer ${code} (${name}).`);
      showKey(code, key);
      return;
    }
    case 'new-key': {
      const code = (rest[0] ?? '').toUpperCase();
      const key = newPrinterKey();
      const { count } = await prisma.printer.updateMany({ where: { code }, data: { keyHash: hashToken(key) } });
      if (count === 0) fail(`No printer called ${code}.`);
      console.log(`Printer ${code} has a new key. The old one no longer works.`);
      showKey(code, key);
      return;
    }
    case 'disable':
    case 'enable': {
      const code = (rest[0] ?? '').toUpperCase();
      const { count } = await prisma.printer.updateMany({ where: { code }, data: { enabled: command === 'enable' } });
      if (count === 0) fail(`No printer called ${code}.`);
      console.log(`Printer ${code} ${command}d.`);
      return;
    }
    case 'list': {
      const printers = await prisma.printer.findMany({ orderBy: { code: 'asc' } });
      if (printers.length === 0) console.log('No printers yet. Add one with: npm run printer -- add --code ... --name ...');
      for (const p of printers) {
        const status = !p.enabled ? 'disabled' : isOnline(p) ? 'online' : 'offline';
        const problems = problemsOf(p.stateReasons).map((x) => x.message).join(', ');
        console.log(`${p.code.padEnd(12)} ${status.padEnd(9)} ${p.name}${problems ? `  [${problems}]` : ''}`);
      }
      return;
    }
    default:
      fail('Usage: npm run printer -- add|list|new-key|disable|enable  (see scripts/printer.ts)');
  }
}

main()
  .catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
