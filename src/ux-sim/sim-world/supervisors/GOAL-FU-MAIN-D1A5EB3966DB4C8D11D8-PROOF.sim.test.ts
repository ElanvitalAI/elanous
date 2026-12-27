import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import { runSimWorlds } from '../kernel.js';
import { simWorldScenarios } from './GOAL-FU-MAIN-D1A5EB3966DB4C8D11D8-PROOF.js';

const id = 'GOAL-FU-MAIN-D1A5EB3966DB4C8D11D8-PROOF';
const ref = `supervisors/${id}`;

test('GOAL-FU-MAIN-D1A5EB3966DB4C8D11D8-PROOF is registered in supervisors world pack and expect file', () => {
  const read = (path: string) => parse(readFileSync(resolve(import.meta.dir, '../../../..', path), 'utf8'));
  expect(simWorldScenes('supervisors')?.has(id)).toBe(true);
  expect(sceneModule('supervisors', id)).toBe(`src/ux-sim/sim-world/supervisors/${id}.ts`);
  expect(read(`src/ux-sim/worlds/expect/supervisors/${id}.json`).entries[ref]?.expect).toBe('green');
  expect(simWorldScenarios[0]!.id).toBe(id);
});

test('GOAL-FU-MAIN-D1A5EB3966DB4C8D11D8-PROOF passes on both engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'fu-main-d1a5eb39-'));
  try {
    const packRoot = resolve(import.meta.dir, '../../worlds');
    const summary = await runSimWorlds({
      worldId: 'supervisors',
      seed: 1,
      engine: 'both',
      only: id,
      expectBaseFile: null,
      runId: `${id}-seed-1`,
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
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 240_000);
