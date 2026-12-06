import type { ColorMode, PaperSize, Printer } from '../../generated/prisma/client.js';

/** The agent checks in every few seconds. Silent for longer than this means offline. */
export const ONLINE_WITHIN_MS = 60_000;

export function isOnline(printer: Pick<Printer, 'lastSeenAt'>, now = new Date()): boolean {
  return Boolean(printer.lastSeenAt && now.getTime() - printer.lastSeenAt.getTime() <= ONLINE_WITHIN_MS);
}

/**
 * Printers report problems as IPP "printer-state-reasons", such as
 * media-jam-error or toner-low-report. These are the ones people need to
 * hear about, in plain words. `blocking` means the printer can't print until
 * someone fixes it.
 */
const PROBLEMS: Record<string, { message: string; blocking: boolean }> = {
  'media-jam': { message: 'Paper jam', blocking: true },
  'media-empty': { message: 'Out of paper', blocking: true },
  'media-needed': { message: 'Out of paper', blocking: true },
  'toner-empty': { message: 'Out of toner', blocking: true },
  'marker-supply-empty': { message: 'Out of toner', blocking: true },
  'door-open': { message: 'A door is open', blocking: true },
  'cover-open': { message: 'A cover is open', blocking: true },
  'input-tray-missing': { message: 'A paper tray is out', blocking: true },
  'output-area-full': { message: 'The output tray is full', blocking: true },
  offline: { message: 'The printer is offline', blocking: true },
  'connecting-to-device': { message: 'Connecting to the printer', blocking: true },
  'toner-low': { message: 'Toner low', blocking: false },
  'marker-supply-low': { message: 'Toner low', blocking: false },
  'media-low': { message: 'Paper low', blocking: false },
};

const SUFFIX = /-(error|warning|report)$/;

export interface PrinterProblem {
  reason: string;
  message: string;
  blocking: boolean;
}

export function problemsOf(stateReasons: readonly string[]): PrinterProblem[] {
  const seen = new Set<string>();
  const problems: PrinterProblem[] = [];
  for (const raw of stateReasons) {
    const reason = raw.trim().toLowerCase().replace(SUFFIX, '');
    const known = PROBLEMS[reason];
    if (!known || seen.has(known.message)) continue;
    seen.add(known.message);
    problems.push({ reason, ...known });
  }
  return problems;
}

/** Why this printer can't print a job with these settings, or null if it can. */
export function cannotPrint(
  printer: Pick<Printer, 'supportsColor' | 'supportsDuplex' | 'paperSizes'>,
  job: { colorMode: ColorMode; paperSize: PaperSize; doubleSided: boolean },
): string | null {
  if (job.colorMode === 'COLOR' && !printer.supportsColor) return "This printer can't print in colour.";
  if (job.doubleSided && !printer.supportsDuplex) return "This printer can't print double-sided.";
  if (!printer.paperSizes.includes(job.paperSize)) return `This printer doesn't have ${job.paperSize} paper.`;
  return null;
}

/** How a printer is shown to students in the app. */
export function toPrinterView(printer: Printer, now = new Date()) {
  const online = isOnline(printer, now);
  const problems = online ? problemsOf(printer.stateReasons) : [];
  return {
    code: printer.code,
    name: printer.name,
    online,
    /** Online and nothing stopping it from printing. */
    ready: online && !problems.some((p) => p.blocking),
    problems: problems.map((p) => p.message),
    supportsColor: printer.supportsColor,
    supportsDuplex: printer.supportsDuplex,
    paperSizes: printer.paperSizes,
  };
}
