import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { resolveSimKitPackRef } from '../../simkit/pack-ref.js';
import { runSimWorlds } from '../kernel.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../world-registry.js';
import { simWorldScenarios } from './promise-kept-m5-captain-fanout-smart-router.js';

test('PROMISE-KEPT-M5-CAPTAIN-FANOUT-SMART-ROUTER pack, expect, and scenario registration are wired', () => {
  expect(simWorldScenarios.map(s => s.id)).toEqual(['PROMISE-KEPT-M5-CAPTAIN-FANOUT-SMART-ROUTER']);

  const packYaml = parseYaml(
    readFileSync(join(DEFAULT_SIM_WORLD_PACK_ROOT, 'packs', 'elan-organ', 'promise-kept-m5-captain-fanout-smart-router.yaml'), 'utf8'),
  ) as { schema?: number; world?: string; scenarios?: Array<{ id?: string; module?: string }> };
  expect(packYaml).toEqual({
    schema: 1,
    world: 'elan-organ',
    scenarios: [{
      id: 'PROMISE-KEPT-M5-CAPTAIN-FANOUT-SMART-ROUTER',
      module: 'src/ux-sim/sim-world/elan-organ/promise-kept-m5-captain-fanout-smart-router.ts',
    }],
  });

  const expectShard = JSON.parse(
    readFileSync(join(DEFAULT_SIM_WORLD_PACK_ROOT, 'expect', 'elan-organ', 'promise-kept-m5-captain-fanout-smart-router.json'), 'utf8'),
  ) as { schema?: number; entries?: Record<string, { expect?: string; greenSince?: string }> };
  expect(expectShard.schema).toBe(1);
  expect(expectShard.entries?.['elan-organ/PROMISE-KEPT-M5-CAPTAIN-FANOUT-SMART-ROUTER']).toMatchObject({
    expect: 'green',
    greenSince: '2026-12-28 PROMISE-KEPT-M5-CAPTAIN-FANOUT-SMART-ROUTER',
  });

  expect(resolveSimKitPackRef('elan-organ/PROMISE-KEPT-M5-CAPTAIN-FANOUT-SMART-ROUTER')).toEqual({
    ref: 'elan-organ/PROMISE-KEPT-M5-CAPTAIN-FANOUT-SMART-ROUTER',
    world: 'elan-organ',
    scenes: ['PROMISE-KEPT-M5-CAPTAIN-FANOUT-SMART-ROUTER'],
    kind: 'scene',
  });
});

test('PROMISE-KEPT-M5-CAPTAIN-FANOUT-SMART-ROUTER passes for seeds 1..3', async () => {
  const root = mkdtempSync(join(tmpdir(), 'promise-kept-m5-captain-'));
  try {
    for (const seed of [1, 2, 3]) {
      const result = await runSimWorlds({
        worldId: 'elan-organ',
        only: 'PROMISE-KEPT-M5-CAPTAIN-FANOUT-SMART-ROUTER',
        engine: 'graph',
        seed,
        runId: `promise-kept-fanout-${seed}`,
        stateRoot: root,
        expectBaseFile: null,
        isolate: 'inline',
      });
      expect(result.scenarios.map(r => [r.verdict, r.diffFirstLine])).toEqual([['pass', null]]);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 90000);
