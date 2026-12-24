// An independent partial boundary: these checks do not claim the default scene pack is complete.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { exitCodeOf, runElanSimScene } from '../../elan-sim/run.js';
import { behaviorConfig, lintBehavior } from '../../elan-sim/behavior.js';
import { parseElanSimScene } from '../../elan-sim/scene.js';
import { REPO_ROOT } from '../../elan-sim/policy.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TRAIN-MANAGER-EXPECTATION-BOUNDARY',
  title: 'Train manager unresolved and incorrect expectations fail',
  async run(ctx) {
    const file = join(REPO_ROOT, 'src/ux-sim/elan-sim/scenes/train-manager/TRAIN-MANAGER-LANDING.yaml');
    const parsed = parseElanSimScene(readFileSync(file, 'utf8'), file);
    if (!parsed.scene) return simWorldFailure(parsed.errors.join('; '), 'Train manager scene could not be parsed');
    const opts = { universeRoot: ctx.universeRoot };
    const config = behaviorConfig(join(REPO_ROOT, 'graphs/loop-agents/train-manager'));
    if (!config) return simWorldFailure('missing simulation configuration', 'Train manager must declare its behavior table');
    const rows = lintBehavior(readFileSync(config.behavior, 'utf8'), 'train-manager');
    for (const id of ['refusal-top-rx', 'lane-empty-quiet', 'merge-deny-card']) {
      if (!rows.has(id)) return simWorldFailure(id, 'Missing behavior row');
    }
    for (const [name, id, value, actions] of [
      ['quiet.yaml', 'lane-empty-quiet', 0, 0],
      ['refusal.yaml', 'refusal-top-rx', 5, 1],
    ] as const) {
      const sceneFile = join(REPO_ROOT, 'graphs/loop-agents/train-manager', name);
      const input = parseElanSimScene(readFileSync(sceneFile, 'utf8'), sceneFile);
      if (!input.scene) return simWorldFailure(input.errors.join('; '), 'Default scene could not be parsed');
      if (!input.scene.expect.some(e => e.kind === 'behavior' && e.row === id)) return simWorldFailure(id, 'Default scene must assert its behavior row');
      const first = await runElanSimScene(input.scene, opts);
      const second = await runElanSimScene(input.scene, opts);
      if (first.verdict !== 'pass' || second.verdict !== 'pass' || first.digest !== second.digest ||
          first.ticks[0]?.kpi.value !== value || first.ticks[0]?.events.filter(e => e.kind === 'acted').length !== actions) {
        return simWorldFailure(JSON.stringify({ first, second }), 'Default scene must pass with deterministic KPI and actions');
      }
    }
    const unreadable = await runElanSimScene({ ...parsed.scene, world: { open_prs: [], ledger: 'unreadable' }, expect: [{ tick: 1, kind: 'behavior', row: 'lane-empty-quiet' }] }, opts);
    if (unreadable.verdict !== 'fail' || unreadable.ticks[0]?.kpi.value !== null || !unreadable.expect[0]?.why.includes('미정')) {
      return simWorldFailure(JSON.stringify(unreadable), 'Unreadable ledger must not be treated as an empty ledger');
    }
    const unknown = await runElanSimScene({ ...parsed.scene, expect: [{ tick: 1, kind: 'behavior', row: 'missing-row' }] }, opts);
    ctx.recorder.event('unresolved', { verdict: unknown.verdict, expect: unknown.expect });
    if (unknown.verdict !== 'fail' || unknown.expect[0]?.pass !== false || !unknown.expect[0]?.why.includes('미정')) {
      return simWorldFailure(JSON.stringify(unknown), 'An unknown row must be unresolved and fail');
    }
    const wrong = await runElanSimScene({ ...parsed.scene, expect: [{ tick: 1, kind: 'acted', count: 0 }] }, opts);
    const code = exitCodeOf([{ file, receipt: wrong, errors: [] }]);
    ctx.recorder.event('wrong-expectation', { verdict: wrong.verdict, code });
    if (wrong.verdict !== 'fail' || wrong.expect[0]?.pass !== false || code !== 1) {
      return simWorldFailure(JSON.stringify({ verdict: wrong.verdict, code, expect: wrong.expect }), 'An incorrect expectation must fail with exit code 1');
    }
    return { ok: true };
  },
}];
