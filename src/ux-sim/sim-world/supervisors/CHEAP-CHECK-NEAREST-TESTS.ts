// CHEAP-CHECK-NEAREST-TESTS: a synthetic PR goes through the actual cheap-check program.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { cheapResult, cheapScript } from '../../../kit/gate-desk/cheap-check.js';
import type { Job } from '../../../kit/gate-desk/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function measure(root: string, wide: boolean) {
  const cwd = join(root, wide ? 'wide' : 'small'), ran = join(root, wide ? 'wide-ran' : 'small-ran');
  mkdirSync(cwd, { recursive: true });
  const git = (...args: string[]) => { const r = spawnSync('git', args, { cwd, encoding: 'utf8' }); if (r.status !== 0) throw Error(r.stderr); return r.stdout.trim(); };
  const put = (path: string, text: string) => { mkdirSync(dirname(join(cwd, path)), { recursive: true }); writeFileSync(join(cwd, path), text); };
  const test = (name: string, source = '', slow = false) => put(`${name}.test.ts`, `${source}\nimport {test} from 'bun:test'; import {appendFileSync} from 'node:fs'; test('${name}', () => { appendFileSync(${JSON.stringify(ran)}, '${name}\\n'); ${slow ? 'Bun.sleepSync(800);' : ''} });\n`);
  git('init', '-qb', 'main'); git('config', 'user.name', 'SimKit'); git('config', 'user.email', 'sim@example.invalid');
  put('hub.ts', 'export const hub = 1;\n'); put('mid.ts', "export * from './hub.ts';\n"); put('top.ts', "export * from './mid.ts';\n");
  test('near0', "import './hub.ts';", wide);
  if (wide) {
    for (let i = 1; i < 4; i++) test(`near${i}`, "import './hub.ts';", true);
    for (let i = 0; i < 4; i++) test(`mid${i}`, "import './mid.ts';", true);
    for (let i = 0; i < 4; i++) test(`top${i}`, "import './top.ts';", true);
  }
  test('always'); test('changed'); put('scripts/ci-isolation-hardcode-gate.ts', "console.log('[isolation-gate] PASS');\n");
  git('add', '.'); git('commit', '-qm', 'base'); const main = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', main);
  put('hub.ts', 'export const hub = 2;\n'); test('changed', '// changed in the PR');
  git('add', '.'); git('commit', '-qm', 'head'); const head = git('rev-parse', 'HEAD');
  // Current policy bounds affected work by elapsed time, not by a test-count cap.
  const policy = { tests: ['always.test.ts'], timeoutSec: 60, perTestTimeoutSec: 60, affectedBudgetSec: wide ? 5 : 60 };
  const result = spawnSync('bun', ['-e', cheapScript({ head, main }, policy)], { cwd, encoding: 'utf8', timeout: 60000 });
  if (result.status !== 0) throw Error(`cheap-check did not finish: ${result.status} ${result.stderr}`);
  const job = { kind: 'cheap-check', params: { pr: '7', head, main } } as unknown as Job;
  const receipt = (cheapResult(job, result.status, result.stdout, result.stderr) as { receipt?: { verdict: string; selection: unknown } }).receipt;
  return { ran: [...new Set(readFileSync(ran, 'utf8').trim().split('\n'))].sort(), verdict: receipt?.verdict, selection: receipt?.selection };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHEAP-CHECK-NEAREST-TESTS', title: 'Cheap check runs nearer tests before the time budget and records the cut',
  async run(ctx) {
    const wide = measure(ctx.universeRoot, true), small = measure(ctx.universeRoot, false);
    ctx.recorder.event('cheap-check.selection', { wide, small });
    const smallOk = JSON.stringify(small.ran) === JSON.stringify(['always', 'changed', 'near0']) && small.verdict === 'GREEN'
      && JSON.stringify(small.selection) === JSON.stringify({ tests: 2, of: 2, cut: false });
    if (!smallOk) return simWorldFailure(JSON.stringify(small), 'below-limit tests or receipt were incorrect');
    if (wide.verdict !== 'GREEN' || !wide.ran.includes('always') || !wide.ran.includes('changed'))
      return simWorldFailure(JSON.stringify(wide), 'wide check failed or mandatory tests did not run');
    const selection = wide.selection as { tests?: number; of?: number; cut?: boolean; late?: string[]; omitted?: string[] } | undefined;
    const far = ['top0.test.ts', 'top1.test.ts', 'top2.test.ts', 'top3.test.ts'];
    const wideOk = JSON.stringify(wide.ran) === JSON.stringify(['always', 'changed', 'mid0', 'mid1', 'mid2', 'mid3', 'near0', 'near1', 'near2', 'near3'])
      && selection?.tests === 9 && selection.of === 13 && selection.cut === true
      && JSON.stringify(selection.late) === JSON.stringify(far) && JSON.stringify(selection.omitted) === JSON.stringify(far);
    return wideOk ? { ok: true } : simWorldFailure(JSON.stringify(wide), 'nearest tests or cut receipt were incorrect');
  },
}];
