import { test, expect } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runLandTrain, type TrainPorts } from './body.js';
import { parseLandTrainPolicy, type Car } from './plan.js';

const policy = parseLandTrainPolicy(readFileSync(new URL('../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));
const ids = [46955, 50855, 49789, 51079, 49969, 50911];
const car = (pr: number): Car => ({ pr, head: pr.toString(16).padStart(40, '0'), files: [`src/${pr}.ts`], changedLines: 1, priorRefusals: 0, receipt: 'green', reviewCleared: true });

test.each(['review FAIL after boarding: rejected', 'held: PR-specific hold'])('a late single-PR failure %s releases unrelated cars for a new train', async detail => {
  const root = mkdtempSync(join(tmpdir(), 'batch-review-'));
  try {
    const events: Record<string, unknown>[] = [];
    const ports: TrainPorts = {
      now: () => Date.parse('2026-12-23T01:24:32.821Z'),
      main: async () => 'a'.repeat(40),
      build: async (_main, cars) => ({ commit: 'b'.repeat(40), merged: [...cars], conflicts: [] }),
      check: async () => ({ verdict: 'green', detail: 'green' }),
      land: async () => ({ landed: false, held: true, stopTrain: true, detail }),
      ledger: row => events.push(row),
    };
    const result = await runLandTrain(ids.map(car), ports, policy, { root });
    expect(result.sentBack.filter(s => !!s.park).map(s => s.pr)).toEqual([46955]);
    expect(result.sentBack.filter(s => !s.park).map(s => s.pr)).toEqual([50855, 49789, 51079, 49969, 50911]);
    expect(events.some(e => e.event === 'train.land-held' && e.detail === detail)).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
