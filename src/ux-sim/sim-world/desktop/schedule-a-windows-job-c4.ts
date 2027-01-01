// Proof scene: duplicate scheduling goes through the real action runner; only Task Scheduler is fake.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { runAction } from '../../../win-actions/run.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SCHEDULE-A-WINDOWS-JOB-C4',
  title: 'Windows job names require confirmation before replacement',
  async run(ctx) {
    const root = process.cwd();
    const configRoot = join(ctx.universeRoot, 'config');
    mkdirSync(join(configRoot, 'win-actions'), { recursive: true });
    let held = '', adds = 0;
    const spawn = (_file: string, _args: string[], env: NodeJS.ProcessEnv, input: string) => {
      if (env.ELANOUS_WIN_ACTION !== 'schedule.add') return { status: 0, stdout: JSON.stringify({ ok: true, result: held ? [{ name: 'Monday report', arguments: held }] : [] }) };
      adds += 1;
      const oldArguments = held || null;
      held = String((JSON.parse(input) as { arguments?: string }).arguments);
      return { status: 0, stdout: JSON.stringify({ ok: true, result: { name: 'Monday report', nextRun: null, oldArguments } }) };
    };
    const job = { name: 'Monday report', action: 'pc.about', input: { region: 'EU' }, schedule: { frequency: 'weekly', days: ['Monday'], time: '09:00' } };
    try {
      const first = await runAction('schedule.add', job, { root, configRoot, launcher: 'elanous.cmd', spawn, yes: true });
      if ((first as Record<string, unknown>).ok !== true || adds !== 1) throw new Error('initial schedule was not created');
      const original = held, replacement = { ...job, input: { region: 'US' } };
      const silent = await runAction('schedule.add', replacement, { root, configRoot, launcher: 'elanous.cmd', spawn, yes: true });
      if (silent.ok || adds !== 1 || held !== original) throw new Error(`--yes alone replaced a job: ${JSON.stringify(silent)}`);
      const preview = await runAction('schedule.add', { ...replacement, replace: true }, { root, configRoot, launcher: 'elanous.cmd', spawn });
      const previewRecord = preview as Record<string, unknown>;
      if (previewRecord.approvalRequired !== true || adds !== 1 || !preview.confirmation?.includes('replaces the job «Monday report»')) throw new Error(`the question does not name the job that goes: ${JSON.stringify(preview)}`);
      if (held !== original) throw new Error('existing job input changed during preview');
      ctx.recorder.event('windows.schedule.no-implicit-replace', { ok: true });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.message : String(error), 'same-name scheduling replaced a job without explicit confirmation');
    }
  },
}];
