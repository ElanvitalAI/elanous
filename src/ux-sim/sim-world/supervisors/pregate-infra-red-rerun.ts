// SIM-WORLD supervisors · PREGATE-INFRA-RED-RERUN:
// PREGATE-INFRA-RED-NOT-REUSED — an infra RED / ERROR lane is evidence about the defective *host*,
// not a verdict about the head: a same-head resubmit must dispatch a fresh job on another host.
// A code RED that executed the focused step keeps the refused-reuse contract (PREGATE-SAME-HEAD-REUSE).
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const fixture = resolve(import.meta.dir, '../../../../seat-state/RES/tools/test_pregate_infrared_rerun.py');
const DEFECTIVE = 'defective-host';
const GOOD = 'good-host';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PREGATE-INFRA-RED-RERUN',
  title: 'An infra RED / ERROR lane reruns the same head on another host; a code RED stays refused',
  async run(ctx) {
    const run = spawnSync('python3', ['-B', fixture, ctx.universeRoot], { encoding: 'utf8' });
    if (run.status !== 0) return { ok: false, diff: run.error?.message ?? run.stderr };
    const outcomes = JSON.parse(run.stdout) as Record<string, AttemptPair>;
    ctx.recorder.event('sup:pregate-infra-red-rerun', { outcomes });
    // done-when: 출력 없는 RED 또는 결함 호스트 RED 뒤 같은 head 재제출이 다른 호스트에서 새 job 으로 돈다
    const reruns = (pair?: AttemptPair) => !!pair &&
      pair.attempt0.rc === 1 && pair.attempt0.dispatches.join(',') === DEFECTIVE &&
      pair.attempt1.rc === 0 && pair.attempt1.dispatches.join(',') === GOOD &&
      pair.attempt1.status === 'LIGHT_PASS_NOT_FULL_GATE';
    // control: a RED that judged the code is still refused with zero dispatches
    const refused = (pair?: AttemptPair) => !!pair &&
      pair.attempt1.rc === 1 && pair.attempt1.dispatches.length === 0;
    if (reruns(outcomes['error-lane']) && reruns(outcomes['outputless-red']) &&
        refused(outcomes['code-red'])) return { ok: true };
    return { ok: false, reason: 'infra-red rerun contract mismatch', diff: run.stdout };
  },
}];

interface Attempt {
  rc: number;
  dispatches: string[];
  status?: string | null;
}

interface AttemptPair {
  attempt0: Attempt;
  attempt1: Attempt;
}
