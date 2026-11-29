/** 150000 kobo → "N1,500.00". For messages; the frontend formats its own display. */
export function formatNaira(kobo: number): string {
  const naira = (kobo / 100).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `N${naira}`;
}

export const nairaToKobo = (naira: number) => naira * 100;
