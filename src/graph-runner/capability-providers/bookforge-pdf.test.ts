import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { runTailFixture } from './bookforge-tail-fixture.js';
import { join, resolve } from 'node:path';
import { withInstalledTestPlugin } from '../fixtures/install-test-plugin.js';
import { defaultCapabilityRegistryForGraph } from '../plugin-graph-providers.js';
import { lastJsonObject, runGraph } from '../runner.js';

for (const existing of [false, true]) {
  test(`unrepairable tail reports page and retained draft for ${existing ? 'existing book' : 'new manuscript'}`, () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'bookforge-tail-')));
    try {
      const { result, calls } = runTailFixture(root, existing);
      const book = join(root, existing ? 'existing' : 'output/book');
      const draft = join(book, 'draft/book.pdf');
      expect(calls.slice(-5)).toEqual(['build.py', 'qc_gate.py', 'refit.py', 'build.py', 'qc_gate.py']);
      expect(result).toMatchObject({ ok: false, pdf: null, pages: 0, qc_pass: false, gate_report: join(book, 'gate-report.json') });
      expect(result.why).toContain('G14-A, G7-TAIL');
      expect(result.why).toContain('page 7');
      expect(result.why).toContain(draft);
      expect(result.why).not.toContain('.bookforge-stage-');
      expect(readFileSync(draft, 'utf8')).toBe('%PDF-draft');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}

test('installed Bookforge PDF graph publishes a structured manuscript refusal', async () => {
  await withInstalledTestPlugin(resolve(import.meta.dir, '../../../plugins/bookforge'), async installed => {
    const file = join(installed, 'graphs/pdf.yaml');
    const capabilityProviders = await defaultCapabilityRegistryForGraph(file);
    expect(capabilityProviders.providers.map(provider => [...provider.provides])).toEqual([['bookforge.pdf@1']]);

    const outDir = join(installed, 'output');
    const run = await runGraph(file, {
      input: { manuscript: join(installed, 'missing.md'), outDir, style: 'business' },
      deps: { root: join(installed, 'runs'), capabilityProviders },
      quiet: true,
    });
    const render = run.nodes.find(node => node.nodeId === 'render');
    expect(run.status).toBe('failed');
    expect(lastJsonObject(render?.output)).toMatchObject({ outcome: 'failed', result: {
      ok: false, pdf: null, pages: 0, qc_pass: false, gate_report: null,
      // the renderer reports a resolved path — macOS gate checkouts live under /var → /private/var (12-07 #43847 pregate RED)
      book_dir: join(realpathSync(installed), 'output', 'book'),
      why: 'Manuscript must be an existing Markdown file or Bookforge book directory',
    } });
  });
});
