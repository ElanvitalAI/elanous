import { opsNumber, policiesDir, withOpsValues } from '../kit/ops-values/reader.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { hostname } from 'node:os';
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
  saveMissionWorkdirAtHq?(row: WorkspaceRow): WorkspaceInspection;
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
/** The copy of a failed body that stays longer than a day, and why. */
export const FAILED_STAYS = 'failed-copy-stays: ';
/** HQ says it with the clean-up of a spot (capsule-workspace-gc.yaml#short_disk_autopsy_ms); not told = the ordinary time. */
export const SPOT_AUTOPSY_ENV = 'ELANOUS_SPOT_AUTOPSY_MS';
/** HQ says it with the clean-up of a rented server (host-room.yaml#failed_copies_host): the age from which the copy of a failed body goes, once HQ holds all of it. */
export const FAILED_COPY_ENV = 'ELANOUS_FAILED_COPY_MS';
/** HQ says it to every other rented server it answers: the copy keeps its old times, but it goes only when HQ holds all of it. */
export const FAILED_COPY_ASKS_ENV = 'ELANOUS_FAILED_COPY_ASKS';
export interface GcPolicy { yellow: number; red: number; grace: number; ttl: number; quota: number; evictionOrder: readonly string[]; rebuildable?: readonly string[]; hqSaveHosts?: readonly string[];
  /** the ignored paths of an ended run that are not its own state (ended-run-state.ts) · not told = all of them */ runState?: (row: WorkspaceRow, ignored: readonly string[]) => readonly string[];
  /** how long the copy of a failed body stays while `short` says that the disk its copy lies on has too little room */ shortAutopsy?: number; short?: (copy: string) => boolean;
  /** the copies of failed bodies go only when HQ holds all of them (failed-copy.ts) · not told = by their time alone. `at`: null = HQ holds all of it · words = why it stays · absent = not looked at yet */ failed?: { /** not told = the old times */ readonly afterMs?: number; readonly at: ReadonlyMap<string, string | null> } }
export interface GcSummary { freedBytes: number; orphans: number; evictions: number; refusals: number; removed?: string[]; skippedBusy?: boolean }
export function workspaceGcPolicy(stateRoot?: string): GcPolicy {
  const n = (key: string) => opsNumber('capsule-workspace-gc.yaml#' + key, stateRoot);
  const yellow = n('yellow_bytes');
  const doc = withOpsValues('capsule-workspace-gc.yaml', parse(readFileSync(join(policiesDir(), 'capsule-workspace-gc.yaml'), 'utf8')), { stateRoot }) as { eviction_order: string[]; rebuildable_folders: string[]; hq_save_hosts: string[] };
  if (!Array.isArray(doc.eviction_order) || new Set(doc.eviction_order).size !== 3 || doc.eviction_order.some(k => !['snapshot', 'harvested', 'autopsy'].includes(k))) throw Error('Invalid workspace eviction ladder');
  if (!Array.isArray(doc.rebuildable_folders) || doc.rebuildable_folders.some(k => typeof k !== 'string' || !/^[\w.-]+$/.test(k))) throw Error('Invalid workspace rebuildable folders');
  if (!Array.isArray(doc.hq_save_hosts) || doc.hq_save_hosts.some(h => typeof h !== 'string' || !/^[a-z0-9][a-z0-9.-]*$/u.test(h))) throw Error('Invalid workspace HQ save hosts');
  return { rebuildable: doc.rebuildable_folders, hqSaveHosts: doc.hq_save_hosts, evictionOrder: doc.eviction_order, yellow, red: Math.min(yellow, n('red_bytes')), grace: n('orphan_grace_ms'), ttl: n('dead_ttl_ms'), quota: n('upper_quota_bytes') };
}

/** Single files a run of ours writes at a known place: whole paths, never a pattern. */
export function endedRunFiles(): string[] {
  const files = (parse(readFileSync(join(policiesDir(), 'capsule-workspace-gc.yaml'), 'utf8')) as { ended_run_files?: unknown }).ended_run_files;
  if (!Array.isArray(files) || files.some(f => typeof f !== 'string' || !/^[\w.-]+(?:\/[\w.-]+)*$/u.test(f))) throw Error('capsule-workspace-gc.yaml: ended_run_files is a list of file paths');
  return files as string[];
}

/** An ignored path goes with its folder only when a build makes it again: a folder whose own name is on the policy list. Without a policy list, or when the paths were not read, nothing may go. */
const keptByIgnored = (paths: readonly string[] | undefined, rebuildable: readonly string[] = []) =>
  paths === undefined || ignoredKept(paths, rebuildable).length > 0;
const ignoredKept = (paths: readonly string[] | undefined, rebuildable: readonly string[] = []): readonly string[] =>
  (paths ?? []).filter(p => !p.endsWith('/') || !rebuildable.includes(p.slice(0, -1).split('/').at(-1)!));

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
        const notRunState = (ignored: WorkspaceInspection['ignored']) => ignored && policy.runState ? policy.runState(row, ignored) : ignored;
        let insp = row.state !== 'live' && row.ownerAlive === false ? port.inspectMissionWorkdir?.(row) : undefined;
        // Only the unpushed reason may be resolved this way; all other retention checks run before any transfer.
        if (insp && !insp.inUse && !insp.reason && insp.clean && !insp.pushed && !keptByIgnored(notRunState(insp.ignored), policy.rebuildable)
          && (row.tombstone || now > (row.expiresAt ?? Math.max(row.changedAt, insp.activityAt) + policy.ttl))
          && policy.hqSaveHosts?.includes(hostname().toLowerCase())) insp = port.saveMissionWorkdirAtHq?.(row) ?? insp;
        const keep = row.state === 'live' || row.ownerAlive === true ? 'mission-live' : row.ownerAlive === null ? 'owner-unknown'
          : !insp ? 'inspection-unavailable' : insp.inUse ? 'process-in-use' : insp.reason ? insp.reason
          : !insp.clean ? 'uncommitted-edits' : !insp.pushed ? 'unpushed-commits'
          : keptByIgnored(notRunState(insp.ignored), policy.rebuildable) ? 'ignored-files'
          : !row.tombstone && now <= (row.expiresAt ?? Math.max(row.changedAt, insp.activityAt) + policy.ttl) ? 'within-idle-ttl' : null;
        if (keep) {
          if (row.keepReason !== keep) port.put({ ...row, keepReason: keep });
          if (keep !== 'mission-live' && keep !== 'within-idle-ttl') { port.refusal(row.path, keep === 'ignored-files' ? `${keep}: ${ignoredKept(notRunState(insp?.ignored), policy.rebuildable).slice(0, 3).join(', ')}` : keep); out.refusals++; }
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
      // Every folder that stays says why in its own row, as the finished work folders above do.
      const stays = (why: string) => { if (row.keepReason !== why) { row.keepReason = why; port.put(row); } };
      if (row.ownerAlive !== false || row.state === 'live') { stays(row.ownerAlive === null && row.state !== 'live' ? 'owner-unknown' : 'owner-running'); continue; }
      const snapshot = row.kind === 'snapshot';
      if (snapshot && (row.refcount !== 0 || row.pinned !== false)) { stays(row.refcount !== 0 ? 'snapshot-in-use' : 'snapshot-pinned'); continue; }
      const evict = pressure && port.freeBytes() < policy.yellow && rank(row) < 3;
      // The body's work is saved apart before its copy is kept, and `salvage` below makes sure once more. The copy itself is only for looking.
      const asked = row.kind === 'autopsy' ? policy.failed : undefined;
      const byTime = Math.min(row.expiresAt ?? row.changedAt + policy.ttl, row.kind === 'autopsy' && policy.shortAutopsy && policy.short?.(row.path) ? row.changedAt + policy.shortAutopsy : Infinity);
      // Owner-related reasons are stale once the owner has ended; retain other failure reasons.
      const toLookAt = () => { if (!row.keepReason || row.keepReason.startsWith('owner-')) stays('failed-copy-to-look-at'); };
      if (asked && now <= (asked.afterMs === undefined ? byTime : row.changedAt + asked.afterMs)) { toLookAt(); continue; }
      const why = asked ? asked.at.get(row.path) ?? (asked.at.has(row.path) ? null : 'not looked at yet') : null;
      if (why !== null) { stays(FAILED_STAYS + why); continue; }
      const ends = asked ? -Infinity : byTime;
      if (row.kind === 'autopsy' && now <= ends) { toLookAt(); continue; } // Disk pressure never overrides the failed-copy retention window.
      if (!evict && (snapshot || (!orphans.has(row.path) && row.state !== 'harvested' && now <= ends))) { stays(snapshot ? 'snapshot-room-enough' : 'within-idle-ttl'); continue; }
      let gone = false;
      try {
        if (row.salvageBeforeUnmount) port.salvage(row); // Overlay merged trees disappear on unmount.
        for (const mount of [...row.mounts].sort((a, b) => b.length - a.length)) { port.unmount(mount); row.mounts = row.mounts.filter(m => m !== mount); port.put(row); }
        if (!row.salvageBeforeUnmount) port.salvage(row);
        const before = port.freeBytes();
        port.remove(row); gone = true;
        (out.removed ??= []).push(row.path);
        out.freedBytes += Math.max(0, port.freeBytes() - before);
        if (evict) out.evictions++;
      } catch (e) { port.refusal(row.path, String(e)); out.refusals++; if (!gone) stays('removal-refused: ' + String(e).split('\n')[0]!.slice(0, 200)); } // not-policy: one line of a listing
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
