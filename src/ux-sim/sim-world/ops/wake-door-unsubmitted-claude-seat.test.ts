import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('WAKE-DOOR-UNSUBMITTED-CLAUDE-SEAT passes on both SimKit engines (incl. the multi-line draft variant)', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'wake-door-unsubmitted-'));
  try {
    const result = await runSimWorlds({
      worldId: 'ops', only: 'WAKE-DOOR-UNSUBMITTED-CLAUDE-SEAT', engine: 'both', seed: 1,
      stateRoot, runId: 'wake-door-unsubmitted-test', expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict, row.diffFirstLine]).sort()).toEqual([
      ['graph', 'pass', 'pass', null], ['legacy', 'pass', 'pass', null],
    ]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 120_000);
