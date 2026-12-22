import { opsNumber, policiesDir, withOpsValues } from '../kit/ops-values/reader.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

/** CAPSULE-SNAPSHOT-POOL port: all mutations, including writers/refcount changes, share exclusive(). */
export interface WorkspaceRow {
  path: string; kind: 'capsule-ws' | 'mission-pad' | 'fleet-batch' | 'snapshot' | 'autopsy';
  state: 'live' | 'dead' | 'harvested'; changedAt: number; ownerAlive: boolean | null;
  salvageBeforeUnmount?: boolean; tombstone?: boolean; identity?: string; expiresAt?: number; bytes: number; upperBytes: number; mounts: string[]; refcount?: number; pinned?: boolean;
}
export interface WorkspaceFolder { path: string; mtime: number; bytes: number; kind?: WorkspaceRow['kind']; identity?: string }
export interface WorkspaceGcPort {
  exclusive<T>(fn: () => T): T;
  rows(): WorkspaceRow[]; folders(): WorkspaceFolder[];
  freeBytes(): number;
  /** Persist adopted orphan / refusal before touching the filesystem. */
  put(row: WorkspaceRow): void;
  salvage(row: WorkspaceRow): void;
  unmount(mount: string): void;
  /** autopsy eviction retains its upper/salvage; throws unless removal completed. */
  remove(row: WorkspaceRow): void;
  refusal(path: string, reason: string): void;
  prescription(reason: string): void;
  observe(summary: GcSummary): void;
}
export interface GcPolicy { yellow: number; red: number; grace: number; ttl: number; quota: number; evictionOrder: readonly string[] }
export interface GcSummary { freedBytes: number; orphans: number; evictions: number; refusals: number }
export function workspaceGcPolicy(stateRoot?: string): GcPolicy {
  const n = (key: string) => opsNumber('capsule-workspace-gc.yaml#' + key, stateRoot);
  const yellow = n('yellow_bytes');
  const doc = withOpsValues('capsule-workspace-gc.yaml', parse(readFileSync(join(policiesDir(), 'capsule-workspace-gc.yaml'), 'utf8')), { stateRoot }) as { eviction_order: string[] };
  if (!Array.isArray(doc.eviction_order) || new Set(doc.eviction_order).size !== 3 || doc.eviction_order.some(k => !['snapshot', 'harvested', 'autopsy'].includes(k))) throw Error('Invalid workspace eviction ladder');
  return { evictionOrder: doc.eviction_order, yellow, red: Math.min(yellow, n('red_bytes')), grace: n('orphan_grace_ms'), ttl: n('dead_ttl_ms'), quota: n('upper_quota_bytes') };
}

/** Called by the existing readiness sweep; no independent timer. Ownership unknown always retains. */
export function sweepWorkspaceGc(port: WorkspaceGcPort, policy: GcPolicy, now: number): GcSummary {
  return port.exclusive(() => {
    const out = { freedBytes: 0, orphans: 0, evictions: 0, refusals: 0 };
    const rows = port.rows(); // A failed ledger read must throw, never become an empty ledger.
    const known = new Set(rows.map(r => r.path)), orphans = new Set<string>();
    for (const f of port.folders()) if (!known.has(f.path) && now - f.mtime > policy.grace) {
      const row: WorkspaceRow = { path: f.path, kind: f.kind ?? 'capsule-ws', state: 'dead', ownerAlive: false,
        identity: f.identity, changedAt: f.mtime, bytes: f.bytes, upperBytes: 0, mounts: [] };
      port.put(row); rows.push(row); known.add(f.path); orphans.add(row.path); out.orphans++;
    }
    const pressure = port.freeBytes() < policy.yellow;
    const order = policy.evictionOrder;
    const rank = (r: WorkspaceRow) => { const n = order.indexOf(r.kind === 'snapshot' ? r.kind : r.state === 'harvested' ? r.state : r.kind); return n < 0 ? order.length : n; };
    rows.sort((a, b) => rank(a) - rank(b) || a.changedAt - b.changedAt);
    for (const row of rows) {
      if (row.ownerAlive !== false || row.state === 'live') continue;
      const snapshot = row.kind === 'snapshot';
      if (snapshot && (row.refcount !== 0 || row.pinned !== false)) continue;
      const evict = pressure && port.freeBytes() < policy.yellow && rank(row) < 3;
      if (!evict && (snapshot || (!orphans.has(row.path) && row.state !== 'harvested' && now <= (row.expiresAt ?? row.changedAt + policy.ttl)))) continue;
      try {
        if (row.salvageBeforeUnmount) port.salvage(row); // Overlay merged trees disappear on unmount.
        for (const mount of [...row.mounts].sort((a, b) => b.length - a.length)) { port.unmount(mount); row.mounts = row.mounts.filter(m => m !== mount); port.put(row); }
        if (!row.salvageBeforeUnmount) port.salvage(row);
        const before = port.freeBytes();
        port.remove(row);
        out.freedBytes += Math.max(0, port.freeBytes() - before);
        if (evict) out.evictions++;
      } catch (e) { port.refusal(row.path, String(e)); out.refusals++; }
    }
    if (port.freeBytes() < policy.red) port.prescription('Disk red: reclaim salvaged workspaces; cow promotions refused, virtual allowed.');
    port.observe(out);
    return out;
  });
}

/** The pool must perform promotion/write inside this door, not check a quota then write later. */
export type WorkspaceRefusal = 'workspace-unregistered' | 'workspace-not-live' | 'disk-red' | 'upper-quota' | 'upper-write-failed';
export function writeWorkspace<T>(port: WorkspaceGcPort, policy: GcPolicy, path: string,
  mode: 'virtual' | 'cow', upperGrowth: number, write: () => T): { ok: true; value: T } | { ok: false; reason: WorkspaceRefusal } {
  return port.exclusive(() => {
    const row = port.rows().find(r => r.path === path);
    const red = mode === 'cow' && port.freeBytes() < policy.red;
    const reason = !row ? 'workspace-unregistered' : row.state !== 'live' || row.ownerAlive !== true ? 'workspace-not-live' : red ? 'disk-red' :
      !Number.isSafeInteger(row.upperBytes) || row.upperBytes < 0 || !Number.isSafeInteger(upperGrowth) || upperGrowth < 0 || row.upperBytes + upperGrowth > policy.quota ? 'upper-quota' : null;
    if (reason) {
      port.refusal(path, reason);
      if (red) port.prescription('Disk red: refuse cow promotion; continue virtual.');
      return { ok: false, reason };
    }
    // Reserve first: a failed/partial write retains its reservation rather than undercounting usage.
    port.put({ ...row!, upperBytes: row!.upperBytes + upperGrowth });
    try { return { ok: true, value: write() }; }
    catch (e) { port.refusal(path, 'upper-write-failed: ' + String(e)); return { ok: false, reason: 'upper-write-failed' }; }
  });
}

/** Structural port for #49890 snapshotInventory; null evictability (missing head/cut facts) stays pinned. */
export function snapshotGcRows(root: string, inventory: { rows: { snapshot_sha: string; created: string }[];
  snapshots: { sha: string; refs: number; evictable: boolean | null | undefined }[] }, measure: (path: string) => number): WorkspaceRow[] {
  return inventory.snapshots.map(s => ({ path: join(root, 'capsule-ws', 'snap', s.sha), kind: 'snapshot',
    state: s.refs ? 'live' : 'dead', ownerAlive: s.refs ? true : false, refcount: s.refs, pinned: s.evictable !== true,
    changedAt: Math.max(0, ...inventory.rows.filter(r => r.snapshot_sha === s.sha).map(r => Date.parse(r.created))),
    bytes: measure(join(root, 'capsule-ws', 'snap', s.sha)), upperBytes: 0, mounts: [] }));
}
