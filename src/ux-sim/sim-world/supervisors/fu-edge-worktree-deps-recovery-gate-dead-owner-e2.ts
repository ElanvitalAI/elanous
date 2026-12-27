// FU-EDGE-WORKTREE-DEPS-RECOVERY-GATE-DEAD-OWNER-E2 — Dead recovery-gate reclamation serializes concurrent waiters without displacing a replacement live gate
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { linkWorktreeDependencies } from '../../../git-fs/worktree.js';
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

async function waitForFile(path: string, timeoutMs = 5000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (!existsSync(path)) {
    if (Date.now() > deadline) return false;
    await new Promise((r) => setTimeout(r, 10));
  }
  return true;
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
  beforeGateRenamePausedFile?: string;
  beforeGateRenameReleaseFile?: string;
  afterLockQuarantinedPausedFile?: string;
  afterLockQuarantinedReleaseFile?: string;
  onGateWaitFile?: string;
  copiesLog?: string;
  copyDelayMs?: number;
}): { child: ChildProcess; done: ReturnType<typeof waitForExit> } {
  const script = `
    import { appendFileSync, cpSync, existsSync, writeFileSync } from 'node:fs';
    import { linkWorktreeDependencies } from ${JSON.stringify(MODULE_URL)};
    const {
      SIM_REPO, SIM_TREE, SIM_STORE, SIM_READY, SIM_GO,
      SIM_GATE_RENAME_PAUSED, SIM_GATE_RENAME_RELEASE,
      SIM_LOCK_Q_PAUSED, SIM_LOCK_Q_RELEASE,
      SIM_GATE_WAIT, SIM_COPIES_LOG, SIM_COPY_DELAY_MS,
    } = process.env;
    writeFileSync(SIM_READY, 'ready');
    while (!existsSync(SIM_GO)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    const testHooks = {
      ...(SIM_GATE_RENAME_PAUSED ? {
        beforeRecoveryGateQuarantineRename: () => {
          writeFileSync(SIM_GATE_RENAME_PAUSED, 'paused');
          while (!existsSync(SIM_GATE_RENAME_RELEASE)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
        },
      } : {}),
      ...(SIM_LOCK_Q_PAUSED ? {
        afterLockQuarantined: () => {
          writeFileSync(SIM_LOCK_Q_PAUSED, 'paused');
          while (!existsSync(SIM_LOCK_Q_RELEASE)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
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
      SIM_GATE_RENAME_PAUSED: opts.beforeGateRenamePausedFile ?? '',
      SIM_GATE_RENAME_RELEASE: opts.beforeGateRenameReleaseFile ?? '',
      SIM_LOCK_Q_PAUSED: opts.afterLockQuarantinedPausedFile ?? '',
      SIM_LOCK_Q_RELEASE: opts.afterLockQuarantinedReleaseFile ?? '',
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
    id: 'FU-EDGE-WORKTREE-DEPS-RECOVERY-GATE-DEAD-OWNER-E2',
    title: 'Dead recovery-gate reclamation serializes concurrent waiters without displacing a replacement live gate',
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

      // U1 / C1: Controlled replacement-and-reclamation race.
      // Waiter A passes the stale check on the dead recovery gate and pauses before renameSync.
      // Waiter B enters concurrently and tries to reclaim and acquire the gate.
      const storeRace = join(root, 'store-race');
      const lockRace = join(storeRace, scope, hash, 'node_modules.lock');
      const gateRace = `${lockRace}.recovery`;
      mkdirSync(lockRace, { recursive: true });
      writeFileSync(join(lockRace, 'owner.json'), JSON.stringify({ pid: 2_147_483_647, startedAt: 1 }));
      utimesSync(lockRace, old, old);
      mkdirSync(gateRace, { recursive: true });
      writeFileSync(join(gateRace, 'owner.json'), JSON.stringify({ pid: 2_147_483_647, startedAt: 1 }));
      utimesSync(gateRace, old, old);

      const treeA = join(root, 'wt-race-a');
      const treeB = join(root, 'wt-race-b');
      mkdirSync(treeA, { recursive: true });
      mkdirSync(treeB, { recursive: true });
      writeFileSync(join(treeA, 'bun.lock'), 'lock-v1\n');
      writeFileSync(join(treeB, 'bun.lock'), 'lock-v1\n');

      const aReady = join(root, 'a.ready');
      const aGo = join(root, 'a.go');
      const aPaused = join(root, 'a.paused');
      const aRelease = join(root, 'a.release');
      const bReady = join(root, 'b.ready');
      const bGo = join(root, 'b.go');
      const bWaiting = join(root, 'b.waiting');
      const bHasLiveGate = join(root, 'b.has-live-gate');
      const bRelease = join(root, 'b.release');
      const copiesLog = join(root, 'race-copies.log');

      const waiterA = spawnLinkerChild({
        cwd: root,
        repo,
        tree: treeA,
        store: storeRace,
        readyFile: aReady,
        goFile: aGo,
        beforeGateRenamePausedFile: aPaused,
        beforeGateRenameReleaseFile: aRelease,
        copiesLog,
        copyDelayMs: 120,
      });
      await waitForFile(aReady);
      writeFileSync(aGo, 'go');
      check('U1', 'waiter A paused before recovery-gate quarantine rename', true, await waitForFile(aPaused));

      const waiterB = spawnLinkerChild({
        cwd: root,
        repo,
        tree: treeB,
        store: storeRace,
        readyFile: bReady,
        goFile: bGo,
        afterLockQuarantinedPausedFile: bHasLiveGate,
        afterLockQuarantinedReleaseFile: bRelease,
        onGateWaitFile: bWaiting,
        copiesLog,
        copyDelayMs: 120,
      });
      await waitForFile(bReady);
      writeFileSync(bGo, 'go');
      check('U1', 'waiter B observed recovery gate while reclamation was in flight', true, await waitForFile(bWaiting));

      // Give Waiter B a window to attempt replacement if mutual exclusion is absent.
      await waitForFile(bHasLiveGate, 150);
      const bReplacedDuringA = existsSync(bHasLiveGate);
      check('U1', 'contender cannot replace dead gate while reclamation is in flight', false, bReplacedDuringA);

      writeFileSync(aRelease, 'release');
      writeFileSync(bRelease, 'release');
      const [resA, resB] = await Promise.all([waiterA.done, waiterB.done]);
      check('C1', 'waiter A exits 0', 0, resA.code);
      check('C1', 'waiter B exits 0', 0, resB.code);
      const parsedA = JSON.parse(resA.stdout) as { linked: string[]; failed: unknown[] };
      const parsedB = JSON.parse(resB.stdout) as { linked: string[]; failed: unknown[] };
      check('C1', 'waiter A failed count', 0, parsedA.failed.length);
      check('C1', 'waiter B failed count', 0, parsedB.failed.length);
      const copyLines = existsSync(copiesLog) ? readFileSync(copiesLog, 'utf8').trim().split('\n').filter(Boolean) : [];
      check('C1', 'single copy executed across concurrent waiters', 1, copyLines.length);
      check('C1', 'no orphan recovery gate remains on disk', false, existsSync(gateRace));
      check('C1', 'no orphan lock remains on disk', false, existsSync(lockRace));
      check('C1', 'both waiters share same store target',
        realpathSync(join(treeA, 'node_modules')),
        realpathSync(join(treeB, 'node_modules')));
      ctx.recorder.event('u1.replacement_race_serialized', {
        bReplacedDuringA,
        copies: copyLines.length,
        orphanGate: existsSync(gateRace),
      });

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
        afterLockQuarantinedPausedFile: e1Paused,
        afterLockQuarantinedReleaseFile: e1Release,
      });
      await waitForFile(e1Ready);
      writeFileSync(e1Go, 'go');
      check('E1', 'live owner acquired recovery gate', true, await waitForFile(e1Paused));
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

      ctx.recorder.event('simkit.metric', {
        tasks: 2,
        completed: errors.length === 0 ? 2 : 0,
        hints: 0,
        calls: 3,
      });

      if (errors.length > 0) {
        return simWorldFailure('fu-edge-worktree-deps-recovery-gate-dead-owner-e2', errors.join('\u2028'));
      }
      return { ok: true };
    },
  },
];
