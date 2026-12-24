import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync, copyFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { measureProposals, sceneRunner } from '../../../kit/undo-records/measure.js';
import { readUndoStore, writeUndoStore } from '../../../kit/undo-records/store.js';
import { sealedOnly } from '../../../kit/undo-records/seal.js';
import type { Measurement } from '../../../kit/undo-records/assessment.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'UNDO-RECORD-KEEPS-THE-WHOLE-RED',
  title: 'Undo records retain the differing values',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'whole-red'), repo = join(root, 'repo'), state = join(root, 'state');
    const source = resolve(import.meta.dir, '../../../..');
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const put = (path: string, text: string) => { const file = join(repo, path); mkdirSync(resolve(file, '..'), { recursive: true }); writeFileSync(file, text); };
    const check = (ok: unknown, message: string) => { if (!ok) throw new Error(message); };
    try {
      mkdirSync(root, { recursive: true });
      execFileSync('git', ['clone', '-q', '--shared', '--no-hardlinks', source, repo], { stdio: 'pipe' });
      git('config', 'user.name', 'Sim'); git('config', 'user.email', 'sim@example.invalid');
      copyFileSync(join(source, 'src/ux-sim/sim-world/kernel.ts'), join(repo, 'src/ux-sim/sim-world/kernel.ts'));
      put('src/product-sc920.ts', 'export const value = 1;\n');
      put('src/ux-sim/sim-world/supervisors/SC920-PLANTED.ts', `import assert from 'node:assert/strict';\nimport { value } from '../../../product-sc920.js';\nexport const simWorldScenarios = [{ id: 'SC920-PLANTED', title: 'planted', run() { if (value === 3) return { ok: false, diff: 'expected value 1, observed value 3' }; assert.deepStrictEqual({ value }, { value: 1 }); return { ok: true }; } }];\n`);
      put('src/ux-sim/worlds/packs/supervisors/SC920-PLANTED.yaml', 'schema: 1\nworld: supervisors\nscenarios:\n  - { id: SC920-PLANTED, module: src/ux-sim/sim-world/supervisors/SC920-PLANTED.ts }\n');
      put('src/ux-sim/worlds/expect/supervisors/SC920-PLANTED.json', JSON.stringify({ schema: 1, entries: { 'supervisors/SC920-PLANTED': { expect: 'green', greenSince: 'SC-920', reason: 'fixture' } } }));
      git('add', 'src/product-sc920.ts', 'src/ux-sim/sim-world/kernel.ts', 'src/ux-sim/sim-world/supervisors/SC920-PLANTED.ts', 'src/ux-sim/worlds/packs/supervisors/SC920-PLANTED.yaml', 'src/ux-sim/worlds/expect/supervisors/SC920-PLANTED.json');
      git('commit', '-qm', 'fixture (#920)'); git('update-ref', 'refs/remotes/origin/main', 'HEAD');
      const patch = (n: number) => `diff --git a/src/product-sc920.ts b/src/product-sc920.ts\n--- a/src/product-sc920.ts\n+++ b/src/product-sc920.ts\n@@ -1 +1 @@\n-export const value = 1;\n+export const value = ${n};\n`;
      const old = { cell: 'OLD', row: 'C1', part: 'old', rowHash: 'old', scene: 'supervisors/SC920-PLANTED', sceneFiles: {}, productFiles: {}, commit: git('rev-parse', 'HEAD'), patch: '', firstRedLine: 'old red', greenSeeds: [1,2,3,4,5], without: 'red', server: 'old', time: '2020-01-01' } as Measurement;
      writeUndoStore(state, [], [old]);
      const oldLine = readFileSync(join(state, 'undo-records/records.jsonl'), 'utf8');
      const rows = [{ cell: 'SC920', row: 'C1', text: 'different values', scene: 'supervisors/SC920-PLANTED', parts: [{ text: 'deep', patch: patch(2) }, { text: 'one line', patch: patch(3) }] }];
      measureProposals({ repo, stateRoot: state, rows, evidenceOf: () => '#920 landed' }, { run: sceneRunner(join(source, 'node_modules')) });
      const records = readUndoStore(state).records;
      const deep = records.find(r => r.part === 'deep');
      check(deep?.without === 'red' && deep.firstRedLine.includes('value: 2') && deep.firstRedLine.includes('value: 1'), `C1/U1: expected deep red to contain value: 2 and value: 1, observed ${JSON.stringify(deep?.firstRedLine)}.`);
      const one = records.find(r => r.part === 'one line');
      check(one?.without === 'red' && one.firstRedLine === 'expected value 1, observed value 3', `E1: expected unchanged one-line red, observed ${JSON.stringify(one)}`);
      check(readFileSync(join(state, 'undo-records/records.jsonl'), 'utf8').startsWith(oldLine) && sealedOnly(state, [records[0]!]).records.length === 1, `E1: expected unchanged old sealed record, observed ${JSON.stringify(records[0])}`);
      ctx.recorder.event('undo.whole-red', { deep: deep!.firstRedLine, one: one!.firstRedLine, oldSealed: true, entry: 'measureProposals/sceneRunner/sim run' });
      return { ok: true };
    } catch (e) { return { ok: false, diff: e instanceof Error ? e.message : String(e) }; }
    finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
