// Drive the same incomplete-summary entry used by capsule collection.
import { childHarnessIncompleteSummary } from '../../../worker/fleet-child-harness.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CASE-REPAIR-50760A7A-21590-1-C2',
  title: 'Child answers survive clock markers',
  async run(ctx) {
    const summarize = (reply: string) => childHarnessIncompleteSummary({ state: 'blocked', reason: 'stopped: goal timeout', turns: 1, sessionId: null, reply });
    const local = summarize('The records do not establish why the child ran for 90 minutes.\nCHILD_CLOCK_LOCAL goal=G head=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa branch=capsule/x');
    const continued = summarize('verdict=needs-decompose\nCHILD_CLOCK_CONTINUE pr=123 head=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa branch=capsule/x');
    const empty = summarize('CHILD_CLOCK_LOCAL goal=G head=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa branch=capsule/x');
    const ordinary = summarize('ordinary diagnostic');
    const failures = [
      ...(!local.includes('last reply: The records do not establish why the child ran for 90 minutes.') ? ['local marker hid diagnostic'] : []),
      ...(!local.includes('\nCHILD_CLOCK_LOCAL goal=G head=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa branch=capsule/x') ? ['local marker lost'] : []),
      ...(!continued.includes('last reply: verdict=needs-decompose') ? ['continuation marker hid verdict'] : []),
      ...(!continued.includes('\nCHILD_CLOCK_CONTINUE pr=123 head=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa branch=capsule/x') ? ['continuation marker lost'] : []),
      ...(empty.includes('last reply:') || !empty.includes('\nCHILD_CLOCK_LOCAL goal=G head=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa branch=capsule/x') ? ['empty body was invented or marker lost'] : []),
      ...(!ordinary.includes('last reply: ordinary diagnostic') ? ['ordinary summary changed'] : []),
    ];
    ctx.recorder.event('summaries', { local, continued, empty, ordinary });
    return failures.length ? simWorldFailure(failures.join(' · ')) : { ok: true };
  },
}];
