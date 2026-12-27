import { opsNumber, policiesDir, withOpsValues } from '../kit/ops-values/reader.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

/** CAPSULE-SNAPSHOT-POOL port: all mutations, including writers/refcount changes, share exclusive(). */
export interface WorkspaceRow {
  path: string; kind: 'capsule-ws' | 'mission-pad' | 'mission-workdir' | 'fleet-batch' | 'snapshot' | 'autopsy';
  state: 'live' | 'dead' | 'harvested'; changedAt: number; ownerAlive: boolean | null; owner?: string; keepReason?: string;
  salvageBeforeUnmount?: boolean; tombstone?: boolean; identity?: string; expiresAt?: number; bytes: number; upperBytes: number; mounts: string[]; refcount?: number; pinned?: boolean;
}
export interface WorkspaceFolder { path: string; mtime: number; bytes: number; kind?: WorkspaceRow['kind']; identity?: string; owner?: string }
/** `ignored` = what git ignores in the folder («git status» calls it clean): a `.env`, a result file, `node_modules/`. */
export interface WorkspaceInspection { inUse: boolean; clean: boolean; pushed: boolean; activityAt: number; reason?: string; ignored?: readonly string[] }
export interface WorkspaceGcPort {
  exclusive<T>(fn: () => T): T;
  tryExclusive?<T>(fn: () => T): { ran: true; value: T } | { ran: false };
  registerRoot?(path: string, kind: WorkspaceRow['kind'], repo?: string): void;
  inspectMissionWorkdir?(row: WorkspaceRow): WorkspaceInspection;
  rows(): WorkspaceRow[]; folders(): WorkspaceFolder[];
  /** One row as it is written. `rows()` measures every folder on the host first; who changes one row must not wait for that. */
  row?(path: string): WorkspaceRow | undefined;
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
export interface GcPolicy { yellow: number; red: number; grace: number; ttl: number; quota: number; evictionOrder: readonly string[]; rebuildable?: readonly string[] }
export interface GcSummary { freedBytes: number; orphans: number; evictions: number; refusals: number; removed?: string[]; skippedBusy?: boolean }
export function workspaceGcPolicy(stateRoot?: string): GcPolicy {
  const n = (key: string) => opsNumber('capsule-workspace-gc.yaml#' + key, stateRoot);
  const yellow = n('yellow_bytes');
  const doc = withOpsValues('capsule-workspace-gc.yaml', parse(readFileSync(join(policiesDir(), 'capsule-workspace-gc.yaml'), 'utf8')), { stateRoot }) as { eviction_order: string[]; rebuildable_folders: string[] };
  if (!Array.isArray(doc.eviction_order) || new Set(doc.eviction_order).size !== 3 || doc.eviction_order.some(k => !['snapshot', 'harvested', 'autopsy'].includes(k))) throw Error('Invalid workspace eviction ladder');
  if (!Array.isArray(doc.rebuildable_folders) || doc.rebuildable_folders.some(k => typeof k !== 'string' || !/^[\w.-]+$/.test(k))) throw Error('Invalid workspace rebuildable folders');
  return { rebuildable: doc.rebuildable_folders, evictionOrder: doc.eviction_order, yellow, red: Math.min(yellow, n('red_bytes')), grace: n('orphan_grace_ms'), ttl: n('dead_ttl_ms'), quota: n('upper_quota_bytes') };
}

/** An ignored path goes with its folder only when a build makes it again: a folder whose own name is on the policy list. Without a policy list, or when the paths were not read, nothing may go. */
const keptByIgnored = (paths: readonly string[] | undefined, rebuildable: readonly string[] = []) =>
  paths === undefined || paths.some(p => !p.endsWith('/') || !rebuildable.includes(p.slice(0, -1).split('/').at(-1)!));

/** Called by the existing readiness sweep; no independent timer. Ownership unknown always retains. */
export function sweepWorkspaceGc(port: WorkspaceGcPort, policy: GcPolicy, now: number): GcSummary {
  const run = (): GcSummary => {
    const out: GcSummary = { freedBytes: 0, orphans: 0, evictions: 0, refusals: 0 };
    const rows = port.rows(); // A failed ledger read must throw, never become an empty ledger.
    const known = new Set(rows.map(r => r.path)), orphans = new Set<string>();
    for (const f of port.folders()) if (!known.has(f.path)) {
      const mwd = f.kind === 'mission-workdir';
      if (!mwd && now - f.mtime <= policy.grace) continue;
      const row: WorkspaceRow = { path: f.path, kind: f.kind ?? 'capsule-ws', state: 'dead', ownerAlive: false,
        ...(mwd ? { owner: f.owner ?? 'unregistered' } : {}), identity: f.identity, changedAt: f.mtime, bytes: f.bytes, upperBytes: 0, mounts: [] };
      port.put(row); rows.push(row); known.add(f.path);
      if (now - f.mtime > policy.grace) { orphans.add(row.path); out.orphans++; }
    }
    const pressure = port.freeBytes() < policy.yellow;
    const order = policy.evictionOrder;
    const rank = (r: WorkspaceRow) => { const n = order.indexOf(r.kind === 'snapshot' ? r.kind : r.state === 'harvested' ? r.state : r.kind); return n < 0 ? order.length : n; };
    rows.sort((a, b) => rank(a) - rank(b) || a.changedAt - b.changedAt);
    for (const row of rows) {
      if (row.kind === 'mission-workdir') {
        // DIRECTOR 12-23: a folder that cannot be read is always kept, a half-finished removal too — file times prove nothing. The row holds the
        // reason and every sweep reads the folder again: the removal goes on only once Git reads it and every condition below holds.
        const insp = row.state !== 'live' && row.ownerAlive === false ? port.inspectMissionWorkdir?.(row) : undefined;
        const keep = row.state === 'live' || row.ownerAlive === true ? 'mission-live' : row.ownerAlive === null ? 'owner-unknown'
          : !insp ? 'inspection-unavailable' : insp.inUse ? 'process-in-use' : insp.reason ? insp.reason
          : !insp.clean ? 'uncommitted-edits' : !insp.pushed ? 'unpushed-commits'
          : keptByIgnored(insp.ignored, policy.rebuildable) ? 'ignored-files'
          : !row.tombstone && now <= (row.expiresAt ?? Math.max(row.changedAt, insp.activityAt) + policy.ttl) ? 'within-idle-ttl' : null;
        if (keep) {
          if (row.keepReason !== keep) port.put({ ...row, keepReason: keep });
          if (keep !== 'mission-live' && keep !== 'within-idle-ttl') { port.refusal(row.path, keep); out.refusals++; }
          continue;
        }
        if (!row.tombstone || row.keepReason) port.put({ ...row, keepReason: undefined, tombstone: true });
        row.tombstone = true; row.keepReason = undefined;
        try {
          for (const mount of [...row.mounts].sort((a, b) => b.length - a.length)) { port.unmount(mount); row.mounts = row.mounts.filter(m => m !== mount); port.put(row); }
          const before = port.freeBytes(); port.remove(row); (out.removed ??= []).push(row.path); out.freedBytes += Math.max(0, port.freeBytes() - before);
        } catch (e) { port.refusal(row.path, String(e)); out.refusals++; }
        continue;
      }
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
        (out.removed ??= []).push(row.path);
        out.freedBytes += Math.max(0, port.freeBytes() - before);
        if (evict) out.evictions++;
      } catch (e) { port.refusal(row.path, String(e)); out.refusals++; }
    }
    if (port.freeBytes() < policy.red) port.prescription('Disk red: reclaim salvaged workspaces; cow promotions refused, virtual allowed.');
    port.observe(out);
    return out;
  };
  if (port.tryExclusive) {
    const attempt = port.tryExclusive(run);
    return attempt.ran ? attempt.value : { freedBytes: 0, orphans: 0, evictions: 0, refusals: 0, skippedBusy: true };
  }
  return port.exclusive(run);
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
