import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './ORGANS-JUDGED-BY-EFFECT.js';

test('supervisors/ORGANS-JUDGED-BY-EFFECT matches the green shard and runs two seeds', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/ORGANS-JUDGED-BY-EFFECT.yaml'), 'utf8')).toContain('id: ORGANS-JUDGED-BY-EFFECT');
  const expected = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/ORGANS-JUDGED-BY-EFFECT.json'), 'utf8'));
  expect(expected.entries['supervisors/ORGANS-JUDGED-BY-EFFECT'].expect).toBe('green');
  for (const seed of [1, 2]) {
    const universeRoot = mkdtempSync(join(tmpdir(), 'effect-sim-'));
    const events: unknown[] = [];
    try {
      const ctx = { world: 'supervisors', scenarioId: 'ORGANS-JUDGED-BY-EFFECT', seed, engine: 'graph', universeRoot,
        recorder: { event: (kind: string, data: unknown) => events.push({ kind, data }) }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
      expect(await simWorldScenarios[0]!.run(ctx), JSON.stringify(events)).toEqual({ ok: true });
    } finally { rmSync(universeRoot, { recursive: true, force: true }); }
  }
}, 60_000);
