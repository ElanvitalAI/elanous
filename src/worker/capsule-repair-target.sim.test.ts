// CHILD-HARNESS-REPAIR-ON-PR-BRANCH sim pack (fleet 12-04 05:2x–05:4x evidence: 10/10 land-repair capsules failed — #40556 ·
// #40568 «ungrounded path … does not exist» against the default branch · a push to the PR branch left the capsule clean → no
// CHILD_RESULT). Literal expectations, fake GitHub / git devices.
//   R1 only an open same-repo PR with a plain branch and a full head is a target
//   R2 the child committed on the PR head → the capsule pushes it to the PR branch (never forced) → done + CHILD_RESULT new head
//   R3 the push happened inside the run (smart-merge pushed · the worktree stayed clean · terminal no-changes) → still done
//   R4 nothing reached the branch → never done · CHILD_RESULT pr=none · R5 a failed run is never pushed · a refused push is named
//   R6 through the REAL driver (graph engine): the capsule starts on the PR head, runs `--base <PR branch> --no-open-pr`, the goal
//      opens with the repair note, the commits go back to the PR branch, the envelope ends with the CHILD_RESULT line
//   R7 the repo policy literals · the conductor names the PR for a LAND-REPAIR- cell only
import { expect, test } from 'bun:test';
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import {
  endAfterRepair, fillRepairRuntimeArgv, loadRepairTargetPolicy, parseRepairTargetPolicy, repairNote, repairPushBack, repairPushStage, repairTargetOf, type RepairPushOps,
} from './capsule-repair-target.js';
import { createChildHarnessFleetDriver, type ChildHarnessHost } from './fleet-child-harness.js';
import { loadWorkerFleetPolicy } from './fleet.js';
import { parseFleetConductorPolicyText, repairPrOf } from '../kit/fleet-conductor/index.js';

const TREE = resolve(import.meta.dir, '..', '..');
const POLICY_PATH = join(TREE, 'graphs', 'policies', 'worker-fleet.yaml');
const HEAD0 = 'a'.repeat(40);
const HEAD1 = 'b'.repeat(40);
const T = { pr: 40568, branch: 'test/guardian-fuel-phase-routing', head: HEAD0 };
const end = (state: 'done' | 'blocked', reason: string) => ({ state, turns: 1, sessionId: 'run-1', reply: `graph ${reason}`, reason });

/** A fake remote: one branch head · checkouts with their HEADs · pushes recorded (a non-fast-forward is refused like git does). */
function fakeGit(s: { remote: string; heads: Record<string, string>; refusePush?: boolean }) {
  const calls: string[] = [];
  const ops: RepairPushOps = {
    git(cwd, args) {
      calls.push(`${cwd}: ${args.join(' ')}`);
      if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') return 'self-impl/repair-1\n';
      if (args[0] === 'rev-parse') { const h = s.heads[cwd]; if (!h) throw new Error('not a checkout'); return `${h}\n`; }
      if (args[0] === 'merge-base') { if (args[2] === args[3] || args[2] === HEAD0) return ''; throw new Error('exit 1'); }
      if (args[0] === 'push') {
        if (s.refusePush) throw new Error('! [rejected] HEAD -> test/guardian-fuel-phase-routing (fetch first)');
        s.remote = args[3]!.split(':')[0]!; return '';
      }
      if (args[0] === 'ls-remote') return `${s.remote}\trefs/heads/${T.branch}\n`;
      return '';
    },
  };
  return { ops, calls };
}

test('R1 a repair target is an open same-repo PR with a plain branch and a full head', () => {
  const view = { branch: T.branch, head: HEAD0.toUpperCase(), state: 'OPEN', crossRepository: false };
  expect(repairTargetOf(40568, view)).toEqual({ target: { pr: 40568, branch: T.branch, head: HEAD0 } });
  expect(repairTargetOf(40568, null)).toEqual({ refused: 'repair target #40568: the PR could not be read' });
  expect(repairTargetOf(40568, { ...view, state: 'MERGED' })).toEqual({ refused: 'repair target #40568 is MERGED — nothing to repair' });
  expect(repairTargetOf(40568, { ...view, crossRepository: true })).toEqual({ refused: 'repair target #40568 is from a fork — its branch cannot be pushed from here' });
  expect(repairTargetOf(40568, { ...view, branch: '--force' })).toEqual({ refused: 'repair target #40568: unsafe branch name "--force"' });
  expect(repairTargetOf(40568, { ...view, head: 'abc' })).toEqual({ refused: 'repair target #40568: head "abc" is not a full sha' });
  expect(fillRepairRuntimeArgv(['eln', 'self', 'implement', '--base', '{target_branch}'], T)).toEqual(['eln', 'self', 'implement', '--base', T.branch]);
  expect(() => fillRepairRuntimeArgv(['eln', 'self', 'implement'], T)).toThrow('repair runtime: the argv has no {target_branch} slot');
});

test('R2 the child committed on the PR head → pushed to the PR branch (no force) → done with CHILD_RESULT naming the new head', () => {
  const g = fakeGit({ remote: HEAD0, heads: { '/wt.worktrees/self-1': HEAD1, '/wt': HEAD0 } });
  const r = repairPushBack({ target: T, checkouts: ['/wt.worktrees/self-1', '/wt'], remote: 'origin', repo: '/repo', push: true, ops: g.ops });
  expect(r).toEqual({ pushed: HEAD1, remoteHead: HEAD1, reached: true, stranded: null, uncommitted: null, line: `repair pushed to ${T.branch}: aaaaaaaaaaaa → bbbbbbbbbbbb` });
  expect(g.calls).toEqual([
    '/wt.worktrees/self-1: rev-parse HEAD',
    `/wt.worktrees/self-1: merge-base --is-ancestor ${HEAD0} ${HEAD1}`,
    `/wt.worktrees/self-1: push -q origin ${HEAD1}:refs/heads/${T.branch} --force-with-lease=refs/heads/${T.branch}:${HEAD0}`,
    `/repo: ls-remote origin refs/heads/${T.branch}`,
  ]);
  const e = endAfterRepair(end('done', 'terminal worktree-completed (done)'), T, r, 'LAND-REPAIR-40568');
  expect(e.state).toBe('done');
  expect(e.reply.split('\n').at(-1)).toBe(`CHILD_RESULT LAND-REPAIR-40568 pr=40568 head=bbbbbbbbbbbb tests=gate repair pushed to ${T.branch}: aaaaaaaaaaaa → bbbbbbbbbbbb (run: terminal worktree-completed (done))`);
});

test('R3 the branch moved by a push no checkout of this capsule holds (smart-merge from elsewhere · an owner) → never done (#46595 r2 ②)', () => {
  const g = fakeGit({ remote: HEAD1, heads: { '/wt.worktrees/self-1': HEAD0, '/wt': HEAD0 } });
  const r = repairPushBack({ target: T, checkouts: ['/wt.worktrees/self-1', '/wt'], remote: 'origin', repo: '/repo', push: true, ops: g.ops });
  expect(r).toEqual({ pushed: null, remoteHead: HEAD1, reached: false, stranded: null, uncommitted: null,
    line: `repair: ${T.branch} moved aaaaaaaaaaaa → bbbbbbbbbbbb by a push this capsule did not make — not this repair` });
  expect(g.calls.some((c) => c.includes(' push '))).toBe(false);
  const e = endAfterRepair(end('done', 'terminal no-changes (done)'), T, r, 'LAND-REPAIR-40568');
  expect([e.state, e.reply.split('\n').at(-1)!.startsWith('CHILD_RESULT LAND-REPAIR-40568 pr=none ')]).toEqual(['blocked', true]);
  // a capsule checkout holding the very commit the branch now points at (pushed from it inside the run) is this repair
  const own = fakeGit({ remote: HEAD1, heads: { '/wt.worktrees/self-1': HEAD1, '/wt': HEAD0 }, refusePush: true });
  const r2 = repairPushBack({ target: T, checkouts: ['/wt.worktrees/self-1', '/wt'], remote: 'origin', repo: '/repo', push: true, ops: own.ops });
  expect([r2.reached, r2.line]).toEqual([true, `repair pushed to ${T.branch}: aaaaaaaaaaaa → bbbbbbbbbbbb (pushed inside the run)`]);
});

test('R4 nothing reached the branch → never done · R5 a failed run is never pushed · a refused push is named', () => {
  const quiet = fakeGit({ remote: HEAD0, heads: { '/wt': HEAD0 } });
  const r4 = repairPushBack({ target: T, checkouts: ['/wt'], remote: 'origin', repo: '/repo', push: true, ops: quiet.ops });
  expect(r4.line).toBe(`repair: no commit reached ${T.branch}`);
  const e4 = endAfterRepair(end('done', 'terminal no-changes (done)'), T, r4, 'LAND-REPAIR-40568');
  expect([e4.state, e4.reason, e4.reply.split('\n').at(-1)]).toEqual(['blocked', `repair: no commit reached ${T.branch} (run: terminal no-changes (done))`,
    `CHILD_RESULT LAND-REPAIR-40568 pr=none head=aaaaaaaaaaaa repair: no commit reached ${T.branch}`]);
  const failed = fakeGit({ remote: HEAD0, heads: { '/wt.worktrees/self-1': HEAD1 } });
  const r5 = repairPushBack({ target: T, checkouts: ['/wt.worktrees/self-1'], remote: 'origin', repo: '/repo', push: false, ops: failed.ops });
  expect([r5.pushed, failed.calls.some((c) => c.includes(' push '))]).toEqual([null, false]);
  expect(endAfterRepair(end('blocked', 'terminal gate-failed (failed)'), T, r5, 'X').state).toBe('blocked');
  const refused = fakeGit({ remote: HEAD0, heads: { '/wt.worktrees/self-1': HEAD1 }, refusePush: true });
  const r6 = repairPushBack({ target: T, checkouts: ['/wt.worktrees/self-1'], remote: 'origin', repo: '/repo', push: true, ops: refused.ops });
  // FLEET-BATCH-PR-REPAIR-NO-COMMIT C3: a commit that did not reach the branch is «stranded», not «no commit reached»
  expect(r6.line).toBe(`repair: stranded self-impl/repair-1 bbbbbbbbbbbb — not on ${T.branch} · push refused: ! [rejected] HEAD -> test/guardian-fuel-phase-routing (fetch first)`);
});

test('R6 real driver (graph engine): uses the merged checkout · --base <merged SHA> --no-open-pr · note first · pushed back · CHILD_RESULT', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'repair-sim-'));
  try {
    let remote = HEAD0;
    const pushes: string[] = []; const fetched: string[] = []; let added = '';
    let argvSeen: readonly string[] = []; let goalSeen = ''; let reads = 0;
    const host: ChildHarnessHost = {
      git: (cwd, args) => {
        if (args[0] === 'fetch') { fetched.push(args.at(-1)!); return ''; }
        if (args[0] === 'worktree' && args[1] === 'add') { added = args.at(-1)!; mkdirSync(args.at(-2)!, { recursive: true }); return ''; }
        if (args[0] === 'worktree' && args[1] === 'remove') { rmSync(args.at(-1)!, { recursive: true, force: true }); return ''; }
        // the live layout (12-04 gcp4): self implement parents its checkout under the harness worktree root, not next to the capsule
        if (args[0] === 'worktree' && args[1] === 'list') return `worktree ${repo}\nHEAD ${HEAD0}\n\nworktree /home/u/.elanous/worktrees/capsule-1a2b/${basename(cwd)}.worktrees/self-impl-repair-r6\nHEAD ${HEAD1}\n`;
        if (args[0] === 'rev-parse' && args[1] === '--git-common-dir') return repo;
        if (args[0] === 'rev-parse') return `${cwd.includes('.worktrees') ? HEAD1 : HEAD0}\n`;
        if (args[0] === 'merge-base') return '';
        if (args[0] === 'push') { pushes.push(`${basename(cwd)} ${args.slice(1).join(' ')}`); remote = args[3]!.split(':')[0]!; return ''; }
        if (args[0] === 'ls-remote') return `${remote}\trefs/heads/${T.branch}\n`;
        if (args[0] === 'rev-list') return '';
        if (args[0] === 'status') return '';
        return '';
      },
      start(argv, cwd) {
        argvSeen = argv;
        const goalFile = argv[argv.indexOf('--feature-file') + 1]!;
        goalSeen = readFileSync(goalFile, 'utf8');
        const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => boolean };
        child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = () => true;
        setTimeout(() => { child.stdout.emit('data', Buffer.from(`${JSON.stringify({ stage: 'worktree-completed', ok: true, runId: 'run-r6' })}\n`)); child.emit('close', 0); }, 2);
        return child as unknown as ChildProcess;
      },
      rssBytes: () => null,
      prExists: () => true,
      openDraftPr: () => { throw new Error('a repair never opens a PR'); },
      prHead: (pr) => (pr === 40568 && ++reads > 1 ? { base: HEAD0, branch: T.branch, head: HEAD0, state: 'OPEN', crossRepository: false } : null),
    };
    // Exercise the direct-push host independently of the machine running this test.
    const d = createChildHarnessFleetDriver(host, { afterDone: null, env: {} });
    const policy = loadWorkerFleetPolicy().drivers['child-harness']!;
    const s = await d.spawn({ goal: 'LAND-REPAIR-40568 — repair the PR named by this cell', owner: 'sim', params: { repo, repairPr: 40568, goalId: 'LAND-REPAIR-40568' } }, policy, () => {});
    const clean = await d.cleanup!(s.ref, policy);
    const e = d.end(s.ref)!;
    expect(fetched).toEqual([]); // Warm pinned commits need no moving-ref fetch.
    expect(added).toBe(HEAD0);
    const i = argvSeen.indexOf('self');
    expect(argvSeen.slice(i, i + 6)).toEqual(['self', 'implement', '--no-open-pr', '--json', '--base', HEAD1]);
    expect(goalSeen.startsWith(`This capsule repairs open PR #40568 on its own branch \`${T.branch}\`. Your worktree merges fresh main with that PR's head (aaaaaaaaaaaa)`)).toBe(true);
    expect(goalSeen.includes('LAND-REPAIR-40568 — repair the PR named by this cell')).toBe(true);
    expect(pushes).toEqual([`self-impl-repair-r6 -q origin ${HEAD1}:refs/heads/${T.branch} --force-with-lease=refs/heads/${T.branch}:${HEAD0}`]);
    expect(e.state).toBe('done');
    expect(e.reply.split('\n').at(-1)).toBe(`CHILD_RESULT LAND-REPAIR-40568 pr=40568 head=bbbbbbbbbbbb tests=gate repair pushed to ${T.branch}: aaaaaaaaaaaa → bbbbbbbbbbbb (run: terminal worktree-completed (done))`);
    expect(clean.removed.length).toBe(1);
    // a merged PR is refused at spawn — nothing is checked out
    await expect(d.spawn({ goal: 'g', owner: 'sim', params: { repo, repairPr: 1 } }, policy, () => {})).rejects.toThrow('repair target #1: the PR could not be read');
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

test('R7 repo policy literals · the conductor names the PR of a LAND-REPAIR- cell only', () => {
  const p = loadRepairTargetPolicy(POLICY_PATH);
  expect([p.runtime, p.remote]).toEqual(['graph-repair', 'origin']);
  expect(loadWorkerFleetPolicy().drivers['child-harness']!.runtimes['graph-repair']).toEqual(['eln', 'self', 'implement', '--no-open-pr', '--json', '--base', '{target_branch}', '--feature-file', '{goal_file}']);
  expect(repairNote(p, T).includes('commit your repair here and the')).toBe(true);
  const c = parseFleetConductorPolicyText(readFileSync(join(TREE, 'graphs', 'policies', 'fleet-conductor.yaml'), 'utf8'));
  expect([repairPrOf('LAND-REPAIR-40568', c), repairPrOf('LAND-REPAIR-x1', c), repairPrOf('MAIN-RED-42001', c), repairPrOf('DESKTOP-ELAN', c)]).toEqual([40568, null, null, null]);
});

// ── FLEET-BATCH-PR-REPAIR-NO-COMMIT (0.4.17 P0 · 12-15 02:42 batch-49319: the worktree-only completion left the repair uncommitted
// in the self-impl checkout · the push-back only looked for commits → 4 of 5 «no commit reached») ──────────────────────────────
const HEAD2 = 'c'.repeat(40);
const MSG = 'repair #40568: capsule work on test/guardian-fuel-phase-routing (from aaaaaaaaaaaa)';
/** A checkout on the PR head with uncommitted work: `status` answers dirty until `commit`, then HEAD is HEAD1. */
function dirtyGit(s: { remote: string; refusePush?: 'moved' | 'other'; prState?: string; failCommit?: boolean; startAt?: string; clean?: boolean }) {
  const calls: string[] = []; let committed = false;
  const ops: RepairPushOps = {
    git(cwd, args) {
      calls.push(`${cwd}: ${args.join(' ')}`);
      if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') return 'self-impl/this-capsule-repairs-open-pr-40568-r1\n';
      if (args[0] === 'rev-parse') return `${cwd === '/wt' ? HEAD0 : committed ? HEAD1 : s.startAt ?? HEAD0}\n`;
      if (args[0] === 'status') return cwd !== '/wt' && !committed && !s.clean ? ' M src/a.ts\nA  src/a.test.ts\n' : '';
      if (args.includes('commit')) { if (s.failCommit) throw new Error('fatal: Unable to create index.lock: File exists'); committed = true; return ''; }
      if (args[0] === 'merge-base') { if (args[2] === args[3] || args[2] === HEAD0) return ''; throw new Error('exit 1'); }
      if (args[0] === 'push') {
        if (s.refusePush === 'moved') { s.remote = HEAD2; throw new Error('! [rejected] (non-fast-forward)'); }
        if (s.refusePush === 'other') throw new Error('! [remote rejected] (pre-receive hook declined)');
        s.remote = args[3]!.split(':')[0]!; return '';
      }
      if (args[0] === 'ls-remote') return `${s.remote}\trefs/heads/${T.branch}\n`;
      return '';
    },
    ...(s.prState ? { prState: () => s.prState! } : {}),
  };
  return { ops, calls };
}
const CHECKOUTS = ['/wt.worktrees/self-impl-1', '/wt'];

test('C1 a done run whose repair is uncommitted in its self-impl checkout → committed there (capsule identity · no hooks) → pushed plain → done', () => {
  const g = dirtyGit({ remote: HEAD0, prState: 'OPEN' });
  const r = repairPushBack({ target: T, checkouts: CHECKOUTS, remote: 'origin', repo: '/repo', push: true, ops: g.ops, commitMessage: MSG });
  expect(r).toEqual({ pushed: HEAD1, remoteHead: HEAD1, reached: true, stranded: null, uncommitted: null, line: `repair pushed to ${T.branch}: aaaaaaaaaaaa → bbbbbbbbbbbb` });
  expect(g.calls.filter(c => / (add|commit|push) /.test(c) || c.endsWith(' -A'))).toEqual([
    '/wt.worktrees/self-impl-1: add -A',
    `/wt.worktrees/self-impl-1: -c user.name=elanous-capsule -c user.email=capsule@elanous.invalid commit -q --no-verify -m ${MSG}`,
    `/wt.worktrees/self-impl-1: push -q origin ${HEAD1}:refs/heads/${T.branch} --force-with-lease=refs/heads/${T.branch}:${HEAD0}`,
  ]);
  expect(g.calls.some(c => /(?:^| )--force(?: |$)/.test(c) || / push .*\+/.test(c))).toBe(false);
  expect(endAfterRepair(end('done', 'terminal worktree-completed (done)'), T, r, 'LAND-REPAIR-40568').state).toBe('done');
  // the old rule (no commit message) is the 12-15 failure: the dirty work is never seen
  const old = dirtyGit({ remote: HEAD0 });
  expect(repairPushBack({ target: T, checkouts: CHECKOUTS, remote: 'origin', repo: '/repo', push: true, ops: old.ops }).line).toBe(`repair: no commit reached ${T.branch}`);
});

test('STRANDED C3: a failed run is committed on its local branch, never pushed, and named «stranded <branch> <sha>»', () => {
  const g = dirtyGit({ remote: HEAD0 });
  const r = repairPushBack({ target: T, checkouts: CHECKOUTS, remote: 'origin', repo: '/repo', push: false, ops: g.ops, commitMessage: MSG });
  expect(r).toEqual({ pushed: null, remoteHead: HEAD0, reached: false, uncommitted: null, stranded: { branch: 'self-impl/this-capsule-repairs-open-pr-40568-r1', head: HEAD1 },
    line: `repair: stranded self-impl/this-capsule-repairs-open-pr-40568-r1 bbbbbbbbbbbb — not on ${T.branch} · the run did not end done — not pushed` });
  expect(g.calls.some(c => c.includes(' push '))).toBe(false);
  const e = endAfterRepair(end('blocked', 'terminal gate-failed (failed)'), T, r, 'LAND-REPAIR-40568');
  expect([e.state, e.reply.split('\n').at(-1)!.startsWith('CHILD_RESULT LAND-REPAIR-40568 pr=none head=aaaaaaaaaaaa repair: stranded ')]).toEqual(['blocked', true]);
});

test('STRANDED E1: the PR head moved while the capsule ran → head-moved (no force) · stranded · never done although the branch moved', () => {
  const g = dirtyGit({ remote: HEAD0, refusePush: 'moved', prState: 'OPEN' });
  const r = repairPushBack({ target: T, checkouts: CHECKOUTS, remote: 'origin', repo: '/repo', push: true, ops: g.ops, commitMessage: MSG });
  expect(r.line).toBe(`repair: stranded self-impl/this-capsule-repairs-open-pr-40568-r1 bbbbbbbbbbbb — not on ${T.branch} · head-moved aaaaaaaaaaaa → cccccccccccc (no force)`);
  expect([r.remoteHead, r.pushed]).toEqual([HEAD2, null]);
  expect(endAfterRepair(end('done', 'terminal worktree-completed (done)'), T, r, 'LAND-REPAIR-40568').state).toBe('blocked');
  const other = dirtyGit({ remote: HEAD0, refusePush: 'other', prState: 'OPEN' });
  expect(repairPushBack({ target: T, checkouts: CHECKOUTS, remote: 'origin', repo: '/repo', push: true, ops: other.ops, commitMessage: MSG }).line)
    .toEndWith('· push refused: ! [remote rejected] (pre-receive hook declined)');
});

test('STRANDED E2: the PR merged / closed while the capsule ran → nothing pushed', () => {
  for (const state of ['MERGED', 'CLOSED']) {
    const g = dirtyGit({ remote: HEAD0, prState: state });
    const r = repairPushBack({ target: T, checkouts: CHECKOUTS, remote: 'origin', repo: '/repo', push: true, ops: g.ops, commitMessage: MSG });
    expect([r.pushed, g.calls.some(c => c.includes(' push ')), r.line.endsWith(`· #40568 is ${state} — not pushed`)]).toEqual([null, false, true]);
  }
});

test('#46595 r1 core ①: a checkout already above the PR head whose dirty repair cannot be committed → nothing pushed · kept · never done', () => {
  const g = dirtyGit({ remote: HEAD0, prState: 'OPEN', failCommit: true, startAt: HEAD2 });
  const r = repairPushBack({ target: T, checkouts: CHECKOUTS, remote: 'origin', repo: '/repo', push: true, ops: g.ops, commitMessage: MSG });
  expect(g.calls.some(c => c.includes(' push '))).toBe(false);
  expect(r).toEqual({ pushed: null, remoteHead: HEAD0, reached: false, stranded: null,
    uncommitted: { branch: 'self-impl/this-capsule-repairs-open-pr-40568-r1', error: 'fatal: Unable to create index.lock: File exists' },
    line: `repair: uncommitted repair kept in self-impl/this-capsule-repairs-open-pr-40568-r1 — commit failed: fatal: Unable to create index.lock: File exists · nothing pushed to ${T.branch}` });
  expect(endAfterRepair(end('done', 'terminal worktree-completed (done)'), T, r, 'LAND-REPAIR-40568').state).toBe('blocked');
});

test('#46595 r1 core ②: no repair of this run and the owner moved the PR head → not this repair · never done', () => {
  const g = dirtyGit({ remote: HEAD2, prState: 'OPEN', clean: true });
  const r = repairPushBack({ target: T, checkouts: CHECKOUTS, remote: 'origin', repo: '/repo', push: true, ops: g.ops, commitMessage: MSG });
  expect([r.pushed, r.reached, r.line]).toEqual([null, false, `repair: ${T.branch} moved aaaaaaaaaaaa → cccccccccccc by a push this capsule did not make — not this repair`]);
  const e = endAfterRepair(end('done', 'terminal worktree-completed (done)'), T, r, 'LAND-REPAIR-40568');
  expect([e.state, e.reply.split('\n').at(-1)!.startsWith('CHILD_RESULT LAND-REPAIR-40568 pr=none ')]).toEqual(['blocked', true]);
});

test('TRAIN-MANAGER-REVIEW-FAIL-REPAIR-LEVER ①: a gate-failed run pushes its committed repair to the PR branch (policy push_on_terminal) · tests=red', () => {
  const policy = loadRepairTargetPolicy(POLICY_PATH);
  expect(policy.pushOnTerminal).toEqual(['gate-failed']);
  expect(repairPushStage(end('blocked', 'terminal gate-failed (failed)'), policy)).toBe('gate-failed');
  expect(repairPushStage(end('done', 'terminal worktree-completed (done)'), policy)).toBe('done');
  for (const reason of ['terminal aborted (failed)', 'goal timeout: wallclock-cap: 90 min', 'stopped']) expect(repairPushStage(end('blocked', reason), policy)).toBeNull();
  expect(repairPushStage(end('blocked', 'terminal gate-failed (failed)'), { pushOnTerminal: [] })).toBeNull(); // the old rule
  const g = fakeGit({ remote: HEAD0, heads: { '/wt.worktrees/self-1': HEAD1 } });
  const r = repairPushBack({ target: T, checkouts: ['/wt.worktrees/self-1'], remote: 'origin', repo: '/repo', push: repairPushStage(end('blocked', 'terminal gate-failed (failed)'), policy) !== null, ops: g.ops });
  expect([r.reached, r.stranded, g.calls.filter((c) => c.includes(' push '))]).toEqual([true, null, [`/wt.worktrees/self-1: push -q origin ${HEAD1}:refs/heads/${T.branch} --force-with-lease=refs/heads/${T.branch}:${HEAD0}`]]);
  const e = endAfterRepair(end('blocked', 'terminal gate-failed (failed)'), T, r, 'LAND-REPAIR-40568');
  expect([e.state, e.reply.split('\n').at(-1)!.startsWith('CHILD_RESULT LAND-REPAIR-40568 pr=40568 head=bbbbbbbbbbbb tests=red ')]).toEqual(['done', true]);
  expect(parseRepairTargetPolicy({ runtime: 'r', remote: 'o', note: 'n', commit_message: 'm', push_on_terminal: ['Bad Stage'] }).errors[0]).toContain('push_on_terminal');
});

test('#47545 r1 edge: only the graph engine\'s own failed terminal pushes — a stop or a reason merely naming it never does', () => {
  const policy = loadRepairTargetPolicy(POLICY_PATH);
  expect(repairPushStage({ state: 'blocked', reason: 'terminal gate-failed (failed)' }, policy)).toBe('gate-failed');
  for (const reason of ['stopped: terminal gate-failed (failed)', 'terminal gate-failed (failed) · extra', 'graph run printed no terminal (exit 1) after terminal gate-failed (failed)', 'terminal gate-failed (done)'])
    expect(repairPushStage({ state: 'blocked', reason }, policy)).toBeNull();
  expect(repairPushStage({ state: 'failed' as never, reason: 'terminal gate-failed (failed)' }, policy)).toBeNull();
});

test('#47545: the push carries the auto-repair mark — one empty commit (trailer ⊕ Repair-Of) on top of the repair, then pushed', () => {
  const calls: string[] = []; let marked = false; let remote = HEAD0;
  const ops: RepairPushOps = {
    git(cwd, args) {
      calls.push(`${cwd}: ${args.join(' ')}`);
      if (args[0] === 'rev-parse') return `${cwd === '/wt' ? HEAD0 : marked ? HEAD2 : HEAD1}\n`;
      if (args.includes('commit')) { marked = true; return ''; }
      if (args[0] === 'merge-base') return '';
      if (args[0] === 'push') { remote = args[3]!.split(':')[0]!; return ''; }
      if (args[0] === 'ls-remote') return `${remote}\trefs/heads/${T.branch}\n`;
      return '';
    },
  };
  const r = repairPushBack({ target: T, checkouts: ['/wt.worktrees/self-1'], remote: 'origin', repo: '/repo', push: true, ops, mark: { trailer: 'Land-Repair', value: 'rro', subject: 'repair #40568: mark' } });
  expect(calls.find((c) => c.includes(' commit '))).toBe(`/wt.worktrees/self-1: -c user.name=elanous-capsule -c user.email=capsule@elanous.invalid commit -q --no-verify --allow-empty -m repair #40568: mark\n\nLand-Repair: rro\nRepair-Of: ${HEAD0}`);
  expect([r.pushed, r.reached]).toEqual([HEAD2, true]);
  // the mark policy unreadable → the driver asks no push and names why
  const quiet = repairPushBack({ target: T, checkouts: ['/wt.worktrees/self-1'], remote: 'origin', repo: '/repo', push: false, ops: fakeGit({ remote: HEAD0, heads: { '/wt.worktrees/self-1': HEAD1 } }).ops, noPushWhy: 'mark unreadable — not pushed (fail closed)' });
  expect(quiet.line).toEndWith('· mark unreadable — not pushed (fail closed)');
});
