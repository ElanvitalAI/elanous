// CHEAP-CHECK-NEAREST-TESTS: the real cheap-check program on a real git fixture. `hub.ts` is imported by near.test.ts, and through
// mid.ts and top.ts by more tests the farther away they are — the shape of a file half the repository reaches.
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { cheapChecks, cheapResult, cheapScript, cheapUnmeasured, dropWideChecks, noteWideCheck, wideCheckDue, wideCheckRecords } from './cheap-check.js';
import { dispatchOnce, finish, isInfraOutcome, submit, type Job } from './index.js';
import { liveDeskStore, loadJobKinds, loadPregateRatchet, parsePregateLightPolicy } from './live.js';
import { undefinedNames } from '../../../scripts/ratchets/undefined-names.js';

test('wide-check job completion has its HQ repository name in scope', () => {
  const file = 'src/kit/gate-desk/live.ts';
  const source = readFileSync(new URL('./live.ts', import.meta.url), 'utf8');
  const missing = (text: string) => undefinedNames(new Map([[file, text]])).filter(n => n.name === 'HQ_REPO_DIR');
  expect(missing(source)).toEqual([]);
  const declaration = "      const { HQ_REPO_DIR } = require('../../release-loop/green-triage.js') as typeof import('../../release-loop/green-triage.js');\n      void Promise.resolve(consumeWideCheckJobResult({";
  expect(source.includes(declaration)).toBe(true);
  const withoutImport = source.replace(declaration, '      void Promise.resolve(consumeWideCheckJobResult({');
  expect(missing(withoutImport).map(n => n.name)).toEqual(['HQ_REPO_DIR']);
});

test('nightly cleanup preserves closed wide-check history and unanswered due rows', () => {
  const root = mkdtempSync(join(tmpdir(), 'wide-check-night-'));
  try {
    const path = join(root, 'gate-desk', 'wide-check-due.jsonl');
    mkdirSync(dirname(path), { recursive: true });
    const row = { pr: 1, head: 'a', main: 'b', tests: 1, of: 2, at: '2026-12-25T00:00:00.000Z' };
    writeFileSync(path, [JSON.stringify({ ...row, status: 'verified' }), JSON.stringify({ ...row, pr: 2, head: 'c', omitted: ['a.test.ts'] }), JSON.stringify({ ...row, pr: 3, head: 'd', omitted: ['b.test.ts'] })].join('\n') + '\n');
    const store = liveDeskStore(root);
    dropWideChecks(store, root, new Set([1, 2, 3]), new Set(['b.test.ts']));
    expect(wideCheckRecords(root)).toEqual({ ok: true, rows: [{ ...row, status: 'verified' }, { ...row, pr: 3, head: 'd', omitted: ['b.test.ts'] }] });
    dropWideChecks(store, root, new Set([1, 2, 3]), new Set(['b.test.ts']));
    expect(wideCheckRecords(root)).toEqual({ ok: true, rows: [{ ...row, status: 'verified' }, { ...row, pr: 3, head: 'd', omitted: ['b.test.ts'] }] });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('wide-check ledger rejects a JSON value that is not a due row', () => {
  const root = mkdtempSync(join(tmpdir(), 'wide-check-invalid-'));
  try {
    const path = join(root, 'gate-desk', 'wide-check-due.jsonl');
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, '{}\n');
    expect(wideCheckRecords(root)).toEqual({ ok: false, error: 'could not parse wide-check-due.jsonl line 1' });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
import { overMemory } from '../../land-graph/check-box.js';

const BUDGET = loadPregateRatchet()!.affectedBudgetSec!;

function check(root: string, budgetSec: number | undefined, tests: { near: number; mid: number; top: number }, changed: Record<string, string> = {}, sleepMs = 0) {
  const cwd = join(root, 'repo'), ran = join(root, 'ran');
  const git = (...args: string[]) => {
    const r = Bun.spawnSync(['git', ...args], { cwd });
    if (r.exitCode) throw Error(r.stderr.toString());
    return r.stdout.toString().trim();
  };
  const put = (path: string, text: string) => { mkdirSync(dirname(join(cwd, path)), { recursive: true }); writeFileSync(join(cwd, path), text); };
  mkdirSync(cwd, { recursive: true });
  git('init', '-qb', 'main'); git('config', 'user.email', 'sim@example.invalid'); git('config', 'user.name', 'SimKit');
  put('hub.ts', 'export const hub = 1;\n'); put('mid.ts', "export * from './hub.ts';\n"); put('top.ts', "export * from './mid.ts';\n");
  const add = (name: string, from: string, want: string) => put(`${name}.test.ts`,
    `import {test,expect} from 'bun:test'; import {appendFileSync} from 'node:fs'; import * as m from './${from}.ts';\n`
    + `test('${name}', () => { appendFileSync(${JSON.stringify(ran)}, '${name}\\n'); Bun.sleepSync(${sleepMs}); expect(m.hub).${want}; });\n`);
  for (const [from, key] of [['hub', 'near'], ['mid', 'mid'], ['top', 'top']] as const)
    for (let i = 0; i < tests[key]; i++) add(`${key}${i}`, from, 'toBeGreaterThan(0)');
  put('always.test.ts', `import {test} from 'bun:test'; import {appendFileSync} from 'node:fs'; test('always', () => appendFileSync(${JSON.stringify(ran)}, 'always\\n'));\n`);
  put('scripts/ci-isolation-hardcode-gate.ts', "console.log('[isolation-gate] PASS');");
  git('add', '.'); git('commit', '-qm', 'main'); const main = git('rev-parse', 'HEAD');
  git('update-ref', 'refs/remotes/origin/main', main);
  put('hub.ts', 'export const hub = 2;\n'); for (const [path, text] of Object.entries(changed)) put(path, text);
  git('add', '.'); git('commit', '-qm', 'head'); const head = git('rev-parse', 'HEAD');
  git('checkout', '-q', '--detach', head);
  const r = Bun.spawnSync(['bun', '-e', cheapScript({ head, main }, { tests: ['always.test.ts'], timeoutSec: 60, perTestTimeoutSec: 60, ...(budgetSec ? { affectedBudgetSec: budgetSec } : {}) })], { cwd });
  const job = { kind: 'cheap-check', params: { pr: '7', head, main } } as unknown as Job;
  const kinds = [...new Set(readFileSync(ran, 'utf8').trim().split('\n').map(n => n.replace(/\d+$/, '')))].sort();
  return { job, kinds, receipt: (cheapResult(job, r.exitCode, r.stdout.toString(), r.stderr.toString()) as { receipt?: Record<string, unknown> }).receipt };
}

test('CHEAP-CHECK-NEAREST-TESTS: nearer tests run first, a farther layer runs while there is time, and the cut is written down', () => {
  const root = mkdtempSync(join(tmpdir(), 'cheap-near-'));
  try {
    // Within the time nothing is left out, however many layers and tests: 307 of them, more than the old limit of 300.
    const small = check(join(root, 'small'), BUDGET, { near: 299, mid: 7, top: 1 });
    expect(small.kinds).toEqual(['always', 'mid', 'near', 'top']);
    expect(small.receipt).toMatchObject({ verdict: 'GREEN', selection: { tests: 307, of: 307, cut: false } });
    // The first group of eight takes longer than the budget: the two nearer layers are measured, the third is written down as cut.
    const wide = check(join(root, 'wide'), 5, { near: 4, mid: 4, top: 4 }, {}, 800);
    expect(wide.kinds).toEqual(['always', 'mid', 'near']);
    expect(wide.receipt).toMatchObject({ verdict: 'GREEN', selection: { tests: 8, of: 12, cut: true, omitted: ['top0.test.ts', 'top1.test.ts', 'top2.test.ts', 'top3.test.ts'] } });
    expect(wide.receipt).toMatchObject({ verdict: 'GREEN', selection: { tests: 8, of: 12, cut: true } });
    expect(wide.receipt).toMatchObject({ verdict: 'GREEN', selection: { tests: 8, of: 12, cut: true, late: ['top0.test.ts', 'top1.test.ts', 'top2.test.ts', 'top3.test.ts'] } });
    // No budget in the policy = every affected test.
    expect(check(join(root, 'open'), undefined, { near: 1, mid: 1, top: 1 }).receipt).toMatchObject({ selection: { tests: 3, of: 3, cut: false } });

    // The wide check after landing gets the cut PR, once per head, and not the others.
    const selection = wide.receipt!.selection as Record<string, unknown>;
    const { late, ...omittedSelection } = selection;
    for (const r of [small, wide, wide]) noteWideCheck(liveDeskStore(root), root, r.job, r === small ? r.receipt : { ...r.receipt, selection: omittedSelection }, 0);
    expect(readFileSync(join(root, 'gate-desk', 'wide-check-due.jsonl'), 'utf8').trim().split('\n')).toHaveLength(1);
    expect(wideCheckDue(root)).toEqual([{ pr: 7, head: wide.job.params.head!, main: wide.job.params.main!, tests: 8, of: 12, at: '1970-01-01T00:00:00.000Z', omitted: ['top0.test.ts', 'top1.test.ts', 'top2.test.ts', 'top3.test.ts'] }]);
    const rootOuter = root;
    {
      const root = join(rootOuter, 'legacy-late');
      const { omitted, ...lateSelection } = selection;
      noteWideCheck(liveDeskStore(root), root, wide.job, { ...wide.receipt, selection: lateSelection }, 0);
    expect(wideCheckDue(root)).toEqual([{ pr: 7, head: wide.job.params.head!, main: wide.job.params.main!, tests: 8, of: 12, at: '1970-01-01T00:00:00.000Z', late: ['top0.test.ts', 'top1.test.ts', 'top2.test.ts', 'top3.test.ts'] }]);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);

test('CHEAP-CHECK-COUNTS-ITS-OWN-RUN: printed failure lines are not failures, and a file that does not load is one', () => {
  const root = mkdtempSync(join(tmpdir(), 'cheap-count-'));
  try {
    const printed = "import {test} from 'bun:test'; test('prints', () => console.log('\\n(fail) someone else > row\\n 7 fail\\n 2 errors'));\n"
      + "test('prints on the error stream', () => { console.error(' 7 pass\\n 2 errors'); console.error('2 errors'); });\n";
    expect(check(join(root, 'printed'), BUDGET, { near: 1, mid: 0, top: 0 }, { 'printed.test.ts': printed }).receipt).toMatchObject({ verdict: 'GREEN', failures: [] });
    const red = check(join(root, 'red'), BUDGET, { near: 1, mid: 0, top: 0 }, {
      'printed.test.ts': printed, 'broken.test.ts': "import './nope.ts';\n",
      'bad.test.ts': "import {describe,expect,test} from 'bun:test'; describe('a & b', () => describe('<c>', () => test('\"d\"', () => expect(1).toBe(2))));\n",
    });
    expect(red.receipt).toMatchObject({ verdict: 'RED', failures: ['bad.test.ts > a & b > <c> > "d"', 'broken.test.ts > did not load'] });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);

test('CHEAP-CHECK-NEAREST-TESTS: a check that ran out of time is not repeated for the same main; another infra outcome still is', () => {
  const root = mkdtempSync(join(tmpdir(), 'cheap-time-'));
  try {
    const store = liveDeskStore(root), kinds = loadJobKinds(), now = Date.parse('2026-12-23T00:00:00.000Z');
    const ask = (main: string) => submit(store, kinds, { kind: 'cheap-check', by: 'land-train', params: { pr: '7', head: 'a'.repeat(40), main } }, now);
    const end = (job: Job, reason: string) => {
      const { rc, why } = cheapUnmeasured(reason) as { rc: null; failed?: boolean; why: string };
      const at = new Date(now).toISOString();
      const done = { ...job, status: 'failed', host: 'h1', endedAt: at, updatedAt: at, result: { rc, why } } as unknown as Job;
      store.write(done); return done;
    };
    const slow = end(ask('b'.repeat(40)).job, 'remote-run-timeout');
    expect(isInfraOutcome(slow)).toBe(false);
    expect(ask('b'.repeat(40))).toMatchObject({ reused: true, requeued: false, job: { status: 'failed', attempt: 1 } });
    expect(ask('c'.repeat(40)).job).toMatchObject({ status: 'queued', attempt: 1 }); // a new main is asked again
    // The train's own path: the car still names the timed-out job. The same main asks nothing, a newer main asks once.
    const car = [{ pr: 7, head: 'a'.repeat(40), cheapJob: slow.key }], carry = { repo: root, stateRoot: root, maxAgeMs: 1 };
    const queued = () => store.list('cheap-check-').filter(j => j.status === 'queued' && j.params.main !== 'c'.repeat(40));
    store.write({ ...ask('c'.repeat(40)).job, status: 'cancelled' });
    expect(cheapChecks(store, kinds, 'b'.repeat(40), car, now, carry)).toMatchObject({ verdict: 'unmeasured', infra: true });
    expect(queued()).toHaveLength(0);
    for (let i = 0; i < 2; i++) expect(cheapChecks(store, kinds, 'e'.repeat(40), car, now, carry).waiting?.[7]).toBe(queued()[0]!.key);
    expect(queued().map(j => j.params.main)).toEqual(['e'.repeat(40)]);
    const lost = end(ask('d'.repeat(40)).job, 'push-failed');
    expect(isInfraOutcome(lost)).toBe(true);
    expect(ask('d'.repeat(40))).toMatchObject({ requeued: true, job: { attempt: 2 } });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('CHEAP-CHECK-ENDS-IN-TIME: the budget is a positive policy number', () => {
  const parse = (v: unknown) => parsePregateLightPolicy(JSON.stringify({ schema: 1, ratchet: { timeout_sec: 600, affected_budget_sec: v, tests: ['a.test.ts'] } }));
  expect(parse(BUDGET).ratchet?.affectedBudgetSec).toBe(BUDGET);
  for (const bad of [0, -1, 1.5, '12']) expect(() => parse(bad)).toThrow('affected_budget_sec');
  const end = (v: unknown) => parsePregateLightPolicy(JSON.stringify({ schema: 1, ratchet: { timeout_sec: 600, affected_budget_sec: BUDGET, affected_end_sec: v, tests: ['a.test.ts'] } })).ratchet?.affectedEndSec;
  expect(end(BUDGET + 1)).toBe(BUDGET + 1);
  expect(loadPregateRatchet()!.affectedEndSec!).toBeGreaterThan(BUDGET);
  for (const bad of [0, BUDGET, BUDGET + 0.5, '900']) expect(() => end(bad)).toThrow('affected_end_sec');
});

// CHEAP-CHECK-ENDS-IN-TIME: the same real program. Every affected test takes 0.4 s and the budget is 3 s; one of them fails on main too.
test('CHEAP-CHECK-ENDS-IN-TIME: a check with too many affected tests answers with what it measured, and runs only the failed files again on main', () => {
  const root = mkdtempSync(join(tmpdir(), 'cheap-budget-'));
  try {
    const cwd = join(root, 'repo'), ran = join(root, 'ran');
    const git = (...args: string[]) => {
      const r = Bun.spawnSync(['git', ...args], { cwd });
      if (r.exitCode) throw Error(r.stderr.toString());
      return r.stdout.toString().trim();
    };
    const put = (path: string, text: string) => { mkdirSync(dirname(join(cwd, path)), { recursive: true }); writeFileSync(join(cwd, path), text); };
    const near = (name: string, ok: string) => put(`${name}.test.ts`, `import {test,expect} from 'bun:test'; import {appendFileSync} from 'node:fs'; import {hub} from './hub.ts';\n`
      + `test('${name}', () => { appendFileSync(${JSON.stringify(ran)}, '${name}\\n'); Bun.sleepSync(400); expect(hub).${ok}; });\n`);
    put('hub.ts', 'export const hub = 1;\n');
    for (let i = 10; i < 50; i++) near(`near${i}`, 'toBeGreaterThan(0)');
    near('near11', 'toBe(99)'); // red on main as well
    put('always.test.ts', `import {test} from 'bun:test'; import {appendFileSync} from 'node:fs'; test('always', () => appendFileSync(${JSON.stringify(ran)}, 'always\\n'));\n`);
    put('scripts/ci-isolation-hardcode-gate.ts', "console.log('[isolation-gate] PASS');");
    git('init', '-qb', 'main'); git('config', 'user.email', 'sim@example.invalid'); git('config', 'user.name', 'SimKit');
    git('add', '.'); git('commit', '-qm', 'main'); const main = git('rev-parse', 'HEAD');
    git('update-ref', 'refs/remotes/origin/main', main);
    put('hub.ts', 'export const hub = 2;\n'); git('commit', '-qam', 'head'); const head = git('rev-parse', 'HEAD');
    git('checkout', '-q', '--detach', head);
    const r = Bun.spawnSync(['bun', '-e', cheapScript({ head, main }, { tests: ['always.test.ts'], timeoutSec: 60, perTestTimeoutSec: 60, affectedBudgetSec: 3 })], { cwd });
    const row = (cheapResult({ params: { pr: '7', head, main } } as unknown as Job, r.exitCode, r.stdout.toString(), r.stderr.toString()) as { receipt?: { verdict: string; selection: { tests: number; of: number; cut: boolean } } }).receipt!;
    const names = readFileSync(ran, 'utf8').trim().split('\n'), count = (n: string) => names.filter(x => x === n).length;
    expect(row).toMatchObject({ verdict: 'GREEN', selection: { of: 40, cut: true } });
    expect(row.selection.tests).toBeGreaterThanOrEqual(8); // at least the first group
    expect(row.selection.tests).toBeLessThan(40);
    expect(new Set(names.filter(n => n.startsWith('near'))).size).toBe(row.selection.tests); // the receipt says exactly what ran
    expect(names.filter(n => count(n) !== 1)).toEqual(['near11', 'near11']); // everything else ran once
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);

test('CHECKS-LEAVE-A-SLOW-SERVER: the next check of a PR does not go first to the server it ran out of time on, nor to one that is slow for all', () => {
  const root = mkdtempSync(join(tmpdir(), 'cheap-slow-'));
  try {
    const store = liveDeskStore(root), kinds = loadJobKinds(), now = Date.parse('2026-12-23T06:00:00.000Z'), carry = { repo: root, stateRoot: root, maxAgeMs: 1 };
    const sha = (n: number) => n.toString(16).padStart(40, '0');
    const end = (pr: number, main: number, host: string, late: boolean, minAgo = 10) => {
      const { job } = submit(store, kinds, { kind: 'cheap-check', by: 'land-train', params: { pr: String(pr), head: sha(pr), main: sha(main) } }, now);
      const at = new Date(now - minAgo * 60_000).toISOString();
      store.write({ ...job, host, startedAt: at, endedAt: at, updatedAt: at, queuedAt: at, status: late ? 'failed' : 'done', result: late ? { rc: null, why: (cheapUnmeasured('remote-run-timeout') as { why: string }).why } : { rc: 0 } } as Job);
    };
    const goesNot = (pr: number, main: number) => { const key = cheapChecks(store, kinds, sha(main), [{ pr, head: sha(pr) }], now, carry).waiting![pr]!; return store.read(key)!.params.avoid_hosts ?? ''; };
    end(7, 100, 'once-late', true);
    expect(goesNot(7, 101)).toBe('once-late');
    expect(goesNot(8, 101)).toBe('');                       // one late check says nothing about the server for other PRs
    for (const pr of [21, 22, 23]) end(pr, 100, 'slow', true);
    for (const pr of [31, 32, 33]) end(pr, 100, 'slow', false, 20);
    for (const pr of [41, 42]) end(pr, 100, 'fine', true);
    for (const pr of [51, 52, 53, 54]) end(pr, 100, 'fine', false);
    for (const pr of [61, 62, 63]) end(pr, 100, 'was-slow', true, 200);
    expect(goesNot(9, 101)).toBe('slow');
    end(10, 100, 'once-late', true);
    expect(goesNot(10, 101)).toBe('once-late,slow');
    const bare = cheapChecks(store, kinds, sha(101), [{ pr: 11, head: sha(11) }], now).waiting![11]!; // the desk's own question carries nothing over
    expect(store.read(bare)!.params.avoid_hosts).toBe('slow');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);

test('MEASURED-BEFORE-IT-BOARDS: a check that a PR waits for at the door goes first, one already in the line moves up, and a full desk is asked nothing', () => {
  const root = mkdtempSync(join(tmpdir(), 'cheap-front-'));
  try {
    const store = liveDeskStore(root), kinds = loadJobKinds(), now = Date.parse('2026-12-24T03:00:00.000Z'), main = 'b'.repeat(40);
    const car = (pr: number) => [{ pr, head: String(pr).repeat(40) }], carry = { repo: root, stateRoot: root, maxAgeMs: 1, front: true };
    const row = (pr: number) => store.list('cheap-check-').find(j => j.params.pr === String(pr));
    cheapChecks(store, kinds, main, car(7), now);
    expect(row(7)!.params.front).toBeUndefined();
    const key = cheapChecks(store, kinds, main, car(7), now, carry).waiting![7]!;
    expect(row(7)).toMatchObject({ key, status: 'queued', attempt: 1, params: { front: '1' } });
    expect(cheapChecks(store, kinds, main, car(8), now, { ...carry, mayAsk: () => false }).waiting).toEqual({ 8: '' });
    expect(row(8)).toBeUndefined();
    cheapChecks(store, kinds, main, car(8), now, { ...carry, mayAsk: () => true });
    expect(row(8)!.params.front).toBe('1');
    submit(store, kinds, { kind: 'cheap-check', by: 'land-train', params: { pr: '5', head: '5'.repeat(40), main } }, now - 60_000);
    const first: string[] = [];
    for (let i = 0; i < 3; i++) dispatchOnce(store, kinds, { rosterRoot: root, nowMs: now + i, runnerHost: 'runner', alive: () => true, kill: () => {}, room: () => [{ host: `worker${i}`, free: 1 }], launch: job => { first.push(job.params.pr!); return 1; } });
    expect(first).toEqual(['7', '8', '5']);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);

test('WIDE-CHECK-LEDGER: a torn second record cannot hide an earlier due record', () => {
  const root = mkdtempSync(join(tmpdir(), 'wide-ledger-torn-'));
  try {
    const path = join(root, 'gate-desk', 'wide-check-due.jsonl');
    mkdirSync(dirname(path), { recursive: true });
    const record = '{"pr":57044,"head":"abc","main":"def","tests":1,"of":2,"at":"2026-12-25T00:00:00.000Z"}\n';
    writeFileSync(path, record);
    expect(wideCheckDue(root)).toEqual([{ pr: 57044, head: 'abc', main: 'def', tests: 1, of: 2, at: '2026-12-25T00:00:00.000Z' }]);
    writeFileSync(path, record + '{"pr":');
    expect(wideCheckRecords(root)).toEqual({ ok: false, error: 'could not parse wide-check-due.jsonl line 2' });
    expect(() => wideCheckDue(root)).toThrow('could not parse wide-check-due.jsonl line 2');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('WIDE-CHECK-LEDGER: a broken line is an unreadable ledger, not an empty due list', () => {
  const root = mkdtempSync(join(tmpdir(), 'wide-ledger-'));
  try {
    const path = join(root, 'gate-desk', 'wide-check-due.jsonl');
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, 'not-json\\n');
    expect(wideCheckRecords(root)).toEqual({ ok: false, error: 'could not parse wide-check-due.jsonl line 1' });
    expect(() => wideCheckDue(root)).toThrow('could not parse wide-check-due.jsonl line 1');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('LANDING-CHECK-FITS-ITS-MEMORY: memory-exceeded step is named with size and adapts on the second try', () => {
  const root = mkdtempSync(join(tmpdir(), 'cheap-mem-'));
  try {
    expect(overMemory('__CHEAP_STEP__ fixed\nCHECK_BOX_MEMORY over 24 GB\n')).toBe('memory: fixed over 24 GB');
    expect(overMemory('__CHEAP_STEP__ fixed\n__CHEAP_STEP__ coverage\nCHECK_BOX_MEMORY over 24 GB\n')).toBe('memory: coverage over 24 GB');
    expect(overMemory('CHECK_BOX_MEMORY over 24 GB\n')).toBe('memory: over 24 GB');

    const store = liveDeskStore(root), kinds = loadJobKinds(), now = Date.parse('2026-12-27T00:00:00.000Z');
    const deps = (t: number) => ({ rosterRoot: root, alive: () => true, kill: () => {}, room: () => [{ host: 'h1', free: 1 }], launch: () => 1, runnerHost: 'h1', nowMs: t });
    const j1 = submit(store, kinds, { kind: 'cheap-check', by: 'land-train', params: { pr: '1', head: 'a'.repeat(40), main: 'b'.repeat(40) } }, now).job;
    dispatchOnce(store, kinds, deps(now + 1));
    finish(store, j1.key, 1, { ...cheapUnmeasured(overMemory('__CHEAP_STEP__ fixed\nCHECK_BOX_MEMORY over 24 GB\n')!), rc: null, failed: true }, now + 2);
    dispatchOnce(store, kinds, deps(now + 3));
    const j2 = store.read(j1.key)!;
    expect(j2.attempt).toBe(2);
    expect(j2.params.group_size).toBe('1');
    expect(cheapScript(j2.params, { tests: [], timeoutSec: 60, perTestTimeoutSec: 60 })).toContain('"groupSize":1');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);

test('CHECKS-SIDE-BY-SIDE: how many fixed files run at a time comes from the policy and is a whole number above 0', () => {
  expect(loadPregateRatchet()!.atOnce).toBeGreaterThan(1);
  const policy = (n: unknown) => parsePregateLightPolicy(`schema: 1\nratchet: { tests: [a.test.ts], timeout_sec: ${BUDGET}, at_once: ${n} }\n`);
  expect(policy(2).ratchet!.atOnce).toBe(2);
  for (const n of [0, 1.5, '"3"']) expect(() => policy(n)).toThrow('at_once');
});
