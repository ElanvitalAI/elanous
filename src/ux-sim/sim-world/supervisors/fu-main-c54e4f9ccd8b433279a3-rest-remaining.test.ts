import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('registered scene checks real pipeline guard and preserves the shared payload', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pipeline-entry-world-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: 'FU-MAIN-C54E4F9CCD8B433279A3-REST-REMAINING', seed: 1, engine: 'legacy', runId: 'proof', stateRoot: root, expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.diffFirstLine])).toEqual([['legacy', 'pass', null]]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 150_000);

test('registered wait-reason scene checks both actual graph outcomes and detects missing reasons', async () => {
  const root = mkdtempSync(join(tmpdir(), 'wait-reason-world-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: 'GOAL-LAND-REPAIR-63774-PROOF', seed: 1, engine: 'legacy', runId: 'proof', stateRoot: root, expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.diffFirstLine])).toEqual([['legacy', 'pass', null]]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 150_000);
