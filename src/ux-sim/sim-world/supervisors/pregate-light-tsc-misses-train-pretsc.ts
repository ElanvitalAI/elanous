// Real light pregate in a disposable checkout. Only the child checker boundary is replaced: it compiles the fixture's changed
// roots with the installed TypeScript compiler and records the base ref it received. No operational checkout or store is used.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildPregateLightScript } from '../../../kit/gate-desk/live.js';
import type { SimWorldScenario } from '../types.js';

export const CELL = 'PREGATE-LIGHT-TSC-MISSES-TRAIN-PRETSC';

const CHECKER = [
  "const { execFileSync } = require('node:child_process');",
  "const { writeFileSync } = require('node:fs');",
  "const ts = require(process.env.PREGATE_TEST_TYPESCRIPT);",
  "const base = process.env.TSC_BASE_REF;",
  "const roots = execFileSync('git', ['diff', '--name-only', base, 'HEAD'], { encoding: 'utf8' }).trim().split('\\n').filter(f => f.endsWith('.ts'));",
  "const program = ts.createProgram(roots, { noEmit: true, strict: true, types: [], target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext });",
  "const diagnostics = ts.getPreEmitDiagnostics(program);",
  "writeFileSync(process.env.PREGATE_TEST_OBSERVATION, JSON.stringify({ base, roots, codes: diagnostics.map(d => d.code) }));",
  "if (diagnostics.length) { console.error(ts.formatDiagnosticsWithColorAndContext(diagnostics, { getCurrentDirectory: () => process.cwd(), getCanonicalFileName: f => f, getNewLine: () => '\\n' })); process.exit(2); }",
  '',
].join('\n');

export interface TscStep { name: string; exit: number; tree?: string }
export interface ParityResult {
  failure: string | null;
  tsc: TscStep | undefined;
  baseIsMain: boolean;
  headRestored: boolean;
  roots: string[];
  codes: number[];
}

/** Build a checkout where the PR adds src/first-run-win.ts importing `prImport` from ./types; when `mainRenames`, main (after the
 *  merge-base) renames the export `winA` → `winB`. Run the real light pregate script on the PR head and return its tsc verdict. */
export function runLightPregate(root: string, opts: { mainRenames: boolean; prImport: string; mainAtBase?: boolean; docsOnly?: boolean }): ParityResult {
  const repo = mkdtempSync(join(root, 'pregate-tsc-parity-'));
  try {
    const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const put = (rel: string, text: string) => { mkdirSync(join(repo, rel, '..'), { recursive: true }); writeFileSync(join(repo, rel), text); };
    git('init', '-qb', 'main'); git('config', 'user.name', 'SimKit'); git('config', 'user.email', 'simkit@example.invalid');
    put('scripts/ci-typecheck-changed.ts', CHECKER);
    put('src/types.ts', 'export const winA = 1;\n');
    // A code diff without a runnable sibling test stops at no-focused-stage before the type check (aaf94fd5d3).
    put('src/first-run-win.test.ts', "import { expect, test } from 'bun:test';\ntest('fixture', () => { expect(1).toBe(1); });\n");
    git('add', '-A'); git('commit', '-qm', 'base');
    git('checkout', '-qb', 'pr');
    if (opts.docsOnly) put('docs/pr.md', 'documentation only\n');
    else put('src/first-run-win.ts', `import { ${opts.prImport} } from './types.js';\nexport const shown = ${opts.prImport};\n`);
    git('add', '-A'); git('commit', '-qm', 'pr');
    const head = git('rev-parse', 'HEAD');
    git('checkout', '-q', 'main');
    if (opts.mainRenames) { put('src/types.ts', 'export const winB = 1;\n'); git('add', '-A'); git('commit', '-qm', 'main renames winA'); }
    else if (!opts.mainAtBase) { put('docs/landed.md', 'landed\n'); git('add', '-A'); git('commit', '-qm', 'main docs'); }
    const main = git('rev-parse', 'HEAD');
    git('update-ref', 'refs/remotes/origin/main', main);
    git('checkout', '-q', '--detach', 'pr');
    const observation = join(repo, '.git', 'checker-observation.json');
    let out = '';
    try {
      out = execFileSync(process.execPath, ['-e', buildPregateLightScript(null)], {
        cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, PREGATE_TEST_TYPESCRIPT: require.resolve('typescript'), PREGATE_TEST_OBSERVATION: observation },
      });
    } catch (e) { out = String((e as { stdout?: string }).stdout ?? ''); }
    const m = /__GATE_DESK_PREGATE_BEGIN__\r?\n(.+)\r?\n__GATE_DESK_PREGATE_END__/u.exec(out);
    if (!m?.[1]) throw new Error(`no pregate receipt: ${out.slice(-400)}`);
    const p = JSON.parse(m[1]) as { failure: string | null; steps: TscStep[] };
    const checked = existsSync(observation)
      ? JSON.parse(readFileSync(observation, 'utf8')) as { base: string; roots: string[]; codes: number[] }
      : undefined;
    return {
      failure: p.failure, tsc: p.steps.find((s) => s.name === 'changed-tsc'),
      baseIsMain: checked?.base === main, headRestored: git('rev-parse', 'HEAD') === head,
      roots: checked?.roots ?? [], codes: checked?.codes ?? [],
    };
  } finally { rmSync(repo, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'Light pregate changed-tsc checks main ⊕ head like the train pre-tsc',
  async run(ctx) {
    const mainSide = runLightPregate(ctx.universeRoot, { mainRenames: true, prImport: 'winA' });
    const localOnly = runLightPregate(ctx.universeRoot, { mainRenames: false, prImport: 'missing' });
    ctx.recorder.event('pregate.tsc-parity', { cell: CELL, mainSide, localOnly });
    if (mainSide.failure !== 'changed-tsc' || mainSide.tsc?.tree !== 'main-merge') return { ok: false, reason: 'main-side type change not caught by light changed-tsc', diff: JSON.stringify(mainSide) };
    if (localOnly.failure !== 'changed-tsc') return { ok: false, reason: 'local type error no longer RED', diff: JSON.stringify(localOnly) };
    return { ok: true };
  },
}];
