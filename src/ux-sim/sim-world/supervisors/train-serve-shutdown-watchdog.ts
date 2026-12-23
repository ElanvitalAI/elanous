import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { constants } from 'node:os';
import { clearTimeout, setTimeout } from 'node:timers';
import { fileURLToPath } from 'node:url';
import type { SimWorldScenario } from '../types.js';

interface ShutdownFixture {
  blockSeconds: number;
  graceMs: number;
  deliveryMs: number;
  startupMs: number;
  pollMs: number;
  testTimeoutMs: number;
  queueLine: string;
  heldLine: string;
}

export const { fixture: shutdownFixture } = Bun.YAML.parse(readFileSync(
  new URL('../../worlds/packs/supervisors/train-serve-shutdown-watchdog.yaml', import.meta.url),
  'utf8',
)) as { fixture: ShutdownFixture };

export async function probeTrainServeShutdown(universe: string, mode: 'cli' | 'worker' | 'resistant' = 'cli') {
  const fixture = shutdownFixture;
  const root = join(universe, mode);
  mkdirSync(root, { recursive: true });
  const entry = join(root, 'serve.ts');
  const git = join(root, 'git');
  const queue = join(root, 'queue');
  const events = join(root, 'events');
  const supervisor = join(root, 'supervisor.ts');
  const shutdown = fileURLToPath(new URL('../../../cli/cli-shutdown.ts', import.meta.url));
  const handoff = fileURLToPath(new URL('../../../land-graph/train/upgrade-handoff.ts', import.meta.url));
  const managed = mode === 'worker';
  writeFileSync(queue, fixture.queueLine + '\n');
  const [pr, note] = fixture.heldLine.split('|');
  writeFileSync(git, `#!/bin/sh
${mode === 'resistant' ? "trap '' TERM" : ''}
printf '%s %s %s\\n' "$$" "$PPID" "$TRAIN_WATCHDOG_PID" >> "$1"
exec sleep "$2"
`, { mode: 0o755 });
  if (managed) writeFileSync(supervisor, `
import { readFileSync, writeFileSync } from 'node:fs';
import { superviseTrainServe } from ${JSON.stringify(handoff)};
const queue = ${JSON.stringify(queue)};
process.exitCode = await superviseTrainServe({
  lock: queue + '.lock', versions: '', runningDir: '', runningId: 'source',
  directEntry: ${JSON.stringify(entry)}, args: process.argv.slice(2),
  startupTimeoutMs: ${fixture.startupMs}, handoffTimeoutMs: ${fixture.startupMs},
  requeueStalled(lines) {
    const before = readFileSync(queue, 'utf8');
    writeFileSync(queue, lines.map(({ pr, note }) => pr + '|' + note + '\\n').join('') + before);
  },
  ledger: () => {},
});
`);
  writeFileSync(entry, `
import { spawnSync } from 'node:child_process';
import { installCliShutdown, needsCliWatchdog, runCliWatchdog } from ${JSON.stringify(shutdown)};
import { trainWorker } from ${JSON.stringify(handoff)};
const args = process.argv.slice(2);
if (needsCliWatchdog(args)) {
  process.env.TRAIN_WATCHDOG_PID = String(process.pid);
  await runCliWatchdog({ relayIpc: ${managed} });
} else {
  installCliShutdown(args);
  if (${managed}) {
    const worker = trainWorker({ identity: 'source', installed: () => undefined, retryMs: ${fixture.startupMs}, ledger: () => {} });
    await worker.ready;
    worker.scanStart(${JSON.stringify([{ pr: Number(pr), note }])}, []);
  }
  let stopping = false;
  process.on('SIGTERM', () => { stopping = true; });
  while (!stopping) {
    spawnSync(${JSON.stringify(git)}, ${JSON.stringify([events, String(fixture.blockSeconds)])});
    await new Promise(resolve => setImmediate(resolve));
  }
  if (process.connected) process.disconnect();
}
`);
  const proc = Bun.spawn([process.execPath, managed ? supervisor : entry, 'land', 'train', 'serve'], {
    stdout: 'ignore', stderr: 'pipe', detached: true,
  });
  const stderr = new Response(proc.stderr).text();
  const pids = new Set<number>();
  let workerWatchdogPid: number | undefined;
  const readPids = () => {
    const row = readFileSync(events, 'utf8').trim().split('\n').at(-1);
    if (!row) return false;
    const [gitPid, schedulerPid, watchdogPid] = row.split(' ').map(Number);
    for (const pid of [gitPid, schedulerPid, watchdogPid]) if (pid > 1) pids.add(pid);
    workerWatchdogPid = watchdogPid || schedulerPid;
    return true;
  };
  let timeout: NodeJS.Timeout | number | undefined;
  try {
    const ready = await Promise.race([
      (async () => {
        const until = performance.now() + fixture.startupMs;
        while (performance.now() < until) {
          if (await Bun.file(events).exists() && readPids()) return true;
          await Bun.sleep(fixture.pollMs);
        }
        return false;
      })(),
      proc.exited.then(() => false),
    ]);
    if (!ready) throw new Error('Stub never entered synchronous Git');
    const started = performance.now();
    if (managed) process.kill(workerWatchdogPid!, 'SIGTERM');
    else proc.kill('SIGTERM');
    const stopped = await Promise.race([
      Promise.all([proc.exited, stderr]),
      new Promise<undefined>(resolve => { timeout = setTimeout(resolve, fixture.graceMs + fixture.deliveryMs); }),
    ]);
    return {
      code: stopped?.[0],
      elapsedMs: performance.now() - started,
      queue: readFileSync(queue, 'utf8'),
      expectedCode: 128 + constants.signals.SIGTERM,
      stderr: stopped?.[1] ?? '',
    };
  } finally {
    clearTimeout(timeout);
    if (await Bun.file(events).exists()) readPids();
    for (const pid of pids) {
      try { process.kill(pid, 'SIGKILL'); } catch { /* already exited */ }
    }
    try { process.kill(-proc.pid, 'SIGKILL'); } catch { /* already exited */ }
    await proc.exited;
    await stderr;
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TRAIN-SERVE-SHUTDOWN-WATCHDOG',
  title: 'SIGTERM stops the blocked train serve and preserves its queue',
  async run(ctx) {
    const outcome = await probeTrainServeShutdown(ctx.universeRoot);
    ctx.recorder.event('train-serve-shutdown-watchdog', outcome);
    if (outcome.code !== outcome.expectedCode || outcome.elapsedMs > shutdownFixture.graceMs ||
      outcome.queue !== shutdownFixture.queueLine + '\n') {
      return { ok: false, diff: JSON.stringify(outcome) };
    }
    const managed = await probeTrainServeShutdown(ctx.universeRoot, 'worker');
    ctx.recorder.event('train-worker-shutdown-watchdog', managed);
    if (managed.code !== managed.expectedCode || managed.elapsedMs > shutdownFixture.graceMs ||
      managed.queue !== [shutdownFixture.heldLine, shutdownFixture.queueLine, ''].join('\n')) {
      return { ok: false, diff: JSON.stringify(managed) };
    }
    return { ok: true };
  },
}];
