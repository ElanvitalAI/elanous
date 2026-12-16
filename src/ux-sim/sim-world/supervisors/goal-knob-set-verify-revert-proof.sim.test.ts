import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
test('finisher verification scene on both engines', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  const runDir = mkdtempSync(join(tmpdir(), 'knob-scene-'));
  try {
    const out = await runSimWorldPackInProcess({ world: 'supervisors', packRoot: join(root, 'src/ux-sim/worlds'), only: 'GOAL-KNOB-SET-VERIFY-REVERT-PROOF', seed: 1, engine: 'both', expectFile: join(root, 'src/ux-sim/worlds/expect/supervisors/goal-knob-set-verify-revert-proof.json'), expectBaseFile: null, runDir });
    expect(out.rows.map(r => `${r.engine}:${r.actual}:${r.verdict}`)).toEqual(['legacy:pass:pass', 'graph:pass:pass']);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});
