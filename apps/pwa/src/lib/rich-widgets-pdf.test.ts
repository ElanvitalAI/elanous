// DESKTOP-CHAT-RICH-WIDGETS-3 r1 — a PDF card only for a bare path or URL, never for prose that ends in «.pdf».
import { expect, test } from 'bun:test';
import { mcpResultPdfs, pdfHref } from './rich-widgets';

test('bare paths and URLs are PDFs; sentences are not', () => {
  expect(pdfHref('report.pdf')).toBe('report.pdf');
  expect(pdfHref('./out/weekly report.pdf')).toBeNull();
  expect(pdfHref('/tmp/out/weekly.pdf')).toBe('/tmp/out/weekly.pdf');
  expect(pdfHref('~/Documents/weekly.pdf')).toBe('~/Documents/weekly.pdf');
  expect(pdfHref('https://example.test/a/report.pdf')).toBe('https://example.test/a/report.pdf');
  expect(pdfHref('See the attached report.pdf')).toBeNull();
  expect(pdfHref('Wrote 1 page to out.pdf')).toBeNull();
});

test('a tool result yields cards for path fields and lone URIs, not for log lines', () => {
  expect(mcpResultPdfs({ summary: 'Rendered 1 page to /tmp/out/weekly.pdf', file: { path: '/tmp/out/weekly.pdf', pageCount: 1 } }))
    .toEqual([{ href: '/tmp/out/weekly.pdf', pages: 1 }]);
});
