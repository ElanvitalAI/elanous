// What the release reads from the settings of the operator, and the version published before. It stood in the older release graph's own starter
// (scripts/release-loop/unattended-release.ts), although the nightly release, the rehearsal, the gate servers and `eln tasks` read it too: that starter
// can go now without them (OLDER-RELEASE-GRAPH-IS-GONE).
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride } from '../elanous-config-dir.js';
import { effectiveInstanceRoot, releaseLedgerRoot } from '../instance/resolve.js';
import { userConfigPath } from '../user-config.js';

const VERSION = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;

export interface ReleaseLoopConfig {
  /** Explicitly allow bounded same-run cut repair; a repaired cut must use receipt audit. */
  autoAppendRepair?: boolean;
  /** OP-controlled gate route. The absent value keeps the established gate path. */
  graphCutover?: 'legacy' | 'audit';
  /** OP decision record covering the hard rehearsal and shadow comparison. */
  graphCutoverEvidenceId?: string;
  /** Mid-cycle full-gate rehearsal, hours before cut (default 12; 0 disables). */
  rehearsalHardIntervalHours?: number;
  gatePodPool?: string;
  gatePodBunCache?: string;
  gatePodShards?: number;
  /** Release-room opt-in: start every gate shard fresh for the cold cut. */
  gatePodFreshShards?: boolean;
  /** GATE-TIMEOUT-HEAL — the per-shard deadline floor; each shard gets planned × 1.5 above it (capped). */
  gatePodShardTimeoutSeconds?: number;
  /** GATE-INSTALL-CACHE — concurrent `bun install`s per gate node (default 4 · 0 = off). */
  gatePodInstallSlots?: number;
  /** GATE-MEM-ADMIT — seconds a gate shard waits for pool admission (memory headroom) before launching anyway with `admission-timeout` (default 300 · 0 = off). */
  gatePodAdmissionWaitSeconds?: number;
  /** Maximum simultaneous file-level isolation retries across all gate shards (default 4). */
  gatePodIsolationConcurrency?: number;
  /** Final isolated recheck files per window; overflow continues in later windows (default 32). */
  gateRecheckFileLimit?: number;
  /** GATE-SPEED A3①: gate shard Pod CPU — `2` (request = limit) or `{ request, limit }`. Omitted = request 1 / limit 4. */
  gatePodCpu?: number | string | { request?: number | string; limit?: number | string };
  gateRemote?: string;
  gateRemoteMirror?: string;
  /** RELEASE-PWA-NODE-RESILIENCE ① — SSH host the `pwa` node runs its scenario suite on; absent = this machine. No fallback. */
  pwaRemote?: string;
  /** RELEASE-EXPORT-CHECK-REMOTE — non-gate SSH host for the public export + PWA build check; the check itself knows which ones it takes and its default. */
  exportCheckRemote?: string;
  opsHosts?: string[];
  internalDist?: string;
  opsRestart?: boolean;
  /** An active OP traffic hold forces human approval before the irreversible publish node. */
  trafficHold?: boolean;
  /** Any non-empty OP marker forces the run through approve-publish, even if metrics pass. */
  opApprovalMarker?: string;
}

export interface ReleaseRehearsalConfig {
  /** Executable implementing `cloud-vm.sh <start|stop|status> <host> ...`; absent means cloud rehearsal is disabled. */
  cloudVmCommand?: string;
}

function compareVersions(a: string, b: string): number {
  const aa = a.split('.').map(BigInt), bb = b.split('.').map(BigInt);
  for (let i = 0; i < 3; i++) {
    if (aa[i]! < bb[i]!) return -1;
    if (aa[i]! > bb[i]!) return 1;
  }
  return 0;
}

/** Only completed publications in the release ledger count as a prior release. */
export function latestPublishedPreviousVersion(version: string, ledgerRoot = releaseLedgerRoot()): string {
  if (!VERSION.test(version)) throw new Error(`release version must be x.y.z: ${version}`);
  const dir = join(ledgerRoot, 'release');
  const versions = existsSync(dir) ? readdirSync(dir) : [];
  const published = versions.filter((candidate) => {
    if (!VERSION.test(candidate) || compareVersions(candidate, version) >= 0) return false;
    try {
      const record = JSON.parse(readFileSync(join(dir, candidate, 'release.json'), 'utf8')) as { version?: unknown; publishedAt?: unknown };
      return record.version === candidate && typeof record.publishedAt === 'string' && record.publishedAt.trim().length > 0;
    } catch { return false; }
  });
  const previous = published.sort((a, b) => compareVersions(b, a))[0];
  if (!previous) throw new Error(`no published previous release before ${version} in ${dir}`);
  return previous;
}

export function releaseLoopConfig(configPath = getElanousConfigDirOverride() ? join(effectiveInstanceRoot(), 'config.json') : userConfigPath()): ReleaseLoopConfig {
  if (!existsSync(configPath)) return {};
  const raw = JSON.parse(readFileSync(configPath, 'utf8')) as { release?: { loop?: Record<string, unknown> } };
  const loop = raw.release?.loop;
  if (!loop || typeof loop !== 'object' || Array.isArray(loop)) return {};
  // OPS-CONFIG-MINIMIZE-STANDING: strip legacy `release.loop.gateExecutor` residue —
  // gate executor is selected solely by release ops policy and explicit CLI `--gate-executor`.
  const { gateExecutor: _retiredGateExecutor, ...clean } = loop;
  void _retiredGateExecutor;
  return clean as ReleaseLoopConfig;
}

/** Cloud VM control is configured separately from graph/gate settings: release.rehearsal.cloudVmCommand. */
export function releaseRehearsalConfig(configPath = userConfigPath()): ReleaseRehearsalConfig {
  if (!existsSync(configPath)) return {};
  const raw = JSON.parse(readFileSync(configPath, 'utf8')) as { release?: { rehearsal?: { cloudVmCommand?: unknown } } };
  const value = raw.release?.rehearsal?.cloudVmCommand;
  if (value === undefined) return {};
  if (typeof value !== 'string' || !value.trim()) throw new Error('release.rehearsal.cloudVmCommand must name an executable');
  return { cloudVmCommand: value.trim() };
}
