// Child-process driver for GOAL-ELAN-TRAIN-MANAGER-CLEAR-49212-9AF1FBC89E01-PROOF.
//   bun <this> <intact|tail-off> <runDir> <seed>
// Runs the REAL sim kernel on the registered desktop pack (--only DESKTOP-BUILD-CAUSE-TAIL, --engine both) and prints one JSON line.
// tail-off: before anything imports it, a runtime Bun plugin rewrites scripts/release-loop/desktop-daily.ts so the desktop-build
// cause keeps the HEAD of the masked stderr (slice(0, 500)) instead of the tail (slice(-500)). Nothing else changes.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export const TAIL_SELECTION = 'masked.slice(-500) : masked.slice(0, 500)';
export const TAIL_DISABLED = 'masked.slice(0, 500) : masked.slice(0, 500)';
const ID = 'DESKTOP-BUILD-CAUSE-TAIL';

if (import.meta.main) {
  const [mode, runDir, seedText] = process.argv.slice(2);
  if ((mode !== 'intact' && mode !== 'tail-off') || !runDir || !seedText) throw new Error('usage: <intact|tail-off> <runDir> <seed>');
  const root = resolve(import.meta.dir, '../../../..');
  const dailySrc = resolve(root, 'scripts/release-loop/desktop-daily.ts');
  let mutated = 0;
  if (mode === 'tail-off') {
    const original = readFileSync(dailySrc, 'utf8');
    if (original.split(TAIL_SELECTION).length !== 2) throw new Error('tail selection no longer matches desktop-daily.ts exactly once');
    Bun.plugin({
      name: 'clear-49212-tail-off',
      setup(build) {
        build.onLoad({ filter: /release-loop[\\/]desktop-daily\.ts$/ }, () => {
          mutated++;
          return { contents: original.replace(TAIL_SELECTION, TAIL_DISABLED), loader: 'ts' };
        });
      },
    });
  }
  const { loadSimWorldPack, runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } = await import('../kernel.js');
  const registered = loadSimWorldPack('desktop', SIM_WORLD_PACK_ROOT).scenarios.filter((row) => row.id === ID);
  const result = await runSimWorldPackInProcess({ world: 'desktop', seed: Number(seedText), engine: 'both', only: ID, runDir,
    packRoot: SIM_WORLD_PACK_ROOT, expectFile: resolve(SIM_WORLD_PACK_ROOT, 'sim-world-expect.json'), expectBaseFile: null });
  process.stdout.write(JSON.stringify({
    mode, mutated, registered,
    rows: result.rows.map((row) => ({ scenario: row.scenario, engine: row.engine, actual: row.actual, verdict: row.verdict, diff: row.diffFirstLine ?? null })),
  }) + '\n');
}
