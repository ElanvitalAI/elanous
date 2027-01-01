import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { defaultLandDeps } from '../../../cli/land-graph-cli.js';
import { liveDeskStore } from '../../../kit/gate-desk/live.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { world } from './main-repair-named-fixture.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './goal-floor-accepts-another-real-scene.js';

test('pack and expected result register the runnable scene', () => {
  const pack = Bun.YAML.parse(readFileSync('src/ux-sim/worlds/packs/land/goal-floor-accepts-another-real-scene.yaml', 'utf8'));
  expect(pack).toEqual({ schema: 1, world: 'land', scenarios: [{ id: 'GOAL-FLOOR-ACCEPTS-ANOTHER-REAL-SCENE', module: 'src/ux-sim/sim-world/land/goal-floor-accepts-another-real-scene.ts' }] });
  const expected = JSON.parse(readFileSync('src/ux-sim/worlds/expect/land/goal-floor-accepts-another-real-scene.json', 'utf8'));
  expect(expected.schema).toBe(1);
  expect(expected.entries['land/GOAL-FLOOR-ACCEPTS-ANOTHER-REAL-SCENE']).toEqual({ expect: 'green', reason: 'Named scenes and missing options remain refused by the real admission gate.', greenSince: '2026-12-28' });
  expect(simWorldScenarios[0]?.id).toBe('GOAL-FLOOR-ACCEPTS-ANOTHER-REAL-SCENE');
});

test('the real goal-floor gate refuses named scenes, missing options and files, and unmeasured scenes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'goal-floor-scene-'));
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot: root } as SimWorldScenarioContext);
    expect(result).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the real goal-floor gate refuses a named scene even for a measured main repair', () => {
  const root = mkdtempSync(join(tmpdir(), 'goal-floor-repair-'));
  try {
    const w = world(root, 'product'), state = join(root, 'state'), cfg = join(root, 'cfg');
    mkdirSync(join(state, 'loop-agents/fleet-conductor'), { recursive: true });
    mkdirSync(cfg, { recursive: true });
    writeFileSync(join(cfg, 'config.json'), JSON.stringify({ land: { graph: { repo: w.cwd } } }));
    writeFileSync(join(state, 'loop-agents/fleet-conductor/ledger.json'), JSON.stringify({ goals: {
      repair: { ...w.goal, pr: 7, goal: `${w.goal.goal}\nTask: Run supervisors/GOAL-SIM-MAIN-PROOF.\n필수 장면: supervisors/GOAL-SIM-MAIN-PROOF` },
    } }));
    liveDeskStore(state).write({ ...w.job, queuedAt: '2026-12-25T00:00:00Z' });
    setElanousConfigDir(cfg);
    const deps = defaultLandDeps({ stateRoot: state });
    const pr = { number: 7, head: w.head, base: 'main', state: 'OPEN' as const, draft: false, title: 'main repair', author: 'sim', files: w.files, body: '' };
    const result = deps.reviewHold!(pr, null);
    if (!result) throw new Error('review hold returned no admission');
    expect(result.admit).toBe(false);
    expect(result.why).toContain('goal-floor-miss: scene:supervisors/GOAL-SIM-MAIN-PROOF');
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});
