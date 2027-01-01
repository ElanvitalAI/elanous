// The real preparation graph over a machine that cannot read its note or has no brain to ask.
import { join } from 'node:path';
import { liveRealWork, prepareMachine } from '../../../res-graphs/machine-prepare.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-READ-AND-THINK-NO-ANSWER',
  title: 'An unread note or an absent brain cannot pass preparation',
  async run(ctx) {
    const wrong: string[] = [];
    for (const kind of ['read', 'think'] as const) {
      let registered = false;
      const work = liveRealWork({ brain: () => null, repoDir: '.', hqRepo: () => '.', timeoutMs: 1000,
        ssh: async () => ({ status: 1, stdout: '', stderr: 'required read failed', startMs: 0, endMs: 0 }) });
      const end = await prepareMachine(join(ctx.universeRoot, kind),
        { host: `unanswered-${kind}`, kind: 'spot', roles: [kind === 'think' ? 'hand' : 'test'] },
        { now: () => 0, steps: { think: () => work.think('m'), store: () => work.store('m'),
          register: async () => { registered = true; return null; } }, record: () => {} });
      ctx.recorder.event('spot.unanswered', { kind, ...end, registered });
      if (end.exit !== 'lost' || registered || !end.why.includes(kind === 'think' ? 'no brain answered' : 'required read failed'))
        wrong.push(`${kind}: ${JSON.stringify({ end, registered })}`);
    }
    return wrong.length ? simWorldFailure('preparation did not report the failure', wrong.join('\n')) : { ok: true };
  },
}];
