// COS-MAIL-TICK-V4 edge scenes under bun test (seeds 1–5) — the pack rows in sim-world-supervisors.yaml run the same module
// through `eln sim world run supervisors`. Expected = independent literals.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './cos-mail-tick-v4.js';

const IDS = ['COS-V4-E1', 'COS-V4-E2', 'COS-V4-E3', 'COS-V4-E4', 'COS-V4-E5', 'COS-V4-E6', 'COS-V4-E7', 'COS-V4-E8', 'COS-V4-E9', 'COS-V4-E10'];

test('the scene list is literal', () => {
  expect(simWorldScenarios.map(s => s.id)).toEqual(IDS);
});

for (const [i, id] of IDS.entries()) {
  test(`${id} · seeds 1–5 green`, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'cos-v4-'));
    try {
      const ctx = { world: 'supervisors', scenarioId: id, seed: 1, engine: 'graph', universeRoot, recorder: { event: () => {} },
        random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
      const r = await simWorldScenarios[i]!.run(ctx);
      expect(r.ok ? 'green' : `red ${(r as { reason?: string }).reason} ${(r as { diff: string }).diff}`).toBe('green');
    } finally { rmSync(universeRoot, { recursive: true, force: true }); }
  }, 300_000);
}
