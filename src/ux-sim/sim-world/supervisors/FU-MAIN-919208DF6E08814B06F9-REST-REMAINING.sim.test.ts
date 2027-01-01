import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sourceDeltaWithoutWebPackages } from './FU-MAIN-919208DF6E08814B06F9-REST-REMAINING.js';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('isolated source delta and earlier self review pass; old web import reproduces the missing runtime', async () => {
  const root = mkdtempSync(join(tmpdir(), 'source-delta-scene-'));
  try {
    const { positive, prior, negative } = await sourceDeltaWithoutWebPackages(root);
    expect(positive.code).toBe(0);
    expect(positive.output).toContain('4 pass');
    expect(positive.output).toContain('0 fail');
    expect(prior.code).toBe(0);
    expect(prior.output).toContain('2 pass');
    expect(prior.output).toContain('0 fail');
    expect(negative.code).not.toBe(0);
    expect(negative.output).toContain("Cannot find module 'react/jsx-runtime'");
    expect(negative.output).toContain('studio-public-bundled.tsx');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);

test('the supervisors pack discovers and runs the scene with its expectation', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'source-delta-pack-'));
  try {
    const result = await runSimWorldPackInProcess({
      world: 'supervisors', seed: 1, engine: 'legacy', only: 'FU-MAIN-919208DF6E08814B06F9-REST-REMAINING', runDir,
      packRoot: SIM_WORLD_PACK_ROOT, expectFile: join(SIM_WORLD_PACK_ROOT, 'sim-world-expect.json'), expectBaseFile: null,
    });
    expect(result.rows.map(row => ({ verdict: row.verdict, diff: row.diffFirstLine }))).toEqual([{ verdict: 'pass', diff: null }]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 120_000);
