import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../src/ux-sim/sim-world/kernel.js';

test('Claude account switch preserves one identity on both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'claude-account-switch-'));
  try {
    const out = await runSimWorldPackInProcess({
      world: 'supervisors',
      packRoot: resolve(import.meta.dir, '../src/ux-sim/worlds'),
      only: 'CLAUDE-ACCOUNT-SWITCH-IDENTITY-ISOLATION',
      seed: 1,
      engine: 'both',
      expectFile: resolve(import.meta.dir, '../src/ux-sim/worlds/expect/supervisors/claude-account-switch-identity-isolation.json'),
      expectBaseFile: null,
      runDir,
    });
    expect(out.rows.map(row => `${row.engine}:${row.actual}:${row.verdict}`)).toEqual([
      'legacy:pass:pass',
      'graph:pass:pass',
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});
