import { Command } from 'commander';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { registerSimCommands } from '../../../cli/sim-cli.js';
import { readUndoStore } from '../../../kit/undo-records/store.js';
import type { SimWorldScenario } from '../types.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';

const id = 'UNDO-RECORD-REFUSES-COPIED-ROWS';
const proof = { kind: 'sim', ref: `supervisors/${id}`, status: 'exists' };
const contract = (edge: string, event: string, claim = 'common claim') => ({ contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' }, core: [{ id: 'C1', claim, security4: 'none', proof }], edges: [{ id: 'E1', case: edge, expect: 'pinned', proof }], universe: [{ id: 'U1', universe: 'test', event, proof }] });

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id, title: 'Copied rows are refused before undo measurement', async run(ctx) {
  const root = join(ctx.universeRoot, `copied-undo-${ctx.seed}`), repo = join(root, 'repo');
  const previous = getElanousConfigDirOverride(), previousSource = getElanousConfigDirOverrideSource();
  const previousState = process.env.ELANOUS_STATE_DIR, previousStateSource = process.env.ELANOUS_STATE_DIR_SOURCE;
  process.env.ELANOUS_STATE_DIR = root; process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
  setElanousConfigDir(root);
  const failures: string[] = [];
  const check = (part: string, label: string, got: unknown, want: unknown) => { if (JSON.stringify(got) !== JSON.stringify(want)) failures.push(`${part}: ${label}: expected ${JSON.stringify(want)}, observed ${JSON.stringify(got)}`); };
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const put = (path: string, text: string) => { const target = join(repo, path); mkdirSync(target.slice(0, target.lastIndexOf('/')), { recursive: true }); writeFileSync(target, text); };
  try {
    mkdirSync(repo, { recursive: true }); git('init', '-q'); git('config', 'user.name', 'Sim'); git('config', 'user.email', 'sim@example.invalid');
    put('src/product.ts', 'export const n = 1;\n'); put('src/ux-sim/scenes/fixture.ts', 'export const scene = 1;\n');
    put('src/ux-sim/worlds/packs/demo/fixture.yaml', 'scenarios:\n  - id: fixture\n    module: src/ux-sim/scenes/fixture.ts\n');
    git('add', '.'); git('commit', '-qm', 'fixture (#1001)'); git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    const patch = 'diff --git a/src/product.ts b/src/product.ts\n--- a/src/product.ts\n+++ b/src/product.ts\n@@ -1 +1 @@\n-export const n = 1;\n+export const n = 2;\n';
    const cell = (name: string, edge: string, event: string) => ({ id: name, contract: contract(edge, event) });
    const row = (name: string) => ({ cell: name, row: 'C1', text: 'measure this cell', scene: 'demo/fixture', parts: [{ text: 'undo', patch }] });
    const cases = [
      { part: 'C1', name: 'edge', board: [cell('A', 'shared edge row', 'event a'), cell('B', 'shared edge row', 'event b'), cell('C', 'shared edge row', 'event c')], cells: ['A'], refused: 'shared edge row', records: [] },
      { part: 'C1', name: 'host edge', board: [cell('A', 'shared host edge', 'event a'), cell('B', 'shared host edge', 'event b'), cell('C', 'shared host edge', 'event c')], cells: ['A'], refused: 'shared host edge', records: [] },
      { part: 'C1', name: 'event', board: [cell('A', 'edge a', 'shared event row'), cell('B', 'edge b', 'shared event row'), cell('C', 'edge c', 'shared event row')], cells: ['A'], refused: 'shared event row', records: [] },
      { part: 'C1', name: 'own name', board: [cell('A', 'Row A is shared', 'event a'), cell('B', 'Row B is shared', 'event b'), cell('C', 'Row C is shared', 'event c')], cells: ['A'], refused: 'Row <cell> is shared', records: [] },
      { part: 'C1', name: 'spaces', board: [cell('A', 'shared spaced row', 'event a'), cell('B', 'shared   spaced row', 'event b'), cell('C', 'shared spaced  row', 'event c')], cells: ['A'], refused: 'shared spaced row', records: [] },
      { part: 'C1', name: 'capitals', board: [cell('A', 'same words', 'event a'), cell('B', 'SAME WORDS', 'event b'), cell('C', 'Same Words', 'event c')], cells: ['A'], refused: 'same words', records: [] },
      { part: 'E1', name: 'pair', board: [cell('A', 'pair edge', 'event a'), cell('B', 'pair edge', 'event b')], cells: ['A'], records: ['A'] },
      { part: 'E1/U1', name: 'mixed', board: [cell('A', 'shared mixed edge', 'event a'), cell('B', 'shared mixed edge', 'event b'), cell('C', 'shared mixed edge', 'event c'), cell('GOOD', 'good edge', 'good event')], cells: ['A', 'GOOD'], refused: 'shared mixed edge', records: ['GOOD'] },
      { part: 'C1', name: 'claim only', board: [cell('A', 'edge a', 'event a'), cell('B', 'edge b', 'event b'), cell('C', 'edge c', 'event c')], cells: ['A'], records: ['A'] },
    ];
    for (const [index, c] of cases.entries()) {
      const state = join(root, c.name.replaceAll(' ', '-')), file = join(root, 'proposal.json');
      const boardRoot = join(root, `board-${index}`), version = '9.9.31', folder = join(boardRoot, 'release', version);
      process.env.ELANOUS_STATE_DIR = boardRoot; process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
      setElanousConfigDir(boardRoot);
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, 'checklist.json'), JSON.stringify({ version, released: '', dev: 'test', history: [], items: c.board.map(item => ({ ...item, title: item.id, status: 'yellow', evidence: '#1001 landed', updatedAt: '2026-12-01T00:00:00Z', updatedBy: 'sim' })) }));
      writeFileSync(file, JSON.stringify({ version, rows: c.cells.map(row) }));
      let calls = 0; const output: string[] = [];
      const cli = new Command().exitOverride();
      registerSimCommands(cli, { undoMeasure: { repo, stateRoot: state, onHq: false, evidenceOf: () => '#1001 landed', execute: () => { calls++; throw new Error('host must not be reached'); }, ports: { run(checkout, _scene, seeds) { calls++; const changed = readFileSync(join(checkout, 'src/product.ts'), 'utf8').includes('= 2'); return { status: changed ? 'red' : 'green', firstRedLine: changed ? 'expected 1 observed 2' : '', runId: `run-${calls}`, numbers: {} }; } } } });
      const old = console.log, oldError = console.error, oldExit = process.exitCode; const errors: string[] = [];
      console.log = (...args: unknown[]) => { output.push(args.join(' ')); }; console.error = (...args: unknown[]) => { errors.push(args.join(' ')); };
      try { await cli.parseAsync(['sim', 'undo-measure', '--file', file, '--json', ...(c.name === 'host edge' ? ['--host', 'fake-host'] : [])], { from: 'user' }); } finally { console.log = old; console.error = oldError; process.exitCode = oldExit ?? 0; }
      if (!output.length) { check(c.part, `${c.name} command output`, errors.join(' '), 'measurement result'); continue; }
      const results = JSON.parse(output.join('')) as { record: { cell: string; without: string }; reason: string }[];
      const records = readUndoStore(state).records;
      check(c.part, `${c.name} stored cells`, records.map(r => r.cell), c.records);
      check(c.part, `${c.name} run count`, calls, c.records.length ? 2 : 0);
      check(c.part, `${c.name} result count`, results.length, c.cells.length);
      if (c.refused) {
        check(c.part, `${c.name} refused cell`, results[0]?.record.cell, 'A');
        check(c.part, `${c.name} verdict`, results[0]?.record.without, 'not measured');
        check(c.part, `${c.name} reason names row`, results[0]?.reason.includes(c.refused), true);
      }
      if (c.records.length) check(c.part, `${c.name} measured verdict`, results.find(r => r.record.cell === c.records[0])?.record.without, 'red');
    }
    ctx.recorder.event('undo.copied-rows', { cases: cases.length, failures: failures.length });
    return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
  } catch (error) { return { ok: false, diff: `scene: expected all cases to execute, observed ${String(error).replaceAll('\n', ' ')}` }; }
  finally { if (previous) setElanousConfigDir(previous, previousSource); else resetElanousConfigDir(); if (previousState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = previousState; if (previousStateSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE; else process.env.ELANOUS_STATE_DIR_SOURCE = previousStateSource; rmSync(root, { recursive: true, force: true }); }
} }];
