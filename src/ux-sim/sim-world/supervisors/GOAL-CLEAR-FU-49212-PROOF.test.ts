import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimWorldPack, runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { simWorldScenarios as supervisor } from './DESKTOP-BUILD-CAUSE-TAIL.js';
import { simWorldScenarios as desktop } from '../desktop/desktop-build-cause-tail.js';

const id = 'DESKTOP-BUILD-CAUSE-TAIL';

test('the desktop pack selects exactly the intended supervisor and runs it', async () => {
  const pack = loadSimWorldPack('desktop', SIM_WORLD_PACK_ROOT);
  expect(pack.scenarios.filter(row => row.id === id)).toEqual([
    { id, module: 'src/ux-sim/sim-world/supervisors/DESKTOP-BUILD-CAUSE-TAIL.ts' },
  ]);
  const runDir = mkdtempSync(join(tmpdir(), 'clear-fu-49212-'));
  let decoyRuns = 0;
  const mutableDesktop = desktop as unknown as { id: string; title: string; run: (...args: any[]) => Promise<void> }[];
  const decoy = { id: 'DECOY-ORDER-CHECK', title: 'Must never be delegated', async run() { decoyRuns++; throw new Error('wrong first scenario selected'); } };
  mutableDesktop.unshift(decoy);
  try {
    const result = await runSimWorldPackInProcess({ world: 'desktop', seed: 1, engine: 'legacy', only: id, runDir,
      packRoot: SIM_WORLD_PACK_ROOT, expectFile: join(SIM_WORLD_PACK_ROOT, 'sim-world-expect.json'), expectBaseFile: null });
    expect(decoyRuns).toBe(0);
    expect(result.rows.map(row => [row.scenario, row.actual, row.verdict])).toEqual([[id, 'pass', 'pass']]);
  } finally {
    const index = mutableDesktop.indexOf(decoy);
    if (index !== -1) mutableDesktop.splice(index, 1);
    rmSync(runDir, { recursive: true, force: true });
  }
}, 30000);

test('desktop alias is order-independent and supervisor does not delegate by first index', () => {
  expect(desktop).toBe(supervisor);
  const source = readFileSync(new URL('./DESKTOP-BUILD-CAUSE-TAIL.ts', import.meta.url), 'utf8');
  expect(source).not.toMatch(/desktopScenarios\s*\[\s*0\s*\]/);
  const reordered = [{ id: 'DECOY', run: () => { throw new Error('wrong scenario'); } }, ...desktop];
  expect(reordered.find(scene => scene.id === id)).toBe(supervisor.find(scene => scene.id === id));
});
