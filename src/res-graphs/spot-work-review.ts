import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { WorldSpotWorkReviewEvent } from '../resource-ledger/world-ledger-events.js';

type WorkKind = WorldSpotWorkReviewEvent['workKind'];
type HostClass = 'spot' | 'fixed' | 'local' | 'unknown';
type SourceRow = Record<string, unknown>;
const WORK_KINDS: WorkKind[] = ['impl', 'pregate', 'shard', 'review', 'relay', 'maint'];

/** A missing, oversized or corrupt source is unknown, never an empty day. */
function readRows(path: string | undefined): SourceRow[] | null {
  if (!path) return null;
  try {
    if (statSync(path).size > 64 * 1024 * 1024) return null;
    return readFileSync(path, 'utf8').split('\n').filter(Boolean).map(line => {
      const value: unknown = JSON.parse(line);
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid work event');
      return value as SourceRow;
    });
  } catch { return null; }
}

/** Aggregate only real source events; missing sources and unknown capability remain null. */
export function spotWorkReviewRows(args: {
  at: string; day: string; by: string; conductorDir?: string; stateRoot?: string; hosts: Map<string, HostClass>;
  fixedOnly: WorldSpotWorkReviewEvent['fixedOnly'];
}): WorldSpotWorkReviewEvent[] {
  const end = Date.parse(args.at);
  const start = end - 86_400_000;
  const conductor = readRows(args.conductorDir ? join(args.conductorDir, 'events.jsonl') : undefined);
  const train = readRows(args.stateRoot ? join(args.stateRoot, 'land-graph', 'train.jsonl') : undefined);
  return WORK_KINDS.map(workKind => {
    const source = workKind === 'impl' || workKind === 'pregate' ? conductor : workKind === 'shard' ? train : null;
    const counts = source ? { spot: 0, fixed: 0, local: 0, unknown: 0 } : null;
    let capable = 0;
    let capabilityUnknown = 0;
    let total = 0;
    for (const row of source ?? []) {
      const match = workKind === 'impl' ? row.kind === 'placed' : workKind === 'pregate' ? row.kind === 'pregate-done' : row.event === 'train.shard';
      const timestamp = workKind === 'shard' ? row.at : row.ts;
      const at = typeof timestamp === 'string' ? Date.parse(timestamp) : NaN;
      if (!match || !Number.isFinite(at) || at < start || at >= end) continue;
      const host = typeof row.host === 'string' ? row.host : '';
      const hostClass = args.hosts.get(host) ?? 'unknown';
      counts![hostClass]++;
      total++;
      if (hostClass === 'spot' || row.spotCapable === true) capable++;
      else if (row.spotCapable !== false) capabilityUnknown++;
    }
    return {
      event: 'world-spot-work-review', at: args.at, by: args.by, day: args.day,
      workKind, windowStart: new Date(start).toISOString(), counts,
      spotCapablePercent: total && capabilityUnknown === 0 ? 100 * capable / total : null,
      fixedOnly: args.fixedOnly,
    };
  });
}
