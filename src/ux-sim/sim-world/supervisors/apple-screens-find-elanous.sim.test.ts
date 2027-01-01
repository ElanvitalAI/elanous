import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import { runSimWorlds } from '../kernel.js';

const id = 'APPLE-SCREENS-FIND-ELANOUS';
const ref = `supervisors/${id}`;

test('APPLE-SCREENS-FIND-ELANOUS is registered in supervisors world pack and expect file', () => {
  const read = (path: string) => parse(readFileSync(resolve(import.meta.dir, '../../../..', path), 'utf8'));
  expect(simWorldScenes('supervisors')?.has(id)).toBe(true);
  expect(sceneModule('supervisors', id)).toBe(`src/ux-sim/sim-world/supervisors/apple-screens-find-elanous.ts`);
  expect(read(`src/ux-sim/worlds/expect/supervisors/apple-screens-find-elanous.json`).entries[ref]?.expect).toBe('green');
});

test('manual address entry remains available when discovery is unavailable', () => {
  const home = readFileSync(resolve(import.meta.dir, '../../../../apps/stage-devices/apple/Sources/StageLight/Home.swift'), 'utf8');
  expect(home).toContain('TextField("", text: $address');
  expect(home).toContain('Button("연결하기") { door.join(address) }');
});

test('APPLE-SCREENS-FIND-ELANOUS passes on both engines across 3 seeds', async () => {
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
