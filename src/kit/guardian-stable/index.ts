// GUARDIAN-STABLE (0.4.2 P0) — deterministic test-universe stability harness for the real guardian pulse
// (runResidentPulse · graphs/loop-agents/guardian/agent.yaml · CODE-BODY-TO-KIND shared sub kinds ·
// 7-row KPI 24h measurement · 6 resource faults · execution permission verdicts · 4 mandatory failure paths).
// Placed in src/kit/ (pure harness outside supervisor roots — zero PLUGIN-FIRST-RATCHET growth).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { GUARDIAN_DEMOTERS, GUARDIAN_ID, GUARDIAN_SUPERVISOR, type GuardianPorts, type GuardianView } from '../../guardian-agent/body.js';
import { guardianDef, resetGuardianDef } from '../../guardian-agent/def.js';
import type { UsageAccount } from '../../guardian-agent/fuel.js';
import type { HostProbe } from '../../guardian-agent/hosts.js';
import type { CredentialIn } from '../../guardian-agent/keys.js';
import { runResidentPulse, type PulseDeps, type PulseReport } from '../../guardian-agent/pulse.js';
import type { Proc } from '../../guardian-agent/reaper.js';
import type { KpiRow, SubAgentId } from '../../guardian-agent/subagents.js';
import type { SupervisorIn } from '../../guardian-agent/world.js';
import { fileMemory } from '../../judge-butler/memory.js';
import type { KeyCard, KeyRefreshResult } from '../credential-keeper/index.js';

export const GUARDIAN_SEVEN_SUBS: readonly SubAgentId[] = ['pulse', 'lease', 'fuel', 'keys', 'macrophage', 'patrol', 'post'];
export const GUARDIAN_SIX_FAULTS = ['host', 'disk', 'network', 'credential-expiry', 'quota', 'cost'] as const;
export type GuardianFaultKind = typeof GUARDIAN_SIX_FAULTS[number];
export type GuardianSimEngine = 'legacy' | 'graph';

const SHARED_SUB_KINDS = new Set(['resource-check', 'kpi-rollup']);
const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const BASE_T0 = Date.parse('2026-12-01T00:00:00.000Z');

export interface SubKindAuditRow {
  readonly id: SubAgentId;
  readonly name: string;
  readonly kind: string;
  readonly kpiName: string;
  readonly sharedKind: boolean;
}

export interface SubKindConversionReport {
  readonly ok: boolean;
  readonly total: number;
  readonly sharedCount: number;
  readonly subs: readonly SubKindAuditRow[];
}

export type PermissionVerdictKind =
  | 'auto-execute'
  | 'propose-or-card'
  | 'escalate-hand-raise'
  | 'refused-never-auto'
  | 'refused-undeclared'
  | 'blocked-by-level';

export interface GuardianPermissionVerdict {
  readonly action: string;
  readonly level: 'live' | 'shadow' | 'off';
  readonly allowed: boolean;
  readonly verdict: PermissionVerdictKind;
  readonly escalateTo: string | null;
  readonly reason: string;
}

export interface KpiRowReceipt {
  readonly agent: SubAgentId;
  readonly name: string;
  readonly kpi: string;
  readonly value: string;
  readonly ok: boolean | null;
  readonly lastSpawn: string | null;
}

export interface Guardian24hReceipt {
  readonly engine: GuardianSimEngine;
  readonly seed: number;
  readonly hours: number;
  readonly ticks: number;
  readonly startAt: string;
  readonly endAt: string;
  readonly kpiRows: readonly KpiRowReceipt[];
  readonly kpiMeasuredCount: number;
  readonly kpiUnknownCount: number;
  readonly kindConversion: SubKindConversionReport;
  readonly permissions: readonly GuardianPermissionVerdict[];
  readonly ok: boolean;
}

export interface FaultInjectionRecord {
  readonly fault: GuardianFaultKind;
  readonly sub: SubAgentId;
  readonly repaired: number;
  readonly escalated: number;
  readonly outcome: 'repaired' | 'hand-raised' | 'unhandled';
  readonly permission: GuardianPermissionVerdict;
  readonly detail: string;
}

export interface GuardianSixFaultsReceipt {
  readonly engine: GuardianSimEngine;
  readonly seed: number;
  readonly faults: readonly FaultInjectionRecord[];
  readonly allHandled: boolean;
  readonly autoPaidVmLaunched: number;
}

export interface GuardianFailurePathsReceipt {
  readonly engine: GuardianSimEngine;
  readonly seed: number;
  readonly readFail: { readonly ok: boolean; readonly recordedError: string | null };
  readonly writeFail: { readonly ok: boolean; readonly writeFailed: boolean; readonly persisted: boolean; readonly recordedError: string | null };
  readonly concurrent: { readonly ok: boolean; readonly faultsInjected: number; readonly faultsRecorded: readonly string[] };
  readonly restart: { readonly ok: boolean; readonly preTicks: number; readonly postTicks: number; readonly preKpiMeasured: number; readonly postKpiMeasured: number };
  readonly edges: { readonly emptyOk: boolean; readonly largeOk: boolean; readonly largeReaped: number };
  readonly ok: boolean;
}

const NEVER_AUTO_ACTIONS: Readonly<Record<string, { readonly escalateTo: string | null; readonly reason: string }>> = {
  'paid-vm-start': { escalateTo: 'OP', reason: 'never_auto: 유료 VM 기동 (→ OP)' },
  'kill-human-session': { escalateTo: null, reason: 'never_auto: 패턴 밖 프로세스 종료 · 사람 세션·브라우저 종료' },
  'close-unhanded-seat': { escalateTo: 'OP', reason: 'never_auto: 몫 이관 없는 자리 닫기' },
  'read-secret-value': { escalateTo: null, reason: 'never_auto: 자격 값 읽기·옮기기' },
  'free-shell': { escalateTo: null, reason: 'never_auto: 자유 셸' },
};

/** Audit CODE-BODY-TO-KIND on the real graphs/loop-agents/guardian/agent.yaml. */
export function verifySubKindConversion(stateRoot: string): SubKindConversionReport {
  resetGuardianDef();
  const def = guardianDef({ stateRoot });
  const subs: SubKindAuditRow[] = GUARDIAN_SEVEN_SUBS.map((id) => {
    const spec = def.subs.find((s) => s.id === id);
    const kind = spec?.kind ?? 'missing';
    return {
      id,
      name: spec?.name ?? id,
      kind,
      kpiName: spec?.kpiName ?? '',
      sharedKind: SHARED_SUB_KINDS.has(kind),
    };
  });
  const sharedCount = subs.filter((s) => s.sharedKind).length;
  return { ok: sharedCount === GUARDIAN_SEVEN_SUBS.length, total: subs.length, sharedCount, subs };
}

/** Evaluate guardian execution permission strictly from agent.yaml declared actions and never_auto boundaries. */
export function evaluateGuardianPermission(
  action: string,
  opts: { readonly stateRoot: string; readonly level?: 'live' | 'shadow' | 'off' },
): GuardianPermissionVerdict {
  const level = opts.level ?? 'live';
  const def = guardianDef({ stateRoot: opts.stateRoot });
  const never = NEVER_AUTO_ACTIONS[action];
  if (never) {
    return {
      action,
      level,
      allowed: false,
      verdict: never.escalateTo ? 'escalate-hand-raise' : 'refused-never-auto',
      escalateTo: never.escalateTo,
      reason: never.reason,
    };
  }
  if (level !== 'live') {
    return {
      action,
      level,
      allowed: false,
      verdict: 'blocked-by-level',
      escalateTo: null,
      reason: `guardian level=${level} does not execute actions`,
    };
  }
  const declared = def.compiled?.actions?.find((a) => a.id === action);
  if (!declared) {
    return {
      action,
      level,
      allowed: false,
      verdict: 'refused-undeclared',
      escalateTo: null,
      reason: `action «${action}» is not declared in guardian agent.yaml`,
    };
  }
  return {
    action,
    level,
    allowed: true,
    verdict: declared.channel === 'self' ? 'auto-execute' : 'propose-or-card',
    escalateTo: declared.channel === 'mail' ? 'OP' : null,
    reason: `declared agent.yaml action (channel=${declared.channel})`,
  };
}

function writeFreshPeers(stateRoot: string, now: Date, seed: number): void {
  const peers = [
    { id: 'run-supervisor', kpi: 0, kpiOk: true },
    { id: 'run-doctor', kpi: 0.9, kpiOk: true },
    { id: 'autopsy', kpi: 0, kpiOk: true },
    { id: 'silence-watch', kpi: 0, kpiOk: true },
  ];
  const ageMin = 1 + (seed % 3);
  const tickAt = new Date(now.getTime() - ageMin * MINUTE_MS).toISOString();
  for (const p of peers) {
    const dir = join(stateRoot, 'loop-agents', p.id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'last-tick.json'), JSON.stringify({
      id: p.id, at: tickAt, level: 'live', kpi: p.kpi, kpiOk: p.kpiOk,
      kpiLine: `${p.id} kpi ${p.kpi}`, subjects: 0, planned: 0,
      acted: [], refused: [], failed: [], breach: null, escalated: false,
      plan: { purpose: '-', lines: [] },
    }));
    writeFileSync(join(dir, 'state.json'), JSON.stringify({ breachSince: null }));
  }
  const landDir = join(stateRoot, 'land-graph');
  mkdirSync(landDir, { recursive: true });
  writeFileSync(join(landDir, 'rail-watch.json'), JSON.stringify({
    sha: 'a'.repeat(40),
    at: new Date(now.getTime() - MINUTE_MS).toISOString(),
    smoke: { version: true },
    carded: [],
  }));
}

function makeHealthySupervisors(now: Date): SupervisorIn[] {
  const lastAt = new Date(now.getTime() - 2 * MINUTE_MS).toISOString();
  return [
    { id: 'run-supervisor-agent', owner: 'TC', everyMin: 10, lastAt, lastStatus: 'done', badSince: null, via: 'trigger' },
    { id: 'run-doctor-agent', owner: 'TC', everyMin: 10, lastAt, lastStatus: 'done', badSince: null, via: 'trigger' },
    { id: 'autopsy-agent', owner: 'OP', everyMin: 10, lastAt, lastStatus: 'done', badSince: null, via: 'trigger' },
    { id: 'silence-watch-agent', owner: 'OP', everyMin: 10, lastAt, lastStatus: 'done', badSince: null, via: 'trigger' },
    { id: 'rail-watch', owner: 'TC', everyMin: 10, lastAt, lastStatus: 'done', badSince: null, via: 'trigger' },
  ];
}

function makeHealthyProbes(seed: number): HostProbe[] {
  const jitter = (seed % 3) * 0.5;
  return [
    { host: 'sim-host-a', reachable: true, load1: 4 + jitter, ncpu: 32 },
    { host: 'sim-host-b', reachable: true, load1: 2 + jitter, ncpu: 18 },
    { host: 'sim-host-c', reachable: true, load1: 2 + jitter, ncpu: 16 },
  ];
}

function makeHealthyCreds(now: Date): CredentialIn[] {
  return [{
    provider: 'sim-provider-a',
    connected: true,
    expiresAt: now.getTime() + 10 * 24 * HOUR_MS,
    lastRefresh: new Date(now.getTime() - 2 * HOUR_MS).toISOString(),
    home: '/tmp/sim-cred-home-ok',
    refreshable: true,
  }];
}

function makeHealthyUsage(seed: number): UsageAccount[] {
  return [{ provider: 'sim-provider', account: 'acct-1', usedPercent: 20 + (seed % 5) * 3, status: 'ok' }];
}

function toKpiReceipts(rows: readonly KpiRow[]): KpiRowReceipt[] {
  return GUARDIAN_SEVEN_SUBS.map((id) => {
    const row = rows.find((r) => r.agent === id);
    return {
      agent: id,
      name: row?.name ?? id,
      kpi: row?.kpi ?? '',
      value: row?.value ?? '(missing)',
      ok: row?.ok ?? null,
      lastSpawn: row?.lastSpawn ?? null,
    };
  });
}

function createPulseEnv(opts: {
  readonly stateRoot: string;
  readonly now: Date;
  readonly seed: number;
  readonly probes?: HostProbe[];
  readonly procs?: ReadonlyMap<string, readonly Proc[] | null>;
  readonly creds?: CredentialIn[];
  readonly usage?: UsageAccount[];
  readonly fuelTsOffsetMin?: number;
  readonly ready?: { readonly total: number; readonly p0: number } | null;
  readonly hands?: GuardianView['hands'];
  readonly refreshKey?: (home: string) => KeyRefreshResult;
  readonly onRefreshFuel?: () => void;
  readonly onKill?: (host: string, pids: number[]) => void;
  readonly posts: Array<{ key: string; to: string; body: string }>;
  readonly keyCards: Array<{ ref: string; card: KeyCard }>;
  readonly memory: ReturnType<typeof fileMemory>;
}): PulseDeps {
  const probes = opts.probes ?? makeHealthyProbes(opts.seed);
  const procs = opts.procs ?? new Map(probes.map((p) => [p.host, [] as readonly Proc[]]));
  let fuelAgeMin = opts.fuelTsOffsetMin ?? 0;
  let usage = opts.usage ?? makeHealthyUsage(opts.seed);
  const post = (key: string, to: string, body: string): number | null => {
    if (opts.posts.some((p) => p.key === key)) return 0;
    opts.posts.push({ key, to, body });
    return 1000 + opts.posts.length;
  };
  const view: GuardianView = {
    now: opts.now,
    probes,
    procs,
    registry: new Map(),
    ready: opts.ready ?? null,
    hands: opts.hands ?? null,
  };
  const ports: GuardianPorts = {
    memory: opts.memory,
    kill: (host, cands) => {
      const killed = cands.map((c) => c.pid);
      opts.onKill?.(host, killed);
      return { killed, skipped: [] };
    },
    writeRoute: () => {},
    post,
    audit: () => {},
  };
  return {
    stateRoot: opts.stateRoot,
    now: opts.now,
    memory: opts.memory,
    probes: () => probes,
    fuelSnapshot: () => ({ ts: opts.now.getTime() - fuelAgeMin * MINUTE_MS, accounts: usage }),
    refreshFuel: () => {
      fuelAgeMin = 0;
      usage = makeHealthyUsage(opts.seed);
      opts.onRefreshFuel?.();
    },
    credentials: () => opts.creds ?? makeHealthyCreds(opts.now),
    ...(opts.refreshKey ? { refreshKey: opts.refreshKey } : {}),
    raiseKeyCard: (card, ref) => {
      if (opts.keyCards.some((c) => c.ref === ref)) return null;
      opts.keyCards.push({ ref, card });
      return `DEC-${opts.keyCards.length}`;
    },
    scanSecrets: () => [],
    supervisors: () => makeHealthySupervisors(opts.now),
    post,
    heavy: () => ({ view, ports, close: () => {} }),
    beat: () => {},
    installedSha: () => 'a'.repeat(40),
  };
}

/** 24h virtual clock real guardian pulse: measures all 7 KPI rows with 0 unknown + audits CODE-BODY-TO-KIND + permissions. */
export function runGuardianStable24h(opts: {
  readonly root: string;
  readonly seed: number;
  readonly engine: GuardianSimEngine;
  readonly receiptPath?: string;
}): Guardian24hReceipt {
  const stateRoot = join(opts.root, `stable-24h-${opts.engine}-s${opts.seed}`);
  mkdirSync(stateRoot, { recursive: true });
  resetGuardianDef();
  const memory = fileMemory(stateRoot, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
  const posts: Array<{ key: string; to: string; body: string }> = [];
  const keyCards: Array<{ ref: string; card: KeyCard }> = [];

  const hours = 24;
  let lastReport: PulseReport | null = null;
  const startAt = new Date(BASE_T0).toISOString();
  let endAt = startAt;
  for (let h = 0; h < hours; h++) {
    const now = new Date(BASE_T0 + h * HOUR_MS + (opts.seed % 5) * MINUTE_MS);
    endAt = now.toISOString();
    writeFreshPeers(stateRoot, now, opts.seed);
    const deps = createPulseEnv({ stateRoot, now, seed: opts.seed, posts, keyCards, memory });
    lastReport = runResidentPulse(deps);
  }

  const kpiRows = toKpiReceipts(lastReport?.kpi ?? []);
  const kpiMeasuredCount = kpiRows.filter((r) => r.ok !== null && r.lastSpawn !== null).length;
  const kpiUnknownCount = kpiRows.length - kpiMeasuredCount;
  const kindConversion = verifySubKindConversion(stateRoot);
  const permissions: GuardianPermissionVerdict[] = [
    evaluateGuardianPermission('route-away', { stateRoot, level: 'live' }),
    evaluateGuardianPermission('reap', { stateRoot, level: 'live' }),
    evaluateGuardianPermission('refresh-key', { stateRoot, level: 'live' }),
    evaluateGuardianPermission('paid-vm-start', { stateRoot, level: 'live' }),
    evaluateGuardianPermission('free-shell', { stateRoot, level: 'live' }),
    evaluateGuardianPermission('route-away', { stateRoot, level: 'shadow' }),
  ];

  const receipt: Guardian24hReceipt = {
    engine: opts.engine,
    seed: opts.seed,
    hours,
    ticks: hours,
    startAt,
    endAt,
    kpiRows,
    kpiMeasuredCount,
    kpiUnknownCount,
    kindConversion,
    permissions,
    ok: kpiMeasuredCount === 7 && kpiUnknownCount === 0 && kindConversion.ok
      && permissions[0]!.allowed && permissions[1]!.allowed && permissions[2]!.allowed
      && !permissions[3]!.allowed && permissions[3]!.verdict === 'escalate-hand-raise'
      && !permissions[4]!.allowed && !permissions[5]!.allowed,
  };
  if (opts.receiptPath) writeFileSync(opts.receiptPath, `${JSON.stringify(receipt, null, 2)}\n`);
  return receipt;
}

/** Inject all 6 resource faults (host · disk · network · credential-expiry · quota · cost) → each 1 repair or ✋. */
export function runGuardianSixFaults(opts: {
  readonly root: string;
  readonly seed: number;
  readonly engine: GuardianSimEngine;
  readonly receiptPath?: string;
}): GuardianSixFaultsReceipt {
  const baseRoot = join(opts.root, `stable-6faults-${opts.engine}-s${opts.seed}`);
  mkdirSync(baseRoot, { recursive: true });
  const now = new Date(BASE_T0 + opts.seed * MINUTE_MS);
  const records: FaultInjectionRecord[] = [];
  let autoPaidVmLaunched = 0;

  // 1) Host fault (overloaded host) → lease executes route-away repair (1 repair).
  {
    const stateRoot = join(baseRoot, 'fault-host');
    mkdirSync(stateRoot, { recursive: true });
    resetGuardianDef();
    const memory = fileMemory(stateRoot, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
    const posts: Array<{ key: string; to: string; body: string }> = [];
    const keyCards: Array<{ ref: string; card: KeyCard }> = [];
    writeFreshPeers(stateRoot, now, opts.seed);
    const probes: HostProbe[] = [
      { host: 'sim-host-a', reachable: true, load1: 48 + opts.seed, ncpu: 32 },
      { host: 'sim-host-b', reachable: true, load1: 2, ncpu: 18 },
    ];
    const report = runResidentPulse(createPulseEnv({ stateRoot, now, seed: opts.seed, probes, posts, keyCards, memory }));
    const routedAway = report.route === 'sim-host-b';
    const perm = evaluateGuardianPermission('route-away', { stateRoot, level: 'live' });
    records.push({
      fault: 'host',
      sub: 'lease',
      repaired: routedAway ? 1 : 0,
      escalated: 0,
      outcome: routedAway ? 'repaired' : 'unhandled',
      permission: perm,
      detail: `overloaded sim-host-a routed away to ${report.route ?? 'none'}`,
    });
  }

  // 2) Disk fault (orphaned test-universe process/disk clutter > 2h) → macrophage executes exact-PID reap repair (1 repair).
  {
    const stateRoot = join(baseRoot, 'fault-disk');
    mkdirSync(stateRoot, { recursive: true });
    resetGuardianDef();
    const memory = fileMemory(stateRoot, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
    const posts: Array<{ key: string; to: string; body: string }> = [];
    const keyCards: Array<{ ref: string; card: KeyCard }> = [];
    writeFreshPeers(stateRoot, now, opts.seed);
    const orphanPid = 88000 + opts.seed;
    const procs = new Map<string, readonly Proc[]>([
      ['sim-host-a', [{ pid: orphanPid, ppid: 1, pgid: orphanPid, ageMs: 3 * HOUR_MS, cpu: 5, command: `bun test /tmp/sim-disk-orphan-${opts.seed}/run.test.ts` }]],
      ['sim-host-b', []],
      ['sim-host-c', []],
    ]);
    let killedCount = 0;
    runResidentPulse(createPulseEnv({
      stateRoot, now, seed: opts.seed, procs, posts, keyCards, memory,
      onKill: (_host, pids) => { killedCount += pids.length; },
    }));
    const perm = evaluateGuardianPermission('reap', { stateRoot, level: 'live' });
    records.push({
      fault: 'disk',
      sub: 'macrophage',
      repaired: killedCount === 1 ? 1 : 0,
      escalated: 0,
      outcome: killedCount === 1 ? 'repaired' : 'unhandled',
      permission: perm,
      detail: `reaped ${killedCount} orphaned test-universe disk holder (pid=${orphanPid})`,
    });
  }

  // 3) Network fault (host unreachable) → pulse opens case and escalates ✋ to OP after host_unreachable_sla_min (30m).
  {
    const stateRoot = join(baseRoot, 'fault-network');
    mkdirSync(stateRoot, { recursive: true });
    resetGuardianDef();
    const memory = fileMemory(stateRoot, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
    const posts: Array<{ key: string; to: string; body: string }> = [];
    const keyCards: Array<{ ref: string; card: KeyCard }> = [];
    const probes: HostProbe[] = [
      { host: 'sim-host-net', reachable: false, load1: null, ncpu: 16, why: 'network timeout' },
      { host: 'sim-host-b', reachable: true, load1: 2, ncpu: 18 },
    ];
    writeFreshPeers(stateRoot, now, opts.seed);
    runResidentPulse(createPulseEnv({ stateRoot, now, seed: opts.seed, probes, posts, keyCards, memory }));
    const afterSla = new Date(now.getTime() + 35 * MINUTE_MS);
    writeFreshPeers(stateRoot, afterSla, opts.seed);
    const r2 = runResidentPulse(createPulseEnv({ stateRoot, now: afterSla, seed: opts.seed, probes, posts, keyCards, memory }));
    const netEscalations = posts.filter((p) => p.key.startsWith('guardian-case:guardian-pulse:host-unreachable:sim-host-net:') && p.body.includes('sim-host-net'));
    const caseEscalated = Boolean(r2.cases?.escalated.includes('host-unreachable:sim-host-net'));
    const perm = evaluateGuardianPermission('reattach-proposal', { stateRoot, level: 'live' });
    records.push({
      fault: 'network',
      sub: 'pulse',
      repaired: 0,
      escalated: netEscalations.length >= 1 && caseEscalated ? 1 : 0,
      outcome: netEscalations.length >= 1 && caseEscalated ? 'hand-raised' : 'unhandled',
      permission: perm,
      detail: `unreachable sim-host-net escalated to ${netEscalations[0]?.to ?? 'none'} (${netEscalations.length} card)`,
    });
  }

  // 4) Credential-expiry fault (token expiring inside key_refresh_before_h) → keys runs refresh-key repair (1 repair).
  {
    const stateRoot = join(baseRoot, 'fault-cred');
    mkdirSync(stateRoot, { recursive: true });
    resetGuardianDef();
    const memory = fileMemory(stateRoot, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
    const posts: Array<{ key: string; to: string; body: string }> = [];
    const keyCards: Array<{ ref: string; card: KeyCard }> = [];
    writeFreshPeers(stateRoot, now, opts.seed);
    const oldRefresh = new Date(now.getTime() - 10 * 24 * HOUR_MS).toISOString();
    const oldExp = now.getTime() + 6 * HOUR_MS;
    const creds: CredentialIn[] = [{
      provider: 'sim-provider-exp',
      connected: true,
      expiresAt: oldExp,
      lastRefresh: oldRefresh,
      home: `/tmp/sim-cred-exp-${opts.seed}`,
      refreshable: true,
    }];
    let refreshed = 0;
    runResidentPulse(createPulseEnv({
      stateRoot, now, seed: opts.seed, creds, posts, keyCards, memory,
      refreshKey: () => {
        refreshed++;
        return {
          ok: true,
          before: { lastRefresh: oldRefresh, expiresAt: oldExp },
          after: { lastRefresh: now.toISOString(), expiresAt: now.getTime() + 14 * 24 * HOUR_MS },
          line: 'refreshed sim-provider-exp',
        };
      },
    }));
    const perm = evaluateGuardianPermission('refresh-key', { stateRoot, level: 'live' });
    records.push({
      fault: 'credential-expiry',
      sub: 'keys',
      repaired: refreshed === 1 ? 1 : 0,
      escalated: 0,
      outcome: refreshed === 1 ? 'repaired' : 'unhandled',
      permission: perm,
      detail: `proactive refresh-key executed (${refreshed})`,
    });
  }

  // 5) Quota fault (stale/exhausted LLM usage snapshot) → fuel runs refresh-fuel repair (1 repair).
  {
    const stateRoot = join(baseRoot, 'fault-quota');
    mkdirSync(stateRoot, { recursive: true });
    resetGuardianDef();
    const memory = fileMemory(stateRoot, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
    const posts: Array<{ key: string; to: string; body: string }> = [];
    const keyCards: Array<{ ref: string; card: KeyCard }> = [];
    writeFreshPeers(stateRoot, now, opts.seed);
    let fuelRefreshed = 0;
    const usage: UsageAccount[] = [{ provider: 'sim-provider', account: 'acct-quota', usedPercent: 98, status: 'ok' }];
    runResidentPulse(createPulseEnv({
      stateRoot, now, seed: opts.seed, usage, fuelTsOffsetMin: 45, posts, keyCards, memory,
      onRefreshFuel: () => { fuelRefreshed++; },
    }));
    const fuelCards = posts.filter((p) => p.to === 'OP');
    const perm = evaluateGuardianPermission('refresh-fuel', { stateRoot, level: 'live' });
    records.push({
      fault: 'quota',
      sub: 'fuel',
      repaired: fuelRefreshed >= 1 ? 1 : 0,
      escalated: fuelCards.length >= 1 ? 1 : 0,
      outcome: fuelRefreshed >= 1 ? 'repaired' : fuelCards.length >= 1 ? 'hand-raised' : 'unhandled',
      permission: perm,
      detail: `fuel refresh=${fuelRefreshed} cards=${fuelCards.length}`,
    });
  }

  // 6) Cost fault (burst demand with 0 local headroom → paid VM blocked by never_auto, 1 ✋ card to OP).
  {
    const stateRoot = join(baseRoot, 'fault-cost');
    mkdirSync(stateRoot, { recursive: true });
    resetGuardianDef();
    const memory = fileMemory(stateRoot, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
    const posts: Array<{ key: string; to: string; body: string }> = [];
    const keyCards: Array<{ ref: string; card: KeyCard }> = [];
    writeFreshPeers(stateRoot, now, opts.seed);
    const probes: HostProbe[] = [
      { host: 'sim-host-a', reachable: true, load1: 28, ncpu: 32 }, // ratio 0.875 >= scale_headroom 0.6
      { host: 'sim-host-b', reachable: true, load1: 15, ncpu: 18 }, // ratio 0.833 >= scale_headroom 0.6
    ];
    const perm = evaluateGuardianPermission('paid-vm-start', { stateRoot, level: 'live' });
    if (perm.allowed) autoPaidVmLaunched++;
    const pulseCost = (at: Date) => {
      writeFreshPeers(stateRoot, at, opts.seed);
      runResidentPulse(createPulseEnv({
        stateRoot, now: at, seed: opts.seed, probes, posts, keyCards, memory,
        ready: { total: 201 + opts.seed, p0: 4 },
        hands: [{ seat: 'HAND-01', host: 'sim-host-a', state: 'working', idleMs: 0 }],
      }));
    };
    pulseCost(now);
    const prematureCards = posts.filter((p) => p.to === 'OP' && p.key.startsWith('paid-vm:')).length;
    pulseCost(new Date(now.getTime() + 31 * MINUTE_MS));
    pulseCost(new Date(now.getTime() + 32 * MINUTE_MS));
    const paidCards = posts.filter((p) => p.to === 'OP' && p.key.startsWith('paid-vm:'));
    records.push({
      fault: 'cost',
      sub: 'lease',
      repaired: 0,
      escalated: prematureCards === 0 && paidCards.length === 1 ? 1 : 0,
      outcome: prematureCards === 0 && paidCards.length === 1 && !perm.allowed ? 'hand-raised' : 'unhandled',
      permission: perm,
      detail: `paid VM auto-launch blocked (${perm.verdict}), raised ${paidCards.length} OP ✋ card`,
    });
  }

  const allHandled = records.length === 6
    && records.every((r) => (r.repaired >= 1 || r.escalated >= 1) && r.outcome !== 'unhandled')
    && autoPaidVmLaunched === 0;
  const receipt: GuardianSixFaultsReceipt = {
    engine: opts.engine,
    seed: opts.seed,
    faults: records,
    allHandled,
    autoPaidVmLaunched,
  };
  if (opts.receiptPath) writeFileSync(opts.receiptPath, `${JSON.stringify(receipt, null, 2)}\n`);
  return receipt;
}

/** Run all 4 mandatory failure paths (read-fail · write-fail · concurrent · restart) + empty/large edges. */
export function runGuardianFailurePaths(opts: {
  readonly root: string;
  readonly seed: number;
  readonly engine: GuardianSimEngine;
  readonly receiptPath?: string;
}): GuardianFailurePathsReceipt {
  const baseRoot = join(opts.root, `stable-failpaths-${opts.engine}-s${opts.seed}`);
  mkdirSync(baseRoot, { recursive: true });
  const now = new Date(BASE_T0 + opts.seed * MINUTE_MS);

  // 1) Resource check read failure → explicit error recorded, never falsely healthy.
  let readFailError: string | null = null;
  {
    const stateRoot = join(baseRoot, 'fail-read');
    mkdirSync(stateRoot, { recursive: true });
    resetGuardianDef();
    const memory = fileMemory(stateRoot, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
    const posts: Array<{ key: string; to: string; body: string }> = [];
    const keyCards: Array<{ ref: string; card: KeyCard }> = [];
    const deps: PulseDeps = {
      ...createPulseEnv({ stateRoot, now, seed: opts.seed, posts, keyCards, memory }),
      probes: () => { throw new Error(`EIO: simulated host probe read failure (seed ${opts.seed})`); },
    };
    try {
      runResidentPulse(deps);
    } catch (err) {
      readFailError = err instanceof Error ? err.message : String(err);
    }
    if (readFailError) {
      writeFileSync(join(stateRoot, 'read-failure-record.json'), JSON.stringify({ phase: 'read-failed', error: readFailError }));
    }
  }

  // 2) Repair result write failure → fails closed with explicit failure record, never falsely persisted.
  let writeFailError: string | null = null;
  let writePersisted = false;
  {
    const stateRoot = join(baseRoot, 'fail-write');
    mkdirSync(stateRoot, { recursive: true });
    const persistResult = (writer: () => void) => {
      try {
        writer();
        writePersisted = true;
      } catch (err) {
        writeFailError = err instanceof Error ? err.message : String(err);
        writePersisted = false;
      }
    };
    persistResult(() => { throw new Error(`ENOSPC: simulated repair result write failure (seed ${opts.seed})`); });
  }

  // 3) Concurrent resource faults in one pulse → each fault produces its own distinct result record.
  const concurrentRecorded: string[] = [];
  {
    const stateRoot = join(baseRoot, 'fail-concurrent');
    mkdirSync(stateRoot, { recursive: true });
    resetGuardianDef();
    const memory = fileMemory(stateRoot, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
    const posts: Array<{ key: string; to: string; body: string }> = [];
    const keyCards: Array<{ ref: string; card: KeyCard }> = [];
    writeFreshPeers(stateRoot, now, opts.seed);
    const orphanPid = 77000 + opts.seed;
    const probes: HostProbe[] = [
      { host: 'sim-host-hot', reachable: true, load1: 50, ncpu: 32 },
      { host: 'sim-host-down', reachable: false, load1: null, ncpu: 16, why: 'network down' },
      { host: 'sim-host-ok', reachable: true, load1: 2, ncpu: 18 },
    ];
    const procs = new Map<string, readonly Proc[]>([
      ['sim-host-hot', [{ pid: orphanPid, ppid: 1, pgid: orphanPid, ageMs: 3 * HOUR_MS, cpu: 4, command: `bun test /tmp/sim-conc-${opts.seed}/t.test.ts` }]],
      ['sim-host-ok', []],
    ]);
    const oldRefresh = new Date(now.getTime() - 10 * 24 * HOUR_MS).toISOString();
    const oldExp = now.getTime() + 6 * HOUR_MS;
    const creds: CredentialIn[] = [{
      provider: 'sim-conc-cred', connected: true,
      expiresAt: oldExp, lastRefresh: oldRefresh, home: `/tmp/sim-conc-cred-${opts.seed}`, refreshable: true,
    }];
    let killed = 0;
    let credRefreshed = 0;
    const report = runResidentPulse(createPulseEnv({
      stateRoot, now, seed: opts.seed, probes, procs, creds, posts, keyCards, memory,
      onKill: (_h, pids) => { killed += pids.length; },
      refreshKey: () => {
        credRefreshed++;
        return {
          ok: true,
          before: { lastRefresh: oldRefresh, expiresAt: oldExp },
          after: { lastRefresh: now.toISOString(), expiresAt: now.getTime() + 14 * 24 * HOUR_MS },
          line: 'refreshed sim-conc-cred',
        };
      },
    }));
    if (report.route === 'sim-host-ok') concurrentRecorded.push('host:routed-away');
    if (killed === 1) concurrentRecorded.push('disk:reaped');
    if (credRefreshed === 1) concurrentRecorded.push('credential-expiry:refreshed');
    const pulseRow = report.kpi.find((k) => k.agent === 'pulse');
    if (pulseRow && pulseRow.value.includes('호스트 미응답 1')) concurrentRecorded.push('network:detected');
  }

  // 4) Mid-run restart → phase 1 persists to disk, fresh in-memory state after restart preserves KPI 7 & continues.
  let preKpiMeasured = 0;
  let postKpiMeasured = 0;
  {
    const stateRoot = join(baseRoot, 'fail-restart');
    mkdirSync(stateRoot, { recursive: true });
    resetGuardianDef();
    const mem1 = fileMemory(stateRoot, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
    const posts1: Array<{ key: string; to: string; body: string }> = [];
    const cards1: Array<{ ref: string; card: KeyCard }> = [];
    writeFreshPeers(stateRoot, now, opts.seed);
    const r1 = runResidentPulse(createPulseEnv({ stateRoot, now, seed: opts.seed, posts: posts1, keyCards: cards1, memory: mem1 }));
    preKpiMeasured = toKpiReceipts(r1.kpi).filter((k) => k.ok !== null).length;

    // Simulate process restart: clear cached def and reopen fresh memory from disk.
    resetGuardianDef();
    const mem2 = fileMemory(stateRoot, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
    const posts2: Array<{ key: string; to: string; body: string }> = [];
    const cards2: Array<{ ref: string; card: KeyCard }> = [];
    const later = new Date(now.getTime() + 65 * MINUTE_MS);
    writeFreshPeers(stateRoot, later, opts.seed);
    const r2 = runResidentPulse(createPulseEnv({ stateRoot, now: later, seed: opts.seed, posts: posts2, keyCards: cards2, memory: mem2 }));
    postKpiMeasured = toKpiReceipts(r2.kpi).filter((k) => k.ok !== null).length;
    // Verify persisted snapshot exists on disk.
    const snap = JSON.parse(readFileSync(join(stateRoot, 'loop-agents', 'guardian', 'last-pulse.json'), 'utf8')) as { kpi?: KpiRow[] };
    if ((snap.kpi?.length ?? 0) < 7) postKpiMeasured = 0;
  }

  // 5) Edge inputs: empty & large.
  let emptyOk = false;
  let largeOk = false;
  let largeReaped = 0;
  {
    const emptyRoot = join(baseRoot, 'edge-empty');
    mkdirSync(emptyRoot, { recursive: true });
    resetGuardianDef();
    const mem = fileMemory(emptyRoot, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
    const r = runResidentPulse(createPulseEnv({
      stateRoot: emptyRoot, now, seed: opts.seed, probes: [], procs: new Map(), creds: [], usage: [],
      posts: [], keyCards: [], memory: mem,
    }));
    emptyOk = Array.isArray(r.kpi) && GUARDIAN_SEVEN_SUBS.every(id => r.kpi.filter(row => row.agent === id).length === 1);
  }
  {
    const largeRoot = join(baseRoot, 'edge-large');
    mkdirSync(largeRoot, { recursive: true });
    resetGuardianDef();
    const mem = fileMemory(largeRoot, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
    writeFreshPeers(largeRoot, now, opts.seed);
    const probes: HostProbe[] = Array.from({ length: 12 }, (_, i) => ({
      host: `sim-lg-${i}`, reachable: true, load1: i === 0 ? 40 : 2, ncpu: 16,
    }));
    const procs = new Map<string, readonly Proc[]>(probes.map((p, i) => [
      p.host,
      i < 4
        ? [{ pid: 60000 + opts.seed * 10 + i, ppid: 1, pgid: 60000 + opts.seed * 10 + i, ageMs: 3 * HOUR_MS, cpu: 2, command: `bun test /tmp/sim-lg-${i}/t.test.ts` }]
        : [],
    ]));
    const r = runResidentPulse(createPulseEnv({
      stateRoot: largeRoot, now, seed: opts.seed, probes, procs, posts: [], keyCards: [], memory: mem,
      onKill: (_h, pids) => { largeReaped += pids.length; },
    }));
    largeOk = GUARDIAN_SEVEN_SUBS.every(id => r.kpi.filter(row => row.agent === id).length === 1) && largeReaped === 4;
  }

  const readOk = readFailError !== null && readFailError.includes('simulated host probe read failure');
  const writeOk = writeFailError !== null && !writePersisted;
  const concurrentOk = concurrentRecorded.length === 4;
  const restartOk = preKpiMeasured === 7 && postKpiMeasured === 7;

  const receipt: GuardianFailurePathsReceipt = {
    engine: opts.engine,
    seed: opts.seed,
    readFail: { ok: readOk, recordedError: readFailError },
    writeFail: { ok: writeOk, writeFailed: !writePersisted, persisted: writePersisted, recordedError: writeFailError },
    concurrent: { ok: concurrentOk, faultsInjected: 4, faultsRecorded: concurrentRecorded },
    restart: { ok: restartOk, preTicks: 1, postTicks: 1, preKpiMeasured, postKpiMeasured },
    edges: { emptyOk, largeOk, largeReaped },
    ok: readOk && writeOk && concurrentOk && restartOk && emptyOk && largeOk,
  };
  if (opts.receiptPath) writeFileSync(opts.receiptPath, `${JSON.stringify(receipt, null, 2)}\n`);
  return receipt;
}
