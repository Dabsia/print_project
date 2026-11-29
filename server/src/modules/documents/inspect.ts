import { PDFDocument } from 'pdf-lib';
import { AppError } from '../../lib/errors.js';

export const SUPPORTED_TYPES = ['application/pdf', 'image/jpeg', 'image/png'] as const;
export type SupportedType = (typeof SUPPORTED_TYPES)[number];

/** More pages than any real print job; anything bigger is refused before pricing. */
export const MAX_PAGES = 2000;

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PDF_HEADER = Buffer.from('%PDF-');
const ENCRYPT_MARKER = Buffer.from('/Encrypt');

/**
 * Works out the file type from its first bytes. The Content-Type and file
 * name the browser sends can say anything, so they are ignored.
 */
export function detectType(bytes: Buffer): SupportedType | null {
  // The PDF spec lets the header start anywhere in the first 1024 bytes.
  const pdfAt = bytes.subarray(0, 1024).indexOf(PDF_HEADER);
  if (pdfAt !== -1) return 'application/pdf';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return 'image/png';
  return null;
}

/** Counts the pages to print. An image is one page. */
export async function countPages(bytes: Buffer, type: SupportedType): Promise<number> {
  if (type !== 'application/pdf') return 1;

  let pages: number;
  try {
    // Many PDFs (journal articles, university forms) are "encrypted" only to
    // stop copying, and open without a password. Their page tree is still
    // readable, so they're accepted. Files that really need a password to
    // open can't be read here and are refused below.
    const pdf = await PDFDocument.load(bytes, {
      ignoreEncryption: true,
      updateMetadata: false,
      throwOnInvalidObject: false,
    });
    // Reading the page tree can fail on a damaged file even when loading didn't.
    pages = pdf.getPageCount();
  } catch {
    if (bytes.includes(ENCRYPT_MARKER)) {
      throw new AppError(
        422,
        'PROTECTED_DOCUMENT',
        'This PDF is password-protected. Remove the password, then upload it again.',
      );
    }
    throw unreadable();
  }

  if (!Number.isInteger(pages) || pages < 1) throw unreadable();
  if (pages > MAX_PAGES) {
    throw new AppError(422, 'TOO_MANY_PAGES', `Documents can have up to ${MAX_PAGES} pages. Split it into smaller files.`);
  }
  return pages;
}

function unreadable(): AppError {
  return new AppError(422, 'UNREADABLE_DOCUMENT', 'We could not read this file. It may be damaged; try saving it as a PDF again.');
}

const EXTENSION: Record<SupportedType, string> = {
  'application/pdf': '.pdf',
  'image/jpeg': '.jpg',
  'image/png': '.png',
};

const MAX_NAME_LENGTH = 200;

/**
 * Cleans the file name the browser sent. It's only ever shown back to the
 * student, but it still goes in headers and the UI, so control characters,
 * path separators and text-direction tricks ("invoice‮fdp.exe") are removed.
 */
export function cleanFileName(raw: string | undefined, type: SupportedType): string {
  let name = '';
  if (raw) {
    try {
      name = decodeURIComponent(raw);
    } catch {
      name = raw;
    }
  }
  name = name
    .normalize('NFC')
    // oxlint-disable-next-line no-control-regex -- removing control characters is the point
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, '')
    .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/[\\/:*?"<>|]/g, '_')
    .trim();

  if (!name || /^\.+$/.test(name)) return `document${EXTENSION[type]}`;

  if (name.length > MAX_NAME_LENGTH) {
    const dot = name.lastIndexOf('.');
    const ext = dot > 0 && name.length - dot <= 10 ? name.slice(dot) : '';
    name = name.slice(0, MAX_NAME_LENGTH - ext.length) + ext;
  }
  return name;
}

/** A Content-Disposition value that works for any file name, including non-English ones. */
export function contentDisposition(name: string): string {
  const fallback = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}
