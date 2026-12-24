// A gate snapshot can expire while a shard waits. Drive the train check, faking only its devices.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTrainCheck } from '../../../land-graph/train/check.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-GATE-CAPACITY-LOW-2612231107-REST-E1',
  title: 'A stopped capacity-limited train resumes on a refreshed gate snapshot',
  async run(ctx) {
    const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
    policy.check.shards = ['ratchet'];
    const busy = { host: 'busy', spot: false }, spare = { host: 'spare', spot: false };
    async function check(name: string, release: boolean) {
      const path = join(ctx.universeRoot, `${name}.json`);
      writeFileSync(path, JSON.stringify([busy]));
      const calls: string[] = [];
      const run = createTrainCheck({ now: () => 0, ledger: row => ctx.recorder.event('train', row),
        check: async () => { throw Error('unexpected combined check'); },
        shards: { pool: async () => [busy, spare], ratchetPool: () => JSON.parse(readFileSync(path, 'utf8')),
          run: async (_, host) => {
            calls.push(host.host);
            if (host.host === 'busy') {
              if (release) writeFileSync(path, JSON.stringify([busy, spare]));
              return { verdict: 'unmeasured', detail: 'ratchet: queued for guardian capacity', signature: 'ratchet:no-free-slot' };
            }
            return { verdict: 'green', detail: 'passed' };
          } } }, policy);
      const result = await run(`commit-${name}`, 'main', [], false);
      ctx.recorder.event('capacity.outcome', { name, verdict: result.verdict, calls });
      return { verdict: result.verdict, calls: calls.join(',') };
    }
    // Control: with no available repair, the line cannot certify or continue.
    const stopped = await check('stopped', false);
    if (stopped.verdict !== 'unmeasured' || stopped.calls !== 'busy')
      return simWorldFailure(`Expected stopped unmeasured/busy; observed ${JSON.stringify(stopped)}`);
    // Existing repair: refreshed guardian capacity admits the next host and keeps the line moving.
    const resumed = await check('resumed', true);
    if (resumed.verdict !== 'green' || resumed.calls !== 'busy,spare')
      return simWorldFailure(`Expected resumed green/busy,spare; observed ${JSON.stringify(resumed)}`);
    return { ok: true };
  },
}];
