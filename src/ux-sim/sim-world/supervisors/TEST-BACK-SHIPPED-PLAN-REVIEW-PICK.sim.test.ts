import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './TEST-BACK-SHIPPED-PLAN-REVIEW-PICK.js';
import { runSimWorlds } from '../kernel.js';

function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('TEST-BACK-SHIPPED-PLAN-REVIEW-PICK · seeds 1..3 green', async () => {
  const out: string[] = [];
  const root = mkdtempSync(join(tmpdir(), 'sim-review-pick-test-'));
  try {
    for (const seed of [1, 2, 3]) {
      const ctx = {
        world: 'supervisors',
        scenarioId: 'TEST-BACK-SHIPPED-PLAN-REVIEW-PICK',
        seed,
        engine: 'graph',
        universeRoot: root,
        recorder: { event: () => {} },
        random: seeded(seed),
        device: () => { throw new Error('no device'); },
      } as unknown as SimWorldScenarioContext;
      const r = await simWorldScenarios[0]!.run(ctx);
      out.push(`${seed}:${r.ok ? 'green' : `red(${(r as { reason?: string }).reason})`}`);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  expect(out).toEqual(['1:green', '2:green', '3:green']);
});

test('TEST-BACK-SHIPPED-PLAN-REVIEW-PICK · canonical scene entrypoint is exported', () => {
  expect(simWorldScenarios).toHaveLength(1);
  expect(simWorldScenarios[0]?.id).toBe('TEST-BACK-SHIPPED-PLAN-REVIEW-PICK');
});

test.each(['TEST-BACK-SHIPPED-PLAN-REVIEW-PICK', 'GOAL-MAIN-TYPES-E199DD08CCAD-PROOF', 'GOAL-MAIN-TYPES-83FD541ADD4B-PROOF', 'MAIN-TYPES-E07882074DB9-REST-REMAINING'])('%s loads through the real simulation pack', async (only) => {
  const root = mkdtempSync(join(tmpdir(), 'sim-review-pack-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'graph', only, stateRoot: root, runId: 'review-pack', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.expected, row.actual, row.verdict])).toEqual([['green', 'pass', 'pass']]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 240_000);
