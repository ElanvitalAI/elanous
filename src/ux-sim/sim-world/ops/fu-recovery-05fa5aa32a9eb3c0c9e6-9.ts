import { join } from 'node:path';
import { catchTick } from '../../../kit/director-catch/live.js';
import { appendJsonl } from '../../../kit/homeostasis/ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-RECOVERY-05FA5AA32A9EB3C0C9E6-9',
  title: 'Compare host verdicts only for the same train batch',
  async run(ctx) {
    const root = ctx.universeRoot;
    const at = '2026-12-21T07:00:00Z';
    const now = Date.parse(at);
    const car = [48238, '4f26c62ab50a1ce7d56a00ab2fc269d16c2516c8'];
    const train = join(root, 'land-graph/train.jsonl');
    const attempt = (host: string, verdict: string, cars: unknown[]) =>
      appendJsonl(train, { at, event: 'train.shard-attempt', shard: 'tsc', host, verdict, main: '1'.repeat(40), carsKey: JSON.stringify(cars) });
    // #50021: WATCH opens a case and orders the repair by recipe. The host finding has no recipe, so the finding itself is read here, not a submission.
    const tick = () => catchTick(root, now, {
      snapshot: { at: now, count: 1 }, decisions: [],
      hosts: () => ['spot-aws-12211508-a420c34b', 'aws7'],
      git: () => ({ status: 0, stdout: '25', stderr: '' }),
      door: () => ({ rc: 0, out: '' }),
    }).result.active.filter(k => k.startsWith('Host environment suspected:'));
    attempt('spot-aws-12211508-a420c34b', 'red', [car, [48239, 'other']]);
    attempt('aws7', 'green', [car]);
    const split = tick();
    ctx.recorder.event('split', { count: split.length });
    if (split.length) return simWorldFailure(JSON.stringify(split), 'Split retry implicated a host');

    attempt('spot-aws-12211508-a420c34b', 'red', [car]);
    tick();
    const alerts = tick();
    ctx.recorder.event('same-batch', { alerts });
    if (JSON.stringify(alerts) !== JSON.stringify(['Host environment suspected:48238@4f26c62ab50a1ce7d56a00ab2fc269d16c2516c8/tsc']))
      return simWorldFailure(JSON.stringify(alerts), 'Expected one matching host finding');
    return { ok: true };
  },
}];
