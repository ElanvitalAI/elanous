import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { listTemplateCatalog } from '../../../nexus/api/workflow-templates.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './SIX-WAYS-A-TEMPLATE-FOR-A-PILE-OF-PAPERS.js';

const ROOT = resolve(import.meta.dir, '../../../..');

test('pile-into-one-table.yaml is exposed in picker and registered green', () => {
  const yaml = readFileSync(join(ROOT, 'samples/workflows/templates/pile-into-one-table.yaml'), 'utf8');
  const doc = parse(yaml) as {
    name?: string;
    _meta?: { template?: { title?: string; description?: string } };
    nodes?: Array<{ id?: string; manualTrigger?: { fields?: Record<string, unknown> }; call?: string; scheduleTrigger?: unknown }>;
  };
  expect(doc.name).toBe('pile-into-one-table');
  expect(doc._meta?.template?.title).toBe('서류 더미를 한 표로');
  expect(doc._meta?.template?.description).toMatch(/[A-Za-z]{4,}/);
  expect(doc.nodes?.some((n) => n.call === 'union:map-reduce@^1')).toBe(true);
  expect(doc.nodes?.some((n) => n.scheduleTrigger !== undefined)).toBe(false);

  const catalog = listTemplateCatalog();
  expect(catalog.some((entry) => entry.id === 'pile-into-one-table' && entry.title === '서류 더미를 한 표로')).toBe(true);

  expect(readFileSync(join(ROOT, 'src/ux-sim/worlds/packs/graph/SIX-WAYS-A-TEMPLATE-FOR-A-PILE-OF-PAPERS.yaml'), 'utf8')).toContain(
    'id: SIX-WAYS-A-TEMPLATE-FOR-A-PILE-OF-PAPERS',
  );
  const expectDoc = JSON.parse(readFileSync(join(ROOT, 'src/ux-sim/worlds/expect/graph/SIX-WAYS-A-TEMPLATE-FOR-A-PILE-OF-PAPERS.json'), 'utf8')) as {
    entries?: Record<string, { expect?: string }>;
  };
  expect(expectDoc.entries?.['graph/SIX-WAYS-A-TEMPLATE-FOR-A-PILE-OF-PAPERS']?.expect).toBe('green');
});

for (const seed of [1, 2, 3]) {
  test(`graph/SIX-WAYS-A-TEMPLATE-FOR-A-PILE-OF-PAPERS passes for seed ${seed}`, async () => {
    const universeRoot = mkdtempSync(join(ROOT, 'pile-papers-scene-test-'));
    try {
      const ctx = {
        world: 'graph',
        scenarioId: 'SIX-WAYS-A-TEMPLATE-FOR-A-PILE-OF-PAPERS',
        seed,
        engine: 'graph',
        universeRoot,
        recorder: { event: () => {} },
        random: () => 0.5,
        device: () => {
          throw new Error('no device');
        },
      } as unknown as SimWorldScenarioContext;
      expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    } finally {
      rmSync(universeRoot, { recursive: true, force: true });
    }
  }, 120_000);
}
