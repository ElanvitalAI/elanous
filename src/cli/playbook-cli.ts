import type { Command } from 'commander';
import { join } from 'node:path';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { checkPlaybookFile, discoverPlaybooks, loadPlaybooks, loadPlaybook, PlaybookRunner, runPlaybookPair } from '../kit/test-playbooks/index.js';
import { runAllOnBoth, savePlaybookTable, showPlaybookTable } from '../kit/test-playbooks/pair-all.js';
import { runPair } from '../kit/test-playbooks/pair.js';
import { runtimeRoot } from '../instance/cli-bin.js';

export function registerPlaybookCommands(program: Command, options: { root?: string; stateRoot?: string; runner?: PlaybookRunner } = {}): void {
  const root = options.root ?? runtimeRoot();
  // Made by the command that needs it: a runner makes its folder and looks for lost runs, and every `eln` start comes through here (MAKER-WRITE-WALL).
  let made: PlaybookRunner | undefined;
  const runner = (): PlaybookRunner => made ??= options.runner ?? new PlaybookRunner({ root, stateRoot: options.stateRoot ?? (options.root ? join(options.root, '.elanous') : elanousStateRoot()) }); // never inside the installed program: the next install would leave the runs behind
  const command = program.command('playbook').description('checked YAML test playbooks');
  command.command('list').option('--json').action((opts: { json?: boolean }) => { const rows = loadPlaybooks(root).map(p => ({ id: p.id, title: p.title, why: p.why, area: p.area, machines: p.machines })); console.log(opts.json ? JSON.stringify(rows) : rows.map(r => `${r.id}\t${r.title.en}`).join('\n')); });
  command.command('check [file]').option('--json').action((file: string | undefined, opts: { json?: boolean }) => { const files = file ? [file] : discoverPlaybooks(root); const results = files.map(f => ({ file: f, ...checkPlaybookFile(f) })); const answer = { ok: results.every(r => r.ok), files: results }; console.log(opts.json ? JSON.stringify(answer) : results.map(r => `${r.ok ? 'OK' : 'FAIL'} ${r.file}${r.ok ? '' : `\n${r.issues.map(i => `  ${i.line}: ${i.message}`).join('\n')}`}`).join('\n')); if (!answer.ok) process.exitCode = 1; });
  command.command('run [id]').option('--all').option('--both').option('--machine <id>').option('--kind <kind>').option('--commit <sha>').option('--input <pair>', 'key=value', (v: string, all: string[]) => [...all, v], []).option('--json').action(async (id: string | undefined, opts: { all?: boolean; both?: boolean; machine?: string; kind?: string; commit?: string; input: string[]; json?: boolean }) => {
    if (opts.both && !opts.all) {
      if (!id || opts.machine || opts.kind) throw new Error('use --both with one recipe and no machine or kind');
      const inputs = Object.fromEntries(opts.input.map(v => { const i = v.indexOf('='); return [i < 0 ? v : v.slice(0, i), i < 0 ? '' : v.slice(i + 1)]; }));
      const pair = await runPair(runner(), id, { commit: opts.commit, inputs });
      console.log(opts.json ? JSON.stringify(pair) : [`pair ${pair.id} commit ${pair.commit}`, `Windows ${pair.windows ?? 'not started'} | Mac ${pair.mac ?? 'not started'}`, 'step\tWindows\tMac', ...pair.steps.map(s => `${s.step}\tWindows ${s.windows.state} (${s.windows.seconds ?? 'not looked at'}s)\tMac ${s.mac.state} (${s.mac.seconds ?? 'not looked at'}s)`), `${pair.verdict}: ${pair.reason}`].join('\n'));
      return;
    }
    if (opts.all || opts.both) {
      if (!opts.all || !opts.both || id || opts.machine || opts.kind || opts.commit || opts.input.length) throw new Error('use --all --both without a recipe or single-run options');
      const rows = await runAllOnBoth(runner());
      const table = savePlaybookTable(runner(), rows);
      console.log(opts.json ? JSON.stringify(table) : [`table ${table.id}`, 'recipe\tWindows\tMac\tverdict\tseconds\tfirst differing step', ...rows.map(r => `${r.recipe}\t${r.windows.state}${r.windows.reason ? ` (${r.windows.reason})` : ''}\t${r.mac.state}${r.mac.reason ? ` (${r.mac.reason})` : ''}\t${r.verdict}\t${r.seconds ?? 'not looked at'}\t${r.firstDifferentStep ?? '-'}`), `previous table: ${table.comparison!.previousTable ?? 'none'}`, ...(['new', 'gone', 'still'] as const).map(key => `${key}: ${table.comparison![key].join(', ') || 'none'}`), 'verdict changes', 'recipe\tbefore\tafter', ...(table.comparison!.verdictChanged.length ? table.comparison!.verdictChanged.map(c => `${c.recipe}\t${c.before}\t${c.after}`) : ['none'])].join('\n'));
      return;
    }
    if (!id) throw new Error('recipe id is required');
    const inputs = Object.fromEntries(opts.input.map(v => { const i = v.indexOf('='); return [i < 0 ? v : v.slice(0, i), i < 0 ? '' : v.slice(i + 1)]; }));
    const run = await runner().run(id, { machine: opts.machine, kind: opts.kind, commit: opts.commit, inputs });
    console.log(opts.json ? JSON.stringify(run) : `${run.id}\t${run.state}`);
  });
  command.command('pair <id>').option('--commit <sha>').option('--input <key=value>', 'repeatable', (value: string, previous: string[]) => [...previous, value], []).option('--json').action(async (id: string, opts: { commit?: string; input?: string[]; json?: boolean }) => {
    const inputs = Object.fromEntries((opts.input ?? []).map(value => {
      const separator = value.indexOf('=');
      if (separator < 1) throw new Error(`invalid --input ${value}; expected key=value`);
      return [value.slice(0, separator), value.slice(separator + 1)];
    }));
    const pair = await runPlaybookPair(runner(), id, { commit: opts.commit, inputs, stateRoot: options.stateRoot });
    console.log(opts.json ? JSON.stringify(pair) : `${pair.id}\t${pair.verdict}\t${pair.runs.mac}\t${pair.runs.windows}`);
  });
  command.command('runs').option('--playbook <id>').option('--json').action((opts: { playbook?: string; json?: boolean }) => { const rows = runner().listRuns(opts.playbook); console.log(opts.json ? JSON.stringify({ runs: rows }) : rows.map(r => `${r.id}\t${r.playbook}\t${r.state}`).join('\n')); });
  command.command('show <run>').option('--follow').option('--json').action((id: string, opts: { json?: boolean }) => { const value = id.startsWith('table-') ? showPlaybookTable(runner(), id) : runner().show(id); console.log(opts.json ? JSON.stringify(value) : JSON.stringify(value, null, 2)); });
  command.command('replay <run>').option('--commit <sha>').option('--json').action(async (id: string, opts: { json?: boolean; commit?: string }) => { const row = runner().show(id).run as { playbook: string }; const run = await runner().run(row.playbook, { replayOf: id, commit: opts.commit }); console.log(opts.json ? JSON.stringify(run) : `${run.id}\t${run.state}`); });
  command.command('stop <run>').option('--json').action((id: string, opts: { json?: boolean }) => { const value = runner().stop(id); console.log(opts.json ? JSON.stringify({ run: value }) : `${id}\t${value.state}`); });
}
