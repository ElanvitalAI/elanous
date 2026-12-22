import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { simWorldScenarios } from './browser-space-snapshot-restore.js';

const PACK = join(SIM_WORLD_PACK_ROOT, 'packs/supervisors/browser-space-snapshot-restore.yaml');
const EXPECT = join(SIM_WORLD_PACK_ROOT, 'expect/supervisors/browser-space-snapshot-restore.json');

const ONLY = [
  'BROWSER-SPACE-SNAPSHOT-RESTORE',
  'BROWSER-SPACE-SNAPSHOT-RESTORE-EMPTY',
  'BROWSER-SPACE-SNAPSHOT-RESTORE-CORRUPT',
] as const;

test('space save, restart, restore one member space through BrowserPane', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'space-snap-scene-'));
  try {
    const output = await runSimWorldPackInProcess({
      world: 'supervisors',
      packRoot: SIM_WORLD_PACK_ROOT,
      only: ONLY[0],
      seed: 1,
      engine: 'legacy',
      expectFile: EXPECT,
      expectBaseFile: null,
      runDir,
    });
    expect(output.rows.map(({ actual, verdict }) => ({ actual, verdict }))).toEqual([
      { actual: 'pass', verdict: 'pass' },
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 20_000);

test('missing and corrupt snapshots restore nothing', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'space-snap-edge-'));
  try {
    for (const only of ONLY.slice(1)) {
      const output = await runSimWorldPackInProcess({
        world: 'supervisors',
        packRoot: SIM_WORLD_PACK_ROOT,
        only,
        seed: 1,
        engine: 'legacy',
        expectFile: EXPECT,
        expectBaseFile: null,
        runDir,
      });
      expect(output.rows.map(({ actual, verdict }) => ({ actual, verdict }))).toEqual([
        { actual: 'pass', verdict: 'pass' },
      ]);
    }
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 20_000);

test('scene ids are the three proof rows', () => {
  expect(simWorldScenarios.map((scene) => scene.id)).toEqual([...ONLY]);
  const pack = readFileSync(PACK, 'utf8');
  const expectDoc = JSON.parse(readFileSync(EXPECT, 'utf8')) as { entries: Record<string, { expect: string }> };
  for (const id of ONLY) {
    expect(pack).toContain(`id: ${id}`);
    expect(expectDoc.entries[`supervisors/${id}`]?.expect).toBe('green');
  }
});
