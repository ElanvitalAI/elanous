import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { simCli } from '../../in-process-cli.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

for (const seed of [1, 2, 3]) {
  test(`seed ${seed}: canvas scene preserves API v2 layout and scoped expansion`, async () => {
    const runDir = mkdtempSync(join(tmpdir(), 'canvas-view-'));
    try {
      const output = await runSimWorldPackInProcess({ world: 'graph', packRoot: SIM_WORLD_PACK_ROOT, only: 'CANVAS-VIEW-ADAPTER', seed, engine: 'both', expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/graph/canvas-view-adapter.json'), expectBaseFile: null, runDir });
      expect(output.rows.map(({ engine, actual, verdict }) => [engine, actual, verdict])).toEqual([['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass']]);
    } finally { rmSync(runDir, { recursive: true, force: true }); }
  });
}

test('seed 1: real isolated CLI drives the canvas scene', async () => {
  const root = mkdtempSync(join(tmpdir(), 'canvas-cli-'));
  try {
    const runId = 'canvas-scene';
    const result = await simCli([`--test=${root}`, '--config-dir', root, 'sim', 'world', 'run', 'graph', '--only', 'CANVAS-VIEW-ADAPTER', '--engine', 'both', '--seed', '1', '--run-id', runId], { mode: 'spawn', stateRoot: root, allowPaths: [['sim', 'world', 'run']] });
    expect(result.exitCode).toBe(0);
    const summary = JSON.parse(readFileSync(join(root, 'sim-world', runId, 'summary.json'), 'utf8'));
    expect(summary.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
