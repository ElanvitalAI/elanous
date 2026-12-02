// HOST-COST-PER-HOUR (0.4.12 P1):
// Per-host / per-VM hourly cost ledger computing accrued spend (uptimeHours * rateUsdPerHour),
// tracking idle burn, and raising idle-cost / daily-burn / unknown-rate alerts fail-closed.

import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

export interface HostCostPolicy {
  readonly schema: number;
  readonly policyId: string;
  readonly cellId: string;
  readonly idleAlertDurationMs: number;
  readonly idleAlertCostUsd: number;
  readonly dailyCostWarnUsd: number;
  readonly rejectNegativeRate: boolean;
  readonly failClosedOnUnknownRate: boolean;
  readonly defaultAlertRecipient: string;
}

const DEFAULT_POLICY_PATH = resolve(
  import.meta.dir,
  '../../graphs/policies/host-cost-per-hour.yaml',
);

const MS_PER_HOUR = 3_600_000; // 출처: SI unit conversion (60 * 60 * 1000 ms/hour)
const USD_PRECISION = 10_000; // 출처: 4-decimal USD rounding factor ($0.0001)

export function loadHostCostPolicy(policyPath = DEFAULT_POLICY_PATH): HostCostPolicy {
  const raw = parseYaml(readFileSync(policyPath, 'utf8')) as Partial<HostCostPolicy> | null;
  if (!raw || typeof raw !== 'object') {
    throw new Error(`host-cost-per-hour policy invalid at ${policyPath}`);
  }
  const requiredPositives: readonly (keyof HostCostPolicy)[] = [
    'idleAlertDurationMs',
    'idleAlertCostUsd',
    'dailyCostWarnUsd',
  ];
  for (const key of requiredPositives) {
    const val = raw[key];
    if (typeof val !== 'number' || !Number.isFinite(val) || val <= 0) {
      throw new Error(`host-cost-per-hour policy ${String(key)} must be positive`);
    }
  }
  return {
    schema: typeof raw.schema === 'number' ? raw.schema : 1,
    policyId: typeof raw.policyId === 'string' ? raw.policyId : 'host-cost-per-hour',
    cellId: typeof raw.cellId === 'string' ? raw.cellId : 'HOST-COST-PER-HOUR',
    idleAlertDurationMs: Math.floor(raw.idleAlertDurationMs as number),
    idleAlertCostUsd: raw.idleAlertCostUsd as number,
    dailyCostWarnUsd: raw.dailyCostWarnUsd as number,
    rejectNegativeRate: raw.rejectNegativeRate !== false,
    failClosedOnUnknownRate: raw.failClosedOnUnknownRate !== false,
    defaultAlertRecipient:
      typeof raw.defaultAlertRecipient === 'string' && raw.defaultAlertRecipient.trim()
        ? raw.defaultAlertRecipient.trim()
        : 'OP',
  };
}

export type HostCostEvent =
  | {
      readonly type: 'start';
      readonly hostId: string;
      readonly kind: 'vm' | 'host';
      readonly rateUsdPerHour: number | null;
      readonly atMs: number;
    }
  | {
      readonly type: 'stop';
      readonly hostId: string;
      readonly atMs: number;
    }
  | {
      readonly type: 'activity';
      readonly hostId: string;
      readonly busy: boolean;
      readonly atMs: number;
    };

export type HostCostAlertCode =
  | 'idle_duration_exceeded'
  | 'idle_cost_exceeded'
  | 'daily_cost_exceeded'
  | 'unknown_rate_running';

export interface HostCostAlert {
  readonly hostId: string;
  readonly code: HostCostAlertCode;
  readonly recipient: string;
  readonly message: string;
}

export interface HostCostRow {
  readonly hostId: string;
  readonly kind: 'vm' | 'host';
  readonly running: boolean;
  readonly rateUsdPerHour: number | null;
  readonly rateStatus: 'measured' | 'unknown';
  readonly uptimeMs: number;
  readonly uptimeHours: number;
  readonly idleMs: number;
  readonly continuousIdleMs: number;
  readonly totalCostUsd: number | null;
  readonly idleCostUsd: number | null;
  readonly alerts: readonly HostCostAlert[];
}

export interface HostCostLedgerSummary {
  readonly cellId: string;
  readonly policyId: string;
  readonly evaluatedAtMs: number;
  readonly rows: readonly HostCostRow[];
  readonly totalFleetCostUsd: number;
  readonly totalIdleCostUsd: number;
  readonly hostsWithAlerts: readonly string[];
  readonly alerts: readonly HostCostAlert[];
  readonly canonicalDigest: string;
}

function roundUsd(val: number): number {
  return Math.round(val * USD_PRECISION) / USD_PRECISION;
}

export function appendHostCostEvent(
  ledgerPath: string,
  event: HostCostEvent,
  policy: HostCostPolicy = loadHostCostPolicy(),
): void {
  if (!event.hostId.trim()) {
    throw new Error('host-cost-per-hour: hostId must be non-empty');
  }
  if (!Number.isFinite(event.atMs) || event.atMs <= 0) {
    throw new Error('host-cost-per-hour: event timestamp must be positive finite epoch ms');
  }
  if (event.type === 'start' && event.rateUsdPerHour !== null) {
    if (!Number.isFinite(event.rateUsdPerHour)) {
      throw new Error('host-cost-per-hour: rateUsdPerHour must be finite or null');
    }
    if (policy.rejectNegativeRate && event.rateUsdPerHour < 0) {
      throw new Error('host-cost-per-hour: negative rateUsdPerHour rejected');
    }
  }
  mkdirSync(dirname(ledgerPath), { recursive: true });
  appendFileSync(ledgerPath, JSON.stringify(event) + '\n', 'utf8');
}

export function readHostCostEvents(ledgerPath: string): readonly HostCostEvent[] {
  if (!existsSync(ledgerPath)) return [];
  const raw = readFileSync(ledgerPath, 'utf8').trim();
  if (!raw) return [];
  return raw
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line) as HostCostEvent);
}

interface HostTracker {
  kind: 'vm' | 'host';
  running: boolean;
  busy: boolean;
  rateUsdPerHour: number | null;
  lastStateAtMs: number;
  uptimeMs: number;
  idleMs: number;
  continuousIdleMs: number;
}

/**
 * Compute per-host uptime, accrued USD cost, idle burn, and idle/daily/unknown-rate alerts.
 */
export function summarizeHostCosts(
  events: readonly HostCostEvent[],
  nowMs: number,
  policy: HostCostPolicy = loadHostCostPolicy(),
): HostCostLedgerSummary {
  const ordered = [...events].sort((a, b) => a.atMs - b.atMs);
  const trackers = new Map<string, HostTracker>();

  const advance = (t: HostTracker, untilMs: number): void => {
    const dt = Math.max(0, untilMs - t.lastStateAtMs);
    if (t.running && dt > 0) {
      t.uptimeMs += dt;
      if (!t.busy) {
        t.idleMs += dt;
        t.continuousIdleMs += dt;
      } else {
        t.continuousIdleMs = 0;
      }
    }
    t.lastStateAtMs = Math.max(t.lastStateAtMs, untilMs);
  };

  for (const ev of ordered) {
    if (ev.atMs > nowMs) continue;
    let t = trackers.get(ev.hostId);
    if (!t) {
      t = {
        kind: ev.type === 'start' ? ev.kind : 'vm',
        running: false,
        busy: true,
        rateUsdPerHour: null,
        lastStateAtMs: ev.atMs,
        uptimeMs: 0,
        idleMs: 0,
        continuousIdleMs: 0,
      };
      trackers.set(ev.hostId, t);
    }
    advance(t, ev.atMs);

    if (ev.type === 'start') {
      t.kind = ev.kind;
      t.running = true;
      t.busy = true;
      t.continuousIdleMs = 0;
      t.rateUsdPerHour = ev.rateUsdPerHour;
    } else if (ev.type === 'stop') {
      t.running = false;
      t.busy = false;
      t.continuousIdleMs = 0;
    } else if (ev.type === 'activity') {
      t.busy = ev.busy;
      if (ev.busy) t.continuousIdleMs = 0;
    }
  }

  const rows: HostCostRow[] = [];
  const allAlerts: HostCostAlert[] = [];
  let totalFleetCostUsd = 0;
  let totalIdleCostUsd = 0;

  for (const hostId of [...trackers.keys()].sort()) {
    const t = trackers.get(hostId)!;
    advance(t, nowMs);

    const uptimeHours = roundUsd(t.uptimeMs / MS_PER_HOUR);
    const hasRate = t.rateUsdPerHour !== null && Number.isFinite(t.rateUsdPerHour);
    const totalCostUsd = hasRate ? roundUsd((t.uptimeMs / MS_PER_HOUR) * t.rateUsdPerHour!) : null;
    const idleCostUsd = hasRate ? roundUsd((t.idleMs / MS_PER_HOUR) * t.rateUsdPerHour!) : null;

    if (totalCostUsd !== null) totalFleetCostUsd += totalCostUsd;
    if (idleCostUsd !== null) totalIdleCostUsd += idleCostUsd;

    const alerts: HostCostAlert[] = [];
    if (t.running && !hasRate && policy.failClosedOnUnknownRate) {
      alerts.push({
        hostId,
        code: 'unknown_rate_running',
        recipient: policy.defaultAlertRecipient,
        message: `[HOST COST UNKNOWN] ${hostId} is running without a configured hourly rate`,
      });
    }
    if (
      t.running &&
      hasRate &&
      t.rateUsdPerHour! > 0 &&
      t.continuousIdleMs >= policy.idleAlertDurationMs
    ) {
      alerts.push({
        hostId,
        code: 'idle_duration_exceeded',
        recipient: policy.defaultAlertRecipient,
        message: `[IDLE COST ALERT] ${hostId} idle for ${Math.round(t.continuousIdleMs / 60_000)}m at $${t.rateUsdPerHour}/h`,
      });
    }
    if (idleCostUsd !== null && idleCostUsd >= policy.idleAlertCostUsd) {
      alerts.push({
        hostId,
        code: 'idle_cost_exceeded',
        recipient: policy.defaultAlertRecipient,
        message: `[IDLE COST ALERT] ${hostId} accrued idle burn $${idleCostUsd} >= $${policy.idleAlertCostUsd}`,
      });
    }
    if (totalCostUsd !== null && totalCostUsd >= policy.dailyCostWarnUsd) {
      alerts.push({
        hostId,
        code: 'daily_cost_exceeded',
        recipient: policy.defaultAlertRecipient,
        message: `[HOST COST WARN] ${hostId} accrued $${totalCostUsd} >= $${policy.dailyCostWarnUsd}`,
      });
    }

    allAlerts.push(...alerts);
    rows.push({
      hostId,
      kind: t.kind,
      running: t.running,
      rateUsdPerHour: t.rateUsdPerHour,
      rateStatus: hasRate ? 'measured' : 'unknown',
      uptimeMs: t.uptimeMs,
      uptimeHours,
      idleMs: t.idleMs,
      continuousIdleMs: t.continuousIdleMs,
      totalCostUsd,
      idleCostUsd,
      alerts,
    });
  }

  const hostsWithAlerts = rows.filter((r) => r.alerts.length > 0).map((r) => r.hostId);
  const roundedFleet = roundUsd(totalFleetCostUsd);
  const roundedIdle = roundUsd(totalIdleCostUsd);
  const canonicalDigest = createHash('sha256')
    .update(JSON.stringify({ rows, totalFleetCostUsd: roundedFleet, totalIdleCostUsd: roundedIdle }))
    .digest('hex');

  return {
    cellId: policy.cellId,
    policyId: policy.policyId,
    evaluatedAtMs: nowMs,
    rows,
    totalFleetCostUsd: roundedFleet,
    totalIdleCostUsd: roundedIdle,
    hostsWithAlerts,
    alerts: allAlerts,
    canonicalDigest,
  };
}
