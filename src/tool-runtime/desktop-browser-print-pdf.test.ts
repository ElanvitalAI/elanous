import { test, expect } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { printPdfAction } from '../browser-shared/browser-agent-actions';
import { DESKTOP_BROWSER_RUNTIMES, setDesktopBrowserDeps } from './desktop-browser-runtimes';

const runtime = DESKTOP_BROWSER_RUNTIMES.find(r => r.id === 'desktop_browser_print_pdf')!;

test('prints selected pages and saves one PDF through the public runtime', async () => {
  const calls: unknown[] = [];
  const pdf = Buffer.from('%PDF-1.4\nmock PDF\n%%EOF');
  const dir = mkdtempSync(join(tmpdir(), 'print-pdf-test-'));
  try {
    mkdirSync(join(dir, '.elanous', 'desktop'), { recursive: true });
    writeFileSync(join(dir, '.elanous', 'desktop', 'browser-bridge.json'), JSON.stringify({ port: 12345, token: 'test-token' }));
    setDesktopBrowserDeps({ home: () => dir, pdfOutputDir: () => join(dir, 'outputs'), paneId: () => undefined, fetchImpl: async (url, init) => {
      expect(url).toBe('http://127.0.0.1:12345/v1/browser/printpdf');
      expect((init.headers as Record<string, string>).authorization).toBe('Bearer test-token');
      const args = JSON.parse(String(init.body));
      const result = await printPdfAction(async (method, params) => {
        calls.push([method, params]);
        return { data: pdf.toString('base64') };
      }, args);
      return Response.json({ ok: true, ...result });
    } });
    const formatted: Record<string, unknown> = await runtime.run({ pageRanges: '1-3,5' }, { surface: 'tui' });
    expect(calls).toEqual([['Page.printToPDF', { printBackground: true, pageRanges: '1-3,5' }]]);
    expect(formatted.ok).toBe(true);
    expect(formatted.path).toMatch(/\/outputs\/page-[\w-]+\.pdf$/);
    expect(readFileSync(formatted.path as string)).toEqual(pdf);
    expect(formatted.dataB64).toBeUndefined();
  } finally {
    setDesktopBrowserDeps(null);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('rejects bad page ranges and invalid PDF without reporting a saved file', async () => {
  let calls = 0;
  const cdp = async () => { calls++; return { data: 'not-pdf' }; };
  await expect(printPdfAction(cdp, { pageRanges: '../1' })).rejects.toThrow('pageRanges');
  expect(calls).toBe(0);
  await expect(printPdfAction(cdp, {})).rejects.toThrow('valid PDF');
  const dir = mkdtempSync(join(tmpdir(), 'print-pdf-bad-'));
  try {
    mkdirSync(join(dir, '.elanous', 'desktop'), { recursive: true });
    writeFileSync(join(dir, '.elanous', 'desktop', 'browser-bridge.json'), JSON.stringify({ port: 12345, token: 'token' }));
    setDesktopBrowserDeps({ home: () => dir, fetchImpl: async () => Response.json({ ok: true, dataB64: 'bad' }) });
    const result: Record<string, unknown> = await runtime.run({}, { surface: 'tui' });
    expect(result.ok).toBe(false);
    expect(result.code).toBe('bad-response');
    expect(result.path).toBeUndefined();
  } finally {
    setDesktopBrowserDeps(null);
    rmSync(dir, { recursive: true, force: true });
  }
});
