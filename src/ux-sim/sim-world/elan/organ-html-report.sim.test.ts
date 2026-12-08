import { expect, test } from 'bun:test';
import { organHtmlReport } from './organ-html-report.js';

test('ORGAN-HTML-REPORT: a user-scope pack (no code) writes its HTML page through the built-in handler · the captain checks the page numbers against the sheet cells · the shelf offers an html artifact · an edited page and a claimed count are caught', async () => {
  const r = await organHtmlReport();
  expect([r.ok, r.reason ?? '', r.ok ? '' : JSON.stringify(r.observed)]).toEqual([true, '', '']);
  expect(r.observed.card).toMatchObject({ view: { preview: 'html', hasFile: true, ext: 'html', kind: 'page' } });
}, 60_000);
