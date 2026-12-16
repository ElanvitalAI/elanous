import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { launchAdminKit } from '../../../../apps/desktop/src/first-run-win.js';
import { windowsDoctorRows } from '../../../../apps/desktop/src/health-doctor.js';
import { runAdminTask, type SchedulerProcess } from '../../../../apps/desktop/src/win-schtask-elevate.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'rtcu-win-schtask-preelevate',
  title: 'Windows setup checks the registered action before choosing a named run or UAC',
  async run(ctx) {
    const bytes = readFileSync(new URL('../../../../scripts/windows-setup.ps1', import.meta.url));
    const registered = createHash('sha256').update(bytes).digest('hex').toUpperCase();
    for (const [observed, status, route] of [
      [registered, 'registered', 'scheduled-task'],
      ['absent', 'absent', 'uac'],
      ['changed', 'fingerprint-mismatch', 'uac'],
    ] as const) {
      const runs: string[] = [];
      const scheduler: SchedulerProcess = async (mode, name) => {
        if (mode === 'inspect') return observed;
        runs.push(name);
        return 'completed';
      };
      const rows = await windowsDoctorRows(scheduler);
      const result = await launchAdminKit('windows-setup.ps1', scheduler);
      const uac = result.route === 'uac' && result.command[0] === 'powershell.exe'
        && result.command[1].some(arg => arg.includes('-Verb RunAs'));
      const event = { rows, route: result.route, runs, uac };
      ctx.recorder.event(status === 'fingerprint-mismatch' ? 'desktop.setup.mismatch' : 'desktop.setup.launch', event);
      if (rows.length !== 1 || rows[0]?.kind !== 'scheduled-task' || rows[0].status !== status ||
          result.route !== route || uac !== (route === 'uac') ||
          (result.route === 'scheduled-task' && result.code !== 0) ||
          JSON.stringify(runs) !== (route === 'uac' ? '[]' : '["ElanousWindowsSetup"]')) {
        return { ok: false, diff: JSON.stringify(event) };
      }
    }
    const calls: string[] = [];
    const scheduler: SchedulerProcess = async mode => { calls.push(mode); return registered; };
    const unknown = await runAdminTask('other', [], scheduler);
    const injected = await runAdminTask('ElanousWindowsSetup', ['-Command'], scheduler);
    ctx.recorder.event('desktop.setup.denied', { unknown, injected, calls });
    return unknown === 'denied' && injected === 'denied' && !calls.length
      ? { ok: true } : { ok: false, diff: 'Unexpected scheduler access for untrusted input' };
  },
}];
