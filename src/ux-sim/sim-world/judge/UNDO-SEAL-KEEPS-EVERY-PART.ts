import { Command } from 'commander';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { registerSimCommands } from '../../../cli/sim-cli.js';
import { assessRow } from '../../../kit/undo-records/assessment.js';
import { currentHashes, readUndoStore } from '../../../kit/undo-records/store.js';
import { sealedOnly } from '../../../kit/undo-records/seal.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'UNDO-SEAL-KEEPS-EVERY-PART', title: 'A partial seal keeps every part',
  async run(ctx) {
    const root = join(ctx.universeRoot, `parts-${ctx.seed}`), repo = join(root, 'repo'), state = join(root, 'state');
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const put = (path: string, content: string) => { const file = join(repo, path); mkdirSync(file.slice(0, file.lastIndexOf('/')), { recursive: true }); writeFileSync(file, content); };
    const check = (row: string, part: string, expected: unknown, observed: unknown) => { if (JSON.stringify(expected) !== JSON.stringify(observed)) throw new Error(`row ${row}, part ${part}, expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`); };
    try {
      mkdirSync(repo, { recursive: true }); git('init', '-q'); git('config', 'user.name', 'Sim'); git('config', 'user.email', 'sim@example.invalid');
      put('src/product.ts', 'export const n = 1;\n');
      put('src/ux-sim/scenes/fixture.ts', 'export const scene = 1;\n');
      put('src/ux-sim/worlds/packs/demo/fixture.yaml', 'scenarios:\n  - id: fixture\n    module: src/ux-sim/scenes/fixture.ts\n');
      git('add', '.'); git('commit', '-qm', 'fixture (#1001)'); git('update-ref', 'refs/remotes/origin/main', 'HEAD');
      const patch = (n: number) => `diff --git a/src/product.ts b/src/product.ts\n--- a/src/product.ts\n+++ b/src/product.ts\n@@ -1 +1 @@\n-export const n = 1;\n+export const n = ${n};\n`;
      const part = (text: string, n = 2) => ({ text, patch: patch(n) });
      const cli = new Command().exitOverride();
      registerSimCommands(cli, { undoMeasure: { repo, stateRoot: state, onHq: false, evidenceOf: () => '#1001', ports: { run(checkout) {
        const value = Number(/= (\d)/u.exec(readFileSync(join(checkout, 'src/product.ts'), 'utf8'))?.[1]);
        return { status: value === 2 ? 'red' : 'green', firstRedLine: value === 2 ? 'expected red' : '', runId: 'run', numbers: {} };
      } } } });
      const file = join(root, 'proposal.json');
      const seal = async (row: string, text: string, parts: ReturnType<typeof part>[], replacesParts?: boolean) => {
        writeFileSync(file, JSON.stringify({ rows: [{ cell: 'CELL', row, text, scene: 'demo/fixture', parts, ...(replacesParts === undefined ? {} : { replacesParts }) }] }));
        await cli.parseAsync(['sim', 'undo-measure', '--file', file], { from: 'user' });
        return readUndoStore(state);
      };
      await seal('C1', 'same', [part('first'), part('second'), part('third')]);
      let store = await seal('C1', 'same', [part('first')]);
      let line = store.rows.at(-1)!;
      check('C1', 'second', true, line.parts.some(p => p.text === 'second'));
      check('C1', 'third', true, line.parts.some(p => p.text === 'third'));
      check('C1', 'first', ['second', 'third', 'first'], line.parts.map(p => p.text));
      const current = currentHashes(repo, git('rev-parse', 'HEAD'), 'demo/fixture', ['src/product.ts']);
      const verified = sealedOnly(state, store.records).records;
      const row = { cell: line.cell, id: line.row, textHash: line.textHash, scene: line.scene, parts: line.parts };
      check('U1', 'second', false, assessRow(row, r => r.part === 'second' ? { ...current, productFiles: { 'src/product.ts': 'changed' } } : current, verified).proven);
      check('U1', 'third', false, assessRow(row, r => r.part === 'third' ? { ...current, productFiles: { 'src/product.ts': 'changed' } } : current, verified).proven);
      check('U1', 'first', true, assessRow(row, current, verified).proven);
      store = await seal('C1', 'same', [part('new'), part('green', 3)], true); line = store.rows.at(-1)!;
      check('E1', 'unmeasured replacement', ['second', 'third', 'first', 'new', 'green'], line.parts.map(p => p.text));
      store = await seal('C1', 'same', [part('new')], true); line = store.rows.at(-1)!;
      check('E1', 'replacement', ['new'], line.parts.map(p => p.text));
      check('E1', 'history', ['second', 'third', 'first', 'green'], line.replaced);
      store = await seal('C1', 'changed', [part('fresh')]);
      check('C1', 'changed text', ['fresh'], store.rows.at(-1)!.parts.map(p => p.text));
      return { ok: true };
    } catch (e) { return { ok: false, reason: 'row part seal failed', diff: String(e) }; }
    finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
