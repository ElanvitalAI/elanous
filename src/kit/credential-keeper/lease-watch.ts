// LEASE-SPEAKS-BEFORE-IT-ENDS — every static key lease in HQ's ledger whose computer is in service, read without that computer.
// On 22 December one computer left the list of remote tab hosts. Its lease was renewed for that list only, ended on 24 December, and nobody
// was told; until 1 January 18 light bodies there ended on it.
// Seen: one row per computer. Judged by: the newest lease of each key, remote_lease_renew_before_h. Repair: the owner's renewal of a lease
// that still runs. One that has ended is named to OP and not issued again by itself: whether the computer needs the key is a person's choice.
import type { StaticLeaseRecord } from '../../secret/static-lease.js';

export interface WatchedLeases {
  readonly host: string;
  /** still running, and close to its end */ readonly ending: readonly string[];
  /** ended, and nobody renewed or revoked it */ readonly ended: readonly string[];
  /** the earliest end among those named */ readonly endsAt: string | null;
}

/** Pure. `seen` = computers whose own disk is read by the remote check this round: that check renews there. */
export function watchLeases(records: readonly StaticLeaseRecord[], inService: ReadonlySet<string>, seen: ReadonlySet<string>, nowMs: number, renewBeforeH: number): WatchedLeases[] {
  const last = new Map<string, StaticLeaseRecord>();
  for (const r of records) {
    // A spot's own relay key is made and renewed with the spot.
    if (r.targetType !== 'host' || r.spotKey || !inService.has(r.target) || seen.has(r.target)) continue;
    const key = `${r.target}\n${r.cacheName}`, other = last.get(key);
    if (!other || other.issuedAt <= r.issuedAt) last.set(key, r);
  }
  const rows = new Map<string, { ending: string[]; ended: string[]; endsAt: string | null }>();
  for (const host of inService) if (!seen.has(host)) rows.set(host, { ending: [], ended: [], endsAt: null });
  for (const r of [...last.values()].sort((a, b) => a.cacheName.localeCompare(b.cacheName))) {
    if (r.revokedAt || r.revokePending) continue; // taken back on purpose
    const left = Date.parse(r.expiresAt) - nowMs, row = rows.get(r.target)!;
    if (!(left >= renewBeforeH * 3_600_000)) { // an unreadable end counts as ended
      (left > 0 ? row.ending : row.ended).push(r.cacheName.toUpperCase());
      if (row.endsAt === null || r.expiresAt < row.endsAt) row.endsAt = r.expiresAt;
    }
  }
  return [...rows].filter(([host]) => [...last.values()].some(r => r.target === host)).map(([host, row]) => ({ host, ...row }));
}

/** Live: the newest facts of the ledger and of the computers in service · null = not read, never «none». */
export function liveWatchedLeases(stateRoot: string, seen: ReadonlySet<string>, nowMs: number, renewBeforeH: number): WatchedLeases[] | null {
  try {
    const { readStaticLeaseRecords } = require('../../secret/static-lease.js') as typeof import('../../secret/static-lease.js');
    const { resourceFacts } = require('../resource-facts/index.js') as typeof import('../resource-facts/index.js');
    const hosts = resourceFacts().hosts.filter(h => h.health !== 'unhealthy' && !h.hq).map(h => h.host);
    return watchLeases(readStaticLeaseRecords(stateRoot), new Set(hosts), seen, nowMs, renewBeforeH);
  } catch { return null; }
}
