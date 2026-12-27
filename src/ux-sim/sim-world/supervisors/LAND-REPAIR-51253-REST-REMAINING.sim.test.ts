import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { proofOnly } from '../../../land-graph/train/proof-only.js';

test('sealed pregate repair accepts only a same-head green receipt', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'land-repair-51253-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'supervisors',
      only: 'LAND-REPAIR-51253-REST-REMAINING',
      stateRoot,
      runId: 'proof',
      engine: 'both',
      seed: 1,
      expectBaseFile: null,
      isolate: 'inline',
    });
    expect(summary.scenarios.map(row => [row.engine, row.verdict])).toEqual([
      ['legacy', 'pass'],
      ['graph', 'pass'],
    ]);
    for (const row of summary.scenarios) {
      const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      expect(events.filter(event => event.kind === 'land.repair.51253')).toHaveLength(1);
      expect(events.find(event => event.kind === 'land.repair.51253')?.data.attempts).toEqual(['accepted']);
      const data = events.find(event => event.kind === 'land.repair.51253')?.data;
      expect(events.find(event => event.kind === 'land.repair.51253')?.data.attempts).toEqual(['accepted']);
      expect(data.attempts).toEqual(['accepted']);
      expect(data.missing.decision.cls).toBe('no-receipt');
      expect(data.stale.decision.cls).toBe('no-receipt');
      expect(data.failing.decision.cls).toBe('baseline-failing-focused');
      expect(data.conflict.decision.cls).toBe('merge-conflict');
      expect([data.missing.landed, data.stale.landed, data.failing.landed, data.conflict.landed]).toEqual([false, false, false, false]);
      expect(data.accepted.landed).toBe(true);
    }
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 180000);

test('proof-only gate requires a reason for test-only changes', () => {
  const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
  const id = 'SCENES-LOOK-AT-THE-CORE-05';
  const facts = {
    ...policy.proofOnly!, kinds: policy.systemLands!.kinds,
    names: [id], cells: [{ id, kind: 'code', owner: 'TC' }], body: `칸: ${id}`,
  };
  const files = [
    { path: 'src/ux-sim/sim-world/supervisors/one-page-of-runs.ts', removed: '0' },
    { path: 'src/ux-sim/sim-world/supervisors/LAND-REPAIR-51253-REST-REMAINING.sim.test.ts', removed: '0' },
  ];
  expect(proofOnly(files, facts)?.reason).toBe('proof only: SCENES-LOOK-AT-THE-CORE-05 asks for a repair and this changes no product line. Add it, or write «Changes: tests only — <why>» in the body.');
  expect(proofOnly(files, { ...facts, body: 'Changes: tests only — extends simulation assertions for run-table brain allocation and same-head receipt; no product code changes.' })).toBeNull();
  expect(proofOnly(files, { ...facts, body: 'Changes: tests only — ' })?.cell).toBe('SCENES-LOOK-AT-THE-CORE-05');
  expect(proofOnly(files, { ...facts, body: `칸: ${id}\n\nChanges: tests only — extends simulation assertions for run-table brain allocation and same-head receipt; no product code changes.\n` })).toBeNull();
});

test('symlink state-root proof is registered and green on both engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'symlink-state-root-proof-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'supervisors',
      only: 'GOAL-LOOP-TRIGGER-TICK-SYMLINK-STATE-ROOT-PROOF',
      stateRoot,
      runId: 'proof-symlink-state-root',
      engine: 'both',
      seed: 1,
      expectBaseFile: null,
      isolate: 'inline',
    });
    expect(summary.scenarios.map(row => [row.engine, row.verdict])).toEqual([
      ['legacy', 'pass'],
      ['graph', 'pass'],
    ]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 180000);
