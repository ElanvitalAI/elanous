import { Database } from 'bun:sqlite';
import { existsSync } from 'node:fs';
import { triggerRegistryPath } from '../loops/trigger-ledger-read.js';
import { loadTriggerHealthPolicy } from '../loops/trigger-memo.js';

export interface TriggerHealthKpi {
  exceptions: number;
  /** Open episodes past their response deadline (escalated_at stamped by notifyTriggerHealth). */
  escalated: number;
  oldestMinutes: number | null;
  byOwner: Record<string, number>;
  medianCloseMinutes: number | null;
  completion: boolean | null;
}

/** Counts open health episodes and computes close latency from the same durable ledger. */
export function triggerHealthKpi(db: Database, now: Date): TriggerHealthKpi {
  const rows = db.query<{ owner: string; first_at: string; closed_at: string | null; escalated_at: string | null }, []>(
    'SELECT owner, first_at, closed_at, escalated_at FROM graph_trigger_health').all();
  const open = rows.filter(row => row.closed_at === null);
  const byOwner: Record<string, number> = Object.create(null);
  for (const row of open) byOwner[row.owner] = (byOwner[row.owner] ?? 0) + 1;
  const ages = open.map(row => Math.max(0, now.getTime() - Date.parse(row.first_at)) / 60_000);
  const closed = rows.filter(row => row.closed_at !== null).map(row =>
    (Date.parse(row.closed_at!) - Date.parse(row.first_at)) / 60_000).filter(v => Number.isFinite(v) && v >= 0).sort((a, b) => a - b);
  const median = closed.length ? (closed[Math.floor((closed.length - 1) / 2)]! + closed[Math.floor(closed.length / 2)]!) / 2 : null;
  const policy = loadTriggerHealthPolicy();
  return { exceptions: open.length, escalated: open.filter(row => row.escalated_at !== null).length, oldestMinutes: ages.length ? Math.max(...ages) : null, byOwner,
    medianCloseMinutes: median, completion: open.length > policy.completionMaxExceptions ? false : median === null ? null : median <= policy.completionMedianMinutes };
}

/** Missing or unreadable ledger is unmeasured, never a fabricated zero. */
export function readTriggerHealthKpi(stateRoot: string, now: Date): TriggerHealthKpi | null {
  const file = triggerRegistryPath(stateRoot);
  if (!existsSync(file)) return null;
  let db: Database | undefined;
  try { db = new Database(file, { readonly: true }); return triggerHealthKpi(db, now); }
  catch { return null; }
  finally { db?.close(); }
}

export function formatTriggerHealthKpi(kpi: TriggerHealthKpi | null): string {
  if (!kpi) return 'trigger exceptions: UNMEASURED';
  const owners = Object.entries(kpi.byOwner).map(([owner, count]) => `${owner} ${count}`).join(', ') || 'none';
  return `trigger exceptions ${kpi.exceptions} (escalated ${kpi.escalated} · oldest ${kpi.oldestMinutes === null ? 'none' : `${kpi.oldestMinutes}m`} · owners ${owners}) · close median ${kpi.medianCloseMinutes === null ? 'UNMEASURED' : `${kpi.medianCloseMinutes}m`}`;
}

/** Owner labels used by ops overview task rows and the --owner filter. */
type OverviewOwnerKind = 'seat' | 'steward' | 'orchestrator' | 'external';
type OverviewOwner = `${OverviewOwnerKind}:${string}` | 'unassigned';

const OWNER_KINDS = new Set<OverviewOwnerKind>(['seat', 'steward', 'orchestrator', 'external']);

/** Normalize a task-card owner into a stable kind-prefixed overview key. */
export function normalizeOverviewOwner(value: unknown): OverviewOwner {
  if (typeof value !== 'string' || value.trim() === '') return 'unassigned';
  const normalized = value.trim();
  const separator = normalized.indexOf(':');
  if (separator >= 0) {
    const kind = normalized.slice(0, separator).toLowerCase() as OverviewOwnerKind;
    const name = normalized.slice(separator + 1).trim();
    if (OWNER_KINDS.has(kind) && name) return `${kind}:${name}`;
  }
  const kind = normalized.toLowerCase();
  if (kind === 'steward' || kind === 'orchestrator' || kind === 'external') return `${kind}:default`;
  return `seat:${normalized}`;
}

/** Whether a normalized owner key matches a CLI filter, accepting either the full key or its kind. */
export function matchesOverviewOwner(owner: OverviewOwner, filter?: string): boolean {
  if (!filter || filter === 'all') return true;
  const normalizedFilter = filter.trim();
  if (!normalizedFilter) return true;
  if (normalizedFilter.toLowerCase() === 'unassigned') return owner === 'unassigned';
  return owner === normalizeOverviewOwner(normalizedFilter) || owner.startsWith(`${normalizedFilter.toLowerCase()}:`);
}
