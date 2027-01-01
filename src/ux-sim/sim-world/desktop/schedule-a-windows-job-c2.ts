// Proof scene: the real Windows action runner and schedule actions run against a fake Task Scheduler boundary.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { runAction } from '../../../win-actions/run.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SCHEDULE-A-WINDOWS-JOB-C2',
  title: 'Windows scheduled job listing and removal stay within Elanous jobs',
  async run(ctx) {
    const root = process.cwd();
    const configRoot = join(ctx.universeRoot, 'config');
    mkdirSync(join(configRoot, 'win-actions'), { recursive: true });
    const elanous = new Map([['Monday report', { action: 'pc.about' }]]);
    const foreign = new Map([['Other app job', { action: 'other.action' }]]);
    const removed: string[] = [];
    const spawn = (_file: string, _args: string[], env: NodeJS.ProcessEnv, input: string) => {
      const request = JSON.parse(input) as { name?: string };
      if (env.ELANOUS_WIN_ACTION === 'schedule.list') {
        return { status: 0, stdout: JSON.stringify({ ok: true, result: [...elanous].map(([name, job]) => ({ name, ...job })) }) };
      }
      if (env.ELANOUS_WIN_ACTION === 'schedule.remove') {
        const name = String(request.name);
        if (!elanous.has(name)) return { status: 0, stdout: JSON.stringify({ ok: false, error: { code: 'schedule_remove_failed', message: 'Job not found.' } }) };
        elanous.delete(name); removed.push(name);
        return { status: 0, stdout: JSON.stringify({ ok: true, result: { name, removed: true } }) };
      }
      return { status: 0, stdout: '{"ok":true,"result":{}}' };
    };
    try {
      const listed = await runAction('schedule.list', {}, { root, configRoot, spawn });
      const rows = (listed as { result: { result: Array<Record<string, unknown>> } }).result.result;
      if (JSON.stringify(rows) !== JSON.stringify([{ name: 'Monday report', action: 'pc.about', actionMissing: false }])) {
        throw new Error(`list exposed a non-Elanous job: ${JSON.stringify(rows)}`);
      }
      const removedResult = await runAction('schedule.remove', { name: 'Monday report' }, { root, configRoot, spawn, yes: true });
      if ((removedResult as Record<string, unknown>).ok !== true || removed.join() !== 'Monday report') throw new Error('Elanous removal did not use the exact job');
      if (elanous.size !== 0 || foreign.size !== 1 || !foreign.has('Other app job')) throw new Error('removal crossed the Elanous jobs boundary');
      ctx.recorder.event('windows.schedule.owner-scope', { ok: true });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.message : String(error), 'list or removal crossed the Elanous jobs boundary');
    }
  },
}];
