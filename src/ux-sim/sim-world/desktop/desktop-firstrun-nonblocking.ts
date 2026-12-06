import { once } from 'node:events';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { startBrowserBridge } from '../../../../apps/desktop/src/browser-bridge.js';
import { showStartupDoctorWarning } from '../../../../apps/desktop/src/startup-diagnostics.js';
import type { SimWorldScenario } from '../types.js';

// Acceptance deadline from DESKTOP-FIRSTRUN-NONBLOCKING. Only the sheet and doctor are simulated.
const bridgeDeadlineMs = 1_000;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-FIRSTRUN-NONBLOCKING',
  title: 'The desktop bridge answers during first-run checks and quits with a warning open',
  async run({ universeRoot, recorder }) {
    for (const healthy of [true, false]) {
      const bridge = await startBrowserBridge({
        home: universeRoot, file: 'browser-bridge.json', maxBodyBytes: 64,
        handler: async (action) => ({ action }),
      });
      const quit = new AbortController();
      let marked = false;
      let sheetShown = false;
      try {
        const check = showStartupDoctorWarning(
          true, '', async () => ({ code: healthy ? 0 : 1, stdout: JSON.stringify({ ok: healthy }) }),
          () => { marked = true; },
          async () => {
            sheetShown = true;
            await once(quit.signal, 'abort');
            return { response: 2 };
          },
          () => quit.signal.aborted,
        );
        // Leave the simulated sheet open without a person's response while calling the real bridge.
        if (healthy) await check;
        const { port, token } = bridge.discovery;
        const response = await fetch(`http://127.0.0.1:${port}/v1/browser/state`, {
          method: 'POST', headers: { authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(bridgeDeadlineMs),
        });
        const reply = await response.json();
        if (!response.ok || reply.action !== 'state' || !marked || sheetShown === healthy) {
          return { ok: false, diff: `Unexpected first-run state: ${JSON.stringify({ healthy, marked, sheetShown, reply })}` };
        }

        const bridgeClosed = once(bridge.server, 'close', { signal: AbortSignal.timeout(bridgeDeadlineMs) });
        quit.abort();
        bridge.stop();
        await Promise.all([check, bridgeClosed]);
        const discoveryDir = join(universeRoot, '.elanous', 'desktop');
        if (existsSync(discoveryDir) && readdirSync(discoveryDir).length) {
          return { ok: false, diff: 'Quit left the browser bridge discovery file behind' };
        }
        recorder.event('desktop.first-run', { healthy, sheetShown, bridgeAnswered: true, quit: true });
      } finally {
        quit.abort();
        bridge.stop();
      }
    }
    return { ok: true };
  },
}];
