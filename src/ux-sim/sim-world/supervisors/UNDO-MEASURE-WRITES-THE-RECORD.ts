import { Command } from 'commander';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { registerSimCommands } from '../../../cli/sim-cli.js';
import { assessRow } from '../../../kit/undo-records/assessment.js';
import { currentHashes, readUndoStore, rowTextHash } from '../../../kit/undo-records/store.js';
import { sealedOnly } from '../../../kit/undo-records/seal.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'UNDO-MEASURE-WRITES-THE-RECORD',
  title: 'The measuring CLI writes per-part undo records',
  async run(ctx) {
    const root = join(ctx.universeRoot, `undo-measure-${ctx.seed}`), repo = join(root, 'repo'), state = join(root, 'state');
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const put = (path: string, text: string) => { const file = join(repo, path); mkdirSync(file.slice(0, file.lastIndexOf('/')), { recursive: true }); writeFileSync(file, text); };
    const requireThat = (ok: unknown, message: string) => { if (!ok) throw new Error(message); };
    const patch = (path: string, from: string, to: string) => `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-${from}\n+${to}\n`;
    const product = 'src/product.ts', sceneFile = 'src/ux-sim/scenes/fixture.ts';
    try {
      mkdirSync(repo, { recursive: true }); git('init', '-q'); git('config', 'user.name', 'Sim'); git('config', 'user.email', 'sim@example.invalid');
      put(product, 'export const n = 1;\n'); put('src/product.test.ts', 'test\n');
      put(sceneFile, 'export const scene = 1;\n');
      put('src/ux-sim/worlds/packs/demo/fixture.yaml', `scenarios:\n  - id: fixture\n    module: ${sceneFile}\n`);
      git('add', '.'); git('commit', '-qm', 'fixture (#1001)'); git('update-ref', 'refs/remotes/origin/main', 'HEAD');
      const commit = git('rev-parse', 'HEAD');
      const undo = patch(product, 'export const n = 1;', 'export const n = 2;');
      const green = patch(product, 'export const n = 1;', 'export const n = 3;');
      const parts = [{ text: 'count', number: { op: 'lt', value: 2 }, patch: undo }, { text: 'same red', patch: undo }];
      const rows = [
        { cell: 'CELL', row: 'C1', text: 'two parts', scene: 'demo/fixture', parts },
        { cell: 'CELL', row: 'E1', text: 'edge cases', scene: 'demo/fixture', parts: [
          { text: 'green', patch: green },
          { text: 'scene', patch: patch(sceneFile, 'export const scene = 1;', 'export const scene = 2;') },
          { text: 'test', patch: patch('src/product.test.ts', 'test', 'bad') },
          { text: 'throw', patch: patch(product, 'export const n = 1;', 'throw Error();') },
          { text: 'noapply', patch: patch(product, 'missing', 'different') },
        ] },
        { cell: 'CELL', row: 'U1', text: 'number row', scene: 'demo/fixture', parts: [{ text: 'count', number: { op: 'lt', value: 2 }, patch: undo }] },
      ];
      const proposals = join(root, 'proposals.json'); writeFileSync(proposals, JSON.stringify({ rows }));
      const calls: string[] = [];
      const cli = new Command().exitOverride();
      registerSimCommands(cli, { undoMeasure: { repo, stateRoot: state, onHq: false, evidenceOf: () => '#1001 landed', ports: { run(checkout, _scene, seeds) {
        const value = Number(/= (\d)/u.exec(readFileSync(join(checkout, product), 'utf8'))?.[1]);
        calls.push(`${seeds.join(',')}:${value}`);
        return { status: value === 2 ? 'red' : 'green', firstRedLine: value === 2 ? 'expected n < 2' : '', runId: `run-${calls.length}`, numbers: { count: value } };
      } } } });
      await cli.parseAsync(['sim', 'undo-measure', '--file', proposals], { from: 'user' });
      const stored = readUndoStore(state), records = stored.records;
      const sealed = sealedOnly(state, records);
      requireThat(sealed.records.length === 8 && sealed.unsealed === 0, `C1: every record is sealed by the command, ${sealed.unsealed} are not`);
      requireThat(sealedOnly(state, [{ ...records[1]!, without: 'red', part: 'written by hand' }]).unsealed === 1, 'C1: a changed line loses its seal');
      requireThat(records.length === 8 && stored.rows.length === 3, 'C1: one record per part and one row per proposal');
      requireThat(records[0]?.without === 'red' && records[1]?.without === 'red' && records[0]?.firstRedLine === 'expected n < 2' && records[0]?.greenSeeds.join(',') === '1,2,3,4,5', 'C1: baseline and both undo parts');
      const hashes = currentHashes(repo, commit, 'demo/fixture', [product]);
      const assessed = { cell: 'CELL', id: 'C1', textHash: rowTextHash('two parts'), scene: 'demo/fixture', parts: [{ text: 'count' }, { text: 'same red' }] };
      requireThat(assessRow(assessed, hashes, records).proven && !assessRow(assessed, hashes, records.filter(r => r.part !== 'same red')).proven, 'C1: every part must be red');
      requireThat(records.slice(2, 7).every(r => r.without === 'green' && !!r.firstRedLine) && records[2]?.firstRedLine.includes('green') && records[3]?.firstRedLine.includes('scene') && records[4]?.firstRedLine.includes('test') && records[5]?.firstRedLine.includes('throw') && records[6]?.firstRedLine.includes('patch failed'), 'E1: every refused or green case has its reason');
      requireThat(calls.join('|') === '1,2,3,4,5:1|1:2|1:3' && git('worktree', 'list', '--porcelain').split('\n').filter(x => x.startsWith('worktree ')).length === 1 && git('status', '--porcelain') === '', 'E1: shared runs and clean checkout');
      const u = records[7]!;
      requireThat(u.number?.withFix === 1 && u.number.withoutFix === 2 && u.without === 'red', 'U1: CLI recorded both counted values');
      const numberRow = { cell: 'CELL', id: 'U1', textHash: rowTextHash('number row'), scene: 'demo/fixture', parts: [{ text: 'count', number: { op: 'lt' as const, value: 2 } }] };
      requireThat(assessRow(numberRow, hashes, records).proven && !assessRow({ ...numberRow, textHash: rowTextHash('changed') }, hashes, records).proven, 'U1: row text change invalidates record');
      put(sceneFile, 'export const scene = 2;\n'); git('add', '.'); git('commit', '-qm', 'scene change');
      requireThat(!assessRow(numberRow, currentHashes(repo, git('rev-parse', 'HEAD'), 'demo/fixture', [product]), records).proven, 'U1: scene change invalidates record');
      put(sceneFile, 'export const scene = 1;\n'); put(product, 'export const n = 5;\n'); git('add', '.'); git('commit', '-qm', 'product change');
      requireThat(!assessRow(numberRow, currentHashes(repo, git('rev-parse', 'HEAD'), 'demo/fixture', [product]), records).proven, 'U1: product change invalidates record');
      ctx.recorder.event('undo-measure.complete', { records: records.length, baselineRuns: 1, calls });
      return { ok: true };
    } catch (e) { return { ok: false, reason: 'undo measurement invariant failed', diff: String(e) }; }
    finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
