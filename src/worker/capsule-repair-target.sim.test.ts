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
  endAfterRepair, fillRepairRuntimeArgv, loadRepairTargetPolicy, repairNote, repairPushBack, repairTargetOf, type RepairPushOps,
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
      if (args[0] === 'rev-parse') { const h = s.heads[cwd]; if (!h) throw new Error('not a checkout'); return `${h}\n`; }
      if (args[0] === 'merge-base') { if (args[3] === HEAD0 || args[3] === HEAD1) return ''; throw new Error('exit 1'); }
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
  expect(r).toEqual({ pushed: HEAD1, remoteHead: HEAD1, line: `repair pushed to ${T.branch}: aaaaaaaaaaaa → bbbbbbbbbbbb` });
  expect(g.calls).toEqual([
    '/wt.worktrees/self-1: rev-parse HEAD',
    `/wt.worktrees/self-1: merge-base --is-ancestor ${HEAD0} ${HEAD1}`,
    `/wt.worktrees/self-1: push -q origin ${HEAD1}:refs/heads/${T.branch}`,
    `/repo: ls-remote origin refs/heads/${T.branch}`,
  ]);
  const e = endAfterRepair(end('done', 'terminal worktree-completed (done)'), T, r, 'LAND-REPAIR-40568');
  expect(e.state).toBe('done');
  expect(e.reply.split('\n').at(-1)).toBe(`CHILD_RESULT LAND-REPAIR-40568 pr=40568 head=bbbbbbbbbbbb tests=gate repair pushed to ${T.branch}: aaaaaaaaaaaa → bbbbbbbbbbbb (run: terminal worktree-completed (done))`);
});

test('R3 pushed inside the run (smart-merge) · the worktree stayed clean · terminal no-changes → still done', () => {
  const g = fakeGit({ remote: HEAD1, heads: { '/wt.worktrees/self-1': HEAD0, '/wt': HEAD0 } });
  const r = repairPushBack({ target: T, checkouts: ['/wt.worktrees/self-1', '/wt'], remote: 'origin', repo: '/repo', push: true, ops: g.ops });
  expect(r).toEqual({ pushed: null, remoteHead: HEAD1, line: `repair pushed to ${T.branch}: aaaaaaaaaaaa → bbbbbbbbbbbb (pushed inside the run)` });
  expect(g.calls.some((c) => c.includes(' push '))).toBe(false);
  const e = endAfterRepair(end('done', 'terminal no-changes (done)'), T, r, 'LAND-REPAIR-40568');
  expect([e.state, e.reply.split('\n').at(-1)!.startsWith('CHILD_RESULT LAND-REPAIR-40568 pr=40568 head=bbbbbbbbbbbb ')]).toEqual(['done', true]);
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
  expect(r6.line).toBe(`repair: no commit reached ${T.branch} · push refused: ! [rejected] HEAD -> test/guardian-fuel-phase-routing (fetch first)`);
});

test('R6 real driver (graph engine): starts on the PR head · --base <PR branch> --no-open-pr · note first · pushed back · CHILD_RESULT', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'repair-sim-'));
  try {
    let remote = HEAD0;
    const pushes: string[] = []; const fetched: string[] = []; let added = '';
    let argvSeen: readonly string[] = []; let goalSeen = '';
    const host: ChildHarnessHost = {
      git: (cwd, args) => {
        if (args[0] === 'fetch') { fetched.push(args.at(-1)!); return ''; }
        if (args[0] === 'worktree' && args[1] === 'add') { added = args[5]!; mkdirSync(args[4]!, { recursive: true }); return ''; }
        if (args[0] === 'worktree' && args[1] === 'remove') { rmSync(args.at(-1)!, { recursive: true, force: true }); return ''; }
        // the live layout (12-04 gcp4): self implement parents its checkout under the harness worktree root, not next to the capsule
        if (args[0] === 'worktree' && args[1] === 'list') return `worktree ${repo}\nHEAD ${HEAD0}\n\nworktree /home/u/.elanous/worktrees/capsule-1a2b/${basename(cwd)}.worktrees/self-impl-repair-r6\nHEAD ${HEAD1}\n`;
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
      prHead: (pr) => (pr === 40568 ? { branch: T.branch, head: HEAD0, state: 'OPEN', crossRepository: false } : null),
    };
    const d = createChildHarnessFleetDriver(host, { afterDone: null });
    const policy = loadWorkerFleetPolicy().drivers['child-harness']!;
    const s = await d.spawn({ goal: 'LAND-REPAIR-40568 — repair the PR named by this cell', owner: 'sim', params: { repo, repairPr: 40568, goalId: 'LAND-REPAIR-40568' } }, policy, () => {});
    const clean = await d.cleanup!(s.ref, policy);
    const e = d.end(s.ref)!;
    expect(fetched).toEqual([`+refs/heads/${T.branch}:refs/remotes/origin/${T.branch}`]);
    expect(added).toBe(HEAD0);
    const i = argvSeen.indexOf('self');
    expect(argvSeen.slice(i, i + 6)).toEqual(['self', 'implement', '--no-open-pr', '--json', '--base', T.branch]);
    expect(goalSeen.startsWith(`This capsule repairs open PR #40568 on its own branch \`${T.branch}\`. Your worktree already starts at that PR's head (aaaaaaaaaaaa)`)).toBe(true);
    expect(goalSeen.includes('LAND-REPAIR-40568 — repair the PR named by this cell')).toBe(true);
    expect(pushes).toEqual([`self-impl-repair-r6 -q origin ${HEAD1}:refs/heads/${T.branch}`]);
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
