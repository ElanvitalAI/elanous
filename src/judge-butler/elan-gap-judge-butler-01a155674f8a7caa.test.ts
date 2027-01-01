import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lintAgentDir } from '../loop-agent/v3/agent-yaml.js';
import { getTestStateRoot, setTestStateRoot } from '../nexus/paths.js';
import { readSimWorldExpectTable } from '../ux-sim/sim-world/expect-load.js';
import { loadSimWorldPack } from '../ux-sim/sim-world/pack-loader.js';
import { createSimWorldRecorder } from '../ux-sim/sim-world/recorder.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT as packRoot } from '../ux-sim/sim-world/world-registry.js';
import { simWorldScenarios } from '../ux-sim/sim-world/supervisors/goal-elan-gap-judge-butler-01a155674f8a7caa-proof.js';
import { simWorldScenarios as regressionScenarios } from '../ux-sim/sim-world/supervisors/land-repair-63527-regression.js';

const sceneId = 'GOAL-ELAN-GAP-JUDGE-BUTLER-01A155674F8A7CAA-PROOF';

test('judge-butler declares an executable review-loop-recovery organ', () => {
  const graphs = join(import.meta.dir, '../../graphs');
  const { compiled, errors } = lintAgentDir(join(graphs, 'loop-agents/judge-butler'), { triggersDir: join(graphs, 'triggers') });
  expect(errors).toEqual([]);
  expect(compiled?.actions.map(action => action.id)).toContain('review-loop-recovery');
  expect(loadSimWorldPack('supervisors', packRoot).scenarios.find(row => row.id === sceneId)?.module)
    .toEndWith('goal-elan-gap-judge-butler-01a155674f8a7caa-proof.ts');
  expect(readSimWorldExpectTable(join(packRoot, 'sim-world-expect.json')).entries[`supervisors/${sceneId}`]?.expect).toBe('green');
});

test.each([1, 2, 3, 4, 5])('supervisors recovery shard moves review_waiting and pins the missing-row case (seed %i)', async seed => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'judge-delegate-recovery-'));
  const prior = getTestStateRoot();
  const recorder = createSimWorldRecorder({ dir: join(universeRoot, 'record'), world: 'supervisors', scenario: sceneId, engine: 'graph', seed });
  try {
    setTestStateRoot(universeRoot);
    const scene = simWorldScenarios.find(row => row.id === sceneId);
    expect(scene).toBeDefined();
    expect(await scene!.run({
      world: 'supervisors', engine: 'graph', scenarioId: sceneId, seed, universeRoot, recorder,
      random: () => { throw new Error('unexpected random draw'); },
      device: () => { throw new Error('unexpected device'); },
      readProduct: () => { throw new Error('unexpected product read'); },
    })).toEqual({ ok: true });
  } finally {
    setTestStateRoot(prior ?? null);
    rmSync(universeRoot, { recursive: true, force: true });
  }
});

test('missing-row recovery regression exercises the product path at the timeout boundary', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'land-repair-63527-regression-'));
  const prior = getTestStateRoot();
  const sceneId = 'LAND-REPAIR-63527-REGRESSION';
  const recorder = createSimWorldRecorder({ dir: join(universeRoot, 'record'), world: 'supervisors', scenario: sceneId, engine: 'graph', seed: 2 });
  try {
    setTestStateRoot(universeRoot);
    expect(loadSimWorldPack('supervisors', packRoot).scenarios.find(row => row.id === sceneId)?.module)
      .toEndWith('land-repair-63527-regression.ts');
    expect(readSimWorldExpectTable(join(packRoot, 'expect', 'supervisors', 'land-repair-63527-regression.json')).entries[`supervisors/${sceneId}`]?.expect)
      .toBe('green');
    const scene = regressionScenarios.find(row => row.id === sceneId);
    expect(scene).toBeDefined();
    expect(await scene!.run({
      world: 'supervisors', engine: 'graph', scenarioId: sceneId, seed: 2, universeRoot, recorder,
      random: () => { throw new Error('unexpected random draw'); },
      device: () => { throw new Error('unexpected device'); },
      readProduct: () => { throw new Error('unexpected product read'); },
    })).toEqual({ ok: true });
  } finally {
    setTestStateRoot(prior ?? null);
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
