import { expect, test } from 'bun:test';
import { realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { withInstalledTestPlugin } from '../fixtures/install-test-plugin.js';
import { defaultCapabilityRegistryForGraph } from '../plugin-graph-providers.js';
import { lastJsonObject, runGraph } from '../runner.js';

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
