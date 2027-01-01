import { dlopen, FFIType } from 'bun:ffi';
import { appendFileSync, closeSync, existsSync, ftruncateSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { parse } from 'yaml';
import { cliBuildIdentity } from '../../version/build-stamp.js';

export function residentPolicy() {
  const raw = parse(readFileSync(join(import.meta.dir, '../../../graphs/policies/brain-relay-resident.yaml'), 'utf8'));
  const limit = (key: string, min: number, max: number) => {
    if (!Number.isFinite(raw[key])) throw new Error(`Invalid relay policy: ${key}`);
    return Math.max(min, Math.min(max, Math.floor(raw[key])));
  };
  return { age: limit('max_age_hours', 1, 720) * 3600000, staleAlert: limit('stale_alert_ms', 1, 86_400_000), drain: limit('drain_ms', 1, 120_000),
    bootstrapWait: limit('bootstrap_wait_ms', 1, 120_000), poll: limit('poll_ms', 50, 500),
    launchctl: limit('launchctl_ms', 100, 1500), verify: limit('verify_ms', 1, 30_000), probe: limit('probe_ms', 50, 5000),
    stuckAfter: limit('stuck_after_ms', 60_000, 7_200_000), overlapMax: limit('overlap_max_ms', 100, 7_200_000), takeConfirm: limit('take_confirm_ms', 100, 60_000) };
}

export function relayBuild() {
  const { version, sha } = cliBuildIdentity();
  return { version, buildId: sha || version };
}
export type RelayStart = ReturnType<typeof relayBuild> & { startedAt: string; pid: number };
export type Health = RelayStart & { busy: boolean; running?: number };
export function recordFact(dir: string, row: object) {
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, 'resident.jsonl'), JSON.stringify(row) + '\n');
}
export interface RelayPeerInfo {
  pid: number;
  gen: number;
  buildId: string;
  handoverUrl: string;
  startedAt: string;
  mainListening: boolean;
  running: number;
  parkedKeys: string[];
  occupancy: { backend: Record<string, number>; payer: Record<string, number>; capsule?: Record<string, number>; groups?: Record<string, Record<string, number>> };
  updatedAt: string;
}

export function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
}

export function readCurrentGen(dir: string): number | null {
  try {
    const n = Number(readFileSync(join(dir, 'current-gen'), 'utf8').trim());
    return Number.isInteger(n) && n >= 0 ? n : null;
  } catch { return null; }
}

export function writeCurrentGen(dir: string, gen: number): void {
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `current-gen.tmp.${process.pid}`);
  writeFileSync(tmp, `${gen}\n`);
  renameSync(tmp, join(dir, 'current-gen'));
}

/** A generation listens for the others on this computer only; a key is sent to no other address, whatever a peer file says. */
export const isHandoverUrl = (url: string): boolean => /^http:\/\/127\.0\.0\.1:\d{1,5}\/?$/.test(url);
export const PROOF_PARAM = 'prove';
/** What only a relay that holds this host's key can say about itself. The asker picks `nonce`, so an old answer proves nothing. */
export const generationProof = (token: string, nonce: string, pid: number, gen: number): string =>
  createHmac('sha256', token).update(`${nonce}:${pid}:${gen}`).digest('hex');
/** S: a peer file names a process and a port. C: that process may be gone and its port another program's. Q: may the caller's key go there?
 *  A: only after the answer there names the same process and generation and proves the key without showing it. */
export function provesGeneration(h: { pid?: unknown; gen?: unknown; proof?: unknown } | null | undefined, token: string, nonce: string, want: { pid: number; gen: number }): boolean {
  if (!h || h.pid !== want.pid || h.gen !== want.gen || typeof h.proof !== 'string') return false;
  const said = Buffer.from(h.proof), right = Buffer.from(generationProof(token, nonce, want.pid, want.gen));
  return said.length === right.length && timingSafeEqual(said, right);
}

export const peersDir = (dir: string) => join(dir, 'peers');

export function writePeerInfo(dir: string, info: RelayPeerInfo): void {
  const pd = peersDir(dir);
  mkdirSync(pd, { recursive: true });
  const tmp = join(pd, `${info.pid}.json.tmp.${process.pid}`);
  writeFileSync(tmp, JSON.stringify(info) + '\n');
  renameSync(tmp, join(pd, `${info.pid}.json`));
}

export function removePeerInfo(dir: string, pid: number): void {
  try { rmSync(join(peersDir(dir), `${pid}.json`), { force: true }); } catch { /* gone */ }
}

export function readAllPeers(dir: string): RelayPeerInfo[] {
  const pd = peersDir(dir);
  let names: string[];
  try { names = readdirSync(pd); } catch { return []; }
  const out: RelayPeerInfo[] = [];
  for (const name of names) {
    if (!name.endsWith('.json') || name.includes('.tmp.')) continue;
    try {
      const p = JSON.parse(readFileSync(join(pd, name), 'utf8')) as RelayPeerInfo;
      if (p && typeof p.pid === 'number' && typeof p.gen === 'number' && typeof p.handoverUrl === 'string' && isHandoverUrl(p.handoverUrl)) out.push(p);
    } catch { /* torn or removed */ }
  }
  return out;
}

export interface PinnedRelayBuild {
  versionDir: string;
  cliPath: string;
  version: string;
  buildId: string;
  selectedAt: string;
}

export const pinnedBuildPath = (stateDir: string) => join(stateDir, 'brain-relay', 'pinned.json');

export function readPinnedBuild(stateDir: string): { kind: 'none' } | { kind: 'pinned'; pin: PinnedRelayBuild } | { kind: 'corrupt'; detail: string } {
  const path = pinnedBuildPath(stateDir);
  if (!existsSync(path)) return { kind: 'none' };
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<PinnedRelayBuild> | null;
    if (!parsed || typeof parsed !== 'object') return { kind: 'corrupt', detail: 'pinned.json is not an object' };
    const { versionDir, cliPath, version, buildId, selectedAt } = parsed;
    if (
      typeof versionDir !== 'string' || !versionDir.trim()
      || typeof cliPath !== 'string' || !cliPath.trim()
      || typeof version !== 'string' || !version.trim()
      || typeof buildId !== 'string' || !buildId.trim()
      || typeof selectedAt !== 'string' || !selectedAt.trim()
    ) {
      return { kind: 'corrupt', detail: 'pinned.json is missing required build fields' };
    }
    return { kind: 'pinned', pin: { versionDir, cliPath, version, buildId, selectedAt } };
  } catch (e) {
    return { kind: 'corrupt', detail: `pinned.json unreadable: ${e instanceof Error ? e.message : String(e)}` };
  }
}

export function writePinnedBuild(stateDir: string, pin: PinnedRelayBuild): void {
  const dir = join(stateDir, 'brain-relay');
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `pinned.${process.pid}.${Date.now()}.tmp`);
  writeFileSync(tmp, JSON.stringify(pin, null, 2) + '\n');
  renameSync(tmp, pinnedBuildPath(stateDir));
}

export function clearPinnedBuild(stateDir: string): void {
  rmSync(pinnedBuildPath(stateDir), { force: true });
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
  installed?: { version: string; buildId: string };
}

export function residentOps(stateDir: string, p: ResidentPorts) {
  const dir = join(stateDir, 'brain-relay');
  const policy = residentPolicy();
  const now = p.now ?? Date.now;
  const sleep = p.sleep ?? ((ms: number) => Bun.sleepSync(ms));
  const installed = p.installed ?? relayBuild(); // resident --hq runs through the installed launcher on every tick
  const probe = p.probe ?? (() => {
    try {
      const [url, pid, row] = readFileSync(join(dir, 'url'), 'utf8').split('\n');
      if (!row || !url || !/^https?:\/\/[a-z0-9.:\[\]-]+\/?$/i.test(url)) return null;
      const endpoint = new URL('/v1/brain/relay/health', url);
      const r = spawnSync('curl', ['-q', '--noproxy', '*', '-fsS', endpoint.href], { encoding: 'utf8', timeout: policy.probe });
      if (r.status !== 0) return null;
      const start = JSON.parse(row) as RelayStart;
      const h = JSON.parse(r.stdout) as Pick<Health, 'pid' | 'startedAt' | 'busy' | 'running'>;
      if (h.pid !== Number(pid) || h.pid !== start.pid || h.startedAt !== start.startedAt) return null;
      return typeof h.busy === 'boolean' && Number.isFinite(Date.parse(h.startedAt))
        ? { ...start, busy: h.busy, ...(typeof h.running === 'number' ? { running: h.running } : {}) }
        : null;
    } catch { return null; }
  });
  const matches = (h: Health, target: { version: string; buildId: string }) => h.buildId === target.buildId && h.version === target.version;
  function notify(detail: string) {
    if (p.breach) return p.breach(detail);
    const store = (require('../../msg/msg-store.js') as typeof import('../../msg/msg-store.js')).openMsgStore();
    try { store.post({ from: 'RES', to: 'GUARDIAN', kind: 'request', intent: 'request',
      body: `Brain relay availability breach: ${detail}. Check serve.log and retry eln brain relay install --hq.` }); }
    finally { store.close(); }
  }
  function staleObservation(h: Health, expected: { version: string; buildId: string }, current: boolean): string {
    const release = claimSwap(join(dir, 'stale-lock'));
    if (!release) return ' · stale tracking unavailable: lock busy';
    try {
      const path = join(dir, 'stale.json');
      if (current) { rmSync(path, { force: true }); return ''; }
      let row: { version: string; buildId: string; since: number; alerted: boolean } | undefined;
      try {
        const raw = JSON.parse(readFileSync(path, 'utf8'));
        if (typeof raw.version !== 'string' || typeof raw.buildId !== 'string' || !Number.isFinite(raw.since) || typeof raw.alerted !== 'boolean') throw new Error('invalid stale observation');
        row = raw;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      }
      if (!row || row.version !== expected.version || row.buildId !== expected.buildId) {
        row = { ...expected, since: now(), alerted: false };
      }
      if (!row.alerted && now() - row.since >= policy.staleAlert) {
        notify(`Relay ${h.version} ${h.buildId} remains outdated since ${new Date(row.since).toISOString()}; expected ${expected.version} ${expected.buildId}`);
        row.alerted = true;
      }
      mkdirSync(dir, { recursive: true });
      const tmp = join(dir, `stale.${process.pid}.tmp`);
      writeFileSync(tmp, JSON.stringify(row) + '\n');
      renameSync(tmp, path);
      return '';
    } catch (e) { return ` · stale tracking failed: ${String(e)}`; }
    finally { release(); }
  }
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
      const pinState = readPinnedBuild(stateDir);
      if (pinState.kind === 'corrupt') {
        return { resident: false, detail: `${h.version} ${h.buildId} since ${h.startedAt} · ${pinState.detail}` };
      }
      const expected = pinState.kind === 'pinned' ? { version: pinState.pin.version, buildId: pinState.pin.buildId } : installed;
      const isCurrent = matches(h, expected);
      const tag = pinState.kind === 'pinned' ? `current (pinned ${pinState.pin.versionDir})` : 'current';
      const observation = staleObservation(h, expected, isCurrent);
      return { resident: isCurrent, detail: `${h.version} ${h.buildId} since ${h.startedAt} · ${isCurrent ? tag : 'stale, reinstall'}${observation}` };
    },
    drain(pid?: number) {
      const end = now() + policy.drain;
      mkdirSync(dir, { recursive: true });
      if (pid) writeFileSync(join(dir, 'drain'), JSON.stringify({ pid, end }));
      const idle = wait(end, h => !h.busy);
      recordFact(dir, { event: 'drain', at: new Date(now()), idle });
    },
    verify: (oldPid?: number, target?: { version: string; buildId: string }) => wait(now() + policy.verify, h => matches(h, target ?? installed) && h.pid !== oldPid),
    fail(detail: string) {
      try { recordFact(dir, { event: 'install-failed', at: new Date(now()), detail, ...installed }); }
      catch (e) { detail += ` · fact failed: ${e}`; }
      try { notify(detail); }
      catch (e) { detail += ` · GUARDIAN notification failed: ${e}`; }
      return { ok: false, detail };
    },
    probe,
  };
}
