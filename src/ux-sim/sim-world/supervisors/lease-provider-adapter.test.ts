import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './lease-provider-adapter.js';

test('LEASE-PROVIDER-ADAPTER sim-world scenes pass across seeds 1-4 on legacy and graph engines', async () => {
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['LEASE-PROVIDER-ADAPTER', 'LEASE-PROVIDER-ADAPTER-2', 'LEASE-PROVIDER-ADAPTER-3']);
  const root = mkdtempSync(join(tmpdir(), 'sim-vm-lease-'));
  try {
    const events: string[] = [];
    for (const scene of simWorldScenarios) {
      for (const engine of ['legacy', 'graph'] as const) {
        for (const seed of [1, 2, 3, 4]) {
          const ctx = { world: 'supervisors', scenarioId: scene.id, seed, engine, universeRoot: root, recorder: { event: (kind: string) => events.push(kind) },
            random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
          expect(await scene.run(ctx)).toEqual({ ok: true });
        }
      }
    }
    expect(events).toHaveLength(24); // 출처: 3 scenes × 2 engines × 4 seeds
  } finally { rmSync(root, { recursive: true, force: true }); }
});
