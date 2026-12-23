import { dlopen, FFIType } from 'bun:ffi';
import { appendFileSync, closeSync, ftruncateSync, mkdirSync, openSync, readFileSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { parse } from 'yaml';
import { cliBuildIdentity } from '../../version/build-stamp.js';

export function residentPolicy() {
  const raw = parse(readFileSync(join(import.meta.dir, '../../../graphs/policies/brain-relay-resident.yaml'), 'utf8'));
  const limit = (key: string, min: number, max: number) => {
    if (!Number.isFinite(raw[key])) throw new Error(`Invalid relay policy: ${key}`);
    return Math.max(min, Math.min(max, Math.floor(raw[key])));
  };
  return { age: limit('max_age_hours', 1, 720) * 3600000, drain: limit('drain_ms', 1, 120_000),
    bootstrapWait: limit('bootstrap_wait_ms', 1, 120_000), poll: limit('poll_ms', 50, 500),
    launchctl: limit('launchctl_ms', 100, 1500), verify: limit('verify_ms', 1, 6000), probe: limit('probe_ms', 50, 1000) };
}

export function relayBuild() {
  const { version, sha } = cliBuildIdentity();
  return { version, buildId: sha || version };
}
export type RelayStart = ReturnType<typeof relayBuild> & { startedAt: string; pid: number };
export type Health = RelayStart & { busy: boolean };
export function recordFact(dir: string, row: object) {
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, 'resident.jsonl'), JSON.stringify(row) + '\n');
}
export function draining(dir: string, pid = process.pid, now = Date.now()) {
  try {
    const mark = JSON.parse(readFileSync(join(dir, 'drain'), 'utf8'));
    return mark.pid === pid && mark.end > now;
  }
  catch { return false; }
}

type Flock = (fd: number, operation: number) => number;
let flock: Flock | null | undefined;
function osFlock(): Flock | null {
  if (flock !== undefined) return flock;
  for (const lib of ['/usr/lib/libSystem.B.dylib', 'libc.so.6']) {
    try { return (flock = dlopen(lib, { flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 } }).symbols.flock as Flock); } catch { /* the other system's library */ }
  }
  return (flock = null);
}
const SHARED = 1, EXCLUSIVE = 2, NO_WAIT = 4;
/** Where the swap of one user's relay agent is locked. launchd has one agent of that name per user, whatever state folder it serves. */
export const swapDir = (home: string) => join(home, 'Library', 'Caches', 'com.elanous.brain-relay');
/** One swap at a time. The kernel holds the lock for exactly as long as the swapping process lives, so there is no clock that could end
 *  before a slow swap does and no file left behind that a dead one still owns. The file itself stays: a new one would be a second lock. */
export function claimSwap(dir: string): (() => void) | null {
  mkdirSync(dir, { recursive: true });
  const lock = osFlock();
  if (!lock) return null;   // a swap that nothing guards does not start
  const fd = openSync(join(dir, 'swap'), 'a+');
  // A reader holds it for an instant (`swapping`), so one refusal is not yet another swap.
  for (let i = 0; lock(fd, EXCLUSIVE | NO_WAIT) !== 0; i++) {
    if (i >= 5) { closeSync(fd); return null; }
    Bun.sleepSync(20);
  }
  ftruncateSync(fd, 0); writeSync(fd, String(process.pid));
  return () => closeSync(fd);   // closing gives the lock back
}
/** The process that is swapping the relay now, or null. */
export function swapping(dir: string): number | null {
  let fd: number;
  try { fd = openSync(join(dir, 'swap'), 'r'); } catch { return null; }
  try {
    const lock = osFlock();
    return lock && lock(fd, SHARED | NO_WAIT) !== 0 ? Number(readFileSync(join(dir, 'swap'), 'utf8')) : null;
  } finally { closeSync(fd); }
}

export interface ResidentPorts {
  probe?: () => Health | null;
  sleep?: (ms: number) => void;
  now?: () => number;
  breach?: (detail: string) => void;
}

export function residentOps(stateDir: string, p: ResidentPorts) {
  const dir = join(stateDir, 'brain-relay');
  const policy = residentPolicy();
  const now = p.now ?? Date.now;
  const sleep = p.sleep ?? ((ms: number) => Bun.sleepSync(ms));
  const installed = relayBuild(); // resident --hq runs through the installed launcher on every tick
  const probe = p.probe ?? (() => {
    try {
      const [url, pid, row] = readFileSync(join(dir, 'url'), 'utf8').split('\n');
      if (!row || !url || !/^https?:\/\/[a-z0-9.:\[\]-]+\/?$/i.test(url)) return null;
      const endpoint = new URL('/v1/brain/relay/health', url);
      const r = spawnSync('curl', ['-q', '--noproxy', '*', '-fsS', endpoint.href], { encoding: 'utf8', timeout: policy.probe });
      if (r.status !== 0) return null;
      const start = JSON.parse(row) as RelayStart;
      const h = JSON.parse(r.stdout) as Pick<Health, 'pid' | 'startedAt' | 'busy'>;
      if (h.pid !== Number(pid) || h.pid !== start.pid || h.startedAt !== start.startedAt) return null;
      return typeof h.busy === 'boolean' && Number.isFinite(Date.parse(h.startedAt)) ? { ...start, busy: h.busy } : null;
    } catch { return null; }
  });
  const current = (h: Health) => h.buildId === installed.buildId && h.version === installed.version;
  function wait(end: number, ready: (h: Health) => boolean) {
    for (;;) {
      const h = probe();
      if (h && ready(h)) return true;
      const left = end - now();
      if (left <= 0) return false;
      sleep(Math.min(left, policy.poll));
    }
  }
  return {
    policy, sleep, now,
    check() {
      const h = probe();
      if (!h) return { resident: false, detail: 'relay unreachable or predates build reporting' };
      const defer = h.busy && now() - Date.parse(h.startedAt) < policy.age;
      return { resident: current(h) || defer, detail: `${h.version} ${h.buildId} since ${h.startedAt} · ${current(h) ? 'current' : defer ? 'stale, busy' : 'stale, reinstall'}` };
    },
    drain(pid?: number) {
      const end = now() + policy.drain;
      mkdirSync(dir, { recursive: true });
      if (pid) writeFileSync(join(dir, 'drain'), JSON.stringify({ pid, end }));
      const idle = wait(end, h => !h.busy);
      recordFact(dir, { event: 'drain', at: new Date(now()), idle });
    },
    verify: (oldPid?: number) => wait(now() + policy.verify, h => current(h) && h.pid !== oldPid),
    fail(detail: string) {
      try { recordFact(dir, { event: 'install-failed', at: new Date(now()), detail, ...installed }); }
      catch (e) { detail += ` · fact failed: ${e}`; }
      try {
        if (p.breach) p.breach(detail);
        else {
          const store = (require('../../msg/msg-store.js') as typeof import('../../msg/msg-store.js')).openMsgStore();
          try { store.post({ from: 'RES', to: 'GUARDIAN', kind: 'request', intent: 'request',
            body: `Brain relay availability breach: ${detail}. Check serve.log and retry eln brain relay install --hq.` }); }
          finally { store.close(); }
        }
      } catch (e) { detail += ` · GUARDIAN notification failed: ${e}`; }
      return { ok: false, detail };
    },
    probe,
  };
}
