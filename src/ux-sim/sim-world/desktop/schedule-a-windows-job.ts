// Proof scene: the action door, the job files and the command that Windows starts are real. Only Task Scheduler is played: it keeps
// a name and a command line, tells no upper from lower case, and starts the line the way Windows does, where a quote is gone.
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerWinDoCommands } from '../../../cli/win-do-cli.js';
import { runAction } from '../../../win-actions/run.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function must(value: unknown, what: string): asserts value { if (!value) throw Error(what); }

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SCHEDULE-A-WINDOWS-JOB',
  title: 'A scheduled job runs by itself, and no job goes unnamed',
  async run(ctx) {
    const root = process.cwd(), configRoot = join(ctx.universeRoot, 'config'), launcher = 'C:\\Programs\\Elanous\\bin\\elanous.cmd';
    mkdirSync(configRoot, { recursive: true });
    const tasks: { name: string; execute: string; arguments: string; result: string }[] = [], ran: string[] = [];
    const count = () => tasks.length;
    const find = (name: unknown) => tasks.findIndex(task => task.name.toLowerCase() === String(name).toLowerCase());
    const answer = (result: unknown) => ({ status: 0, stdout: JSON.stringify({ ok: true, result }) });
    const refuse = (message: string) => ({ status: 0, stdout: JSON.stringify({ ok: false, error: { code: 'schedule_add_failed', message } }) });
    let schedulerRefuses = false;
    const spawn = (_file: string, _args: string[], env: NodeJS.ProcessEnv, text: string) => {
      const request = JSON.parse(text) as Record<string, unknown>;
      switch (env.ELANOUS_WIN_ACTION) {
        case 'schedule.list': return answer(tasks.map(task => ({ name: task.name, arguments: task.arguments, nextRun: '2027-01-04T09:00:00', lastRun: null, lastResult: task.result })));
        case 'schedule.add': {
          if (schedulerRefuses) return refuse('Access is denied.');
          const at = find(request.name), old = at < 0 ? null : tasks[at]!;
          if (old && (request.replace !== true || request.oldArguments !== old.arguments)) return refuse('taken');
          tasks.splice(at < 0 ? tasks.length : at, old ? 1 : 0, { name: String(request.name), execute: String(request.execute), arguments: String(request.arguments), result: 'not run yet' });
          return answer({ name: request.name, nextRun: '2027-01-04T09:00:00', oldArguments: old?.arguments ?? null });
        }
        case 'schedule.remove': { const [gone] = tasks.splice(find(request.name), 1); return answer({ name: request.name, removed: true, oldArguments: gone?.arguments }); }
        default: ran.push(`${env.ELANOUS_WIN_ACTION} ${text}`); return answer({ seen: request });
      }
    };
    const options = { root, configRoot, spawn, launcher, log: () => {} };
    const files = () => readdirSync(join(configRoot, 'win-jobs')).sort();
    const start = async (line: string) => {
      const lines: string[] = [], oldLog = console.log, oldError = console.error, oldExit = process.exitCode;
      console.log = (...values) => lines.push(values.join(' ')); console.error = (...values) => lines.push(values.join(' '));
      process.exitCode = 0;
      try {
        const program = new Command(); registerWinDoCommands(program, options);
        await program.parseAsync(['bun', 'elanous', ...line.replace(/^--headless "[^"]+" /, '').replaceAll('"', '').split(' ')]);
        return { code: Number(process.exitCode), said: lines.join('\n') };
      } finally { console.log = oldLog; console.error = oldError; process.exitCode = oldExit ?? 0; }
    };
    const weekly = { frequency: 'weekly', days: ['Monday'], time: '09:00' };
    const job = { name: 'Invented Monday look', action: 'pc.about', input: { note: 'it\'s «가» & "b" 100%' }, schedule: weekly };
    try {
      // The question says what, when and with what. Nothing is written for a question.
      const asked = await runAction('schedule.add', job, options);
      must(asked.approvalRequired && asked.confirmation?.includes('pc.about') && asked.confirmation.includes('Monday at 09:00') && asked.confirmation.includes('100%') && count() === 0, `question: ${JSON.stringify(asked)}`);

      const added = await runAction('schedule.add', job, { ...options, yes: true });
      must(added.ok && count() === 1 && tasks[0]!.execute.endsWith('conhost.exe') && tasks[0]!.arguments.includes(launcher) && / win job-run [a-f0-9]{32} [a-f0-9]{64}$/.test(tasks[0]!.arguments), `add: ${JSON.stringify([added, tasks])}`);

      // Windows starts the line. The input arrives as it was approved, and the answer is seen in the list.
      const run = await start(tasks[0]!.arguments); tasks[0]!.result = 'success';
      must(run.code === 0 && ran.length === 1 && ran[0] === `pc.about ${JSON.stringify(job.input)}`, `run: ${JSON.stringify([run, ran])}`);
      const listed = ((await runAction('schedule.list', {}, options)).result as { result: Record<string, any>[] }).result[0]!;
      must(listed.action === 'pc.about' && listed.actionMissing === false && listed.lastAnswer?.ok === true && listed.lastResult === 'success' && listed.input.note === job.input.note && !('arguments' in listed), `list: ${JSON.stringify(listed)}`);

      // The console host tells no failure: «success» without our own answer is not told as one.
      writeFileSync(join(configRoot, 'win-jobs', files().find(file => file.endsWith('.last.json'))!), JSON.stringify({ at: new Date().toISOString(), ok: false, message: 'played' }));
      must(JSON.stringify((await runAction('schedule.list', {}, options)).result).includes('"lastResult":"failed"'), 'a failed run was told as success');

      // A taken name is never replaced in silence, not with --yes either, and not in another spelling.
      const before = JSON.stringify(tasks), kept = files().join();
      for (const name of [job.name, job.name.toUpperCase()]) {
        const taken = await runAction('schedule.add', { ...job, name }, { ...options, yes: true });
        must(!taken.ok && JSON.stringify(taken.result).includes(job.name) && JSON.stringify(tasks) === before, `taken: ${JSON.stringify(taken)}`);
      }
      const replace = { ...job, input: { note: 'second' }, replace: true };
      const named = await runAction('schedule.add', replace, options);
      must(named.confirmation?.includes(`replaces the job «${job.name}» (pc.about)`), `the question does not name the job that goes: ${JSON.stringify(named)}`);

      // A wrong day, a wrong time and a scheduler that says no leave the old job and its file.
      for (const schedule of [{ ...weekly, days: ['Someday'] }, { ...weekly, time: '9' }, { ...weekly, time: '24:00' }])
        must(await runAction('schedule.add', { ...replace, schedule }, { ...options, yes: true }).then(() => false, () => true), `accepted ${JSON.stringify(schedule)}`);
      schedulerRefuses = true;
      must(!(await runAction('schedule.add', replace, { ...options, yes: true })).ok, 'a refusal of the scheduler was told as done');
      schedulerRefuses = false;
      must(JSON.stringify(tasks) === before && files().join() === kept, `the old job was touched: ${JSON.stringify([tasks, files()])}`);

      const old = tasks[0]!.arguments;
      must((await runAction('schedule.add', replace, { ...options, yes: true })).ok && count() === 1 && tasks[0]!.arguments !== old && files().length === 1, `replace: ${JSON.stringify([tasks, files()])}`);
      must((await start(old)).code === 1 && ran.length === 1, 'the job that went still runs');

      // Only what reads or changes may run with nobody there.
      for (const action of ['printer.cancel', 'schedule.remove', 'schedule.add', 'gone.action']) {
        const refused = await runAction('schedule.add', { ...job, name: 'Invented other', action }, { ...options, yes: true }).then(() => '', error => String(error));
        must(refused && count() === 1, `${action} was scheduled`);
      }

      // A changed file is not run, and neither is a file without its job.
      const [file] = files(), [id, sha] = tasks[0]!.arguments.split(' ').slice(-2);
      const [task] = tasks.splice(0, 1);
      const loose = await start(`win job-run ${id} ${sha}`);
      must(loose.code === 1 && loose.said.includes('no job with this number') && ran.length === 1, `a job without its task ran: ${loose.said}`);
      tasks.push(task!);
      const path = join(configRoot, 'win-jobs', file!);
      const text = await Bun.file(path).text();
      writeFileSync(path, text.replace('second', 'third'));
      const changed = await start(tasks[0]!.arguments);
      must(changed.code === 1 && changed.said.includes('changed after it was approved') && ran.length === 1, `a changed file ran: ${changed.said}`);
      writeFileSync(path, text);

      must((await runAction('schedule.remove', { name: job.name }, { ...options, yes: true })).ok && count() === 0 && files().length === 0, `remove: ${JSON.stringify(files())}`);
      ctx.recorder.event('windows.schedule.lifecycle', { ran: ran.length });
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.message : String(error), 'a scheduled job does not run, or a job goes unnamed'); }
  },
}];
