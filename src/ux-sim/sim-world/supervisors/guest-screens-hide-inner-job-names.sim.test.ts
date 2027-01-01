import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { loadSimWorldPack } from '../pack-loader.js';
import { runSimWorlds } from '../kernel.js';

const id = 'GUEST-SCREENS-HIDE-INNER-JOB-NAMES';
const ref = `supervisors/${id}`;

test('GUEST-SCREENS-HIDE-INNER-JOB-NAMES is registered in supervisors world pack and expect file', () => {
  const read = (path: string) => parse(readFileSync(resolve(import.meta.dir, '../../../..', path), 'utf8'));
  expect(loadSimWorldPack('supervisors', resolve(import.meta.dir, '../../worlds')).scenarios.find((s) => s.id === id)?.module).toBe(`src/ux-sim/sim-world/supervisors/${id.toLowerCase()}.ts`);
  expect(read(`src/ux-sim/worlds/expect/supervisors/guest-screens-hide-inner-job-names.json`).entries[ref]?.expect).toBe('green');
});

test('GUEST-SCREENS-HIDE-INNER-JOB-NAMES passes on both engines across 3 seeds', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'guest-toast-'));
  try {
    const packRoot = resolve(import.meta.dir, '../../worlds');
    for (const seed of [1, 2, 3]) {
      const summary = await runSimWorlds({
        worldId: 'supervisors',
        seed,
        engine: 'both',
        only: id,
        expectBaseFile: null,
        runId: `${id}-seed-${seed}`,
        stateRoot,
        packRoot,
        expectFile: join(packRoot, 'sim-world-expect.json'),
        isolate: 'inline',
      });
      for (const row of summary.scenarios) if (row.actual !== 'pass') console.log(row.diffFirstLine);
      expect(summary.scenarios.map(({ scenario, engine, expected, actual, verdict }) => [scenario, engine, expected, actual, verdict])).toEqual([
        [id, 'legacy', 'green', 'pass', 'pass'],
        [id, 'graph', 'green', 'pass', 'pass'],
      ]);
      expect(summary.ok).toBe(true);
    }
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 120_000);
