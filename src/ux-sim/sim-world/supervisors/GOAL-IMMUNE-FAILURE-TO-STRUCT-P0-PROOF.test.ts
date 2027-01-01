import { expect, test } from 'bun:test';
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { failures, promoteRepeatFailures, recordFailure } from '../../../kit/failure-inbox/index.js';
import { repeatToStructureEdges, repeatToStructureProof } from './GOAL-IMMUNE-FAILURE-TO-STRUCT-P0-PROOF.js';

test('repeat failure raises one linked structural P0 cell, below threshold none', () => {
  expect(repeatToStructureProof()).toMatchObject({ first: 1, second: 0, cells: 1, p0: true, linked: true, belowUntouched: true });
});

test('failed board write leaves the row unmarked and the next sweep retries once', () => {
  expect(repeatToStructureEdges()).toEqual({ failed: 0, error: 'Error: board down', unmarked: true, retried: 1, again: 0 });
});

test('closed rows are never promoted', () => {
  const root = mkdtempSync(join(tmpdir(), 'immune-repeat-closed-'));
  try {
    for (let i = 0; i < 5; i++) recordFailure('done already', { ref: 'sim-target', kind: 'test' }, root, i);
    const [row] = failures(root);
    appendFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify({ ...row, closed: 9, status: 'closed' }) + '\n');
    expect(promoteRepeatFailures(root, 10, () => {})).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('registered scene and its expectation are green', async () => {
  const root = mkdtempSync(join(tmpdir(), 'immune-repeat-world-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: 'GOAL-IMMUNE-FAILURE-TO-STRUCT-P0-PROOF',
      engine: 'legacy', seed: 1, stateRoot: root, runId: 'repeat-proof', isolate: 'inline', expectBaseFile: null });
    expect(result.ok).toBe(true);
    expect(result.scenarios[0]).toMatchObject({ actual: 'pass', verdict: 'pass' });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
