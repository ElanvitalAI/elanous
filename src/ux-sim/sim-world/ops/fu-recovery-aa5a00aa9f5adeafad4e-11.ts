import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTrainCheck } from '../../../land-graph/train/check.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-RECOVERY-AA5A00AA9F5ADEAFAD4E-11',
  title: 'Retry unmeasured train checks on healthy hosts',
  async run(ctx) {
    const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
    policy.check.shards = ['ratchet'];
    const file = join(ctx.universeRoot, 'gate-pool.json');
    const busy = { host: 'busy', spot: false };
    const spare = { host: 'spare', spot: false };
    const calls: string[] = [];
    const check = createTrainCheck({
      now: () => 0, ledger: row => ctx.recorder.event('train', row),
      check: async () => { throw Error('unexpected combined check'); },
      shards: {
        pool: async () => [busy, spare],
        ratchetPool: () => JSON.parse(readFileSync(file, 'utf8')),
        run: async (_, host) => {
          calls.push(host.host);
          if (host.host === 'busy') {
            writeFileSync(file, JSON.stringify([busy, spare]));
            return { verdict: 'unmeasured', detail: 'ratchet: queued for guardian capacity', signature: 'ratchet:no-free-slot' };
          }
          return { verdict: 'green', detail: 'passed' };
        },
      },
    }, policy);
    // Source: recovery inbox 6/8. Six immediate refusals and two direct measurements.
    for (let i = 0; i < 8; i++) {
      calls.length = 0;
      writeFileSync(file, JSON.stringify(i < 6 ? [busy] : [spare]));
      const result = await check('bundle-' + i, 'main', [], false);
      if (result.verdict !== 'green' || calls.join(',') !== (i < 6 ? 'busy,spare' : 'spare'))
        return simWorldFailure('Train did not measure on the available gate', JSON.stringify({ i, calls, result }));
    }
    return { ok: true };
  },
}];
