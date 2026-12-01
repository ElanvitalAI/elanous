// MACROPHAGE-HYGIENE-MERGE (0.4.8 P2) — Unified macrophage hygiene policy runner absorbing
// tmp-gc, wt-hygiene, host-orphan-pty, and host-gc into kit:reap + maintenance window.
// All numeric thresholds come from graphs/policies/macrophage-hygiene.yaml (zero hardcoded policy constants).

import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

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
  readonly ptyCandidates: readonly OrphanPtyCandidate[];
  readonly hostGcEntries: readonly HostGcCacheEntry[];
}

export interface MacrophageHygieneActuators {
  readonly removePath: (path: string) => boolean;
  readonly pruneWorktree: (path: string) => boolean;
  readonly reapExactPid: (candidate: OrphanPtyCandidate) => boolean;
}

export interface MacrophageHygieneReceipt {
  readonly schema: 'macrophage-hygiene-receipt/1';
  readonly at: string;
  readonly inMaintenanceWindow: boolean;
  readonly emergencyTmpGcTriggered: boolean;
  readonly tmpGcRemoved: readonly string[];
  readonly prunedWorktrees: readonly string[];
  readonly skippedDirtyWorktrees: readonly string[];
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

  // 2) wt-hygiene: maintenance window only; never deletes dirty or out-of-root worktrees.
  if (inWindow) {
    let pruned = 0;
    const sortedWts = [...obs.worktrees].sort((a, b) => b.ageDays - a.ageDays);
    for (const wt of sortedWts) {
      if (!wt.underAllowedRoot || wt.branch === null || wt.ageDays < policy.wtHygiene.staleDays) continue;
      if (policy.wtHygiene.requireClean && !wt.clean) {
        skippedDirtyWorktrees.push(wt.path);
        continue;
      }
      if (pruned >= policy.wtHygiene.maxPrunePerTick) break;
      if (actuators.pruneWorktree(wt.path)) {
        prunedWorktrees.push(wt.path);
        pruned += 1;
      }
    }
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
    reapedPids,
    hostGcRemoved,
    freedBytes,
    deferredTracks,
  };
}
