import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { sceneTests } from '../green-grid/green-command-test.js';
import { simWorldScenarios } from './small-print-is-read-in-live-eyes.js';
sceneTests(simWorldScenarios, [1]);
test('the registered pack and expectation run green in both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nexus-small-print-'));
  try {
    const result = await runSimWorlds({ stateRoot: root, runId: 'nexus-small-print', worldId: 'nexus', only: 'SMALL-PRINT-IS-READ-IN-LIVE-EYES', seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: join(import.meta.dir, '../../worlds/expect/nexus/small-print-is-read-in-live-eyes.json') });
    expect(result.scenarios.map(row => [row.engine, row.expected, row.actual, row.verdict])).toEqual([
      ['legacy', 'green', 'pass', 'pass'], ['graph', 'green', 'pass', 'pass'],
    ]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
// source: 내부 문서 `SIMKIT`
}, 120_000);
