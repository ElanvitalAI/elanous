// Real gate-desk light script: main fix, conflict, and plain-main baseline.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { buildPregateLightScript } from '../../../kit/gate-desk/live.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const fail = (name: string, expected: unknown, observed: unknown): SimWorldScenarioOutcome => {
  const line = `${name}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`;
  return { ok: false, reason: line, diff: line };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-PREGATE-FOCUSED-ON-MERGE-TREE-PROOF',
  title: 'Focused gate uses updated main, rejects conflicts, and records baseline',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'focused-main');
    mkdirSync(repo, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const put = (path: string, body: string) => { const file = join(repo, path); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, body); };
    git('init', '-qb', 'main'); git('config', 'user.name', 'SimKit'); git('config', 'user.email', 'simkit@example.invalid');
    put('src/value.ts', 'export const value = 0;\n');
    put('src/value.test.ts', "import { test, expect } from 'bun:test'; import { value } from './value'; test('fixed on main', () => expect(value).toBe(1));\n");
    const focusedTreeFile = join(ctx.universeRoot, 'focused-tree.txt');
    const tscTreeFile = join(ctx.universeRoot, 'tsc-tree.txt');
    const observeTree = (file: string) => `import { writeFileSync } from 'node:fs'; import { execFileSync } from 'node:child_process'; writeFileSync(${JSON.stringify(file)}, execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { encoding: 'utf8' }).trim());`;
    put('scripts/ci-typecheck-changed.ts', `${observeTree(tscTreeFile)} import { value } from '../src/value'; if (value !== 1) process.exit(1);\n`);
    git('add', '-A'); git('commit', '-qm', 'base'); git('checkout', '-qb', 'pr');
    put('src/change.ts', 'export const change = true;\n');
    put('src/change.test.ts', `${observeTree(focusedTreeFile)} import { expect, test } from 'bun:test'; import './value.test'; test('change', () => { expect(1).toBe(1); });\n`);
    git('add', '-A'); git('commit', '-qm', 'pr'); const head = git('rev-parse', 'HEAD');
    const headRun = spawnSync(process.execPath, ['test', 'src/change.test.ts'], { cwd: repo, encoding: 'utf8' });
    git('checkout', '-q', 'main'); put('src/value.ts', 'export const value = 1;\n');
    git('add', '-A'); git('commit', '-qm', 'fix on main'); const main = git('rev-parse', 'HEAD');
    git('update-ref', 'refs/remotes/origin/main', main); git('checkout', '-q', '--detach', head);
    const mergedTree = git('merge-tree', '--write-tree', main, head).split('\n')[0];
    const headTree = git('rev-parse', `${head}^{tree}`);
    rmSync(focusedTreeFile, { force: true }); rmSync(tscTreeFile, { force: true });
    const result = spawnSync(process.execPath, ['-e', buildPregateLightScript(null)], { cwd: repo, encoding: 'utf8', env: { ...process.env, CLAUDECODE: undefined, AGENT: undefined, REPL_ID: undefined } });
    const match = /__GATE_DESK_PREGATE_BEGIN__\r?\n(.+)\r?\n__GATE_DESK_PREGATE_END__/u.exec(result.stdout);
    if (!match?.[1]) return fail('C1 receipt markers in the initial gate output', 'a receipt between gate markers', { stdout: result.stdout, stderr: result.stderr });
    const receipt = JSON.parse(match[1]);
    ctx.recorder.event('focused.main-merge', { headStatus: headRun.status, main, receipt });
    const focusedTree = readFileSync(focusedTreeFile, 'utf8');
    const tscTree = readFileSync(tscTreeFile, 'utf8');
    if (headRun.status !== 1 || result.status !== 0 || receipt.failure !== null || receipt.steps.find((s: { name: string }) => s.name === 'focused')?.exit !== 0 || receipt.steps.find((s: { name: string }) => s.name === 'changed-tsc')?.exit !== 0 || !mergedTree || mergedTree === headTree || focusedTree !== mergedTree || tscTree !== mergedTree) return fail('C1 process exits, receipt failure, step exits and tree IDs after main advances', { headExit: 1, gateExit: 0, failure: null, focusedExit: 0, tscExit: 0, mergedTree: `nonempty and different from ${headTree}`, focusedTree: mergedTree, tscTree: mergedTree }, { headExit: headRun.status, gateExit: result.status, failure: receipt.failure, focusedExit: receipt.steps.find((s: { name: string }) => s.name === 'focused')?.exit, tscExit: receipt.steps.find((s: { name: string }) => s.name === 'changed-tsc')?.exit, mergedTree, focusedTree, tscTree });
    if (receipt.measuredMain !== main || git('rev-parse', 'HEAD') !== head) return fail('U1 E1 recorded main commit and checked-out commit after the gate', [main, head], [receipt.measuredMain, git('rev-parse', 'HEAD')]);
    // An add/add conflict must stop at merge-main, not run focused on the PR head.
    git('checkout', '-qb', 'conflict', head);
    git('checkout', '-q', 'main'); put('src/change.ts', 'export const change = false;\n');
    git('add', '-A'); git('commit', '-qm', 'conflict on main'); const conflictMain = git('rev-parse', 'HEAD');
    git('update-ref', 'refs/remotes/origin/main', conflictMain); git('checkout', '-q', '--detach', head);
    const conflict = spawnSync(process.execPath, ['-e', buildPregateLightScript(null)], { cwd: repo, encoding: 'utf8' });
    const conflictMatch = /__GATE_DESK_PREGATE_BEGIN__\r?\n(.+)\r?\n__GATE_DESK_PREGATE_END__/u.exec(conflict.stdout);
    if (!conflictMatch?.[1]) return fail('E1 receipt markers in gate output for conflicting changes', 'a receipt between gate markers', { stdout: conflict.stdout, stderr: conflict.stderr });
    const conflictReceipt = JSON.parse(conflictMatch[1]);
    // A named failure on plain main must retain its baseline evidence.
    git('checkout', '-q', 'main');
    put('src/value.test.ts', "import { test, expect } from 'bun:test'; test('already red on main', () => expect(1).toBe(2));\n");
    git('add', '-A'); git('commit', '-qm', 'baseline red'); const baselineMain = git('rev-parse', 'HEAD');
    git('update-ref', 'refs/remotes/origin/main', baselineMain); git('checkout', '-qb', 'baseline-pr');
    put('src/value.ts', 'export const value = 2;\n'); git('add', '-A'); git('commit', '-qm', 'baseline pr');
    const baselineRun = spawnSync(process.execPath, ['-e', buildPregateLightScript(null)], { cwd: repo, encoding: 'utf8' });
    const baselineMatch = /__GATE_DESK_PREGATE_BEGIN__\r?\n(.+)\r?\n__GATE_DESK_PREGATE_END__/u.exec(baselineRun.stdout);
    if (!baselineMatch?.[1]) return fail('E1 receipt markers in gate output with a failing main test', 'a receipt between gate markers', { stdout: baselineRun.stdout, stderr: baselineRun.stderr });
    const baseline = JSON.parse(baselineMatch[1]);
    if (conflict.status !== 1 || conflictReceipt.failure !== 'merge-main' || conflictReceipt.steps.find((s: { name: string }) => s.name === 'merge-main')?.exit !== 1 || conflictReceipt.steps.some((s: { name: string }) => s.name === 'focused') || receipt.measuredMain !== main || baseline.focusedBaseline?.preexisting?.[0] !== 'src/value.test.ts > already red on main' || baseline.focusedBaseline?.mainSha !== baselineMain || baseline.steps.find((s: { name: string }) => s.name === 'focused')?.baseline !== 'preexisting-only') return fail('E1 conflict exit, receipt fields and baseline fields for conflicting and failing-main runs', [1, 'merge-main', 1, 'no focused step', main, 'src/value.test.ts > already red on main', baselineMain, 'preexisting-only'], [conflict.status, conflictReceipt.failure, conflictReceipt.steps.find((s: { name: string }) => s.name === 'merge-main')?.exit, conflictReceipt.steps.filter((s: { name: string }) => s.name === 'focused'), receipt.measuredMain, baseline.focusedBaseline?.preexisting?.[0], baseline.focusedBaseline?.mainSha, baseline.steps.find((s: { name: string }) => s.name === 'focused')?.baseline]);
    git('update-ref', '-d', 'refs/remotes/origin/main');
    const missingRun = spawnSync(process.execPath, ['-e', buildPregateLightScript(null)], { cwd: repo, encoding: 'utf8' });
    const missingMatch = /__GATE_DESK_PREGATE_BEGIN__\r?\n(.+)\r?\n__GATE_DESK_PREGATE_END__/u.exec(missingRun.stdout);
    if (!missingMatch?.[1]) return fail('E1 receipt markers in gate output without origin/main', 'a receipt between gate markers', { stdout: missingRun.stdout, stderr: missingRun.stderr });
    const missing = JSON.parse(missingMatch[1]);
    if (missingRun.status !== 1 || missing.failure !== 'merge-main' || missing.failureTail !== 'could not read origin/main') return fail('E1 exit, failure and failure text without origin/main', [1, 'merge-main', 'could not read origin/main'], [missingRun.status, missing.failure, missing.failureTail]);
    return { ok: true };
  },
}];
