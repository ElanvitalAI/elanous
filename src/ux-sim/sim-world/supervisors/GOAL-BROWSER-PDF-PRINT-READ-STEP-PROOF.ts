import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runBrowserPdfRecipe } from '../../../browser-world/pdf-recipe.js';
import { parseWorldPolicy } from '../../../browser-world/policy.js';
import { StepLedger } from '../../../browser-world/receipts.js';
import { printPdfAction } from '../../../browser-shared/browser-agent-actions.js';
import { setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes.js';
import type { SimWorldScenario } from '../types.js';

// A real one-page PDF with a text stream; the PDF parser is never mocked.
function pdf(text: string) {
  const stream = `BT /F1 12 Tf 20 100 Td (${text}) Tj ET`;
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`];
  let body = '%PDF-1.4\n';
  const offsets = objects.map((o, i) => { const offset = body.length; body += `${i + 1} 0 obj\n${o}\nendobj\n`; return offset; });
  const xref = body.length;
  body += `xref\n0 6\n0000000000 65535 f \n${offsets.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  return Buffer.from(body + `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-BROWSER-PDF-PRINT-READ-STEP-PROOF',
  title: 'Print one PDF, read its saved bytes, and retain two step receipts',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'pdf-recipe-'));
    const bytes = pdf(`Receipt page ${ctx.seed}`);
    let response = bytes;
    let reject = false;
    const calls: unknown[] = [];
    try {
      mkdirSync(join(root, '.elanous', 'desktop'), { recursive: true });
      writeFileSync(join(root, '.elanous', 'desktop', 'browser-bridge.json'), JSON.stringify({ port: 12345, token: 'sim-token' }));
      setDesktopBrowserDeps({ home: () => root, paneId: () => undefined, pdfOutputDir: () => join(root, 'outputs'),
        fetchImpl: async (_url, init) => {
          if (reject) return Response.json({ ok: false, code: 'unavailable' });
          const result = await printPdfAction(async (method, args) => {
            calls.push([method, args]);
            return { data: response.toString('base64') };
          }, JSON.parse(String(init.body)));
          return Response.json({ ok: true, ...result });
        } });
      const result = await runBrowserPdfRecipe({ pageRanges: '1' }, root);
      const ledger = new StepLedger(root, parseWorldPolicy());
      const rows = ledger.list({ run: result.run }).reverse();
      const observedSteps = rows.map(r => `${r.action}:${r.status}`).join(',');
      if (!result.ok || !result.text?.includes(`Receipt page ${ctx.seed}`) || observedSteps !== 'print_pdf:ok,read_pdf:ok') {
        return { ok: false, diff: `Expected successful print and read receipts and text Receipt page ${ctx.seed}; observed ok=${result.ok}, text=${JSON.stringify(result.text)}, steps=${observedSteps}` };
      }
      if (!result.ok || !result.path || !result.text?.includes(`Receipt page ${ctx.seed}`) || result.pages !== 1
        || !readFileSync(result.path).equals(bytes) || readdirSync(join(root, 'outputs')).length !== 1
        || rows.map(r => `${r.action}:${r.status}`).join(',') !== 'print_pdf:ok,read_pdf:ok'
        || rows[1]?.input !== result.path || JSON.parse(rows[1]!.result).path !== result.path
        || JSON.stringify(calls) !== JSON.stringify([['Page.printToPDF', { printBackground: true, pageRanges: '1' }]])) {
        return { ok: false, diff: 'Saved PDF, parsed text, range, or linked receipts differ.' };
      }
      const repeated = await runBrowserPdfRecipe({ pageRanges: '1' }, root);
      const repeatedRows = ledger.list({ run: repeated.run }).reverse();
      if (!repeated.ok || repeated.run === result.run || !repeated.path || repeated.path === result.path
        || !readFileSync(repeated.path).equals(bytes) || repeated.pages !== 1
        || repeatedRows.map(r => `${r.action}:${r.status}`).join(',') !== 'print_pdf:ok,read_pdf:ok'
        || repeatedRows[1]?.input !== repeated.path || readdirSync(join(root, 'outputs')).length !== 2) {
        return { ok: false, diff: 'Repeated recipe did not retain its own PDF and two linked receipts.' };
      }
      response = Buffer.from('%PDF-1.4\nbroken');
      const broken = await runBrowserPdfRecipe({}, root);
      const brokenRows = ledger.list({ run: broken.run });
      const brokenSteps = brokenRows.map(r => `${r.action}:${r.status}`).join(',');
      if (broken.ok || brokenSteps !== 'read_pdf:failed,print_pdf:ok') {
        return { ok: false, diff: `Expected broken PDF read failure without a read success receipt; observed ok=${broken.ok}, steps=${brokenSteps}` };
      }
      if (broken.ok || broken.step !== 'read_pdf' || !broken.path
        || ledger.list({ run: broken.run }).map(r => r.status).join(',') !== 'failed,ok') {
        return { ok: false, diff: 'Read failure lost the saved artifact or failed receipt.' };
      }
      response = Buffer.alloc(0);
      const empty = await runBrowserPdfRecipe({}, root);
      const emptySteps = ledger.list({ run: empty.run }).map(r => `${r.action}:${r.status}`).join(',');
      if (empty.ok || emptySteps !== 'print_pdf:failed') {
        return { ok: false, diff: `Expected empty PDF print failure without a success receipt; observed ok=${empty.ok}, steps=${emptySteps}` };
      }
      reject = true;
      const refused = await runBrowserPdfRecipe({}, root);
      if (refused.ok || refused.step !== 'print_pdf' || ledger.list({ run: refused.run }).length !== 1) {
        return { ok: false, diff: 'Print refusal continued into reading.' };
      }
      ctx.recorder.event('pdf-recipe', { saved: 1, read: 1, receipts: rows.length, readFailure: broken.code, printFailure: refused.code });
      return { ok: true };
    } finally {
      setDesktopBrowserDeps(null);
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
