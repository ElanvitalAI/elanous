import type { Command } from 'commander';
import { readFileSync } from 'node:fs';
import { discover, runAction, runJob } from '../win-actions/run.js';
export function registerWinDoCommands(program: Command, deps: { root?: string; configRoot?: string; launcher?: string; spawn?: Parameters<typeof runAction>[2] extends infer O ? O extends { spawn?: infer S } ? S : never : never } = {}) {
  const win = program.commands.find(c => c.name() === 'win') ?? program.command('win');
  win.command('do [action]').description('Discover or run a Windows action').option('--input <file>', 'JSON file, or - for stdin').option('--yes', 'Approve this action and input at the terminal').action(async (name, opts) => {
    try {
      if (!name) { const found = discover(deps.root, deps.configRoot); for (const e of found.errors) console.error(e); console.log(JSON.stringify(found.actions)); return; }
      for (const e of discover(deps.root, deps.configRoot).errors) console.error(e);
      if (opts.yes && !process.stdin.isTTY) throw Error('--yes requires a terminal');
      const input = opts.input ? JSON.parse(readFileSync(opts.input === '-' ? 0 : opts.input, 'utf8')) : {};
      const result = await runAction(name, input, { ...deps, yes: !!opts.yes });
      console.log(JSON.stringify(result)); if (!result.ok) process.exitCode = 1;
    } catch (e) { console.error(`win do: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; }
  });
  // Started by Task Scheduler. It takes no input and no --yes: both stand in the job the person approved.
  win.command('job-run <id> <sha256>', { hidden: true }).description('Run one scheduled job by its number').action(async (id, sha) => {
    try {
      const answer = await runJob(id, sha, deps);
      console.log(JSON.stringify(answer)); if (!answer.ok) process.exitCode = 1;
    } catch (e) { console.error(`win job-run: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; }
  });
}
