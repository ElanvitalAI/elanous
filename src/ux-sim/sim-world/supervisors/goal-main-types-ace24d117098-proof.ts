import { cliRestart } from './RELAY-RESTART-WAIT.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-ACE24D117098-PROOF',
  title: 'Supervisor child streams fail closed when unavailable',
  async run(ctx) {
    for (const stream of ['stdout', 'stderr'] as const) {
      const message = await cliRestart(ctx.universeRoot, stream).then(() => 'unexpected success', e => String(e));
      if (message !== `Error: child ${stream} is unavailable`) {
        return { ok: false, reason: `${stream} absence was not reported`, diff: message };
      }
      ctx.recorder.event('missing-child-stream', { stream, message });
    }
    return { ok: true };
  },
}];
