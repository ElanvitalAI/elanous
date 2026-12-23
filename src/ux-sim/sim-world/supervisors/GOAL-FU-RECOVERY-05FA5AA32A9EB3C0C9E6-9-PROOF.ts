import { join } from 'node:path';
import { catchTick } from '../../../kit/director-catch/live.js';
import { appendJsonl } from '../../../kit/homeostasis/ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-05FA5AA32A9EB3C0C9E6-9-PROOF',
  title: 'Host verdicts are compared only within the identical train batch',
  async run(ctx) {
    const at = '2026-12-21T07:00:00Z', now = Date.parse(at);
    const train = join(ctx.universeRoot, 'land-graph/train.jsonl');
    const attempt = (host: string, verdict: string, cars: [number, string][], shard = 'tsc') =>
      appendJsonl(train, { at, event: 'train.shard-attempt', shard, host, verdict, main: '1111111111111111111111111111111111111111', carsKey: JSON.stringify(cars) });
    const tick = () => catchTick(ctx.universeRoot, now, {
      snapshot: { at: now, count: 1 }, decisions: [], hosts: () => ['spot', 'fixed'],
      git: () => ({ status: 0, stdout: '25', stderr: '' }), door: () => ({ rc: 0, out: '' }),
    }).result.active.filter(k => k.startsWith('Host environment suspected:'));

    attempt('spot', 'red', [[7, 'aaa'], [8, 'bbb']]);
    attempt('fixed', 'green', [[7, 'aaa']]);
    attempt('fixed', 'green', [[7, 'aaa'], [8, 'ccc']]);
    attempt('fixed', 'green', [[7, 'aaa'], [8, 'bbb']], 'lint');
    const split = tick();
    ctx.recorder.event('different-batches-and-shard', { findings: split });
    if (JSON.stringify(split) !== '[]') return simWorldFailure(JSON.stringify(split), 'Different batches or shards implicated a host');

    attempt('fixed', 'green', [[7, 'aaa'], [8, 'bbb']]);
    tick();
    const same = tick();
    ctx.recorder.event('identical-batch', { findings: same });
    if (JSON.stringify(same) !== JSON.stringify(['Host environment suspected:7@aaa/tsc', 'Host environment suspected:8@bbb/tsc']))
      return simWorldFailure(JSON.stringify(same), 'Expected both cars of the identical batch to be implicated');
    return { ok: true };
  },
}];
