import { join } from 'node:path';
import { driveHandTuiAfterEnospc } from '../../hand-tui-wedged-after-enospc.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HAND-TUI-WEDGED-AFTER-ENOSPC',
  title: 'A session-lock write failure leaves the queued input free to start a turn',
  async run(ctx) {
    for (const inject of [true, false]) {
      const observed = await driveHandTuiAfterEnospc(join(ctx.universeRoot, inject ? 'fault' : 'control'), inject);
      ctx.recorder.event('hand-tui-enospc', { inject, ...observed });
      if (observed.ptyError || !observed.queuedBeforeFault || !observed.nextTurnStarted
        || observed.childFault !== inject || observed.parentFault !== inject || observed.loggedEnospc !== inject
        || observed.toolStatusUnavailable || observed.paneTurn !== 'idle' || observed.poolState !== 'idle') {
        return { ok: false, diff: JSON.stringify({ inject, ...observed }) };
      }
    }
    return { ok: true };
  },
}];
