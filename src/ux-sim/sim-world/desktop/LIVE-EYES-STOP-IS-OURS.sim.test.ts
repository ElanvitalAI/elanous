import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimWorldPack, runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

for (const seed of [1, 2, 3]) test(`LIVE-EYES-STOP-IS-OURS seed ${seed}`, async () => {
  expect(loadSimWorldPack('desktop', SIM_WORLD_PACK_ROOT).scenarios.some((s) => s.id === 'LIVE-EYES-STOP-IS-OURS')).toBe(true);
  const universeRoot = mkdtempSync(join(tmpdir(), 'live-stop-'));
  try {
    const result = await runSimWorldPackInProcess({ world: 'desktop', only: 'LIVE-EYES-STOP-IS-OURS', seed, engine: 'legacy', packRoot: SIM_WORLD_PACK_ROOT, expectFile: join(process.cwd(), 'src/ux-sim/worlds/expect/desktop/LIVE-EYES-STOP-IS-OURS.json'), expectBaseFile: null, runDir: universeRoot });
    expect(result.rows.map((row) => [row.scenario, row.actual, row.verdict])).toEqual([['LIVE-EYES-STOP-IS-OURS', 'pass', 'pass']]);
  }
  finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 30_000);
