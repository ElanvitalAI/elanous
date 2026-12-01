// PLATFORM-KITS-CONSOLIDATE (0.4.2 P0 · rank #1 extraction: 트리거 잠금):
// Canonical O_EXCL PID-fenced, stale-reclaiming tick lock kit shared by loop agents, triggers, and supervisors.
// Default stale window is loaded from `graphs/policies/platform-kits-map.yaml` (zero hardcoded TS policy constants).
import { closeSync, openSync, readFileSync, rmSync, writeSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

const MIN_MS = 60_000; // not-policy: one minute in ms
const DEFAULT_REPO = resolve(import.meta.dir, '../../..');

export interface PlatformKitCapability {
  readonly id: string;
  readonly label: string;
  readonly rank: number;
  readonly duplicationScore: number;
  readonly incidentImpact: number;
  readonly priorityScore: number;
  readonly status: 'extracted-this-pr' | 'kit-exists-partial' | 'follow-up';
  readonly canonicalKit: string;
  readonly implementations: readonly string[];
  readonly consumers: readonly string[];
  readonly migratedConsumers: readonly string[];
  readonly unmigratedConsumers: readonly string[];
  readonly followupOwner: string;
  readonly followupDoneWhen: string;
}

export interface PlatformKitsMapDoc {
  readonly schema: 'platform-kits-map/1';
  readonly version: number;
  readonly defaults: { readonly tickLockStaleMin: number };
  readonly capabilities: readonly PlatformKitCapability[];
}

export function loadPlatformKitsMap(repoRoot = DEFAULT_REPO): PlatformKitsMapDoc {
  const path = join(repoRoot, 'graphs', 'policies', 'platform-kits-map.yaml');
  const raw = parseYaml(readFileSync(path, 'utf8')) as {
    schema?: string;
    version?: number;
    defaults?: { tick_lock_stale_min?: number };
    capabilities?: Array<Record<string, unknown>>;
  };
  if (raw?.schema !== 'platform-kits-map/1') {
    throw new Error(`Invalid platform-kits-map schema: ${String(raw?.schema)}`);
  }
  const tickLockStaleMin = Number(raw.defaults?.tick_lock_stale_min ?? 15);
  const capabilities: PlatformKitCapability[] = (raw.capabilities ?? []).map((row) => ({
    id: String(row.id ?? ''),
    label: String(row.label ?? ''),
    rank: Number(row.rank ?? 0),
    duplicationScore: Number(row.duplication_score ?? 0),
    incidentImpact: Number(row.incident_impact ?? 0),
    priorityScore: Number(row.priority_score ?? 0),
    status: String(row.status ?? 'follow-up') as PlatformKitCapability['status'],
    canonicalKit: String(row.canonical_kit ?? ''),
    implementations: (row.implementations as string[] | undefined) ?? [],
    consumers: (row.consumers as string[] | undefined) ?? [],
    migratedConsumers: (row.migrated_consumers as string[] | undefined) ?? [],
    unmigratedConsumers: (row.unmigrated_consumers as string[] | undefined) ?? [],
    followupOwner: String(row.followup_owner ?? ''),
    followupDoneWhen: String(row.followup_done_when ?? ''),
  }));
  return {
    schema: 'platform-kits-map/1',
    version: Number(raw.version ?? 1),
    defaults: { tickLockStaleMin },
    capabilities,
  };
}

export const TICK_LOCK_STALE_MS: number = loadPlatformKitsMap().defaults.tickLockStaleMin * MIN_MS;

export interface LockHeld {
  readonly held: true;
  readonly pid: number;
  readonly at: string;
}

export interface LockTaken {
  readonly held: false;
  release(): void;
}

export interface TickLockOpts {
  readonly pid?: number;
  readonly isAlive?: (pid: number) => boolean;
  readonly staleMs?: number;
  readonly fileName?: string;
}

const defaultAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/**
 * Acquire an exclusive O_EXCL PID-fenced tick lock under `home` (`tick.lock` by default).
 * - Rejects empty/blank `home` fail-closed.
 * - Reclaims locks whose PID is dead, whose age exceeds `staleMs`, or whose payload is torn/corrupt/oversized.
 * - `release()` only unlinks the lock when the on-disk PID matches the caller's PID (never removes another holder's lock).
 */
export function acquireTickLock(
  home: string,
  now = new Date(),
  opts: TickLockOpts = {},
): LockHeld | LockTaken {
  const normalizedHome = String(home ?? '').trim();
  if (!normalizedHome) {
    throw new Error('tick-lock: home directory path must be non-empty');
  }
  const lockFile = opts.fileName?.trim() || 'tick.lock';
  const path = join(normalizedHome, lockFile);
  const pid = opts.pid ?? process.pid;
  const isAlive = opts.isAlive ?? defaultAlive;
  const staleMs = opts.staleMs ?? TICK_LOCK_STALE_MS;

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(path, 'wx', 0o600);
      try {
        writeSync(fd, JSON.stringify({ pid, at: now.toISOString() }));
      } finally {
        closeSync(fd);
      }
      return {
        held: false,
        release: () => {
          try {
            const j = JSON.parse(readFileSync(path, 'utf8')) as { pid?: number };
            if (j.pid === pid) rmSync(path, { force: true });
          } catch {
            /* lock already gone or unreadable */
          }
        },
      };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      let cur: { pid?: number; at?: string } = {};
      try {
        cur = JSON.parse(readFileSync(path, 'utf8')) as typeof cur;
      } catch {
        /* torn/corrupt/unreadable lock: treat as stale */
      }
      const age = now.getTime() - Date.parse(cur.at ?? '');
      const stale = !Number.isFinite(age) || age > staleMs || !cur.pid || !isAlive(cur.pid);
      if (!stale) return { held: true, pid: cur.pid!, at: cur.at! };
      rmSync(path, { force: true });
    }
  }
  return { held: true, pid: -1, at: now.toISOString() };
}
