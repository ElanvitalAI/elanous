import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('made-notice recovery runs the fixed and repair-removed test through the registered scene', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'fu-main-made-notice-proof-'));
  try {
    const packRoot = resolve(import.meta.dir, '../../worlds');
    const only = 'GOAL-FU-MAIN-7646848A349AD27376F7-PROOF';
    const summary = await runSimWorlds({
      worldId: 'supervisors', seed: 1, engine: 'both', only, stateRoot, packRoot,
      runId: 'fu-main-made-notice-proof', expectBaseFile: null,
      expectFile: join(packRoot, 'expect/supervisors/goal-fu-main-7646848a349ad27376f7-proof.json'), isolate: 'inline',
    });
    expect(summary.scenarios.map(({ scenario, engine, expected, actual, verdict, diffFirstLine }) =>
      [scenario, engine, expected, actual, verdict, diffFirstLine])).toEqual([
      [only, 'legacy', 'green', 'pass', 'pass', null],
      [only, 'graph', 'green', 'pass', 'pass', null],
    ]);
    expect(summary.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 120_000);
