import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('SimKit supervisors/GOAL-CHILD-HARNESS-DENSITY-GOVERNOR-PROOF admits N on 16GB and holds N+1', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-ch-density-'));
  tempDirs.push(parent);
  const result = await runSimKit({
    ref: 'supervisors/GOAL-CHILD-HARNESS-DENSITY-GOVERNOR-PROOF',
    seeds: [1], engine: 'both',
    isolate: 'inline',
    isolationDeps: { lockParent: parent, portFree: async () => true },
    parent,
    publish: () => null,
    sourceHead: null,
  });
  expect(result.receipt.why).toEqual([]);
  expect(result.receipt.verdict).toBe('green');
  expect(result.receipt.scenes).toEqual(['GOAL-CHILD-HARNESS-DENSITY-GOVERNOR-PROOF']);
  expect(result.receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
}, 120_000);

test('edge scenes: preempt holds every capsule; oversized child waits', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-ch-density-edge-'));
  tempDirs.push(parent);
  for (const ref of ['supervisors/CHILD-HARNESS-DENSITY-EDGE-HOST-PREEMPT', 'supervisors/CHILD-HARNESS-DENSITY-EDGE-OVERSIZE']) {
    const result = await runSimKit({
      ref, seeds: [1], engine: 'both', isolate: 'inline',
      isolationDeps: { lockParent: parent, portFree: async () => true },
      parent, publish: () => null, sourceHead: null,
    });
    expect(result.receipt.why, ref).toEqual([]);
    expect(result.receipt.verdict).toBe('green');
  }
}, 120_000);
