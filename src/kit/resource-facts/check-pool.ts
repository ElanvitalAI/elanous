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

/** The desk counts every minute; a count older than this says nothing about now. */
const FRESH_MS = 600_000; // not-policy: ten missed counts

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

/** DESK-SHARES-CHECK-SERVERS: the moved servers the other checks must leave alone now — one for each landing check that waits or runs, and one
 *  more for the next. The rest take whatever check waits. 12-23 20:03: at share 100 all 31 had moved, no landing check waited, and 179 other
 *  checks stood still for an hour and a half. How much waits is the desk's own last count; without a fresh one all moved servers stay barred. */
export function barredGateHostSet(hosts: readonly PoolHostCandidate[], opts: { stateRoot?: string; nowMs?: number } = {}): Set<string> {
  const moved = movedGateHostSet(hosts, opts);
  if (!moved.size) return moved;
  const wanted = landingChecksNow(opts.stateRoot ?? elanousStateRoot(), opts.nowMs ?? Date.now());
  return wanted === null ? moved : new Set([...moved].slice(0, Math.ceil(wanted) + 1)); // not-policy: the one for the next landing check
}

function landingChecksNow(stateRoot: string, nowMs: number): number | null {
  try {
    const scale = JSON.parse(readFileSync(join(stateRoot, 'gate-desk', 'last-scale.json'), 'utf8')) as { at: string; lanes: { lane: string; jobKind?: string; queued: number; running: number }[] };
    const age = nowMs - Date.parse(scale.at), lane = scale.lanes.find(l => l.lane === 'cheap-check' && !l.jobKind);
    const n = lane ? lane.queued + lane.running : NaN;
    return age < FRESH_MS && Number.isFinite(n) ? n : null;
  } catch { return null; }
}
