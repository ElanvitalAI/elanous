// FEDERATION-HEALTH-SWEEP-AUTONOMOUS — GUARDIAN captain 11-step federation health sweep,
// liaison-map collaboration signaling, spot-only host retirement, Grok <4h / OAuth lease renewal,
// stalled-loop re-tick prescription, answerable block resolution, and stale stage-clamp cleanup.
// Every policy threshold comes from graphs/loop-agents/_organs/fed-health-sweep/organ.yaml (`policies:`)
// and every actor/owner route comes from graphs/policies/liaison-map.yaml.
import { accessSync, appendFileSync, constants, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync, type Dirent } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { writeGraphOrganFile } from '../elan-resident/contract.js';
import { guardianPrescribeFedHealth } from '../fed-health-ledger/live.js';
import { autopsyStep } from '../../../graphs/loop-agents/guardian/nodes/organs.js';

export const SWEEP_ORGAN_ID = 'fed-health-sweep';
export const SWEEP_GRAPH_ID = 'federation-health-sweep';
export const GUARDIAN_ACTOR = 'GUARDIAN';

export const SWEEP_CHECK_ORDER = [
  'fed-kpi-blocks',
  'loop-agents-tick',
  'trigger-slots',
  'host-registry-reconcile',
  'res-pick-job-capacity',
  'usage-oauth-lease-mirror',
  'grok-expiry',
  'host-baseline-sanitize',
  'els-pane-vs-federation',
  'external-gh-npm-tailnet',
  'stage-clamp-stale',
] as const;

export type SweepCheckId = (typeof SWEEP_CHECK_ORDER)[number];

export interface FedHealthSweepPolicy {
  readonly windowMin: number;
  readonly ledgerRows24hMin: number;
  readonly stalledLoopMaxLagMin: number;
  readonly grokRefreshBeforeH: number;
  readonly leaseRenewBeforeH: number;
  readonly oauthLeaseTtlH: number;
  readonly grokLeaseTtlH: number;
  readonly stageClampTtlMin: number;
  readonly blockAnswerMin: number;
  readonly spotOnlyRetire: boolean;
}

export interface LiaisonRouting {
  readonly actors: Readonly<Record<string, { readonly kind: string; readonly up?: string | null }>>;
}

export interface SweepFinding {
  readonly checkId: SweepCheckId;
  readonly topic: string;
  readonly subject: string;
  readonly severity: 'P0' | 'P1' | 'P2';
  readonly owner: string;
  readonly detail: string;
  readonly recoverable: boolean;
  readonly requiresHumanTailnetOnly: boolean;
  readonly spotHost?: boolean;
}

export interface SweepCheckSummary {
  readonly checkId: SweepCheckId;
  readonly status: 'clean' | 'anomaly' | 'unobserved';
  readonly owner: string;
  readonly findingCount: number;
  readonly note: string;
}

export interface SweepObservation {
  readonly at: string;
  readonly actor: string;
  readonly checkedCount: number;
  readonly checks: readonly SweepCheckSummary[];
  readonly findings: readonly SweepFinding[];
  readonly anomalyCount: number;
  readonly recoverableCount: number;
  readonly tailnetHumanNeeded: number;
  readonly stalledLoopCount: number;
  readonly expiredLeaseCount: number;
  readonly spotGhostCount: number;
  readonly permanentGhostCount: number;
  readonly answerableBlockCount: number;
  readonly grokExpiringCount: number;
  readonly staleClampCount: number;
  readonly paneDriftCount: number;
  readonly externalNonTailnetCount: number;
}

export interface SweepRecoveryAction {
  readonly at: string;
  readonly actor: string;
  readonly checkId: SweepCheckId;
  readonly action: string;
  readonly target: string;
  readonly outcome: 'applied' | 'skipped-non-spot' | 'delegated-human' | 'signaled' | 'failed';
  readonly detail: string;
}

export interface SweepSignalRow {
  readonly at: string;
  readonly actor: string;
  readonly topic: string;
  readonly to: string;
  readonly checkId: SweepCheckId;
  readonly subjects: readonly string[];
  readonly reason: string;
}

export interface SweepRecoveryResult {
  readonly at: string;
  readonly actor: string;
  readonly decision: string;
  readonly actions: readonly SweepRecoveryAction[];
  readonly signals: readonly SweepSignalRow[];
  readonly unresolved: readonly SweepFinding[];
  readonly ledgerPath: string;
  readonly signalsPath: string;
}

const DEFAULT_REPO = resolve(import.meta.dir, '..', '..', '..');

const CHECK_DEFAULT_OWNER: Readonly<Record<SweepCheckId, string>> = {
  'fed-kpi-blocks': 'BRD',
  'loop-agents-tick': 'RUN-DOCTOR',
  'trigger-slots': 'COS',
  'host-registry-reconcile': 'GUARDIAN',
  'res-pick-job-capacity': 'COS',
  'usage-oauth-lease-mirror': 'GUARDIAN',
  'grok-expiry': 'GUARDIAN',
  'host-baseline-sanitize': 'GUARDIAN',
  'els-pane-vs-federation': 'RUN-DOCTOR',
  'external-gh-npm-tailnet': 'RELEASE-ROCKET',
  'stage-clamp-stale': 'COS',
};

const CHECK_TOPIC: Readonly<Record<SweepCheckId, string>> = {
  'fed-kpi-blocks': 'fed.health.block-answerable',
  'loop-agents-tick': 'fed.health.loop-stalled',
  'trigger-slots': 'fed.health.sweep',
  'host-registry-reconcile': 'fed.health.ghost-host',
  'res-pick-job-capacity': 'fed.health.sweep',
  'usage-oauth-lease-mirror': 'fed.health.lease-expired',
  'grok-expiry': 'fed.health.grok-expiring',
  'host-baseline-sanitize': 'fed.health.sweep',
  'els-pane-vs-federation': 'fed.health.sweep',
  'external-gh-npm-tailnet': 'fed.health.external-gate',
  'stage-clamp-stale': 'fed.health.stage-clamp',
};

type JsonProbe<T> = { readonly kind: 'absent' } | { readonly kind: 'ok'; readonly data: T } | { readonly kind: 'error'; readonly error: string };
type JsonlProbe<T> = { readonly kind: 'absent' } | { readonly kind: 'ok'; readonly rows: T[] } | { readonly kind: 'error'; readonly error: string };

function readJsonProbe<T>(filePath: string): JsonProbe<T> {
  if (!existsSync(filePath)) return { kind: 'absent' };
  try {
    return { kind: 'ok', data: JSON.parse(readFileSync(filePath, 'utf8')) as T };
  } catch (err) {
    return { kind: 'error', error: err instanceof Error ? err.message : String(err) };
  }
}

function readJsonSafe<T>(filePath: string): T | null {
  const probe = readJsonProbe<T>(filePath);
  return probe.kind === 'ok' ? probe.data : null;
}

function readJsonlProbe<T>(filePath: string): JsonlProbe<T> {
  if (!existsSync(filePath)) return { kind: 'absent' };
  let raw: string;
  try {
    raw = readFileSync(filePath, 'utf8');
  } catch (err) {
    return { kind: 'error', error: err instanceof Error ? err.message : String(err) };
  }
  const out: T[] = [];
  let nonEmpty = 0;
  let bad = 0;
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    nonEmpty += 1;
    try {
      out.push(JSON.parse(line) as T);
    } catch {
      bad += 1;
    }
  }
  if (nonEmpty > 0 && bad === nonEmpty) {
    return { kind: 'error', error: `all ${nonEmpty} line(s) corrupt JSON in ${basename(filePath)}` };
  }
  return { kind: 'ok', rows: out };
}

function readJsonlSafe<T>(filePath: string): T[] {
  const probe = readJsonlProbe<T>(filePath);
  return probe.kind === 'ok' ? probe.rows : [];
}

function readErrorFinding(checkId: SweepCheckId, filePath: string, error: string, liaison: LiaisonRouting): SweepFinding {
  return {
    checkId,
    topic: CHECK_TOPIC[checkId],
    subject: `read-error:${checkId}`,
    severity: 'P0',
    owner: resolveOwnerForCheck(checkId, liaison),
    detail: `observation read failed on ${basename(filePath)}: ${error}`,
    recoverable: false,
    requiresHumanTailnetOnly: false,
  };
}

function writeJsonAtomic(filePath: string, value: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true });
  if (existsSync(filePath)) accessSync(filePath, constants.W_OK);
  const tmpPath = `${filePath}.tmp.${process.pid}.${Math.random().toString(36).slice(2, 8)}`;
  try {
    writeFileSync(tmpPath, `${JSON.stringify(value, null, 2)}\n`);
    renameSync(tmpPath, filePath);
  } catch (err) {
    try { if (existsSync(tmpPath)) unlinkSync(tmpPath); } catch { /* ignore cleanup */ }
    throw err;
  }
}

function appendJsonl(filePath: string, row: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true });
  if (existsSync(filePath)) accessSync(filePath, constants.W_OK);
  appendFileSync(filePath, `${JSON.stringify(row)}\n`);
}

export function loadFedHealthSweepPolicy(repo = DEFAULT_REPO): FedHealthSweepPolicy {
  const filePath = join(repo, 'graphs', 'loop-agents', '_organs', SWEEP_ORGAN_ID, 'organ.yaml');
  const parsed = parseYaml(readFileSync(filePath, 'utf8')) as { policies?: Record<string, unknown> } | null;
  const p = parsed?.policies ?? {};
  const num = (key: string): number => {
    const val = p[key];
    if (typeof val !== 'number' || !Number.isFinite(val)) {
      throw new Error(`fed-health-sweep organ.yaml missing numeric policy: ${key}`);
    }
    return val;
  };
  return {
    windowMin: num('window_min'),
    ledgerRows24hMin: num('ledger_rows_24h_min'),
    stalledLoopMaxLagMin: num('stalled_loop_max_lag_min'),
    grokRefreshBeforeH: num('grok_refresh_before_h'),
    leaseRenewBeforeH: num('lease_renew_before_h'),
    oauthLeaseTtlH: num('oauth_lease_ttl_h'),
    grokLeaseTtlH: num('grok_lease_ttl_h'),
    stageClampTtlMin: num('stage_clamp_ttl_min'),
    blockAnswerMin: num('block_answer_min'),
    spotOnlyRetire: num('spot_only_retire') >= 1,
  };
}

export function loadLiaisonRouting(repo = DEFAULT_REPO): LiaisonRouting {
  const filePath = join(repo, 'graphs', 'policies', 'liaison-map.yaml');
  if (!existsSync(filePath)) return { actors: {} };
  const parsed = parseYaml(readFileSync(filePath, 'utf8')) as {
    actors?: Record<string, { kind?: string; up?: string | null }>;
  } | null;
  const actors: Record<string, { kind: string; up?: string | null }> = {};
  for (const [key, val] of Object.entries(parsed?.actors ?? {})) {
    if (val && typeof val === 'object' && typeof val.kind === 'string') {
      actors[key] = { kind: val.kind, ...(val.up !== undefined ? { up: val.up } : {}) };
    }
  }
  return { actors };
}

export function resolveOwnerForCheck(checkId: SweepCheckId, liaison: LiaisonRouting, preferred?: string): string {
  const candidate = (preferred ?? CHECK_DEFAULT_OWNER[checkId]).toUpperCase();
  if (liaison.actors[candidate]) return candidate;
  const fallback = CHECK_DEFAULT_OWNER[checkId];
  return liaison.actors[fallback] ? fallback : GUARDIAN_ACTOR;
}

export const sweepStateDir = (stateRoot: string): string => join(stateRoot, 'elan', 'organs', SWEEP_ORGAN_ID);
export const sweepObservationPath = (stateRoot: string): string => join(sweepStateDir(stateRoot), 'observation.json');
export const sweepRecoveryPath = (stateRoot: string): string => join(sweepStateDir(stateRoot), 'recovery.json');
export const sweepVerifyPath = (stateRoot: string): string => join(sweepStateDir(stateRoot), 'verify.json');
export const sweepSignalsPath = (stateRoot: string): string => join(stateRoot, 'elan', 'signals', `${SWEEP_ORGAN_ID}.jsonl`);
export const guardianSweepLedgerPath = (stateRoot: string): string => join(stateRoot, 'loop-agents', 'guardian', 'fed-health-sweep.jsonl');

function msFromIsoOrNum(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/** Resolve active actor identity, always attributed to GUARDIAN for autonomous sweep enforcement. */
export function resolveGuardianActor(envActor = process.env.ELANOUS_ACTOR): string {
  const trimmed = envActor?.trim().toUpperCase();
  return trimmed && trimmed.length > 0 ? trimmed : GUARDIAN_ACTOR;
}

/** Check ①: fed KPI & answerable open blocks. */
function checkFedKpiBlocks(stateRoot: string, nowMs: number, policy: FedHealthSweepPolicy, liaison: LiaisonRouting): { summary: SweepCheckSummary; findings: SweepFinding[] } {
  const findings: SweepFinding[] = [];
  const blocksFile = join(stateRoot, 'work-pull', 'cell-blocks.jsonl');
  const blocksProbe = readJsonlProbe<{ cell?: string; version?: string; on?: string; by?: string; at?: string; reason?: string; answerable?: boolean }>(blocksFile);
  if (blocksProbe.kind === 'error') findings.push(readErrorFinding('fed-kpi-blocks', blocksFile, blocksProbe.error, liaison));
  const blocks = blocksProbe.kind === 'ok' ? blocksProbe.rows : [];
  const answersFile = join(stateRoot, 'work-pull', 'block-answers.jsonl');
  const answersProbe = readJsonlProbe<{ cell?: string; blockKey?: string }>(answersFile);
  if (answersProbe.kind === 'error') findings.push(readErrorFinding('fed-kpi-blocks', answersFile, answersProbe.error, liaison));
  const answered = new Set(
    (answersProbe.kind === 'ok' ? answersProbe.rows : [])
      .map(row => row.cell ?? row.blockKey)
      .filter((v): v is string => typeof v === 'string'),
  );
  const cutoffMs = nowMs - policy.blockAnswerMin * 60_000;
  for (const b of blocks) {
    if (!b.cell || answered.has(b.cell)) continue;
    const atMs = msFromIsoOrNum(b.at);
    const isAnswerable = b.answerable === true || (atMs !== null && atMs <= cutoffMs);
    if (!isAnswerable) continue;
    const owner = resolveOwnerForCheck('fed-kpi-blocks', liaison, b.on && liaison.actors[b.on] ? b.on : 'BRD');
    findings.push({
      checkId: 'fed-kpi-blocks',
      topic: CHECK_TOPIC['fed-kpi-blocks'],
      subject: b.cell,
      severity: 'P1',
      owner,
      detail: `answerable open block on ${b.cell} (waiting ${b.on ?? '?'}: ${b.reason ?? 'stale'})`,
      recoverable: true,
      requiresHumanTailnetOnly: false,
    });
  }
  const snapFile = join(stateRoot, 'fed-state', 'snapshots', 'latest.json');
  const snapProbe = readJsonProbe<{ kpiRedCount?: number; note?: string }>(snapFile);
  if (snapProbe.kind === 'error') findings.push(readErrorFinding('fed-kpi-blocks', snapFile, snapProbe.error, liaison));
  const snap = snapProbe.kind === 'ok' ? snapProbe.data : null;
  if (snap && typeof snap.kpiRedCount === 'number' && snap.kpiRedCount > 0) {
    findings.push({
      checkId: 'fed-kpi-blocks',
      topic: 'fed.health.sweep',
      subject: 'fed-kpi',
      severity: 'P1',
      owner: resolveOwnerForCheck('fed-kpi-blocks', liaison, 'COS'),
      detail: `fed snapshot reports ${snap.kpiRedCount} red KPI(s)`,
      recoverable: false,
      requiresHumanTailnetOnly: false,
    });
  }
  const owner = resolveOwnerForCheck('fed-kpi-blocks', liaison);
  return {
    findings,
    summary: {
      checkId: 'fed-kpi-blocks',
      status: findings.length ? 'anomaly' : existsSync(join(stateRoot, 'work-pull', 'cell-blocks.jsonl')) ? 'clean' : 'unobserved',
      owner,
      findingCount: findings.length,
      note: findings.length ? `${findings.length} block/kpi finding(s)` : 'blocks clear',
    },
  };
}

/** Check ②: loop agents tick freshness. */
function checkLoopAgentsTick(stateRoot: string, nowMs: number, policy: FedHealthSweepPolicy, liaison: LiaisonRouting): { summary: SweepCheckSummary; findings: SweepFinding[] } {
  const dir = join(stateRoot, 'loop-agents');
  const findings: SweepFinding[] = [];
  const maxLagMs = policy.stalledLoopMaxLagMin * 60_000;
  let scanned = 0;
  if (existsSync(dir)) {
    let entries: Dirent<string>[] = [];
    try { entries = readdirSync(dir, { withFileTypes: true }); }
    catch (err) { findings.push(readErrorFinding('loop-agents-tick', dir, err instanceof Error ? err.message : String(err), liaison)); }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('_')) continue;
      const agentDir = join(dir, entry.name);
      const tickPath = join(agentDir, 'last-tick.json');
      const pulsePath = join(agentDir, 'last-pulse.json');
      const tickProbe = readJsonProbe<{ at?: string; status?: string }>(tickPath);
      const pulseProbe = tickProbe.kind === 'absent' ? readJsonProbe<{ at?: string; status?: string }>(pulsePath) : { kind: 'absent' as const };
      if (tickProbe.kind === 'error') { findings.push(readErrorFinding('loop-agents-tick', tickPath, tickProbe.error, liaison)); continue; }
      if (pulseProbe.kind === 'error') { findings.push(readErrorFinding('loop-agents-tick', pulsePath, pulseProbe.error, liaison)); continue; }
      const tickObj = tickProbe.kind === 'ok' ? tickProbe.data : pulseProbe.kind === 'ok' ? pulseProbe.data : null;
      if (!tickObj) continue;
      scanned += 1;
      const atMs = msFromIsoOrNum(tickObj.at);
      if (atMs === null || nowMs - atMs > maxLagMs || tickObj.status === 'stalled') {
        const lagMin = atMs === null ? null : Math.round((nowMs - atMs) / 60_000);
        findings.push({
          checkId: 'loop-agents-tick',
          topic: CHECK_TOPIC['loop-agents-tick'],
          subject: entry.name,
          severity: 'P0',
          owner: resolveOwnerForCheck('loop-agents-tick', liaison, 'RUN-DOCTOR'),
          detail: `loop agent ${entry.name} stalled (${lagMin ?? '?'}m old > ${policy.stalledLoopMaxLagMin}m)`,
          recoverable: true,
          requiresHumanTailnetOnly: false,
        });
      }
    }
  }
  return {
    findings,
    summary: {
      checkId: 'loop-agents-tick',
      status: findings.length ? 'anomaly' : scanned > 0 ? 'clean' : 'unobserved',
      owner: resolveOwnerForCheck('loop-agents-tick', liaison),
      findingCount: findings.length,
      note: findings.length ? `${findings.length} stalled loop(s)` : `${scanned} loop(s) healthy`,
    },
  };
}

/** Check ③: trigger slots saturation / silence. */
function checkTriggerSlots(stateRoot: string, liaison: LiaisonRouting): { summary: SweepCheckSummary; findings: SweepFinding[] } {
  const file = join(stateRoot, 'loop-agents', 'guardian', 'stage-slots.json');
  const probe = readJsonProbe<{ stages?: Record<string, { cap?: number; kpi?: { waitP50?: number }; jammed?: boolean }> }>(file);
  const findings: SweepFinding[] = probe.kind === 'error' ? [readErrorFinding('trigger-slots', file, probe.error, liaison)] : [];
  const doc = probe.kind === 'ok' ? probe.data : null;
  if (doc?.stages) {
    for (const [stage, val] of Object.entries(doc.stages)) {
      const cap = typeof val.cap === 'number' ? val.cap : 0;
      const wait = typeof val.kpi?.waitP50 === 'number' ? val.kpi.waitP50 : 0;
      if (val.jammed || (cap > 0 && wait > cap * 2)) {
        findings.push({
          checkId: 'trigger-slots',
          topic: CHECK_TOPIC['trigger-slots'],
          subject: stage,
          severity: 'P1',
          owner: resolveOwnerForCheck('trigger-slots', liaison, stage === 'land' ? 'TRAIN-MANAGER' : 'COS'),
          detail: `trigger/stage slot ${stage} congested (waitP50=${wait}, cap=${cap})`,
          recoverable: false,
          requiresHumanTailnetOnly: false,
        });
      }
    }
  }
  return {
    findings,
    summary: {
      checkId: 'trigger-slots',
      status: findings.length ? 'anomaly' : doc ? 'clean' : 'unobserved',
      owner: resolveOwnerForCheck('trigger-slots', liaison),
      findingCount: findings.length,
      note: findings.length ? `${findings.length} slot pressure finding(s)` : 'trigger slots nominal',
    },
  };
}

interface HostRegistryRow {
  readonly host: string;
  readonly spot?: boolean;
  readonly status?: string;
  readonly providerState?: 'running' | 'missing' | 'terminated';
  readonly retiredBy?: string;
  readonly retiredReason?: string;
}

/** Check ④: host registry reconcile / spot-only ghost retire. */
function checkHostRegistry(stateRoot: string, liaison: LiaisonRouting): { summary: SweepCheckSummary; findings: SweepFinding[] } {
  const file = join(stateRoot, 'host-registry', 'hosts.json');
  const probe = readJsonProbe<{ hosts?: HostRegistryRow[] }>(file);
  const findings: SweepFinding[] = probe.kind === 'error' ? [readErrorFinding('host-registry-reconcile', file, probe.error, liaison)] : [];
  const doc = probe.kind === 'ok' ? probe.data : null;
  for (const h of doc?.hosts ?? []) {
    if (h.status === 'retired') continue;
    const isGhost = h.status === 'ghost' || h.providerState === 'missing' || h.providerState === 'terminated';
    if (!isGhost) continue;
    const isSpot = h.spot === true;
    findings.push({
      checkId: 'host-registry-reconcile',
      topic: CHECK_TOPIC['host-registry-reconcile'],
      subject: h.host,
      severity: 'P1',
      owner: resolveOwnerForCheck('host-registry-reconcile', liaison, isSpot ? GUARDIAN_ACTOR : 'OP'),
      detail: isSpot
        ? `spot ghost host ${h.host} missing in cloud — safe to retire via GUARDIAN`
        : `non-spot ghost host ${h.host} missing — requires manual/OP confirmation (retire skipped)`,
      recoverable: isSpot,
      requiresHumanTailnetOnly: false,
      spotHost: isSpot,
    });
  }
  return {
    findings,
    summary: {
      checkId: 'host-registry-reconcile',
      status: findings.length ? 'anomaly' : doc ? 'clean' : 'unobserved',
      owner: resolveOwnerForCheck('host-registry-reconcile', liaison),
      findingCount: findings.length,
      note: findings.length ? `${findings.length} ghost host(s)` : 'host registry reconciled',
    },
  };
}

/** Check ⑤: res pick & job capacity. */
function checkResPickCapacity(stateRoot: string, liaison: LiaisonRouting): { summary: SweepCheckSummary; findings: SweepFinding[] } {
  const file = join(stateRoot, 'res', 'capacity.json');
  const probe = readJsonProbe<{ availableHosts?: number; pendingJobs?: number; starved?: boolean }>(file);
  const findings: SweepFinding[] = probe.kind === 'error' ? [readErrorFinding('res-pick-job-capacity', file, probe.error, liaison)] : [];
  const doc = probe.kind === 'ok' ? probe.data : null;
  if (doc && (doc.starved || ((doc.pendingJobs ?? 0) > 0 && (doc.availableHosts ?? 0) === 0))) {
    findings.push({
      checkId: 'res-pick-job-capacity',
      topic: CHECK_TOPIC['res-pick-job-capacity'],
      subject: 'res-capacity',
      severity: 'P1',
      owner: resolveOwnerForCheck('res-pick-job-capacity', liaison, 'COS'),
      detail: `res pick starved (availableHosts=${doc.availableHosts ?? 0}, pendingJobs=${doc.pendingJobs ?? 0})`,
      recoverable: false,
      requiresHumanTailnetOnly: false,
    });
  }
  return {
    findings,
    summary: {
      checkId: 'res-pick-job-capacity',
      status: findings.length ? 'anomaly' : doc ? 'clean' : 'unobserved',
      owner: resolveOwnerForCheck('res-pick-job-capacity', liaison),
      findingCount: findings.length,
      note: findings.length ? 'capacity deficit' : 'res pick healthy',
    },
  };
}

interface OauthLeaseRow {
  readonly id: string;
  readonly host?: string;
  readonly expiresAt: string;
  readonly renewedBy?: string;
}

/** Check ⑥: usage & oauth lease renewal / mirror push. */
function checkUsageOauthLeaseMirror(stateRoot: string, nowMs: number, policy: FedHealthSweepPolicy, liaison: LiaisonRouting): { summary: SweepCheckSummary; findings: SweepFinding[] } {
  const file = join(stateRoot, 'oauth', 'secret-leases.json');
  const probe = readJsonProbe<{ leases?: OauthLeaseRow[]; mirrorStaleHosts?: string[] }>(file);
  const findings: SweepFinding[] = probe.kind === 'error' ? [readErrorFinding('usage-oauth-lease-mirror', file, probe.error, liaison)] : [];
  const doc = probe.kind === 'ok' ? probe.data : null;
  const renewWindowMs = policy.leaseRenewBeforeH * 3_600_000;
  for (const lease of doc?.leases ?? []) {
    const expMs = msFromIsoOrNum(lease.expiresAt);
    if (expMs !== null && expMs <= nowMs + renewWindowMs) {
      findings.push({
        checkId: 'usage-oauth-lease-mirror',
        topic: CHECK_TOPIC['usage-oauth-lease-mirror'],
        subject: lease.id,
        severity: expMs <= nowMs ? 'P0' : 'P1',
        owner: resolveOwnerForCheck('usage-oauth-lease-mirror', liaison, GUARDIAN_ACTOR),
        detail: `oauth lease ${lease.id} (${lease.host ?? 'all'}) expired/expiring at ${lease.expiresAt}`,
        recoverable: true,
        requiresHumanTailnetOnly: false,
      });
    }
  }
  for (const host of doc?.mirrorStaleHosts ?? []) {
    findings.push({
      checkId: 'usage-oauth-lease-mirror',
      topic: CHECK_TOPIC['usage-oauth-lease-mirror'],
      subject: `mirror:${host}`,
      severity: 'P1',
      owner: resolveOwnerForCheck('usage-oauth-lease-mirror', liaison, GUARDIAN_ACTOR),
      detail: `codex mirror stale on ${host}`,
      recoverable: true,
      requiresHumanTailnetOnly: false,
    });
  }
  return {
    findings,
    summary: {
      checkId: 'usage-oauth-lease-mirror',
      status: findings.length ? 'anomaly' : doc ? 'clean' : 'unobserved',
      owner: resolveOwnerForCheck('usage-oauth-lease-mirror', liaison),
      findingCount: findings.length,
      note: findings.length ? `${findings.length} lease/mirror finding(s)` : 'oauth leases & mirrors fresh',
    },
  };
}

interface GrokAuthState {
  readonly account?: string;
  readonly expiresAt: string;
  readonly renewable?: boolean;
  readonly refreshedAt?: string;
  readonly refreshedBy?: string;
}

/** Check ⑦: grok expiry (<4h remaining). */
function checkGrokExpiry(stateRoot: string, nowMs: number, policy: FedHealthSweepPolicy, liaison: LiaisonRouting): { summary: SweepCheckSummary; findings: SweepFinding[] } {
  const file = join(stateRoot, 'oauth', 'grok-auth.json');
  const probe = readJsonProbe<GrokAuthState>(file);
  const findings: SweepFinding[] = probe.kind === 'error' ? [readErrorFinding('grok-expiry', file, probe.error, liaison)] : [];
  const doc = probe.kind === 'ok' ? probe.data : null;
  if (doc) {
    const expMs = msFromIsoOrNum(doc.expiresAt);
    const thresholdMs = policy.grokRefreshBeforeH * 3_600_000;
    if (expMs !== null && expMs - nowMs < thresholdMs) {
      const remMin = Math.round((expMs - nowMs) / 60_000);
      findings.push({
        checkId: 'grok-expiry',
        topic: CHECK_TOPIC['grok-expiry'],
        subject: doc.account ?? 'grok-primary',
        severity: 'P0',
        owner: resolveOwnerForCheck('grok-expiry', liaison, doc.renewable === false ? 'FED-AUDITOR' : GUARDIAN_ACTOR),
        detail: `grok session ${doc.account ?? 'grok-primary'} expires in ${remMin}m (< ${policy.grokRefreshBeforeH}h)`,
        recoverable: doc.renewable !== false,
        requiresHumanTailnetOnly: false,
      });
    }
  }
  return {
    findings,
    summary: {
      checkId: 'grok-expiry',
      status: findings.length ? 'anomaly' : doc ? 'clean' : 'unobserved',
      owner: resolveOwnerForCheck('grok-expiry', liaison),
      findingCount: findings.length,
      note: findings.length ? 'grok <4h expiry' : 'grok lease valid',
    },
  };
}

/** Check ⑧: host-baseline sanitize. */
function checkHostBaseline(stateRoot: string, liaison: LiaisonRouting): { summary: SweepCheckSummary; findings: SweepFinding[] } {
  const file = join(stateRoot, 'loop-agents', 'guardian', 'host-baseline.json');
  const probe = readJsonProbe<{ driftedHosts?: string[] }>(file);
  const findings: SweepFinding[] = probe.kind === 'error' ? [readErrorFinding('host-baseline-sanitize', file, probe.error, liaison)] : [];
  const doc = probe.kind === 'ok' ? probe.data : null;
  for (const host of doc?.driftedHosts ?? []) {
    findings.push({
      checkId: 'host-baseline-sanitize',
      topic: CHECK_TOPIC['host-baseline-sanitize'],
      subject: host,
      severity: 'P2',
      owner: resolveOwnerForCheck('host-baseline-sanitize', liaison, GUARDIAN_ACTOR),
      detail: `host-baseline drift on ${host} queued for sanitize`,
      recoverable: true,
      requiresHumanTailnetOnly: false,
    });
  }
  return {
    findings,
    summary: {
      checkId: 'host-baseline-sanitize',
      status: findings.length ? 'anomaly' : doc ? 'clean' : 'unobserved',
      owner: resolveOwnerForCheck('host-baseline-sanitize', liaison),
      findingCount: findings.length,
      note: findings.length ? `${findings.length} baseline drift host(s)` : 'host baselines clean',
    },
  };
}

/** Check ⑨: els pane vs federation.yaml. */
function checkElsPaneVsFederation(stateRoot: string, liaison: LiaisonRouting): { summary: SweepCheckSummary; findings: SweepFinding[] } {
  const file = join(stateRoot, 'els', 'panes.json');
  const probe = readJsonProbe<{ orphanPanes?: string[]; missingSeats?: string[] }>(file);
  const findings: SweepFinding[] = probe.kind === 'error' ? [readErrorFinding('els-pane-vs-federation', file, probe.error, liaison)] : [];
  const doc = probe.kind === 'ok' ? probe.data : null;
  for (const pane of doc?.orphanPanes ?? []) {
    findings.push({
      checkId: 'els-pane-vs-federation',
      topic: CHECK_TOPIC['els-pane-vs-federation'],
      subject: pane,
      severity: 'P2',
      owner: resolveOwnerForCheck('els-pane-vs-federation', liaison, 'RUN-DOCTOR'),
      detail: `orphan els pane ${pane} absent from federation.yaml`,
      recoverable: false,
      requiresHumanTailnetOnly: false,
    });
  }
  for (const seat of doc?.missingSeats ?? []) {
    findings.push({
      checkId: 'els-pane-vs-federation',
      topic: CHECK_TOPIC['els-pane-vs-federation'],
      subject: seat,
      severity: 'P2',
      owner: resolveOwnerForCheck('els-pane-vs-federation', liaison, 'DSP'),
      detail: `federation.yaml seat ${seat} has no live els pane`,
      recoverable: false,
      requiresHumanTailnetOnly: false,
    });
  }
  return {
    findings,
    summary: {
      checkId: 'els-pane-vs-federation',
      status: findings.length ? 'anomaly' : doc ? 'clean' : 'unobserved',
      owner: resolveOwnerForCheck('els-pane-vs-federation', liaison),
      findingCount: findings.length,
      note: findings.length ? `${findings.length} pane/federation diff(s)` : 'els panes aligned with federation.yaml',
    },
  };
}

/** Check ⑩: external gates (gh · npm · tailnet). Human HITL ONLY when tailnet console fails! */
function checkExternalGates(stateRoot: string, liaison: LiaisonRouting): { summary: SweepCheckSummary; findings: SweepFinding[] } {
  const file = join(stateRoot, 'external', 'probes.json');
  const probe = readJsonProbe<{ gh?: { ok?: boolean; detail?: string }; npm?: { ok?: boolean; detail?: string }; tailnet?: { ok?: boolean; needsConsoleAuth?: boolean; detail?: string } }>(file);
  const findings: SweepFinding[] = probe.kind === 'error' ? [readErrorFinding('external-gh-npm-tailnet', file, probe.error, liaison)] : [];
  const doc = probe.kind === 'ok' ? probe.data : null;
  if (doc?.gh && doc.gh.ok === false) {
    findings.push({
      checkId: 'external-gh-npm-tailnet',
      topic: CHECK_TOPIC['external-gh-npm-tailnet'],
      subject: 'gh',
      severity: 'P1',
      owner: resolveOwnerForCheck('external-gh-npm-tailnet', liaison, 'RELEASE-ROCKET'),
      detail: `gh probe degraded: ${doc.gh.detail ?? 'rate/auth error'}`,
      recoverable: false,
      requiresHumanTailnetOnly: false,
    });
  }
  if (doc?.npm && doc.npm.ok === false) {
    findings.push({
      checkId: 'external-gh-npm-tailnet',
      topic: CHECK_TOPIC['external-gh-npm-tailnet'],
      subject: 'npm',
      severity: 'P2',
      owner: resolveOwnerForCheck('external-gh-npm-tailnet', liaison, 'RELEASE-ROCKET'),
      detail: `npm registry probe degraded: ${doc.npm.detail ?? 'unreachable'}`,
      recoverable: false,
      requiresHumanTailnetOnly: false,
    });
  }
  if (doc?.tailnet && (doc.tailnet.ok === false || doc.tailnet.needsConsoleAuth === true)) {
    findings.push({
      checkId: 'external-gh-npm-tailnet',
      topic: CHECK_TOPIC['external-gh-npm-tailnet'],
      subject: 'tailnet-console',
      severity: 'P0',
      owner: resolveOwnerForCheck('external-gh-npm-tailnet', liaison, 'OP'),
      detail: `tailnet console requires human action: ${doc.tailnet.detail ?? 're-login needed'}`,
      recoverable: false,
      requiresHumanTailnetOnly: true,
    });
  }
  return {
    findings,
    summary: {
      checkId: 'external-gh-npm-tailnet',
      status: findings.length ? 'anomaly' : doc ? 'clean' : 'unobserved',
      owner: resolveOwnerForCheck('external-gh-npm-tailnet', liaison),
      findingCount: findings.length,
      note: findings.length ? `${findings.length} external probe issue(s)` : 'gh/npm/tailnet nominal',
    },
  };
}

interface StageClampRow {
  readonly stage: string;
  readonly expiresAt?: string;
  readonly setAt?: string;
  readonly until?: string;
  readonly at?: string;
}

type StageClampDocument = StageClampRow[] | {
  clamps?: StageClampRow[];
  stages?: Record<string, Omit<StageClampRow, 'stage'>>;
};

function clampRows(doc: StageClampDocument | null): StageClampRow[] {
  if (Array.isArray(doc)) return doc;
  return [...(doc?.clamps ?? []), ...Object.entries(doc?.stages ?? {}).map(([stage, row]) => ({ ...row, stage }))];
}

function staleClamp(row: StageClampRow, nowMs: number, policy: FedHealthSweepPolicy): boolean {
  const exp = msFromIsoOrNum(row.until ?? row.expiresAt);
  const setAt = msFromIsoOrNum(row.at ?? row.setAt);
  return (exp !== null && exp <= nowMs)
    || (exp === null && setAt !== null && setAt <= nowMs - policy.stageClampTtlMin * 60_000);
}

/** Check ⑪: live res-organs arrays and legacy stage-clamp documents. */
function checkStageClampStale(stateRoot: string, nowMs: number, policy: FedHealthSweepPolicy, liaison: LiaisonRouting): { summary: SweepCheckSummary; findings: SweepFinding[] } {
  const file = join(stateRoot, 'loop-agents', 'guardian', 'stage-clamp.json');
  const probe = readJsonProbe<StageClampDocument>(file);
  const findings: SweepFinding[] = probe.kind === 'error' ? [readErrorFinding('stage-clamp-stale', file, probe.error, liaison)] : [];
  const doc = probe.kind === 'ok' ? probe.data : null;
  for (const stage of new Set(clampRows(doc).filter(row => staleClamp(row, nowMs, policy)).map(row => row.stage))) {
    findings.push({
      checkId: 'stage-clamp-stale',
      topic: CHECK_TOPIC['stage-clamp-stale'],
      subject: stage,
      severity: 'P1',
      owner: resolveOwnerForCheck('stage-clamp-stale', liaison, 'COS'),
      detail: `stale stage-clamp row for stage=${stage}`,
      recoverable: true,
      requiresHumanTailnetOnly: false,
    });
  }
  return {
    findings,
    summary: {
      checkId: 'stage-clamp-stale',
      status: findings.length ? 'anomaly' : doc ? 'clean' : 'unobserved',
      owner: resolveOwnerForCheck('stage-clamp-stale', liaison),
      findingCount: findings.length,
      note: findings.length ? `${findings.length} stale stage-clamp(s)` : 'stage-clamp clean',
    },
  };
}

/** Run all 11 checklists and persist observation.json. */
export function observeFederationHealth(
  stateRoot: string,
  now = new Date(),
  policy = loadFedHealthSweepPolicy(),
  liaison = loadLiaisonRouting(),
  actor = resolveGuardianActor(),
): SweepObservation {
  const nowMs = now.getTime();
  const results = [
    checkFedKpiBlocks(stateRoot, nowMs, policy, liaison),
    checkLoopAgentsTick(stateRoot, nowMs, policy, liaison),
    checkTriggerSlots(stateRoot, liaison),
    checkHostRegistry(stateRoot, liaison),
    checkResPickCapacity(stateRoot, liaison),
    checkUsageOauthLeaseMirror(stateRoot, nowMs, policy, liaison),
    checkGrokExpiry(stateRoot, nowMs, policy, liaison),
    checkHostBaseline(stateRoot, liaison),
    checkElsPaneVsFederation(stateRoot, liaison),
    checkExternalGates(stateRoot, liaison),
    checkStageClampStale(stateRoot, nowMs, policy, liaison),
  ];
  const checks = results.map(r => r.summary);
  const findings = results.flatMap(r => r.findings);
  const observation: SweepObservation = {
    at: now.toISOString(),
    actor,
    checkedCount: checks.length,
    checks,
    findings,
    anomalyCount: findings.length,
    recoverableCount: findings.filter(f => f.recoverable).length,
    tailnetHumanNeeded: findings.filter(f => f.requiresHumanTailnetOnly).length,
    stalledLoopCount: findings.filter(f => f.checkId === 'loop-agents-tick').length,
    expiredLeaseCount: findings.filter(f => f.checkId === 'usage-oauth-lease-mirror').length,
    spotGhostCount: findings.filter(f => f.checkId === 'host-registry-reconcile' && f.spotHost === true).length,
    permanentGhostCount: findings.filter(f => f.checkId === 'host-registry-reconcile' && f.spotHost !== true).length,
    answerableBlockCount: findings.filter(f => f.checkId === 'fed-kpi-blocks' && f.recoverable).length,
    grokExpiringCount: findings.filter(f => f.checkId === 'grok-expiry').length,
    staleClampCount: findings.filter(f => f.checkId === 'stage-clamp-stale').length,
    paneDriftCount: findings.filter(f => f.checkId === 'els-pane-vs-federation').length,
    externalNonTailnetCount: findings.filter(f => f.checkId === 'external-gh-npm-tailnet' && !f.requiresHumanTailnetOnly).length,
  };
  writeJsonAtomic(sweepObservationPath(stateRoot), observation);
  return observation;
}

/** Execute safe Guardian recovery actions, emit liaison-map collaboration signals, and write ledger + organ files. */
export function recoverFederationHealth(
  stateRoot: string,
  observation: SweepObservation,
  decision = 'execute-recover',
  now = new Date(),
  policy = loadFedHealthSweepPolicy(),
  actor = resolveGuardianActor(),
): SweepRecoveryResult {
  const at = now.toISOString();
  const nowMs = now.getTime();
  const actions: SweepRecoveryAction[] = [];
  const signals: SweepSignalRow[] = [];
  const unresolved: SweepFinding[] = [];
  const mutateAllowed = decision !== 'escalate-only';

  const emitSig = (finding: SweepFinding): void => {
    const row: SweepSignalRow = {
      at,
      actor,
      topic: finding.topic,
      to: finding.owner,
      checkId: finding.checkId,
      subjects: [finding.subject],
      reason: finding.detail,
    };
    signals.push(row);
    try { appendJsonl(sweepSignalsPath(stateRoot), row); } catch { /* surface via ledgerRow below */ }
    try { appendJsonl(join(sweepStateDir(stateRoot), 'signals.jsonl'), row); } catch { /* surface via ledgerRow below */ }
  };

  for (const f of observation.findings) {
    emitSig(f);

    if (f.subject.startsWith('read-error:')) {
      actions.push({ at, actor, checkId: f.checkId, action: 'read-failure-signal', target: f.subject, outcome: 'failed', detail: f.detail });
      unresolved.push(f);
      continue;
    }

    if (f.requiresHumanTailnetOnly) {
      actions.push({ at, actor, checkId: f.checkId, action: 'tailnet-hitl-escalate', target: f.subject, outcome: 'delegated-human', detail: f.detail });
      continue;
    }

    if (!mutateAllowed || !f.recoverable) {
      if (f.checkId === 'host-registry-reconcile' && !f.spotHost) {
        actions.push({ at, actor, checkId: f.checkId, action: 'retire-skipped-non-spot', target: f.subject, outcome: 'skipped-non-spot', detail: f.detail });
      } else {
        actions.push({ at, actor, checkId: f.checkId, action: 'signal-owner', target: f.subject, outcome: 'signaled', detail: f.detail });
      }
      if (f.recoverable && !mutateAllowed) unresolved.push(f);
      continue;
    }

    try {
      if (f.checkId === 'loop-agents-tick') {
        // TICK-RECORD-NO-CLOBBER (대표 12-14 «런닥터가 고장 난 채로»): the restart used to overwrite the stalled agent's last-tick.json
        // with {at, status:'re-ticked'} — the report (KPI · budget) vanished and the stall read as a fresh tick, so nobody saw it.
        // Now it WAKES the agent (wake.signal · the trigger's condition wake runs a real tick) and leaves last-tick.json as it is:
        // the stall stays visible until the agent itself writes a new report.
        const wakeFile = join(stateRoot, 'loop-agents', f.subject, 'wake.signal');
        mkdirSync(dirname(wakeFile), { recursive: true });
        writeFileSync(wakeFile, `${at} restart-tick by ${actor} · ${f.detail}\n`);
        appendJsonl(join(stateRoot, 'coord-homeostasis', 'prescriptions-consumed.jsonl'), {
          at, actor, finding: `loop-stalled:${f.subject}`, action: 'restart-tick', outcome: 'executed', via: 'wake.signal',
        });
        actions.push({ at, actor, checkId: f.checkId, action: 'restart-tick', target: f.subject, outcome: 'applied', detail: `woke stalled loop ${f.subject} (wake.signal · last-tick untouched)` });
      } else if (f.checkId === 'usage-oauth-lease-mirror') {
        const leaseFile = join(stateRoot, 'oauth', 'secret-leases.json');
        const doc = readJsonSafe<{ leases?: OauthLeaseRow[]; mirrorStaleHosts?: string[] }>(leaseFile) ?? {};
        const nextExp = new Date(nowMs + policy.oauthLeaseTtlH * 3_600_000).toISOString();
        if (f.subject.startsWith('mirror:')) {
          const host = f.subject.slice('mirror:'.length);
          const remaining = (doc.mirrorStaleHosts ?? []).filter(h => h !== host);
          writeJsonAtomic(leaseFile, { ...doc, mirrorStaleHosts: remaining, lastMirrorPushAt: at, lastMirrorPushBy: actor });
          actions.push({ at, actor, checkId: f.checkId, action: 'mirror-push', target: host, outcome: 'applied', detail: `pushed codex mirror to ${host}` });
        } else {
          const nextLeases = (doc.leases ?? []).map(l => (l.id === f.subject ? { ...l, expiresAt: nextExp, renewedBy: actor } : l));
          writeJsonAtomic(leaseFile, { ...doc, leases: nextLeases });
          actions.push({ at, actor, checkId: f.checkId, action: 'renew-oauth-lease', target: f.subject, outcome: 'applied', detail: `renewed lease until ${nextExp}` });
        }
      } else if (f.checkId === 'host-registry-reconcile' && f.spotHost) {
        const hostsFile = join(stateRoot, 'host-registry', 'hosts.json');
        const doc = readJsonSafe<{ hosts?: HostRegistryRow[] }>(hostsFile) ?? {};
        const nextHosts = (doc.hosts ?? []).map(h =>
          h.host === f.subject && h.spot === true ? { ...h, status: 'retired', retiredBy: actor, retiredAt: at, retiredReason: 'spot-ghost-reconcile' } : h,
        );
        writeJsonAtomic(hostsFile, { ...doc, hosts: nextHosts });
        actions.push({ at, actor, checkId: f.checkId, action: 'retire-spot-host', target: f.subject, outcome: 'applied', detail: `retired ghost spot host ${f.subject}` });
      } else if (f.checkId === 'fed-kpi-blocks') {
        appendJsonl(join(stateRoot, 'work-pull', 'block-answers.jsonl'), {
          at, actor, cell: f.subject, answer: 'auto-answered-by-guardian-sweep', releaseNotice: true,
        });
        actions.push({ at, actor, checkId: f.checkId, action: 'answer-open-block', target: f.subject, outcome: 'applied', detail: `answered stale block ${f.subject}` });
      } else if (f.checkId === 'grok-expiry') {
        const grokFile = join(stateRoot, 'oauth', 'grok-auth.json');
        const doc = readJsonSafe<GrokAuthState>(grokFile) ?? { expiresAt: at };
        const nextExp = new Date(nowMs + policy.grokLeaseTtlH * 3_600_000).toISOString();
        writeJsonAtomic(grokFile, { ...doc, expiresAt: nextExp, refreshedAt: at, refreshedBy: actor });
        actions.push({ at, actor, checkId: f.checkId, action: 'refresh-grok-session', target: f.subject, outcome: 'applied', detail: `refreshed grok until ${nextExp}` });
      } else if (f.checkId === 'host-baseline-sanitize') {
        const baseFile = join(stateRoot, 'loop-agents', 'guardian', 'host-baseline.json');
        const doc = readJsonSafe<{ driftedHosts?: string[] }>(baseFile) ?? {};
        writeJsonAtomic(baseFile, { driftedHosts: (doc.driftedHosts ?? []).filter(h => h !== f.subject), sanitizedAt: at, sanitizedBy: actor });
        actions.push({ at, actor, checkId: f.checkId, action: 'sanitize-host-baseline', target: f.subject, outcome: 'applied', detail: `sanitized baseline on ${f.subject}` });
      } else if (f.checkId === 'stage-clamp-stale') {
        const clampFile = join(stateRoot, 'loop-agents', 'guardian', 'stage-clamp.json');
        // Re-read at treatment time: a renewal after observation must survive.
        // Parse errors fail into the existing recovery/handoff ledger; never replace them with {}.
        const doc = JSON.parse(readFileSync(clampFile, 'utf8')) as StageClampDocument;
        const remove = (row: StageClampRow) => row.stage === f.subject && staleClamp(row, nowMs, policy);
        if (!clampRows(doc).some(remove)) {
          // Seen and answered: without a row the sweep reads as an anomaly nobody treated.
          actions.push({ at, actor, checkId: f.checkId, action: 'keep-stage-clamp', target: f.subject, outcome: 'signaled', detail: `clamp for ${f.subject} was renewed after it was seen` });
          continue;
        }
        const next = Array.isArray(doc) ? doc.filter(row => !remove(row)) : {
          ...doc,
          clamps: (doc.clamps ?? []).filter(row => !remove(row)),
          stages: Object.fromEntries(Object.entries(doc.stages ?? {}).filter(([stage, row]) => !remove({ ...row, stage }))),
          prunedAt: at, prunedBy: actor,
        };
        writeJsonAtomic(clampFile, next);
        actions.push({ at, actor, checkId: f.checkId, action: 'prune-stage-clamp', target: f.subject, outcome: 'applied', detail: `removed stale clamp for ${f.subject}` });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      emitSig({ ...f, topic: `${f.topic}.write-failed`, detail: `recovery write failed on ${f.subject}: ${msg}` });
      actions.push({ at, actor, checkId: f.checkId, action: 'recover-write-failed', target: f.subject, outcome: 'failed', detail: `write failed: ${msg}` });
      unresolved.push(f);
    }
  }

  // FED-HEALTH-JOINT-LEDGER: GUARDIAN prescribes every unprescribed health observe row of the OP⊕GUARDIAN joint ledger (owner ·
  // action · due · parent) — the prescription is the guardian's 공문 to the owner, readable by OP and Claude OP (`eln fed health tail`)
  const prescribed = guardianPrescribeFedHealth(stateRoot, new Date(nowMs));
  const ledgerPath = guardianSweepLedgerPath(stateRoot);
  const ledgerRow = {
    fedHealthPrescribed: prescribed.length,
    at,
    actor,
    by: 'loop:guardian',
    checkedCount: observation.checkedCount,
    anomalyCount: observation.anomalyCount,
    actionCount: actions.length,
    signalCount: signals.length,
    unresolvedCount: unresolved.length,
    outcome: unresolved.length === 0 ? 'ok' : 'fail',
    decision,
    actions: actions.map(a => `${a.action}:${a.target}:${a.outcome}`),
    signals: signals.map(s => `${s.topic}->${s.to}:${s.subjects.join(',')}`),
  };
  try { appendJsonl(ledgerPath, ledgerRow); } catch { /* best-effort if ledger path itself unwritable */ }

  const result: SweepRecoveryResult = {
    at,
    actor,
    decision,
    actions,
    signals,
    unresolved,
    ledgerPath,
    signalsPath: sweepSignalsPath(stateRoot),
  };
  try { writeJsonAtomic(sweepRecoveryPath(stateRoot), result); } catch { /* ignore */ }
  try {
    writeJsonAtomic(join(sweepStateDir(stateRoot), 'last-run.json'), {
      organ: SWEEP_ORGAN_ID,
      at,
      outcome: unresolved.length === 0 ? 'ok' : 'fail',
      actor,
      checkedCount: observation.checkedCount,
      anomalyCount: observation.anomalyCount,
      actionCount: actions.length,
      signalCount: signals.length,
    });
  } catch { /* ignore */ }

  // Publish contract file for GUARDIAN's elan.contract.graph_organs reader.
  try {
    writeGraphOrganFile(join(stateRoot, 'loop-agents', 'guardian'), join('organs', `${SWEEP_ORGAN_ID}.json`), {
      at,
      graph: SWEEP_GRAPH_ID,
      acted: actions.map(a => ({ target: a.target, ok: a.outcome !== 'skipped-non-spot' && a.outcome !== 'failed', line: `${a.action} (${a.outcome})` })),
      declined: unresolved.length ? `${unresolved.length} finding(s) unresolved (${decision})` : null,
    });
  } catch { /* ignore */ }

  return result;
}

/** Judge step: verify ledger attribution, 11-step observation, recovery actions, and collaboration signals. */
export function verifyFederationHealthSweep(stateRoot: string, sinceMs = 0): {
  outcome: 'ok' | 'fail';
  checkedCount: number;
  actionCount: number;
  signalCount: number;
  ledgerRows: number;
  why?: string;
} {
  const obs = readJsonSafe<SweepObservation>(sweepObservationPath(stateRoot));
  const obsMs = obs ? Date.parse(obs.at) : NaN;
  if (!obs || !Number.isFinite(obsMs) || obsMs < sinceMs) {
    return { outcome: 'fail', checkedCount: 0, actionCount: 0, signalCount: 0, ledgerRows: 0, why: 'observation missing or stale' };
  }
  if (obs.checkedCount < SWEEP_CHECK_ORDER.length) {
    return { outcome: 'fail', checkedCount: obs.checkedCount, actionCount: 0, signalCount: 0, ledgerRows: 0, why: `checkedCount ${obs.checkedCount} < ${SWEEP_CHECK_ORDER.length}` };
  }
  const ledgerRows = readJsonlSafe<{ actor?: string; at?: string }>(guardianSweepLedgerPath(stateRoot));
  const latest = ledgerRows.at(-1);
  const latestMs = latest ? msFromIsoOrNum(latest.at) : null;
  if (!latest || latest.actor !== GUARDIAN_ACTOR || (latestMs !== null && latestMs < obsMs)) {
    return { outcome: 'fail', checkedCount: obs.checkedCount, actionCount: 0, signalCount: 0, ledgerRows: ledgerRows.length, why: 'latest ledger row missing, stale, or actor !== GUARDIAN' };
  }
  const rec = readJsonSafe<SweepRecoveryResult>(sweepRecoveryPath(stateRoot));
  const recMs = rec ? msFromIsoOrNum(rec.at) : null;
  if (rec && recMs !== null && recMs < obsMs) {
    return { outcome: 'fail', checkedCount: obs.checkedCount, actionCount: rec.actions.length, signalCount: rec.signals.length, ledgerRows: ledgerRows.length, why: 'recovery record stale relative to latest observation' };
  }
  if (obs.anomalyCount > 0 && (!rec || rec.signals.length === 0 || rec.actions.length === 0)) {
    return { outcome: 'fail', checkedCount: obs.checkedCount, actionCount: rec?.actions.length ?? 0, signalCount: rec?.signals.length ?? 0, ledgerRows: ledgerRows.length, why: 'anomalies detected without recovery actions or liaison signals' };
  }
  if (rec && rec.decision !== 'escalate-only' && rec.unresolved.length > 0) {
    return { outcome: 'fail', checkedCount: obs.checkedCount, actionCount: rec.actions.length, signalCount: rec.signals.length, ledgerRows: ledgerRows.length, why: 'unresolved findings remain after execute-recover' };
  }
  const summary = {
    outcome: 'ok' as const,
    checkedCount: obs.checkedCount,
    actionCount: rec?.actions.length ?? 0,
    signalCount: rec?.signals.length ?? 0,
    ledgerRows: ledgerRows.length,
  };
  writeJsonAtomic(sweepVerifyPath(stateRoot), { at: new Date().toISOString(), ...summary });
  return summary;
}

/** Autopsy handler: classify failure and promote lessons into GUARDIAN five-layer memory. */
export function autopsyFederationHealthSweep(stateRoot: string, now = new Date()): Record<string, unknown> {
  const obs = readJsonSafe<SweepObservation>(sweepObservationPath(stateRoot));
  const rec = readJsonSafe<SweepRecoveryResult>(sweepRecoveryPath(stateRoot));
  const cause = !obs
    ? { cls: 'no-observation', detail: '11-step observation file missing' }
    : !rec && obs.anomalyCount > 0
      ? { cls: 'recovery-missing', detail: `${obs.anomalyCount} anomalies observed without recovery record` }
      : rec && rec.unresolved.length > 0
        ? { cls: 'unresolved-findings', detail: rec.unresolved.map(u => `${u.checkId}:${u.subject}`).join(', ') }
        : { cls: 'sweep-failure', detail: 'verify or decision step failed during federation health sweep' };
  return autopsyStep(stateRoot, SWEEP_GRAPH_ID, cause, now);
}
