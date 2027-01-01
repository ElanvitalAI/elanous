// Proof scene: list output is produced through the real action runner; only Task Scheduler is fake.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { runAction } from '../../../win-actions/run.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SCHEDULE-A-WINDOWS-JOB-C3',
  title: 'Windows job lists explain when its action no longer exists',
  async run(ctx) {
    const root = process.cwd();
    const configRoot = join(ctx.universeRoot, 'config');
    mkdirSync(join(configRoot, 'win-actions'), { recursive: true });
    const spawn = (_file: string, _args: string[], env: NodeJS.ProcessEnv, _input: string) => {
      if (env.ELANOUS_WIN_ACTION !== 'schedule.list') return { status: 0, stdout: '{"ok":true,"result":{}}' };
      return { status: 0, stdout: JSON.stringify({ ok: true, result: [
        { name: 'Monday report', action: 'pc.about' },
        { name: 'Retired report', action: 'gone.action' },
      ] }) };
    };
    try {
      const listed = await runAction('schedule.list', {}, { root, configRoot, spawn });
      const rows = (listed as { result: { result: Array<Record<string, unknown>> } }).result.result;
      const retired = rows.find(row => row.name === 'Retired report');
      if (retired?.actionMissing !== true || retired.actionStatus !== 'action no longer exists') {
        throw new Error(`missing-action status was not explicit: ${JSON.stringify(retired)}`);
      }
      const live = rows.find(row => row.name === 'Monday report');
      if (live?.actionMissing !== false) throw new Error(`existing action was marked missing: ${JSON.stringify(live)}`);
      ctx.recorder.event('windows.schedule.missing-action', { ok: true });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.message : String(error), 'list did not explain the missing action');
    }
  },
}];
