/**
 * REMOTE-HOST-SCHED-INVENTORY (0.4.6 · P1) — remote hand host crontab/launchd/systemd schedule
 * inventory patrol and OP-approved guardian absorption of legacy `search-watch` units.
 *
 * Design:
 * - Zero hardcoded host names: fleet targets come dynamically from caller/inventory input.
 * - Pure parsers for crontab, `launchctl list`, and `systemctl list-timers`/`list-units`.
 * - Classification rules live in `graphs/policies/remote-host-sched-inventory.yaml`.
 * - Auto-generates a per-host Markdown inventory table.
 * - Unloading legacy `search-watch` units into `loop:guardian` is strictly fail-closed on
 *   an explicit OP approval receipt (`approvedBy === 'OP'`, non-empty `decisionRef`) and
 *   emits structured `rc` receipts + post-unload verification.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

export type RemoteSchedulerKind = 'crontab' | 'launchd' | 'systemd';
export type RemoteSchedBucket = 'guardian-absorb' | 'keep-runtime' | 'retire-candidate' | 'review';

export interface SchedClassifyRule {
  readonly id: string;
  readonly tokens: readonly string[];
  readonly reason: string;
}

export interface RemoteSchedInventoryPolicy {
  readonly version: number;
  readonly schedulers: readonly RemoteSchedulerKind[];
  readonly guardianOwner: string;
  readonly requiresOpApproval: boolean;
  readonly guardianAbsorb: readonly SchedClassifyRule[];
  readonly keepRuntime: readonly SchedClassifyRule[];
  readonly retireCandidate: readonly SchedClassifyRule[];
  readonly launchdIgnorePrefixes: readonly string[];
}

export interface RemoteSchedEntry {
  readonly scheduler: RemoteSchedulerKind;
  readonly label: string;
  readonly schedule: string;
  readonly command: string;
  readonly active: boolean;
  readonly raw: string;
}

export interface ClassifiedSchedEntry extends RemoteSchedEntry {
  readonly host: string;
  readonly bucket: RemoteSchedBucket;
  readonly matchedRuleId: string;
  readonly reason: string;
}

export interface RemoteHostProbePayload {
  readonly reachable: boolean;
  readonly os: 'darwin' | 'linux';
  readonly crontab?: string;
  readonly launchd?: string;
  readonly systemd?: string;
  readonly error?: string;
}

export interface RemoteHostInventoryRow {
  readonly host: string;
  readonly os: 'darwin' | 'linux' | 'unknown';
  readonly reachable: boolean;
  readonly error?: string;
  readonly counts: Readonly<Record<RemoteSchedulerKind, number>>;
  readonly entries: readonly ClassifiedSchedEntry[];
  readonly absorbTargets: readonly ClassifiedSchedEntry[];
}

export interface RemoteSchedInventoryReport {
  readonly generatedAt: string;
  readonly hostCount: number;
  readonly reachableCount: number;
  readonly totalEntries: number;
  readonly absorbTargetCount: number;
  readonly hosts: readonly RemoteHostInventoryRow[];
  readonly markdownPath?: string;
}

export interface OpApprovalReceipt {
  readonly approvedBy: 'OP';
  readonly decisionRef: string;
  readonly approvedAt: string;
}

export interface SearchWatchUnloadReceipt {
  readonly host: string;
  readonly scheduler: RemoteSchedulerKind;
  readonly label: string;
  readonly command: string;
  readonly rc: number;
  readonly ok: boolean;
  readonly absorbedBy: string;
  readonly approvedBy: 'OP';
  readonly decisionRef: string;
  readonly at: string;
  readonly detail?: string;
}

export interface GuardianAbsorbedWatch {
  readonly id: string;
  readonly sourceHost: string;
  readonly sourceScheduler: RemoteSchedulerKind;
  readonly sourceLabel: string;
  readonly owner: string;
  readonly decisionRef: string;
}

export type SearchWatchAbsorptionResult =
  | {
    readonly status: 'awaiting-op-approval';
    readonly reason: string;
    readonly plannedTargets: readonly ClassifiedSchedEntry[];
    readonly unloadReceipts: readonly SearchWatchUnloadReceipt[];
    readonly absorbedWatches: readonly GuardianAbsorbedWatch[];
    readonly verifiedRemoved: boolean;
  }
  | {
    readonly status: 'absorbed' | 'partial-failure';
    readonly plannedTargets: readonly ClassifiedSchedEntry[];
    readonly unloadReceipts: readonly SearchWatchUnloadReceipt[];
    readonly absorbedWatches: readonly GuardianAbsorbedWatch[];
    readonly verifiedRemoved: boolean;
    readonly remainingTargets: readonly ClassifiedSchedEntry[];
  };

export interface RemoteSchedPatrolPorts {
  readonly policy?: RemoteSchedInventoryPolicy;
  readonly probeHost: (host: string) => RemoteHostProbePayload | Promise<RemoteHostProbePayload>;
  readonly unloadUnit?: (
    host: string,
    entry: ClassifiedSchedEntry,
    command: string,
  ) => { rc: number; detail?: string } | Promise<{ rc: number; detail?: string }>;
  readonly now?: () => Date;
  readonly outputMarkdownPath?: string;
}

const REPO_ROOT = resolve(import.meta.dir, '..', '..');
const DEFAULT_POLICY_PATH = join(REPO_ROOT, 'graphs', 'policies', 'remote-host-sched-inventory.yaml');

function parseRules(raw: unknown, label: string): SchedClassifyRule[] {
  if (!Array.isArray(raw)) throw new Error(`policy ${label} must be an array`);
  return raw.map((item, idx) => {
    const o = item as Record<string, unknown>;
    if (!o || typeof o.id !== 'string' || !Array.isArray(o.tokens) || typeof o.reason !== 'string') {
      throw new Error(`policy ${label}[${idx}] is malformed`);
    }
    return { id: o.id, tokens: o.tokens.map(String), reason: o.reason };
  });
}

export function loadRemoteSchedInventoryPolicy(policyPath: string = DEFAULT_POLICY_PATH): RemoteSchedInventoryPolicy {
  const raw = parseYaml(readFileSync(policyPath, 'utf8')) as Record<string, unknown> | null;
  if (!raw || typeof raw !== 'object') throw new Error(`malformed remote sched policy: ${policyPath}`);
  const rules = raw.classify_rules as Record<string, unknown> | undefined;
  if (!rules || typeof rules !== 'object') throw new Error(`missing classify_rules in ${policyPath}`);
  return {
    version: Number(raw.version ?? 1),
    schedulers: Array.isArray(raw.schedulers) ? (raw.schedulers.map(String) as RemoteSchedulerKind[]) : ['crontab', 'launchd', 'systemd'],
    guardianOwner: typeof raw.guardian_owner === 'string' && raw.guardian_owner ? raw.guardian_owner : 'loop:guardian',
    requiresOpApproval: raw.requires_op_approval !== false,
    guardianAbsorb: parseRules(rules.guardian_absorb, 'classify_rules.guardian_absorb'),
    keepRuntime: parseRules(rules.keep_runtime, 'classify_rules.keep_runtime'),
    retireCandidate: parseRules(rules.retire_candidate, 'classify_rules.retire_candidate'),
    launchdIgnorePrefixes: Array.isArray(raw.launchd_ignore_prefixes) ? raw.launchd_ignore_prefixes.map(String) : ['com.apple.'],
  };
}

/** Parse remote `crontab -l` text into structured entries (skipping comments & env assignments). */
export function parseRemoteCrontab(text: string): RemoteSchedEntry[] {
  const out: RemoteSchedEntry[] = [];
  let tz = '';
  for (const rawLine of text.split(/\r?\n/u)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const tzMatch = /^CRON_TZ=(.+)$/u.exec(trimmed);
    if (tzMatch) { tz = tzMatch[1]!.trim(); continue; }
    if (/^[A-Z_][A-Z0-9_]*=/.test(trimmed)) continue;

    let schedule: string;
    let command: string;
    if (trimmed.startsWith('@')) {
      const m = /^(@\S+)\s+(.+)$/u.exec(trimmed);
      if (!m) continue;
      schedule = tz ? `${tz} ${m[1]!}` : m[1]!;
      command = m[2]!.trim();
    } else {
      const m = /^(\S+\s+\S+\s+\S+\s+\S+\s+\S+)\s+(.+)$/u.exec(trimmed);
      if (!m) continue;
      schedule = tz ? `${tz} ${m[1]!}` : m[1]!;
      command = m[2]!.trim();
    }
    const tagMatch = /#\s*([a-zA-Z0-9._:=/-]+)\s*$/u.exec(command);
    const label = tagMatch ? tagMatch[1]! : command.split(/\s+/u)[0] ?? 'cron-entry';
    out.push({ scheduler: 'crontab', label, schedule, command, active: true, raw: trimmed });
  }
  return out;
}

/** Parse macOS `launchctl list` output (ignoring system prefixes per policy). */
export function parseRemoteLaunchd(text: string, ignorePrefixes: readonly string[] = ['com.apple.']): RemoteSchedEntry[] {
  const out: RemoteSchedEntry[] = [];
  for (const rawLine of text.split(/\r?\n/u)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('PID')) continue;
    const cols = trimmed.split(/\s+/u);
    if (cols.length < 3) continue; // Source: #41301 launchctl list prints 3 columns: PID, Status, Label.
    const pid = cols[0]!;
    const label = cols.slice(2).join(' ');
    if (ignorePrefixes.some((p) => label.startsWith(p))) continue;
    out.push({
      scheduler: 'launchd',
      label,
      schedule: 'launchd',
      command: label,
      active: pid !== '-',
      raw: trimmed,
    });
  }
  return out;
}

/** Parse Linux `systemctl list-timers --all --no-legend` or unit listing lines. */
export function parseRemoteSystemd(text: string): RemoteSchedEntry[] {
  const out: RemoteSchedEntry[] = [];
  for (const rawLine of text.split(/\r?\n/u)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('NEXT') || trimmed.startsWith('UNIT') || /^\d+\s+timers?\s+listed/i.test(trimmed)) continue;
    const unitMatch = /([a-zA-Z0-9@._-]+\.(?:timer|service))/u.exec(trimmed);
    if (!unitMatch) continue;
    const label = unitMatch[1]!;
    const inactive = /\b(?:inactive|dead|disabled|failed)\b/i.test(trimmed);
    out.push({
      scheduler: 'systemd',
      label,
      schedule: label.endsWith('.timer') ? 'systemd-timer' : 'systemd-service',
      command: trimmed,
      active: !inactive,
      raw: trimmed,
    });
  }
  return out;
}

function classifyEntry(host: string, entry: RemoteSchedEntry, policy: RemoteSchedInventoryPolicy): ClassifiedSchedEntry {
  const haystack = `${entry.label} ${entry.command} ${entry.raw}`.toLowerCase();
  const matchAny = (rules: readonly SchedClassifyRule[]) =>
    rules.find((r) => r.tokens.some((tok) => haystack.includes(tok.toLowerCase())));

  const absorb = matchAny(policy.guardianAbsorb);
  if (absorb) return { ...entry, host, bucket: 'guardian-absorb', matchedRuleId: absorb.id, reason: absorb.reason };

  const keep = matchAny(policy.keepRuntime);
  if (keep) return { ...entry, host, bucket: 'keep-runtime', matchedRuleId: keep.id, reason: keep.reason };

  const retire = matchAny(policy.retireCandidate);
  if (retire) return { ...entry, host, bucket: 'retire-candidate', matchedRuleId: retire.id, reason: retire.reason };

  return { ...entry, host, bucket: 'review', matchedRuleId: 'unclassified', reason: 'requires operator review' };
}

/** Render a deterministic per-host Markdown inventory table. */
export function renderRemoteSchedInventoryMarkdown(report: RemoteSchedInventoryReport): string {
  const lines: string[] = [
    '# Remote Host Schedule Inventory',
    '',
    `- Generated: ${report.generatedAt}`,
    `- Hosts: ${report.hostCount} (reachable: ${report.reachableCount}) · Entries: ${report.totalEntries} · Guardian-absorb targets: ${report.absorbTargetCount}`,
    '',
    '| Host | OS | Reachable | crontab | launchd | systemd | Guardian-Absorb Targets |',
    '|---|---|---|---|---|---|---|',
  ];
  for (const h of report.hosts) {
    const targets = h.absorbTargets.length > 0 ? h.absorbTargets.map((t) => `${t.scheduler}:${t.label}`).join(', ') : '-';
    lines.push(`| ${h.host} | ${h.os} | ${h.reachable ? 'yes' : `no (${h.error ?? 'unreachable'})`} | ${h.counts.crontab} | ${h.counts.launchd} | ${h.counts.systemd} | ${targets} |`);
  }
  lines.push('');
  lines.push('## Classified Entries');
  lines.push('| Host | Scheduler | Bucket | Label | Rule | Reason |');
  lines.push('|---|---|---|---|---|---|');
  for (const h of report.hosts) {
    for (const e of h.entries) {
      lines.push(`| ${e.host} | ${e.scheduler} | ${e.bucket} | ${e.label} | ${e.matchedRuleId} | ${e.reason} |`);
    }
  }
  lines.push('');
  return lines.join('\n');
}

/** Patrol all supplied remote hosts, classify crontab/launchd/systemd entries, and optionally write the Markdown table. */
export async function patrolRemoteHostSchedules(
  hosts: readonly string[],
  ports: RemoteSchedPatrolPorts,
): Promise<RemoteSchedInventoryReport> {
  const policy = ports.policy ?? loadRemoteSchedInventoryPolicy();
  const generatedAt = (ports.now ?? (() => new Date()))().toISOString();
  const hostRows: RemoteHostInventoryRow[] = [];

  for (const host of hosts) {
    const probe = await ports.probeHost(host);
    if (!probe.reachable) {
      hostRows.push({
        host,
        os: probe.os ?? 'unknown',
        reachable: false,
        error: probe.error ?? 'ssh unreachable',
        counts: { crontab: 0, launchd: 0, systemd: 0 },
        entries: [],
        absorbTargets: [],
      });
      continue;
    }
    const cronEntries = probe.crontab ? parseRemoteCrontab(probe.crontab) : [];
    const launchdEntries = probe.launchd ? parseRemoteLaunchd(probe.launchd, policy.launchdIgnorePrefixes) : [];
    const systemdEntries = probe.systemd ? parseRemoteSystemd(probe.systemd) : [];
    const classified = [...cronEntries, ...launchdEntries, ...systemdEntries].map((e) => classifyEntry(host, e, policy));
    const absorbTargets = classified.filter((e) => e.bucket === 'guardian-absorb');
    hostRows.push({
      host,
      os: probe.os,
      reachable: true,
      counts: {
        crontab: cronEntries.length,
        launchd: launchdEntries.length,
        systemd: systemdEntries.length,
      },
      entries: classified,
      absorbTargets,
    });
  }

  const report: RemoteSchedInventoryReport = {
    generatedAt,
    hostCount: hostRows.length,
    reachableCount: hostRows.filter((h) => h.reachable).length,
    totalEntries: hostRows.reduce((s, h) => s + h.entries.length, 0),
    absorbTargetCount: hostRows.reduce((s, h) => s + h.absorbTargets.length, 0),
    hosts: hostRows,
    ...(ports.outputMarkdownPath ? { markdownPath: ports.outputMarkdownPath } : {}),
  };

  if (ports.outputMarkdownPath) {
    mkdirSync(dirname(ports.outputMarkdownPath), { recursive: true });
    writeFileSync(ports.outputMarkdownPath, renderRemoteSchedInventoryMarkdown(report), 'utf8');
  }
  return report;
}

export function buildUnloadCommand(entry: ClassifiedSchedEntry): string {
  if (entry.scheduler === 'launchd') return `launchctl bootout gui/$(id -u)/${entry.label}`;
  if (entry.scheduler === 'systemd') return `systemctl --user disable --now ${entry.label}`;
  return `crontab-remove:${entry.label}`;
}

/**
 * Absorb discovered `search-watch` entries into `loop:guardian` and unload the legacy remote units.
 * Strictly fail-closed when `policy.requiresOpApproval` is true and no valid OP approval receipt is given.
 */
export async function absorbSearchWatchesIntoGuardian(
  inventory: RemoteSchedInventoryReport,
  ports: RemoteSchedPatrolPorts,
  approval?: OpApprovalReceipt | null,
): Promise<SearchWatchAbsorptionResult> {
  const policy = ports.policy ?? loadRemoteSchedInventoryPolicy();
  const plannedTargets = inventory.hosts.flatMap((h) => h.absorbTargets);

  if (policy.requiresOpApproval && (!approval || approval.approvedBy !== 'OP' || !approval.decisionRef.trim())) {
    return {
      status: 'awaiting-op-approval',
      reason: 'OP approval receipt (approvedBy=OP + decisionRef) is required before unloading remote search-watch units',
      plannedTargets,
      unloadReceipts: [],
      absorbedWatches: [],
      verifiedRemoved: false,
    };
  }

  if (!ports.unloadUnit) {
    throw new Error('absorbSearchWatchesIntoGuardian requires ports.unloadUnit when executing approved unloads');
  }

  const at = (ports.now ?? (() => new Date()))().toISOString();
  const unloadReceipts: SearchWatchUnloadReceipt[] = [];
  const absorbedWatches: GuardianAbsorbedWatch[] = [];

  for (const target of plannedTargets) {
    const command = buildUnloadCommand(target);
    const res = await ports.unloadUnit(target.host, target, command);
    const ok = res.rc === 0;
    unloadReceipts.push({
      host: target.host,
      scheduler: target.scheduler,
      label: target.label,
      command,
      rc: res.rc,
      ok,
      absorbedBy: policy.guardianOwner,
      approvedBy: approval!.approvedBy,
      decisionRef: approval!.decisionRef,
      at,
      ...(res.detail ? { detail: res.detail } : {}),
    });
    if (ok) {
      absorbedWatches.push({
        id: `guardian:${target.host}:${target.matchedRuleId}`,
        sourceHost: target.host,
        sourceScheduler: target.scheduler,
        sourceLabel: target.label,
        owner: policy.guardianOwner,
        decisionRef: approval!.decisionRef,
      });
    }
  }

  // Re-probe target hosts to verify the unloaded search-watch units are actually gone.
  const targetHosts = [...new Set(plannedTargets.map((t) => t.host))];
  const afterReport = await patrolRemoteHostSchedules(targetHosts, { ...ports, policy, outputMarkdownPath: undefined });
  const remainingTargets = afterReport.hosts.flatMap((h) => h.absorbTargets);
  const allRcZero = unloadReceipts.every((r) => r.ok);
  const verifiedRemoved = allRcZero && remainingTargets.length === 0;

  return {
    status: verifiedRemoved ? 'absorbed' : 'partial-failure',
    plannedTargets,
    unloadReceipts,
    absorbedWatches,
    verifiedRemoved,
    remainingTargets,
  };
}
