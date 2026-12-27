import { cliRestart } from './RELAY-RESTART-WAIT.js';
import type { SimWorldScenario } from '../types.js';

// This pins the delivered stream handling only; the original diagnostic bundle is still needed for C1.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-TYPES-ACE24D117098-REST-REMAINING',
  title: 'Preserve delivered supervisor stream checks',
  async run(ctx) {
    for (const stream of ['stdout', 'stderr'] as const) {
      const message = await cliRestart(ctx.universeRoot, stream).then(() => 'unexpected success', error => String(error));
      const expected = stream === 'stdout' ? 'Error: child stdout is unavailable' : 'Error: child stderr is unavailable';
      if (message !== expected) return { ok: false, reason: `${stream} absence was not reported`, diff: message };
      ctx.recorder.event('missing-child-stream', { stream, message });
    }
    return { ok: true };
  },
}];
