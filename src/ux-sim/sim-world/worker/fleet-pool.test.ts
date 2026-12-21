// SIM-WORLD worker · UNIFIED-FLEET-POOL — every scene green over seeds 1..5 (each seed = a different completion order / chaos
// victims) and the pack registers the fifteen ids with green expectations. Literal ids (규칙 11).
import { describe, expect, test } from 'bun:test';
import { readSimWorldExpectTable } from '../expect-load.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { MATRIX_FAILURES, matrixCase, simWorldScenarios } from './fleet-pool.js';

const IDS = [
  'FLEET-POOL-60-MIXED', 'FLEET-POOL-ACCOUNT-PACING', 'FLEET-POOL-PARENT-CONTEXT', 'FLEET-POOL-BODY-BY-SHAPE', 'FLEET-POOL-HOST-DIES',
  'FLEET-POOL-DUPLICATE', 'FLEET-POOL-JOIN-MID-RUN', 'FLEET-POOL-LEAVE-MID-RUN', 'FLEET-POOL-MERGE-SPLIT', 'FLEET-POOL-GOING-AWAY',
  'FLEET-POOL-LEASE-EXPIRY', 'FLEET-POOL-CHAOS-30', 'FLEET-POOL-SIZE-BODIES', 'FLEET-POOL-SIZE-MIXED-PLAN', 'FLEET-POOL-CONTRACT-MATRIX',
];

function seeded(seed: number): () => number {
  let x = seed * 2654435761 >>> 0;
  return () => { x ^= x << 13; x >>>= 0; x ^= x >> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; };
}

describe('UNIFIED-FLEET-POOL sim pack', () => {
  test('the worker pack lists the fifteen scenes · each expected green', () => {
    const worlds = join(import.meta.dir, '../../worlds');
    const pack = parseYaml(readFileSync(join(worlds, 'sim-world-worker.yaml'), 'utf8')) as { scenarios: { id: string; module: string }[] };
    expect(pack.scenarios.filter((s) => s.module === 'src/ux-sim/sim-world/worker/fleet-pool.ts').map((s) => s.id)).toEqual(IDS);
    const table = readSimWorldExpectTable(join(worlds, 'sim-world-expect.json'));
    expect(IDS.map((id) => table.entries[`worker/${id}`]?.expect)).toEqual(IDS.map(() => 'green'));
    expect(simWorldScenarios.map((s) => s.id)).toEqual(IDS);
  });

  test('the contract matrix names eight failures', () => {
    expect([...MATRIX_FAILURES]).toEqual(['crash', 'host-offline', 'timeout', 'duplicate-result', 'parent-turn-ended', 'cancel-mid-run', 'account-throttled', 'test-universe-on-prod']);
  });

  for (const kind of ['in-process', 'child-harness', 'pod', 'hand-tab', 'hetero-cli'] as const) {
    test(`contract · ${kind}: crash → one failure note naming the body · 0 leases`, async () => {
      const r = await matrixCase(kind, 'crash');
      expect(r.got.slice(0, 4)).toEqual(r.want.slice(0, 4));
      expect(r.ranOnKind).toBe(kind);
    });
    test(`contract · ${kind}: cancel mid-run → «cancelled: user stop» once · 0 leases`, async () => {
      const r = await matrixCase(kind, 'cancel-mid-run');
      expect(r.got.slice(0, 4)).toEqual([false, 'cancelled: user stop', 1, 0]);
    });
  }

  for (const seed of [1, 2, 3, 4, 5]) {
    test(`seed ${seed}: all fifteen scenes green`, async () => {
      const results: Record<string, unknown> = {};
      for (const scene of simWorldScenarios) {
        results[scene.id] = await scene.run({
          world: 'worker', scenarioId: scene.id, seed, engine: 'legacy', universeRoot: '/nonexistent', random: seeded(seed),
          recorder: { event: () => {}, step: () => {} },
          device: () => { throw new Error('no device needed'); },
        } as never);
      }
      expect(results).toEqual(Object.fromEntries(IDS.map((id) => [id, { ok: true }])));
    });
  }
});
