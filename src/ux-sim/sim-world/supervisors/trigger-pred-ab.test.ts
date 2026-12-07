// TRIGGER-PRED-ABSENCE-MISMATCH sim scenes under bun test (seeds 1–5 × legacy/graph engine labels · a seeded random per run) —
// the pack rows in sim-world-supervisors.yaml run the same module through `eln sim world run supervisors`.
import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './trigger-pred-ab.js';

setDefaultTimeout(120_000);
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

/** mulberry32 — the same seed and engine give the same sequence (never Math.random in a scene). */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

test('the scene list is literal', () => {
  expect(simWorldScenarios.map(s => s.id)).toEqual(['TRIG-ABSENT-LOOP-VOICE', 'TRIG-ABSENT-LANDING', 'TRIG-MISMATCH-SEAT-COUNT', 'TRIG-MISMATCH-SUPPLY',
    'TRIG-NOFIRE-FLAP-COOLDOWN', 'TRIG-NOFIRE-EQUAL', 'TRIG-SHIPPED-OP-SILENCE', 'TRIG-SHIPPED-MIRROR-FRESH', 'LOOP-ABSENT-WINDOW-EQ-PERIOD']);
});

for (const scene of simWorldScenarios) {
  test(`${scene.id} · seeds 1–5 × legacy/graph green`, async () => {
    const out: string[] = [];
    for (const engine of ['legacy', 'graph'] as const) for (const seed of [1, 2, 3, 4, 5]) {
      const universeRoot = mkdtempSync(join(tmpdir(), `sim-trig-${scene.id}-`)); dirs.push(universeRoot);
      const ctx = { world: 'supervisors', scenarioId: scene.id, seed, engine, universeRoot, recorder: { event: () => {} },
        random: seeded(seed * 2 + (engine === 'graph' ? 1 : 0)), device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
      const r = await scene.run(ctx);
      out.push(`${engine}:${seed}:${r.ok ? 'ok' : `${(r as { reason?: string }).reason} ${(r as { diff?: string }).diff}`}`);
    }
    expect(out).toEqual(['legacy', 'graph'].flatMap(e => [1, 2, 3, 4, 5].map(s => `${e}:${s}:ok`)));
  });
}
