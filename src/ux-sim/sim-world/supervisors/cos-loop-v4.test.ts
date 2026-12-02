// COS-LOOP-V4 scenes under bun test (seeds 1–5) — the pack rows in sim-world-supervisors.yaml run the same module through
// `eln sim world run supervisors`. Expected = independent literals.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './cos-loop-v4.js';

const IDS = ['COS-LOOP-V4-S1', 'COS-LOOP-V4-S2', 'COS-LOOP-V4-S3', 'COS-LOOP-V4-S8', 'COS-LOOP-V4-S4', 'COS-LOOP-V4-S5', 'COS-LOOP-V4-S6', 'COS-LOOP-V4-S7', 'COS-LOOP-V4-S9', 'COS-LOOP-V4-S10', 'COS-LOOP-V4-S11', 'COS-LOOP-V4-S12', 'COS-LOOP-V4-S13'];

test('the scene list is literal', () => {
  expect(simWorldScenarios.map(s => s.id)).toEqual(IDS);
});

for (const [i, id] of IDS.entries()) {
  test(`${id} · seeds 1–5 green`, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'cos-loop-v4-'));
    const events: Array<{ name: string; data: unknown }> = [];
    try {
      const ctx = { world: 'supervisors', scenarioId: id, seed: 1, engine: 'graph', universeRoot, recorder: { event: (name: string, data: unknown) => { events.push({ name, data }); } },
        random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
      const r = await simWorldScenarios[i]!.run(ctx);
      for (const e of events) console.log(`${e.name} ${JSON.stringify(e.data)}`);
      expect(r.ok ? 'green' : `red ${(r as { reason?: string }).reason} ${(r as { diff: string }).diff}`).toBe('green');
    } finally { rmSync(universeRoot, { recursive: true, force: true }); }
  }, 900_000);
}
