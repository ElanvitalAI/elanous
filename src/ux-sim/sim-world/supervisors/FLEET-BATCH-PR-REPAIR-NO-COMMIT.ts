import { loadElanWorkdirPolicy, resolveElanWorkdirContract } from '../../../worker/workdir-contract.js';
import { repairPushStage } from '../../../worker/capsule-repair-target.js';
// FLEET-BATCH-PR-REPAIR-NO-COMMIT (0.4.17 P0 · OP decision 03:1x · night shepherd 03:05: minim5 batch-49319 · 4 of 5 «no commit reached»).
// 12-15 02:42: five PR-repair goals (pr fields) ran as capsules. run-4625c7ec (REPAIR-45910-CORE) walked implement → gate → review
// (agy ACP cancelled at 44 s · 0 chars · unobserved) → main-sync, which answered «worktree-completed» — si-pipeline had no main-sync
// edge for it, so the walk failed, and the worktree-only completion had left the repair UNCOMMITTED in the self-implement checkout
// (minim5 `self-impl/this-capsule-repairs-open-pr-45910-…` at the PR head 9bf2c1e9 · 3 files modified · 4 added). The capsule's
// push-back only looked for commits → «no commit reached» · the work stayed behind on an orphan branch.
// The scene replays that shape with REAL git (a bare remote · the repo · PR branches) through the REAL child-harness driver
// (createChildHarnessFleetDriver · capsuleCheckouts · repairPushBack · endAfterRepair · cleanup) and the REAL si-pipeline graph:
//   C2 / U1  the walk «review → main-sync → worktree-completed» ends on the graph's done terminal (no failed walk).
//   C1 / U1  five PRs (the batch's 45814 · 45857 · 45910 · 45934 · 45959): the child leaves the repair uncommitted in its own
//            self-impl checkout → the capsule commits it there and pushes it to the PR branch (plain push · mark → repair → PR head) →
//            done · CHILD_RESULT pr=<n> · 0 «no commit reached».
//   C3       an aborted run is never pushed · its work becomes a commit on its local branch · «stranded <branch> <sha>».
//   E1       the PR head moved while the capsule ran → no force: the remote keeps the owner's commit · «head-moved … · stranded».
//   E2       the PR merged while the capsule ran → nothing pushed.
//   E3       a goal without a pr field runs today's runtime (`--open-pr` · base = the default branch) and pushes no PR branch.
//   r1 ①     (#46595 r1) a checkout already above the PR head whose dirty repair cannot be committed (index locked) → nothing pushed ·
//            the dirty repair stays in the checkout · «uncommitted repair kept … commit failed».
//   r1 ②     (#46595 r1) no repair of this run and the owner moved the PR head → «not this repair» · never done · no CHILD_RESULT pr ·
//            (r2) the same with the owner's commit fetched into this repo (present here · above the PR head) → still not done.
import { execFileSync } from 'node:child_process';
import type { RepairRecovery } from '../../../worker/repair-recovery.js';
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createChildHarnessFleetDriver, realChildHarnessHost, type ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import { driveSiPipeline } from '../../../self-implement/stages/si-engine.js';
import type { SimWorldScenario } from '../types.js';

const REPLAY = [45814, 45857, 45910, 45934, 45959] as const;
type FinishedChild = (checkout: string, base: string) => Promise<{ stage: string; ok: boolean }>;
type LiveChild = { start: ChildHarnessHost['start'] };
type Mode = FinishedChild | LiveChild | 'detached-failed' | 'push-refused' | 'repair' | 'failed' | 'moved' | 'merged' | 'commit-fails' | 'foreign-move' | 'foreign-fetched';
const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, GIT_AUTHOR_NAME: 'sim', GIT_AUTHOR_EMAIL: 'sim@example.invalid', GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 'sim@example.invalid' } }).trim();

/** C2: the real si-pipeline walk of run-4625c7ec's shape (review lands → main-sync answers worktree-completed). */
export async function walkWorktreeOnly(root: string): Promise<{ status: string; path: string[]; stage: string | null; lastStepOk: boolean | null }> {
  const stateRoot = join(root, 'graph-state');
  mkdirSync(stateRoot, { recursive: true });
  const land = { ok: true, stage: 'worktree-completed', detail: 'worktree-only completion: PR creation skipped' } as never;
  const r = await driveSiPipeline({
    runId: 'run-4625c7ec-replay', graphStateRoot: stateRoot, hasMainSync: () => true,
    reworkStep: async () => 'implement', implementStep: async () => 'gate', gateStep: async () => 'review', reviewStep: async () => 'land',
    enterLandPhase: () => ({ mainSyncStep: async () => 'worktree-completed', regateStep: async () => 'open-pr', openPrStep: async () => 'pr-opened', mergeStep: async () => 'merged', getLandResult: () => land }),
    getIterationResult: () => undefined,
  });
  const dir = join(stateRoot, 'graph-runs', 'si-pipeline');
  const run = JSON.parse(readFileSync(join(dir, `${r.graphRunId}.json`), 'utf8')) as { status: string; path: string[] };
  // the step before the terminal (the walk names it) ends ok itself — a not-ok end carries a failure diagnostic into the run even
  // when an edge exists
  const step = run.path.at(-2);
  const ends = readFileSync(join(dir, `${r.graphRunId}.events.jsonl`), 'utf8').split('\n').flatMap(l => { try { return l ? [JSON.parse(l) as { type?: string; source?: { nodeId?: string }; data?: { ok?: boolean } }] : []; } catch { return []; } })
    .filter(e => e.type === 'node-end' && !!step && e.source?.nodeId === step);
  return { status: run.status, path: run.path, stage: (r as { stage?: string }).stage ?? null, lastStepOk: ends.length ? ends.at(-1)!.data?.ok === true : null };
}

export interface RepairWorld {
  readonly states: Map<number, string>;
  readonly starts: number;
  readonly heads: Map<number, string>;
  spawn(pr: number | null, mode: Mode, recovery?: RepairRecovery): Promise<{ state: string; reason: string; last: string; argv: readonly string[] }>;
  refusedTip(): string;
  gateEnv(): Readonly<Record<string, string>>;
  remoteHead(pr: number): string;
  parentOf(sha: string): string;
  has(sha: string, path: string): boolean;
  branchHead(name: string): string | null;
  /** The self-impl checkout the fake child made for PR n (still on disk) · null = none. */
  checkout(n: number): string | null;
}

/** A bare remote · the repo the capsules branch from · one PR branch per number · a fake `eln self implement` child that leaves the
 *  repair uncommitted in its own self-impl checkout (the 12-15 shape) and prints the run's end JSON. */
export function repairWorld(root: string, prs: readonly number[], brainEnv?: Record<string, string>, gitEnv?: Record<string, string>): RepairWorld {
  const remote = join(root, 'remote.git'); const repo = join(root, 'repo'); const owner = join(root, 'owner');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
  execFileSync('git', ['clone', '-q', remote, repo], { stdio: 'ignore' });
  for (const n of prs) {
    writeFileSync(join(repo, `pr-${n}.test.ts`), 'test("adjacent", () => {});');
    writeFileSync(join(repo, `consumer-${n}.test.ts`), `import './pr-${n}.js'; test("imports", () => {});`);
  }
  writeFileSync(join(repo, 'other.test.ts'), 'throw Error("unrelated test ran")');
  writeFileSync(join(repo, 'base.txt'), 'base\n');
  // Mirror the real checkout's runtime exclusions so the child does not commit its own logs or heartbeat.
  writeFileSync(join(repo, '.gitignore'), '.elanous/\n.elanous-test/\nlog/\n.elanous-child-liveness.hb\n');
  // HAND-PR-CHANGED-TSC-RED (#48306): a capsule push runs the repo's changed-TypeScript gate in a pre-push hook. The fixture repo
  // carries a passing stand-in for that gate so the repair push is judged like the real repo's (a repo without it refuses TS pushes).
  mkdirSync(join(repo, 'scripts'), { recursive: true });
  writeFileSync(join(repo, 'scripts', 'ci-typecheck-changed.ts'), 'process.exit(0);\n');
  git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'base'); git(repo, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  const heads = new Map<number, string>();
  for (const n of prs) {
    git(repo, 'checkout', '-q', '-B', `OP/sim-pr-${n}`, 'origin/main');
    writeFileSync(join(repo, `pr-${n}.ts`), `export const pr${n} = 1;\n`);
    git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', `pr ${n}`); git(repo, 'push', '-q', 'origin', `HEAD:refs/heads/OP/sim-pr-${n}`);
    heads.set(n, git(repo, 'rev-parse', 'HEAD'));
  }
  git(repo, 'checkout', '-q', '--detach', 'origin/main');
  execFileSync('git', ['clone', '-q', remote, owner], { stdio: 'ignore' });
  const remoteHead = (n: number) => git(repo, 'ls-remote', 'origin', `refs/heads/OP/sim-pr-${n}`).split(/\s+/)[0] ?? '';
  const base = git(repo, 'rev-parse', 'origin/main');
  let gateEnv: Readonly<Record<string, string>> = {};
  const states = new Map<number, string>();
  let starts = 0;
  let mode: Mode = 'repair'; let argvSeen: readonly string[] = [];
  let refused = '';
  const workers = new Map([['hand-source', repo]]);
  const host: ChildHarnessHost = {
    git(cwd, args, timeoutMs) {
      if (mode === 'push-refused' && args.includes('push')) {
        refused = git(cwd, 'rev-parse', 'HEAD');
        throw new Error('simulated refusal');
      }
      if (gitEnv) return execFileSync('git', ['-C', cwd, ...(args[0] === 'worktree' && args[1] === 'add' ? ['-c', 'checkout.workers=8'] : []), ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024, timeout: timeoutMs, env: { ...process.env, ...gitEnv } });
      return realChildHarnessHost.git(cwd, args, timeoutMs);
    },
    rssBytes: () => null,
    prExists: () => true,
    openDraftPr: () => { throw new Error('a repair never opens a PR'); },
    prHead: (n) => (heads.has(n) ? { base, branch: `OP/sim-pr-${n}`, head: remoteHead(n), state: states.get(n) ?? 'OPEN', crossRepository: false } : null),
    start(argv, cwd, env) {
      gateEnv = env;
      starts++;
      argvSeen = argv;
      if (typeof mode === 'object') return mode.start(argv, cwd, env);
      const b = argv.indexOf('--base'); const base = b >= 0 ? argv[b + 1]! : '';
      const pr = Number(env.ELANOUS_REPAIR_PR ?? 0);
      const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => boolean; pid: number };
      child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = () => true; child.pid = 0;
      setTimeout(() => {
        let stage = 'worktree-completed'; let ok = true;
        if (pr && (mode === 'foreign-move' || mode === 'foreign-fetched')) {
          // #46595 r1 core ②: the child leaves no repair at all · the owner pushes the PR branch meanwhile (from elsewhere)
          git(owner, 'fetch', '-q', 'origin'); git(owner, 'checkout', '-q', '-B', `OP/sim-pr-${pr}`, `origin/OP/sim-pr-${pr}`);
          writeFileSync(join(owner, 'owner.txt'), 'the owner pushed meanwhile\n');
          git(owner, 'add', '-A'); git(owner, 'commit', '-q', '-m', 'owner push'); git(owner, 'push', '-q', 'origin', `HEAD:refs/heads/OP/sim-pr-${pr}`);
          // #46595 r2 ②: the owner's commit fetched into this repo — present here and above the PR head, still not this run's repair
          if (mode === 'foreign-fetched') git(cwd, 'fetch', '-q', 'origin', `+refs/heads/OP/sim-pr-${pr}:refs/remotes/origin/OP/sim-pr-${pr}`);
        } else if (pr) {
          // self implement: its own checkout `<capsule>.worktrees/self-impl-…` on a self-impl/ branch from the PR head · the repair
          // left uncommitted (one new file staged · one PR file modified) — exactly what minim5 kept for 45910 and 45857
          const at = `${cwd}.worktrees/self-impl-this-capsule-repairs-open-pr-${pr}`;
          git(cwd, 'worktree', 'add', '-q', '-b', `self-impl/this-capsule-repairs-open-pr-${pr}-sim`, at, base);
          if (typeof mode === 'function') {
            void mode(at, heads.get(pr)!).then(result => {
              child.stdout.emit('data', Buffer.from(JSON.stringify(result) + '\n'));
              child.emit('close', result.ok ? 0 : 1);
            }).catch(error => child.emit('error', error));
            return;
          }
          writeFileSync(join(at, `GOAL-REPAIR-${pr}-CORE-PROOF.ts`), `export const proof${pr} = true;\n`);
          writeFileSync(join(at, `pr-${pr}.ts`), `export const pr${pr} = 2; // core fix\n`);
          git(at, 'add', `GOAL-REPAIR-${pr}-CORE-PROOF.ts`);
          if (mode === 'commit-fails') {
            // #46595 r1 core ①: the checkout is already one commit above the PR head, more repair is left dirty, and the index is
            // locked — `git add` fails, so that dirty repair can never become the pushed commit
            git(at, 'commit', '-q', '-m', 'partial repair');
            writeFileSync(join(at, `pr-${pr}.ts`), `export const pr${pr} = 3; // the rest of the fix\n`);
            writeFileSync(join(git(at, 'rev-parse', '--absolute-git-dir'), 'index.lock'), '');
          }
          if (mode === 'detached-failed') git(at, 'checkout', '-q', '--detach');
          if (mode === 'detached-failed') { stage = 'gate-failed'; ok = false; }
          if (mode === 'failed') { stage = 'aborted'; ok = false; }
          if (mode === 'moved') {
            git(owner, 'fetch', '-q', 'origin'); git(owner, 'checkout', '-q', '-B', `OP/sim-pr-${pr}`, `origin/OP/sim-pr-${pr}`);
            writeFileSync(join(owner, 'owner.txt'), 'the owner pushed meanwhile\n');
            git(owner, 'add', '-A'); git(owner, 'commit', '-q', '-m', 'owner push'); git(owner, 'push', '-q', 'origin', `HEAD:refs/heads/OP/sim-pr-${pr}`);
          }
          if (mode === 'merged') states.set(pr, 'MERGED');
        }
        child.stdout.emit('data', Buffer.from(`${JSON.stringify({ stage, ok, runId: `run-sim-${pr || 'goal'}` })}\n`));
        child.emit('close', ok ? 0 : 1);
      }, 2);
      return child as unknown as ChildProcess;
    },
  };
  // This world pushes to its own bare remote, even when the host ships capsules through HQ.
  const d = createChildHarnessFleetDriver(host, { afterDone: null, shipToHqPolicy: null, env: { ...process.env, ELANOUS_UNIVERSE_HEAD_SHA: undefined }, recoverySource: host => {
    const path = workers.get(host);
    if (!path) throw new Error('Unknown fixture host ' + host);
    return path;
  },
    // Replay the historical gate refusal even though current policy can push gate failures.
    repairPushDecision: (end, policy) => mode !== 'detached-failed' && repairPushStage(end, policy) !== null });
  const policy = loadWorkerFleetPolicy().drivers['child-harness']!;
  return {
    heads, states, get starts() { return starts; },
    refusedTip: () => refused,
    gateEnv: () => gateEnv,
    async spawn(pr, m, recovery) {
      let worker = repo;
      if (recovery || (pr && m === 'repair' && this.checkout(pr))) {
        worker = mkdtempSync(join(root, 'other-worker-'));
        execFileSync('git', ['clone', '-q', remote, worker]);
      }
      if (m === 'push-refused') workers.set('hand-free', worker);
      mode = m;
      const isolatedState = join(root, '.elanous-test');
      if (typeof m === 'object') mkdirSync(isolatedState, { recursive: true });
      const workdir = typeof m === 'object' ? resolveElanWorkdirContract({
        run: 'fleet-sim', universe: 'prod', prodRoot: isolatedState, stateRoot: isolatedState, configDir: isolatedState,
        stateDirSource: 'derived', runtimeRoot: join(import.meta.dir, '../../../..'), execPath: process.execPath,
        installed: false, installedEln: null, repo: worker, worktreeRoot: policy.workspaceDir!, salvageRoot: policy.salvageDir!,
        parentEnv: process.env,
      }, loadElanWorkdirPolicy()) : undefined;
      const s = await d.spawn({ goal: pr ? `LAND-REPAIR-${pr} — ${typeof m === 'object' ? 'MARK:fleet-repair: write answer.txt from the supplied response' : 'fix the r1 core findings'}` : 'SIM-PLAIN-GOAL — a goal without a pr field', owner: 'sim',
        params: { repo: worker, recovery, brainEnv, ...(workdir ? { workdir } : {}), goalId: pr ? `LAND-REPAIR-${pr}` : 'SIM-PLAIN-GOAL', ...(pr ? { repairPr: pr } : {}) } }, policy, () => {});
      await d.cleanup!(s.ref, policy);
      const e = d.end(s.ref)!;
      return { state: e.state, reason: e.reason, last: e.reply.split('\n').at(-1) ?? '', argv: argvSeen };
    },
    remoteHead,
    // the remote may hold commits this checkout never fetched (the owner's push) — fetch before reading them
    parentOf: (sha) => { git(repo, 'fetch', '-q', 'origin'); return git(repo, 'rev-parse', `${sha}^`); },
    has: (sha, path) => { git(repo, 'fetch', '-q', 'origin'); try { git(repo, 'cat-file', '-e', `${sha}:${path}`); return true; } catch { return false; } },
    branchHead: (name) => { try { return git(repo, 'rev-parse', '--verify', `refs/heads/${name}`); } catch { return null; } },
    checkout: (n) => git(repo, 'worktree', 'list', '--porcelain').split('\n').filter(l => l.startsWith('worktree ')).map(l => l.slice(9))
      .find(p => p.endsWith(`self-impl-this-capsule-repairs-open-pr-${n}`)) ?? null,
  };
}

export async function repairScene(root: string) {
  const walk = await walkWorktreeOnly(root);
  const all = [...REPLAY, 46701, 46702, 46703, 46704, 46705, 46706];
  const w = repairWorld(join(root, 'git'), all);
  const replay: Record<number, unknown> = {};
  for (const n of REPLAY) {
    const e = await w.spawn(n, 'repair');
    const h = w.remoteHead(n);
    // The auto-repair push adds an empty marker above the actual repair.
    const repair = w.parentOf(h);
    const marker = git(join(root, 'git', 'repo'), 'show', '-s', '--format=%B', h);
    replay[n] = { state: e.state, result: e.last.startsWith(`CHILD_RESULT LAND-REPAIR-${n} pr=${n} head=${h.slice(0, 12)} `), noCommitReached: e.reason.includes('no commit reached'),
      marked: marker.includes(`Repair-Of: ${w.heads.get(n)}`), parentIsPrHead: w.parentOf(repair) === w.heads.get(n), proofOnBranch: w.has(h, `GOAL-REPAIR-${n}-CORE-PROOF.ts`), fixOnBranch: w.has(h, `pr-${n}.ts`) };
  }
  const f = await w.spawn(46701, 'failed');
  const fBranch = w.branchHead('self-impl/this-capsule-repairs-open-pr-46701-sim');
  const failed = { state: f.state, remoteUnchanged: w.remoteHead(46701) === w.heads.get(46701),
    stranded: !!fBranch && f.reason.startsWith(`repair: stranded self-impl/this-capsule-repairs-open-pr-46701-sim ${fBranch.slice(0, 12)} — not on OP/sim-pr-46701`),
    keptOnBranch: !!fBranch && w.parentOf(fBranch) === w.heads.get(46701) && w.has(fBranch, 'GOAL-REPAIR-46701-CORE-PROOF.ts') };
  const m = await w.spawn(46702, 'moved');
  const ownerHead = w.remoteHead(46702);
  const moved = { state: m.state, ownerKept: w.has(ownerHead, 'owner.txt') && w.parentOf(ownerHead) === w.heads.get(46702), named: m.reason.includes('head-moved') && m.reason.includes('repair: stranded') };
  const g = await w.spawn(46703, 'merged');
  const merged = { state: g.state, remoteUnchanged: w.remoteHead(46703) === w.heads.get(46703), named: g.reason.includes('#46703 is MERGED — not pushed') };
  const c = await w.spawn(46704, 'commit-fails');
  const cAt = w.checkout(46704);
  const commitFails = { state: c.state, remoteUnchanged: w.remoteHead(46704) === w.heads.get(46704),
    named: c.reason.startsWith('repair: uncommitted repair kept in self-impl/this-capsule-repairs-open-pr-46704-sim — commit failed: '),
    dirtyKept: !!cAt && git(cAt, 'status', '--porcelain').includes(`pr-46704.ts`) };
  const x = await w.spawn(46705, 'foreign-move');
  const foreignMove = { state: x.state, ownerHead: w.has(w.remoteHead(46705), 'owner.txt'), named: x.reason.includes('by a push this capsule did not make — not this repair'),
    noResult: x.last.startsWith('CHILD_RESULT LAND-REPAIR-46705 pr=none ') };
  const y = await w.spawn(46706, 'foreign-fetched');
  const foreignFetched = { state: y.state, ownerHead: w.has(w.remoteHead(46706), 'owner.txt'), named: y.reason.includes('by a push this capsule did not make — not this repair'),
    noResult: y.last.startsWith('CHILD_RESULT LAND-REPAIR-46706 pr=none ') };
  const before = all.map(n => w.remoteHead(n));
  const p = await w.spawn(null, 'repair');
  const plain = { openPr: p.argv.includes('--open-pr'), repairBase: p.argv.some(a => a.startsWith('OP/sim-pr-')), prBranchesUnchanged: JSON.stringify(all.map(n => w.remoteHead(n))) === JSON.stringify(before) };
  const ok = { state: 'done', result: true, noCommitReached: false, marked: true, parentIsPrHead: true, proofOnBranch: true, fixOnBranch: true };
  return {
    observed: { walk: { status: walk.status, tail: walk.path.slice(-2), stage: walk.stage, lastStepOk: walk.lastStepOk }, replay, failed, moved, merged, commitFails, foreignMove, foreignFetched, plain },
    expected: {
      walk: { status: 'done', tail: ['main-sync', 'worktree-completed'], stage: 'worktree-completed', lastStepOk: true },
      replay: Object.fromEntries(REPLAY.map(n => [n, ok])),
      failed: { state: 'blocked', remoteUnchanged: true, stranded: true, keptOnBranch: true },
      moved: { state: 'blocked', ownerKept: true, named: true },
      merged: { state: 'blocked', remoteUnchanged: true, named: true },
      commitFails: { state: 'blocked', remoteUnchanged: true, named: true, dirtyKept: true },
      foreignMove: { state: 'blocked', ownerHead: true, named: true, noResult: true },
      foreignFetched: { state: 'blocked', ownerHead: true, named: true, noResult: true },
      plain: { openPr: true, repairBase: false, prBranchesUnchanged: true },
    },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-BATCH-PR-REPAIR-NO-COMMIT',
  title: 'A PR-repair capsule\'s uncommitted repair reaches the PR branch (plain push) · a failed or overtaken one is named stranded, never lost',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot ?? tmpdir(), `fleet-pr-repair-s${ctx.seed}-`));
    try {
      const { observed, expected } = await repairScene(root);
      ctx.recorder.event('fleet.pr-repair', { observed });
      const keys = Object.keys(expected) as (keyof typeof expected)[];
      const wrong = keys.filter(k => JSON.stringify(observed[k]) !== JSON.stringify(expected[k]));
      if (wrong.length) return { ok: false, reason: 'observed ≠ expected', diff: wrong.map(k => `${k}=${JSON.stringify(observed[k])} (want ${JSON.stringify(expected[k])})`).join(' · ').slice(0, 1500) };
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
