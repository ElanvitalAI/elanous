import { runSimWorldPackInProcess } from '../kernel.js';
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { simWorldScenarios } from './goal-rtcu-demo-scene-5-real-3x-proof.js';

test.each([1, 2])('Scene-five consecutive native receipts and failure reset, seed %i', async seed => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'scene-five-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, seed, engine: 'graph', recorder: { event() {} } } as never))
      .toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

// Exercise discovery and the shipped expectation through the actual pack kernel.
test('scene-five pack has a pinned green expectation in both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'scene-five-pack-'));
  const packRoot = resolve(import.meta.dir, '../../worlds');
  try {
    const result = await runSimWorldPackInProcess({ world: 'supervisors', packRoot,
      only: 'GOAL-RTCU-DEMO-SCENE-5-REAL-3X-PROOF', seed: 1, engine: 'both', runDir,
      expectFile: join(packRoot, 'expect/supervisors/goal-rtcu-demo-scene-5-real-3x-proof.json'), expectBaseFile: null });
    expect(result.rows.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});
