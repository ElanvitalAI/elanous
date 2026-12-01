// JUDGE-SCALE-OUT-WIRE sim scenes under bun test (seeds 1–5 × legacy/graph labels · a seeded random per run) — the pack rows in
// sim-world-supervisors.yaml run the same module through `eln sim world run supervisors`.
import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './judge-scale-out.js';

function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const GREEN = ['JSO-BURST-CURVE', 'JSO-REMOTE-4HOST', 'JSO-BUDGET-GATE', 'JSO-LEASE-FENCE', 'JSO-SCALE-DOWN-FLAP', 'JSO-REVIEW-CAP', 'JSO-ESTIMATE-ERROR',
  'RSO-REVIEW-BURST', 'RSO-REVIEWER-FAILOVER', 'RSO-REMOTE-SPREAD', 'RSO-BUDGET-GATE', 'RSO-SUPPLY-SWITCH', 'JSO-TICK-FAIL-DISPATCH', 'RSO-TICK-FAIL-DISPATCH'];

test('the scene lists are literal', () => {
  expect(simWorldScenarios.map((s) => s.id)).toEqual(GREEN);
});

for (const id of GREEN) {
  test(`${id} · seeds 1–5 × legacy/graph green`, async () => {
    const scene = simWorldScenarios.find((s) => s.id === id)!;
    const out: string[] = [];
    for (const engine of ['legacy', 'graph'] as const) for (const seed of [1, 2, 3, 4, 5]) {
      const ctx = { world: 'supervisors', scenarioId: id, seed, engine, universeRoot: '/nonexistent', recorder: { event: () => {} },
        random: seeded(seed * 2 + (engine === 'graph' ? 1 : 0)), device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
      const r = await scene.run(ctx);
      out.push(`${engine}/${seed} ${r.ok ? 'green' : `red ${(r as { reason?: string }).reason} ${(r as { diff: string }).diff}`}`);
    }
    expect(out).toEqual(['legacy/1 green', 'legacy/2 green', 'legacy/3 green', 'legacy/4 green', 'legacy/5 green', 'graph/1 green', 'graph/2 green', 'graph/3 green', 'graph/4 green', 'graph/5 green']);
  }, 60_000);
}
