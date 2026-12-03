/**
 * HOST-MAINT-WINDOW-CADENCE (0.4.6 · P1) — rotating 2h host maintenance cadence engine.
 *
 * Dynamically processes every row of an injected MAINT-CADENCE.tsv table (never hardcodes
 * host names or a fixed 6-host list; supports conditional failover-gated rows and offline
 * cloud rows with separate accounting per OP #217102/#217154).
 *
 * Lifecycle per eligible host window:
 *   capacity/VM check → drain (trainQuota=0, podPool excluded, newTabs=0, demand migrated
 *   with zero interruptions) → disk-gc (worktrees 3d, registry keep 5, docker, /tmp, bun cache)
 *   → repo-maint (ref-prune, repack, commit-graph) → rail (+ optional reboot) → verify
 *   → undrain (+ stop supplemental VM in finally, guaranteed even on stage failure).
 *
 * Failure observability: stage-by-stage debug.log events + reclaimed bytes + OP alert mail
 * via real MsgStore (explicitly isolated path) or injected mail port.
 */
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { debug } from '../debug/log.js';
import { openMsgStore } from '../msg/msg-store.js';
import { DISK_STEWARD_CATEGORY } from './ledger.js';

export type MaintTsvStatus = 'planned' | 'conditional' | 'disabled';

export interface MaintCadenceRow {
  readonly host: string;
  readonly period: string;
  readonly startKst: string;
  readonly startMinuteOfDay: number;
  readonly durationMin: number;
  readonly status: MaintTsvStatus;
  readonly note: string;
}

export interface MaintVmPolicy {
  readonly goldenAmi: string;
  readonly maxActive: number;
  readonly costCapUsdPerWeek: number;
  readonly hourlyCostUsd: number;
  readonly trainSlots: number;
  readonly podCapacity: number;
}

export interface MaintCadencePolicy {
  readonly version: number;
  readonly cadenceDays: number;
  readonly windowDurationMin: number;
  readonly diskAlertThresholdPct: number;
  readonly worktreeGcAgeDays: number;
  readonly registryKeepLatest: number;
  readonly releaseWindowStartKst: string;
  readonly releaseWindowEndKst: string;
  readonly vmSupplement: MaintVmPolicy;
  readonly requiredGcSteps: readonly string[];
  readonly requiredRepoSteps: readonly string[];
  readonly requiredStages: readonly string[];
}

export type MaintStageName = 'drain' | 'disk-gc' | 'repo-maint' | 'rail' | 'reboot' | 'verify' | 'undrain';

export interface HostRuntimeState {
  host: string;
  online: boolean;
  admissionAllowed: boolean;
  isCloud: boolean;
  failoverReady: boolean;
  diskUsedPct: number;
  dailyDiskGrowthPct: number;
  gcReclaimPct: number;
  gcReclaimBytes: number;
  trainSlotsTotal: number;
  trainSlotsUsed: number;
  podPoolCapacity: number;
  podPoolUsed: number;
  inPodPool: boolean;
  newTabsAllowed: boolean;
}

export interface DemandSnapshot {
  readonly trainQueueWaiting: number;
  readonly podDemandExtra: number;
}

export interface MaintWindowInjection {
  readonly failStage?: Exclude<MaintStageName, 'drain' | 'undrain'>;
  readonly failError?: string;
  readonly needsReboot?: boolean;
  readonly demandOverride?: DemandSnapshot;
}

export interface PlacementRecord {
  readonly destination: string;
  readonly isVm: boolean;
  readonly trains: number;
  readonly pods: number;
}

export interface OpMailReceipt {
  readonly ok: boolean;
  readonly recipient: 'OP';
  readonly sender: string;
  readonly host: string;
  readonly day: number;
  readonly stage: string;
  readonly body: string;
  readonly messageId?: number;
  readonly error?: string;
}

export interface MaintDebugEvent {
  readonly ts: string;
  readonly day: number;
  readonly host: string;
  readonly stage: string;
  readonly event: string;
  readonly data: Record<string, unknown>;
}

export type MaintWindowOutcome =
  | 'completed'
  | 'failed-undrained'
  | 'conditional-deferred'
  | 'offline-deferred'
  | 'admission-deferred'
  | 'disabled-skipped'
  | 'release-window-blocked'
  | 'capacity-deferred';

export interface MaintWindowRecord {
  readonly day: number;
  readonly host: string;
  readonly tsvStatus: MaintTsvStatus;
  readonly startKst: string;
  readonly durationMin: number;
  readonly outcome: MaintWindowOutcome;
  readonly drained: boolean;
  readonly trainQuotaDuringDrain: number | null;
  readonly podPoolExcludedDuringDrain: boolean;
  readonly newTabsAllowedDuringDrain: boolean | null;
  readonly undrained: boolean;
  readonly cloudStartedForMaint: boolean;
  readonly vmSupplementStarted: boolean;
  readonly vmSupplementJoined: boolean;
  readonly vmSupplementStopped: boolean;
  readonly vmSupplementAmi?: string;
  readonly vmSupplementCostUsd: number;
  readonly vmSupplementReason?: string;
  readonly migratedTrains: number;
  readonly migratedPods: number;
  readonly placements: readonly PlacementRecord[];
  readonly interruptions: number;
  readonly gcSteps: readonly string[];
  readonly repoSteps: readonly string[];
  readonly reclaimedBytes: number;
  readonly diskBeforePct: number;
  readonly diskAfterPct: number;
  readonly diskAlert90: boolean;
  readonly rebooted: boolean;
  readonly verifiedAfterReboot: boolean;
  readonly stagesExecuted: readonly MaintStageName[];
  readonly failedStage?: string;
  readonly error?: string;
  readonly opMail?: OpMailReceipt;
}

export interface MaintRowDiffSummary {
  readonly host: string;
  readonly tsvStatus: MaintTsvStatus;
  readonly online: boolean;
  readonly admissionAllowed: boolean;
  readonly isCloud: boolean;
  readonly failoverReady: boolean;
  readonly executedDays: number;
  readonly failedDays: number;
  readonly conditionalDeferredDays: number;
  readonly offlineDeferredDays: number;
  readonly admissionDeferredDays: number;
  readonly capacityDeferredDays: number;
  readonly drainCount: number;
  readonly undrainCount: number;
  readonly cloudMaintStartCount: number;
  readonly reclaimedBytesTotal: number;
  readonly maxDiskPct: number;
  readonly diskAlert90Count: number;
  readonly rebootCount: number;
}

export interface MaintCadenceWeekReport {
  readonly days: number;
  readonly rowCount: number;
  readonly executedCount: number;
  readonly failedCount: number;
  readonly conditionalDeferredCount: number;
  readonly offlineDeferredCount: number;
  readonly admissionDeferredCount: number;
  readonly capacityDeferredCount: number;
  readonly disabledSkippedCount: number;
  readonly releaseWindowBlockedCount: number;
  readonly diskAlert90Count: number;
  readonly interruptionsTotal: number;
  readonly totalReclaimedBytes: number;
  readonly vmSupplementCount: number;
  readonly vmSupplementTotalCostUsd: number;
  readonly vmSupplementCostCapUsd: number;
  readonly opMailReceipts: readonly OpMailReceipt[];
  readonly rowDiffTable: readonly MaintRowDiffSummary[];
  readonly windows: readonly MaintWindowRecord[];
  readonly debugEvents: readonly MaintDebugEvent[];
}

export interface MaintCadencePorts {
  readonly policy?: MaintCadencePolicy;
  /** Explicit isolated SQLite MsgStore path for OP failure alerts. Never defaults to live HQ DB. */
  readonly msgDbPath?: string;
  /** Optional isolated JSONL debug.log file path written alongside `debug.log(...)`. */
  readonly debugLogPath?: string;
  /** Optional custom OP mail sender (used when msgDbPath is not provided). */
  readonly sendOpMail?: (payload: { host: string; day: number; stage: string; body: string }) => OpMailReceipt;
  /** Optional hook per window to inject failure / reboot / demand spikes. */
  readonly injectFor?: (day: number, row: MaintCadenceRow) => MaintWindowInjection | undefined;
  /** Optional per-window global demand snapshot. */
  readonly demandFor?: (day: number, row: MaintCadenceRow) => DemandSnapshot;
  /** Optional virtual base epoch (ms) for deterministic timestamps. */
  readonly baseEpochMs?: number;
}

const DEFAULT_POLICY_REL = join('graphs', 'policies', 'host-maint-cadence.yaml');
const REPO_ROOT = resolve(import.meta.dir, '..', '..');

function parseHhMm(value: string, label: string): number {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/u.exec(value.trim());
  if (!m) throw new Error(`invalid ${label} HH:MM: ${value}`);
  return Number(m[1]) * 60 + Number(m[2]); // Source: #41287 standard 60 minutes per hour conversion.
}

function assertPositiveInt(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    throw new Error(`policy ${label} must be a positive integer`);
  }
  return value;
}

function assertPositiveNum(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error(`policy ${label} must be a positive number`);
  }
  return value;
}

function assertStringList(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || value.length === 0 || !value.every((v) => typeof v === 'string' && v.trim().length > 0)) {
    throw new Error(`policy ${label} must be a non-empty string list`);
  }
  return value.map((v) => v.trim());
}

/** Load and strictly validate the YAML maintenance cadence policy (fail-closed). */
export function loadMaintCadencePolicy(policyPath: string = join(REPO_ROOT, DEFAULT_POLICY_REL)): MaintCadencePolicy {
  const raw = parseYaml(readFileSync(policyPath, 'utf8')) as Record<string, unknown> | null;
  if (!raw || typeof raw !== 'object') throw new Error(`malformed policy YAML: ${policyPath}`);
  const vm = raw.vm_supplement as Record<string, unknown> | undefined;
  if (!vm || typeof vm !== 'object') throw new Error(`missing vm_supplement block in ${policyPath}`);
  const releaseStart = String(raw.release_window_start_kst ?? '');
  const releaseEnd = String(raw.release_window_end_kst ?? '');
  parseHhMm(releaseStart, 'release_window_start_kst');
  parseHhMm(releaseEnd, 'release_window_end_kst');
  const goldenAmi = typeof vm.golden_ami === 'string' && vm.golden_ami.trim().length > 0 ? vm.golden_ami.trim() : '';
  if (!goldenAmi) throw new Error('policy vm_supplement.golden_ami must be a non-empty string');
  return {
    version: assertPositiveInt(raw.version, 'version'),
    cadenceDays: assertPositiveInt(raw.cadence_days, 'cadence_days'),
    windowDurationMin: assertPositiveInt(raw.window_duration_min, 'window_duration_min'),
    diskAlertThresholdPct: assertPositiveNum(raw.disk_alert_threshold_pct, 'disk_alert_threshold_pct'),
    worktreeGcAgeDays: assertPositiveInt(raw.worktree_gc_age_days, 'worktree_gc_age_days'),
    registryKeepLatest: assertPositiveInt(raw.registry_keep_latest, 'registry_keep_latest'),
    releaseWindowStartKst: releaseStart,
    releaseWindowEndKst: releaseEnd,
    vmSupplement: {
      goldenAmi,
      maxActive: assertPositiveInt(vm.max_active, 'vm_supplement.max_active'),
      costCapUsdPerWeek: assertPositiveNum(vm.cost_cap_usd_per_week, 'vm_supplement.cost_cap_usd_per_week'),
      hourlyCostUsd: assertPositiveNum(vm.hourly_cost_usd, 'vm_supplement.hourly_cost_usd'),
      trainSlots: assertPositiveInt(vm.train_slots, 'vm_supplement.train_slots'),
      podCapacity: assertPositiveInt(vm.pod_capacity, 'vm_supplement.pod_capacity'),
    },
    requiredGcSteps: assertStringList(raw.required_gc_steps, 'required_gc_steps'),
    requiredRepoSteps: assertStringList(raw.required_repo_steps, 'required_repo_steps'),
    requiredStages: assertStringList(raw.required_stages, 'required_stages'),
  };
}

/** Dynamically parse any MAINT-CADENCE.tsv content without hardcoded host names. */
export function parseMaintCadenceTsv(tsvText: string): MaintCadenceRow[] {
  const rows: MaintCadenceRow[] = [];
  const seen = new Set<string>();
  const lines = tsvText.split(/\r?\n/u);
  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i]!.trim();
    if (!rawLine || rawLine.startsWith('#')) continue;
    const cols = rawLine.split('\t');
    if (cols.length < 5) { // Source: #41287 MAINT-CADENCE.tsv schema requires 5+ columns (host, period, start_KST, duration_min, status[, note]).
      throw new Error(`MAINT-CADENCE.tsv line ${i + 1}: expected at least 5 tab-separated columns`);
    }
    const host = cols[0]!.trim();
    const period = cols[1]!.trim();
    const startKst = cols[2]!.trim();
    const durationMin = Number(cols[3]!.trim());
    const statusRaw = cols[4]!.trim();
    const note = cols.slice(5).join('\t').trim();
    if (!/^[a-zA-Z0-9._-]+$/u.test(host)) throw new Error(`MAINT-CADENCE.tsv line ${i + 1}: invalid host "${host}"`);
    if (seen.has(host)) throw new Error(`MAINT-CADENCE.tsv line ${i + 1}: duplicate host "${host}"`);
    seen.add(host);
    const startMinuteOfDay = parseHhMm(startKst, `line ${i + 1} start_KST`);
    if (!Number.isInteger(durationMin) || durationMin <= 0) {
      throw new Error(`MAINT-CADENCE.tsv line ${i + 1}: invalid duration_min "${cols[3]}"`);
    }
    if (statusRaw !== 'planned' && statusRaw !== 'conditional' && statusRaw !== 'disabled') {
      throw new Error(`MAINT-CADENCE.tsv line ${i + 1}: unsupported status "${statusRaw}"`);
    }
    rows.push({ host, period, startKst, startMinuteOfDay, durationMin, status: statusRaw, note });
  }
  if (rows.length === 0) throw new Error('MAINT-CADENCE.tsv contains zero host rows');
  return rows;
}

function overlapsInterval(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart < bEnd && aEnd > bStart;
}

function overlapsReleaseWindowKst(startMinute: number, durationMin: number, policy: MaintCadencePolicy): boolean {
  const rs = parseHhMm(policy.releaseWindowStartKst, 'releaseWindowStartKst');
  const re = parseHhMm(policy.releaseWindowEndKst, 'releaseWindowEndKst');
  const endMinute = startMinute + durationMin;
  const dayMinutes = 24 * 60; // Source: #41287 standard 1440 minutes per 24h day.
  if (overlapsInterval(startMinute, endMinute, rs, re)) return true;
  if (endMinute > dayMinutes && overlapsInterval(0, endMinute - dayMinutes, rs, re)) return true;
  return false;
}

function sendViaIsolatedMsgStore(
  msgDbPath: string,
  payload: { host: string; day: number; stage: string; body: string },
): OpMailReceipt {
  mkdirSync(dirname(msgDbPath), { recursive: true });
  const store = openMsgStore(msgDbPath);
  try {
    const posted = store.post({
      from: 'DISK-STEWARD',
      to: 'OP',
      kind: 'alert',
      intent: 'alert',
      priority: 1, // Source: #41294 urgent maintenance failure bypasses 30-min machine digest to wake OP immediately.
      body: payload.body,
      refs: ['urgent', `host-maint:${payload.host}`, `day:${payload.day}`, `stage:${payload.stage}`],
    });
    return {
      ok: true,
      recipient: 'OP',
      sender: 'DISK-STEWARD',
      host: payload.host,
      day: payload.day,
      stage: payload.stage,
      body: payload.body,
      messageId: posted.id,
    };
  } catch (err) {
    return {
      ok: false,
      recipient: 'OP',
      sender: 'DISK-STEWARD',
      host: payload.host,
      day: payload.day,
      stage: payload.stage,
      body: payload.body,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    store.close();
  }
}

/**
 * Execute a full multi-day maintenance cadence simulation dynamically across every row
 * of the supplied TSV schedule. Never mutates live hosts, live rail, or live HQ msg.db.
 */
export function runMaintCadenceWeek(
  rows: readonly MaintCadenceRow[],
  initialHosts: readonly HostRuntimeState[],
  ports: MaintCadencePorts = {},
): MaintCadenceWeekReport {
  const policy = ports.policy ?? loadMaintCadencePolicy();
  const days = policy.cadenceDays;
  const baseEpochMs = ports.baseEpochMs ?? Date.UTC(2026, 10, 24, 0, 0, 0); // Source: #41287 deterministic virtual clock anchor.
  const hostMap = new Map<string, HostRuntimeState>();
  for (const h of initialHosts) {
    hostMap.set(h.host, { ...h });
  }
  for (const row of rows) {
    if (!hostMap.has(row.host)) {
      throw new Error(`missing runtime state for TSV host "${row.host}"`);
    }
  }

  const orderedRows = [...rows].sort((a, b) => a.startMinuteOfDay - b.startMinuteOfDay || a.host.localeCompare(b.host));
  const windows: MaintWindowRecord[] = [];
  const debugEvents: MaintDebugEvent[] = [];
  const opMailReceipts: OpMailReceipt[] = [];
  let vmSupplementCount = 0;
  let vmSupplementTotalCostUsd = 0;

  if (ports.debugLogPath) {
    mkdirSync(dirname(ports.debugLogPath), { recursive: true });
  }

  const emitDebug = (day: number, host: string, stage: string, event: string, data: Record<string, unknown>, tsIso: string): void => {
    const rec: MaintDebugEvent = { ts: tsIso, day, host, stage, event, data };
    debugEvents.push(rec);
    try { debug.log(DISK_STEWARD_CATEGORY, `maint.${event}`, { day, host, stage, ...data }); } catch { /* observational */ }
    if (ports.debugLogPath) {
      appendFileSync(ports.debugLogPath, `${JSON.stringify(rec)}\n`, 'utf8');
    }
  };

  const deliverOpFailureMail = (payload: { host: string; day: number; stage: string; body: string }): OpMailReceipt => {
    if (ports.sendOpMail) return ports.sendOpMail(payload);
    if (ports.msgDbPath) return sendViaIsolatedMsgStore(ports.msgDbPath, payload);
    return {
      ok: true,
      recipient: 'OP',
      sender: 'DISK-STEWARD',
      host: payload.host,
      day: payload.day,
      stage: payload.stage,
      body: payload.body,
    };
  };

  const msPerMinute = 60_000; // Source: #41287 standard 60,000 ms per minute.
  const msPerDay = 24 * 60 * msPerMinute; // Source: #41287 standard 24h day in ms.
  const minutesPerHour = 60; // Source: #41287 standard 60 minutes per hour.

  for (let day = 1; day <= days; day++) {
    // Daily disk usage growth before each host's scheduled maintenance window.
    for (const row of orderedRows) {
      const h = hostMap.get(row.host)!;
      if (h.online && h.dailyDiskGrowthPct > 0) {
        h.diskUsedPct = Number(Math.min(100, h.diskUsedPct + h.dailyDiskGrowthPct).toFixed(2));
      }
    }

    for (const row of orderedRows) {
      const h = hostMap.get(row.host)!;
      const windowTs = new Date(baseEpochMs + (day - 1) * msPerDay + row.startMinuteOfDay * msPerMinute).toISOString();
      const injection = ports.injectFor?.(day, row);
      const demand = injection?.demandOverride ?? ports.demandFor?.(day, row) ?? { trainQueueWaiting: 0, podDemandExtra: 0 };
      const diskBeforePct = h.diskUsedPct;

      const makeDeferred = (outcome: MaintWindowOutcome, reason: string): MaintWindowRecord => {
        const alert90 = h.online && h.diskUsedPct >= policy.diskAlertThresholdPct;
        emitDebug(day, row.host, 'gate', 'window-deferred', { outcome, reason, tsvStatus: row.status, online: h.online, failoverReady: h.failoverReady, diskBeforePct }, windowTs);
        return {
          day,
          host: row.host,
          tsvStatus: row.status,
          startKst: row.startKst,
          durationMin: row.durationMin,
          outcome,
          drained: false,
          trainQuotaDuringDrain: null,
          podPoolExcludedDuringDrain: false,
          newTabsAllowedDuringDrain: null,
          undrained: false,
          cloudStartedForMaint: false,
          vmSupplementStarted: false,
          vmSupplementJoined: false,
          vmSupplementStopped: false,
          vmSupplementCostUsd: 0,
          migratedTrains: 0,
          migratedPods: 0,
          placements: [],
          interruptions: 0,
          gcSteps: [],
          repoSteps: [],
          reclaimedBytes: 0,
          diskBeforePct,
          diskAfterPct: h.diskUsedPct,
          diskAlert90: alert90,
          rebooted: false,
          verifiedAfterReboot: false,
          stagesExecuted: [],
        };
      };

      if (row.status === 'disabled') {
        windows.push(makeDeferred('disabled-skipped', 'tsv-status-disabled'));
        continue;
      }
      if (row.status === 'conditional' && !h.failoverReady) {
        windows.push(makeDeferred('conditional-deferred', 'failover-prerequisite-unmet'));
        continue;
      }
      if (!h.online) {
        // Offline host (including offline cloud VM) is deferred; never started solely for maintenance.
        windows.push(makeDeferred('offline-deferred', h.isCloud ? 'offline-cloud-no-maint-start' : 'host-offline'));
        continue;
      }
      if (!h.admissionAllowed) {
        windows.push(makeDeferred('admission-deferred', 'admission-closed'));
        continue;
      }
      if (overlapsReleaseWindowKst(row.startMinuteOfDay, row.durationMin, policy)) {
        windows.push(makeDeferred('release-window-blocked', `overlaps ${policy.releaseWindowStartKst}-${policy.releaseWindowEndKst} KST`));
        continue;
      }

      // Eligible destination hosts: online + admissionAllowed + NOT the draining host.
      const eligibleDestinations = [...hostMap.values()].filter(
        (cand) => cand.host !== h.host && cand.online && cand.admissionAllowed,
      );
      const remainingTrainFree = eligibleDestinations.reduce((acc, cand) => acc + Math.max(0, cand.trainSlotsTotal - cand.trainSlotsUsed), 0);
      const remainingPodFree = eligibleDestinations.reduce((acc, cand) => acc + Math.max(0, cand.podPoolCapacity - cand.podPoolUsed), 0);
      const totalTrainNeed = h.trainSlotsUsed + demand.trainQueueWaiting;
      const totalPodNeed = h.podPoolUsed + demand.podDemandExtra;

      const trainShort = remainingTrainFree < totalTrainNeed;
      const podShort = totalPodNeed > remainingPodFree;
      let vmStarted = false;
      let vmJoined = false;
      let vmStopped = false;
      let vmCostUsd = 0;
      let vmReason: string | undefined;

      const windowVmCost = Number(((row.durationMin / minutesPerHour) * policy.vmSupplement.hourlyCostUsd).toFixed(4));
      if (trainShort || podShort) {
        if (vmSupplementTotalCostUsd + windowVmCost <= policy.vmSupplement.costCapUsdPerWeek) {
          vmStarted = true;
          vmJoined = true;
          vmCostUsd = windowVmCost;
          vmSupplementCount += 1;
          vmSupplementTotalCostUsd = Number((vmSupplementTotalCostUsd + windowVmCost).toFixed(4));
          vmReason = [
            ...(trainShort ? [`train-free(${remainingTrainFree})<need(${totalTrainNeed})`] : []),
            ...(podShort ? [`pod-need(${totalPodNeed})>free(${remainingPodFree})`] : []),
          ].join(',');
          emitDebug(day, row.host, 'vm-supplement', 'vm-started', {
            ami: policy.vmSupplement.goldenAmi,
            reason: vmReason,
            trainSlots: policy.vmSupplement.trainSlots,
            podCapacity: policy.vmSupplement.podCapacity,
            windowCostUsd: vmCostUsd,
            weekCostUsd: vmSupplementTotalCostUsd,
            costCapUsd: policy.vmSupplement.costCapUsdPerWeek,
          }, windowTs);
        } else {
          vmReason = `cost-cap-reached(${vmSupplementTotalCostUsd}+${windowVmCost}>${policy.vmSupplement.costCapUsdPerWeek})`;
        }
      }

      // Verify actual demand conservation across eligible destinations (+ supplemental VM if started).
      const totalAvailableTrains = remainingTrainFree + (vmStarted ? policy.vmSupplement.trainSlots : 0);
      const totalAvailablePods = remainingPodFree + (vmStarted ? policy.vmSupplement.podCapacity : 0);
      if (totalAvailableTrains < h.trainSlotsUsed || totalAvailablePods < h.podPoolUsed) {
        if (vmStarted) {
          vmStopped = true;
          emitDebug(day, row.host, 'vm-supplement', 'vm-stopped', { reason: 'capacity-deferred', ami: policy.vmSupplement.goldenAmi }, windowTs);
        }
        windows.push(makeDeferred('capacity-deferred', `insufficient-destination-capacity(${vmReason ?? 'no-spare'})`));
        continue;
      }

      // Allocate draining host's live trains and pods onto eligible destinations (conservation check).
      const placements: PlacementRecord[] = [];
      let trainsLeft = h.trainSlotsUsed;
      let podsLeft = h.podPoolUsed;
      const savedDestUsed = new Map<string, { trains: number; pods: number }>();

      for (const dest of eligibleDestinations) {
        const freeTrains = Math.max(0, dest.trainSlotsTotal - dest.trainSlotsUsed);
        const freePods = Math.max(0, dest.podPoolCapacity - dest.podPoolUsed);
        const takeTrains = Math.min(trainsLeft, freeTrains);
        const takePods = Math.min(podsLeft, freePods);
        if (takeTrains > 0 || takePods > 0) {
          savedDestUsed.set(dest.host, { trains: dest.trainSlotsUsed, pods: dest.podPoolUsed });
          dest.trainSlotsUsed += takeTrains;
          dest.podPoolUsed += takePods;
          trainsLeft -= takeTrains;
          podsLeft -= takePods;
          placements.push({ destination: dest.host, isVm: false, trains: takeTrains, pods: takePods });
        }
      }
      if (vmStarted && (trainsLeft > 0 || podsLeft > 0)) {
        const takeTrains = Math.min(trainsLeft, policy.vmSupplement.trainSlots);
        const takePods = Math.min(podsLeft, policy.vmSupplement.podCapacity);
        trainsLeft -= takeTrains;
        podsLeft -= takePods;
        placements.push({ destination: `vm:${policy.vmSupplement.goldenAmi}`, isVm: true, trains: takeTrains, pods: takePods });
      }
      const migratedTrains = h.trainSlotsUsed - trainsLeft;
      const migratedPods = h.podPoolUsed - podsLeft;

      // Save host pre-drain quotas so undrain restores them faithfully.
      const prevTrainTotal = h.trainSlotsTotal;
      const prevTrainUsed = h.trainSlotsUsed;
      const prevPodUsed = h.podPoolUsed;
      const stagesExecuted: MaintStageName[] = [];
      const gcSteps: string[] = [];
      const repoSteps: string[] = [];
      let reclaimedBytes = 0;
      let rebooted = false;
      let verifiedAfterReboot = false;
      let failedStage: string | undefined;
      let errorMsg: string | undefined;
      let opMail: OpMailReceipt | undefined;

      // Stage 1: drain
      h.trainSlotsTotal = 0;
      h.trainSlotsUsed = 0;
      h.podPoolUsed = 0;
      h.inPodPool = false;
      h.newTabsAllowed = false;
      const trainQuotaDuringDrain = h.trainSlotsTotal;
      const podPoolExcludedDuringDrain = !h.inPodPool;
      const newTabsAllowedDuringDrain = h.newTabsAllowed;
      stagesExecuted.push('drain');
      emitDebug(day, row.host, 'drain', 'stage-done', {
        trainQuota: trainQuotaDuringDrain,
        podPoolExcluded: podPoolExcludedDuringDrain,
        newTabsAllowed: newTabsAllowedDuringDrain,
        migratedTrains,
        migratedPods,
        placements,
        interruptions: 0,
      }, windowTs);

      try {
        // Stage 2: disk-gc
        if (injection?.failStage === 'disk-gc') {
          throw new Error(injection.failError ?? 'injected disk-gc failure');
        }
        gcSteps.push(...policy.requiredGcSteps);
        reclaimedBytes = h.gcReclaimBytes;
        h.diskUsedPct = Number(Math.max(0, h.diskUsedPct - h.gcReclaimPct).toFixed(2));
        stagesExecuted.push('disk-gc');
        emitDebug(day, row.host, 'disk-gc', 'stage-done', {
          steps: gcSteps,
          worktreeGcAgeDays: policy.worktreeGcAgeDays,
          registryKeepLatest: policy.registryKeepLatest,
          reclaimedBytes,
          diskBeforePct,
          diskAfterPct: h.diskUsedPct,
        }, windowTs);

        // Stage 3: repo-maint
        if (injection?.failStage === 'repo-maint') {
          throw new Error(injection.failError ?? 'injected repo-maint failure');
        }
        repoSteps.push(...policy.requiredRepoSteps);
        stagesExecuted.push('repo-maint');
        emitDebug(day, row.host, 'repo-maint', 'stage-done', { steps: repoSteps }, windowTs);

        // Stage 4: rail (+ optional reboot)
        if (injection?.failStage === 'rail') {
          throw new Error(injection.failError ?? 'injected rail failure');
        }
        stagesExecuted.push('rail');
        emitDebug(day, row.host, 'rail', 'stage-done', { needsReboot: Boolean(injection?.needsReboot) }, windowTs);

        if (injection?.needsReboot) {
          if (injection.failStage === 'reboot') {
            throw new Error(injection.failError ?? 'injected reboot failure');
          }
          rebooted = true;
          stagesExecuted.push('reboot');
          emitDebug(day, row.host, 'reboot', 'stage-done', { rebooted: true }, windowTs);
        }

        // Stage 5: verify
        if (injection?.failStage === 'verify') {
          throw new Error(injection.failError ?? 'injected verify failure');
        }
        if (rebooted) verifiedAfterReboot = true;
        stagesExecuted.push('verify');
        emitDebug(day, row.host, 'verify', 'stage-done', { healthy: true, postReboot: rebooted, diskAfterPct: h.diskUsedPct }, windowTs);
      } catch (err) {
        failedStage = injection?.failStage ?? 'unknown';
        errorMsg = err instanceof Error ? err.message : String(err);
        const body = `🚨 [HOST-MAINT-FAIL] host=${row.host} day=${day} stage=${failedStage} error=${errorMsg} action=undrain-guaranteed`;
        opMail = deliverOpFailureMail({ host: row.host, day, stage: failedStage, body });
        opMailReceipts.push(opMail);
        emitDebug(day, row.host, failedStage, 'stage-failed', { error: errorMsg, opMailOk: opMail.ok, opMailId: opMail.messageId ?? null }, windowTs);
      } finally {
        // Stage 6: undrain (ALWAYS executed even after failure) + restore migrated work + stop supplemental VM.
        for (const [destHost, prev] of savedDestUsed.entries()) {
          const dest = hostMap.get(destHost)!;
          dest.trainSlotsUsed = prev.trains;
          dest.podPoolUsed = prev.pods;
        }
        h.trainSlotsTotal = prevTrainTotal;
        h.trainSlotsUsed = prevTrainUsed;
        h.podPoolUsed = prevPodUsed;
        h.inPodPool = true;
        h.newTabsAllowed = true;
        stagesExecuted.push('undrain');
        if (vmStarted) {
          vmStopped = true;
          emitDebug(day, row.host, 'vm-supplement', 'vm-stopped', { ami: policy.vmSupplement.goldenAmi, costUsd: vmCostUsd }, windowTs);
        }
        emitDebug(day, row.host, 'undrain', 'stage-done', {
          afterFailure: Boolean(failedStage),
          trainQuotaRestored: h.trainSlotsTotal,
          inPodPool: h.inPodPool,
          newTabsAllowed: h.newTabsAllowed,
          vmStopped,
        }, windowTs);
      }

      const diskAlert90 = h.diskUsedPct >= policy.diskAlertThresholdPct || diskBeforePct >= policy.diskAlertThresholdPct;
      windows.push({
        day,
        host: row.host,
        tsvStatus: row.status,
        startKst: row.startKst,
        durationMin: row.durationMin,
        outcome: failedStage ? 'failed-undrained' : 'completed',
        drained: true,
        trainQuotaDuringDrain,
        podPoolExcludedDuringDrain,
        newTabsAllowedDuringDrain,
        undrained: true,
        cloudStartedForMaint: false,
        vmSupplementStarted: vmStarted,
        vmSupplementJoined: vmJoined,
        vmSupplementStopped: vmStopped,
        ...(vmStarted ? { vmSupplementAmi: policy.vmSupplement.goldenAmi } : {}),
        vmSupplementCostUsd: vmCostUsd,
        ...(vmReason ? { vmSupplementReason: vmReason } : {}),
        migratedTrains,
        migratedPods,
        placements,
        interruptions: trainsLeft + podsLeft,
        gcSteps,
        repoSteps,
        reclaimedBytes,
        diskBeforePct,
        diskAfterPct: h.diskUsedPct,
        diskAlert90,
        rebooted,
        verifiedAfterReboot,
        stagesExecuted,
        ...(failedStage ? { failedStage } : {}),
        ...(errorMsg ? { error: errorMsg } : {}),
        ...(opMail ? { opMail } : {}),
      });
    }
  }

  const rowDiffTable: MaintRowDiffSummary[] = rows.map((row) => {
    const h = hostMap.get(row.host)!;
    const hostWins = windows.filter((w) => w.host === row.host);
    return {
      host: row.host,
      tsvStatus: row.status,
      online: h.online,
      admissionAllowed: h.admissionAllowed,
      isCloud: h.isCloud,
      failoverReady: h.failoverReady,
      executedDays: hostWins.filter((w) => w.outcome === 'completed').length,
      failedDays: hostWins.filter((w) => w.outcome === 'failed-undrained').length,
      conditionalDeferredDays: hostWins.filter((w) => w.outcome === 'conditional-deferred').length,
      offlineDeferredDays: hostWins.filter((w) => w.outcome === 'offline-deferred').length,
      admissionDeferredDays: hostWins.filter((w) => w.outcome === 'admission-deferred').length,
      capacityDeferredDays: hostWins.filter((w) => w.outcome === 'capacity-deferred').length,
      drainCount: hostWins.filter((w) => w.drained).length,
      undrainCount: hostWins.filter((w) => w.undrained).length,
      cloudMaintStartCount: hostWins.filter((w) => w.cloudStartedForMaint).length,
      reclaimedBytesTotal: hostWins.reduce((acc, w) => acc + w.reclaimedBytes, 0),
      maxDiskPct: hostWins.reduce((acc, w) => Math.max(acc, w.diskBeforePct, w.diskAfterPct), h.diskUsedPct),
      diskAlert90Count: hostWins.filter((w) => w.diskAlert90).length,
      rebootCount: hostWins.filter((w) => w.rebooted).length,
    };
  });

  return {
    days,
    rowCount: rows.length,
    executedCount: windows.filter((w) => w.outcome === 'completed').length,
    failedCount: windows.filter((w) => w.outcome === 'failed-undrained').length,
    conditionalDeferredCount: windows.filter((w) => w.outcome === 'conditional-deferred').length,
    offlineDeferredCount: windows.filter((w) => w.outcome === 'offline-deferred').length,
    admissionDeferredCount: windows.filter((w) => w.outcome === 'admission-deferred').length,
    capacityDeferredCount: windows.filter((w) => w.outcome === 'capacity-deferred').length,
    disabledSkippedCount: windows.filter((w) => w.outcome === 'disabled-skipped').length,
    releaseWindowBlockedCount: windows.filter((w) => w.outcome === 'release-window-blocked').length,
    diskAlert90Count: windows.filter((w) => w.diskAlert90).length,
    interruptionsTotal: windows.reduce((acc, w) => acc + w.interruptions, 0),
    totalReclaimedBytes: windows.reduce((acc, w) => acc + w.reclaimedBytes, 0),
    vmSupplementCount,
    vmSupplementTotalCostUsd,
    vmSupplementCostCapUsd: policy.vmSupplement.costCapUsdPerWeek,
    opMailReceipts,
    rowDiffTable,
    windows,
    debugEvents,
  };
}
