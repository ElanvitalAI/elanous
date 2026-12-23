import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../ux-sim/in-process-cli.js';
import { probeTrainServeShutdown, shutdownFixture } from '../ux-sim/sim-world/supervisors/train-serve-shutdown-watchdog.js';

const STOP_WINDOW_MS = 5_000;
const START_WINDOW_MS = 30_000;
const POLL_MS = 25;
const TEST_TIMEOUT_MS = 36_000;

test.skipIf(process.platform === 'win32')('train serve watchdog also stops Git that ignores TERM', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'train-serve-resistant-'));
  try {
    const result = await probeTrainServeShutdown(dir, 'resistant');
    expect(result.code).toBe(result.expectedCode);
    expect(result.stderr).toContain('watchdog killed the command group');
    expect(result.queue).toBe(shutdownFixture.queueLine + '\n');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, shutdownFixture.testTimeoutMs);

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0); // 출처: POSIX signal 0 probes process existence.
    // A Linux zombie has stopped running and can only be removed by its reaper.
    return process.platform !== 'linux' || !readFileSync(`/proc/${pid}/stat`, 'utf8').includes(') Z ');
  } catch (error) {
    if (['ESRCH', 'ENOENT'].includes((error as NodeJS.ErrnoException).code ?? '')) return false;
    throw error;
  }
}

test.skipIf(process.platform === 'win32').each(['SIGTERM', 'SIGHUP', 'SIGQUIT', 'SIGKILL'] as const)(
  'land graph plan stops its CLI and blocking Git after watchdog %s', async (signal) => {
    const dir = mkdtempSync(join(tmpdir(), 'land-plan-shutdown-'));
    const ready = join(dir, 'git.pid');
    const git = Bun.which('git');
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ land: { graph: { repo: dir } } }));
    writeFileSync(join(dir, 'gh'), '#!/bin/sh\nprintf "[]\\n"\n', { mode: 0o755 });
    writeFileSync(join(dir, 'git'), `#!/bin/sh
if [ "$1" = -C ] && [ "$2" = "$LAND_SIGNAL_ROOT" ] && [ "$3" = log ] && [ "$4" = origin/main ]; then
  trap '' TERM
  printf '%s %s\n' "$$" "$PPID" > "$LAND_SIGNAL_ROOT/git.pid.tmp"
  mv "$LAND_SIGNAL_ROOT/git.pid.tmp" "$LAND_SIGNAL_ROOT/git.pid"
  exec sleep 60
fi
exec "$LAND_SIGNAL_GIT" "$@"
`, { mode: 0o755 });
    const controller = new AbortController();
    const run = simCli(['land', 'graph', 'plan', '--json'], {
      mode: 'spawn', allowPaths: [['land', 'graph', 'plan']], injectTestFlag: false,
      stateRoot: dir, configRoot: dir, signal: controller.signal, killSignal: signal,
      timeoutMs: TEST_TIMEOUT_MS,
      env: { PATH: `${dir}:${process.env.PATH}`, LAND_SIGNAL_ROOT: dir, LAND_SIGNAL_GIT: git!,
        LAND_GRAPH_GH: join(dir, 'gh'), GH_REPO: 'test/land-signal', ELANOUS_SEAT_STATE: dir },
    });
    let pids: number[] = [];
    try {
      const start = performance.now();
      while (!existsSync(ready) && performance.now() - start < START_WINDOW_MS) await Bun.sleep(POLL_MS);
      if (!existsSync(ready)) {
        controller.abort();
        throw new Error(`Expected the plan's Git log call to block. ${(await run).stderr}`);
      }
      pids = readFileSync(ready, 'utf8').trim().split(' ').map(Number);
      expect(pids).toHaveLength(2); // 출처: fake Git records its PID and the CLI PID.
      expect(pids.map(isRunning)).toEqual([true, true]);
      const stoppedBy = performance.now() + STOP_WINDOW_MS;
      controller.abort();
      while (pids.some(isRunning) && performance.now() < stoppedBy) await Bun.sleep(POLL_MS);
      expect(pids.map(isRunning)).toEqual([false, false]);
      const result = await run;
      if (signal === 'SIGKILL') {
        expect(result.signal).toBe('SIGKILL');
      } else {
        expect(result.exitCode).toBe(143); // 출처: SIGTERM exit contract.
        expect(result.stderr).toContain('watchdog killed the command group');
      }
    } finally {
      controller.abort();
      for (const pid of pids) {
        try { process.kill(pid, 'SIGKILL'); } catch { /* process already stopped */ }
      }
      await run;
      rmSync(dir, { recursive: true, force: true });
    }
  }, TEST_TIMEOUT_MS,
);
