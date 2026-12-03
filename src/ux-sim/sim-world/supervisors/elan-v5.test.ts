// ELAN (loop agent v5) scenes under bun test (seeds 1–5) — expected verdicts are the literal table in elan-v5.ts EXPECTED,
// re-stated here as independent literals (rule 11). The report table prints at the end (bun test output = the sim receipt).
import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios, VERDICTS } from './elan-v5.js';

const IDS = ['ELAN-V5-S1', 'ELAN-V5-S2', 'ELAN-V5-S3', 'ELAN-V5-S4', 'ELAN-V5-S5', 'ELAN-V5-S6', 'ELAN-V5-S7', 'ELAN-V5-S8', 'ELAN-V5-S9', 'ELAN-V5-S10', 'ELAN-V5-S11', 'ELAN-V5-S12', 'ELAN-V5-S13', 'ELAN-V5-S14', 'ELAN-V5-S15', 'ELAN-V5-S16', 'ELAN-V5-S17', 'ELAN-V5-S18', 'ELAN-V5-S19', 'ELAN-V5-P1', 'ELAN-V5-P2', 'ELAN-V5-P3'];

test('the scene list is literal', () => {
  expect(simWorldScenarios.map(s => s.id)).toEqual(IDS);
});

for (const [i, id] of IDS.entries()) {
  test(`${id} · seeds 1–5 · verdict table as expected`, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'elan-v5-'));
    try {
      const ctx = { world: 'supervisors', scenarioId: id, seed: 1, engine: 'graph', universeRoot, recorder: { event: () => {} },
        random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
      const r = await simWorldScenarios[i]!.run(ctx);
      expect(r.ok ? 'green' : `red ${(r as { reason?: string }).reason} ${(r as { diff: string }).diff}`).toBe('green');
    } finally { rmSync(universeRoot, { recursive: true, force: true }); }
  }, 300_000);
}

// 98 claims (#42091 scene set · S17–S19 · P1–P3) · S3.c #42182 · S6.a S9.c S9.d S12.c #42100 — shipped fixes flipped on purpose
test('the whole table: 98 claims · 96 PASS · 2 FAIL (literal)', () => {
  expect(VERDICTS.length).toBe(98); // 출처: #42091
  expect(VERDICTS.filter(v => v.result === 'PASS').length).toBe(96); // 출처: #42100 #42182
  expect(VERDICTS.filter(v => v.result === 'FAIL').map(v => v.id)).toEqual(['S1.f', 'S8.e']);
});

afterAll(() => {
  for (const v of VERDICTS) console.log(`ELAN-VERDICT\t${v.id}\t${v.result}\t${v.carried}\t${v.claim}\t${v.piece}\t${v.env}\t${v.why}`);
});
