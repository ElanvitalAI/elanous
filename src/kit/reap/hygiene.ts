// MACROPHAGE-HYGIENE-MERGE (0.4.8 P2) — Unified macrophage hygiene policy runner absorbing
// tmp-gc, wt-hygiene, host-orphan-pty, and host-gc into kit:reap + maintenance window.
// All numeric thresholds come from graphs/policies/macrophage-hygiene.yaml (zero hardcoded policy constants).

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { lsofBin } from './lsof.js';
import { reclaimWorktrees, type ReclaimRun } from './worktree-reclaim.js';
import { markFolderCommitOutcome, recordFolderCommitBeforeRemove, removedFoldersLedgerPath } from './removed-commit-ledger.js';
import { readAllOpenPrs } from '../work-pull/open-pr-pages.js';

export interface AbsorbedTriggerSpec {
  readonly id: 'tmp-gc' | 'wt-hygiene' | 'host-orphan-pty' | 'host-gc';
  readonly tokens: readonly string[];
  readonly target: string;
}

export interface MacrophageHygienePolicy {
  readonly version: 1;
  readonly absorbedTriggers: readonly AbsorbedTriggerSpec[];
  readonly maintenanceWindow: {
    readonly startHourUtc: number;
    readonly endHourUtc: number;
    readonly allowEmergencyTmpGc: boolean;
  };
  readonly tmpGc: {
    readonly maxDiskUsedPct: number;
    readonly staleAgeHours: number;
    readonly maxEntriesPerTick: number;
  };
  readonly wtHygiene: {
    readonly staleDays: number;
    readonly requireClean: boolean;
    readonly maxPrunePerTick: number;
    readonly maxScanPerTick: number;
    readonly scratchpadExpiryHours: number;
    readonly skipExpiredScratchpads: boolean;
    readonly scratchpadPathMarkers: readonly string[];
  };
  readonly hostOrphanPty: {
    readonly zombieMinAgeHours: number;
    readonly orphanShellMinAgeHours: number;
    readonly maxReapPerTick: number;
    readonly delegateTo: string;
  };
  readonly hostGc: {
    readonly staleCacheDays: number;
    readonly maxEntriesPerTick: number;
  };
}

export interface TmpDiskEntry {
  readonly path: string;
  readonly ageHours: number;
  readonly bytes: number;
}

export interface HygieneWorktreeEntry {
  readonly path: string;
  readonly branch: string | null;
  readonly clean: boolean;
  readonly ageDays: number;
  readonly underAllowedRoot: boolean;
}

export interface OrphanPtyCandidate {
  readonly pid: number;
  readonly ppid: number;
  readonly state: string;
  readonly executable: string;
  readonly ageHours: number;
  readonly command: string;
}

export interface HostGcCacheEntry {
  readonly path: string;
  readonly ageDays: number;
  readonly bytes: number;
}

export interface MacrophageHygieneObservation {
  readonly now: Date;
  readonly diskUsedPct: number;
  readonly tmpEntries: readonly TmpDiskEntry[];
  readonly worktrees: readonly HygieneWorktreeEntry[];
  readonly worktreeScanCursor?: number;
  readonly worktreeCursorFile?: string;
  readonly ptyCandidates: readonly OrphanPtyCandidate[];
  readonly hostGcEntries: readonly HostGcCacheEntry[];
}

export interface MacrophageHygieneActuators {
  readonly removePath: (path: string) => boolean;
  readonly pruneWorktree: (path: string) => boolean;
  readonly reapExactPid: (candidate: OrphanPtyCandidate) => boolean;
}

export interface WorktreeScanReceipt {
  readonly total: number;
  readonly skippedExpiredScratchpads: number;
  readonly eligible: number;
  readonly scanned: number;
  readonly cursorStart: number;
  readonly cursorNext: number;
  readonly pageCapped: boolean;
}

export interface MacrophageHygieneReceipt {
  readonly schema: 'macrophage-hygiene-receipt/1';
  readonly at: string;
  readonly inMaintenanceWindow: boolean;
  readonly emergencyTmpGcTriggered: boolean;
  readonly tmpGcRemoved: readonly string[];
  readonly prunedWorktrees: readonly string[];
  readonly skippedDirtyWorktrees: readonly string[];
  readonly worktreeScan: WorktreeScanReceipt;
  readonly reapedPids: readonly number[];
  readonly hostGcRemoved: readonly string[];
  readonly freedBytes: number;
  readonly deferredTracks: readonly string[];
}

export interface LegacyTriggerMatch {
  readonly triggerId: AbsorbedTriggerSpec['id'];
  readonly kind: 'cron' | 'launchd';
  readonly entry: string;
}

export interface LegacyTriggerRetireRow {
  readonly triggerId: AbsorbedTriggerSpec['id'];
  readonly kind: 'cron' | 'launchd';
  readonly entry: string;
  readonly rc: number;
}

export interface LegacyTriggerRetireReceipt {
  readonly schema: 'macrophage-trigger-retire-receipt/1';
  readonly ok: boolean;
  readonly retired: readonly LegacyTriggerRetireRow[];
  readonly remainingActive: number;
}

const SHELL_EXECUTABLES = new Set(['sh', 'bash', 'zsh', 'fish']);

export const DEFAULT_MACROPHAGE_HYGIENE_POLICY_PATH = join(
  resolve(import.meta.dir, '../../..'),
  'graphs/policies/macrophage-hygiene.yaml',
);

function reqPosNumber(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error(`macrophage-hygiene policy: ${label} must be a non-negative finite number`);
  }
  return value;
}

/** Parse and validate graphs/policies/macrophage-hygiene.yaml (fail-closed). */
export function parseMacrophageHygienePolicy(yamlText: string): MacrophageHygienePolicy {
  const raw = parseYaml(yamlText) as Record<string, unknown> | null;
  if (!raw || typeof raw !== 'object' || raw.version !== 1) {
    throw new Error('macrophage-hygiene policy: version must be 1');
  }
  const triggersRaw = raw.absorbed_triggers;
  if (!Array.isArray(triggersRaw) || triggersRaw.length === 0) {
    throw new Error('macrophage-hygiene policy: absorbed_triggers must be non-empty');
  }
  const absorbedTriggers: AbsorbedTriggerSpec[] = triggersRaw.map((row, idx) => {
    const r = row as Record<string, unknown>;
    if (typeof r?.id !== 'string' || !Array.isArray(r.tokens) || typeof r.target !== 'string') {
      throw new Error(`macrophage-hygiene policy: invalid absorbed_triggers[${idx}]`);
    }
    return {
      id: r.id as AbsorbedTriggerSpec['id'],
      tokens: r.tokens.map((t) => String(t).toLowerCase()),
      target: r.target,
    };
  });

  const mw = (raw.maintenance_window ?? {}) as Record<string, unknown>;
  const tg = (raw.tmp_gc ?? {}) as Record<string, unknown>;
  const wt = (raw.wt_hygiene ?? {}) as Record<string, unknown>;
  const pty = (raw.host_orphan_pty ?? {}) as Record<string, unknown>;
  const hgc = (raw.host_gc ?? {}) as Record<string, unknown>;

  return {
    version: 1,
    absorbedTriggers,
    maintenanceWindow: {
      startHourUtc: reqPosNumber(mw.start_hour_utc, 'maintenance_window.start_hour_utc'),
      endHourUtc: reqPosNumber(mw.end_hour_utc, 'maintenance_window.end_hour_utc'),
      allowEmergencyTmpGc: mw.allow_emergency_tmp_gc === true,
    },
    tmpGc: {
      maxDiskUsedPct: reqPosNumber(tg.max_disk_used_pct, 'tmp_gc.max_disk_used_pct'),
      staleAgeHours: reqPosNumber(tg.stale_age_hours, 'tmp_gc.stale_age_hours'),
      maxEntriesPerTick: reqPosNumber(tg.max_entries_per_tick, 'tmp_gc.max_entries_per_tick'),
    },
    wtHygiene: {
      staleDays: reqPosNumber(wt.stale_days, 'wt_hygiene.stale_days'),
      requireClean: wt.require_clean !== false,
      maxPrunePerTick: reqPosNumber(wt.max_prune_per_tick, 'wt_hygiene.max_prune_per_tick'),
      maxScanPerTick: reqPosNumber(wt.max_scan_per_tick, 'wt_hygiene.max_scan_per_tick'),
      scratchpadExpiryHours: reqPosNumber(wt.scratchpad_expiry_hours, 'wt_hygiene.scratchpad_expiry_hours'),
      skipExpiredScratchpads: wt.skip_expired_scratchpads !== false,
      scratchpadPathMarkers: (() => {
        if (!Array.isArray(wt.scratchpad_path_markers) || wt.scratchpad_path_markers.length === 0) {
          throw new Error('macrophage-hygiene policy: wt_hygiene.scratchpad_path_markers must be non-empty');
        }
        return wt.scratchpad_path_markers.map((m) => String(m));
      })(),
    },
    hostOrphanPty: {
      zombieMinAgeHours: reqPosNumber(pty.zombie_min_age_hours, 'host_orphan_pty.zombie_min_age_hours'),
      orphanShellMinAgeHours: reqPosNumber(pty.orphan_shell_min_age_hours, 'host_orphan_pty.orphan_shell_min_age_hours'),
      maxReapPerTick: reqPosNumber(pty.max_reap_per_tick, 'host_orphan_pty.max_reap_per_tick'),
      delegateTo: typeof pty.delegate_to === 'string' ? pty.delegate_to : 'kit:reap',
    },
    hostGc: {
      staleCacheDays: reqPosNumber(hgc.stale_cache_days, 'host_gc.stale_cache_days'),
      maxEntriesPerTick: reqPosNumber(hgc.max_entries_per_tick, 'host_gc.max_entries_per_tick'),
    },
  };
}

export function loadMacrophageHygienePolicy(path = DEFAULT_MACROPHAGE_HYGIENE_POLICY_PATH): MacrophageHygienePolicy {
  if (!existsSync(path)) throw new Error(`macrophage-hygiene policy missing: ${path}`);
  return parseMacrophageHygienePolicy(readFileSync(path, 'utf8'));
}

/** Whether `now` falls inside the configured UTC maintenance window. */
export function isInMaintenanceWindow(now: Date, policy: MacrophageHygienePolicy): boolean {
  const hour = now.getUTCHours();
  const { startHourUtc, endHourUtc } = policy.maintenanceWindow;
  if (startHourUtc === endHourUtc) return true;
  if (startHourUtc < endHourUtc) return hour >= startHourUtc && hour < endHourUtc;
  return hour >= startHourUtc || hour < endHourUtc;
}

/** Find legacy cron lines and launchd labels absorbed by macrophage-hygiene.yaml. */
export function findAbsorbedLegacyTriggers(
  input: { readonly cronLines: readonly string[]; readonly launchdLabels: readonly string[] },
  policy: MacrophageHygienePolicy,
): LegacyTriggerMatch[] {
  const matches: LegacyTriggerMatch[] = [];
  for (const rawLine of input.cronLines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const lower = line.toLowerCase();
    for (const trig of policy.absorbedTriggers) {
      if (trig.tokens.some((tok) => lower.includes(tok))) {
        matches.push({ triggerId: trig.id, kind: 'cron', entry: line });
        break;
      }
    }
  }
  for (const rawLabel of input.launchdLabels) {
    const label = rawLabel.trim();
    if (!label) continue;
    const lower = label.toLowerCase();
    for (const trig of policy.absorbedTriggers) {
      if (trig.tokens.some((tok) => lower.includes(tok))) {
        matches.push({ triggerId: trig.id, kind: 'launchd', entry: label });
        break;
      }
    }
  }
  return matches;
}

/** Retire matched legacy cron/launchd triggers and produce a receipt with per-trigger exit codes. */
export function retireAbsorbedLegacyTriggers(
  input: { readonly cronLines: readonly string[]; readonly launchdLabels: readonly string[] },
  policy: MacrophageHygienePolicy,
  actuators: {
    readonly retireCronLine: (line: string) => number;
    readonly bootoutLaunchd: (label: string) => number;
  },
): LegacyTriggerRetireReceipt {
  const matches = findAbsorbedLegacyTriggers(input, policy);
  const retired: LegacyTriggerRetireRow[] = [];
  let remainingActive = 0;
  for (const m of matches) {
    const rc = m.kind === 'cron' ? actuators.retireCronLine(m.entry) : actuators.bootoutLaunchd(m.entry);
    retired.push({ triggerId: m.triggerId, kind: m.kind, entry: m.entry, rc });
    if (rc !== 0) remainingActive += 1;
  }
  return {
    schema: 'macrophage-trigger-retire-receipt/1',
    ok: remainingActive === 0,
    retired,
    remainingActive,
  };
}

/** Default filesystem actuator for isolated test universes. */
export function createFilesystemHygieneActuators(reapExactPid: (c: OrphanPtyCandidate) => boolean): MacrophageHygieneActuators {
  return {
    removePath(targetPath: string): boolean {
      try {
        if (!existsSync(targetPath)) return false;
        rmSync(targetPath, { recursive: true, force: true });
        return true;
      } catch {
        return false;
      }
    },
    pruneWorktree(targetPath: string): boolean {
      try {
        if (!existsSync(targetPath)) return false;
        rmSync(targetPath, { recursive: true, force: true });
        return true;
      } catch {
        return false;
      }
    },
    reapExactPid,
  };
}

/** True when `targetPath` sits under a configured scratchpad directory marker. */
export function isScratchpadWorktreePath(targetPath: string, policy: MacrophageHygienePolicy): boolean {
  const normalized = targetPath.replaceAll('\\', '/');
  return policy.wtHygiene.scratchpadPathMarkers.some((marker) => normalized.includes(marker));
}

/** True when an expired session scratchpad worktree should be skipped instead of scanned by wt-hygiene. */
export function isExpiredScratchpadWorktree(targetPath: string, ageDays: number, policy: MacrophageHygienePolicy): boolean {
  if (!policy.wtHygiene.skipExpiredScratchpads) return false;
  if (!isScratchpadWorktreePath(targetPath, policy)) return false;
  return ageDays * 24 >= policy.wtHygiene.scratchpadExpiryHours;
}

/** Slice one bounded rotating page from `entries` starting at `cursorStart`, wrapping modulo `entries.length`. */
export function selectWorktreeScanPage<T>(
  entries: readonly T[],
  cursorStart: number,
  pageCap: number,
): { readonly page: readonly T[]; readonly cursorStart: number; readonly cursorNext: number; readonly pageCapped: boolean } {
  const total = entries.length;
  if (total === 0 || pageCap <= 0) {
    return { page: [], cursorStart: 0, cursorNext: 0, pageCapped: total > 0 && pageCap <= 0 };
  }
  const normalizedStart = ((Math.trunc(cursorStart) % total) + total) % total;
  if (total <= pageCap) {
    return { page: [...entries], cursorStart: 0, cursorNext: 0, pageCapped: false };
  }
  const page: T[] = [];
  for (let offset = 0; offset < pageCap; offset += 1) {
    page.push(entries[(normalizedStart + offset) % total]!);
  }
  const cursorNext = (normalizedStart + page.length) % total;
  return { page, cursorStart: normalizedStart, cursorNext, pageCapped: true };
}

/** Compute next cursor index after `removedOriginalIndices` are deleted from `[0..totalEligible - 1]`. */
export function computeNextWorktreeCursor(
  totalEligible: number,
  cursorStart: number,
  scannedCount: number,
  removedOriginalIndices: readonly number[],
  pageCapped: boolean,
): number {
  const remaining = totalEligible - removedOriginalIndices.length;
  if (remaining <= 0 || !pageCapped) return 0;
  const target = (cursorStart + scannedCount) % totalEligible;
  let shifted = target;
  for (const idx of removedOriginalIndices) {
    if (idx < target) shifted -= 1;
  }
  return ((shifted % remaining) + remaining) % remaining;
}

/** Run one unified macrophage hygiene pass across all 4 absorbed tracks. */
export function runMacrophageHygienePass(
  obs: MacrophageHygieneObservation,
  policy: MacrophageHygienePolicy,
  actuators: MacrophageHygieneActuators,
): MacrophageHygieneReceipt {
  const inWindow = isInMaintenanceWindow(obs.now, policy);
  const emergencyTmpGc = policy.maintenanceWindow.allowEmergencyTmpGc
    && obs.diskUsedPct >= policy.tmpGc.maxDiskUsedPct;

  const tmpGcRemoved: string[] = [];
  const prunedWorktrees: string[] = [];
  const skippedDirtyWorktrees: string[] = [];
  const reapedPids: number[] = [];
  const hostGcRemoved: string[] = [];
  const deferredTracks: string[] = [];
  let freedBytes = 0;

  // 1) tmp-gc: runs in maintenance window OR immediately on disk threshold breach.
  if (inWindow || emergencyTmpGc) {
    const eligibleTmp = [...obs.tmpEntries]
      .filter((e) => e.ageHours >= policy.tmpGc.staleAgeHours)
      .sort((a, b) => b.ageHours - a.ageHours)
      .slice(0, policy.tmpGc.maxEntriesPerTick);
    for (const entry of eligibleTmp) {
      if (actuators.removePath(entry.path)) {
        tmpGcRemoved.push(entry.path);
        freedBytes += entry.bytes;
      }
    }
  } else {
    deferredTracks.push('tmp-gc');
  }

  // 2) wt-hygiene: maintenance window only; skip expired scratchpads before scanning a bounded page.
  const initialCursor = obs.worktreeScanCursor ?? readCursorFile(obs.worktreeCursorFile);
  let worktreeScan: WorktreeScanReceipt = {
    total: obs.worktrees.length,
    skippedExpiredScratchpads: 0,
    eligible: 0,
    scanned: 0,
    cursorStart: initialCursor,
    cursorNext: initialCursor,
    pageCapped: false,
  };
  if (inWindow) {
    const nonExpiredScratchpads: HygieneWorktreeEntry[] = [];
    let skippedExpiredScratchpads = 0;
    for (const wt of obs.worktrees) {
      if (isExpiredScratchpadWorktree(wt.path, wt.ageDays, policy)) {
        skippedExpiredScratchpads += 1;
        continue;
      }
      nonExpiredScratchpads.push(wt);
    }
    const indexedEntries = nonExpiredScratchpads.map((wt, origIdx) => ({ wt, origIdx }));
    const sliced = selectWorktreeScanPage(indexedEntries, initialCursor, policy.wtHygiene.maxScanPerTick);
    let pruned = 0;
    const removedIndices: number[] = [];
    const sortedPage = [...sliced.page].sort((a, b) => b.wt.ageDays - a.wt.ageDays);
    for (const { wt, origIdx } of sortedPage) {
      if (!wt.underAllowedRoot || wt.branch === null || wt.ageDays < policy.wtHygiene.staleDays) continue;
      if (policy.wtHygiene.requireClean && !wt.clean) {
        skippedDirtyWorktrees.push(wt.path);
        continue;
      }
      if (pruned >= policy.wtHygiene.maxPrunePerTick) break;
      if (actuators.pruneWorktree(wt.path)) {
        prunedWorktrees.push(wt.path);
        removedIndices.push(origIdx);
        pruned += 1;
      }
    }
    const adjustedCursorNext = computeNextWorktreeCursor(
      nonExpiredScratchpads.length,
      sliced.cursorStart,
      sliced.page.length,
      removedIndices,
      sliced.pageCapped,
    );
    writeCursorFile(obs.worktreeCursorFile, adjustedCursorNext, obs.now);
    worktreeScan = {
      total: obs.worktrees.length,
      skippedExpiredScratchpads,
      eligible: nonExpiredScratchpads.length,
      scanned: sliced.page.length,
      cursorStart: sliced.cursorStart,
      cursorNext: adjustedCursorNext,
      pageCapped: sliced.pageCapped,
    };
  } else {
    deferredTracks.push('wt-hygiene');
  }

  // 3) host-orphan-pty: delegates exact-PID reaping to kit:reap (always eligible when verified).
  const eligiblePty = [...obs.ptyCandidates]
    .filter((c) => {
      const isZombie = c.state.startsWith('Z') && c.ageHours >= policy.hostOrphanPty.zombieMinAgeHours;
      const isOrphanShell = c.ppid === 1 && SHELL_EXECUTABLES.has(c.executable) && c.ageHours >= policy.hostOrphanPty.orphanShellMinAgeHours;
      return isZombie || isOrphanShell;
    })
    .sort((a, b) => b.ageHours - a.ageHours)
    .slice(0, policy.hostOrphanPty.maxReapPerTick);
  for (const cand of eligiblePty) {
    if (actuators.reapExactPid(cand)) {
      reapedPids.push(cand.pid);
    }
  }

  // 4) host-gc: maintenance window only.
  if (inWindow) {
    const eligibleCache = [...obs.hostGcEntries]
      .filter((e) => e.ageDays >= policy.hostGc.staleCacheDays)
      .sort((a, b) => b.ageDays - a.ageDays)
      .slice(0, policy.hostGc.maxEntriesPerTick);
    for (const entry of eligibleCache) {
      if (actuators.removePath(entry.path)) {
        hostGcRemoved.push(entry.path);
        freedBytes += entry.bytes;
      }
    }
  } else {
    deferredTracks.push('host-gc');
  }

  return {
    schema: 'macrophage-hygiene-receipt/1',
    at: obs.now.toISOString(),
    inMaintenanceWindow: inWindow,
    emergencyTmpGcTriggered: emergencyTmpGc,
    tmpGcRemoved,
    prunedWorktrees,
    skippedDirtyWorktrees,
    worktreeScan,
    reapedPids,
    hostGcRemoved,
    freedBytes,
    deferredTracks,
  };
}

export interface ParsedGitWorktreeEntry {
  readonly path: string;
  readonly head: string | null;
  readonly branch: string | null;
  readonly locked: boolean;
  readonly prunable: boolean;
}

/** Parse `git worktree list --porcelain` blocks into structured rows. */
export function parseGitWorktreePorcelain(stdout: string): ParsedGitWorktreeEntry[] {
  const rows: ParsedGitWorktreeEntry[] = [];
  let cur: { path: string; head: string | null; branch: string | null; locked: boolean; prunable: boolean } | null = null;
  for (const line of stdout.split(/\r?\n/)) {
    if (line.startsWith('worktree ')) {
      if (cur) rows.push(cur);
      cur = { path: line.slice(9).trim(), head: null, branch: null, locked: false, prunable: false };
    } else if (!cur) {
      continue;
    } else if (line.startsWith('HEAD ')) {
      cur.head = line.slice(5).trim();
    } else if (line.startsWith('branch ')) {
      cur.branch = line.slice(7).trim().replace(/^refs\/heads\//, '');
    } else if (line === 'locked' || line.startsWith('locked ')) {
      cur.locked = true;
    } else if (line === 'prunable' || line.startsWith('prunable ')) {
      cur.prunable = true;
    }
  }
  if (cur) rows.push(cur);
  return rows;
}

export interface GitWorktreeHygieneResult {
  readonly schema: 'wt-hygiene-page-receipt/1';
  readonly repoPath: string;
  readonly apply: boolean;
  readonly protection: {
    readonly openHeadsVerified: boolean;
    readonly busyPathsVerified: boolean;
    readonly openHeadCount: number;
    readonly busyEntryCount: number;
  };
  readonly totalRegistered: number;
  readonly missingDirCount: number;
  readonly recentSkippedCount: number;
  readonly skippedExpiredScratchpads: number;
  readonly candidateCount: number;
  readonly scannedCount: number;
  readonly cursorStart: number;
  readonly cursorNext: number;
  readonly pageCapped: boolean;
  readonly removed: readonly string[];
  readonly skipped: Readonly<Record<string, number>>;
}

export interface GitWorktreeHygieneDeps {
  readonly runGit: (args: readonly string[], cwd?: string) => { readonly status: number; readonly stdout: string; readonly stderr: string };
  readonly pathExists: (p: string) => boolean;
  readonly statMtimeMs: (p: string) => number | null;
  readonly readText: (p: string) => string | null;
  readonly resolveOpenHeads?: () => ReadonlySet<string> | null;
  readonly resolveBusyPaths?: () => readonly string[] | null;
  readonly now: () => Date;
}

const MS_PER_HOUR = 60 * 60 * 1000;
const MS_PER_DAY = 24 * MS_PER_HOUR;

function defaultRunGit(args: readonly string[], cwd?: string): { status: number; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return { status: 0, stdout, stderr: '' };
  } catch (err) {
    const e = err as { status?: number | null; stdout?: string; stderr?: string };
    return { status: typeof e.status === 'number' ? e.status : 1, stdout: e.stdout ?? '', stderr: e.stderr ?? '' };
  }
}

function defaultResolveOpenHeads(): ReadonlySet<string> {
  const raw = readAllOpenPrs({ args: [] });
  if (!Array.isArray(raw)) throw new Error('open PR snapshot did not return an array');
  const heads = new Set<string>();
  for (const row of raw) {
    const pr = row as { headRefName?: unknown; headRefOid?: unknown };
    if (typeof pr.headRefName === 'string' && pr.headRefName) heads.add(pr.headRefName);
    if (typeof pr.headRefOid === 'string' && pr.headRefOid) heads.add(pr.headRefOid);
  }
  return heads;
}

/** Collect `/proc/<pid>/cwd` paths on Linux; fail closed if any living PID's cwd cannot be read. */
export function collectLinuxProcCwdPaths(io: {
  readonly listProc: () => readonly string[];
  readonly readLink: (path: string) => string;
  readonly pathExists: (path: string) => boolean;
  readonly pidAlive: (pid: number) => boolean;
} = {
  listProc: () => readdirSync('/proc'),
  readLink: (p) => readlinkSync(p),
  pathExists: (p) => existsSync(p),
  pidAlive: (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ESRCH') return false;
      throw err;
    }
  },
}): string[] {
  const cwds: string[] = [];
  for (const pid of io.listProc()) {
    if (!/^\d+$/.test(pid)) continue;
    try {
      const cwd = io.readLink(`/proc/${pid}/cwd`);
      if (!cwd) throw new Error(`empty cwd for /proc/${pid}`);
      cwds.push(cwd);
    } catch (err) {
      if (io.pathExists(`/proc/${pid}`) || io.pidAlive(Number(pid))) {
        throw new Error(`wt-hygiene: cannot inspect /proc/${pid}/cwd (${err instanceof Error ? err.message : String(err)})`);
      }
    }
  }
  return cwds;
}

/** Guardian only. Inspect every process independently of ancestry and session.
 * A denied cwd does not imply a denied fd table. Failure to enumerate proc itself still aborts. */
export function guardianProcPaths(io = {
  list: (dir: string): string[] => readdirSync(dir),
  link: (file: string): string => readlinkSync(file),
}): string[] {
  const paths = new Set<string>();
  const skipped = (err: unknown) => ['EACCES', 'EPERM', 'ENOENT', 'ESRCH'].includes((err as NodeJS.ErrnoException).code ?? '');
  const inspect = (file: string) => {
    try {
      const target = io.link(file);
      if (target.startsWith('/')) paths.add(target);
    } catch (err) {
      if (!skipped(err)) throw err;
    }
  };
  for (const pid of io.list('/proc')) {
    if (!/^\d+$/.test(pid)) continue;
    const base = `/proc/${pid}`;
    inspect(`${base}/cwd`);
    let fds: string[];
    try { fds = io.list(`${base}/fd`); } catch (err) {
      if (skipped(err)) continue;
      throw err;
    }
    for (const fd of fds) inspect(`${base}/fd/${fd}`);
  }
  return [...paths];
}

/** Strict cwd verification for general git hygiene. Guardian also checks accessible file descriptors. */
export function defaultResolveBusyPaths(guardian = false): readonly string[] {
  const entries: string[] = [];
  const psStdout = execFileSync('ps', ['-eo', 'args'], { maxBuffer: 64 * 1024 * 1024, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  for (const line of psStdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed) entries.push(trimmed);
  }
  if (process.platform === 'linux') {
    entries.push(...(guardian ? guardianProcPaths() : collectLinuxProcCwdPaths()));
  } else {
    const lsofStdout = execFileSync(lsofBin(), guardian ? ['-w', '-nP', '-Fn0'] : ['-w', '-d', 'cwd', '-Fn'], { maxBuffer: 64 * 1024 * 1024, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    for (const line of lsofStdout.split(guardian ? /\0\n?/ : /\r?\n/)) {
      if (line.startsWith('n/')) entries.push(line.slice(1));
    }
  }
  return entries;
}

const DEFAULT_GIT_WT_DEPS: GitWorktreeHygieneDeps = {
  runGit: defaultRunGit,
  pathExists: (p) => existsSync(p),
  statMtimeMs: (p) => { try { return statSync(p).mtimeMs; } catch { return null; } },
  readText: (p) => { try { return readFileSync(p, 'utf8'); } catch { return null; } },
  resolveOpenHeads: defaultResolveOpenHeads,
  resolveBusyPaths: defaultResolveBusyPaths,
  now: () => new Date(),
};

/** True when a process argv / cwd entry names `wtPath` (or a path under it). */
export function matchesBusyEntry(wtPath: string, entry: string): boolean {
  if (entry === wtPath || entry.startsWith(`${wtPath}/`)) return true;
  let from = 0;
  while (from <= entry.length - wtPath.length) {
    const idx = entry.indexOf(wtPath, from);
    if (idx === -1) return false;
    const prev = idx === 0 ? '' : entry[idx - 1]!;
    const next = entry[idx + wtPath.length] ?? '';
    const leftOk = !prev || /[\s="'`:,]/.test(prev);
    const rightOk = !next || /[\s/"'`:,]/.test(next);
    if (leftOk && rightOk) return true;
    from = idx + wtPath.length;
  }
  return false;
}

function worktreeAgeDays(wtPath: string, nowMs: number, deps: GitWorktreeHygieneDeps): number | null {
  const mtimes: number[] = [];
  const rootMtime = deps.statMtimeMs(wtPath);
  if (rootMtime !== null) mtimes.push(rootMtime);
  const gitFile = deps.readText(join(wtPath, '.git'));
  if (gitFile) {
    const gitDir = gitFile.trim().replace(/^gitdir:\s*/, '');
    for (const sub of ['HEAD', 'index']) {
      const m = deps.statMtimeMs(join(gitDir, sub));
      if (m !== null) mtimes.push(m);
    }
  }
  if (mtimes.length === 0) return null;
  return Math.max(0, (nowMs - Math.max(...mtimes)) / MS_PER_DAY);
}

function readCursorFile(cursorFile: string | undefined): number {
  if (!cursorFile || !existsSync(cursorFile)) return 0;
  try {
    const parsed = JSON.parse(readFileSync(cursorFile, 'utf8')) as { cursor?: unknown };
    return typeof parsed.cursor === 'number' && Number.isFinite(parsed.cursor) && parsed.cursor >= 0 ? Math.trunc(parsed.cursor) : 0;
  } catch {
    return 0;
  }
}

function writeCursorFile(cursorFile: string | undefined, cursor: number, now: Date): void {
  if (!cursorFile) return;
  try {
    mkdirSync(dirname(cursorFile), { recursive: true });
    writeFileSync(cursorFile, `${JSON.stringify({ cursor, updatedAt: now.toISOString() })}\n`, 'utf8');
  } catch (err) {
    throw new Error(`wt-hygiene: cannot persist cursor file ${cursorFile}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * Bounded paginated git worktree hygiene pass:
 * skips expired scratchpad worktrees via fast O(1) stat before slicing `max_scan_per_tick`,
 * so 1.8k+ shared-repo registrations never exceed loop node timeouts.
 */
export function scanAndCleanGitWorktreesPaged(
  input: {
    readonly repoPath: string;
    readonly stateRoot?: string;
    readonly policy?: MacrophageHygienePolicy;
    readonly cursorFile?: string;
    readonly scanCap?: number;
    readonly apply?: boolean;
    readonly pruneMissing?: boolean;
    readonly openHeads?: ReadonlySet<string>;
    readonly busyPaths?: readonly string[];
  },
  deps: GitWorktreeHygieneDeps = DEFAULT_GIT_WT_DEPS,
): GitWorktreeHygieneResult {
  const policy = input.policy ?? loadMacrophageHygienePolicy();
  const now = deps.now();
  const nowMs = now.getTime();

  let openHeads: ReadonlySet<string> | null = input.openHeads ?? null;
  let openHeadsVerified = input.openHeads !== undefined;
  let openHeadsErr = '';
  if (!openHeadsVerified && deps.resolveOpenHeads) {
    try {
      const resolved = deps.resolveOpenHeads();
      if (resolved) {
        openHeads = resolved;
        openHeadsVerified = true;
      }
    } catch (e) {
      openHeadsErr = e instanceof Error ? e.message : String(e);
    }
  }

  let busyPaths: readonly string[] | null = input.busyPaths ?? null;
  let busyPathsVerified = input.busyPaths !== undefined;
  let busyPathsErr = '';
  if (!busyPathsVerified && deps.resolveBusyPaths) {
    try {
      const resolved = deps.resolveBusyPaths();
      if (resolved) {
        busyPaths = resolved;
        busyPathsVerified = true;
      }
    } catch (e) {
      busyPathsErr = e instanceof Error ? e.message : String(e);
    }
  }

  if (input.apply && (!openHeadsVerified || !busyPathsVerified)) {
    throw new Error(
      `wt-hygiene --apply refused (fail-closed): protection info unavailable (` +
        `openHeads=${openHeadsVerified ? 'ok' : openHeadsErr || 'unverified'}, ` +
        `busyPaths=${busyPathsVerified ? 'ok' : busyPathsErr || 'unverified'})`,
    );
  }

  const listed = deps.runGit(['-C', input.repoPath, 'worktree', 'list', '--porcelain']);
  if (listed.status !== 0) {
    throw new Error(`wt-hygiene: git worktree list failed (rc=${listed.status}): ${listed.stderr.trim() || listed.stdout.trim()}`);
  }
  const allRows = parseGitWorktreePorcelain(listed.stdout);
  const registered = allRows.slice(1); // Index 0 is always the primary/bare repository checkout.

  let missingDirCount = 0;
  let recentSkippedCount = 0;
  let skippedExpiredScratchpads = 0;
  const skipped: Record<string, number> = {};
  const bump = (reason: string) => { skipped[reason] = (skipped[reason] ?? 0) + 1; };

  const candidates: Array<{ row: ParsedGitWorktreeEntry; ageDays: number }> = [];
  for (const row of registered) {
    if (!deps.pathExists(row.path)) {
      missingDirCount += 1;
      continue;
    }
    const ageDays = worktreeAgeDays(row.path, nowMs, deps);
    if (ageDays === null) {
      bump('stat-unreadable');
      continue;
    }
    if (isExpiredScratchpadWorktree(row.path, ageDays, policy)) {
      skippedExpiredScratchpads += 1;
      bump('expired-scratchpad');
      continue;
    }
    if (ageDays < policy.wtHygiene.staleDays) {
      recentSkippedCount += 1;
      continue;
    }
    candidates.push({ row, ageDays });
  }

  const indexedCandidates = candidates.map((entry, origIdx) => ({ ...entry, origIdx }));
  const cursorStart = readCursorFile(input.cursorFile);
  const scanCap = input.scanCap !== undefined && input.scanCap > 0 ? Math.trunc(input.scanCap) : policy.wtHygiene.maxScanPerTick;
  const { page, cursorStart: resolvedStart, pageCapped } = selectWorktreeScanPage(indexedCandidates, cursorStart, scanCap);

  const safeOpenHeads = openHeads ?? new Set<string>();
  const safeBusyPaths = busyPaths ?? [];
  const removed: string[] = [];
  const removedIndices: number[] = [];

  for (const { row, origIdx } of page) {
    if (row.locked) { bump('locked'); continue; }
    if (safeBusyPaths.some((b) => matchesBusyEntry(row.path, b))) { bump('busy'); continue; }
    if ((row.head && safeOpenHeads.has(row.head)) || (row.branch && safeOpenHeads.has(row.branch))) { bump('open-pr-head'); continue; }
    if (removed.length >= policy.wtHygiene.maxPrunePerTick) { bump('prune-cap'); continue; }

    if (policy.wtHygiene.requireClean) {
      const st = deps.runGit(['--no-optional-locks', 'status', '--porcelain', '--ignored=matching'], row.path);
      if (st.status !== 0 || st.stdout.trim()) { bump('dirty'); continue; }
    }
    const unpushed = deps.runGit(['log', '--oneline', '-1', 'HEAD', '--not', '--remotes'], row.path);
    if (unpushed.status !== 0 || unpushed.stdout.trim()) { bump('unpushed'); continue; }

    if (input.apply) {
      const ledgerPath = input.stateRoot
        ? removedFoldersLedgerPath(input.stateRoot)
        : input.cursorFile
          ? join(dirname(input.cursorFile), 'removed-folders.jsonl')
          : join(dirname(input.repoPath), 'removed-folders.jsonl');
      const commit = row.head ?? '';
      const remoteRef = deps.runGit(['for-each-ref', '--contains', commit, '--format=%(refname)', '--count=1', 'refs/remotes'], row.path);
      const where = (remoteRef.status === 0 && remoteRef.stdout.trim()) ? remoteRef.stdout.trim() : 'remotes';
      const recorded = recordFolderCommitBeforeRemove(ledgerPath, {
        folder: row.path, commit, where, by: 'wt-hygiene', at: now.toISOString(),
      });
      if (!recorded.ok) { bump(recorded.why); continue; }
      const headNow = deps.runGit(['rev-parse', '--verify', 'HEAD'], row.path);
      if (headNow.status === 0 && headNow.stdout.trim() && headNow.stdout.trim() !== commit) {
        markFolderCommitOutcome(ledgerPath, { folder: row.path, commit, ok: false, error: 'head-changed' });
        bump('head-changed');
        continue;
      }
      const rm = deps.runGit(['-C', input.repoPath, 'worktree', 'remove', row.path]);
      markFolderCommitOutcome(ledgerPath, { folder: row.path, commit, ok: rm.status === 0, ...(rm.status === 0 ? {} : { error: 'remove-failed' }) });
      if (rm.status === 0) {
        removed.push(row.path);
        removedIndices.push(origIdx);
      } else {
        bump('remove-failed');
      }
    } else {
      removed.push(row.path);
    }
  }

  if (input.apply && input.pruneMissing) {
    deps.runGit(['-C', input.repoPath, 'worktree', 'prune']);
  }
  const adjustedCursorNext = computeNextWorktreeCursor(
    candidates.length,
    resolvedStart,
    page.length,
    input.apply ? removedIndices : [],
    pageCapped,
  );
  writeCursorFile(input.cursorFile, adjustedCursorNext, now);

  return {
    schema: 'wt-hygiene-page-receipt/1',
    repoPath: input.repoPath,
    apply: Boolean(input.apply),
    protection: {
      openHeadsVerified,
      busyPathsVerified,
      openHeadCount: safeOpenHeads.size,
      busyEntryCount: safeBusyPaths.length,
    },
    totalRegistered: registered.length,
    missingDirCount,
    recentSkippedCount,
    skippedExpiredScratchpads,
    candidateCount: candidates.length,
    scannedCount: page.length,
    cursorStart: resolvedStart,
    cursorNext: adjustedCursorNext,
    pageCapped,
    removed,
    skipped,
  };
}

export interface SourceWorktreePolicy {
  readonly repositories: readonly string[];
  readonly producerPatterns: readonly string[];
  readonly minAgeHours: number;
  readonly maxRemovePerRepo: number;
  readonly openPrTimeoutMs: number;
  readonly gitTimeoutMs: number;
  readonly salvageDir: string;
}

export function parseSourceWorktreePolicy(text: string): SourceWorktreePolicy {
  const raw = (parseYaml(text) as Record<string, unknown> | null)?.source_worktree_reap as Record<string, unknown> | undefined;
  const paths = (key: string): string[] => {
    const value = raw?.[key];
    if (!Array.isArray(value) || !value.length || !value.every((v): v is string =>
      typeof v === 'string' && !isAbsolute(v) && v.split('/').every(part => part && part !== '.' && part !== '..'))) {
      throw new Error(`source_worktree_reap.${key}: expected home-relative paths`);
    }
    return value;
  };
  const positive = (key: string): number => {
    const value = reqPosNumber(raw?.[key], `source_worktree_reap.${key}`);
    if (!Number.isSafeInteger(value) || value === 0) throw new Error(`source_worktree_reap.${key}: expected positive integer`);
    return value;
  };
  const salvageDir = raw?.salvage_dir;
  if (typeof salvageDir !== 'string' || isAbsolute(salvageDir)
    || !salvageDir.split('/').every(part => /^[\w-]+$/u.test(part))) {
    throw new Error('source_worktree_reap.salvage_dir: expected state-relative directory');
  }
  return {
    repositories: paths('repositories'),
    producerPatterns: paths('producer_patterns'),
    minAgeHours: positive('min_age_hours'),
    maxRemovePerRepo: positive('max_remove_per_repo'),
    openPrTimeoutMs: positive('open_pr_timeout_ms'),
    gitTimeoutMs: positive('git_timeout_ms'),
    salvageDir,
  };
}

export function loadSourceWorktreePolicy(): SourceWorktreePolicy {
  return parseSourceWorktreePolicy(readFileSync(DEFAULT_MACROPHAGE_HYGIENE_POLICY_PATH, 'utf8'));
}

function sourceOpenHeads(repo: string, timeoutMs: number): ReadonlySet<string> {
  const origin = execFileSync('git', ['-C', repo, 'remote', 'get-url', 'origin'], { encoding: 'utf8', timeout: timeoutMs }).trim();
  const slug = /^(?:https?:\/\/github\.com\/|git@github\.com:)([\w.-]+\/[\w.-]+?)(?:\.git)?$/u.exec(origin)?.[1];
  if (!slug) throw new Error('source worktree origin is not a GitHub repository');
  const raw = readAllOpenPrs({ cwd: repo, args: ['--repo', slug] }, timeoutMs);
  if (!Array.isArray(raw) || raw.some(row => typeof row?.headRefName !== 'string' || !row.headRefName
    || typeof row?.headRefOid !== 'string' || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(row.headRefOid))) {
    throw new Error('source worktree open PR inventory is incomplete');
  }
  return new Set(raw.flatMap(pr => [pr.headRefName as string, pr.headRefOid as string]));
}

/** The detached guardian host pass. Unknown HQ identity or per-repo protection keeps checkouts untouched. */
export function runSourceWorktreePass(i: {
  home: string; stateRoot: string; host: string; hqHost: string | null; apply: boolean; nowMs: number; policy: SourceWorktreePolicy; list?: import('./listed-first.js').DeletionList;
  heldAtHq?: (commit: string) => boolean; onLacks?: (commit: string) => void;
}, deps: {
  openHeads?: typeof sourceOpenHeads;
  cwds?: () => readonly string[] | null;
} = {}): Array<ReclaimRun | { repoGit: string; error: string }> {
  if (!i.hqHost || i.host.toLowerCase() === i.hqHost.toLowerCase()) return [];
  return i.policy.repositories.flatMap<ReclaimRun | { repoGit: string; error: string }>(relativeRepo => {
    const repoGit = join(i.home, relativeRepo);
    if (!existsSync(repoGit)) return [];
    let openHeads: ReadonlySet<string> | null = null;
    try { openHeads = (deps.openHeads ?? sourceOpenHeads)(repoGit, i.policy.openPrTimeoutMs); } catch { /* fail closed */ }
    try {
      return [reclaimWorktrees({
        repoGit, stateRoot: i.stateRoot, nowMs: i.nowMs, apply: i.apply, ...(i.list ? { list: i.list } : {}),
        originMain: '', // Source checkouts are recoverable independently of a local main ref.
        policy: { minAgeH: i.policy.minAgeHours, maxPerRun: i.policy.maxRemovePerRepo, keepPrefixes: [], countMax: i.policy.maxRemovePerRepo },
        source: {
          home: i.home, pathPatterns: i.policy.producerPatterns, openHeads,
          salvageDir: i.policy.salvageDir, gitTimeoutMs: i.policy.gitTimeoutMs, ...(i.heldAtHq ? { heldAtHq: i.heldAtHq, onLacks: i.onLacks } : {}),
        },
        ...(deps.cwds ? { cwds: deps.cwds } : process.platform === 'linux' ? { cwds: () => {
          try { return collectLinuxProcCwdPaths(); } catch { return null; }
        } } : {}),
      })];
    } catch (error) {
      return [{ repoGit, error: error instanceof Error ? error.message : String(error) }];
    }
  });
}

/** Report only: a deleted Linux cwd is identified by the kernel's readlink suffix. */
export function removedCwdProcesses(host: string, deps: {
  platform?: string; procRoot?: string; ps?: () => string;
} = {}): { processes: Array<{ host: string; pid: number; owner: string; ageSeconds: number }>; errors: string[] } {
  const processes: Array<{ host: string; pid: number; owner: string; ageSeconds: number }> = [];
  const errors: string[] = [];
  if ((deps.platform ?? process.platform) !== 'linux') return { processes, errors: ['removed cwd inspection unsupported on this operating system'] };
  let rows: string;
  try { rows = (deps.ps ?? (() => execFileSync('ps', ['-eo', 'pid=,user:256=,etimes='], { encoding: 'utf8', timeout: 10_000 })))(); }
  catch (e) { return { processes, errors: [`process inventory failed: ${String(e)}`] }; }
  if (!rows.trim()) return { processes, errors: ['process inventory empty'] };
  for (const row of rows.trim().split('\n')) {
    const m = /^\s*(\d+)\s+(\S+)\s+(\d+)\s*$/.exec(row);
    if (!m || m[2] === 'unknown' || Number(m[1]) <= 0 || !Number.isSafeInteger(Number(m[3]))) { errors.push(`invalid process inventory row: ${row}`); continue; }
    const pid = Number(m[1]);
    try {
      const cwd = readlinkSync(join(deps.procRoot ?? '/proc', String(pid), 'cwd'));
      if (!cwd) errors.push(`empty cwd for pid ${pid}`);
      else if (cwd.endsWith(' (deleted)')) processes.push({ host, pid, owner: m[2]!, ageSeconds: Number(m[3]) });
    } catch (e) {
      // A process may exit between ps and readlink; do not claim it was inspected.
      errors.push(`cannot inspect cwd for pid ${pid}: ${String(e)}`);
    }
  }
  return { processes, errors };
}
