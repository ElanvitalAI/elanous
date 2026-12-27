// SCENE-WRITE-NEXUS-STALL-NAMES-ITS-JOB — proves NEXUS-STALL-NAMES-ITS-JOB (#53415) through the shipped runNexus entry.
import { strict as assert } from 'node:assert';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const CELL = 'NEXUS-STALL-NAMES-ITS-JOB';
const STALL_BLOCK_MS = 1_500;
const STALL_THRESHOLD_MS = 1_000;
const PUBLISHED_VERSION = '0.4.28';

interface StalledEvent {
  readonly category: string;
  readonly event: string;
  readonly level?: string;
  readonly data?: {
    readonly ms?: number;
    readonly samples?: number;
    readonly running?: readonly string[];
    readonly job?: readonly string[];
  };
}

const repoRoot = resolve(import.meta.dir, '../../../..');
const nexusIndexUrl = pathToFileURL(join(repoRoot, 'src/nexus/index.ts')).href;
const debugLogUrl = pathToFileURL(join(repoRoot, 'src/debug/log.ts')).href;
const loopStallUrl = pathToFileURL(join(repoRoot, 'src/nexus/loop-stall.ts')).href;

async function runIsolatedChild(
  workDir: string,
  stateDir: string,
  configDir: string,
  script: string,
): Promise<{ readonly exitCode: number; readonly events: readonly StalledEvent[]; readonly stderr: string }> {
  mkdirSync(workDir, { recursive: true });
  mkdirSync(stateDir, { recursive: true });
  mkdirSync(configDir, { recursive: true });
  const proc = Bun.spawn([process.execPath, '-e', script], {
    cwd: workDir,
    env: {
      ...process.env,
      ELANOUS_STATE_DIR: stateDir,
      ELANOUS_STATE_DIR_SOURCE: 'explicit',
      ELANOUS_CONFIG_DIR: configDir,
      ELANOUS_DEBUG_LEVEL: 'diag',
    },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const timer = setTimeout(() => {
    try { proc.kill('SIGKILL'); } catch { /* already exited */ }
  }, 25_000);
  try {
    const [exitCode, stdout, stderr] = await Promise.all([
      proc.exited,
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    const line = stdout.split('\n').find((l) => l.startsWith('STALL_EVENTS:'));
    const events = line ? (JSON.parse(line.slice('STALL_EVENTS:'.length)) as StalledEvent[]) : [];
    return { exitCode, events, stderr };
  } finally {
    clearTimeout(timer);
    try { proc.kill('SIGKILL'); } catch { /* already exited */ }
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: CELL,
    title: 'When the Nexus daemon loop stalls for over a second it logs the blocking function',
    async run(ctx) {
      const startedAt = performance.now();
      const seedRoot = join(ctx.universeRoot, `seed-${ctx.seed}`);
      const devDir = join(seedRoot, 'dev');
      const pubDir = join(seedRoot, 'pub');

      // 1. C1 + U1: Boot the shipped runNexus entry and block its event loop for 1.5s.
      const devScript = `
        import { runNexus } from ${JSON.stringify(nexusIndexUrl)};
        import { debug } from ${JSON.stringify(debugLogUrl)};
        const seen = [];
        const off = debug.registerSink({
          name: 'sim-stall-probe',
          emit(rec) {
            if (rec.category === 'nexus.loop' && rec.event === 'stalled') seen.push(rec);
          },
        });
        const nexus = await runNexus({
          detachForTesting: true,
          skipHttpServer: true,
          skipSupervisor: true,
          skipRuntimeApi: true,
          skipPushcutChannel: true,
          skipPwaChannel: true,
          skipTelegramChannel: true,
          skipTerminalChannel: true,
          skipDiscordChannel: true,
          skipIntentPrediction: true,
          skipEnvMigration: true,
          skipRestoreFromPending: true,
          registerDaemonTab: false,
          registerSettingsTab: false,
        });
        function syntheticDaemonStall(ms) {
          const end = performance.now() + ms;
          let n = 0;
          while (performance.now() < end) n += JSON.stringify([n]).length;
          return n;
        }
        try {
          await Bun.sleep(300);
          syntheticDaemonStall(${STALL_BLOCK_MS});
          await Bun.sleep(400);
          console.log('STALL_EVENTS:' + JSON.stringify(seen));
        } finally {
          off();
          await nexus?.release();
        }
        process.exit(0);
      `;

      const devRun = await runIsolatedChild(
        devDir,
        join(devDir, 'state'),
        join(devDir, 'config'),
        devScript,
      );
      if (devRun.exitCode !== 0) {
        return simWorldFailure(
          `shipped runNexus child exited ${devRun.exitCode}: ${devRun.stderr.slice(0, 300)}`,
          'runNexus child failed',
        );
      }

      const devStall = devRun.events.find(
        (ev) =>
          ev.category === 'nexus.loop' &&
          ev.event === 'stalled' &&
          typeof ev.data?.ms === 'number' &&
          ev.data.ms > STALL_THRESHOLD_MS,
      );
      if (!devStall) {
        return simWorldFailure(
          `expected nexus.loop stalled event with ms > ${STALL_THRESHOLD_MS}, got ${JSON.stringify(devRun.events)}`,
          'missing nexus.loop stalled event',
        );
      }
      assert.equal(devStall.level, 'warn', 'stall log level must be warn');
      assert.ok((devStall.data?.samples ?? 0) > 0, `expected profiler samples > 0, got ${devStall.data?.samples}`);
      const namedBlocker = (devStall.data?.running ?? []).some((frame) => frame.includes('syntheticDaemonStall'));
      if (!namedBlocker) {
        return simWorldFailure(
          `expected running frames to name syntheticDaemonStall, got ${JSON.stringify(devStall.data?.running)}`,
          'stall did not name blocking function',
        );
      }
      assert.ok((devStall.data?.job?.length ?? 0) > 0, 'expected outermost job frame');

      // 2. E1: Published version stalls -> the line holds the time only (no function names).
      const pubScript = `
        import { startLoopStallReporter, namesTheJob } from ${JSON.stringify(loopStallUrl)};
        import { debug } from ${JSON.stringify(debugLogUrl)};
        if (namesTheJob(${JSON.stringify(PUBLISHED_VERSION)})) {
          throw new Error('published version must not enable profiler');
        }
        debug.setLevel('diag');
        const seen = [];
        const off = debug.registerSink({
          name: 'sim-stall-pub-probe',
          emit(rec) {
            if (rec.category === 'nexus.loop' && rec.event === 'stalled') seen.push(rec);
          },
        });
        const stop = startLoopStallReporter(undefined, ${JSON.stringify(PUBLISHED_VERSION)});
        function publishedVersionStall(ms) {
          const end = performance.now() + ms;
          let n = 0;
          while (performance.now() < end) n += JSON.stringify([n]).length;
          return n;
        }
        try {
          await Bun.sleep(300);
          publishedVersionStall(${STALL_BLOCK_MS});
          await Bun.sleep(400);
          console.log('STALL_EVENTS:' + JSON.stringify(seen));
        } finally {
          stop();
          off();
        }
        process.exit(0);
      `;

      const pubRun = await runIsolatedChild(
        pubDir,
        join(pubDir, 'state'),
        join(pubDir, 'config'),
        pubScript,
      );
      if (pubRun.exitCode !== 0) {
        return simWorldFailure(
          `published-version child exited ${pubRun.exitCode}: ${pubRun.stderr.slice(0, 300)}`,
          'published-version child failed',
        );
      }

      const pubStall = pubRun.events.find(
        (ev) =>
          ev.category === 'nexus.loop' &&
          ev.event === 'stalled' &&
          typeof ev.data?.ms === 'number' &&
          ev.data.ms > STALL_THRESHOLD_MS,
      );
      assert.ok(pubStall, 'published version stall must still log ms > 1000');
      assert.equal(pubStall.data?.samples, 0, 'published version must have samples === 0');
      assert.deepEqual(pubStall.data?.running, [], 'published version must not log running function names');
      assert.deepEqual(pubStall.data?.job, [], 'published version must not log job function names');

      const timeMs = Math.round(performance.now() - startedAt);
      ctx.recorder.event('nexus.loop.stalled', {
        seed: ctx.seed,
        devMs: devStall.data?.ms,
        devSamples: devStall.data?.samples,
        devRunning: devStall.data?.running,
        pubMs: pubStall.data?.ms,
      });
      ctx.recorder.event('simkit.metric', {
        tasks: 2,
        completed: 2,
        hints: 0,
        calls: 0,
        costUsd: 0,
        timeMs,
      });
      return { ok: true };
    },
  },
];
