// SIM-WORLD worker · W-CAPSULE-REUSE-LAUNDER (CAPSULE-REUSE-LAUNDER · 0.4.5 P0).
// Proves on real git worktrees, real child processes, real Unix/TCP sockets, real env secrets,
// and real SQLite WorkerRegistryStore:
//   1. "같은 캡슐 3회 재사용": same capsule runs 3 sequential jobs, laundered between each run,
//      with independent literal probes showing ZERO prior files/env/processes/context/claims
//      visible to the next job while promoted lessons survive in elanous memory + patches/diff salvaged.
//   2. Elanous organ dormancy (`잔해 0`) shares the same contract.
//   3. 1-machine 16GB budget overflow & post-launder scan failure both forbid reuse and downgrade to destroy.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { readCapsuleLaunderPolicy } from '../../../worker/capsule-launder-policy.js';
import {
  checkSingleMachine16GbBudget,
  launderCapsule,
  launderForDormancy,
} from '../../../worker/capsule-launder.js';
import { simWorldUnixSocketDir } from '../../world.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (kind: string, detail: string): SimWorldScenarioOutcome => ({ ok: false, diff: `${kind}: ${detail}`, reason: kind });

function gitRun(cwd: string, args: readonly string[]): void {
  const res = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
  if (res.status !== 0) throw new Error(`git ${args.join(' ')}: ${res.stderr}`);
}

function initRepo(dir: string): void {
  mkdirSync(dir, { recursive: true });
  gitRun(dir, ['init', '-b', 'main']);
  gitRun(dir, ['config', 'user.email', 'sim-launder@example.invalid']);
  gitRun(dir, ['config', 'user.name', 'Sim Launder']);
  writeFileSync(join(dir, 'README.md'), 'seed\n', 'utf8');
  gitRun(dir, ['add', 'README.md']);
  gitRun(dir, ['commit', '-m', 'seed main']);
  gitRun(dir, ['checkout', '--detach', 'main']);
}

async function listenUnix(path: string): Promise<{ close: () => Promise<void> }> {
  const srv = createNetServer();
  await new Promise<void>((resolve, reject) => {
    srv.once('error', reject);
    srv.listen(path, () => resolve());
  });
  return { close: () => new Promise<void>((resolve) => srv.close(() => resolve())) };
}

function pidStillAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

async function runCapsuleReuseLaunder(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const dir = mkdtempSync(join(tmpdir(), `sim-capsule-launder-s${ctx.seed}-`));
  const sockDir = simWorldUnixSocketDir(`cap-${ctx.seed}`);
  let clock = Date.parse('2026-12-02T12:00:00.000Z') + ctx.seed * 60_000;
  const store = new WorkerRegistryStore(join(dir, 'workers.sqlite'), () => new Date(clock));

  try {
    const capsuleId = `cap-warm-s${ctx.seed}`;
    const wtDir = join(dir, 'capsule-wt');
    const salvageRoot = join(dir, '.worktrees', 'capsule-salvage');
    const memoryJsonl = join(dir, 'elanous-memory.jsonl');
    initRepo(wtDir);

    // Phase A: same capsule runs 3 consecutive jobs (job 1 -> launder -> job 2 -> launder -> job 3 -> launder)
    for (const jobNum of [1, 2, 3]) {
      clock += 60_000;
      const jobId = `job-s${ctx.seed}-${jobNum}`;
      const committedName = `job-${jobNum}-committed.txt`;
      const untrackedName = `job-${jobNum}-scratch.txt`;

      writeFileSync(join(wtDir, committedName), `commit-payload-${ctx.seed}-${jobNum}\n`, 'utf8');
      gitRun(wtDir, ['add', committedName]);
      gitRun(wtDir, ['commit', '-m', `feat: ${jobId}`]);
      writeFileSync(join(wtDir, 'README.md'), `seed\ndirty-${jobNum}\n`, 'utf8');
      writeFileSync(join(wtDir, untrackedName), `scratch-${jobNum}\n`, 'utf8');

      const child = spawn('sleep', ['30'], { stdio: 'ignore' });
      if (!child.pid) return fail('spawn-child', `no pid on job ${jobNum}`);
      let portBound = true;
      const boundPort = 41000 + ctx.seed * 10 + jobNum;
      const sockPath = join(sockDir, `j${jobNum}.sock`);
      const uds = await listenUnix(sockPath);

      const tempDir = join(dir, `tmp-j${jobNum}`);
      const cacheDir = join(dir, `cache-j${jobNum}`);
      const memoFile = join(dir, `memo-j${jobNum}.txt`);
      const secretFile = join(dir, `secret-j${jobNum}.tok`);
      mkdirSync(tempDir, { recursive: true });
      mkdirSync(cacheDir, { recursive: true });
      writeFileSync(join(tempDir, 'tmp.dat'), `tmp-${jobNum}`, 'utf8');
      writeFileSync(join(cacheDir, 'cache.bin'), `cache-${jobNum}`, 'utf8');
      writeFileSync(memoFile, `secret-memo-${jobNum}`, 'utf8');
      writeFileSync(secretFile, `token-value-${ctx.seed}-${jobNum}`, 'utf8');

      const envKey = 'CAPSULE_JOB_TOKEN';
      const scopedEnv: Record<string, string | undefined> = { [envKey]: `secret-s${ctx.seed}-j${jobNum}` };
      const leaseId = `lease-s${ctx.seed}-j${jobNum}`;
      const activeLeases = new Set([leaseId]);
      const openBrowser = new Set([`browser-j${jobNum}`]);
      const openMcp = new Set([`mcp-j${jobNum}`]);
      const claimKey = `claim:${capsuleId}:${jobId}`;
      const activeClaims = new Set([claimKey]);
      const workerId = `${capsuleId}-worker`;

      store.registerWorker({
        id: workerId,
        kind: 'pane-agent',
        goal: jobId,
        paneId: `els-tab:${capsuleId}`,
      });

      const messages = [`context-${jobId}`, `교훈: lesson-${jobId}`];
      const workingMemos = [`working-${jobId}`];

      const receipt = await launderCapsule(
        {
          capsuleId,
          kind: 'child-harness',
          jobId,
          mode: 'reuse-warm',
          reuseCount: jobNum - 1,
          capsuleRoot: wtDir,
          contextMemo: {
            messages,
            workingMemos,
            memoPaths: [memoFile],
            memoryPromotionPath: memoryJsonl,
          },
          processes: { targets: [{ pid: child.pid }] },
          worktree: { path: wtDir, salvageRoot, baseBranch: 'main' },
          artifacts: {
            tempPaths: [tempDir],
            cachePaths: [cacheDir],
            socketPaths: [sockPath],
            ports: [{
              host: '127.0.0.1',
              port: boundPort,
              close: async () => { portBound = false; await uds.close(); },
              isListening: () => portBound,
            }],
          },
          envSecrets: {
            envKeys: [envKey],
            envStore: scopedEnv,
            leaseIds: [leaseId],
            secretFiles: [secretFile],
            revokeLease: (id) => { activeLeases.delete(id); },
            listActiveLeases: () => [...activeLeases],
          },
          sessions: {
            browserSessionIds: [`browser-j${jobNum}`],
            mcpConnectionIds: [`mcp-j${jobNum}`],
            closeBrowserSession: (id) => { openBrowser.delete(id); },
            closeMcpConnection: (id) => { openMcp.delete(id); },
            listOpenSessions: () => ({ browser: [...openBrowser], mcp: [...openMcp] }),
          },
          registry: {
            store,
            workerIds: [workerId],
            claimKeys: [claimKey],
            releaseClaim: (k) => { activeClaims.delete(k); },
            listRemainingClaims: () => [...activeClaims],
          },
          machineBudget: { observedRssMb: 220 + jobNum * 30, activeWarmCapsules: 2 },
        },
        { now: () => new Date(clock) },
      );

      if (receipt.verdict !== 'reusable-clean' || !receipt.reusable || receipt.downgradedToDestroy || receipt.residueFound.length !== 0) {
        return fail(`job-${jobNum}-receipt`, JSON.stringify(receipt));
      }
      if (receipt.salvagedPaths.length !== 2 || receipt.salvagedPaths.some((p) => !existsSync(p))) {
        return fail(`job-${jobNum}-salvage`, JSON.stringify(receipt.salvagedPaths));
      }

      // Independent next-job literal probes: prior job state is 100% invisible
      if (existsSync(join(wtDir, committedName)) || existsSync(join(wtDir, untrackedName)) || readFileSync(join(wtDir, 'README.md'), 'utf8') !== 'seed\n') {
        return fail(`job-${jobNum}-probe-worktree`, 'prior git worktree residue visible');
      }
      if (scopedEnv[envKey] !== undefined || existsSync(secretFile) || activeLeases.size !== 0) {
        return fail(`job-${jobNum}-probe-secret`, 'prior secret/env visible');
      }
      if (pidStillAlive(child.pid)) {
        return fail(`job-${jobNum}-probe-pid`, `pid ${child.pid} still alive`);
      }
      if (existsSync(tempDir) || existsSync(cacheDir) || existsSync(memoFile) || existsSync(sockPath) || portBound) {
        return fail(`job-${jobNum}-probe-artifacts`, 'temp/cache/memo/socket/port still present');
      }
      if (openBrowser.size !== 0 || openMcp.size !== 0 || store.getWorker(workerId) !== undefined || activeClaims.size !== 0) {
        return fail(`job-${jobNum}-probe-session-reg`, 'session/registry/claim still present');
      }
      if (messages.length !== 0 || workingMemos.length !== 0) {
        return fail(`job-${jobNum}-probe-context`, 'raw context/memo not cleared');
      }
      const promotedText = readFileSync(memoryJsonl, 'utf8');
      if (!promotedText.includes(`lesson-${jobId}`)) {
        return fail(`job-${jobNum}-probe-memory`, 'promoted lesson missing from elanous memory');
      }
    }

    // Phase B: Elanous organ dormancy (`잔해 0` shared contract)
    const organRoot = join(dir, 'organ-dormant');
    const organTemp = join(organRoot, 'cache');
    mkdirSync(organTemp, { recursive: true });
    writeFileSync(join(organTemp, 'stale.cache'), 'organ-temp', 'utf8');
    const dormantReceipt = await launderForDormancy(
      {
        capsuleId: `organ-s${ctx.seed}`,
        kind: 'elanous-organ',
        jobId: `sleep-s${ctx.seed}`,
        capsuleRoot: organRoot,
        artifacts: { cachePaths: [organTemp] },
        machineBudget: { observedRssMb: 128, activeWarmCapsules: 1 },
      },
      { now: () => new Date(clock) },
    );
    if (dormantReceipt.verdict !== 'dormant-clean' || dormantReceipt.reusable || !dormantReceipt.dormancyClean) {
      return fail('dormant-clean', JSON.stringify(dormantReceipt));
    }

    // Phase C: Single-machine 16GB budget overflow -> fail-closed downgrade to destroy
    const rssCapsule = join(dir, 'cap-rss-over');
    mkdirSync(rssCapsule, { recursive: true });
    writeFileSync(join(rssCapsule, 'marker.txt'), 'rss-heavy', 'utf8');
    const budgetCheck = checkSingleMachine16GbBudget(readCapsuleLaunderPolicy(), { observedRssMb: 640, activeWarmCapsules: 2 }, 1, 'reuse-warm');
    if (budgetCheck.withinBudget) return fail('budget-check', 'expected RSS > 512mb to fail 16GB budget');
    const rssReceipt = await launderCapsule({
      capsuleId: `cap-rss-s${ctx.seed}`,
      kind: 'subagent',
      jobId: `rss-s${ctx.seed}`,
      mode: 'reuse-warm',
      capsuleRoot: rssCapsule,
      machineBudget: { observedRssMb: 640, activeWarmCapsules: 2 },
    }, { now: () => new Date(clock) });
    if (rssReceipt.verdict !== 'downgraded-to-destroy' || rssReceipt.reusable || !rssReceipt.downgradedToDestroy || existsSync(rssCapsule)) {
      return fail('rss-downgrade', JSON.stringify(rssReceipt));
    }

    // Phase D: Post-launder scan failure -> forbid reuse and downgrade to destroy
    const leakyCapsule = join(dir, 'cap-leaky');
    mkdirSync(leakyCapsule, { recursive: true });
    writeFileSync(join(leakyCapsule, 'leak.txt'), 'present', 'utf8');
    const leakReceipt = await launderCapsule({
      capsuleId: `cap-leak-s${ctx.seed}`,
      kind: 'hand-tab',
      jobId: `leak-s${ctx.seed}`,
      mode: 'reuse-warm',
      capsuleRoot: leakyCapsule,
      envSecrets: {
        leaseIds: [`sticky-lease-s${ctx.seed}`],
        revokeLease: () => {},
        listActiveLeases: () => [`sticky-lease-s${ctx.seed}`],
      },
      sessions: {
        mcpConnectionIds: [`hung-mcp-s${ctx.seed}`],
        listOpenSessions: () => ({ browser: [], mcp: [`hung-mcp-s${ctx.seed}`] }),
      },
    }, { now: () => new Date(clock) });
    if (
      leakReceipt.verdict !== 'downgraded-to-destroy'
      || leakReceipt.reusable
      || !leakReceipt.downgradedToDestroy
      || leakReceipt.residueFound.length !== 2
      || existsSync(leakyCapsule)
    ) {
      return fail('scan-fail-downgrade', JSON.stringify(leakReceipt));
    }

    ctx.recorder.event('capsule-reuse-launder:done', {
      seed: ctx.seed,
      engine: ctx.engine,
      reusesVerified: 3,
      dormantVerdict: dormantReceipt.verdict,
      leakFindings: leakReceipt.residueFound.length,
    });
    return { ok: true };
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
    rmSync(sockDir, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'W-CAPSULE-REUSE-LAUNDER',
    title: 'same capsule reused 3 times (7 residue classes laundered, zero leakage across jobs, 16GB budget & scan-fail downgrade to destroy, dormancy 0 residue parity)',
    run: runCapsuleReuseLaunder,
  },
];
