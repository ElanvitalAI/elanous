import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './op-elan-bottleneck-doctor.js';

test('OP-ELAN-BOTTLENECK-DOCTOR · seeds 1..5 green · S1·S3·S4 · baseline equivalence', async () => {
  const root = mkdtempSync(`${tmpdir()}/sim-op-bottleneck-`);
  try {
    const events: Array<{ kind: string; data: unknown }> = [];
    const ctx = {
      world: 'supervisors',
      scenarioId: 'OP-ELAN-BOTTLENECK-DOCTOR',
      seed: 1,
      engine: 'both',
      universeRoot: root,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
      random: () => 0.5,
      device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(simWorldScenarios.map((s) => s.id)).toEqual(['OP-ELAN-BOTTLENECK-DOCTOR']);
    const out = await simWorldScenarios[0]!.run(ctx);
    expect(out).toEqual({ ok: true });
    const rows = (events.find((e) => e.kind === 'op-elan-bottleneck-doctor')?.data as {
      rows: Array<{
        seed: number;
        baselineOk: boolean;
        earliestStage: string;
        ignite: boolean;
        s1Status: string;
        s3Owner: string;
        s4Stage: string;
        s4Owner: string;
        brainWakeups: number;
        missedDrops: number;
      }>;
    }).rows;
    expect(rows.map((r) => [
      r.seed,
      r.baselineOk,
      r.earliestStage,
      r.ignite,
      r.s1Status,
      r.s3Owner,
      r.s4Stage,
      r.s4Owner,
      r.brainWakeups,
      r.missedDrops,
    ])).toEqual([
      [1, true, 'supply', false, 'done', 'REVIEW-LOOP', 'land', 'TRAIN-MANAGER', 0, 0],
      [2, true, 'supply', false, 'done', 'REVIEW-LOOP', 'land', 'TRAIN-MANAGER', 0, 0],
      [3, true, 'supply', false, 'done', 'REVIEW-LOOP', 'land', 'TRAIN-MANAGER', 0, 0],
      [4, true, 'supply', false, 'done', 'REVIEW-LOOP', 'land', 'TRAIN-MANAGER', 0, 0],
      [5, true, 'supply', false, 'done', 'REVIEW-LOOP', 'land', 'TRAIN-MANAGER', 0, 0],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
