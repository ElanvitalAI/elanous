import { once } from 'node:events';
import { delimiter, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { appendLoopLog } from './loop-log.js';
import type { OwnGroupDeps } from './tick-own-group.js';
import { psProcessStartMs, START_TOLERANCE_MS } from '../process/ps-start.js';

// Detached children lead their own session. A leader can exit before its
// grandchildren. Keep counting the group, but never signal a recycled PID.
export function tickAlive(pid: number, started: string, platform = process.platform,
  probe: (id: number) => boolean = (id: number) => process.kill(id, 0), start = psProcessStartMs, stopping = false) {
  if (!Number.isSafeInteger(pid) || pid <= 1) return false;
  if (platform === 'win32') {
    try { return probe(pid); } catch (e) { return (e as NodeJS.ErrnoException).code !== 'ESRCH'; }
  }
  try { probe(-pid); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ESRCH') return false;
    return !stopping;
  }
  const actual = start(pid);
  if (actual !== null) return Math.abs(actual - Date.parse(started)) <= START_TOLERANCE_MS;
  // Some init processes leave zombies in the group. They consume no slot.
  const ps = spawnSync('ps', ['-A', '-o', 'pid=,pgid=,stat='], { encoding: 'utf8', timeout: START_TOLERANCE_MS });
  if (ps.status !== 0) return !stopping;
  const members = ps.stdout.split('\n').map(line => line.trim().split(/\s+/))
    .filter(([, group, stat]) => Number(group) === pid && stat && !stat.startsWith('Z'));
  if (stopping && members.some(([id]) => Number(id) === pid)) return false; // unreadable leader identity
  return members.length > 0;
}

// A pass can check the same six holders hundreds of times. Cache verified
// birth times for that pass only. Group existence is always probed anew.
export function tickProbe() {
  const births = new Map<number, number>();
  return (pid: number, at: string) => tickAlive(pid, at, process.platform, undefined, id => {
    const start = births.get(id) ?? psProcessStartMs(id);
    if (start !== null) births.set(id, start);
    return start;
  });
}

export function stopTick(pid: number, started: string) {
  if (!tickAlive(pid, started, process.platform, undefined, undefined, true)) return 'gone or unverified';
  try {
    if (process.platform === 'win32') process.kill(pid);
    else process.kill(-pid, 'SIGKILL');
    return 'stopped tick group';
  } catch (error) { return `stop failed: ${error}`; }
}

// Both scheduler doors detach with closed stdio and no extra descriptors.
/** A cron tick starts with PATH=/usr/bin:/bin, so `lsof` and `sysctl` were «not found» in every scheduled run: the worktree reclaimer
 *  read «process cwd unknown» and removed nothing in 28 straight runs (12-14 → 12-21). Existing entries keep their order. */
export const withSystemDirs = (path: string | undefined): string =>
  [...new Set([...(path ?? '').split(delimiter).filter(Boolean), '/usr/sbin', '/sbin'])].join(delimiter);

/** `ownGroup` — the graph whose run gets a CPU share of its own (tick-spawn.yaml own_cpu_group). It starts the ordinary way where that cannot be had. */
export async function spawnTick(pinned: string, stateRoot: string, args: string[], ownGroup?: string, groupDeps?: OwnGroupDeps) {
  const { spawnElanous, elanousInvocation } = await import('../instance/spawn-elanous.js');
  if (ownGroup) {
    const { startInOwnGroup } = await import('./tick-own-group.js');
    const inv = elanousInvocation(['loop', 'trigger', ...args, '--state-root', stateRoot],
      { bin: join(pinned, 'bin', 'elanous.mjs'), cwd: pinned, stateDir: stateRoot, env: { ...process.env, PATH: withSystemDirs(process.env.PATH) } });
    const own = await startInOwnGroup(ownGroup, { ...inv, cwd: pinned }, groupDeps);
    if (typeof own !== 'string') return own;
// The line is a help to the reader: a log that cannot be written never keeps the round from running.
    try { appendLoopLog('graph-trigger-tick', `${JSON.stringify({ at: new Date().toISOString(), graph: ownGroup, ownCpuGroup: 'not used', why: own })}\n`, stateRoot); }
    catch (error) { console.warn(`${ownGroup}: started as a child of this tick (${own})`, error); }
  }
  const child = spawnElanous(['loop', 'trigger', ...args, '--state-root', stateRoot],
    { bin: join(pinned, 'bin', 'elanous.mjs'), cwd: pinned, stateDir: stateRoot, env: { ...process.env, ...(process.platform === 'win32' ? {} : { PATH: withSystemDirs(process.env.PATH) }), ...(ownGroup ? { ELANOUS_TICK_NO_RESIDENT: '1' } : {}) }, detached: true, stdio: 'ignore' });
  await once(child, 'spawn'); // rejects on asynchronous spawn error
  child.unref();
  const pid = child.pid;
  if (!pid) throw new Error('tick child has no pid');
  const started = process.platform === 'win32' ? null : psProcessStartMs(pid);
  return { pid, pidStartedAt: new Date(started ?? Date.now()).toISOString() };
}
