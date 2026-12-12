import { readFileSync } from 'node:fs';
import { fleetKeepalivePrelude, keepalivePolicy as policy } from '../../../../scripts/__fixtures__/fleet-node-keepalive.js';
import { NEIGHBOR_SWEEP_DEADLINE_MS, runBounded } from '../../../harness/neighbor-sweep.js';
import { isPidAlive } from '../../../process/pid-liveness.js';
import type { SimWorldScenario } from '../types.js';

export async function probeKeepalive(configDir: string, timeout: boolean) {
  const keepalive = `setInterval(() => {}, ${policy.keepalive_ms})`;
  const parent = `
    const { spawn } = require('node:child_process');
    const child = spawn(process.execPath, ['-e', ${JSON.stringify(keepalive)}], { stdio: 'ignore' });
    child.on('spawn', () => {
      require('node:fs').writeFileSync(process.argv[1], String(child.pid));
      ${timeout ? keepalive : 'child.unref()'}
    });
  `;
  const pidFile = `${configDir}/${timeout ? 'timeout' : 'exit'}-keepalive.pid`;
  const deadlineAt = Date.now() + (timeout ? policy.probe_budget_ms : NEIGHBOR_SWEEP_DEADLINE_MS);
  await Bun.write(pidFile, '');
  let pid = NaN;
  try {
    const result = await runBounded('node', ['-e', parent, pidFile], { cwd: configDir, deadlineAt });
    pid = Number(readFileSync(pidFile, 'utf8'));
    const spawned = Number.isSafeInteger(pid) && pid > 0;
    const until = Date.now() + policy.probe_budget_ms;
    while (spawned && isPidAlive(pid) && Date.now() < until) await Bun.sleep(policy.probe_interval_ms);
    return { spawned, alive: spawned && isPidAlive(pid), code: result.code, timedOut: result.timedOut };
  } finally {
    if (Number.isSafeInteger(pid) && pid > 0 && isPidAlive(pid)) {
      try { process.kill(pid, 'SIGKILL'); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
      }
    }
  }
}

export async function probeFleetOwnerExit(configDir: string) {
  const fixture = fleetKeepalivePrelude + `
    fs.writeSync(1, JSON.stringify([process.pid, c.pid]));
  `;
  const owner = `
    const { spawn } = require('node:child_process');
    const fixture = spawn(process.execPath, ['-e', ${JSON.stringify(fixture)}, String(process.pid)],
      { stdio: ['ignore', 'pipe', 'ignore'] });
    fixture.stdout.once('data', data => {
      require('node:fs').writeSync(1, data);
      process.exit(0);
    });
  `;
  const child = Bun.spawn(['node', '-e', owner], { cwd: configDir, stdout: 'pipe', stderr: 'inherit' });
  const output = await new Response(child.stdout).text();
  const ownerExit = await child.exited;
  const pids = JSON.parse(output) as number[];
  const until = Date.now() + policy.probe_budget_ms;
  try {
    while (pids.some(isPidAlive) && Date.now() < until) await Bun.sleep(policy.probe_interval_ms);
    return { ownerExit, spawned: pids.length, ownersLeft: pids.filter(isPidAlive).length };
  } finally {
    for (const pid of pids.filter(isPidAlive)) {
      try { process.kill(pid, 'SIGKILL'); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
      }
    }
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ORPHAN-NODE-KEEPALIVE-LEAK',
  title: 'Bounded command reaps its Node keepalive descendant on exit and timeout',
  async run(ctx) {
    const exit = await probeKeepalive(ctx.universeRoot, false);
    const timeout = await probeKeepalive(ctx.universeRoot, true);
    const ordinary = await runBounded('node', ['-e', 'process.stdout.write("ordinary")'], {
      cwd: ctx.universeRoot, deadlineAt: Date.now() + NEIGHBOR_SWEEP_DEADLINE_MS,
    });
    const preserved = ordinary.code === 0 && ordinary.stdout === 'ordinary' && !ordinary.timedOut && !ordinary.error;
    const fleet = await probeFleetOwnerExit(ctx.universeRoot);
    const observed = { exit, timeout, preserved, fleet };
    ctx.recorder.event('bounded.keepalive', observed);
    if (exit.spawned && !exit.alive && exit.code === 0 && !exit.timedOut
        && timeout.spawned && !timeout.alive && timeout.timedOut && preserved
        && fleet.ownerExit === 0 && fleet.spawned === 2 && fleet.ownersLeft === 0) return { ok: true };
    return { ok: false, reason: 'bounded-keepalive-cleanup', diff: JSON.stringify(observed) };
  },
}];
