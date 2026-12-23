import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import { runSimWorlds } from '../kernel.js';

const ids = [
  'GOAL-FU-MAIN-692C82427AE395754EC2-PROOF',
  'GOAL-FU-MAIN-61174A0E90EB48CA8B1F-PROOF',
] as const;

test('GOAL-FU-MAIN-692C82427AE395754EC2-PROOF and GOAL-FU-MAIN-61174A0E90EB48CA8B1F-PROOF are registered in supervisors world pack and expect files', () => {
  const read = (path: string) => parse(readFileSync(resolve(import.meta.dir, '../../../..', path), 'utf8'));
  for (const id of ids) {
    const ref = `supervisors/${id}`;
    expect(simWorldScenes('supervisors')?.has(id)).toBe(true);
    expect(sceneModule('supervisors', id)).toBe(`src/ux-sim/sim-world/supervisors/${id}.ts`);
    expect(read(`src/ux-sim/worlds/expect/supervisors/${id}.json`).entries[ref]?.expect).toBe('green');
  }
});

test('GOAL-FU-MAIN-692C82427AE395754EC2-PROOF and GOAL-FU-MAIN-61174A0E90EB48CA8B1F-PROOF pass on both engines across 5 seeds', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'fu-main-692c8242-'));
  try {
    const packRoot = resolve(import.meta.dir, '../../worlds');
    for (const id of ids) {
      const ref = `supervisors/${id}`;
      for (const seed of [1, 2, 3, 4, 5]) {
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
        expect(summary.scenarios.map(({ scenario, engine, expected, actual, verdict }) => [scenario, engine, expected, actual, verdict])).toEqual([
          [id, 'legacy', 'green', 'pass', 'pass'],
          [id, 'graph', 'green', 'pass', 'pass'],
        ]);
        expect(summary.ok).toBe(true);
      }
      expect(ref).toContain('supervisors/');
    }
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 120_000);
