/**
 * RES-READY-POOL-RESERVATION (대표 11-25 22:3x «resource-kingdom GRAPHS first — don't hand-maintain machines»).
 *
 * The state the three RES condition-trigger graphs (graphs/triggers/res-*.yaml) read and write. Pure file state under
 * one root (`{seatState}/RES/graph-state` by default) so the sim world, the test universe and live share the code:
 *   leases.json        — burst leases {host, ttl, budget, reason, requester} and their lifecycle
 *   ready.json         — per burst host: last verified ready state (age > maxAge or never = stale)
 *   reservation.json   — msb1 release reservation (non-release pregate slots on msb1 → 1)
 *   burst-hosts.json   — hosts a lease registered as pregate hosts (caps), read by pregate auto-select
 *   rail-permits/<h>.json — the rail window permit THIS graph issues (replaces the hand-written REL file)
 *   receipts.jsonl     — one line per lease/ready/reservation transition (start · stop · cost)
 * Every write is atomic (tmp + rename). Nothing here touches a machine: actuators live in res-nodes.ts.
 */
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadDrainStopPolicy } from './vm-actuator-one.js';

/** BURST-POOL-FROM-REGISTRY (12-06: res-burst-lease failed 8 runs in a row — the ready pool kept starting gcp1, a host the registry
 *  no longer holds, from an office literal list; each run started a paid VM, waited for an ssh that never came and stopped it):
 *  the burst pool = the GUARDIAN host registry's active hosts with role burst (kit/resource-facts · graphs/policies/host-registry.yaml).
 *  Unreadable registry → [] (no burst run is ever started on a guess). */
export function burstPoolHosts(read: () => ReadonlyArray<{ host: string; roles: readonly string[]; state?: string }> = () => {
  const f = (require('../kit/resource-facts/index.js') as typeof import('../kit/resource-facts/index.js')).resourceFacts({ allowFallback: false });
  return f.registryRead === false ? [] : f.hosts;
}): string[] {
  try { return read().filter(f => f.roles.includes('burst') && (f.state ?? 'active') === 'active').map(f => f.host); } catch { return []; }
}
export const READY_MAX_AGE_DAYS = 7;
/** A lease past ttl is stopped no later than ttl + this, even with an inflight pregate (fallback). */
export const DRAIN_GRACE_MIN = 15;
/** Release reservation stays at most publish + this after the release graph clock (max_wait fallback). */
export const RESERVATION_TAIL_MIN = 45;
/** Pre-cut phase opens this long before cutAt. */
export const PRE_CUT_LEAD_MIN = 120;

export type LeaseState = 'requested' | 'active' | 'draining' | 'stopped' | 'failed';
export interface Lease {
  id: string; host: string; ttlMin: number; budgetUsd: number | null; reason: string; requester: string;
  state: LeaseState; requestedAt: string; startedAt?: string; endsAt?: string; stoppedAt?: string;
  requesterDone?: boolean; adopted?: boolean; ratePerHourUsd?: number | null; note?: string;
  /** GUARDIAN-FULL-ELAN: why a start failed (graphs/policies/vm-organs.yaml start_failure reason word) */
  failReason?: string;
  /** Local/LAN capacity lease: no cloud start/stop — the graph only registers and drains it. */
  local?: boolean;
  /** CANVAS-PORT-MANAGED-POD: a weave node holds this lease — the node starts and stops the pod itself (src/graph-v2/managed-pod-port.ts);
   *  the burst graph never activates, registers or drains it. */
  owner?: 'weave-node';
  /** BURST-DRAIN-STUCK-HOST-BLOCKS-REST: consecutive failed stop attempts, timestamps, and one-time owner escalation marker. */
  stopFailures?: number;
  lastStopFailedAt?: string;
  stopAttemptAt?: string;
  stopEscalatedAt?: string;
}
export interface ReadyRow { host: string; state: 'ready' | 'failed'; verifiedAt: string; evidence: string; sha?: string | null }
export interface Reservation { active: boolean; host: 'msb1'; nonReleaseSlots: number; phase: ReleasePhase; version: string | null; since: string; until?: string | null }
export interface RailPermit { issuer: 'res-graph'; leaseId: string; host: string; start: string; end: string; graph: string }
export type ReleasePhase = 'pre-cut' | 'window' | 'idle';

export function resRoot(seatState: string): string { return join(seatState, 'RES', 'graph-state'); }

function readJson<T>(path: string, fallback: T): T {
  if (!existsSync(path)) return fallback;
  try { return JSON.parse(readFileSync(path, 'utf8')) as T; } catch { return fallback; }
}
function writeJson(path: string, value: unknown): void {
  mkdirSync(join(path, '..'), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 1)}\n`, { mode: 0o600 });
  renameSync(tmp, path);
}

export const leasesPath = (root: string) => join(root, 'leases.json');
export const leasesLockPath = (root: string) => join(root, 'leases.lock');
export const readyPath = (root: string) => join(root, 'ready.json');
export const reservationPath = (root: string) => join(root, 'reservation.json');
export const burstHostsPath = (root: string) => join(root, 'burst-hosts.json');
export const permitPath = (root: string, host: string) => join(root, 'rail-permits', `${host}.json`);

export class LeaseLockError extends Error {
  readonly code = 'LEASE_LOCK_CONTENTION';
  constructor(message: string) {
    super(message);
    this.name = 'LeaseLockError';
  }
}

/** Exclusive atomic directory lock around lease read-modify-write; fails closed on contention (never steals an active lock). */
export function withLeaseLock<T>(root: string, holder: string, fn: () => T): T {
  mkdirSync(root, { recursive: true });
  const lockDir = leasesLockPath(root);
  try {
    mkdirSync(lockDir);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'EEXIST') throw new LeaseLockError(`leases.lock held (${lockDir})`);
    throw err;
  }
  try {
    writeFileSync(join(lockDir, 'owner.json'), `${JSON.stringify({ holder, pid: process.pid, at: new Date().toISOString() })}\n`, { mode: 0o600 });
    return fn();
  } finally {
    rmSync(lockDir, { recursive: true, force: true });
  }
}

export function loadLeases(root: string): Lease[] { return readJson<Lease[]>(leasesPath(root), []); }
/** Strict lease reader: throws on corrupt JSON instead of silently returning [] and overwriting live leases. */
export function loadLeasesStrict(root: string): Lease[] {
  const path = leasesPath(root);
  if (!existsSync(path)) return [];
  const parsed = JSON.parse(readFileSync(path, 'utf8')) as unknown;
  if (!Array.isArray(parsed)) throw new Error(`corrupt leases.json: expected array at ${path}`);
  return parsed as Lease[];
}
export function saveLeases(root: string, leases: Lease[]): void { writeJson(leasesPath(root), leases); }
export function loadReady(root: string): Record<string, ReadyRow> { return readJson<Record<string, ReadyRow>>(readyPath(root), {}); }
export function loadReservation(root: string): Reservation | null { return readJson<Reservation | null>(reservationPath(root), null); }

export function receipt(root: string, row: Record<string, unknown>, now: Date): void {
  mkdirSync(root, { recursive: true });
  appendFileSync(join(root, 'receipts.jsonl'), `${JSON.stringify({ at: now.toISOString(), ...row })}\n`);
}

const LIVE: LeaseState[] = ['requested', 'active', 'draining'];

/** RES-LEASE-STALE-SUPERSEDE: true when a `requested` or `active` lease has passed its TTL / endsAt. */
export function isLeaseExpired(lease: Lease, now: Date): boolean {
  const nowMs = now.getTime();
  if (lease.state === 'requested') {
    const reqMs = Date.parse(lease.requestedAt);
    return Number.isFinite(reqMs) && reqMs + lease.ttlMin * 60_000 <= nowMs;
  }
  if (lease.state === 'active') {
    const endMs = lease.endsAt
      ? Date.parse(lease.endsAt)
      : Date.parse(lease.startedAt ?? lease.requestedAt) + lease.ttlMin * 60_000;
    return Number.isFinite(endMs) && endMs <= nowMs;
  }
  return false;
}

/** True when `lease` is currently live (not stopped/failed, and when `now` is given, not past TTL). */
export function isLeaseLiveAt(lease: Lease, now?: Date): boolean {
  if (!LIVE.includes(lease.state)) return false;
  return now ? !isLeaseExpired(lease, now) : true;
}

/** Pure helper: true when a new start/adopt on the same host may supersede an existing lease (unactivated or expired). */
export function isLeaseSupersedeable(lease: Lease, now: Date): boolean {
  if (lease.state === 'requested') return true;
  if (lease.state === 'active' && isLeaseExpired(lease, now)) return true;
  return false;
}

/** Auto-expire any `requested` leases past `requestedAt + ttlMin`. Returns the expired lease IDs. */
export function expireStaleRequestedLeases(root: string, now: Date): string[] {
  const leases = loadLeases(root);
  const expiredIds: string[] = [];
  for (const lease of leases) {
    if (lease.state === 'requested' && isLeaseExpired(lease, now)) {
      lease.state = 'stopped';
      lease.stoppedAt = now.toISOString();
      lease.note = 'auto-expired: requested past ttl';
      expiredIds.push(lease.id);
      receipt(root, { kind: 'lease-expired', lease: lease.id, host: lease.host, prevState: 'requested' }, now);
    }
  }
  if (expiredIds.length > 0) saveLeases(root, leases);
  return expiredIds;
}

export function liveLease(leases: Lease[], host: string, now?: Date): Lease | undefined {
  return leases.find(l => l.host === host && isLeaseLiveAt(l, now));
}

function supersedeStaleOnHost(root: string, leases: Lease[], host: string, newLeaseId: string, now: Date): void {
  for (const lease of leases) {
    if (lease.state === 'requested' && isLeaseExpired(lease, now)) {
      lease.state = 'stopped';
      lease.stoppedAt = now.toISOString();
      lease.note = 'auto-expired: requested past ttl';
      receipt(root, { kind: 'lease-expired', lease: lease.id, host: lease.host, prevState: 'requested' }, now);
    }
  }
  for (const lease of leases) {
    if (lease.host !== host || !LIVE.includes(lease.state)) continue;
    if (isLeaseSupersedeable(lease, now)) {
      const prevState = lease.state;
      lease.state = 'stopped';
      lease.stoppedAt = now.toISOString();
      lease.note = `superseded by ${newLeaseId}`;
      receipt(root, { kind: 'lease-superseded', lease: lease.id, supersededBy: newLeaseId, host: lease.host, prevState }, now);
    }
  }
}

/** LEASE-ACTIVATION-STUCK (12-01 14:58): two ready-pool runs in one minute minted the same id (R-gcp2-20261126T1032 ×2) —
 *  every update hit the first (already stopped) row, the second stayed «active» forever, and the route's due[0] drained it
 *  every run, so no requested lease was ever activated. Ids are unique now: a minute stamp, then -2 · -3 … on a collision. */
export function mintLeaseId(leases: readonly Lease[], prefix: 'L' | 'R', host: string, at: Date): string {
  const base = `${prefix}-${host}-${at.toISOString().replace(/[-:]/g, '').slice(0, 13)}`;
  const taken = new Set(leases.map(l => l.id));
  if (!taken.has(base)) return base;
  for (let n = 2; ; n += 1) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
}

export function requestLease(root: string, input: { host: string; ttlMin: number; budgetUsd?: number | null; reason: string; requester: string; ratePerHourUsd?: number | null; owner?: Lease['owner'] }, now: Date): Lease {
  if (!input.reason.trim()) throw new Error('lease needs --reason');
  if (!(input.ttlMin > 0 && input.ttlMin <= 24 * 60)) throw new Error('ttl must be within (0, 24h]');
  const leases = loadLeases(root);
  const newId = mintLeaseId(leases, 'L', input.host, now);
  supersedeStaleOnHost(root, leases, input.host, newId, now);
  const open = liveLease(leases, input.host, now);
  if (open) throw new Error(`${input.host} already has lease ${open.id} (${open.state})`);
  const lease: Lease = { id: newId, host: input.host, ttlMin: input.ttlMin,
    budgetUsd: input.budgetUsd ?? null, reason: input.reason, requester: input.requester, state: 'requested', requestedAt: now.toISOString(),
    ratePerHourUsd: input.ratePerHourUsd ?? null, ...(input.owner ? { owner: input.owner } : {}) };
  saveLeases(root, [...leases, lease]);
  receipt(root, { kind: 'lease-requested', lease: lease.id, host: lease.host, ttlMin: lease.ttlMin, reason: lease.reason, requester: lease.requester, ...(input.owner ? { owner: input.owner } : {}) }, now);
  return lease;
}

/** Adopt a lease that was started by hand (tonight's aws1): it becomes an active lease the graph drains at endsAt. */
export function adoptLease(root: string, input: { host: string; startedAt: string; endsAt: string; reason: string; requester: string; budgetUsd?: number | null; ratePerHourUsd?: number | null }, now: Date): Lease {
  const start = Date.parse(input.startedAt); const end = Date.parse(input.endsAt);
  if (Number.isNaN(start) || Number.isNaN(end) || end <= start) throw new Error('adopt needs --started-at < --ends-at (ISO)');
  const leases = loadLeases(root);
  const newId = mintLeaseId(leases, 'L', input.host, new Date(start));
  supersedeStaleOnHost(root, leases, input.host, newId, now);
  const open = liveLease(leases, input.host, now);
  if (open) throw new Error(`${input.host} already has lease ${open.id} (${open.state})`);
  const lease: Lease = { id: newId, host: input.host,
    ttlMin: Math.round((end - start) / 60_000), budgetUsd: input.budgetUsd ?? null, reason: input.reason, requester: input.requester, state: 'active',
    requestedAt: new Date(start).toISOString(), startedAt: new Date(start).toISOString(), endsAt: new Date(end).toISOString(), adopted: true,
    ratePerHourUsd: input.ratePerHourUsd ?? null };
  saveLeases(root, [...leases, lease]);
  registerBurstHost(root, lease);
  issuePermit(root, lease, 'res-burst-lease');
  receipt(root, { kind: 'lease-adopted', lease: lease.id, host: lease.host, endsAt: lease.endsAt, reason: lease.reason }, now);
  return lease;
}

/** The requester says it is done → the graph drains on its next tick. A lease never started (requested) is cancelled at once:
 *  nothing runs to drain, and «requested ⊕ done» used to be activated anyway (dueLeases) — the VM the requester gave back. */
export function markRequesterDone(root: string, hostOrId: string, now: Date): Lease {
  const leases = loadLeases(root);
  const lease = leases.find(l => (l.id === hostOrId || l.host === hostOrId) && LIVE.includes(l.state));
  if (!lease) throw new Error(`no live lease for ${hostOrId}`);
  lease.requesterDone = true;
  if (lease.state === 'requested') { lease.state = 'stopped'; lease.stoppedAt = now.toISOString(); lease.note = 'cancelled before start'; }
  saveLeases(root, leases);
  receipt(root, { kind: lease.state === 'stopped' ? 'lease-cancelled' : 'lease-stop-requested', lease: lease.id, host: lease.host }, now);
  return lease;
}

export function updateLease(root: string, id: string, patch: Partial<Lease>): Lease {
  const leases = loadLeases(root);
  // a duplicated id (legacy rows before mintLeaseId): the live row is the one the graph is working on
  const lease = leases.find(l => l.id === id && LIVE.includes(l.state)) ?? leases.find(l => l.id === id);
  if (!lease) throw new Error(`unknown lease ${id}`);
  Object.assign(lease, patch);
  saveLeases(root, leases);
  return lease;
}

export function spentUsd(lease: Lease, now: Date): number | null {
  if (!lease.startedAt || lease.ratePerHourUsd == null) return null;
  return Math.max(0, (now.getTime() - Date.parse(lease.startedAt)) / 3_600_000) * lease.ratePerHourUsd;
}

export type DueAction = { action: 'activate'; lease: Lease } | { action: 'drain'; lease: Lease; why: 'ttl' | 'requester-done' | 'budget' | 'draining' };

function isStopBackedOff(lease: Lease, now: Date, drainStop: { maxAttempts: number; backoffMin: number }): boolean {
  if ((lease.stopFailures ?? 0) < drainStop.maxAttempts) return false;
  if (!lease.lastStopFailedAt) return false;
  const failedMs = Date.parse(lease.lastStopFailedAt);
  if (!Number.isFinite(failedMs)) return false;
  return now.getTime() - failedMs < drainStop.backoffMin * 60_000;
}

/** What the lease graph must do now, in route order (see the sort). Auto-expires stale requested leases past TTL. Draining leases re-fire every 5 min (a new key) until stopped; repeatedly failing stops back off and yield to healthy leases. */
export function dueLeases(root: string, now: Date, drainStop: { maxAttempts: number; backoffMin: number } = loadDrainStopPolicy()): DueAction[] {
  expireStaleRequestedLeases(root, now);
  const out: DueAction[] = [];
  for (const lease of loadLeases(root)) {
    if (lease.owner === 'weave-node') continue;
    if (lease.state === 'requested') { if (!lease.requesterDone) out.push({ action: 'activate', lease }); }
    else if (lease.state === 'draining') {
      if (!isStopBackedOff(lease, now, drainStop)) out.push({ action: 'drain', lease, why: 'draining' });
    }
    else if (lease.state === 'active') {
      const spent = spentUsd(lease, now);
      if (lease.requesterDone) out.push({ action: 'drain', lease, why: 'requester-done' });
      else if (lease.endsAt && now.getTime() >= Date.parse(lease.endsAt)) out.push({ action: 'drain', lease, why: 'ttl' });
      else if (lease.budgetUsd != null && spent != null && spent >= lease.budgetUsd) out.push({ action: 'drain', lease, why: 'budget' });
    }
  }
  // The route takes due[0]: money first (a budget hit), then the newest request (someone is waiting on it — an old drain
  // or a forgotten request never holds a fresh one behind it), then the other drains oldest first, and finally backed-off stuck drains.
  const isStuck = (d: DueAction) => d.action === 'drain' && (d.lease.stopFailures ?? 0) >= drainStop.maxAttempts;
  const rank = (d: DueAction): number =>
    isStuck(d) ? 3
      : d.action === 'drain' && d.why === 'budget' ? 0
        : d.action === 'activate' ? 1
          : 2;
  return out.map((d, i) => ({ d, i })).sort((a, b) => rank(a.d) - rank(b.d)
    || (a.d.action === 'activate' && b.d.action === 'activate' ? Date.parse(b.d.lease.requestedAt) - Date.parse(a.d.lease.requestedAt) : a.i - b.i)).map(x => x.d);
}

/** The RES remeasurement bucket shared by retrying drains and host-load polls. */
export function resTickBucket(now: Date): number { return Math.floor(now.getTime() / 300_000); }

export function dueKey(due: DueAction[], now: Date): string {
  const bucket = resTickBucket(now);
  return due.map(d => `${d.action}:${d.lease.id}${d.action === 'drain' && d.why === 'draining' ? `@${bucket}` : ''}`).join(',');
}

/** Burst hosts whose ready state is older than maxAgeDays or never verified; hosts under a live lease are skipped. */
export function staleHosts(root: string, hosts: readonly string[], maxAgeDays: number, now: Date): Array<{ host: string; why: string }> {
  const ready = loadReady(root); const leases = loadLeases(root);
  const out: Array<{ host: string; why: string }> = [];
  for (const host of hosts) {
    if (liveLease(leases, host, now)) continue;
    const row = ready[host];
    if (!row) out.push({ host, why: 'never verified' });
    else if (row.state !== 'ready') out.push({ host, why: `last ${row.state} ${row.verifiedAt}` });
    else if (now.getTime() - Date.parse(row.verifiedAt) > maxAgeDays * 86_400_000) out.push({ host, why: `ready ${row.verifiedAt} > ${maxAgeDays}d` });
  }
  return out;
}

export function isReady(root: string, host: string, maxAgeDays: number, now: Date): boolean {
  const row = loadReady(root)[host];
  return !!row && row.state === 'ready' && now.getTime() - Date.parse(row.verifiedAt) <= maxAgeDays * 86_400_000;
}

export function markReady(root: string, host: string, state: ReadyRow['state'], evidence: string, now: Date, sha?: string | null): ReadyRow {
  const ready = loadReady(root);
  const row: ReadyRow = { host, state, verifiedAt: now.toISOString(), evidence: evidence.slice(0, 400), ...(sha !== undefined ? { sha } : {}) };
  ready[host] = row;
  writeJson(readyPath(root), ready);
  writeBoard(root, now);
  receipt(root, { kind: `ready-${state}`, host, evidence: row.evidence }, now);
  return row;
}

/** The status board row block (one line per burst host) — `{root}/BOARD.md` (zero ghost leases). */
export function writeBoard(root: string, now: Date): void {
  const ready = loadReady(root); const leases = loadLeases(root);
  const lines = [`# RES burst pool (graph-written ${now.toISOString()})`, '', '| host | ready | verified | lease |', '|---|---|---|---|'];
  for (const host of burstPoolHosts()) {
    const r = ready[host]; const l = liveLease(leases, host, now);
    const fresh = r && r.state === 'ready' && now.getTime() - Date.parse(r.verifiedAt) <= READY_MAX_AGE_DAYS * 86_400_000;
    lines.push(`| ${host} | ${r ? (fresh ? 'ready' : r.state === 'ready' ? 'stale' : r.state) : 'never'} | ${r?.verifiedAt ?? '—'} | ${l ? `${l.id} ${l.state}${l.endsAt ? ` →${l.endsAt}` : ''}` : '—'} |`);
  }
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, 'BOARD.md'), `${lines.join('\n')}\n`);
}

/** The rail permit the graph issues (lease or ready-pool run). rail-catchup accepts it when the lease is live. */
export function issuePermit(root: string, lease: Pick<Lease, 'id' | 'host' | 'startedAt' | 'endsAt' | 'requestedAt'>, graph: string): RailPermit {
  const start = lease.startedAt ?? lease.requestedAt;
  const permit: RailPermit = { issuer: 'res-graph', leaseId: lease.id, host: lease.host, start, end: lease.endsAt ?? new Date(Date.parse(start) + 90 * 60_000).toISOString(), graph };
  writeJson(permitPath(root, lease.host), permit);
  return permit;
}

export function revokePermit(root: string, host: string): void {
  const p = permitPath(root, host);
  if (existsSync(p)) renameSync(p, `${p}.revoked`);
}

export interface BurstHostCap { host: string; leaseId: string; pregateSlots: number; until: string | null }
export function registerBurstHost(root: string, lease: Lease, pregateSlots = 2): void {
  const rows = readJson<BurstHostCap[]>(burstHostsPath(root), []).filter(r => r.host !== lease.host);
  writeJson(burstHostsPath(root), [...rows, { host: lease.host, leaseId: lease.id, pregateSlots, until: lease.endsAt ?? null }]);
}
export function unregisterBurstHost(root: string, host: string): void {
  writeJson(burstHostsPath(root), readJson<BurstHostCap[]>(burstHostsPath(root), []).filter(r => r.host !== host));
}

/**
 * Release phase from the release graph's own state (`{stateRoot}/release-graph/<v>/state.json`), not from a cron:
 * a non-rehearsal run that is not done and not hard-stopped is `pre-cut` from cutAt − 2h (L-0 reserve) and `window`
 * from cutAt to publishAt + 45 min (L-8 release + max_wait fallback). Done / hard stop / past the tail → idle.
 */
export function releasePhase(stateRoot: string, now: Date): { phase: ReleasePhase; version: string | null; until: string | null } {
  const dir = join(stateRoot, 'release-graph');
  if (!existsSync(dir)) return { phase: 'idle', version: null, until: null };
  let best: { phase: ReleasePhase; version: string | null; until: string | null } = { phase: 'idle', version: null, until: null };
  for (const v of readdirSync(dir).filter(x => /^\d+\.\d+\.\d+$/.test(x)).sort()) {
    const st = readJson<{ done?: boolean; hardStop?: unknown; kind?: string; clock?: { cutAt?: string; publishAt?: string } } | null>(join(dir, v, 'state.json'), null);
    if (!st || st.done || st.hardStop || st.kind === 'rehearsal' || !st.clock?.cutAt || !st.clock.publishAt) continue;
    const cut = Date.parse(st.clock.cutAt); const tail = Date.parse(st.clock.publishAt) + RESERVATION_TAIL_MIN * 60_000;
    const t = now.getTime();
    if (t >= cut && t < tail) return { phase: 'window', version: v, until: new Date(tail).toISOString() };
    if (t >= cut - PRE_CUT_LEAD_MIN * 60_000 && t < cut) best = { phase: 'pre-cut', version: v, until: new Date(tail).toISOString() };
  }
  return best;
}

/** Apply the reservation that matches the phase. Returns what changed. */
export function syncReservation(root: string, stateRoot: string, now: Date): { change: 'reserved' | 'lifted' | 'unchanged'; reservation: Reservation } {
  const { phase, version, until } = releasePhase(stateRoot, now);
  const prev = loadReservation(root);
  const active = phase !== 'idle';
  const next: Reservation = { active, host: 'msb1', nonReleaseSlots: active ? 1 : 0, phase, version, until,
    since: prev && prev.active === active && prev.version === version ? prev.since : now.toISOString() };
  const change = (prev?.active ?? false) === active && (prev?.version ?? null) === version ? 'unchanged' : active ? 'reserved' : 'lifted';
  writeJson(reservationPath(root), next);
  if (change !== 'unchanged') receipt(root, { kind: `reservation-${change}`, phase, version, until }, now);
  return { change, reservation: next };
}
