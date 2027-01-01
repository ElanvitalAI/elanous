import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gitAt, type GitRun } from '../../../git-fs/smart-run.js';
import { redTestRefusal, type PrGoal } from '../../../kit/gate-desk/main-repair-proof.js';
import { validCheapReceipt } from '../../../kit/gate-desk/cheap-check.js';
import type { Job } from '../../../kit/gate-desk/index.js';

export const TEST = 'product.test.ts > number'; // not-policy: synthetic test identifier
export const LINE = 'export const number = 2;'; // not-policy: synthetic product change
export const BODY = `Behaviour changed by: #42 — product.ts — ${LINE}`; // not-policy: synthetic PR body

/** A real history: #42 deliberately changed the product; the old test fails until the head updates its expectation. */
export function world(root: string, mode: 'test' | 'product' | 'deleted' | 'stale' = 'test') {
  const cwd = join(root, 'repo'); mkdirSync(cwd, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const put = (path: string, text: string) => { mkdirSync(dirname(join(cwd, path)), { recursive: true }); writeFileSync(join(cwd, path), text); };
  const test = (n: number) => `import { test, expect } from 'bun:test'; import { number } from './product'; test('number', () => expect(number).toBe(${n}));\n`;
  git('init', '-qb', 'main'); git('config', 'user.email', 'sim@example.invalid'); git('config', 'user.name', 'sim');
  put('product.ts', 'export const number = 1;\n'); put('other.ts', 'export const other = 1;\n'); put('literal.txt', '++ b/literal.txt\nunchanged\n'); put('product.test.ts', test(1));
  put('spare.test.ts', "import {test} from 'bun:test'; test('spare',()=>{});\n");
  git('add', '.'); git('commit', '-qm', 'base');
  put('product.ts', LINE + '\n'); git('add', '.'); git('commit', '-qm', mode === 'product' ? 'Accidental regression without a named PR' : 'Intentional change (#42)');
  if (mode === 'stale') put('product.ts', 'export const number = 3;\n');
  put('other.ts', 'export const other = 2;\n'); put('literal.txt', '++ b/literal.txt\nchanged\n'); git('add', '.'); git('commit', '-qm', 'Unrelated change (#43)');
  const main = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', main);
  const run = () => spawnSync(process.execPath, ['test', 'product.test.ts'], { cwd, encoding: 'utf8', timeout: 30000 });
  const before = run(); if (before.status !== 1 || !before.stderr.includes('(fail)')) throw Error(`main test was not red: ${before.stderr}`);
  if (mode === 'product') put('product.ts', 'export const number = 1;\n'); else put('product.test.ts', test(mode === 'stale' ? 3 : 2));
  if (mode === 'deleted') git('rm', 'spare.test.ts');
  git('add', '.'); git('commit', '-qm', 'repair'); const head = git('rev-parse', 'HEAD');
  const after = run(); if (after.status !== 0 || !after.stderr.includes('1 pass')) throw Error(`head test was not green: ${after.stderr}`);
  const goal: PrGoal = { id: 'SIM-MAIN', kind: 'main-red', goal: `Task: {"ref":"${TEST}"}` };
  const receiptPath = join(root, 'receipt.json'), key = 'cheap-check-sim';
  writeFileSync(receiptPath, JSON.stringify({ key, attempt: 1, head, main, rc: 0, verdict: 'GREEN', failures: [], redTest: { test: TEST, main, before: 'fail', after: 'pass' } }));
  const job = { key, attempt: 1, kind: 'cheap-check', status: 'done', endedAt: '2026-12-25T00:00:00Z', params: { pr: '7', head, main }, result: { rc: 0, receiptPath } } as unknown as Job;
  const files = mode === 'product' ? ['product.ts'] : ['product.test.ts', ...(mode === 'deleted' ? ['spare.test.ts'] : [])];
  const refuse = (body = BODY, changes = files, jobs: readonly Job[] = [job], gitRun: GitRun = gitAt(cwd)) => redTestRefusal(goal, ['scene:supervisors/GOAL-SIM-MAIN-PROOF'], { number: 7, head, body }, changes, jobs, validCheapReceipt, gitRun);
  return { cwd, head, main, job, goal, files, refuse };
}

/** Independent input for a repair entry: each history starts with an empty conductor ledger. */
export function repairEntryInput(root: string, mode: 'changed' | 'none-found') {
  const repository = world(root, mode === 'changed' ? 'test' : 'product');
  const state = join(root, 'state');
  const ledger = join(state, 'loop-agents', 'fleet-conductor');
  mkdirSync(ledger, { recursive: true });
  writeFileSync(join(ledger, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: {} }));
  return { repository, state, ledger, failure: TEST };
}
