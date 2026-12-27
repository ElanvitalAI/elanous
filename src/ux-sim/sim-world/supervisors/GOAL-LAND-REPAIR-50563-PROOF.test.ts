import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import { simWorldScenarios } from './GOAL-LAND-REPAIR-50563-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
test('scenario exercises the train', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'land-repair-direct-'));
  try {
    const ctx = { universeRoot, seed: 1, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
test('merged repair requires the same-head receipt and a green train on both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'land-repair-50563-'));
  try {
    const out = await runSimWorldPackInProcess({ world: 'supervisors', packRoot: join(repo, 'src/ux-sim/worlds'),
      only: 'GOAL-LAND-REPAIR-50563-PROOF', seed: 1, engine: 'both',
      expectFile: join(repo, 'src/ux-sim/worlds/expect/supervisors/GOAL-LAND-REPAIR-50563-PROOF.json'),
      expectBaseFile: null, runDir });
    expect(out.rows.map(row => `${row.engine}:${row.actual}:${row.verdict}`), JSON.stringify(out.rows)).toEqual(['legacy:pass:pass', 'graph:pass:pass']);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});
