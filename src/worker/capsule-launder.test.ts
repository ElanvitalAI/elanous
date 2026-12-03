import { describe, expect, test } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkerRegistryStore } from '../nexus/worker-registry/store.js';
import { readCapsuleLaunderPolicy } from './capsule-launder-policy.js';
import {
  checkSingleMachine16GbBudget,
  formatLaunderReceiptSummary,
  launderCapsule,
  launderForDormancy,
  scanCapsuleResidue,
} from './capsule-launder.js';

function initGitRepo(repoDir: string): void {
  mkdirSync(repoDir, { recursive: true });
  const run = (args: string[]) => {
    const res = spawnSync('git', ['-C', repoDir, ...args], { encoding: 'utf8' });
    if (res.status !== 0) throw new Error(`git ${args.join(' ')}: ${res.stderr}`);
  };
  run(['init', '-b', 'main']);
  run(['config', 'user.email', 'launder-test@example.invalid']);
  run(['config', 'user.name', 'Launder Test']);
  writeFileSync(join(repoDir, 'README.md'), 'seed\n', 'utf8');
  run(['add', 'README.md']);
  run(['commit', '-m', 'seed main']);
  run(['checkout', '--detach', 'main']);
}

async function listenTcpLoopback(): Promise<{ port: number; close: () => Promise<void> }> {
  const srv = createNetServer();
  await new Promise<void>((resolve, reject) => {
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = srv.address();
  if (!addr || typeof addr === 'string') throw new Error('expected numeric port');
  return {
    port: addr.port,
    close: () => new Promise<void>((resolve) => srv.close(() => resolve())),
  };
}

async function listenUnixSocket(sockPath: string): Promise<{ close: () => Promise<void> }> {
  const srv = createNetServer();
  await new Promise<void>((resolve, reject) => {
    srv.once('error', reject);
    srv.listen(sockPath, () => resolve());
  });
  return {
    close: () => new Promise<void>((resolve) => srv.close(() => resolve())),
  };
}

describe('capsule-launder policy & contract', () => {
  test('readCapsuleLaunderPolicy validates YAML fail-closed and rejects malformed packs', () => {
    const policy = readCapsuleLaunderPolicy();
    expect(policy.version).toBe(1);
    expect(policy.scanFailAction).toBe('downgrade-to-destroy');
    expect(policy.dormancy).toEqual({ requireZeroResidue: true, unifiedWithCleanup: true });
    expect(policy.residueClasses).toEqual([
      'context-memo',
      'process',
      'worktree',
      'temp-cache-port-socket',
      'env-secret-lease',
      'browser-mcp-session',
      'registry-claim',
    ]);
    expect(policy.singleMachine16gb.machineRamMb).toBe(16384);
    expect(policy.singleMachine16gb.maxWarmReuses).toBe(4);

    const dir = mkdtempSync(join(tmpdir(), 'capsule-policy-bad-'));
    try {
      const badFile = join(dir, 'bad.yaml');
      writeFileSync(badFile, 'version: 1\ncapsule_kinds: [subagent]\n', 'utf8');
      expect(() => readCapsuleLaunderPolicy(badFile)).toThrow('capsule_kinds must match canonical list');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('launderCapsule cleans all 7 residue classes, salvages commits+diff, and verifies scan=0', async () => {
    const root = mkdtempSync(join(tmpdir(), 'capsule-launder-full-'));
    let clockMs = Date.parse('2026-12-02T10:00:00.000Z');
    const store = new WorkerRegistryStore(join(root, 'workers.sqlite'), () => new Date(clockMs));
    try {
      const repoDir = join(root, 'capsule-wt');
      const salvageRoot = join(root, '.worktrees', 'capsule-salvage');
      initGitRepo(repoDir);

      // Unpushed commit + uncommitted edit + untracked file
      writeFileSync(join(repoDir, 'committed.txt'), 'unpushed-work\n', 'utf8');
      spawnSync('git', ['-C', repoDir, 'add', 'committed.txt'], { encoding: 'utf8' });
      spawnSync('git', ['-C', repoDir, 'commit', '-m', 'feat: unpushed commit'], { encoding: 'utf8' });
      writeFileSync(join(repoDir, 'README.md'), 'modified-uncommitted\n', 'utf8');
      writeFileSync(join(repoDir, 'untracked-scratch.txt'), 'secret-or-scratch\n', 'utf8');

      // Real subprocess + real TCP port + real Unix socket
      const child = spawn('sleep', ['30'], { stdio: 'ignore' });
      if (!child.pid) throw new Error('expected child pid');
      const tcp = await listenTcpLoopback();
      const udsPath = join(root, 'capsule.sock');
      const uds = await listenUnixSocket(udsPath);

      // Temp, cache, memo, secret files & scoped env store
      const tempDir = join(root, 'tmp-job1');
      const cacheDir = join(root, 'cache-job1');
      const memoFile = join(root, 'memo-job1.txt');
      const secretFile = join(root, 'lease-token.txt');
      const memoryJsonl = join(root, 'elanous-memory.jsonl');
      mkdirSync(tempDir, { recursive: true });
      mkdirSync(cacheDir, { recursive: true });
      writeFileSync(join(tempDir, 'scratch.tmp'), 'job1-temp', 'utf8');
      writeFileSync(join(cacheDir, 'blob.cache'), 'job1-cache', 'utf8');
      writeFileSync(memoFile, 'job1 working memo', 'utf8');
      writeFileSync(secretFile, 'top-secret-lease-token', 'utf8');

      const scopedEnv: Record<string, string | undefined> = { API_KEY_LEASE: 'sk-test-1234' };
      const activeLeases = new Set(['lease-alpha']);
      const openBrowsers = new Set(['tab-browser-1']);
      const openMcp = new Set(['mcp-client-1']);
      const openClaims = new Set(['claim:CELL-1@head']);

      store.registerWorker({
        id: 'cap-worker-1',
        kind: 'pane-agent',
        goal: 'job 1',
        paneId: 'els-tab:cap-1',
      });

      const messages = ['turn-1: did work', '교훈: always flush WAL before snapshot'];
      const workingMemos = ['scratch memo', 'lesson: verify port closure after stop'];

      const receipt = await launderCapsule(
        {
          capsuleId: 'cap-1',
          kind: 'child-harness',
          jobId: 'job-1',
          mode: 'reuse-warm',
          reuseCount: 0,
          capsuleRoot: repoDir,
          contextMemo: {
            messages,
            workingMemos,
            memoPaths: [memoFile],
            memoryPromotionPath: memoryJsonl,
          },
          processes: {
            targets: [{ pid: child.pid }],
          },
          worktree: {
            path: repoDir,
            salvageRoot,
            baseBranch: 'main',
          },
          artifacts: {
            tempPaths: [tempDir],
            cachePaths: [cacheDir],
            socketPaths: [udsPath],
            ports: [{ host: '127.0.0.1', port: tcp.port, close: async () => { await uds.close(); await tcp.close(); } }],
          },
          envSecrets: {
            envKeys: ['API_KEY_LEASE'],
            envStore: scopedEnv,
            leaseIds: ['lease-alpha'],
            secretFiles: [secretFile],
            revokeLease: (id) => { activeLeases.delete(id); },
            listActiveLeases: () => [...activeLeases],
          },
          sessions: {
            browserSessionIds: ['tab-browser-1'],
            mcpConnectionIds: ['mcp-client-1'],
            closeBrowserSession: (id) => { openBrowsers.delete(id); },
            closeMcpConnection: (id) => { openMcp.delete(id); },
            listOpenSessions: () => ({ browser: [...openBrowsers], mcp: [...openMcp] }),
          },
          registry: {
            store,
            workerIds: ['cap-worker-1'],
            claimKeys: ['claim:CELL-1@head'],
            releaseClaim: (key) => { openClaims.delete(key); },
            listRemainingClaims: () => [...openClaims],
          },
          machineBudget: { observedRssMb: 210, activeWarmCapsules: 2 },
        },
        { now: () => new Date(clockMs) },
      );

      expect(receipt.verdict).toBe('reusable-clean');
      expect(receipt.reusable).toBe(true);
      expect(receipt.downgradedToDestroy).toBe(false);
      expect(receipt.dormancyClean).toBe(true);
      expect(receipt.residueFound).toEqual([]);
      expect(receipt.stepErrors).toEqual([]);
      expect(receipt.memoryPromotions).toEqual([
        'always flush WAL before snapshot',
        'verify port closure after stop',
      ]);
      expect(receipt.salvagedPaths.length).toBe(2);
      expect(existsSync(receipt.salvagedPaths[0]!)).toBe(true);
      expect(existsSync(receipt.salvagedPaths[1]!)).toBe(true);
      expect(readFileSync(receipt.salvagedPaths[1]!, 'utf8')).toContain('modified-uncommitted');
      expect(readFileSync(memoryJsonl, 'utf8')).toContain('always flush WAL before snapshot');

      expect(messages).toEqual([]);
      expect(workingMemos).toEqual([]);
      expect(existsSync(memoFile)).toBe(false);
      expect(existsSync(tempDir)).toBe(false);
      expect(existsSync(cacheDir)).toBe(false);
      expect(existsSync(udsPath)).toBe(false);
      expect(existsSync(secretFile)).toBe(false);
      expect(scopedEnv.API_KEY_LEASE).toBeUndefined();
      expect(existsSync(join(repoDir, 'committed.txt'))).toBe(false);
      expect(existsSync(join(repoDir, 'untracked-scratch.txt'))).toBe(false);
      expect(readFileSync(join(repoDir, 'README.md'), 'utf8')).toBe('seed\n');
      expect(store.getWorker('cap-worker-1')).toBeUndefined();
      expect(store.eventsSince(0).map((e) => e.type)).toContain('stopped');
      expect(formatLaunderReceiptSummary(receipt)).toContain('verdict=reusable-clean');
    } finally {
      store.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('post-launder residue scan failure forbids reuse and downgrades to destroy', async () => {
    const root = mkdtempSync(join(tmpdir(), 'capsule-downgrade-'));
    try {
      const capsuleDir = join(root, 'capsule-instance');
      mkdirSync(capsuleDir, { recursive: true });
      writeFileSync(join(capsuleDir, 'state.txt'), 'still here before downgrade', 'utf8');

      const scopedEnv: Record<string, string | undefined> = { LEAKED_SECRET: 'value' };
      const receipt = await launderCapsule({
        capsuleId: 'cap-leak',
        kind: 'subagent',
        jobId: 'job-leak',
        mode: 'reuse-warm',
        reuseCount: 1,
        capsuleRoot: capsuleDir,
        envSecrets: {
          envKeys: ['LEAKED_SECRET'],
          envStore: scopedEnv,
          // Simulate an external lease authority that refuses revocation so post-launder scan fails!
          leaseIds: ['sticky-lease'],
          revokeLease: () => {},
          listActiveLeases: () => ['sticky-lease'],
        },
        sessions: {
          browserSessionIds: [],
          mcpConnectionIds: [],
          listOpenSessions: () => ({ browser: [], mcp: ['hung-mcp-socket'] }),
        },
      });

      expect(receipt.verdict).toBe('downgraded-to-destroy');
      expect(receipt.reusable).toBe(false);
      expect(receipt.downgradedToDestroy).toBe(true);
      expect(receipt.dormancyClean).toBe(false);
      expect(receipt.residueFound.map((r) => r.class)).toEqual([
        'env-secret-lease',
        'browser-mcp-session',
      ]);
      expect(existsSync(capsuleDir)).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('salvage failure aborts without resetting dirty worktree so uncommitted edits stay intact', async () => {
    const root = mkdtempSync(join(tmpdir(), 'capsule-salvage-abort-'));
    try {
      const repoDir = join(root, 'wt');
      initGitRepo(repoDir);
      writeFileSync(join(repoDir, 'README.md'), 'unsaved-user-work\n', 'utf8');

      // Block salvageRoot creation by placing a regular file where a directory is expected
      const blockedSalvageRoot = join(root, 'blocked-file');
      writeFileSync(blockedSalvageRoot, 'not-a-directory', 'utf8');

      const receipt = await launderCapsule({
        capsuleId: 'cap-abort',
        kind: 'hand-tab',
        jobId: 'job-dirty',
        mode: 'reuse-warm',
        capsuleRoot: repoDir,
        worktree: {
          path: repoDir,
          salvageRoot: blockedSalvageRoot,
          baseBranch: 'main',
        },
      });

      expect(receipt.verdict).toBe('aborted-salvage-failed');
      expect(receipt.reusable).toBe(false);
      expect(receipt.downgradedToDestroy).toBe(false);
      expect(receipt.stepErrors.length).toBe(1);
      expect(readFileSync(join(repoDir, 'README.md'), 'utf8')).toBe('unsaved-user-work\n');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('elanous dormancy (launderForDormancy) shares zero-residue contract and single-machine 16GB budget', async () => {
    const root = mkdtempSync(join(tmpdir(), 'capsule-dormant-'));
    try {
      const policy = readCapsuleLaunderPolicy();
      const budgetOk = checkSingleMachine16GbBudget(policy, { observedRssMb: 300, activeWarmCapsules: 3 }, 2, 'reuse-warm');
      expect(budgetOk.withinBudget).toBe(true);
      expect(budgetOk.warnSoftRss).toBe(false);

      const budgetOver = checkSingleMachine16GbBudget(policy, { observedRssMb: 600, activeWarmCapsules: 3 }, 2, 'reuse-warm');
      expect(budgetOver.withinBudget).toBe(false);
      expect(budgetOver.reasons).toEqual(['rss-exceeded:600mb>512mb']);

      const dormantDir = join(root, 'organ-dormant');
      mkdirSync(dormantDir, { recursive: true });
      const tempDir = join(dormantDir, 'tmp');
      mkdirSync(tempDir, { recursive: true });
      writeFileSync(join(tempDir, 'stale.txt'), 'dormant-junk', 'utf8');

      const cleanReceipt = await launderForDormancy({
        capsuleId: 'organ-1',
        kind: 'elanous-organ',
        jobId: 'sleep-1',
        capsuleRoot: dormantDir,
        artifacts: { tempPaths: [tempDir] },
        machineBudget: { observedRssMb: 128, activeWarmCapsules: 1 },
      });
      expect(cleanReceipt.verdict).toBe('dormant-clean');
      expect(cleanReceipt.reusable).toBe(false);
      expect(cleanReceipt.dormancyClean).toBe(true);
      expect(cleanReceipt.residueFound).toEqual([]);
      expect(existsSync(dormantDir)).toBe(true);

      const scanned = await scanCapsuleResidue({
        capsuleId: 'organ-1',
        kind: 'elanous-organ',
        jobId: 'sleep-1',
        artifacts: { tempPaths: [tempDir] },
      });
      expect(scanned).toEqual([]);

      // Direct destroy path removes capsule root immediately
      const directDestroy = await launderCapsule({
        capsuleId: 'organ-1',
        kind: 'elanous-organ',
        jobId: 'retire-1',
        mode: 'destroy',
        capsuleRoot: dormantDir,
      });
      expect(directDestroy.verdict).toBe('destroyed-direct');
      expect(existsSync(dormantDir)).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
