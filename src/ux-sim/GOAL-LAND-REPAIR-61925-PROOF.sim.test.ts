import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

test('disk repair proof runs in both sim engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-61925-'));
  try {
    const result = await runSimWorlds({ stateRoot: root, runId: 'proof-61925', worldId: 'supervisors', only: 'GOAL-LAND-REPAIR-61925-PROOF', seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null });
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);

test('merged work-disk scene retains both sides in both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'work-disk-merged-'));
  try {
    const result = await runSimWorlds({ stateRoot: root, runId: 'work-disk-merged', worldId: 'supervisors', only: 'ROOM-READS-THE-WORK-DISK', seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null });
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
