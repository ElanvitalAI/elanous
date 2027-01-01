import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

test('REBUILD-PR-63337 live talk proof runs on both simulation engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rebuild-pr-63337-'));
  try {
    const result = await runSimWorlds({
      stateRoot: root,
      runId: 'rebuild-pr-63337',
      worldId: 'supervisors',
      only: 'REBUILD-PR-63337-PROOF',
      seed: 1,
      engine: 'both',
      isolate: 'inline',
      expectBaseFile: null,
    });
    expect(result.ok).toBe(true);
    expect(result.scenarios.map((row) => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'],
      ['graph', 'pass', 'pass'],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);

test('LAND-REPAIR-67143 keeps live talk and main behavior on both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-67143-'));
  try {
    const result = await runSimWorlds({
      stateRoot: root,
      runId: 'land-repair-67143',
      worldId: 'supervisors',
      only: 'GOAL-LAND-REPAIR-67143-PROOF',
      seed: 1,
      engine: 'both',
      isolate: 'inline',
      expectBaseFile: null,
    });
    expect(result.ok).toBe(true);
    expect(result.scenarios.map((row) => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'],
      ['graph', 'pass', 'pass'],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000); // source: #67143
