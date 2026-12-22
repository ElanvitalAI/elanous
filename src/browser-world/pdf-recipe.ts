import { randomUUID } from 'node:crypto';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { extractPdf } from '../extractors.js';
import { DESKTOP_BROWSER_RUNTIMES } from '../tool-runtime/desktop-browser-runtimes.js';
import { parseWorldPolicy } from './policy.js';
import { StepLedger } from './receipts.js';

/** A fixed two-step recipe: the reader only consumes the file saved by this run. */
export async function runBrowserPdfRecipe(
  options: { instance?: string; pageRanges?: string },
  configDir = getElanousConfigDir(),
) {
  const ledger = new StepLedger(configDir, parseWorldPolicy());
  const run = randomUUID();
  const receipts: string[] = [];
  let action = 'print_pdf';
  let path: string | undefined;
  let started = performance.now();
  const record = (status: 'ok' | 'failed', result: string) => {
    receipts.push(ledger.record({ run, surface: 'cli', kind: 'act', action,
      url: '', title: 'Print and read PDF', input: action === 'print_pdf' ? (options.pageRanges ?? '') : (path ?? ''),
      status, result, ms: performance.now() - started }).id);
  };
  try {
    const runtime = DESKTOP_BROWSER_RUNTIMES.find(r => r.id === 'desktop_browser_print_pdf')!;
    const saved: Record<string, unknown> = await runtime.run({ ...options }, { surface: 'tui' });
    if (saved.ok !== true || typeof saved.path !== 'string') {
      record('failed', 'PDF was not saved. Check the browser and retry.');
      return { ok: false, run, step: action, receipts, code: saved.code ?? 'print-failed' };
    }
    path = saved.path;
    record('ok', path);
    action = 'read_pdf';
    started = performance.now();
    const read = await extractPdf(path);
    // Receipts store metadata, never the document contents.
    record('ok', JSON.stringify({ path, pages: read.meta?.pages, bytes: read.extractedBytes, truncated: read.truncated }));
    return { ok: true, run, path, receipts, text: read.text, pages: read.meta?.pages, truncated: read.truncated };
  } catch {
    record('failed', action === 'read_pdf'
      ? 'PDF saved but reading failed. Retry reading the saved file.'
      : 'PDF printing failed. Check the browser before retrying.');
    return { ok: false, run, step: action, path, receipts, code: action === 'read_pdf' ? 'read-failed' : 'print-failed' };
  }
}
