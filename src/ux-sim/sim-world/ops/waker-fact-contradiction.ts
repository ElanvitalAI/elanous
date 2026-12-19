import { hostname } from 'node:os';
import { join } from 'node:path';
import { CommitmentLedger } from '../../../commitment/ledger.js';
import { armWaker, defaultWaitProbes, evaluateWaker, type SelfTimerDeps } from '../../../msg/self-timer-watch.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WAKER-FACT-CONTRADICTION',
  title: 'Expired wakers report observed PR and file states',
  async run(ctx) {
    let time = Date.parse('2026-12-18T00:00:00Z');
    const now = () => new Date(time);
    const emit = () => {};
    const ledger = new CommitmentLedger({ root: join(ctx.universeRoot, 'ledger'), now, emit });
    const notices: string[] = [];
    const states = new Map([[41990, 'OPEN'], [41991, 'MERGED']]);
    const probes = defaultWaitProbes();
    const reads: string[] = [];
    const deps: SelfTimerDeps = {
      root: join(ctx.universeRoot, 'wakers'), ledger, now, emit,
      probes: {
        ...probes,
        async prMerged(pr) { reads.push('pr-merged:' + pr); return states.get(pr) === 'MERGED'; },
        async fileExists(path) { reads.push('file:' + path); return probes.fileExists(path); },
      },
      postNotice: async (_seat, body) => notices.push(body),
    };
    const missing = join(ctx.universeRoot, 'absent.json');
    for (const [condition, outcome, expectedFact] of [
      ['pr-merged:41990', 'expired', 'no merge recorded for PR #41990'],
      [`file:${missing}`, 'expired', () => `file not found ${missing} (host=${hostname()}, checkedAt=${now().toISOString()})`],
      ['pr-merged:41991', 'fired', 'PR #41991 merged'],
    ] as const) {
      const { entry } = ledger.add({ seat: 'OP', sessionId: 'sim', text: condition, evidence: condition, doneWhen: condition });
      const { waker } = armWaker({ seat: 'OP', commitmentId: entry.id, condition, withinMs: 60_000, autoClose: true }, deps);
      time += 60_000;
      const tick = await evaluateWaker('OP', waker.id, deps);
      const expected = typeof expectedFact === 'function' ? expectedFact() : expectedFact;
      const facts = notices[0]?.match(/NOT MET · facts: (.*)/)?.[1];
      const actual = { condition, outcome: tick.outcome, facts, reads: [...reads], notices: [...notices] };
      ctx.recorder.event('waker.notice', actual);
      if (tick.outcome !== outcome || reads.length !== 1 || reads[0] !== condition || notices.length !== 1 ||
          (outcome === 'expired' ? facts !== expected : tick.waker.evidence !== expected)) {
        return simWorldFailure('Waker verdict and evidence disagree', JSON.stringify({ expected, actual }));
      }
      reads.length = notices.length = 0;
    }
    return { ok: true };
  },
}];
