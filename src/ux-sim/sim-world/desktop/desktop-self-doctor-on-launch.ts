import { showStartupDoctorWarning } from '../../../../apps/desktop/src/startup-diagnostics.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-SELF-DOCTOR-ON-LAUNCH-3',
  title: 'Desktop diagnostics wake the daemon on demand and show fresh results',
  async run({ recorder }) {
    for (const action of ['Continue', 'Wake daemon']) {
      const events: string[] = [];
      let daemonUp = false;
      let result: string | undefined;
      await showStartupDoctorWarning(
        false, 'Daemon: offline',
        async (args) => {
          events.push(args.join(' '));
          return { code: daemonUp ? 0 : 1, stdout: JSON.stringify({ ok: daemonUp }) };
        },
        () => {},
        async ({ buttons }) => {
          events.push('open diagnostics', action);
          return { response: buttons.indexOf(action) };
        },
        () => false,
        {
          wake: async () => {
            events.push('wake');
            daemonUp = true;
            return 'The daemon is responding.';
          },
          showResult: async (detail) => { result = detail; },
        },
      );
      recorder.event('desktop.startup-repair', { action, events, result });
      const expected = ['doctor --json', 'open diagnostics', action];
      if (action === 'Wake daemon') expected.push('wake', 'doctor --json');
      if (events.join('\n') !== expected.join('\n')) {
        return { ok: false, diff: `Unexpected diagnostic events: ${events.join(', ')}` };
      }
      if (action === 'Wake daemon' ? !result?.includes('{"ok":true}') : result !== undefined) {
        return { ok: false, diff: `Unexpected diagnostic result: ${result}` };
      }
    }
    return { ok: true };
  },
}];
