// Done-when: The browser tool saves one PDF under outputs and returns its path.
// Done-when: The requested page range reaches the browser print command.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { printPdfAction } from '../../../browser-shared/browser-agent-actions.js';
import { DESKTOP_BROWSER_RUNTIMES, setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-PRINT-SAVE-PDF',
  title: 'Save browser print as a PDF in outputs',
  async run(ctx) {
    const root = ctx.universeRoot;
    const previous = process.cwd();
    const pdf = Buffer.from('%PDF-1.4\nsimulated page\n%%EOF');
    const calls: unknown[] = [];
    const runtime = DESKTOP_BROWSER_RUNTIMES.find((r) => r.id === 'desktop_browser_print_pdf');
    if (!runtime) return { ok: false, reason: 'print PDF runtime missing', diff: 'desktop_browser_print_pdf was not registered' };
    try {
      mkdirSync(join(root, '.elanous', 'desktop'), { recursive: true });
      writeFileSync(join(root, '.elanous', 'desktop', 'browser-bridge.json'), JSON.stringify({ port: 12345, token: 'sim-token' }));
      process.chdir(root);
      setDesktopBrowserDeps({ home: () => root, paneId: () => undefined, fetchImpl: async (_url, init) => {
        const result = await printPdfAction(async (method, params) => {
          calls.push([method, params]);
          return { data: pdf.toString('base64') };
        }, JSON.parse(String(init.body)));
        return Response.json({ ok: true, ...result });
      } });
      const result: Record<string, unknown> = await runtime.run({ pageRanges: '1-3,5' }, { surface: 'tui' });
      const path = typeof result.path === 'string' ? result.path : '';
      const files = readdirSync(join(root, 'outputs'));
      const correct = result.ok === true && path.startsWith(`${join(root, 'outputs')}/`) && files.length === 1 && path.endsWith(`/${files[0]}`) && readFileSync(path).equals(pdf) && result.dataB64 === undefined && JSON.stringify(calls) === JSON.stringify([['Page.printToPDF', { printBackground: true, pageRanges: '1-3,5' }]]);
      ctx.recorder.event('print-pdf', { ok: result.ok, path, files: files.length, calls });
      if (!correct) return { ok: false, reason: 'PDF output, page range, or returned path did not match', diff: JSON.stringify({ result, files, calls }) };
      return { ok: true };
    } finally {
      setDesktopBrowserDeps(null);
      process.chdir(previous);
    }
  },
}];
