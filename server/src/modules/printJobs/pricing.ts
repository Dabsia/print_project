import type { ColorMode, PaperSize } from '../../generated/prisma/client.js';

/**
 * Price per printed page side, in kobo (N1 = 100 kobo). Double-sided
 * printing costs the same per side; it only saves paper.
 *
 * These live in code until the admin area (Phase 7) lets staff change them.
 * A job keeps the price it was created with, so changing these never alters
 * existing jobs.
 */
export const PRICE_PER_PAGE_KOBO: Record<ColorMode, Record<PaperSize, number>> = {
  BW: { A4: 200_00, LETTER: 200_00, A3: 400_00 },
  COLOR: { A4: 300_00, LETTER: 300_00, A3: 600_00 },
};

export const CURRENCY = 'NGN';

export interface PricedItem {
  pagesSelected: number;
}

export interface Price {
  pagesPerCopy: number;
  totalPages: number;
  sheets: number;
  unitPriceKobo: number;
  totalKobo: number;
}

export function priceJob(
  items: readonly PricedItem[],
  settings: { colorMode: ColorMode; paperSize: PaperSize; copies: number; doubleSided: boolean },
): Price {
  const unitPriceKobo = PRICE_PER_PAGE_KOBO[settings.colorMode][settings.paperSize];
  const pagesPerCopy = items.reduce((sum, item) => sum + item.pagesSelected, 0);
  // Each document starts on a fresh sheet, so round up per document.
  const sheetsPerCopy = items.reduce(
    (sum, item) => sum + (settings.doubleSided ? Math.ceil(item.pagesSelected / 2) : item.pagesSelected),
    0,
  );
  const totalPages = pagesPerCopy * settings.copies;
  return {
    pagesPerCopy,
    totalPages,
    sheets: sheetsPerCopy * settings.copies,
    unitPriceKobo,
    totalKobo: totalPages * unitPriceKobo,
  };
}

export class PageRangeError extends Error {
  override name = 'PageRangeError';
}

const ALL = /^(all|all pages)?$/i;
const PART = /^(\d{1,5})(?:\s*-\s*(\d{1,5}))?$/;

/**
 * Reads a page range like "1-5, 8, 11-13" for a document with `pageCount`
 * pages. Returns how many pages it covers and a tidy version of it (null
 * when it means every page). Overlaps are counted once, so "1-3, 2-4"
 * charges for 4 pages, not 6.
 */
export function parsePageRange(input: string | undefined, pageCount: number): { pages: number; normalized: string | null } {
  const text = (input ?? '').trim();
  if (ALL.test(text)) return { pages: pageCount, normalized: null };

  const selected = new Set<number>();
  for (const rawPart of text.split(',')) {
    const part = rawPart.trim();
    if (!part) continue;
    const match = PART.exec(part);
    if (!match) throw new PageRangeError(`"${part}" isn't a page or range. Use something like 1-5, 8, 11-13.`);
    const start = Number(match[1]);
    const end = match[2] === undefined ? start : Number(match[2]);
    if (start < 1) throw new PageRangeError('Pages start at 1.');
    if (end < start) throw new PageRangeError(`"${part}" goes backwards. Write it as ${end}-${start}.`);
    if (end > pageCount) {
      throw new PageRangeError(
        `This document has ${pageCount} ${pageCount === 1 ? 'page' : 'pages'}, so page ${end} doesn't exist.`,
      );
    }
    for (let page = start; page <= end; page++) selected.add(page);
  }

  if (selected.size === 0) throw new PageRangeError('Choose at least one page.');
  if (selected.size === pageCount) return { pages: pageCount, normalized: null };
  return { pages: selected.size, normalized: compress([...selected].sort((a, b) => a - b)) };
}

function compress(pages: number[]): string {
  const parts: string[] = [];
  let start = pages[0]!;
  let previous = start;
  for (const page of [...pages.slice(1), Number.NaN]) {
    if (page === previous + 1) {
      previous = page;
      continue;
    }
    parts.push(start === previous ? String(start) : `${start}-${previous}`);
    start = page;
    previous = page;
  }
  return parts.join(', ');
}
