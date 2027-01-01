import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parse } from 'yaml';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import { createSimWorldRecorder } from '../recorder.js';
import { runSimWorlds } from '../kernel.js';
import type { SimWorldScenario } from '../types.js';
import { runGoalFuMainE5bc154ec4fbd1e3201dProof, simWorldScenarios } from './GOAL-FU-MAIN-E5BC154EC4FBD1E3201D-PROOF.js';

const id = 'GOAL-FU-MAIN-E5BC154EC4FBD1E3201D-PROOF';
const ref = `supervisors/${id}`;
const repoRoot = resolve(import.meta.dir, '../../../..');

test(`${id} is registered in supervisors world pack and expect file`, () => {
  const read = (path: string) => parse(readFileSync(resolve(repoRoot, path), 'utf8'));
  expect(simWorldScenes('supervisors')?.has(id)).toBe(true);
  expect(sceneModule('supervisors', id)).toBe(`src/ux-sim/sim-world/supervisors/${id}.ts`);
  expect(read('src/ux-sim/worlds/expect/supervisors/goal-fu-main-e5bc154ec4fbd1e3201d-proof.json').entries[ref]?.expect).toBe('green');
  expect(simWorldScenarios[0]!.id).toBe(id);
});

test(`${id} passes on both engines`, async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'fu-main-e5bc-'));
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

test('disabling mutation: removing env override or reverting TOOLCAP failed-push expectation fails', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fu-main-e5bc-mut-'));
  const fleetFile = 'src/ux-sim/sim-world/fleet/child-harness-salvage-push.ts';
  const packPath = resolve(repoRoot, 'src/ux-sim/worlds/packs/fleet/child-harness-salvage-push.yaml');
  const prevHeadSha = process.env.ELANOUS_UNIVERSE_HEAD_SHA;
  const prevPatchHash = process.env.ELANOUS_UNIVERSE_PATCH_HASH;
  try {
    const originalSource = readFileSync(resolve(repoRoot, fleetFile), 'utf8');
    const mutatedSource = originalSource
      .replace(
        "new URL('../../worlds/packs/fleet/child-harness-salvage-push.yaml', import.meta.url)",
        JSON.stringify(packPath),
      )
      .replace(
        /(from\s+['"])(\.{1,2}\/[^'"]+)(['"])/g,
        (_all, prefix: string, rel: string, suffix: string) =>
          prefix + resolve(dirname(resolve(repoRoot, fleetFile)), rel) + suffix,
      )
      .replace(
        "from 'yaml'",
        `from ${JSON.stringify(import.meta.resolve('yaml'))}`,
      )
      .replace(
        'env: { ...process.env, ELANOUS_UNIVERSE_HEAD_SHA: undefined, ELANOUS_UNIVERSE_PATCH_HASH: undefined },',
        '// mutated: env override removed',
      );
    expect(mutatedSource).not.toBe(originalSource);
    const mutatedPath = join(dir, 'mutated-salvage-push.ts');
    writeFileSync(mutatedPath, mutatedSource);
    const mutatedModule = await import(pathToFileURL(mutatedPath).href) as { salvagePushScene: SimWorldScenario };

    process.env.ELANOUS_UNIVERSE_HEAD_SHA = 'deadbeef'.repeat(5);
    delete process.env.ELANOUS_UNIVERSE_PATCH_HASH;
    const recorder = createSimWorldRecorder({ world: 'supervisors', engine: 'graph', seed: 1, dir, scenario: id });
    await expect(mutatedModule.salvagePushScene.run({
      world: 'supervisors',
      engine: 'graph',
      seed: 1,
      scenarioId: id,
      universeRoot: join(dir, 'universe'),
      random: () => 0,
      device: () => { throw new Error('Unexpected device request'); },
      readProduct: () => { throw new Error('Unexpected product read'); },
      recorder,
    })).rejects.toThrow('pinned base/history unavailable');

    // Also verify the real proof records endState='budget' (not pre-#55537 'blocked') for TOOLCAP + failed-push-handoff.
    const events: Array<Record<string, unknown>> = [];
    const baselineRecorder = createSimWorldRecorder({ world: 'supervisors', engine: 'graph', seed: 1, dir: join(dir, 'base'), scenario: id });
    const baselineResult = await runGoalFuMainE5bc154ec4fbd1e3201dProof({
      world: 'supervisors',
      engine: 'graph',
      seed: 1,
      scenarioId: id,
      universeRoot: join(dir, 'base-universe'),
      random: () => 0,
      device: () => { throw new Error('Unexpected device request'); },
      readProduct: () => { throw new Error('Unexpected product read'); },
      recorder: {
        ...baselineRecorder,
        event(kind, data) {
          baselineRecorder.event(kind, data);
          if (kind === 'salvage.seed-result' && data && typeof data === 'object') {
            events.push(data as Record<string, unknown>);
          }
        },
      },
    });
    expect(baselineResult).toEqual({ ok: true });
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ axis: 'TOOLCAP', outcome: 'failed-push-handoff', endState: 'budget', remoteTip: false }),
    ]));
    expect(events).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ axis: 'TOOLCAP', outcome: 'failed-push-handoff', endState: 'blocked' }),
    ]));
  } finally {
    if (prevHeadSha === undefined) delete process.env.ELANOUS_UNIVERSE_HEAD_SHA;
    else process.env.ELANOUS_UNIVERSE_HEAD_SHA = prevHeadSha;
    if (prevPatchHash === undefined) delete process.env.ELANOUS_UNIVERSE_PATCH_HASH;
    else process.env.ELANOUS_UNIVERSE_PATCH_HASH = prevPatchHash;
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);
