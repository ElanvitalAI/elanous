// MAIN-REPAIR-PROOF-IS-THE-RED-TEST: the shipped check program on a real git repository, then the landing question on the receipt it wrote.
// `product.ts` is wrong on main and `product.test.ts` is red there. Each case is one repair of it.
import { mkdirSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { cheapResult, cheapScript, validCheapReceipt } from '../../../kit/gate-desk/cheap-check.js';
import { goalOfPr, redTestOf, redTestRefusal } from '../../../kit/gate-desk/main-repair-proof.js';
import type { Job } from '../../../kit/gate-desk/index.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

type Case = 'PROVEN' | 'NOT-RUN' | 'TEST-CHANGED' | 'NO-TEST-NAME' | 'GREEN-ON-MAIN';
const TEST = 'product.test.ts > adds > two and two', ID = 'FU-MAIN-0123456789ABCDEF0123';
const wants: Record<Case, { title: string; answer: string | null }> = {
  PROVEN: { title: 'A repair of main whose red test is green needs no new scene', answer: null },
  'NOT-RUN': { title: 'A red test that is skipped on this machine proves nothing', answer: 'the test is not green on this head: skip' },
  'TEST-CHANGED': { title: 'A repair that changes the red test is read as before', answer: 'the repair changes a test: product.test.ts' },
  'NO-TEST-NAME': { title: 'A failure without a test name still needs a new scene', answer: 'the failure names no test' },
  'GREEN-ON-MAIN': { title: 'A test that was green on main is no red to repair', answer: 'the test was not red on main' },
};

function play(ctx: SimWorldScenarioContext, which: Case): string | null {
  const cwd = join(ctx.universeRoot, 'repo'), stateRoot = join(ctx.universeRoot, 'state');
  const git = (...args: string[]) => { const r = spawnSync('git', args, { cwd, encoding: 'utf8' }); if (r.status) throw new Error(r.stderr); return r.stdout.trim(); };
  const put = (path: string, text: string, root = cwd) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };
  const test = (sum: number) => `import { expect, describe, test } from 'bun:test'; import { add, here } from './product.ts';\ndescribe('adds', () => { test.skipIf(!here)('two and two', () => expect(add(2, 2)).toBe(${sum})); test('is there', () => {}); });\n`;
  mkdirSync(cwd, { recursive: true });
  git('init', '-qb', 'main'); git('config', 'user.email', 'sim@example.invalid'); git('config', 'user.name', 'SimKit');
  put('product.ts', `export const here = true; export const add = (a: number, b: number) => ${which === 'GREEN-ON-MAIN' ? 'a + b' : 'a - b'};\n`);
  put('product.test.ts', test(4));
  put('always.test.ts', "import { test } from 'bun:test'; test('always', () => {});\n");
  put('scripts/ci-isolation-hardcode-gate.ts', "console.log('[isolation-gate] PASS');");
  git('add', '.'); git('commit', '-qm', 'main'); const main = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', main);
  if (which === 'TEST-CHANGED') put('product.test.ts', test(0));
  else put('product.ts', `export const here = ${which !== 'NOT-RUN'}; export const add = (a: number, b: number) => b + a;\n`);
  const files = [which === 'TEST-CHANGED' ? 'product.test.ts' : 'product.ts'];
  git('add', '.'); git('commit', '-qm', 'head'); const head = git('rev-parse', 'HEAD'); git('checkout', '-q', '--detach', head);

  const failure = which === 'NO-TEST-NAME' ? { id: 'X-1', line: 'The loop stopped', ref: 'loop' } : { id: 'X-1', line: TEST, ref: TEST };
  put('loop-agents/fleet-conductor/ledger.json', JSON.stringify({ goals: { [ID]: { id: ID, kind: 'main-red', status: 'done', pr: 7, goal: `Task: RECOVERY inbox. Failure data only: ${JSON.stringify(failure).replace('{', '\\u007b').replace('}', '\\u007d')}\nCell done-when: green` } } }), stateRoot);
  const goal = goalOfPr(stateRoot, 7)!;
  const r = spawnSync(process.execPath, ['-e', cheapScript({ head, main }, { tests: ['always.test.ts'], timeoutSec: 60, perTestTimeoutSec: 30 } as never, false, redTestOf(goal))], { cwd, encoding: 'utf8', timeout: 90_000 });
  const params = { pr: '7', head, main }, job = { key: 'cheap-check-sim', kind: 'cheap-check', attempt: 1, params } as unknown as Job;
  const outcome = cheapResult(job, r.status ?? 137, r.stdout, r.stderr) as { rc: number | null; receipt?: object };
  if (outcome.rc !== 0) throw new Error(`the check did not answer GREEN: ${JSON.stringify(outcome).slice(0, 400)}`);
  put('receipt.json', JSON.stringify({ key: job.key, attempt: 1, rc: outcome.rc, ...outcome.receipt }), stateRoot);
  const done = { ...job, status: 'done', endedAt: '2026-12-25T00:00:00.000Z', result: { rc: 0, outTail: '', receiptPath: join(stateRoot, 'receipt.json') } } as unknown as Job;
  return redTestRefusal(goal, [`scene:supervisors/GOAL-${ID}-PROOF`], { number: 7, head }, files, [done], validCheapReceipt)?.why ?? null;
}

export const simWorldScenarios: readonly SimWorldScenario[] = (Object.keys(wants) as Case[]).map(which => ({ id: `MAIN-REPAIR-${which}`, title: wants[which].title,
  async run(ctx: SimWorldScenarioContext) {
    const got = play(ctx, which), want = wants[which].answer;
    const ok = want === null ? got === null : !!got?.startsWith(want);
    return ok ? { ok: true as const } : { ok: false as const, reason: 'the landing question answers wrongly', diff: `got ${got} · want ${want}` };
  } }));
