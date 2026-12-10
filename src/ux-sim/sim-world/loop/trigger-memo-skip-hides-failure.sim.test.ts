import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './trigger-memo-skip-hides-failure.js';

test('TRIGGER-MEMO-SKIP-HIDES-FAILURE · seeds 1..5 green · never memo-skip failures · owner card · immune antigen', async () => {
  const root = mkdtempSync(`${tmpdir()}/sim-memo-fail-`);
  try {
    const events: Array<{ kind: string; data: unknown }> = [];
    const ctx = {
      world: 'loop',
      scenarioId: 'TRIGGER-MEMO-SKIP-HIDES-FAILURE',
      seed: 1,
      engine: 'both',
      universeRoot: root,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
      random: () => 0.5,
      device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(simWorldScenarios.map((s) => s.id)).toEqual(['TRIGGER-MEMO-SKIP-HIDES-FAILURE']);
    const out = await simWorldScenarios[0]!.run(ctx);
    expect(out).toEqual({ ok: true });
    const rows = (events.find((e) => e.kind === 'trigger-memo-skip-hides-failure')?.data as {
      rows: Array<{ seed: number; failSkipped: number; failLaunched: number; ownerCards: number; immuneAntigens: number; okSkipped: number }>;
    }).rows;
    expect(rows.every((r) => r.failLaunched >= 3)).toBe(true);
    expect(rows.map((r) => [r.seed, r.failSkipped, r.ownerCards, r.immuneAntigens, r.okSkipped])).toEqual([
      [1, 0, 1, 1, 1],
      [2, 0, 1, 1, 1],
      [3, 0, 1, 1, 1],
      [4, 0, 1, 1, 1],
      [5, 0, 1, 1, 1],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
