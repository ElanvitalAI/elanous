import { runWaitLinesReasonGate } from '../../../../scripts/ratchets/wait-lines-reason.js';
import { simWorldScenarios as prior } from './heal-fix-main-status-stale-2612230035.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REPAIR-53473-REST-REMAINING',
  title: 'The deadline repair survives the wait reason ratchet',
  async run(ctx) {
    const previous = await prior[0]!.run(ctx);
    if (!previous.ok) return previous;
    const header = 'diff --git a/src/example.ts b/src/example.ts\n--- a/src/example.ts\n+++ b/src/example.ts\n@@ -0,0 +1,2 @@\n';
    const wait = '+const deadline = new Promise(resolve => setTimeout(resolve, limitMs));\n';
    const reason = '+// Bound the lock lifetime by the configured check limit; abort also signals the verifier to stop.\n';
    const logs: string[] = [];
    const red = runWaitLinesReasonGate({ diff: header + '+\n' + wait, log: message => logs.push(message) });
    const green = runWaitLinesReasonGate({ diff: header + reason + wait, log: () => {} });
    if (red !== 1 || green !== 0 || !logs.join('\n').includes('src/example.ts:2'))
      return simWorldFailure('Wait reason ratchet did not distinguish an unexplained deadline from an explained one');
    ctx.recorder.event('land-repair.wait-reason', { red, green });
    return { ok: true };
  },
}];
