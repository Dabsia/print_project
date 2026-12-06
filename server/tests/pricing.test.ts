import { describe, expect, it } from 'vitest';
import { PageRangeError, parsePageRange, priceJob } from '../src/modules/printJobs/pricing.js';

describe('page ranges', () => {
  it('treats blank and "All pages" as every page', () => {
    for (const input of [undefined, '', '  ', 'all', 'All pages', 'ALL PAGES']) {
      expect(parsePageRange(input, 24)).toEqual({ pages: 24, normalized: null });
    }
  });

  it('counts pages and tidies the range', () => {
    expect(parsePageRange('1-5, 8, 11-13', 24)).toEqual({ pages: 9, normalized: '1-5, 8, 11-13' });
    expect(parsePageRange(' 3 ,1-2,  10 - 12 ', 24)).toEqual({ pages: 6, normalized: '1-3, 10-12' });
    expect(parsePageRange('7', 24)).toEqual({ pages: 1, normalized: '7' });
  });

  it('charges overlapping pages once', () => {
    expect(parsePageRange('1-3, 2-4, 4', 10)).toEqual({ pages: 4, normalized: '1-4' });
  });

  it('calls a range covering every page "all pages"', () => {
    expect(parsePageRange('1-3, 4-5', 5)).toEqual({ pages: 5, normalized: null });
  });

  it('explains what is wrong with a bad range', () => {
    const problem = (input: string, pages = 10) => {
      try {
        parsePageRange(input, pages);
      } catch (err) {
        expect(err).toBeInstanceOf(PageRangeError);
        return (err as Error).message;
      }
      throw new Error('expected an error');
    };
    expect(problem('1-30')).toBe("This document has 10 pages, so page 30 doesn't exist.");
    expect(problem('2', 1)).toBe("This document has 1 page, so page 2 doesn't exist.");
    expect(problem('0-2')).toBe('Pages start at 1.');
    expect(problem('5-2')).toBe('"5-2" goes backwards. Write it as 2-5.');
    expect(problem('first page')).toContain("isn't a page or range");
    expect(problem('1-2-3')).toContain("isn't a page or range");
    expect(problem('-3')).toContain("isn't a page or range");
    expect(problem(',')).toBe('Choose at least one page.');
  });
});

describe('job prices', () => {
  const a4bw = { colorMode: 'BW', paperSize: 'A4', copies: 1, doubleSided: false } as const;

  it('charges per printed page side, in kobo', () => {
    expect(priceJob([{ pagesSelected: 3 }, { pagesSelected: 5 }], a4bw)).toEqual({
      pagesPerCopy: 8,
      totalPages: 8,
      sheets: 8,
      unitPriceKobo: 20_000,
      totalKobo: 160_000,
    });
  });

  it('multiplies by copies', () => {
    const price = priceJob([{ pagesSelected: 10 }], { ...a4bw, copies: 3 });
    expect(price).toMatchObject({ totalPages: 30, sheets: 30, totalKobo: 600_000 });
  });

  it('charges more for colour and A3', () => {
    expect(priceJob([{ pagesSelected: 1 }], { ...a4bw, colorMode: 'COLOR' }).unitPriceKobo).toBe(30_000);
    expect(priceJob([{ pagesSelected: 1 }], { ...a4bw, paperSize: 'A3' }).unitPriceKobo).toBe(40_000);
    expect(priceJob([{ pagesSelected: 1 }], { ...a4bw, colorMode: 'COLOR', paperSize: 'A3' }).unitPriceKobo).toBe(60_000);
    expect(priceJob([{ pagesSelected: 1 }], { ...a4bw, paperSize: 'LETTER' }).unitPriceKobo).toBe(20_000);
  });

  it('double-sided saves paper, not money; each document starts on a new sheet', () => {
    const price = priceJob([{ pagesSelected: 3 }, { pagesSelected: 1 }], { ...a4bw, doubleSided: true, copies: 2 });
    expect(price).toMatchObject({ totalPages: 8, sheets: 6, totalKobo: 160_000 });
  });
});
