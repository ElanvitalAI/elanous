import type { Command } from 'commander';
import { join } from 'node:path';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { checkPlaybookFile, discoverPlaybooks, loadPlaybooks, loadPlaybook, PlaybookRunner } from '../kit/test-playbooks/index.js';
import { runtimeRoot } from '../instance/cli-bin.js';

export function registerPlaybookCommands(program: Command, options: { root?: string; stateRoot?: string; runner?: PlaybookRunner } = {}): void {
  const root = options.root ?? runtimeRoot();
  const runner = options.runner ?? new PlaybookRunner({ root, stateRoot: options.stateRoot ?? (options.root ? join(options.root, '.elanous') : elanousStateRoot()) }); // never inside the installed program: the next install would leave the runs behind
  const command = program.command('playbook').description('checked YAML test playbooks');
  command.command('list').option('--json').action((opts: { json?: boolean }) => { const rows = loadPlaybooks(root).map(p => ({ id: p.id, title: p.title, why: p.why, area: p.area, machines: p.machines })); console.log(opts.json ? JSON.stringify(rows) : rows.map(r => `${r.id}\t${r.title.en}`).join('\n')); });
  command.command('check [file]').option('--json').action((file: string | undefined, opts: { json?: boolean }) => { const files = file ? [file] : discoverPlaybooks(root); const results = files.map(f => ({ file: f, ...checkPlaybookFile(f) })); const answer = { ok: results.every(r => r.ok), files: results }; console.log(opts.json ? JSON.stringify(answer) : results.map(r => `${r.ok ? 'OK' : 'FAIL'} ${r.file}${r.ok ? '' : `\n${r.issues.map(i => `  ${i.line}: ${i.message}`).join('\n')}`}`).join('\n')); if (!answer.ok) process.exitCode = 1; });
  command.command('run <id>').option('--machine <id>').option('--kind <kind>').option('--commit <sha>').option('--input <pair>', 'key=value', (v: string, all: string[]) => [...all, v], []).option('--json').action(async (id: string, opts: { machine?: string; kind?: string; commit?: string; input: string[]; json?: boolean }) => { const inputs = Object.fromEntries(opts.input.map(v => { const i = v.indexOf('='); return [i < 0 ? v : v.slice(0, i), i < 0 ? '' : v.slice(i + 1)]; })); const run = await runner.run(id, { machine: opts.machine, kind: opts.kind, commit: opts.commit, inputs }); console.log(opts.json ? JSON.stringify(run) : `${run.id}\t${run.state}`); });
  command.command('runs').option('--playbook <id>').option('--json').action((opts: { playbook?: string; json?: boolean }) => { const rows = runner.listRuns(opts.playbook); console.log(opts.json ? JSON.stringify({ runs: rows }) : rows.map(r => `${r.id}\t${r.playbook}\t${r.state}`).join('\n')); });
  command.command('show <run>').option('--follow').option('--json').action((id: string, opts: { json?: boolean }) => { const value = runner.show(id); console.log(opts.json ? JSON.stringify(value) : JSON.stringify(value, null, 2)); });
  command.command('replay <run>').option('--commit <sha>').option('--json').action(async (id: string, opts: { commit?: string; json?: boolean }) => { const row = runner.show(id).run as { playbook: string }; const run = await runner.run(row.playbook, { replayOf: id, commit: opts.commit }); console.log(opts.json ? JSON.stringify(run) : `${run.id}\t${run.state}`); });
  command.command('stop <run>').option('--json').action((id: string, opts: { json?: boolean }) => { const value = runner.stop(id); console.log(opts.json ? JSON.stringify({ run: value }) : `${id}\t${value.state}`); });
}
