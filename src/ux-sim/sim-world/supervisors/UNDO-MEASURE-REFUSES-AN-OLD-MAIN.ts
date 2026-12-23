import { Command } from 'commander';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { registerSimCommands } from '../../../cli/sim-cli.js';
import { measureProposals, type MeasurePorts, type Proposal } from '../../../kit/undo-records/measure.js';
import { readUndoStore } from '../../../kit/undo-records/store.js';
import type { execOnHost } from '../../../kit/host-exec/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'UNDO-MEASURE-REFUSES-AN-OLD-MAIN',
  title: 'A main from before the cell landed is not measured and leaves no record',
  async run(ctx) {
    const root = join(ctx.universeRoot, `old-main-${ctx.seed}`), repo = join(root, 'repo'), state = join(root, 'state'), product = 'src/product.ts', scene = 'src/ux-sim/scenes/fixture.ts';
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const put = (path: string, text: string) => { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), text); };
    const land = (subject: string) => { git('add', '.'); git('commit', '-qm', subject); git('update-ref', 'refs/remotes/origin/main', 'HEAD'); return git('rev-parse', 'HEAD'); };
    try {
      mkdirSync(repo, { recursive: true }); git('init', '-q'); git('config', 'user.name', 'Sim'); git('config', 'user.email', 'sim@example.invalid');
      put(product, 'export const n = 1;\n'); put(scene, 'export const scene = 1;\n');
      put('src/ux-sim/worlds/packs/demo/fixture.yaml', `scenarios:\n  - id: fixture\n    module: ${scene}\n`);
      const old = land('an earlier landing (#1001)');
      put('src/landed.ts', 'export const landed = true;\n');
      const now = land('the second part of the cell (#1002)');
      const patch = `--- a/${product}\n+++ b/${product}\n@@ -1 +1 @@\n-export const n = 1;\n+export const n = 2;\n`;
      const row = (cell: string): Proposal => ({ cell, row: 'C1', text: 'one part', scene: 'demo/fixture', parts: [{ text: 'count', patch }] });
      const file = join(root, 'proposals.json'); writeFileSync(file, JSON.stringify({ rows: [row('BOTH'), row('FIRST'), row('NONE')] }));
      const evidence: Record<string, string> = { BOTH: '#1001 landed\n#1002 landed', FIRST: '#1001 landed', NONE: '#1003 open' };
      const run: MeasurePorts['run'] = checkout => {
        const bad = readFileSync(join(checkout, product), 'utf8').includes('= 2');
        return { status: bad ? 'red' : 'green', firstRedLine: bad ? 'expected 1' : '', runId: bad ? 'without' : 'with', numbers: {} };
      };
      const command = async (stateRoot: string, execute: typeof execOnHost | undefined, ...args: string[]) => {
        const cli = new Command().exitOverride(), lines: string[] = [], print = console.log;
        registerSimCommands(cli, { undoMeasure: { repo, stateRoot, onHq: execute !== undefined, ports: { run }, evidenceOf: cell => evidence[cell], execute } });
        console.log = (line: string) => { lines.push(line); };
        try { await cli.parseAsync(['sim', 'undo-measure', '--file', file, ...args], { from: 'user' }); } finally { console.log = print; }
        return lines;
      };
      const measureAt = async (commit: string) => {
        const execute = (() => ({ status: 'ok', stdoutTruncated: false, stderr: '',
          stdout: JSON.stringify(measureProposals({ repo, stateRoot: state, rows: [row('BOTH'), row('FIRST'), row('NONE')], commit, noStore: true }, { run })) })) as unknown as typeof execOnHost;
        const lines = await command(state, execute, '--host', 'pool-host');
        return { lines, cells: readUndoStore(state).records.map(r => `${r.cell}@${r.commit === now ? 'now' : 'old'}`).sort().join(' '), rows: [...new Set(readUndoStore(state).rows.map(r => r.cell))].sort().join(' ') };
      };
      const first = await measureAt(old);
      if (first.cells !== 'FIRST@old' || first.rows !== 'FIRST') throw new Error(`only the cell that had landed may leave a record, got «${first.cells}»`);
      if (!first.lines.some(l => l.startsWith('BOTH') && l.includes(`${old.slice(0, 12)} is older than the landing of #1002`))) throw new Error(`the answer names the landing that is missing, got ${first.lines.join(' / ')}`);
      if (!first.lines.some(l => l.startsWith('NONE') && l.includes('no landed pull request'))) throw new Error('a cell without a landing says so');
      const second = await measureAt(now);
      if (!second.cells.includes('BOTH@now') || second.cells.includes('NONE')) throw new Error(`the main of now is recorded, got «${second.cells}»`);
      // The door without a host stores by the same rule, and its answer does not read red.
      const local = join(root, 'local'), own = (await command(local, undefined, '--json')).find(l => l.startsWith('[{')) ?? '[]';
      const verdicts = (JSON.parse(own) as { record: { cell: string; without: string } }[]).map(r => `${r.record.cell}:${r.record.without}`).sort().join(' ');
      const kept = readUndoStore(local).records.map(r => r.cell).sort().join(' ');
      if (kept !== 'BOTH FIRST') throw new Error(`the door without a host keeps the same rule, got «${kept}»`);
      if (verdicts !== 'BOTH:red FIRST:red NONE:not measured') throw new Error(`a cell that is not measured reads as such, got «${verdicts}»`);
      ctx.recorder.event('undo-measure.old-main', { first: first.cells, second: second.cells, local: kept });
      return { ok: true };
    } catch (e) { return { ok: false, reason: 'an old main was taken for the main of the cell', diff: String(e).slice(0, 500) }; }
    finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
