import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

export type HostUtilNodeKind = 'host' | 'vm';

export type HostUtilStatus =
  | 'overloaded'
  | 'busy'
  | 'idle_30m'
  | 'idle_short'
  | 'stale'
  | 'unmeasured';

export interface HostUtilTablePolicy {
  schema: number;
  idleLoadRatioThreshold: number;
  idleDurationThresholdMs: number;
  highLoadRatioWarn: number;
  podPressureRatioWarn: number;
  staleSampleMaxAgeMs: number;
  failClosedOnMissingMetrics: boolean;
  roundDecimals: number;
  msPerMinute: number;
}

export interface HostUtilTelemetrySnapshot {
  hostId: string;
  kind: HostUtilNodeKind;
  ncpu?: number | null;
  load1?: number | null;
  load5?: number | null;
  load15?: number | null;
  podsRunning?: number | null;
  podsCapacity?: number | null;
  activeLeases?: number | null;
  continuousIdleMs?: number | null;
  measuredAtMs?: number | null;
}

export interface HostUtilRow {
  hostId: string;
  kind: HostUtilNodeKind;
  ncpu: number | null;
  load1: number | null;
  load5: number | null;
  load15: number | null;
  loadPerCpu: number | null;
  podsRunning: number | null;
  podsCapacity: number | null;
  podOccupancyRatio: number | null;
  activeLeases: number | null;
  continuousIdleMs: number | null;
  sampleAgeMs: number | null;
  stale: boolean;
  idle30m: boolean | null;
  status: HostUtilStatus;
}

export interface HostUtilTableSummary {
  totalNodes: number;
  hostsCount: number;
  vmsCount: number;
  overloadedCount: number;
  busyCount: number;
  idle30mCount: number;
  idleShortCount: number;
  staleCount: number;
  unmeasuredCount: number;
  totalNcpu: number;
  totalPodsRunning: number;
  totalPodsCapacity: number;
  fleetPodOccupancyRatio: number | null;
  idle30mHostIds: string[];
  overloadedHostIds: string[];
}

export interface HostUtilTableReport {
  generatedAtMs: number;
  rows: HostUtilRow[];
  summary: HostUtilTableSummary;
  canonicalDigest: string;
}

const DEFAULT_POLICY_PATH = resolve(
  import.meta.dir,
  '../../graphs/policies/host-util-table-auto.yaml',
);

export function loadHostUtilTablePolicy(policyPath = DEFAULT_POLICY_PATH): HostUtilTablePolicy {
  const raw = readFileSync(policyPath, 'utf8');
  const parsed = parseYaml(raw) as Partial<HostUtilTablePolicy> | null;
  if (!parsed || typeof parsed !== 'object') {
    throw new Error(`Invalid host-util-table-auto policy at ${policyPath}`);
  }
  const requiredNumbers: (keyof HostUtilTablePolicy)[] = [
    'schema',
    'idleLoadRatioThreshold',
    'idleDurationThresholdMs',
    'highLoadRatioWarn',
    'podPressureRatioWarn',
    'staleSampleMaxAgeMs',
    'roundDecimals',
    'msPerMinute',
  ];
  for (const key of requiredNumbers) {
    if (typeof parsed[key] !== 'number' || !Number.isFinite(parsed[key] as number)) {
      throw new Error(`Missing or invalid numeric policy field "${key}" in ${policyPath}`);
    }
  }
  if (typeof parsed.failClosedOnMissingMetrics !== 'boolean') {
    throw new Error(`Missing or invalid boolean policy field "failClosedOnMissingMetrics" in ${policyPath}`);
  }
  return parsed as HostUtilTablePolicy;
}

function finiteNonNeg(value: number | null | undefined): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  return value;
}

function finitePositive(value: number | null | undefined): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  return value;
}

function roundTo(value: number, decimals: number): number {
  const factor = Math.pow(10, decimals);
  return Math.round(value * factor) / factor;
}

function deduplicateSnapshots(
  snapshots: readonly HostUtilTelemetrySnapshot[],
): HostUtilTelemetrySnapshot[] {
  const byId = new Map<string, HostUtilTelemetrySnapshot>();
  for (const snap of snapshots) {
    const id = snap.hostId.trim();
    if (!id) continue;
    const normalized: HostUtilTelemetrySnapshot = { ...snap, hostId: id };
    const existing = byId.get(id);
    if (!existing) {
      byId.set(id, normalized);
      continue;
    }
    const existingTs = finiteNonNeg(existing.measuredAtMs);
    const incomingTs = finiteNonNeg(normalized.measuredAtMs);
    if (existingTs === null || (incomingTs !== null && incomingTs >= existingTs)) {
      byId.set(id, normalized);
    }
  }
  return [...byId.values()].sort((a, b) => a.hostId.localeCompare(b.hostId));
}

function classifyHostRow(
  snap: HostUtilTelemetrySnapshot,
  nowMs: number,
  policy: HostUtilTablePolicy,
): HostUtilRow {
  const ncpu = finitePositive(snap.ncpu);
  const load1 = finiteNonNeg(snap.load1);
  const load5 = finiteNonNeg(snap.load5);
  const load15 = finiteNonNeg(snap.load15);
  const podsRunning = finiteNonNeg(snap.podsRunning);
  const podsCapacity = finitePositive(snap.podsCapacity);
  const activeLeases = finiteNonNeg(snap.activeLeases);
  const continuousIdleMs = finiteNonNeg(snap.continuousIdleMs);
  const measuredAtMs = finiteNonNeg(snap.measuredAtMs);

  const sampleAgeMs = measuredAtMs === null ? null : Math.max(0, nowMs - measuredAtMs);
  const stale = sampleAgeMs !== null && sampleAgeMs > policy.staleSampleMaxAgeMs;

  const loadPerCpu =
    ncpu !== null && load15 !== null ? roundTo(load15 / ncpu, policy.roundDecimals) : null;
  const podOccupancyRatio =
    podsCapacity !== null && podsRunning !== null
      ? roundTo(podsRunning / podsCapacity, policy.roundDecimals)
      : null;

  let status: HostUtilStatus;
  let idle30m: boolean | null;

  if (stale) {
    status = 'stale';
    idle30m = null;
  } else if (
    (loadPerCpu !== null && loadPerCpu >= policy.highLoadRatioWarn) ||
    (podOccupancyRatio !== null && podOccupancyRatio >= policy.podPressureRatioWarn)
  ) {
    status = 'overloaded';
    idle30m = false;
  } else if (
    (activeLeases !== null && activeLeases > 0) ||
    (podsRunning !== null && podsRunning > 0)
  ) {
    status = 'busy';
    idle30m = false;
  } else if (
    policy.failClosedOnMissingMetrics &&
    (loadPerCpu === null || podsRunning === null)
  ) {
    status = 'unmeasured';
    idle30m = null;
  } else if (loadPerCpu !== null && loadPerCpu > policy.idleLoadRatioThreshold) {
    status = 'busy';
    idle30m = false;
  } else if (continuousIdleMs === null) {
    status = 'unmeasured';
    idle30m = null;
  } else if (continuousIdleMs >= policy.idleDurationThresholdMs) {
    status = 'idle_30m';
    idle30m = true;
  } else {
    status = 'idle_short';
    idle30m = false;
  }

  return {
    hostId: snap.hostId,
    kind: snap.kind,
    ncpu,
    load1,
    load5,
    load15,
    loadPerCpu,
    podsRunning,
    podsCapacity,
    podOccupancyRatio,
    activeLeases,
    continuousIdleMs,
    sampleAgeMs,
    stale,
    idle30m,
    status,
  };
}

export function buildHostUtilTable(
  snapshots: readonly HostUtilTelemetrySnapshot[],
  nowMs: number,
  options?: { policy?: HostUtilTablePolicy },
): HostUtilTableReport {
  const policy = options?.policy ?? loadHostUtilTablePolicy();
  const deduped = deduplicateSnapshots(snapshots);
  const rows = deduped.map((snap) => classifyHostRow(snap, nowMs, policy));

  let hostsCount = 0;
  let vmsCount = 0;
  let overloadedCount = 0;
  let busyCount = 0;
  let idle30mCount = 0;
  let idleShortCount = 0;
  let staleCount = 0;
  let unmeasuredCount = 0;
  let totalNcpu = 0;
  let totalPodsRunning = 0;
  let totalPodsCapacity = 0;
  const idle30mHostIds: string[] = [];
  const overloadedHostIds: string[] = [];

  for (const row of rows) {
    if (row.kind === 'host') hostsCount += 1;
    else vmsCount += 1;

    if (row.ncpu !== null) totalNcpu += row.ncpu;
    if (row.podsRunning !== null) totalPodsRunning += row.podsRunning;
    if (row.podsCapacity !== null) totalPodsCapacity += row.podsCapacity;

    switch (row.status) {
      case 'overloaded':
        overloadedCount += 1;
        overloadedHostIds.push(row.hostId);
        break;
      case 'busy':
        busyCount += 1;
        break;
      case 'idle_30m':
        idle30mCount += 1;
        idle30mHostIds.push(row.hostId);
        break;
      case 'idle_short':
        idleShortCount += 1;
        break;
      case 'stale':
        staleCount += 1;
        break;
      case 'unmeasured':
        unmeasuredCount += 1;
        break;
    }
  }

  const fleetPodOccupancyRatio =
    totalPodsCapacity > 0
      ? roundTo(totalPodsRunning / totalPodsCapacity, policy.roundDecimals)
      : null;

  const summary: HostUtilTableSummary = {
    totalNodes: rows.length,
    hostsCount,
    vmsCount,
    overloadedCount,
    busyCount,
    idle30mCount,
    idleShortCount,
    staleCount,
    unmeasuredCount,
    totalNcpu,
    totalPodsRunning,
    totalPodsCapacity,
    fleetPodOccupancyRatio,
    idle30mHostIds,
    overloadedHostIds,
  };

  const canonicalPayload = JSON.stringify({ generatedAtMs: nowMs, rows, summary });
  const canonicalDigest = createHash('sha256').update(canonicalPayload).digest('hex');

  return {
    generatedAtMs: nowMs,
    rows,
    summary,
    canonicalDigest,
  };
}

function fmtNum(value: number | null, decimals: number): string {
  return value === null ? '-' : value.toFixed(decimals);
}

function fmtPods(running: number | null, capacity: number | null, ratio: number | null): string {
  if (running === null && capacity === null) return '-';
  const r = running === null ? '?' : String(running);
  const c = capacity === null ? '?' : String(capacity);
  const pct = ratio === null ? '' : ` (${Math.round(ratio * 100)}%)`;
  return `${r}/${c}${pct}`;
}

function fmtIdleMin(idleMs: number | null, msPerMinute: number): string {
  if (idleMs === null) return '-';
  return `${Math.floor(idleMs / msPerMinute)}m`;
}

function fmtIdle30m(idle30m: boolean | null): string {
  if (idle30m === null) return 'UNKNOWN';
  return idle30m ? 'YES' : 'NO';
}

export function renderHostUtilMarkdownTable(
  report: HostUtilTableReport,
  options?: { policy?: HostUtilTablePolicy },
): string {
  const policy = options?.policy ?? loadHostUtilTablePolicy();
  const lines: string[] = [
    '| host | kind | load15/ncpu | pods | leases | idle_min | idle_30m | status |',
    '| --- | --- | ---: | ---: | ---: | ---: | --- | --- |',
  ];

  for (const row of report.rows) {
    const loadCell =
      row.loadPerCpu === null
        ? '-'
        : `${fmtNum(row.load15, policy.roundDecimals)}/${row.ncpu} (${fmtNum(row.loadPerCpu, policy.roundDecimals)})`;
    const podsCell = fmtPods(row.podsRunning, row.podsCapacity, row.podOccupancyRatio);
    const leasesCell = row.activeLeases === null ? '-' : String(row.activeLeases);
    const idleMinCell = fmtIdleMin(row.continuousIdleMs, policy.msPerMinute);
    lines.push(
      `| ${row.hostId} | ${row.kind} | ${loadCell} | ${podsCell} | ${leasesCell} | ${idleMinCell} | ${fmtIdle30m(row.idle30m)} | ${row.status} |`,
    );
  }

  const s = report.summary;
  const fleetOcc = s.fleetPodOccupancyRatio === null ? '-' : `${Math.round(s.fleetPodOccupancyRatio * 100)}%`;
  lines.push(
    '',
    `Summary: nodes=${s.totalNodes} (hosts=${s.hostsCount}, vms=${s.vmsCount}) · overloaded=${s.overloadedCount} · busy=${s.busyCount} · idle_30m=${s.idle30mCount} · stale=${s.staleCount} · unmeasured=${s.unmeasuredCount} · pods=${s.totalPodsRunning}/${s.totalPodsCapacity} (${fleetOcc})`,
  );
  return lines.join('\n');
}

export function renderHostUtilTsvTable(
  report: HostUtilTableReport,
  options?: { policy?: HostUtilTablePolicy },
): string {
  const policy = options?.policy ?? loadHostUtilTablePolicy();
  const header = [
    'host',
    'kind',
    'load15',
    'ncpu',
    'load_per_cpu',
    'pods_running',
    'pods_capacity',
    'pod_occupancy',
    'active_leases',
    'idle_min',
    'idle_30m',
    'status',
  ].join('\t');
  const rows = report.rows.map((row) =>
    [
      row.hostId,
      row.kind,
      fmtNum(row.load15, policy.roundDecimals),
      row.ncpu === null ? '-' : String(row.ncpu),
      fmtNum(row.loadPerCpu, policy.roundDecimals),
      row.podsRunning === null ? '-' : String(row.podsRunning),
      row.podsCapacity === null ? '-' : String(row.podsCapacity),
      fmtNum(row.podOccupancyRatio, policy.roundDecimals),
      row.activeLeases === null ? '-' : String(row.activeLeases),
      fmtIdleMin(row.continuousIdleMs, policy.msPerMinute),
      fmtIdle30m(row.idle30m),
      row.status,
    ].join('\t'),
  );
  return [header, ...rows].join('\n');
}
