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

test('a decision without a recommendation in its source still renders, with the recommendation skipped', async () => {
  const { parseDecisionJson } = await import('./rich-widgets');
  const card = parseDecisionJson(JSON.stringify({ id: 'AI-B', title: 'AI-B GPU budget', background: ['GPU 140%'], options: [{ id: 'a', label: 'Approve' }, { id: 'b', label: 'Hold' }], recommendation: null, deadline: '2026-12-09T18:00:00+09:00' }));
  expect(card?.recommendation).toEqual({ skipped: true, reason: 'No recommendation in the source' });
  expect(parseDecisionJson(JSON.stringify({ title: 'x', background: [], options: [{ id: 'a', label: 'A' }], recommendation: { option: 'z', why: 'no such option' }, deadline: '2026-12-09T18:00:00+09:00' }))).toBeNull();
});

test('a decision block carrying several cards (array or one per line) renders each; one bad entry keeps the plain block', async () => {
  const { parseDecisionBlock } = await import('./rich-widgets');
  const c = (id: string) => ({ id, title: id, background: ['b'], options: [{ id: 'a', label: 'A' }], recommendation: { option: 'a', why: 'w' }, deadline: '2026-12-09T18:00:00+09:00' });
  expect(parseDecisionBlock(JSON.stringify([c('x'), c('y')])).map(d => d.id)).toEqual(['x', 'y']);
  expect(parseDecisionBlock([c('x'), c('y'), c('z')].map(v => JSON.stringify(v)).join('\n')).map(d => d.id)).toEqual(['x', 'y', 'z']);
  expect(parseDecisionBlock([JSON.stringify(c('x')), '{"title":""}'].join('\n'))).toEqual([]);
});
