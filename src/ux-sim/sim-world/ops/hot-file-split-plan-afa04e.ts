import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { composeTrain, parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { parseLandTrainPolicy as parsePolicy } from '../../../land-graph/train/policy.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-PLAN-AFA04E',
  title: 'Train policy parsing preserves boarding and deferral decisions',
  async run(ctx) {
    const path = join(ctx.universeRoot, 'train.yaml');
    writeFileSync(path, `schema: 1
freshness: { max_behind: 10, max_base_age_h: 1, pretsc_behind: 2, pretsc_hosts: '', pretsc_timeout_sec: 3, stale_action: refresh }
train: { max_cars: 2, target_green: 0.8, receipt_max_age_min: 90 }
risk: { base_green: 0.9, floor: 0.3, ceil: 0.99, per_100_changed_lines: 0.01, hub_touch: 0.15, per_prior_refusal: 0.05, per_path_refusal: 0.04, hub_paths: [package.json], hub_suffixes: [] }
isolate: { max_ejects: 2 }
check: { tsc_hosts: '', timeout_sec: 60, shards: [tsc] }
intake: { workers: 2, window: 20, idle_sec: 30, hold_backoff_sec: 600, card_after_holds: 3 }
classes:
  scene: { max_cars: 6, skip_isolation: true, base_green: 0.99, pattern: '[.]md$' }
  hub: { max_cars: 1, pattern: '^bun[.]lock$' }
`);
    if (parseLandTrainPolicy !== parsePolicy) return simWorldFailure('Planner uses a different parser', 'Expected the policy module export');
    const policy = parseLandTrainPolicy(readFileSync(path, 'utf8'));
    const car = (pr: number, file: string): Car => ({
      pr, head: String(pr), files: [file], changedLines: 10, priorRefusals: 0, receipt: 'r/' + pr,
    });
    const plan = composeTrain([car(1, 'a.ts'), car(2, 'a.ts'), car(3, 'b.ts'), car(4, 'package.json'), car(5, 'c.ts')], policy);
    const actual = { ...plan, train: plan.train.map(c => c.pr), empty: composeTrain([], policy) };
    ctx.recorder.event('train.composed', actual);
    const expected = {
      train: [1, 3], cls: 'normal', pGreen: 0.81,
      deferred: [{ pr: 2, reason: 'overlap', with: [1] }, { pr: 4, reason: 'class' }, { pr: 5, reason: 'size' }],
      unread: [],
      empty: { train: [], deferred: [], cls: null, pGreen: 1, unread: [] },
    };
    if (!isDeepStrictEqual(actual, expected)) return simWorldFailure('Boarding changed', JSON.stringify(actual));
    return { ok: true };
  },
}];
