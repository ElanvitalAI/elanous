import { showStartupDoctorWarning } from '../../../../apps/desktop/src/startup-diagnostics.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-SELF-DOCTOR-ON-LAUNCH-3',
  title: 'Desktop diagnostics expose one-click daemon wake & quarantine removal and surface repair or refresh failures',
  async run({ recorder }) {
    for (const mode of ['Continue', 'Wake daemon', 'Remove quarantine', 'repair-failure', 'refresh-failure'] as const) {
      const events: string[] = [];
      let repaired = false;
      let result: string | undefined;
      let checkCount = 0;
      const action = mode === 'repair-failure' ? 'Remove quarantine' : mode === 'refresh-failure' ? 'Wake daemon' : mode;
      await showStartupDoctorWarning(
        false, 'Daemon: offline · Quarantine: present',
        async (args) => {
          checkCount++;
          events.push(args.join(' '));
          if (mode === 'refresh-failure' && checkCount > 1) throw new Error('doctor recheck failed');
          return { code: repaired ? 0 : 1, stdout: JSON.stringify({ ok: repaired }) };
        },
        () => {},
        async ({ buttons }) => {
          // The plain-words sheet comes first (DESKTOP-FIRST-RUN-NO-SCARY-MODAL); the repair buttons sit behind «Show details».
          if (buttons.includes('Show details')) return { response: buttons.indexOf('Show details') };
          events.push('open diagnostics', action);
          return { response: buttons.indexOf(action) };
        },
        () => false,
        {
          wake: async () => {
            events.push('wake');
            repaired = true;
            return 'The daemon is responding.';
          },
          showResult: async (detail) => { result = detail; },
        },
        {
          remove: async () => {
            events.push('remove-quarantine');
            if (mode === 'repair-failure') throw new Error('xattr failed');
            repaired = true;
            return 'Quarantine attribute removed.';
          },
          showResult: async (detail) => { result = detail; },
        },
      );
      recorder.event('desktop.startup-repair', { mode, action, events, result });
      const expected = ['doctor --json', 'open diagnostics', action];
      if (action === 'Wake daemon') expected.push('wake', 'doctor --json');
      if (action === 'Remove quarantine') expected.push('remove-quarantine', 'doctor --json');
      if (events.join('\n') !== expected.join('\n')) {
        return { ok: false, diff: `Unexpected diagnostic events for ${mode}: ${events.join(', ')}` };
      }
      if (mode === 'Continue' && result !== undefined) {
        return { ok: false, diff: `Continue performed unexpected result refresh: ${result}` };
      }
      if ((mode === 'Wake daemon' || mode === 'Remove quarantine') && !result?.includes('{"ok":true}')) {
        return { ok: false, diff: `Missing healthy refreshed report for ${mode}: ${result}` };
      }
      if (mode === 'repair-failure' && (!result?.includes('Quarantine removal failed: xattr failed') || !result?.includes('{"ok":false}'))) {
        return { ok: false, diff: `Missing repair failure in report: ${result}` };
      }
      if (mode === 'refresh-failure' && !result?.includes('Local doctor unavailable: doctor recheck failed')) {
        return { ok: false, diff: `Missing refresh failure in report: ${result}` };
      }
    }
    return { ok: true };
  },
}];
