import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { createSimWorldRecorder } from '../recorder.js';
import { runCodexMirrorTaggedTargetsScene, simWorldScenarios } from './codex-mirror-tagged-targets.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const SHARD_YAML = join(PACK_ROOT, 'packs/guardian/codex-mirror-tagged-all.yaml');
const SHARD_EXPECT = join(PACK_ROOT, 'expect/guardian/codex-mirror-tagged-all.json');
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('CODEX-MIRROR-TARGETS-DROP-TAGGED-HOST-2 scene driver', () => {
  test('observes both tagged active non-HQ hosts in targets through the exported mirrorTargets entry point', () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'codex-mirror-driver-'));
    tempDirs.push(universeRoot);
    const obs = runCodexMirrorTaggedTargetsScene(universeRoot, 1);
    expect(obs.selector).toBe('role:codex-mirror');
    expect(obs.targets).toEqual(['mirror-a', 'mirror-b']);
    expect(obs.targets).toContain('mirror-a');
    expect(obs.targets).toContain('mirror-b');
    expect(obs.pushed).toEqual(['mirror-a', 'mirror-b']);
    expect(obs.ledgerTargets).toEqual(['mirror-a', 'mirror-b']);
    expect([obs.targetsOutcome, obs.pushOutcome, obs.verifyOutcome]).toEqual(['ok', 'ok', 'ok']);
  });

  test('scenario driver returns ok: true and shard expect is green', async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'codex-mirror-scene-'));
    tempDirs.push(universeRoot);
    const scene = simWorldScenarios[0]!;
    const recorder = createSimWorldRecorder({ dir: universeRoot, world: 'guardian', scenario: scene.id, engine: 'graph', seed: 1 });
    const outcome = await scene.run({
      world: 'guardian',
      engine: 'graph',
      seed: 1,
      scenarioId: scene.id,
      universeRoot,
      recorder,
      random: () => { throw new Error('No random inputs expected'); },
      device: () => { throw new Error('No devices expected'); },
      readProduct: () => { throw new Error('Unexpected product read'); },
    });
    expect(outcome).toEqual({ ok: true });
    expect(readFileSync(SHARD_YAML, 'utf8')).toContain('CODEX-MIRROR-TAGGED-ALL');
    const exp = JSON.parse(readFileSync(SHARD_EXPECT, 'utf8')) as { entries: Record<string, { expect: string }> };
    expect(exp.entries['guardian/CODEX-MIRROR-TAGGED-ALL']?.expect).toBe('green');
  });

  for (const seed of [1, 2, 3, 4, 5]) { // 출처: 내부 문서 `GRAPH-SCHEDULER` (5-seed sim requirement)
    test(`guardian/CODEX-MIRROR-TAGGED-ALL passes on seed ${seed}`, async () => {
      const stateRoot = mkdtempSync(join(tmpdir(), `sim-codex-mirror-s${seed}-`));
      tempDirs.push(stateRoot);
      const result = await runSimWorlds({
        worldId: 'guardian',
        seed,
        engine: 'both',
        only: 'CODEX-MIRROR-TAGGED-ALL',
        stateRoot,
        runId: `codex-mirror-tagged-all-s${seed}`,
        expectBaseFile: null,
        isolate: 'inline',
      });
      expect(result.scenarios.map((row) => [row.engine, row.scenario, row.verdict, row.observedReason]))
        .toEqual([
          ['legacy', 'CODEX-MIRROR-TAGGED-ALL', 'pass', null],
          ['graph', 'CODEX-MIRROR-TAGGED-ALL', 'pass', null],
        ]);
    });
  }
});
