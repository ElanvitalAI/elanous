import { expect, test } from 'bun:test';
import { compareDocumentBoth, type DocumentPdf } from './document-both.js';

const bytes = new TextEncoder().encode('source');
const ports = (mac: DocumentPdf, windows: DocumentPdf) => ({
  readOriginal: async () => new Uint8Array(bytes),
  copyToWindows: async (filename: string, value: Uint8Array) => ({ filename, bytes: new Uint8Array(value) }),
  createMacPdf: async () => ({ ok: true as const, pdf: mac }),
  createWindowsPdf: async () => ({ ok: true as const, pdf: windows }),
});

test('equal pages are omitted and the original digest is preserved', async () => {
  const pdf: DocumentPdf = { pages: [{ number: 1, text: 'same', fonts: ['Aptos'] }] };
  const result = await compareDocumentBoth('source.docx', ports(pdf, pdf));
  expect(result.sentence).toBe('same');
  expect(result.differences).toEqual([]);
  expect(result.originalUnchanged).toBe(true);
  expect(result.originalSha256Before).toBe(result.originalSha256After);
});

test('font replacement and a moved line identify both page pairs', async () => {
  const mac: DocumentPdf = { pages: [
    { number: 1, text: 'same', lines: ['same'], fonts: ['Aptos'] },
    { number: 2, text: 'body', lines: ['body'], fonts: ['Aptos'] },
    { number: 3, text: 'signature', lines: ['signature'], fonts: ['Aptos'] },
  ] };
  const windows: DocumentPdf = { pages: [
    { number: 1, text: 'same', lines: ['same'], fonts: ['Aptos'] },
    { number: 2, text: 'body\nsignature', lines: ['body', 'signature'], fonts: ['Arial'] },
    { number: 3, text: '', lines: [], fonts: ['Arial'] },
  ] };
  const result = await compareDocumentBoth('source.docx', ports(mac, windows));
  expect(result.sentence).toBe('two pages differ');
  expect(result.differences.map(pair => [pair.macPage, pair.windowsPage])).toEqual([[2, 2], [3, 3]]);
  expect(result.differences[0]?.reasons).toContain('font replaced: Aptos → Arial');
  expect(result.differences[0]?.reasons).toContain('line moved from Mac page 3 to Windows page 2');
});

test('Windows open failure is explicit and measured pages stay unobserved', async () => {
  const pdf: DocumentPdf = { pages: [{ number: 1, text: 'same' }] };
  const result = await compareDocumentBoth('source.docx', {
    ...ports(pdf, pdf),
    createWindowsPdf: async () => ({ ok: false as const, reason: 'No application can open it' }),
  });
  expect(result.sentence).toBe('could not be opened there');
  expect(result.windowsOpen).toBe(false);
  expect(result.notObserved).toEqual(['Windows PDF not observed: No application can open it']);
});
