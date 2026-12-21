import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-FLEET-CANARY-OBSERVE-DELAY-SCENE-PROOF.js';
import { simWorldScenarios as repair } from './GOAL-REPAIR-48704-PROOF.js';

for (const [id, scenarios] of [
  ['GOAL-FLEET-CANARY-OBSERVE-DELAY-SCENE-PROOF', simWorldScenarios],
  ['GOAL-REPAIR-48704-PROOF', repair],
] as const) {
  test(`supervisors/${id} sim scenario passes and matches shard`, async () => {
    const root = resolve(import.meta.dir, '../../../..');
    expect(readFileSync(join(root, `src/ux-sim/worlds/packs/supervisors/${id}.yaml`), 'utf8')).toContain(`id: ${id}`);
    const doc = JSON.parse(readFileSync(join(root, `src/ux-sim/worlds/expect/supervisors/${id}.json`), 'utf8')) as { entries?: Record<string, { expect?: string }> };
    expect(doc.entries?.[`supervisors/${id}`]?.expect).toBe('green');
    expect(scenarios.map((s) => s.id)).toEqual([id]);
    const universeRoot = mkdtempSync(join(tmpdir(), 'sim-fleet-lead-'));
    const events: { kind: string; data: unknown }[] = [];
    try {
      const ctx = { world: 'supervisors', scenarioId: id, seed: 3, engine: 'graph', universeRoot,
        recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
      const result = await scenarios[0]!.run(ctx);
      expect(result, JSON.stringify(events)).toEqual({ ok: true });
    } finally { rmSync(universeRoot, { recursive: true, force: true }); }
  }, 60_000);
}
