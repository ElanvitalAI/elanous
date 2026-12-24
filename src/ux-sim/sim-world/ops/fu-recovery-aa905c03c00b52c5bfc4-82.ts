import { join } from 'node:path';
import { catchTick } from '../../../kit/director-catch/live.js';
import { appendJsonl, readJson, writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-RECOVERY-AA905C03C00B52C5BFC4-82',
  title: 'Only matching train batches and phases establish host disagreement',
  async run(ctx) {
    const root = ctx.universeRoot;
    const now = Date.now(), at = new Date(now).toISOString();
    const head = '33e35e307ae8ddd3348905ae79b37be092dbba4d';
    const car = [49168, head];
    const attempt = (host: string, verdict: string, cars = [car], pretsc = false) =>
      appendJsonl(join(root, 'land-graph/train.jsonl'), {
        at, event: 'train.shard-attempt', shard: 'tsc', carsKey: JSON.stringify(cars), main: head, host, verdict, pretsc,
      });
    writeJsonAtomic(join(root, 'land-rail/main-status.json'), { checkedAt: at, status: 'green', head });
    const reports = () => Object.values(readJson<{ episodes: Record<string, { line: string; ref: string }> }>(
      join(root, 'loop-agents/fed-auditor/catch/heal.json'))?.episodes ?? {})
      .filter(e => e.line === 'Host environment suspected').map(e => e.ref);
    const tick = () => catchTick(root, now, {
      snapshot: { at: now, count: 1 }, decisions: [], hosts: () => ['msb1', 'spot-aws-12211826-e8413691'],
      git: args => ({ status: 0, stderr: '', stdout: args[0] === 'rev-parse' ? head : '25' }),
      door: () => ({ rc: 0, out: '' }),
    });
    attempt('msb1', 'green');
    attempt('spot-aws-12211826-e8413691', 'red', [car, [49169, 'b'.repeat(40)]]);
    attempt('spot-aws-12211826-e8413691', 'red', [car], true);
    tick();
    ctx.recorder.event('different-inputs', { count: reports().length });
    if (reports().length) return simWorldFailure(reports().join(), 'Different inputs must stay silent');
    attempt('spot-aws-12211826-e8413691', 'red');
    tick();
    tick();
    ctx.recorder.event('same-input-replay', { reports: reports() });
    if (reports().join() !== '49168@33e35e307ae8ddd3348905ae79b37be092dbba4d/tsc')
      return simWorldFailure(reports().join(), 'Expected a single matching host disagreement across restart');
    return { ok: true };
  },
}];
