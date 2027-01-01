// Proof scene: the Windows action door, action registry and scheduler adapter are real; only PowerShell/Task Scheduler is fake.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runAction } from '../../../win-actions/run.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SCHEDULE-A-WINDOWS-JOB-C1',
  title: 'Windows job scheduling uses only confirmed Elanous actions',
  async run(ctx) {
    const root = process.cwd();
    const configRoot = join(ctx.universeRoot, 'config');
    mkdirSync(join(configRoot, 'win-actions'), { recursive: true });
    const scheduled = new Map<string, { arguments?: string; action?: string }>();
    const calls: string[] = [];
    const spawn = (_file: string, _args: string[], env: NodeJS.ProcessEnv, input: string) => {
      calls.push(env.ELANOUS_WIN_ACTION ?? '');
      const request = JSON.parse(input) as Record<string, unknown>;
      if (env.ELANOUS_WIN_ACTION === 'schedule.add') {
        const name = String(request.name);
        scheduled.set(name, { arguments: String(request.arguments) });
        return { status: 0, stdout: JSON.stringify({ ok: true, result: { name, nextRun: null, oldArguments: null } }) };
      }
      if (env.ELANOUS_WIN_ACTION === 'schedule.list') {
        return { status: 0, stdout: JSON.stringify({ ok: true, result: [...scheduled].map(([name, job]) => ({ name, ...job })) }) };
      }
      if (env.ELANOUS_WIN_ACTION === 'schedule.remove') {
        scheduled.delete(String(request.name));
        return { status: 0, stdout: JSON.stringify({ ok: true, result: { name: request.name, removed: true } }) };
      }
      return { status: 0, stdout: '{"ok":true,"result":{}}' };
    };
    const job = { name: 'Monday report', action: 'pc.about', input: { region: 'EU' }, schedule: { frequency: 'weekly', days: ['Monday'], time: '09:00' } };
    try {
      const preview = await runAction('schedule.add', job, { root, configRoot, launcher: 'elanous.cmd', spawn });
      const previewRecord = preview as Record<string, unknown>;
      if (previewRecord.ok !== false) throw new Error(`preview unexpectedly succeeded: ${JSON.stringify(preview)}`);
      if (previewRecord.approvalRequired !== true) throw new Error(`preview approval missing: ${JSON.stringify(preview)}`);
      if (!String(previewRecord.confirmation).includes('09:00')) throw new Error(`confirmation omitted time: ${JSON.stringify(preview)}`);
      if (!String(previewRecord.confirmation).includes('pc.about')) throw new Error(`confirmation omitted action: ${JSON.stringify(preview)}`);
      if (!String(previewRecord.confirmation).includes('region') || !String(previewRecord.confirmation).includes('EU')) throw new Error(`confirmation omitted input: ${JSON.stringify(preview)}`);
      if (calls.some(call => call !== 'schedule.list')) throw new Error(`preview changed the scheduler: ${calls.join()}`);

      const added = await runAction('schedule.add', job, { root, configRoot, launcher: 'elanous.cmd', spawn, yes: true });
      if (added.ok !== true) throw new Error(`add failed: ${JSON.stringify(added)}`);
      const kept = scheduled.get(job.name)?.arguments;
      if (!kept?.includes(' win job-run ')) throw new Error('scheduled record mismatch');

      const duplicate = await runAction('schedule.add', { ...job, input: { region: 'US' } }, { root, configRoot, launcher: 'elanous.cmd', spawn });
      if (duplicate.ok || !JSON.stringify(duplicate.result).includes(job.name)) throw new Error(`a taken name was not refused by name: ${JSON.stringify(duplicate)}`);
      if (scheduled.get(job.name)?.arguments !== kept) throw new Error('duplicate replaced existing job');

      const listed = await runAction('schedule.list', {}, { root, configRoot, launcher: 'elanous.cmd', spawn });
      if (listed.ok !== true) throw new Error(`list failed: ${JSON.stringify(listed)}`);
      if (JSON.stringify((listed.result as { result: unknown[] }).result) !== JSON.stringify([{ name: job.name, action: job.action, input: job.input, actionMissing: false }])) throw new Error(`list was not Elanous-only: ${JSON.stringify(listed)}`);

      scheduled.set('Old action', { action: 'gone.action' });
      const gone = await runAction('schedule.list', {}, { root, configRoot, launcher: 'elanous.cmd', spawn });
      const goneRow = (gone.result as { result: Array<Record<string, unknown>> }).result.find(row => row.name === 'Old action')!;
      if (goneRow.actionMissing !== true) throw new Error(`gone action not marked: ${JSON.stringify(goneRow)}`);
      if (goneRow.actionStatus !== 'action no longer exists') throw new Error(`gone action message missing: ${JSON.stringify(goneRow)}`);

      const removed = await runAction('schedule.remove', { name: job.name }, { root, configRoot, launcher: 'elanous.cmd', spawn, yes: true });
      if (removed.ok !== true) throw new Error(`remove failed: ${JSON.stringify(removed)}`);
      if (scheduled.has(job.name)) throw new Error('removed Elanous job remains');
      if (!scheduled.has('Old action')) throw new Error('foreign job was removed');
      ctx.recorder.event('windows.schedule.lifecycle', { ok: true, calls: calls.length });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error), 'Windows schedule lifecycle did not satisfy its four independent checks.');
    }
  },
}];
