import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { replaySeeds, simWorldScenarios } from './trigger-pred-slope-relate.js';

const FIRES = ['2022-06-15T18:30:00.000Z', '2022-06-15T19:40:00.000Z'];

test('loop/TRIGGER-PRED-SLOPE-RELATE · Fed->USD/KRW replay seeds 1..5 fire slope and relate at the expected instants', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sim-slope-relate-'));
  try {
    const events: Array<{ kind: string; data: unknown }> = [];
    const ctx = {
      world: 'loop',
      scenarioId: 'TRIGGER-PRED-SLOPE-RELATE',
      seed: 1,
      engine: 'both',
      universeRoot: root,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
      random: () => 0.5,
      device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(simWorldScenarios.map(s => s.id)).toEqual(['TRIGGER-PRED-SLOPE-RELATE']);
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    const rows = (events.find(e => e.kind === 'trigger-pred-slope-relate')?.data as { rows: Array<{ seed: number; slope: string[]; relate: string[] }> }).rows;
    expect(rows.map(r => [r.seed, r.slope, r.relate])).toEqual([
      [1, FIRES, FIRES],
      [2, FIRES, FIRES],
      [3, FIRES, FIRES],
      [4, FIRES, FIRES],
      [5, FIRES, FIRES],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('relate fire reason carries the target confirmation floor (observation face)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sim-slope-relate-reason-'));
  try {
    const rows = await replaySeeds(root);
    for (const r of rows) {
      expect(r.relateReasons).toHaveLength(2);
      for (const reason of r.relateReasons) expect(reason).toContain('targetMin=5');
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
