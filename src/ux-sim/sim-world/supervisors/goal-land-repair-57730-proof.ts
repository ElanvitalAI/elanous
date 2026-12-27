import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const target = resolve(repo, 'src/ux-sim/sim-world/desktop/atelier-storyboard-shell-p3.ts');
const head = 'a'.repeat(40);
const oldHead = 'b'.repeat(40);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-57730-PROOF',
  title: 'Storyboard fixture type repair and same-head landing admission',
  async run(ctx) {
    const source = readFileSync(target, 'utf8');
    assert.doesNotMatch(source, /^(?:<<<<<<<|=======|>>>>>>>)/m);
    const config = ts.readConfigFile(join(repo, 'tsconfig.pwa-env.json'), ts.sys.readFile);
    assert.equal(config.error, undefined);
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, repo);
    assert.equal(parsed.errors.length, 0);
    const roots = [join(repo, 'types/next-process-env-mirror.d.ts'), target];
    const options = { ...parsed.options, noEmit: true };
    const diagnostics = (text: string) => {
      const host = ts.createCompilerHost(options);
      const getSourceFile = host.getSourceFile.bind(host);
      host.getSourceFile = (file, languageVersion, onError, shouldCreateNewSourceFile) =>
        resolve(file) === target ? ts.createSourceFile(file, text, languageVersion, true) : getSourceFile(file, languageVersion, onError, shouldCreateNewSourceFile);
      const program = ts.createProgram(roots, options, host);
      const file = program.getSourceFile(target);
      assert.ok(file, 'storyboard simulation source must be included');
      return program.getSemanticDiagnostics(file);
    };
    const errors = diagnostics(source);
    assert.deepEqual(errors.map(d => d.code), [], ts.formatDiagnostics(errors, {
      getCanonicalFileName: f => f, getCurrentDirectory: () => repo, getNewLine: () => '\n',
    }));
    const mutation = source.replace(", NODE_ENV: 'test'", '');
    assert.notEqual(mutation, source, 'the fixture must provide NODE_ENV');
    assert.ok(diagnostics(mutation).some(d => d.code === 2741 && ts.flattenDiagnosticMessageText(d.messageText, ' ').includes('NODE_ENV')), 'removing NODE_ENV must reproduce the missing NODE_ENV TS2741');

    const pr: PrInfo = { number: 57730, head, base: 'main', draft: false, state: 'OPEN', title: 'storyboard type repair', author: 'fixture', files: ['src/ux-sim/sim-world/desktop/atelier-storyboard-shell-p3.ts'] };
    const green: Receipt = { head, dir: ctx.universeRoot, rawDir: ctx.universeRoot, host: 'fixture', focused: ['storyboard'], focusedExit: 0 };
    const cases: Array<{ name: string; receipt: Receipt | null; older: string | null; action: string; cls: string | undefined }> = [
      { name: 'green', receipt: green, older: null, action: 'land', cls: undefined },
      { name: 'conflict', receipt: { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } }, older: null, action: 'refuse', cls: 'merge-conflict' },
      { name: 'changed-tsc', receipt: { ...green, red: { failed: [{ name: 'changed-tsc', exit: 1 }] } }, older: null, action: 'refuse', cls: 'pregate-red' },
      { name: 'stale', receipt: null, older: oldHead, action: 'refuse', cls: 'stale-head' },
      { name: 'missing', receipt: null, older: null, action: 'wait', cls: 'no-receipt' },
    ];
    const root = join(ctx.universeRoot, `land-repair-57730-${ctx.seed}`);
    try {
      for (const row of cases) {
        const reads: Array<[number, string]> = [];
        const deps: LandDeps = {
          now: () => new Date('2026-12-26T00:00:00Z'), stateRoot: join(root, row.name), mode: 'live', dry: true, slots: 1,
          listPrs: async () => [pr], prNow: async () => pr,
          receipt: (number, wanted) => { reads.push([number, wanted]); return number === 57730 && wanted === head ? row.receipt : null; },
          olderReceiptHead: () => row.older, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
          land: async () => { throw new Error('Dry simulation must not land a PR'); }, post: () => {}, record: () => {},
        };
        const result = await tickLand(deps);
        const decision = result.decisions.find(d => d.pr === 57730);
        assert.equal(result.error, undefined);
        assert.ok(reads.some(([number, wanted]) => number === 57730 && wanted === head));
        assert.equal(decision?.action, row.action, row.name);
        assert.equal(decision?.cls, row.cls, row.name);
        ctx.recorder.event('land.repair.57730', { case: row.name, action: decision?.action, cls: decision?.cls ?? null });
      }
      return { ok: true };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
