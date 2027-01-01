import { createHash } from 'node:crypto';

export interface DocumentPdfPage {
  readonly number: number;
  readonly text: string;
  readonly lines?: readonly string[];
  readonly fonts?: readonly string[];
  readonly clippedWords?: readonly string[];
}

export interface DocumentPdf {
  readonly pages: readonly DocumentPdfPage[];
  readonly app?: string;
}

export type DocumentPdfAttempt =
  | { readonly ok: true; readonly pdf: DocumentPdf }
  | { readonly ok: false; readonly reason: string };

export interface WindowsDocumentCopy {
  readonly filename: string;
  readonly bytes: Uint8Array;
}

export interface DocumentBothPorts {
  readOriginal(file: string): Uint8Array | Promise<Uint8Array>;
  copyToWindows(file: string, bytes: Uint8Array): WindowsDocumentCopy | Promise<WindowsDocumentCopy>;
  createMacPdf(file: string, bytes: Uint8Array): DocumentPdfAttempt | Promise<DocumentPdfAttempt>;
  createWindowsPdf(copy: WindowsDocumentCopy): DocumentPdfAttempt | Promise<DocumentPdfAttempt>;
}

export interface DocumentPagePair {
  readonly macPage: number | null;
  readonly windowsPage: number | null;
  readonly reasons: readonly string[];
}

export interface DocumentBothComparison {
  readonly summary: 'same' | 'two pages differ' | 'could not be opened there';
  readonly sentence: 'same' | 'two pages differ' | 'could not be opened there';
  readonly originalSha256Before: string;
  readonly originalSha256After: string;
  readonly originalUnchanged: boolean;
  readonly pageCount: { readonly mac: number | null; readonly windows: number | null };
  readonly pagePairs: readonly DocumentPagePair[];
  readonly differences: readonly DocumentPagePair[];
  readonly notObserved: readonly string[];
  readonly windowsOpen: boolean;
  readonly macOpen: boolean;
}

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const clone = (bytes: Uint8Array): Uint8Array => new Uint8Array(bytes);
const unique = (values: readonly string[]): string[] => [...new Set(values.filter(Boolean))];

function pageLines(page: DocumentPdfPage): readonly string[] {
  return page.lines ?? page.text.split(/\r?\n/u).map(line => line.trim()).filter(Boolean);
}

function fontReason(mac: DocumentPdfPage, windows: DocumentPdfPage): string | null {
  const macFonts = unique(mac.fonts ?? []);
  const windowsFonts = unique(windows.fonts ?? []);
  if (JSON.stringify(macFonts) === JSON.stringify(windowsFonts)) return null;
  const removed = macFonts.filter(font => !windowsFonts.includes(font));
  const added = windowsFonts.filter(font => !macFonts.includes(font));
  if (removed.length && added.length) return `font replaced: ${removed.join(', ')} → ${added.join(', ')}`;
  if (added.length) return `font observed only on Windows: ${added.join(', ')}`;
  if (removed.length) return `font observed only on Mac: ${removed.join(', ')}`;
  return 'font observations differ';
}

function movedLineReasons(
  index: number,
  macPages: readonly DocumentPdfPage[],
  windowsPages: readonly DocumentPdfPage[],
  mac: DocumentPdfPage,
  windows: DocumentPdfPage,
): string[] {
  const reasons: string[] = [];
  const macLines = pageLines(mac);
  const windowsLines = pageLines(windows);
  const macPrevious = macPages[index - 1] ? pageLines(macPages[index - 1]!) : [];
  const windowsPrevious = windowsPages[index - 1] ? pageLines(windowsPages[index - 1]!) : [];
  const macNext = macPages[index + 1] ? pageLines(macPages[index + 1]!) : [];
  const windowsNext = windowsPages[index + 1] ? pageLines(windowsPages[index + 1]!) : [];
  for (const line of macLines) {
    if (windowsLines.includes(line)) continue;
    if (windowsNext.includes(line)) reasons.push(`line moved from Mac page ${mac.number} to Windows page ${windowsPages[index + 1]!.number}`);
    if (windowsPrevious.includes(line)) reasons.push(`line moved from Mac page ${mac.number} to Windows page ${windowsPages[index - 1]!.number}`);
  }
  for (const line of windowsLines) {
    if (macLines.includes(line)) continue;
    if (macNext.includes(line)) reasons.push(`line moved from Mac page ${macPages[index + 1]!.number} to Windows page ${windows.number}`);
    if (macPrevious.includes(line)) reasons.push(`line moved from Mac page ${macPages[index - 1]!.number} to Windows page ${windows.number}`);
  }
  return unique(reasons);
}

function comparePages(macPages: readonly DocumentPdfPage[], windowsPages: readonly DocumentPdfPage[]): DocumentPagePair[] {
  const pairs: DocumentPagePair[] = [];
  const count = Math.max(macPages.length, windowsPages.length);
  for (let index = 0; index < count; index += 1) {
    const mac = macPages[index];
    const windows = windowsPages[index];
    if (!mac || !windows) {
      pairs.push({
        macPage: mac?.number ?? null,
        windowsPage: windows?.number ?? null,
        reasons: [`page exists only on ${mac ? 'Mac' : 'Windows'}`],
      });
      continue;
    }
    const reasons: string[] = [];
    const fonts = fontReason(mac, windows);
    if (fonts) reasons.push(fonts);
    const clipped = unique([...(mac.clippedWords ?? []), ...(windows.clippedWords ?? [])]);
    if (clipped.length) reasons.push(`clipped word observed: ${clipped.join(', ')}`);
    reasons.push(...movedLineReasons(index, macPages, windowsPages, mac, windows));
    if (mac.text !== windows.text && !reasons.some(reason => reason.startsWith('line moved'))) reasons.push('text differs between the two PDFs');
    if (reasons.length) pairs.push({ macPage: mac.number, windowsPage: windows.number, reasons: unique(reasons) });
  }
  return pairs;
}

function closedResult(before: string, after: string, notObserved: readonly string[], macOpen: boolean, windowsOpen: boolean, pageCount: DocumentBothComparison['pageCount'], pagePairs: readonly DocumentPagePair[]): DocumentBothComparison {
  const unchanged = before === after;
  return {
    summary: 'could not be opened there',
    sentence: 'could not be opened there',
    originalSha256Before: before,
    originalSha256After: after,
    originalUnchanged: unchanged,
    pageCount,
    pagePairs,
    differences: pagePairs,
    notObserved,
    windowsOpen,
    macOpen,
  };
}

/** Copy a document to Windows, render both copies through injected app ports, and compare measured PDF pages. */
export async function compareDocumentBoth(file: string, ports: DocumentBothPorts): Promise<DocumentBothComparison> {
  const original = clone(await ports.readOriginal(file));
  const before = sha256(original);
  const macAttempt = await ports.createMacPdf(file, clone(original));
  const copy = await ports.copyToWindows(file, clone(original));
  const windowsAttempt = await ports.createWindowsPdf({ filename: copy.filename, bytes: clone(copy.bytes) });
  const after = sha256(await ports.readOriginal(file));
  const notObserved: string[] = [];
  if (!macAttempt.ok) {
    const reason = (macAttempt as Extract<DocumentPdfAttempt, { readonly ok: false }>).reason;
    notObserved.push(`Mac PDF not observed: ${reason}`);
  }
  if (!windowsAttempt.ok) {
    const reason = (windowsAttempt as Extract<DocumentPdfAttempt, { readonly ok: false }>).reason;
    notObserved.push(`Windows PDF not observed: ${reason}`);
  }
  if (!macAttempt.ok || !windowsAttempt.ok) {
    return closedResult(before, after, notObserved, macAttempt.ok, windowsAttempt.ok,
      { mac: macAttempt.ok ? macAttempt.pdf.pages.length : null, windows: windowsAttempt.ok ? windowsAttempt.pdf.pages.length : null }, []);
  }
  const pagePairs = comparePages(macAttempt.pdf.pages, windowsAttempt.pdf.pages);
  if (before !== after) notObserved.push(`original digest changed: expected ${before}, observed ${after}`);
  const different = pagePairs.length > 0;
  return {
    summary: different ? 'two pages differ' : 'same',
    sentence: different ? 'two pages differ' : 'same',
    originalSha256Before: before,
    originalSha256After: after,
    originalUnchanged: before === after,
    pageCount: { mac: macAttempt.pdf.pages.length, windows: windowsAttempt.pdf.pages.length },
    pagePairs,
    differences: pagePairs,
    notObserved,
    windowsOpen: true,
    macOpen: true,
  };
}

export const documentBoth = compareDocumentBoth;
