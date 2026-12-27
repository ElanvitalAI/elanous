// SCENE-WRITE-START-AFTER-POWER-LOSS — Elanous starts again after a power cut or forced stop even when another program took its old PID
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { runNexus, type RunNexusHandle } from '../../../nexus/index.js';
import { getTestStateRoot, nexusLockPath, setTestStateRoot } from '../../../nexus/paths.js';
import { NexusLockError, readNexusLock } from '../../../nexus/supervisor/lock.js';
import { isAliveLock, type LockMeta } from '../../../telegram-lock.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function nexusBootOpts(toolCwd: string) {
  return {
    detachForTesting: true,
    skipHttpServer: true,
    skipRuntimeApi: true,
    noAuth: true,
    skipSupervisor: true,
    mcpEnabled: false,
    skipRestoreFromPending: true,
    skipEnvMigration: true,
    registerDaemonTab: false,
    registerSettingsTab: false,
    skipPushcutChannel: true,
    skipPwaChannel: true,
    skipTelegramChannel: true,
    skipDiscordChannel: true,
    skipTerminalChannel: true,
    skipIntentPrediction: true,
    warmCapturedEnvForTesting: () => {},
    doctorContractKick: { configDir: toolCwd, spawnDetached: async () => {} },
    cleanGhostTailscaleServeFn: async () => {},
    toolCwd,
  } as const;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'START-AFTER-POWER-LOSS',
    title: 'Elanous starts again after a power cut or forced stop even when another program took its old PID',
    async run(ctx) {
      const started = Date.now();
      const prevTestRoot = getTestStateRoot();
      const root = mkdtempSync(join(ctx.universeRoot, 'power-loss-'));
      let nexus1: RunNexusHandle | undefined;
      let nexus2: RunNexusHandle | undefined;

      try {
        setElanousConfigDir(root);
        setTestStateRoot(root);

        // C1 (shipped entry): dead-PID lock left after a power cut or forced stop must be reclaimed by runNexus.
        const lockFile = nexusLockPath();
        mkdirSync(join(root, 'nexus'), { recursive: true });
        writeFileSync(
          lockFile,
          JSON.stringify({
            pid: 9_999_999,
            host: hostname(),
            startedAt: '2026-12-24T08:00:00.000Z',
            label: 'nexus',
          }),
        );

        nexus1 = await runNexus(nexusBootOpts(root));
        if (!nexus1) {
          return simWorldFailure('C1: runNexus returned undefined after dead-PID lock');
        }
        const acquired = readNexusLock();
        if (acquired?.pid !== process.pid || acquired?.label !== 'nexus') {
          return simWorldFailure(
            `C1: expected lock pid=${process.pid} label=nexus, got ${JSON.stringify(acquired)}`,
          );
        }

        // E1 (shipped entry): a live owner never loses its lock when a second Nexus tries to start.
        let refusedLiveOwner = false;
        try {
          nexus2 = await runNexus(nexusBootOpts(root));
        } catch (err) {
          if (err instanceof NexusLockError) {
            refusedLiveOwner = true;
          } else {
            throw err;
          }
        }
        if (!refusedLiveOwner) {
          return simWorldFailure('E1: second runNexus stole a live owner lock instead of throwing NexusLockError');
        }
        const stillOwned = readNexusLock();
        if (stillOwned?.pid !== process.pid) {
          return simWorldFailure(`E1: live owner lock was altered: ${JSON.stringify(stillOwned)}`);
        }

        await nexus1.release();
        nexus1 = undefined;
        if (readNexusLock() !== null) {
          return simWorldFailure('E1: release() did not clear the lock file');
        }

        // Non-Linux shipped-entry check: a lock older than the current process (reused PID) is reclaimed.
        if (process.platform !== 'linux') {
          writeFileSync(
            lockFile,
            JSON.stringify({
              pid: process.pid,
              host: hostname(),
              startedAt: new Date(Date.now() - 86_400_000).toISOString(),
              label: 'nexus',
            }),
          );
          nexus1 = await runNexus(nexusBootOpts(root));
          if (!nexus1 || readNexusLock()?.pid !== process.pid) {
            return simWorldFailure('U1: runNexus did not reclaim an older reused-PID lock on non-Linux');
          }
          await nexus1.release();
          nexus1 = undefined;
        }

        // U1 + E1 (rule checks on isAliveLock for PID reuse vs live owner):
        const lock: LockMeta = {
          pid: process.pid,
          host: hostname(),
          startedAt: '2026-12-24T08:00:00.000Z',
          label: 'nexus',
        };
        const at = Date.parse(lock.startedAt);

        // U1: PID now belongs to another program started after the lock was written -> stale (false).
        if (isAliveLock(lock, { platform: 'win32', startedMs: () => at + 60_000 }) !== false) {
          return simWorldFailure('U1: win32 reused PID (started after lock) was treated as alive');
        }
        if (isAliveLock(lock, { platform: 'darwin', startedMs: () => at + 60_000 }) !== false) {
          return simWorldFailure('U1: darwin reused PID (started after lock) was treated as alive');
        }

        // E1: a live owner never loses its lock (started before lock, within clock tolerance, unknown start, Linux/WSL, bad timestamp, foreign host).
        if (isAliveLock(lock, { platform: 'win32', startedMs: () => at - 2_000 }) !== true) {
          return simWorldFailure('E1: live owner started before lock lost its lock');
        }
        if (isAliveLock(lock, { platform: 'win32', startedMs: () => at + 2_000 }) !== true) {
          return simWorldFailure('E1: live owner within clock tolerance lost its lock');
        }
        if (isAliveLock(lock, { platform: 'win32', startedMs: () => null }) !== true) {
          return simWorldFailure('E1: live owner with unknown start time lost its lock');
        }
        if (isAliveLock(lock, { platform: 'linux', startedMs: () => at + 60_000 }) !== true) {
          return simWorldFailure('E1: live owner on linux lost its lock');
        }
        if (isAliveLock({ ...lock, startedAt: 'not-a-time' }, { platform: 'win32', startedMs: () => at + 60_000 }) !== true) {
          return simWorldFailure('E1: lock with unparseable startedAt lost its lock');
        }
        if (isAliveLock({ ...lock, host: `${hostname()}-other` }, { platform: 'win32', startedMs: () => at + 60_000 }) !== true) {
          return simWorldFailure('E1: foreign-host lock lost its lock');
        }

        const timeMs = Date.now() - started;
        ctx.recorder.event('start-after-power-loss', {
          platform: process.platform,
          seed: ctx.seed,
          reclaimedDeadPid: true,
          preservedLiveOwner: true,
          reclaimedReusedPidRule: true,
        });
        ctx.recorder.event('simkit.metric', { tasks: 1, completed: 1, hints: 0, calls: 1, timeMs });
        return { ok: true };
      } finally {
        try { await nexus2?.release(); } catch {}
        try { await nexus1?.release(); } catch {}
        setTestStateRoot(prevTestRoot ?? null);
        resetElanousConfigDir();
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];
