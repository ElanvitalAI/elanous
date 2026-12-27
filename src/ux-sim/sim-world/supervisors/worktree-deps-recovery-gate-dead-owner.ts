// WORKTREE-DEPS-RECOVERY-GATE-DEAD-OWNER — Recover dead-owner dependency-store recovery gate automatically without human intervention
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createWorktree, linkWorktreeDependencies } from '../../../git-fs/worktree.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const MODULE_URL = pathToFileURL(
  join(dirname(fileURLToPath(import.meta.url)), '../../../git-fs/worktree.ts'),
).href;

function git(cwd: string, ...args: string[]): void {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (res.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${res.stderr}`);
}

function repoScope(repoRoot: string): string {
  const commonGitDir = spawnSync('git', ['rev-parse', '--git-common-dir'], { cwd: repoRoot, encoding: 'utf8' });
  const gitDir = commonGitDir.status === 0 ? join(repoRoot, commonGitDir.stdout.trim()) : repoRoot;
  return createHash('sha256').update(realpathSync(gitDir)).digest('hex').slice(0, 16);
}

function lockHash(lockPath: string): string {
  return createHash('sha256').update(readFileSync(lockPath)).digest('hex');
}

async function waitForFile(path: string, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!existsSync(path)) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${path}`);
    await new Promise((r) => setTimeout(r, 15));
  }
}

function waitForExit(child: ChildProcess): Promise<{ code: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk) => { stdout += String(chunk); });
    child.stderr?.on('data', (chunk) => { stderr += String(chunk); });
    child.on('error', reject);
    child.on('exit', (code, signal) => resolve({ code, signal, stdout, stderr }));
  });
}

function spawnLinkerChild(opts: {
  cwd: string;
  repo: string;
  tree: string;
  store: string;
  readyFile: string;
  goFile: string;
  pausedFile?: string;
  releaseFile?: string;
  beforeGateRenamePausedFile?: string;
  beforeGateRenameReleaseFile?: string;
  onGateWaitFile?: string;
  copiesLog?: string;
  copyDelayMs?: number;
}): { child: ChildProcess; done: ReturnType<typeof waitForExit> } {
  const script = `
    import { appendFileSync, cpSync, existsSync, writeFileSync } from 'node:fs';
    import { linkWorktreeDependencies } from ${JSON.stringify(MODULE_URL)};
    const {
      SIM_REPO, SIM_TREE, SIM_STORE, SIM_READY, SIM_GO,
      SIM_PAUSED, SIM_RELEASE, SIM_GATE_RENAME_PAUSED, SIM_GATE_RENAME_RELEASE,
      SIM_GATE_WAIT, SIM_COPIES_LOG, SIM_COPY_DELAY_MS,
    } = process.env;
    writeFileSync(SIM_READY, 'ready');
    while (!existsSync(SIM_GO)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    const testHooks = {
      ...(SIM_PAUSED ? {
        afterLockQuarantined: () => {
          writeFileSync(SIM_PAUSED, 'paused');
          while (!existsSync(SIM_RELEASE)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
        },
      } : {}),
      ...(SIM_GATE_RENAME_PAUSED ? {
        beforeRecoveryGateQuarantineRename: () => {
          writeFileSync(SIM_GATE_RENAME_PAUSED, 'paused');
          while (!existsSync(SIM_GATE_RENAME_RELEASE)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
        },
      } : {}),
      ...(SIM_GATE_WAIT ? {
        onRecoveryGateWait: () => {
          if (!existsSync(SIM_GATE_WAIT)) writeFileSync(SIM_GATE_WAIT, 'waiting');
        },
      } : {}),
    };
    const copyTree = SIM_COPIES_LOG ? (source, destination) => {
      appendFileSync(SIM_COPIES_LOG, 'copy-started\\n');
      const delay = Number(SIM_COPY_DELAY_MS || '0');
      if (delay > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay);
      cpSync(source, destination, { recursive: true });
    } : undefined;
    const result = linkWorktreeDependencies(SIM_REPO, SIM_TREE, [], {
      sharedStoreRoot: SIM_STORE,
      testHooks,
      ...(copyTree ? { copyTree } : {}),
    });
    process.stdout.write(JSON.stringify(result));
  `;
  const child = spawn(process.execPath, ['-e', script], {
    cwd: opts.cwd,
    env: {
      ...process.env,
      SIM_REPO: opts.repo,
      SIM_TREE: opts.tree,
      SIM_STORE: opts.store,
      SIM_READY: opts.readyFile,
      SIM_GO: opts.goFile,
      SIM_PAUSED: opts.pausedFile ?? '',
      SIM_RELEASE: opts.releaseFile ?? '',
      SIM_GATE_RENAME_PAUSED: opts.beforeGateRenamePausedFile ?? '',
      SIM_GATE_RENAME_RELEASE: opts.beforeGateRenameReleaseFile ?? '',
      SIM_GATE_WAIT: opts.onGateWaitFile ?? '',
      SIM_COPIES_LOG: opts.copiesLog ?? '',
      SIM_COPY_DELAY_MS: String(opts.copyDelayMs ?? 0),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return { child, done: waitForExit(child) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WORKTREE-DEPS-RECOVERY-GATE-DEAD-OWNER',
    title: 'Recover dead-owner dependency-store recovery gate automatically without human intervention',
    async run(ctx) {
      const root = ctx.universeRoot;
      const errors: string[] = [];
      const check = (part: string, what: string, expected: unknown, observed: unknown) => {
        if (expected !== observed) errors.push(`${part} ${what}: expected ${String(expected)}, observed ${String(observed)}`);
      };

      const repo = join(root, 'repo');
      mkdirSync(join(repo, 'node_modules', 'fixture-pkg'), { recursive: true });
      writeFileSync(join(repo, 'bun.lock'), 'lock-v1\n');
      writeFileSync(join(repo, 'node_modules', 'fixture-pkg', 'index.js'), 'from-source');
      writeFileSync(join(repo, 'README.md'), 'fixture repo\n');
      git(repo, 'init', '-b', 'main');
      git(repo, 'config', 'user.email', 'sim@elanous.local');
      git(repo, 'config', 'user.name', 'SimKit');
      git(repo, 'add', 'bun.lock', 'README.md');
      git(repo, 'commit', '-m', 'init');

      const hash = lockHash(join(repo, 'bun.lock'));
      const scope = repoScope(repo);
      const old = new Date(Date.now() - 60_000);

      // C1 / U1: Kill a recovery process while it holds <store>.lock.recovery, then create a new worktree.
      const storeC1 = join(root, 'store-c1');
      const lockC1 = join(storeC1, scope, hash, 'node_modules.lock');
      const gateC1 = `${lockC1}.recovery`;
      mkdirSync(lockC1, { recursive: true });
      writeFileSync(join(lockC1, 'owner.json'), JSON.stringify({ pid: 2_147_483_647, startedAt: 1 }));
      utimesSync(lockC1, old, old);

      const c1Ready = join(root, 'c1.ready');
      const c1Go = join(root, 'c1.go');
      const c1Paused = join(root, 'c1.paused');
      const c1Release = join(root, 'c1.release');
      const c1Tree = join(root, 'wt-killed');
      mkdirSync(c1Tree, { recursive: true });
      writeFileSync(join(c1Tree, 'bun.lock'), 'lock-v1\n');
      const killer = spawnLinkerChild({
        cwd: root,
        repo,
        tree: c1Tree,
        store: storeC1,
        readyFile: c1Ready,
        goFile: c1Go,
        pausedFile: c1Paused,
        releaseFile: c1Release,
      });
      await waitForFile(c1Ready);
      writeFileSync(c1Go, 'go');
      await waitForFile(c1Paused);
      killer.child.kill('SIGKILL');
      const killerExit = await killer.done;
      check('U1', 'recovery process killed by SIGKILL', 'SIGKILL', killerExit.signal);
      check('U1', 'recovery gate left on disk after SIGKILL', true, existsSync(gateC1));
      utimesSync(gateC1, old, old);

      const worktreesRoot = join(root, 'worktrees');
      mkdirSync(worktreesRoot, { recursive: true });
      let createError = '';
      let nextWt = '';
      try {
        const created = createWorktree({
          repoRoot: repo,
          branch: 'feat/after-dead-gate',
          worktreeRoot: worktreesRoot,
        }, {
          sharedDependencyStoreRoot: storeC1,
        });
        nextWt = created.path;
      } catch (error) {
        createError = error instanceof Error ? error.message : String(error);
      }
      check('C1', 'createWorktree succeeds without manual recovery error', '', createError);
      check('C1', 'dead recovery gate removed automatically', false, existsSync(gateC1));
      check('U1', 'new worktree node_modules linked after recovery process killed', true, existsSync(join(nextWt, 'node_modules', 'fixture-pkg', 'index.js')));
      check('U1', 'new worktree dependency content matches source', 'from-source',
        existsSync(join(nextWt, 'node_modules', 'fixture-pkg', 'index.js'))
          ? readFileSync(join(nextWt, 'node_modules', 'fixture-pkg', 'index.js'), 'utf8')
          : '');
      ctx.recorder.event('c1.dead_owner_recovered', { ok: createError === '' && !existsSync(gateC1) });

      // E1: Live owner holds <store>.lock.recovery (even if aged > grace): nobody takes it.
      const storeE1 = join(root, 'store-e1');
      const lockE1 = join(storeE1, scope, hash, 'node_modules.lock');
      const gateE1 = `${lockE1}.recovery`;
      mkdirSync(lockE1, { recursive: true });
      writeFileSync(join(lockE1, 'owner.json'), JSON.stringify({ pid: 2_147_483_647, startedAt: 1 }));
      utimesSync(lockE1, old, old);

      const e1Ready = join(root, 'e1.ready');
      const e1Go = join(root, 'e1.go');
      const e1Paused = join(root, 'e1.paused');
      const e1Release = join(root, 'e1.release');
      const e1OwnerTree = join(root, 'wt-e1-owner');
      const e1WaiterTree = join(root, 'wt-e1-waiter');
      mkdirSync(e1OwnerTree, { recursive: true });
      mkdirSync(e1WaiterTree, { recursive: true });
      writeFileSync(join(e1OwnerTree, 'bun.lock'), 'lock-v1\n');
      writeFileSync(join(e1WaiterTree, 'bun.lock'), 'lock-v1\n');

      const liveOwner = spawnLinkerChild({
        cwd: root,
        repo,
        tree: e1OwnerTree,
        store: storeE1,
        readyFile: e1Ready,
        goFile: e1Go,
        pausedFile: e1Paused,
        releaseFile: e1Release,
      });
      await waitForFile(e1Ready);
      writeFileSync(e1Go, 'go');
      await waitForFile(e1Paused);
      utimesSync(gateE1, old, old);

      const waiterResult = linkWorktreeDependencies(repo, e1WaiterTree, [], {
        sharedStoreRoot: storeE1,
        testHooks: { lockWaitMs: 120 },
      });
      check('E1', 'waiter does not steal live recovery gate', true,
        waiterResult.failed.some((entry) => entry.reason.includes('timed out waiting for dependency-store recovery gate')));
      check('E1', 'live recovery gate remains on disk', true, existsSync(gateE1));

      writeFileSync(e1Release, 'release');
      const liveOwnerExit = await liveOwner.done;
      check('E1', 'live owner completes cleanly after release', 0, liveOwnerExit.code);
      ctx.recorder.event('e1.live_owner_preserved', { timedOut: waiterResult.failed.length > 0 });

      // E2: Two waiters find a dead <store>.lock.recovery at the same moment: one takes it, one copy runs.
      const storeE2 = join(root, 'store-e2');
      const lockE2 = join(storeE2, scope, hash, 'node_modules.lock');
      const gateE2 = `${lockE2}.recovery`;
      mkdirSync(gateE2, { recursive: true });
      writeFileSync(join(gateE2, 'owner.json'), JSON.stringify({ pid: 2_147_483_647, startedAt: 1 }));
      utimesSync(gateE2, old, old);

      const e2Go = join(root, 'e2.go');
      const e2Copies = join(root, 'e2-copies.log');
      const e2TreeA = join(root, 'wt-e2-a');
      const e2TreeB = join(root, 'wt-e2-b');
      mkdirSync(e2TreeA, { recursive: true });
      mkdirSync(e2TreeB, { recursive: true });
      writeFileSync(join(e2TreeA, 'bun.lock'), 'lock-v1\n');
      writeFileSync(join(e2TreeB, 'bun.lock'), 'lock-v1\n');
      const e2ReadyA = join(root, 'e2-a.ready');
      const e2ReadyB = join(root, 'e2-b.ready');

      const waiterA = spawnLinkerChild({
        cwd: root,
        repo,
        tree: e2TreeA,
        store: storeE2,
        readyFile: e2ReadyA,
        goFile: e2Go,
        copiesLog: e2Copies,
        copyDelayMs: 150,
      });
      const waiterB = spawnLinkerChild({
        cwd: root,
        repo,
        tree: e2TreeB,
        store: storeE2,
        readyFile: e2ReadyB,
        goFile: e2Go,
        copiesLog: e2Copies,
        copyDelayMs: 150,
      });
      await waitForFile(e2ReadyA);
      await waitForFile(e2ReadyB);
      writeFileSync(e2Go, 'go');
      const [resA, resB] = await Promise.all([waiterA.done, waiterB.done]);
      check('E2', 'waiter A exits 0', 0, resA.code);
      check('E2', 'waiter B exits 0', 0, resB.code);
      const parsedA = JSON.parse(resA.stdout) as { linked: string[]; failed: unknown[] };
      const parsedB = JSON.parse(resB.stdout) as { linked: string[]; failed: unknown[] };
      check('E2', 'waiter A failed count', 0, parsedA.failed.length);
      check('E2', 'waiter B failed count', 0, parsedB.failed.length);
      const copyLines = existsSync(e2Copies) ? readFileSync(e2Copies, 'utf8').trim().split('\n').filter(Boolean) : [];
      check('E2', 'single copy executed across concurrent waiters', 1, copyLines.length);
      check('E2', 'dead gate removed', false, existsSync(gateE2));
      check('E2', 'both waiters share same store target',
        realpathSync(join(e2TreeA, 'node_modules')),
        realpathSync(join(e2TreeB, 'node_modules')));
      ctx.recorder.event('e2.concurrent_waiters_serialized', { copies: copyLines.length });

      // E2-race: Controlled replacement-and-reclamation interleaving — a waiter paused after
      // passing the stale check cannot let a contender replace the dead gate and then displace it.
      const storeE2Race = join(root, 'store-e2-race');
      const lockE2Race = join(storeE2Race, scope, hash, 'node_modules.lock');
      const gateE2Race = `${lockE2Race}.recovery`;
      mkdirSync(lockE2Race, { recursive: true });
      writeFileSync(join(lockE2Race, 'owner.json'), JSON.stringify({ pid: 2_147_483_647, startedAt: 1 }));
      utimesSync(lockE2Race, old, old);
      mkdirSync(gateE2Race, { recursive: true });
      writeFileSync(join(gateE2Race, 'owner.json'), JSON.stringify({ pid: 2_147_483_647, startedAt: 1 }));
      utimesSync(gateE2Race, old, old);

      const raceTreeA = join(root, 'wt-e2-race-a');
      const raceTreeB = join(root, 'wt-e2-race-b');
      mkdirSync(raceTreeA, { recursive: true });
      mkdirSync(raceTreeB, { recursive: true });
      writeFileSync(join(raceTreeA, 'bun.lock'), 'lock-v1\n');
      writeFileSync(join(raceTreeB, 'bun.lock'), 'lock-v1\n');
      const raceAReady = join(root, 'e2-race-a.ready');
      const raceAGo = join(root, 'e2-race-a.go');
      const raceAPaused = join(root, 'e2-race-a.paused');
      const raceARelease = join(root, 'e2-race-a.release');
      const raceBReady = join(root, 'e2-race-b.ready');
      const raceBGo = join(root, 'e2-race-b.go');
      const raceBWaiting = join(root, 'e2-race-b.waiting');
      const raceBHasLiveGate = join(root, 'e2-race-b.has-live-gate');
      const raceBRelease = join(root, 'e2-race-b.release');
      const raceCopies = join(root, 'e2-race-copies.log');

      const raceA = spawnLinkerChild({
        cwd: root,
        repo,
        tree: raceTreeA,
        store: storeE2Race,
        readyFile: raceAReady,
        goFile: raceAGo,
        beforeGateRenamePausedFile: raceAPaused,
        beforeGateRenameReleaseFile: raceARelease,
        copiesLog: raceCopies,
        copyDelayMs: 120,
      });
      await waitForFile(raceAReady);
      writeFileSync(raceAGo, 'go');
      await waitForFile(raceAPaused);

      const raceB = spawnLinkerChild({
        cwd: root,
        repo,
        tree: raceTreeB,
        store: storeE2Race,
        readyFile: raceBReady,
        goFile: raceBGo,
        pausedFile: raceBHasLiveGate,
        releaseFile: raceBRelease,
        onGateWaitFile: raceBWaiting,
        copiesLog: raceCopies,
        copyDelayMs: 120,
      });
      await waitForFile(raceBReady);
      writeFileSync(raceBGo, 'go');
      await waitForFile(raceBWaiting);
      await new Promise((r) => setTimeout(r, 150));
      check('E2-race', 'contender cannot replace dead gate while reclamation is in flight', false, existsSync(raceBHasLiveGate));

      writeFileSync(raceARelease, 'release');
      writeFileSync(raceBRelease, 'release');
      const [raceResA, raceResB] = await Promise.all([raceA.done, raceB.done]);
      check('E2-race', 'waiter A exits 0', 0, raceResA.code);
      check('E2-race', 'waiter B exits 0', 0, raceResB.code);
      const raceCopyLines = existsSync(raceCopies) ? readFileSync(raceCopies, 'utf8').trim().split('\n').filter(Boolean) : [];
      check('E2-race', 'single copy executed across race waiters', 1, raceCopyLines.length);
      check('E2-race', 'no orphan recovery gate remains on disk', false, existsSync(gateE2Race));

      ctx.recorder.event('simkit.metric', {
        tasks: 4,
        completed: errors.length === 0 ? 4 : 0,
        hints: 0,
        calls: 5,
      });

      if (errors.length > 0) {
        return simWorldFailure('worktree-deps-recovery-gate-dead-owner', errors.join('\u2028'));
      }
      return { ok: true };
    },
  },
];
