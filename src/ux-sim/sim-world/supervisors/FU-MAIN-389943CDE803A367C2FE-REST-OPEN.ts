import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-389943CDE803A367C2FE-REST-OPEN';
const file = 'src/ux-sim/sim-world/supervisors/GOAL-READINESS-MANUAL-CHECKLISTS-PROOF.test.ts';
const name = 'pregate: root_free_kb holds until repaired';
const root = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'The root disk gate holds until repaired and existing readiness checks remain green',
  async run(ctx) {
    for (const args of [['-t', name], []]) {
      const result = spawnSync(process.execPath, ['test', file, ...args], { cwd: root, encoding: 'utf8' });
      const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
      const passes = output.match(/(?:^|\n)\s*(\d+) pass\s*(?:\n|$)/);
      // source: src/ux-sim/sim-world/supervisors/GOAL-READINESS-MANUAL-CHECKLISTS-PROOF.test.ts (23 existing tests)
      if (result.error || result.status !== 0 || !passes || Number(passes[1]) < (args.length ? 1 : 23)
          || !/(?:^|\n)\s*0 fail\s*(?:\n|$)/.test(output)) {
        return simWorldFailure(`exit=${result.status}; error=${result.error?.message ?? 'none'}\n${output}`, `${id}: readiness checks failed or did not run`);
      }
      ctx.recorder.event('readiness.checks', { selection: args.length ? name : 'all', passes: Number(passes[1]) });
    }
    return { ok: true };
  },
}];
