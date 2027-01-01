import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { resolveSimKitPackRef } from '../../simkit/pack-ref.js';
import { runSimWorlds } from '../kernel.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../world-registry.js';
import { simWorldScenarios } from './PROMISE-KEPT-M5-SAME-FAILURE-LESSON-APPLY.js';

test('PROMISE-KEPT-M5-SAME-FAILURE-LESSON-APPLY pack, expect, and scenario registration are wired', () => {
  expect(simWorldScenarios.map(s => s.id)).toEqual(['PROMISE-KEPT-M5-SAME-FAILURE-LESSON-APPLY']);

  const packYaml = parseYaml(
    readFileSync(join(DEFAULT_SIM_WORLD_PACK_ROOT, 'packs', 'elan-organ', 'PROMISE-KEPT-M5-SAME-FAILURE-LESSON-APPLY.yaml'), 'utf8'),
  ) as { schema?: number; world?: string; scenarios?: Array<{ id?: string; module?: string }> };
  expect(packYaml).toEqual({
    schema: 1,
    world: 'elan-organ',
    scenarios: [{
      id: 'PROMISE-KEPT-M5-SAME-FAILURE-LESSON-APPLY',
      module: 'src/ux-sim/sim-world/elan-organ/PROMISE-KEPT-M5-SAME-FAILURE-LESSON-APPLY.ts',
    }],
  });

  const expectShard = JSON.parse(
    readFileSync(join(DEFAULT_SIM_WORLD_PACK_ROOT, 'expect', 'elan-organ', 'PROMISE-KEPT-M5-SAME-FAILURE-LESSON-APPLY.json'), 'utf8'),
  ) as { schema?: number; entries?: Record<string, { expect?: string; greenSince?: string }> };
  expect(expectShard.schema).toBe(1);
  expect(expectShard.entries?.['elan-organ/PROMISE-KEPT-M5-SAME-FAILURE-LESSON-APPLY']).toMatchObject({
    expect: 'green',
    greenSince: '2026-12-29 PROMISE-KEPT-M5-SAME-FAILURE-LESSON-APPLY',
  });

  expect(resolveSimKitPackRef('elan-organ/PROMISE-KEPT-M5-SAME-FAILURE-LESSON-APPLY')).toEqual({
    ref: 'elan-organ/PROMISE-KEPT-M5-SAME-FAILURE-LESSON-APPLY',
    world: 'elan-organ',
    scenes: ['PROMISE-KEPT-M5-SAME-FAILURE-LESSON-APPLY'],
    kind: 'shard',
  });
});

for (const seed of [1, 2, 3]) {
  test(`PROMISE-KEPT-M5-SAME-FAILURE-LESSON-APPLY seed=${seed}`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'promise-kept-m5-same-failure-'));
    try {
      const result = await runSimWorlds({ worldId: 'elan-organ', only: 'PROMISE-KEPT-M5-SAME-FAILURE-LESSON-APPLY', engine: 'graph', seed,
        runId: `promise-kept-m5-same-failure-${seed}`, stateRoot: root, expectBaseFile: null, isolate: 'inline' });
      expect(result.scenarios.map(row => [row.engine, row.verdict, row.diffFirstLine])).toEqual([
        ['graph', 'pass', null],
      ]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 120_000);
}
