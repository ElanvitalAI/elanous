import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import { runSimWorlds } from '../kernel.js';
import { simWorldScenarios, verifyConductorRecovery, verifyMainTest } from './GOAL-FU-MAIN-D028381752FB67A5F224-PROOF.js';

const id = 'GOAL-FU-MAIN-D028381752FB67A5F224-PROOF';
const ref = `supervisors/${id}`;

test('GOAL-FU-MAIN-D028381752FB67A5F224-PROOF is registered in supervisors world pack and expect file', () => {
  const read = (path: string) => parse(readFileSync(resolve(import.meta.dir, '../../../..', path), 'utf8'));
  expect(simWorldScenes('supervisors')?.has(id)).toBe(true);
  expect(sceneModule('supervisors', id)).toBe('src/ux-sim/sim-world/supervisors/GOAL-FU-MAIN-D028381752FB67A5F224-PROOF.ts');
  expect(read(`src/ux-sim/worlds/expect/supervisors/${id}.json`).entries[ref]?.expect).toBe('green');
  expect(simWorldScenarios[0]!.id).toBe(id);
});

test('GOAL-FU-MAIN-D028381752FB67A5F224-PROOF passes on both engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'fu-main-d0283817-'));
  try {
    const packRoot = resolve(import.meta.dir, '../../worlds');
    for (const seed of [1]) {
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
}, 240_000);

test('disabling mutation: failing test or aborted second capsule fails the proof', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fu-main-d0283817-mut-'));
  try {
    const badTest = join(root, 'mutated-fail.test.ts');
    writeFileSync(badTest, `import { expect, test } from 'bun:test'; test('mutated', () => { expect(1).toBe(2); });\n`);
    expect(verifyMainTest(badTest).ok).toBe(false);
    await expect(verifyConductorRecovery(root, {
      readBatchOverride: () => JSON.stringify({
        plan: { slots: { slots: 1 } },
        envelopes: [{ id: 'FU-MAIN-D028381752FB67A5F224', state: 'failed', summary: 'mutated failure' }],
      }),
    })).rejects.toThrow();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
