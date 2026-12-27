/**
 * RELEASE-TRAFFIC (Cell: SCHEDULER-TO-GRAPH-RUNNER · CEO 11-25 23:5x «release-window traffic control through the graph
 * runner, not by hand»). Command node of graphs/triggers/release-traffic.yaml (`cmd:release-traffic-tick`).
 *
 * The trigger fires on the compound condition and a five-minute load poll. Release-host check slots follow measured
 * load independently of the release clock; the node still converges the absorb host to the release phase, so a re-fire,
 * a duplicate fire or a restart mid-window is a no-op:
 *   reserve  (now ≥ min(cutAt − 2h, rehearsalAt − 15m), not published) → aws1 slots 5 (absorb) ·
 *            absorb capacity checked; a missing live lease → `eln res lease request`-equivalent (planCapacity, local
 *            first; cloud only when RES policy budget already allows it, else a CEO card — never a paid start here)
 *   hold     T−0 through publish; publish slipping past publishAt + 30m → one card, hold until publishAt + 2h
 *   restore  publish confirmed → absorb host back to its baseline · update-all once (skipped when
 *            the release graph's own update-all step already ran) · aws1 back only if we changed it
 *   abort    release hard-stop + 30m, or publishAt + 2h without publish → restore + card
 * Keeps a hand-set release-host value and adopts the absorb host's current value. At restore, a value changed by
 * hand since our write is LEFT and carded. Every change = one audit row with its undo command. Single-flight lock.
 *
 * 세 얼굴: 관측 = audit.jsonl + one JSON line per run + the registry fire log / 판단 근거 = release.* facts
 * (trigger-facts.ts) / 수복과 인계 = converge + undo rows + cards to the release-supervision owner (REL steward).
 */
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { elanousCliArgv, installedBin } from '../instance/cli-bin.js';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hostsByTag, resourceFacts, tryHostTagSchema, type HostTagSchema, type ResourceFacts } from '../kit/resource-facts/index.js';
import { liveFacts, type Facts } from '../loops/trigger-facts.js';
import { probeHost } from '../kit/resource-facts/host-probe.js';
import { gp } from '../guardian-agent/def.js';
import { tryAdvisoryFileLock } from '../storage/advisory-file-lock.js';

export const RESERVE_LEAD_MIN = 120;
export const REHEARSAL_LEAD_MIN = 15;
export const SLIP_CARD_MIN = 30;
export const PUBLISH_TIMEOUT_MIN = 120;
export const ABORT_RESTORE_MIN = 30;
export const LOCK_STALE_MS = 10 * 60_000;
/** HOSTS-FROM-REGISTRY-TAGS (대표 12-05 15:43 «aws1 하드코드도 문제»): which host is held during the release window and which absorbs
 *  the rest — the registry tags role:release-host / role:release-absorb (graphs/policies/host-registry.yaml topics.release-traffic),
 *  with the slot numbers in that topic's params. No tagged absorb host (e.g. the VM was retired) = «absorb offline» → local fallback. */
export interface TrafficHosts {
  readonly release: string | null;
  readonly absorb: string | null;
  /** reserve-window slots per host */
  readonly reserve: Readonly<Record<string, number>>;
  /** restore value when the window was adopted (baseline unknown) */
  readonly restoreDefault: Readonly<Record<string, number>>;
  /** slots the absorb host (or its local fallback) takes */
  readonly absorbSlots: number;
}
export function trafficHostsFromRegistry(facts: ResourceFacts, schema: HostTagSchema | null = tryHostTagSchema()): TrafficHosts {
  const p = schema?.topics['release-traffic']?.params ?? {};
  const n = (k: string, d: number): number => (typeof p[k] === 'number' && Number.isFinite(p[k]) ? p[k] as number : d);
  // state:active only (health is the liveness check's job below — an unhealthy absorb host is «offline», not «absent»).
  const release = hostsByTag('role:release-host health:*', { facts, schema })[0] ?? null;
  const absorb = hostsByTag('role:release-absorb health:*', { facts, schema }).find(h => h !== release) ?? null;
  return trafficHostsOf(release, absorb, { releaseSlots: n('release_host_slots', 1), restoreSlots: n('release_host_restore_slots', 5), absorbSlots: n('absorb_slots', 5) });
}
/** Pure: the traffic plan for a given release / absorb host pair (sims and tests name the pair; live reads it from the registry). */
export function trafficHostsOf(release: string | null, absorb: string | null, slots: { releaseSlots: number; restoreSlots: number; absorbSlots: number } = { releaseSlots: 1, restoreSlots: 5, absorbSlots: 5 }): TrafficHosts {
  const reserve: Record<string, number> = {};
  if (release) reserve[release] = slots.releaseSlots;
  if (absorb) reserve[absorb] = slots.absorbSlots;
  return { release, absorb, reserve, restoreDefault: release ? { [release]: slots.restoreSlots } : {}, absorbSlots: slots.absorbSlots };
}

export type Phase = 'idle' | 'reserve' | 'restore' | 'abort';
export interface TrafficState {
  version: string; phase: Phase; adopted: string[];
  baseline: Record<string, number | null>; applied: Record<string, number>;
  cards: string[]; leaseRequested: boolean; updateAll: 'pending' | 'done' | 'skipped' | 'failed'; restoredAt?: string;
  fallbackHost?: string | null;
  /** A durable write intent survives a process ending after the actuator changed the setting. */
  pending?: { id: string; host: string; from: number | null; to: number; reason: string };
}
export interface TrafficDeps {
  root: string; live: boolean; now: () => Date; facts: () => Facts;
  /** Guardian lease-officer host liveness facts (RELEASE-TRAFFIC-HOST-LIVENESS). */
  hostFacts?: () => ResourceFacts;
  getSlots: (host: string) => number | null;
  setSlots: (host: string, n: number) => boolean;
  hostUp: (host: string) => boolean;
  /** Current host load as a fraction of CPU capacity; null means unmeasured. */
  hostLoad?: (host: string) => number | null;
  /** Ask RES for absorb capacity (local first). Returns a one-line outcome. */
  requestCapacity: (reason: string) => string;
  updateAll: () => boolean;
  card: (body: string, to: string) => void;
  owner: () => string;
  /** Release / absorb hosts and slot numbers (default: the registry tags via hostFacts — trafficHostsFromRegistry). */
  hosts?: () => TrafficHosts;
}
export interface TickResult {
  outcome: 'ok' | 'busy' | 'fail'; phase: Phase; version: string | null; changes: string[]; cards: string[]; why: string;
  offlineHosts?: string[]; fallbackHost?: string | null; localFallbackOrder?: string[];
}

/** Pure: evaluate host liveness from guardian resource-facts + probe. Offline/unhealthy/reserved/unapproved hosts get 0 slots. */
export function assessHostLiveness(
  host: string,
  facts: ResourceFacts | null,
  hostUp: (h: string) => boolean,
): { live: boolean; reason: string } {
  if (!facts) return { live: true, reason: 'no-host-facts' };
  const fact = facts.hosts.find((h) => h.host.toLowerCase() === host.toLowerCase());
  if (!fact) return hostUp(host) ? { live: true, reason: 'unlisted-reachable' } : { live: false, reason: 'unreachable' };
  if (fact.health === 'unhealthy') return { live: false, reason: fact.note ? `unhealthy (${fact.note})` : 'unhealthy' };
  if (fact.health === 'reserved') return { live: false, reason: fact.note ? `reserved (${fact.note})` : 'reserved' };
  if (fact.paid && !fact.paidApproved) return { live: false, reason: 'paid VM not approved' };
  if (!hostUp(host)) return { live: false, reason: 'unreachable' };
  return { live: true, reason: `${fact.health} (${fact.source})` };
}

/** Pure: rank live local fallback hosts strictly in guardian retryHosts order (local first), skipping unhealthy/reserved/HQ/paid. */
export function rankLocalFallbackHosts(
  facts: ResourceFacts | null,
  hostUp: (h: string) => boolean,
  exclude: readonly string[] = [],
): string[] {
  if (!facts) return [];
  const ex = new Set(exclude.map((h) => h.toLowerCase()));
  const byName = new Map(facts.hosts.map((h) => [h.host.toLowerCase(), h]));
  const eligibleLocal = (host: string): boolean => {
    const key = host.toLowerCase();
    if (ex.has(key)) return false;
    const f = byName.get(key);
    if (!f || f.paid || f.hq) return false;
    if (!f.roles.includes('gate')) return false;
    if (f.health === 'unhealthy' || f.health === 'reserved') return false;
    return hostUp(f.host);
  };
  const ordered: string[] = [];
  const seen = new Set<string>();
  for (const h of facts.retryHosts) {
    const key = h.toLowerCase();
    if (!seen.has(key) && eligibleLocal(h)) {
      seen.add(key);
      ordered.push(byName.get(key)!.host);
    }
  }
  const rest = [...facts.hosts].sort((a, b) => a.priority - b.priority);
  for (const f of rest) {
    const key = f.host.toLowerCase();
    if (!seen.has(key) && eligibleLocal(f.host)) {
      seen.add(key);
      ordered.push(f.host);
    }
  }
  return ordered;
}

const statePath = (root: string, v: string) => join(root, 'release-traffic', `${v}.json`);
const auditPath = (root: string) => join(root, 'release-traffic', 'audit.jsonl');

function writeJson(p: string, v: unknown): void {
  mkdirSync(join(p, '..'), { recursive: true }); const tmp = `${p}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(v, null, 1)}\n`); renameSync(tmp, p);
}
export function loadTrafficState(root: string, v: string): TrafficState | null {
  try { return JSON.parse(readFileSync(statePath(root, v), 'utf8')) as TrafficState; } catch { return null; }
}
export function readAudit(root: string): Array<Record<string, unknown>> {
  if (!existsSync(auditPath(root))) return [];
  return readFileSync(auditPath(root), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as Record<string, unknown>);
}

/** Single-flight: O_EXCL lock; a lock older than LOCK_STALE_MS (crashed run) is broken. */
function lock(root: string, now: Date): (() => void) | null {
  const p = join(root, 'release-traffic', '.lock'); mkdirSync(join(root, 'release-traffic'), { recursive: true });
  // The kernel-owned guard cannot expire while a live run is slow. Keep the legacy
  // marker for older runners; only inspect or reclaim it while holding the guard.
  const guard = tryAdvisoryFileLock(`${p}.arbiter`);
  if (!guard) return null;
  try {
    try { if (existsSync(p) && Date.now() - statSync(p).mtimeMs > LOCK_STALE_MS) unlinkSync(p); } catch { /* raced */ }
    try { closeSync(openSync(p, 'wx')); } catch { guard(); return null; }
    return () => { try { unlinkSync(p); } catch { /* gone */ } finally { guard(); } };
  } catch (error) { guard(); throw error; }
}

/** The phase the facts say. Pure. */
export function decidePhase(f: Facts, now: Date): { phase: Phase; why: string; slipCard: boolean } {
  const v = f['release.version']; const t = now.getTime();
  const ms = (k: string) => { const x = f[k]; return typeof x === 'string' ? Date.parse(x) : NaN; };
  if (typeof v !== 'string') return { phase: 'idle', why: 'no active release', slipCard: false };
  if (f['release.published'] === true) return { phase: 'restore', why: `published ${String(f['release.publishedAt'] ?? '')}`.trim(), slipCard: false };
  const cut = ms('release.cutAt'); const pub = ms('release.publishAt'); const reh = ms('release.rehearsalAt');
  if (f['release.aborted'] === true) {
    const at = ms('release.abortedAt');
    if (!Number.isFinite(at) || t >= at + ABORT_RESTORE_MIN * 60_000) return { phase: 'abort', why: `release hard-stopped ${String(f['release.abortedAt'])} + ${ABORT_RESTORE_MIN}m`, slipCard: false };
    return { phase: 'reserve', why: `hard-stopped ${String(f['release.abortedAt'])} — holding ${ABORT_RESTORE_MIN}m for a resume`, slipCard: false };
  }
  if (Number.isFinite(pub) && t >= pub + PUBLISH_TIMEOUT_MIN * 60_000) return { phase: 'abort', why: `not published by publishAt + ${PUBLISH_TIMEOUT_MIN}m`, slipCard: false };
  const start = Math.min(cut - RESERVE_LEAD_MIN * 60_000, Number.isFinite(reh) ? reh - REHEARSAL_LEAD_MIN * 60_000 : Infinity);
  if (t >= start) return { phase: 'reserve', why: t >= pub ? 'T−0 hold through publish' : t >= cut - RESERVE_LEAD_MIN * 60_000 ? 'T−2h reserve' : 'rehearsal reserve',
    slipCard: Number.isFinite(pub) && t >= pub + SLIP_CARD_MIN * 60_000 };
  return { phase: 'idle', why: `before reserve (${new Date(start).toISOString()})`, slipCard: false };
}

export function trafficTick(d: TrafficDeps): TickResult {
  const now = d.now(); const f = d.facts(); const v = typeof f['release.version'] === 'string' ? f['release.version'] as string : null;
  const { phase, why, slipCard } = decidePhase(f, now);
  const changes: string[] = []; const cards: string[] = [];
  const unlock = lock(d.root, now);
  if (!unlock) return { outcome: 'busy', phase, version: v, changes, cards, why: 'another run holds the lock (single-flight)' };
  try {
    const key = v ?? '_no-release';
    const empty = (version: string): TrafficState => ({ version, phase: 'idle', adopted: [], baseline: {}, applied: {}, cards: [], leaseRequested: false, updateAll: 'pending' });
    const st = loadTrafficState(d.root, key) ?? empty(key);
    const hostKey = '_host-load';
    const loadedHostState = loadTrafficState(d.root, hostKey);
    const hostState = loadedHostState ?? empty(hostKey);
    const pathOf = (state: TrafficState) => statePath(d.root, state === hostState ? hostKey : key);
    const owner = d.owner();
    const cardOnce = (id: string, body: string, state = st) => {
      if (state.cards.includes(id)) return; state.cards.push(id); cards.push(body);
      if (d.live) d.card(`[release-traffic ${v}] ${body}`, owner);
    };
    if (existsSync(statePath(d.root, hostKey)) && (!loadedHostState || !Array.isArray(hostState.cards)
      || !hostState.applied || typeof hostState.applied !== 'object' || Array.isArray(hostState.applied)
      || !hostState.baseline || typeof hostState.baseline !== 'object' || Array.isArray(hostState.baseline))) {
      const message = 'Cannot read the release host load-control state; keeping check slots unchanged.';
      cards.push(message);
      if (d.live) d.card(`[release-traffic ${v ?? 'host-load'}] ${message}`, owner);
      return { outcome: 'fail', phase, version: v, changes, cards, why: message };
    }
    const audit = (row: Record<string, unknown>) => {
      mkdirSync(join(d.root, 'release-traffic'), { recursive: true });
      appendFileSync(auditPath(d.root), `${JSON.stringify({ at: now.toISOString(), version: v, phase, live: d.live, ...row })}\n`);
    };
    const reconcile = (state: TrafficState): string | null => {
      if (!state.pending) return null;
      const p = state.pending;
      let current: number | null = null;
      try { current = d.getSlots(p.host); } catch { /* leave the durable intent for retry */ }
      if (current === null) {
        cardOnce(`pending-unreadable-${p.host}`, `Cannot read ${p.host} check slots after an interrupted write; keeping the write intent for retry.`, state);
        writeJson(pathOf(state), state);
        return `interrupted write to ${p.host} cannot be reconciled`;
      }
      if (current === p.to) {
        state.applied[p.host] = p.to;
        if (!readAudit(d.root).some(row => row.operationId === p.id && row.ok !== false)) {
          audit({ operationId: p.id, host: p.host, from: p.from, to: p.to, reason: p.reason, recovered: true,
            undo: p.from === null ? `eln config unset res.policy.pregateSlots.${p.host}` : `eln config set res.policy.pregateSlots.${p.host} ${p.from}` });
        }
      } else if (current !== p.from) {
        cardOnce(`pending-hand-${p.host}-${current}`, `${p.host} check slots changed during an interrupted write; keeping ${current}.`, state);
        delete state.applied[p.host];
      }
      delete state.pending;
      writeJson(pathOf(state), state);
      return null;
    };
    const reconcileError = reconcile(hostState) ?? reconcile(st);
    if (reconcileError) return { outcome: 'fail', phase, version: v, changes, cards, why: reconcileError };
    const set = (host: string, to: number, from: number | null, reason: string, state = st): boolean => {
      if (state.pending) return false;
      if (d.live) {
        state.pending = { id: randomUUID(), host, from, to, reason };
        writeJson(pathOf(state), state);
      }
      const ok = d.live ? d.setSlots(host, to) : true;
      audit({ ...(state.pending ? { operationId: state.pending.id } : {}), host, key: `res.policy.pregateSlots.${host}`, from, to, reason, ok, shadow: !d.live,
        undo: from === null ? `eln config unset res.policy.pregateSlots.${host}` : `eln config set res.policy.pregateSlots.${host} ${from}` });
      changes.push(`${host} ${from ?? '∅'}→${to}${d.live ? '' : ' (shadow)'}${ok ? '' : ' FAILED'}`);
      if (ok && d.live) {
        state.applied[host] = to;
        delete state.pending;
        writeJson(pathOf(state), state);
      }
      return ok;
    };
    // HOSTS-FROM-REGISTRY-TAGS: the two hosts come from the registry tags every tick (a retire moves them · no constant).
    const th = d.hosts ? d.hosts() : trafficHostsFromRegistry(d.hostFacts ? d.hostFacts() : resourceFacts());
    const NO_ABSORB = '(no role:release-absorb host)';
    const ABSORB_HOST = th.absorb ?? NO_ABSORB;
    const RELEASE_HOST = th.release ?? '(no role:release-host host)';
    const RESERVE = th.reserve; const RESTORE_DEFAULT = th.restoreDefault;
    let failed = false; const failures: string[] = []; // LOOP-EXCEPTION-WATCH: a fail always says why
    const offlineHosts: string[] = [];
    let localFallbackOrder: string[] = [];
    let fallbackHost: string | null = st.fallbackHost ?? null;
    if (th.release) {
      // Transfer a previous release-window write once, retaining its original baseline.
      if (st.applied[RELEASE_HOST] !== undefined) {
        if (hostState.applied[RELEASE_HOST] === undefined) {
          hostState.applied[RELEASE_HOST] = st.applied[RELEASE_HOST]!;
          hostState.baseline[RELEASE_HOST] = st.baseline[RELEASE_HOST] ?? null;
          writeJson(pathOf(hostState), hostState);
        } else if (hostState.applied[RELEASE_HOST] !== st.applied[RELEASE_HOST] || (hostState.baseline[RELEASE_HOST] ?? null) !== (st.baseline[RELEASE_HOST] ?? null)) {
          cardOnce(`migration-conflict-${RELEASE_HOST}`, `${RELEASE_HOST} has conflicting recorded slot baselines; keeping its check slots unchanged.`, hostState);
          writeJson(pathOf(hostState), hostState);
          return { outcome: 'fail', phase, version: v, changes, cards, why: `conflicting slot baselines for ${RELEASE_HOST}` };
        }
        delete st.applied[RELEASE_HOST]; delete st.baseline[RELEASE_HOST];
        writeJson(pathOf(st), st);
      }
      let load: number | null = null;
      try { load = d.hostLoad?.(RELEASE_HOST) ?? null; } catch { /* unknown is not idle */ }
      const limit = gp('host_load_per_cpu_max');
      let current: number | null = null;
      try { current = d.getSlots(RELEASE_HOST); } catch { /* unreadable is not an empty setting */ }
      const applied = hostState.applied[RELEASE_HOST];
      const baseline = hostState.baseline[RELEASE_HOST];
      if (load !== null && Number.isFinite(load) && load >= 0 && Number.isFinite(limit) && limit > 0)
        hostState.cards = hostState.cards.filter(id => id !== `load-unreadable-${RELEASE_HOST}`);
      if (current !== null) hostState.cards = hostState.cards.filter(id => id !== `slots-unreadable-${RELEASE_HOST}`);
      if (load === null || !Number.isFinite(load) || load < 0 || !Number.isFinite(limit) || limit <= 0) {
        cardOnce(`load-unreadable-${RELEASE_HOST}`, `Cannot read load for ${RELEASE_HOST}; keeping its check slots unchanged.`, hostState);
        failed = true; failures.push(`load for ${RELEASE_HOST} is unmeasured`);
      } else if (current === null) {
        cardOnce(`slots-unreadable-${RELEASE_HOST}`, `Cannot read check slots for ${RELEASE_HOST}; leaving them unchanged.`, hostState);
        failed = true; failures.push(`check slots for ${RELEASE_HOST} are unmeasured`);
      } else if (applied !== undefined && current !== applied) {
        cardOnce(`hand-${RELEASE_HOST}-${current}`, `${RELEASE_HOST} check slots changed by hand; keeping ${current}.`, hostState);
      } else if (load > limit && current > RESERVE[RELEASE_HOST]!) {
        if (applied === undefined) hostState.baseline[RELEASE_HOST] = current;
        if (!set(RELEASE_HOST, RESERVE[RELEASE_HOST]!, current, `host overloaded (${load})`, hostState)) { failed = true; failures.push(`set ${RELEASE_HOST} after overload failed`); }
      } else if (load <= limit && applied !== undefined && baseline != null) {
        if (current === baseline || set(RELEASE_HOST, baseline, current, `host load recovered (${load})`, hostState)) {
          delete hostState.applied[RELEASE_HOST]; delete hostState.baseline[RELEASE_HOST];
        } else { failed = true; failures.push(`restore ${RELEASE_HOST} after load recovery failed`); }
      }
      writeJson(pathOf(hostState), hostState);
    }
    if (!v) return { outcome: failed ? 'fail' : 'ok', phase, version: null, changes, cards, why: failed ? failures.join('; ') : why };
    if (phase === 'reserve') {
      if (st.phase === 'idle' || !st.phase) st.phase = 'reserve';
      const hostFactsSnapshot = d.hostFacts ? d.hostFacts() : null;
      const absorbLiveness = th.absorb ? assessHostLiveness(ABSORB_HOST, hostFactsSnapshot, d.hostUp) : { live: false, reason: 'no host tagged role:release-absorb in the registry' };
      const desiredReserve: Record<string, number> = { ...RESERVE };
      if (th.release) delete desiredReserve[RELEASE_HOST];
      if (!absorbLiveness.live) {
        offlineHosts.push(ABSORB_HOST);
        if (th.absorb) desiredReserve[ABSORB_HOST] = 0;
        localFallbackOrder = rankLocalFallbackHosts(hostFactsSnapshot, d.hostUp);
        const picked = localFallbackOrder.find((h) => h !== RELEASE_HOST) ?? localFallbackOrder[0] ?? null;
        fallbackHost = picked;
        st.fallbackHost = picked;
        if (picked && picked !== RELEASE_HOST) {
          desiredReserve[picked] = th.absorbSlots;
        }
        audit({ host: ABSORB_HOST, offline: true, reason: absorbLiveness.reason, fallbackHost: picked, localFallbackOrder });
        cardOnce(
          `offline-${ABSORB_HOST}`,
          `absorb host ${ABSORB_HOST} is offline (${absorbLiveness.reason}) — setting slots to 0; local fallback=${picked ?? 'none'} (order: ${localFallbackOrder.join('→') || 'none'}).`,
        );
      } else if (st.fallbackHost) {
        const prevFallback = st.fallbackHost;
        st.fallbackHost = null;
        fallbackHost = null;
        if (prevFallback !== RELEASE_HOST && prevFallback !== ABSORB_HOST && st.applied[prevFallback] !== undefined) {
          const curFb = d.getSlots(prevFallback);
          const baseFb = st.baseline[prevFallback] ?? null;
          if (baseFb !== null && curFb === st.applied[prevFallback] && curFb !== baseFb) {
            if (set(prevFallback, baseFb, curFb, `${ABSORB_HOST} recovered — restoring local fallback`)) {
              delete st.applied[prevFallback];
            } else {
              failed = true; failures.push(`restore fallback ${prevFallback} pregateSlots ${curFb ?? '?'}→${baseFb} failed`);
            }
          } else {
            delete st.applied[prevFallback];
          }
        }
        audit({ host: ABSORB_HOST, recovered: true, prevFallback, reason: `${ABSORB_HOST} live again (${absorbLiveness.reason})` });
      }
      for (const [host, want] of Object.entries(desiredReserve)) {
        const cur = d.getSlots(host);
        if (st.applied[host] !== undefined && cur === st.applied[host] && st.applied[host] === want) continue; // converged
        if (st.applied[host] === undefined && cur === want) { // adopt (hand-set before us, or our own write after a restart)
          if (!st.adopted.includes(host)) { st.adopted.push(host); st.baseline[host] ??= null; audit({ host, adopt: want, reason: 'already at reserve value — adopted, not rewritten' }); changes.push(`${host} adopted=${want}`); }
          st.applied[host] = want; continue;
        }
        if (st.applied[host] !== undefined && cur !== st.applied[host] && cur !== want) { // changed by hand mid-window
          cardOnce(`hand-${host}-${cur}`, `${host} pregate slots changed by hand to ${cur} during the window (we set ${st.applied[host]}) — respecting it, not fighting.`);
          continue;
        }
        if (!(host in st.baseline)) st.baseline[host] = cur;
        if (cur === want) { st.applied[host] = want; continue; }
        const stepReason = host === ABSORB_HOST && !absorbLiveness.live
          ? `${why} (${ABSORB_HOST} offline: ${absorbLiveness.reason})`
          : host === fallbackHost && !absorbLiveness.live
            ? `${why} (local fallback for offline ${ABSORB_HOST})`
            : why;
        if (set(host, want, cur, stepReason)) st.applied[host] = want; else { failed = true; failures.push(`set ${host} pregateSlots ${cur ?? '?'}→${want} failed`); }
      }
      if (th.release && !d.hostUp(RELEASE_HOST)) cardOnce(`down-${RELEASE_HOST}`, `release host ${RELEASE_HOST} is not reachable during the reserve window — release graph needs it; absorb host ${ABSORB_HOST} keeps ${desiredReserve[ABSORB_HOST] ?? 0} slots.`);
      const absorb = th.absorb ? f[`res.lease.${ABSORB_HOST}.live`] : false;
      if ((absorb !== true || !absorbLiveness.live) && !st.leaseRequested) {
        st.leaseRequested = true;
        const capReason = !absorbLiveness.live
          ? `release ${v} traffic window: ${ABSORB_HOST} offline (${absorbLiveness.reason}), local fallback=${fallbackHost ?? 'none'}`
          : `release ${v} traffic window: absorb non-release pregates off ${RELEASE_HOST}`;
        const out = d.live ? d.requestCapacity(capReason) : 'shadow: would request absorb capacity (local first)';
        audit({ capacity: out, reason: !absorbLiveness.live ? `${ABSORB_HOST} offline` : `${ABSORB_HOST} lease not live` }); changes.push(`capacity: ${out}`);
        if (/needs-ceo|refused|fail/i.test(out)) cardOnce('capacity', `absorb capacity not granted (${out}) — non-release pregates will queue; no paid VM started.`);
      }
      if (absorb === true && absorbLiveness.live) st.leaseRequested = false; // a later expiry/outage asks again (edge per expiry)
      if (slipCard) cardOnce('slip', `publish slipped past publishAt + ${SLIP_CARD_MIN}m — holding the reservation until publishAt + ${PUBLISH_TIMEOUT_MIN}m, then restore.`);
    }
    if (phase === 'restore' || phase === 'abort') {
      if (!st.restoredAt) {
        for (const [host, applied] of Object.entries(st.applied)) {
          const cur = d.getSlots(host);
          const target = st.baseline[host] ?? RESTORE_DEFAULT[host] ?? null;
          if (target === null) { audit({ host, keep: cur, reason: 'baseline unknown (adopted) and no default — left as is' }); continue; }
          if (cur !== applied) { cardOnce(`restore-hand-${host}`, `${host} slots are ${cur} (changed by hand after our ${applied}) — NOT restoring to ${target}; leave or undo by hand.`); audit({ host, keep: cur, reason: 'hand-changed since our write — not overwritten' }); continue; }
          if (cur === target) continue;
          if (!set(host, target, cur, `${phase}: ${why}`)) { failed = true; failures.push(`restore ${host} pregateSlots ${cur ?? '?'}→${target} failed`); }
        }
        if (!failed) st.restoredAt = now.toISOString();
        if (phase === 'abort') cardOnce('abort', `window closed without publish (${why}) — slots restored. Check the release graph.`);
      }
      if (phase === 'restore' && st.updateAll === 'pending') {
        if (f['release.updateAll'] === 'done' || f['release.updateAll'] === 'running') { st.updateAll = 'skipped'; audit({ updateAll: 'skipped', reason: `release graph update-all ${String(f['release.updateAll'])}` }); }
        else { const ok = d.live ? d.updateAll() : true; st.updateAll = ok ? 'done' : 'failed'; audit({ updateAll: st.updateAll, shadow: !d.live, undo: 'none (update is forward-only)' }); changes.push(`update-all ${st.updateAll}`); if (!ok) cardOnce('update-all', 'update-all after publish failed — run `els update-all` by hand.'); }
      }
      st.phase = phase;
    }
    writeJson(statePath(d.root, v), st);
    return {
      outcome: failed ? 'fail' : 'ok', phase, version: v, changes, cards,
      why: failed ? `fail: ${failures.join('; ')} · phase ${phase}: ${why}` : why,
      offlineHosts, fallbackHost, localFallbackOrder,
    };
  } finally { unlock(); }
}

// ── live wiring ─────────────────────────────────────────────────────────────
export function elnArgv(): string[] {
  // ELANOUS_TRAFFIC_ELN = the eln command (test universe: «bun bin/elanous.mjs --config-dir <scratch>»). Default: the running
  // code's own CLI by absolute path — never a bare `eln` (the trigger tick's cron PATH has no eln · cwd is the package dir).
  const raw = process.env.ELANOUS_TRAFFIC_ELN?.trim();
  return raw ? raw.split(/\s+/) : elanousCliArgv();
}
function eln(args: string[], timeout = 60_000) {
  const [cmd, ...pre] = elnArgv();
  // env: the live process.env (Bun's spawnSync without it keeps the start-up environ — a stamp set later would not reach the child)
  return spawnSync(cmd!, [...pre, ...args], { encoding: 'utf8', timeout, env: process.env });
}

export function trafficOwner(): string {
  // orgDuty('release-supervision') (#40179) is not on main yet → config loops.releaseTraffic.owner, else REL.
  try {
    const r = eln(['config', 'get', 'loops.releaseTraffic.owner'], 20_000);
    const o = String(r.stdout ?? '').trim();
    if (r.status === 0 && /^[A-Z][A-Z0-9-]*$/i.test(o)) return o.toUpperCase();
  } catch { /* default */ }
  return 'REL';
}

export function liveTrafficDeps(input: { live: boolean; root: string; stateRoot: string; seatState: string }): TrafficDeps {
  return {
    root: input.root, live: input.live, now: () => new Date(),
    facts: () => liveFacts(input.stateRoot, input.seatState, new Date()),
    hostFacts: () => resourceFacts({ now: new Date() }),
    getSlots: (host) => { const r = eln(['config', 'get', `res.policy.pregateSlots.${host}`]); const n = Number(String(r.stdout).trim()); return r.status === 0 && String(r.stdout).trim() !== '' && Number.isFinite(n) ? n : null; },
    setSlots: (host, n) => eln(['config', 'set', `res.policy.pregateSlots.${host}`, String(n)]).status === 0,
    hostUp: (host) => spawnSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', host, 'true'], { timeout: 15_000 }).status === 0,
    hostLoad: (host) => { const p = probeHost(host); return p.reachable && p.load1 != null && p.ncpu != null && p.ncpu > 0 ? p.load1 / p.ncpu : null; },
    requestCapacity: (reason) => { const r = eln(['res', 'lease', 'request', '--ram', '64G', '--ttl', '6h', '--requester', 'REL', '--reason', reason], 120_000); return `${r.status === 0 ? 'ok' : 'fail'}: ${String(r.stdout || r.stderr).trim().split('\n')[0] ?? ''}`; },
    // ELANOUS_TRAFFIC_UPDATE_ALL overrides the command (test universe: «true»).
    updateAll: () => { const [c, ...a] = (process.env.ELANOUS_TRAFFIC_UPDATE_ALL ?? `${installedBin('els')} update-all`).trim().split(/\s+/); return spawnSync(c!, a, { encoding: 'utf8', timeout: 1_800_000 }).status === 0; },
    card: (body, to) => { eln(['msg', 'post', '--from', 'ORCHESTRATOR', '--to', to, '--kind', 'coord', '--body', body], 30_000); },
    owner: trafficOwner,
  };
}

interface Ctx { graphId?: string; runId?: string; input?: { window?: string; stage?: string; shadowDir?: string; vars?: { stateRoot?: string; seatState?: string } } }

export function runTrafficNode(ctx: Ctx, deps?: TrafficDeps): Record<string, unknown> {
  const input = ctx.input ?? {};
  // the canonical instance root — never process.cwd() (a node runs with cwd = the installed package · #40570 class)
  const stateRoot = input.vars?.stateRoot ?? process.env.ELANOUS_STATE_DIR ?? effectiveInstanceRoot();
  const seatState = input.vars?.seatState ?? join(process.env.HOME ?? '', 'elanous-hq', 'seat-state');
  const live = input.stage === 'live';
  const root = live ? join(seatState, 'RES', 'graph-state') : (input.shadowDir ?? join(stateRoot, 'loops', 'shadow', 'release-traffic'));
  const r = trafficTick(deps ?? liveTrafficDeps({ live, root, stateRoot, seatState }));
  mkdirSync(join(stateRoot, 'loops'), { recursive: true });
  if (r.outcome === 'ok') appendFileSync(join(stateRoot, 'loops', 'release-traffic.jsonl'), `${JSON.stringify({ goal: 'met', window: input.window ?? 'manual', live, phase: r.phase, version: r.version, changes: r.changes })}\n`);
  // a fail says why AND where it looked (the resolved state root · the CLI it spawned)
  const why = r.outcome === 'fail' ? `${r.why} · stateRoot ${stateRoot} · eln ${elnArgv().join(' ')}` : r.why;
  return { ...r, why, outcome: r.outcome === 'busy' ? 'fail' : r.outcome, live, stateRoot };
}

if (import.meta.main) {
  try {
    const path = process.env.ELANOUS_GRAPH_CONTEXT;
    const ctx = path && existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) as Ctx : {};
    console.log(JSON.stringify(runTrafficNode(ctx)));
  } catch (error) {
    console.log(JSON.stringify({ outcome: 'error', error: error instanceof Error ? error.message : String(error) }));
    process.exitCode = 1;
  }
}
