import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { rowLive, ruleFor } from '../ops-values/index.js';
import {
  buildCache, invalidateOpsValues, loadOpsRegistry, opsRegistryPath, policiesDir, repoRoot, resolveOpsValues, withOpsValues, writeCacheFile,
} from '../ops-values/reader.js';
import { OpsValueStore } from '../ops-values/store.js';
import type { HostFact } from './types.js';

export const SHARE_OPS_KEY = 'land-train.yaml#system_share_pct';
export const CHECK_POOL_OPS_KEY = 'land-train.yaml#check_pool_hosts';

export function parseCheckPoolHosts(raw: unknown): string[] {
  if (typeof raw !== 'string') return [];
  const trimmed = raw.trim();
  if (!trimmed || trimmed === 'none') return [];
  return [...new Set(trimmed.split(/[\s,]+/u).map((s) => s.trim()).filter(Boolean))];
}

/** Deterministic subset of hand-line gate servers that move to the train's cheap-check pool at `sharePct`. */
export function gateHostsMovedForShare(gateHosts: readonly { host: string; priority?: number }[], sharePct: number): string[] {
  if (!Number.isFinite(sharePct) || sharePct <= 0 || gateHosts.length === 0) return [];
  const sorted = [...gateHosts].sort((a, b) => (a.priority ?? 100) - (b.priority ?? 100) || a.host.localeCompare(b.host));
  const count = sharePct >= 100 ? sorted.length : Math.min(sorted.length, Math.ceil((sorted.length * sharePct) / 100));
  return sorted.slice(0, count).map((h) => h.host);
}

export function readShareAndPool(stateRoot = elanousStateRoot(), nowMs?: number): {
  sharePct: number;
  explicitPool: string[] | null;
  shareUntil: string | null;
  poolUntil: string | null;
  hasLedgerShare: boolean;
} {
  try {
    const raw = parse(readFileSync(join(policiesDir(), 'land-train.yaml'), 'utf8'));
    const effective = withOpsValues('land-train.yaml', raw, { stateRoot, readonly: true, ...(nowMs !== undefined ? { now: nowMs } : {}) }) as {
      system_share_pct?: unknown;
      check_pool_hosts?: unknown;
    };
    const pctRaw = typeof effective?.system_share_pct === 'number' && Number.isFinite(effective.system_share_pct) ? effective.system_share_pct : 0;
    const sharePct = Math.max(0, Math.min(100, Math.round(pctRaw)));
    const now = nowMs ?? Date.now();
    const resolved = resolveOpsValues(stateRoot);
    if (resolved.unreadable) return { sharePct: 0, explicitPool: null, shareUntil: null, poolUntil: null, hasLedgerShare: false };
    const shareRow = resolved.rows.find((r) => r.key === SHARE_OPS_KEY && rowLive(r, now));
    const poolRow = resolved.rows.find((r) => r.key === CHECK_POOL_OPS_KEY && rowLive(r, now));
    const parsedPool = parseCheckPoolHosts(effective?.check_pool_hosts);
    const explicitPool = poolRow && parsedPool.length > 0 ? parsedPool : null;
    return {
      sharePct,
      explicitPool,
      shareUntil: shareRow?.until ?? null,
      poolUntil: poolRow?.until ?? null,
      hasLedgerShare: !!shareRow,
    };
  } catch {
    return { sharePct: 0, explicitPool: null, shareUntil: null, poolUntil: null, hasLedgerShare: false };
  }
}

export type PoolHostCandidate = Pick<HostFact, 'host' | 'roles' | 'priority' | 'health' | 'hq' | 'paid' | 'paidApproved' | 'state'>;

export function isEligibleGateHost(f: PoolHostCandidate): boolean {
  return !f.hq && (!f.state || f.state === 'active') && (!f.paid || f.paidApproved) && f.health === 'healthy' && f.roles.includes('gate');
}

function convergeCheckPoolLedger(stateRoot: string, after: string, sharePct: number, nowMs = Date.now()): void {
  try {
    const { reg } = loadOpsRegistry(opsRegistryPath(repoRoot()));
    if (!reg || !ruleFor(reg, CHECK_POOL_OPS_KEY)) return;
    const store = OpsValueStore.open(stateRoot);
    if (!store) return;
    const now = new Date(nowMs);
    let changed = false;
    try {
      store.atomic(() => {
        const shareRow = store.get(SHARE_OPS_KEY);
        if (!shareRow || !rowLive(shareRow, nowMs) || typeof shareRow.value !== 'number' || shareRow.value <= 0) return;
        const prevRow = store.get(CHECK_POOL_OPS_KEY);
        const live = !!prevRow && rowLive(prevRow, nowMs);
        const before = live ? prevRow.value : 'none';
        const prevUntil = prevRow?.until ?? null;
        const until = shareRow.until ?? null;
        if (!prevRow || !live || before !== after || prevUntil !== until) {
          store.set(
            CHECK_POOL_OPS_KEY,
            after,
            'SYSTEM',
            `${SHARE_OPS_KEY}=${sharePct}: converged to eligible gate hosts`,
            until,
            now.toISOString(),
            { before, after, ref: null },
          );
          changed = true;
        }
      });
      if (changed) {
        try { writeCacheFile(stateRoot, buildCache(store.current(), store.rev(), now)); } catch { /* derived */ }
      }
    } finally {
      store.close();
    }
    if (changed) invalidateOpsValues();
  } catch { /* best-effort ledger convergence */ }
}

export function movedGateHostSet(
  hosts: readonly PoolHostCandidate[],
  opts: { stateRoot?: string; sharePct?: number; explicitPool?: readonly string[] | null; nowMs?: number } = {},
): Set<string> {
  const fromOps = opts.sharePct === undefined && opts.explicitPool === undefined
    ? readShareAndPool(opts.stateRoot, opts.nowMs)
    : null;
  const sharePct = opts.sharePct ?? fromOps?.sharePct ?? 0;
  const explicitPool = opts.explicitPool !== undefined ? opts.explicitPool : fromOps?.explicitPool ?? null;
  if (sharePct <= 0) {
    if (!explicitPool || explicitPool.length === 0) return new Set();
    return new Set(explicitPool.map((h) => h.toLowerCase()));
  }
  const gateHosts = hosts.filter(isEligibleGateHost);
  const computed = gateHostsMovedForShare(gateHosts, sharePct);
  if (fromOps?.hasLedgerShare && hosts.length > 0) {
    const after = computed.length ? computed.join(',') : 'none';
    const currentExplicit = explicitPool ? explicitPool.join(',') : 'none';
    if (after !== currentExplicit || fromOps.poolUntil !== fromOps.shareUntil) {
      convergeCheckPoolLedger(opts.stateRoot ?? elanousStateRoot(), after, sharePct, opts.nowMs);
    }
  }
  return new Set(computed.map((h) => h.toLowerCase()));
}

/** One lane of the desk's own last count (last-scale.json). `hosts` = for each server of the lane, the checks it runs now and the ones it can still take. */
interface LaneCount { lane: string; jobKind?: string; queued: number; running: number; /** Of the queued ones: comparisons of the hand line. One starts at a time. */ comparing?: number; capRoom?: number | null; hosts?: Record<string, { running: number; free: number }> }

interface PoolSplit { moved: Set<string>; kept: Set<string>; othersWait: boolean }
/** ONE-SPLIT-A-PASS (12-29 07:29Z, 08:06Z): the desk writes its count anew while a pass runs. The room list then offered a server that the placement
 *  had already given to the landing checks, and every waiting check was refused there. Whoever holds a map here reads the split once. */
export type PoolSplits = Map<string, PoolSplit>;
let splits: PoolSplits | null = null;
export function withPoolSplits<T>(held: PoolSplits, fn: () => T): T {
  const outer = splits; splits = held;
  try { return fn(); } finally { splits = outer; }
}
function splitMoved(hosts: readonly PoolHostCandidate[], opts: { stateRoot?: string; nowMs?: number }): PoolSplit {
  const root = opts.stateRoot ?? elanousStateRoot(), had = splits?.get(root);
  if (had) return had;
  const split = splitNow(hosts, opts);
  if (hosts.length) splits?.set(root, split);
  return split;
}

/** DESK-SHARES-CHECK-SERVERS · RECEIPTS-KEEP-A-SERVER: how the moved servers are split between the landing checks and the other checks.
 *  12-24 02:49Z: share 100, 28 landing checks waited or ran, one server was kept for each, so all 15 were barred: 74 receipts stood still for
 *  two hours while the running checks sat on 9 servers.
 *  Kept for landing = checks that run or may start now ÷ what one server takes, rounded up, + 1; servers that run a landing check first; the others keep 2 usable ones while they wait.
 *  LIGHT-CHECKS-GET-IDLE-SERVERS (12-29 00:26Z): 48 of 52 waiting landing checks were comparisons, and the seats on hand servers were not counted. Two
 *  servers were left to 700 light checks while the kept ones had 16 seats free. One comparison counts, and what the hand servers take is not kept here.
 *  An old count still decides (the last one known). Without any count half of the servers is kept, never all of them. */
function splitNow(hosts: readonly PoolHostCandidate[], opts: { stateRoot?: string; nowMs?: number }): PoolSplit {
  const moved = movedGateHostSet(hosts, opts), all = [...moved];
  if (!all.length) return { moved, kept: moved, othersWait: false };
  const lanes = lastCounts(opts.stateRoot ?? elanousStateRoot());
  const landing = lanes?.find(l => l.lane === 'cheap-check' && !l.jobKind && Number.isFinite(l.queued + l.running));
  if (!landing) return { moved, kept: new Set(all.slice(0, Math.ceil(all.length / 2))), othersWait: false }; // not-policy: half, as the rule says
  const others = lanes!.find(l => l.lane === 'pregate' && !l.jobKind), othersWait = (others?.queued ?? 0) > 0;
  const seenOn = (l: LaneCount | undefined) => new Map(Object.entries(l?.hosts ?? {}).filter(([, n]) => n.running + n.free > 0).map(([h, n]) => [h.toLowerCase(), n]));
  const on = seenOn(landing), onOthers = seenOn(others);
  // A server that neither lane can use now counts for nobody: two servers left to the others must be two that take a check.
  const usable = all.filter(h => on.has(h) || onOthers.has(h)), pool = usable.length ? usable : all;
  const serving = pool.flatMap(h => { const n = on.get(h); return n ? [n.running + n.free] : []; });
  const perServer = serving.length ? serving.reduce((a, b) => a + b, 0) / serving.length : 1;
  // Not the length of the line but what may start now: 12-24 02:52Z the line jumped to 113 for a lane that runs 16 at once.
  const waiting = Math.max(0, landing.queued - Math.max(0, (landing.comparing ?? 0) - 1)); // not-policy: one comparison may start
  const mayRun = Math.min(waiting + landing.running, landing.running + (landing.capRoom ?? Infinity));
  const elsewhere = [...on].reduce((sum, [h, n]) => sum + (moved.has(h) ? 0 : n.running + n.free), 0);
  const want = Math.ceil(Math.max(0, mayRun - elsewhere) / perServer) + 1; // not-policy: the one for the next landing check
  const most = othersWait ? Math.max(1, pool.length - 2) : all.length; // not-policy: two servers stay with the checks that wait
  const rank = (h: string) => (on.get(h)?.running ?? 0) > 0 ? 0 : usable.includes(h) ? 1 : 2;
  const order = [...all].sort((a, b) => rank(a) - rank(b));
  const kept = new Set(order.slice(0, Math.min(want, most)));
  if (othersWait && typeof landing.capRoom === 'number') lendSpare(kept, moved, on, onOthers, landing.running + landing.capRoom);
  return { moved, kept, othersWait };
}

/** FREE-CHECK-PLACES-ARE-LENT (12-29 12:02Z): the landing checks may run `limit` at once. 50 places were kept for them, 25 of those stood free, and 359
 *  light checks waited. A kept server that runs no landing check is lent while the places left without it still cover the whole limit, so whatever
 *  landing check comes next finds one. As soon as they do not, nothing is lent any more and the server runs empty and comes back.
 *  A server that runs a light check takes no landing check (the desk keeps the two apart), so its places are not counted for landing. */
function lendSpare(kept: Set<string>, moved: ReadonlySet<string>, on: ReadonlyMap<string, { running: number; free: number }>, onOthers: ReadonlyMap<string, { running: number; free: number }>, limit: number): void {
  const places = (h: string) => { const n = on.get(h); return n && !onOthers.get(h)?.running ? n.running + n.free : 0; };
  let spare = [...on.keys()].reduce((sum, h) => sum + (kept.has(h) || !moved.has(h) ? places(h) : 0), 0) - limit;
  const idle = [...kept].filter(h => !on.get(h)?.running && ((on.get(h)?.free ?? 0) > 0 || (onOthers.get(h)?.running ?? 0) > 0)).sort((a, b) => places(a) - places(b));
  for (const h of idle) if (spare >= places(h)) { spare -= places(h); kept.delete(h); }
}

/** The moved servers that the other checks must leave alone now. */
export function barredGateHostSet(hosts: readonly PoolHostCandidate[], opts: { stateRoot?: string; nowMs?: number } = {}): Set<string> {
  return splitMoved(hosts, opts).kept;
}

/** The moved servers that take landing checks now: all of them, less the ones left to other checks that wait (a server never runs both). */
export function landingGateHostSet(hosts: readonly PoolHostCandidate[], opts: { stateRoot?: string; nowMs?: number } = {}): Set<string> {
  const { moved, kept, othersWait } = splitMoved(hosts, opts);
  return othersWait ? kept : moved;
}

function lastCounts(stateRoot: string): LaneCount[] | null {
  try {
    const scale = JSON.parse(readFileSync(join(stateRoot, 'gate-desk', 'last-scale.json'), 'utf8')) as { lanes?: LaneCount[] };
    return Array.isArray(scale.lanes) ? scale.lanes : null;
  } catch { return null; }
}
