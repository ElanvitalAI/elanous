// CUT-TESTS-RUN-AFTER-LANDING — Post-landing wide check consumer closes landed PRs, opens board items on omitted failures, and schedules 24h overdue jobs
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { cheapResult, cheapScript, dropWideChecks, noteWideCheck, wideCheckDue, wideCheckRecords } from '../../../kit/gate-desk/cheap-check.js';
import { liveDeskStore, liveDispatch, loadJobKinds } from '../../../kit/gate-desk/live.js';
import type { Job } from '../../../kit/gate-desk/index.js';
import {
  consumeWideCheckAfterMain,
  consumeWideCheckJobResult,
  isPrLandedInMain,
  scheduleOverdueWideChecks,
  type WideCheckPorts,
} from '../../../kit/gate-desk/wide-check.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function initGitRepo(repo: string): (args: string[]) => string {
  mkdirSync(repo, { recursive: true });
  const git = (args: string[]) => {
    const r = Bun.spawnSync(['git', ...args], { cwd: repo });
    if (r.exitCode !== 0) throw Error(`git ${args.join(' ')} failed: ${r.stderr.toString()}`);
    return r.stdout.toString().trim();
  };
  git(['init', '-qb', 'main']);
  git(['config', 'user.email', 'sim@example.invalid']);
  git(['config', 'user.name', 'SimKit']);
  git(['commit', '--allow-empty', '-qm', 'init main']);
  return git;
}

function makeFakePorts(repo: string, stateRoot: string) {
  const comments: Array<{ pr: number; body: string }> = [];
  const openedCells: Array<{ id: string; pr: number; head: string; failingFiles: readonly string[]; checkedMain: string }> = [];
  const ports: WideCheckPorts = {
    isPrInMain: (pr, head, checkedMain) => isPrLandedInMain(repo, pr, head, checkedMain, stateRoot),
    commentPr: (pr, body) => {
      comments.push({ pr, body });
      return true;
    },
    openBoardCell: input => {
      if (openedCells.some(c => c.id === input.id)) return { ok: true, id: input.id };
      openedCells.push(input);
      return { ok: true, id: input.id };
    },
  };
  return { ports, comments, openedCells };
}

const prScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CUT-TESTS-RUN-AFTER-LANDING',
    title: 'Post-landing wide check consumer closes landed PRs, opens board items on omitted failures, and schedules 24h overdue jobs',
    async run(ctx) {
      const fail = (reason: string, data: unknown) => simWorldFailure(reason, JSON.stringify(data));
      const kinds = loadJobKinds();
      const baseNow = Date.parse('2026-12-25T00:00:00.000Z');

      // 1. C1-green: Landed cut PR closes as verified with PR comment after full green main check; unlanded PR stays open.
      {
        const root = join(ctx.universeRoot, 'green-path');
        const repo = join(root, 'repo');
        const git = initGitRepo(repo);
        const baseMain = git(['rev-parse', 'HEAD']);
        git(['commit', '--allow-empty', '-qm', 'land cut PR (#101)']);
        const checkedMain = git(['rev-parse', 'HEAD']);
        const store = liveDeskStore(root);
        const { ports, comments, openedCells } = makeFakePorts(repo, root);

        const head101 = '1'.repeat(40);
        const head102 = '2'.repeat(40);
        noteWideCheck(
          store,
          root,
          { params: { pr: '101', head: head101, main: baseMain } } as unknown as Job,
          { selection: { tests: 300, of: 320, cut: true, omitted: ['src/far-a.test.ts', 'src/far-b.test.ts'] } },
          baseNow,
        );
        noteWideCheck(
          store,
          root,
          { params: { pr: '102', head: head102, main: baseMain } } as unknown as Job,
          { selection: { tests: 300, of: 310, cut: true, omitted: ['src/far-c.test.ts'] } },
          baseNow,
        );

        const res = await consumeWideCheckAfterMain({
          stateRoot: root,
          store,
          kinds,
          checkedMain,
          run: { rc: 0, out: 'all 320 tests passed' },
          now: baseNow + 60_000,
          ports,
        });
        ctx.recorder.event('c1.green', { ...res });

        if (!res.ok || res.closed.length !== 1 || res.closed[0]!.pr !== 101 || res.closed[0]!.status !== 'verified') {
          return fail('expected PR #101 to close as verified', res);
        }
        const recs = wideCheckRecords(root);
        if (!recs.ok) return fail('wideCheckRecords failed', recs);
        const row101 = recs.rows.find(r => r.pr === 101);
        const row102 = recs.rows.find(r => r.pr === 102);
        if (row101?.status !== 'verified' || row101.checkedMain !== checkedMain || !row101.prCommented) {
          return fail('PR #101 record not closed as verified with PR comment', row101);
        }
        if (row102?.status && row102.status !== 'due') {
          return fail('unlanded PR #102 should stay due', row102);
        }
        if (comments.length !== 1 || comments[0]!.pr !== 101 || openedCells.length !== 0) {
          return fail('unexpected PR comments or board cells on green path', { comments, openedCells });
        }

        // Repeated run must be idempotent
        const repeat = await consumeWideCheckAfterMain({
          stateRoot: root,
          store,
          kinds,
          checkedMain,
          run: { rc: 0, out: 'all 320 tests passed' },
          now: baseNow + 120_000,
          ports,
        });
        if (repeat.closed.length !== 0 || comments.length !== 1) {
          return fail('repeat consumeWideCheckAfterMain should not re-close or re-comment PR #101', { repeat, comments });
        }
      }

      // 2. C1-red-omitted: Failing omitted test closes record as red with failingFiles AND opens board item identifying PR number;
      //    failing non-omitted test closes as red without opening board item.
      {
        const root = join(ctx.universeRoot, 'red-path');
        const repo = join(root, 'repo');
        const git = initGitRepo(repo);
        const baseMain = git(['rev-parse', 'HEAD']);
        git(['commit', '--allow-empty', '-qm', 'land cut PR (#201)']);
        git(['commit', '--allow-empty', '-qm', 'land cut PR (#202)']);
        const checkedMain = git(['rev-parse', 'HEAD']);
        const store = liveDeskStore(root);
        const { ports, comments, openedCells } = makeFakePorts(repo, root);

        noteWideCheck(
          store,
          root,
          { params: { pr: '201', head: '3'.repeat(40), main: baseMain } } as unknown as Job,
          { selection: { tests: 300, of: 305, cut: true, omitted: ['src/omitted-fail.test.ts', 'src/omitted-ok.test.ts'] } },
          baseNow,
        );
        noteWideCheck(
          store,
          root,
          { params: { pr: '202', head: '4'.repeat(40), main: baseMain } } as unknown as Job,
          { selection: { tests: 300, of: 305, cut: true, omitted: ['src/other-omitted.test.ts'] } },
          baseNow,
        );

        const res = await consumeWideCheckAfterMain({
          stateRoot: root,
          store,
          kinds,
          checkedMain,
          run: { rc: 1, out: 'FAIL src/omitted-fail.test.ts\n1 fail', failingFiles: ['src/omitted-fail.test.ts'] },
          now: baseNow + 60_000,
          ports,
        });
        ctx.recorder.event('c1.red', { ...res });

        if (!res.ok || res.boardOpened.length !== 1 || res.boardOpened[0] !== 'WIDE-CHECK-RED-201') {
          return fail('expected exactly one board cell WIDE-CHECK-RED-201', res);
        }
        if (openedCells.length !== 1 || openedCells[0]!.pr !== 201 || !openedCells[0]!.failingFiles.includes('src/omitted-fail.test.ts')) {
          return fail('board cell missing PR #201 or failing omitted filename', openedCells);
        }
        const recs = wideCheckRecords(root);
        if (!recs.ok) return fail('wideCheckRecords failed', recs);
        const row201 = recs.rows.find(r => r.pr === 201);
        const row202 = recs.rows.find(r => r.pr === 202);
        if (row201?.status !== 'red' || row201.boardCellId !== 'WIDE-CHECK-RED-201' || !row201.failingFiles?.includes('src/omitted-fail.test.ts')) {
          return fail('PR #201 record not closed as red with boardCellId', row201);
        }
        if (row202?.status !== 'red' || row202.boardCellId !== undefined || (row202.omittedFailingFiles?.length ?? 0) !== 0) {
          return fail('PR #202 (non-omitted failure) should close red without opening a board cell', row202);
        }
        if (comments.filter(c => c.pr === 201).length !== 1 || comments.filter(c => c.pr === 202).length !== 1) {
          return fail('expected PR comments on both red PRs', comments);
        }
      }

      // 3. C1-overdue-24h: Uncovered record after 24h produces exactly one low-priority wide-check job scoped to its PR,
      //    and completing that job closes the record.
      {
        const root = join(ctx.universeRoot, 'overdue-path');
        const repo = join(root, 'repo');
        const git = initGitRepo(repo);
        const baseMain = git(['rev-parse', 'HEAD']);
        const store = liveDeskStore(root);
        const { ports, comments } = makeFakePorts(repo, root);
        const head301 = '5'.repeat(40);

        noteWideCheck(
          store,
          root,
          { params: { pr: '301', head: head301, main: baseMain } } as unknown as Job,
          { selection: { tests: 300, of: 302, cut: true, omitted: ['src/late-1.test.ts'] } },
          baseNow,
        );

        const overdueMs = (kinds.kinds.get('wide-check')?.overdueMin ?? 0) * 60_000;
        if (overdueMs !== 24 * 3_600_000) {
          return fail('wide-check overdueMin must be 1440 (24h)', { overdueMs });
        }

        const before24h = scheduleOverdueWideChecks(root, store, kinds, baseNow + overdueMs - 60_000);
        if (!before24h.ok || before24h.submitted.length !== 0) {
          return fail('expected 0 wide-check jobs before 24h', before24h);
        }

        const after24h = scheduleOverdueWideChecks(root, store, kinds, baseNow + overdueMs + 60_000);
        ctx.recorder.event('c1.overdue', after24h);
        if (!after24h.ok || after24h.submitted.length !== 1 || after24h.submitted[0]!.pr !== 301) {
          return fail('expected exactly 1 wide-check job after 24h for PR #301', after24h);
        }

        const job = store.read(after24h.submitted[0]!.key);
        const wideKind = kinds.kinds.get('wide-check');
        if (!job || job.kind !== 'wide-check' || job.params.pr !== '301' || job.params.head !== head301 || job.params.only !== 'wide src/late-1.test.ts') {
          return fail('wide-check job params mismatch', job);
        }
        if (!wideKind || wideKind.priority !== 5 || wideKind.rosterPriority) {
          return fail('wide-check job kind must be low-priority (priority 5, rosterPriority falsy)', wideKind);
        }

        // Repeat must not submit a second job
        const repeat = scheduleOverdueWideChecks(root, store, kinds, baseNow + overdueMs + 120_000);
        if (!repeat.ok || repeat.submitted.length !== 0) {
          return fail('expected 0 duplicate wide-check jobs on repeat call', repeat);
        }

        // Completing the wide-check job closes the record as verified
        await consumeWideCheckJobResult({
          stateRoot: root,
          store,
          job: { ...job, status: 'done', result: { rc: 0, outTail: '' } },
          receipt: { verdict: 'GREEN', failures: [] },
          now: baseNow + overdueMs + 180_000,
          ports,
        });
        const dueAfter = wideCheckDue(root);
        const recs = wideCheckRecords(root);
        const row301 = recs.ok ? recs.rows.find(r => r.pr === 301) : undefined;
        if (dueAfter.length !== 0 || row301?.status !== 'verified' || !row301.prCommented || comments.length !== 1) {
          return fail('wide-check job completion did not close PR #301 as verified', { dueAfter, row301, comments });
        }
      }

      // 4. E1: Unmeasured main check and unreadable git SHA must not close open records.
      {
        const root = join(ctx.universeRoot, 'edge-unmeasured');
        const repo = join(root, 'repo');
        const git = initGitRepo(repo);
        const baseMain = git(['rev-parse', 'HEAD']);
        const store = liveDeskStore(root);
        const { ports } = makeFakePorts(repo, root);

        noteWideCheck(
          store,
          root,
          { params: { pr: '401', head: '6'.repeat(40), main: baseMain } } as unknown as Job,
          { selection: { tests: 300, of: 301, cut: true, omitted: ['src/edge.test.ts'] } },
          baseNow,
        );

        const unmeasured = await consumeWideCheckAfterMain({
          stateRoot: root,
          store,
          kinds,
          checkedMain: baseMain,
          run: { rc: 2, out: 'RATCHET_INCOMPLETE' },
          now: baseNow + 10_000,
          ports,
        });
        const badSha = await consumeWideCheckAfterMain({
          stateRoot: root,
          store,
          kinds,
          checkedMain: 'not-a-sha',
          run: { rc: 0, out: '' },
          now: baseNow + 20_000,
          ports,
        });
        ctx.recorder.event('e1.edges', { unmeasured, badSha });

        if (unmeasured.skipped !== 'unmeasured' || badSha.ok !== false || wideCheckDue(root).length !== 1) {
          return fail('unmeasured run or invalid SHA should not close open record', { unmeasured, badSha, due: wideCheckDue(root) });
        }
      }

      return { ok: true, summary: 'CUT-TESTS-RUN-AFTER-LANDING: green closes PR verified, omitted failure opens PR board item, 24h overdue submits one low-priority wide-check job, unmeasured/unreadable stays open.' };
    },
  },
];

const firstScenarios: readonly SimWorldScenario[] = [{
  id: 'CUT-TESTS-RUN-AFTER-LANDING', title: 'Record omitted tests for the nightly run of main',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'repo'), state = join(ctx.universeRoot, 'state');
    mkdirSync(repo, { recursive: true });
    const git = (...args: string[]) => { const r = Bun.spawnSync(['git', ...args], { cwd: repo }); if (r.exitCode) throw Error(r.stderr.toString()); return r.stdout.toString().trim(); };
    const put = (p: string, s: string) => writeFileSync(join(repo, p), s);
    git('init', '-qb', 'main'); git('config', 'user.name', 'Sim'); git('config', 'user.email', 'sim@example.invalid');
    mkdirSync(join(repo, 'scripts')); put('scripts/ci-isolation-hardcode-gate.ts', "console.log('[isolation-gate] PASS');\n");
    put('hub.ts', 'export const n = 1;\n');
    for (let i = 0; i < 9; i++) put(`t${i}.test.ts`, `import {test} from 'bun:test'; import {n} from './hub'; test('t', () => { Bun.sleepSync(200); if (!n) throw Error(); });\n`);
    git('add', '.'); git('commit', '-qm', 'main'); const main = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', main);
    put('hub.ts', 'export const n = 2;\n'); git('add', '.'); git('commit', '-qm', 'change'); const head = git('rev-parse', 'HEAD');
    const result = Bun.spawnSync(['bun', '-e', cheapScript({ head, main }, { tests: [], timeoutSec: 60, perTestTimeoutSec: 60, affectedBudgetSec: 1 })], { cwd: repo });
    if (result.exitCode !== 0) return simWorldFailure(`check failed: ${result.stdout.toString()} ${result.stderr.toString()}`);
    const job = { params: { pr: '7', head, main } } as unknown as Job;
    const receipt = (cheapResult(job, result.exitCode, result.stdout.toString(), result.stderr.toString()) as { receipt?: Record<string, unknown> }).receipt;
    noteWideCheck(liveDeskStore(state), state, job, receipt, 0);
    const rows = wideCheckDue(state);
    ctx.recorder.event('wide-check-record', { rows });
    if (rows.length !== 1 || JSON.stringify(rows[0]?.omitted) !== JSON.stringify(['t8.test.ts'])) return simWorldFailure(`Expected the omitted test t8.test.ts in one due record; got ${JSON.stringify(rows)}`);
    // No row gets a check of its own any more, however long it waits: the nightly run of main measures what was left out.
    const overdueHead = 'e'.repeat(40);
    noteWideCheck(liveDeskStore(state), state, { params: { pr: '8', head: overdueHead, main } }, { selection: { tests: 1, of: 2, cut: true, omitted: ['t8.test.ts'] } }, 0);
    liveDispatch(state, 2 * 86_400_000, { room: () => [], launch: () => null });
    const asked = liveDeskStore(state).list(); if (asked.length) return simWorldFailure(`A row asked for a check of its own: ${JSON.stringify(asked)}`);
    return { ok: true };
  },
}];

// Partial evidence: preserve the names omitted by a reduced cheap check for the nightly run of main.

const otherScenarios: readonly SimWorldScenario[] = [{
  id: 'CUT-TESTS-RUN-AFTER-LANDING', title: 'Preserve omitted test files for post-landing verification',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'repo'), state = join(ctx.universeRoot, 'state');
    mkdirSync(join(repo, 'scripts'), { recursive: true });
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const put = (path: string, text: string) => writeFileSync(join(repo, path), text);
    git('init', '-qb', 'main'); git('config', 'user.name', 'Sim'); git('config', 'user.email', 'sim@example.invalid');
    put('hub.ts', 'export const hub = 1;\n');
    put('hub.test.ts', "import {test} from 'bun:test'; test('fixed', () => Bun.sleepSync(50));\n");
    put('omitted.test.ts', "import {test} from 'bun:test'; import {hub} from './hub'; test('omitted', () => { if (!hub) throw Error('bad'); });\n");
    put('scripts/ci-isolation-hardcode-gate.ts', "console.log('[isolation-gate] PASS');\n");
    git('add', '.'); git('commit', '-qm', 'main'); const main = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', main);
    git('checkout', '-qb', 'first'); put('hub.ts', 'export const hub = 2;\n'); git('add', '.'); git('commit', '-qm', 'change'); const head = git('rev-parse', 'HEAD');
    const job = { params: { pr: '71', head, main } };
    const r = spawnSync('bun', ['-e', cheapScript(job.params, { tests: [], timeoutSec: 60, perTestTimeoutSec: 60, affectedBudgetSec: 0 })], { cwd: repo, encoding: 'utf8' });
    const outcome = cheapResult(job as any, r.status ?? -1, r.stdout, r.stderr);
    const receipt = (outcome as { receipt?: Record<string, unknown> }).receipt;
    noteWideCheck(liveDeskStore(state), state, job as any, receipt, 0);
    noteWideCheck(liveDeskStore(state), state, job as any, receipt, 1);
    const rows = wideCheckDue(state);
    ctx.recorder.event('cut.receipt', { selection: receipt?.selection, rows: rows.length });
    const selection = receipt?.selection as { tests?: number; of?: number; cut?: boolean; late?: string[] } | undefined;
    if (r.status !== 0 || selection?.tests !== 1 || selection.of !== 2 || selection.cut !== true || JSON.stringify(selection.late) !== '["omitted.test.ts"]')
      return simWorldFailure(`expected the omitted test in the real receipt; observed ${JSON.stringify(receipt)} ${r.stderr}`);
    if (rows.length !== 1 || rows[0]?.pr !== 71 || rows[0]?.head !== head || JSON.stringify(rows[0]?.late) !== '["omitted.test.ts"]')
      return simWorldFailure(`expected one PR-head row naming omitted.test.ts; observed ${JSON.stringify(rows)}`);
    if (readFileSync(join(state, 'gate-desk/wide-check-due.jsonl'), 'utf8').trim().split('\n').length !== 1)
      return simWorldFailure('expected exactly one persisted row after a repeated receipt');
    // The nightly run of a main that holds the PR answers its row, one of another main does not.
    dropWideChecks(liveDeskStore(state), state, new Set([70]), new Set()); if (wideCheckDue(state).length !== 1) return simWorldFailure('a run of a main without the PR closed its row');
    dropWideChecks(liveDeskStore(state), state, new Set([70, 71]), new Set()); if (wideCheckDue(state).length) return simWorldFailure('the nightly run left the row open');
    return { ok: true };
  },
}];

export const simWorldScenarios: readonly SimWorldScenario[] = [{ ...firstScenarios[0]!, async run(ctx) {
  const pr = await prScenarios[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'pr-wide') });
  if (!pr.ok) return pr;
  const first = await firstScenarios[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'pr') });
  if (!first.ok) return first;
  return otherScenarios[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'main') });
} }];
