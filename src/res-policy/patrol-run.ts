// RES-POLICY-GUARDIAN — guardian patrol, I/O half: gather the snapshot, apply in-policy actions, card the rest.
// Runs every 5 minutes from graphs/ops/res-patrol.yaml (`cmd:res-patrol` → `eln res patrol`).
//
// Acts on its own only inside the policy:
//   · restart chains with no terminal (kill-orphan) or a frozen root whose leaf exited (thaw) — the safe rules of
//     `eln self reap-chains` (#40069), exact pids, no pkill; chains that still hold a terminal are carded, not touched;
//   · VM start/stop allowed by the budget — executed only in `res.mode: live` with `res.vmStartCommand/vmStopCommand`;
//     in shadow mode the decision is recorded as a guardian row («would») and nothing runs.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { debug } from '../debug/log.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { spawnElanousSync } from '../instance/spawn-elanous.js';
import { openMsgStore } from '../msg/msg-store.js';
import { readResourceLedger, recordResDecision, recordResourceObservations, resourceLedgerPath, type HostReadinessHeartbeat, type ResourceLedgerEvent } from '../resource-ledger/resource-ledger.js';
import type { HqMemoryObservation, HqMemoryProcessObservation } from '../resource-ledger/resource-observation.js';
import { applyChainPlan, planReap, readProcessTable, type ChainPlan, type ProcRow } from '../tui/restart-chain.js';
import { getUserConfig } from '../user-config/reader.js';
import { evaluatePatrol, EMPTY_PATROL_STATE, measureHqProcesses, patrolCard, processVersionToken, type HqProcessMeasure, type PatrolCredential, type PatrolHost, type PatrolResult, type PatrolSeat, type PatrolSnapshot, type PatrolState, type PatrolVm } from './patrol.js';
import { logResDecision, resolveResPolicy, vmHourlyUsd, type ResConfigSection, type ResPolicy } from './policy.js';
import { releaseWindowGuard, shadowCardStep, type ReleaseScheduleLike } from './shadow-cards.js';
import { readGuardianVms, type GuardianVm } from './guardian-vms.js';
import { nexusRootDir } from '../nexus/paths.js';
import { readNexusMemoryFact } from '../nexus/memory-fact.js';

/** Heartbeats older than this are not judged (the collector runs every 5 minutes). */
const HEARTBEAT_FRESH_MS = 15 * 60_000;
/** Credential/quota reads hit provider endpoints — at most every 30 minutes. */
const CREDENTIAL_EVERY_MS = 30 * 60_000;

export function patrolStatePath(root = effectiveInstanceRoot()): string {
  return join(root, 'loops', 'res-patrol', 'state.json');
}

export function readPatrolState(path: string): PatrolState {
  try {
    const value = JSON.parse(readFileSync(path, 'utf8')) as Partial<PatrolState>;
    return { active: value.active ?? {}, idleSince: value.idleSince ?? {}, ...(value.credentialsCheckedAt ? { credentialsCheckedAt: value.credentialsCheckedAt } : {}),
      ...(typeof value.vmSpentTodayUsd === 'number' ? { vmSpentTodayUsd: value.vmSpentTodayUsd } : {}),
      ...(Array.isArray(value.pending) ? { pending: value.pending } : {}),
      ...(value.lastCardAt ? { lastCardAt: value.lastCardAt } : {}), ...(value.lastCardTo ? { lastCardTo: value.lastCardTo } : {}),
      ...(value.lastTick ? { lastTick: value.lastTick } : {}) };
  } catch { return EMPTY_PATROL_STATE; }
}

function writePatrolState(path: string, state: PatrolState): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state)}\n`, { mode: 0o600 });
  renameSync(tmp, path);
}

/** Latest fresh heartbeat per host from the resource ledger. */
export function heartbeatHosts(events: readonly ResourceLedgerEvent[], now: Date): PatrolHost[] {
  const latest = new Map<string, HostReadinessHeartbeat>();
  for (const event of events) if (event.event === 'host-readiness-heartbeat') {
    const prior = latest.get(event.heartbeat.host);
    if (!prior || Date.parse(event.heartbeat.at) >= Date.parse(prior.at)) latest.set(event.heartbeat.host, event.heartbeat);
  }
  return [...latest.values()].filter((hb) => hb.sample && now.getTime() - Date.parse(hb.at) <= HEARTBEAT_FRESH_MS).map((hb) => ({
    host: hb.host, at: hb.at,
    ...(hb.sample!.load1 !== undefined ? { load1: hb.sample!.load1 } : {}),
    memoryAvailablePercent: hb.sample!.memoryAvailablePercent,
    ...(hb.sample!.bunProcesses !== undefined ? { bunProcesses: hb.sample!.bunProcesses } : {}),
    ...(hb.sample!.bunRssMb !== undefined ? { bunRssMb: hb.sample!.bunRssMb } : {}),
  }));
}

/** bun process count and RSS on this machine from the same ps table the chain reaper reads. */
export function localBunUsage(rows: readonly ProcRow[]): { bunProcesses: number; bunRssMb: number; livePanes: number } {
  const bun = rows.filter((row) => /(^|\/)bun(\s|$)/.test(row.command.split(/\s+/)[0] ?? ''));
  // A live pane = a distinct controlling tty (`??`/`?`/`-` = none).
  const livePanes = new Set(rows.map((row) => row.tty).filter((tty) => tty && !/^(\?\??|-)$/.test(tty))).size;
  return { bunProcesses: bun.length, bunRssMb: Math.round(bun.reduce((sum, row) => sum + row.rssKb, 0) / 1024), livePanes };
}

export interface LocalMemorySignals {
  readonly memoryAvailablePercent?: number;
  readonly swapUsedMb?: number;
  readonly swapTotalMb?: number;
  readonly memoryPressureLevel?: 'normal' | 'warn' | 'critical';
  readonly memoryPsiSomeAvg10?: number;
}

const parseSwapSizeMb = (match: RegExpExecArray | null): number | undefined => {
  if (!match) return undefined;
  const mult = ({ K: 1 / 1024, M: 1, G: 1024 } as Record<string, number>)[match[2]!.toUpperCase()];
  return mult ? Math.round(Number(match[1]) * mult) : undefined;
};

/** macOS: `memory_pressure` («System-wide memory free percentage: 91%») · `sysctl vm.swapusage` · kern.memorystatus_vm_pressure_level. */
export function parseDarwinMemory(memoryPressure: string, swapUsage: string, pressureLevel: string): LocalMemorySignals {
  const free = Number(/memory free percentage:\s*(\d+(?:\.\d+)?)%/i.exec(memoryPressure)?.[1]);
  const swapMb = parseSwapSizeMb(/used\s*=\s*(\d+(?:\.\d+)?)([KMG])/i.exec(swapUsage));
  const swapTotalMb = parseSwapSizeMb(/total\s*=\s*(\d+(?:\.\d+)?)([KMG])/i.exec(swapUsage));
  const level = Number(pressureLevel.trim());
  const memoryPressureLevel = level === 4 ? 'critical' : level === 2 ? 'warn' : level === 1 ? 'normal' : undefined;
  const validSwap = swapMb !== undefined && swapTotalMb !== undefined && swapTotalMb > 0 && swapMb >= 0 && swapMb <= swapTotalMb;
  // Keep the legacy zero-usage signal when macOS reports no swap capacity; without a total it
  // cannot form an HQ observation, while existing callers still use the explicit zero reading.
  const zeroCapacity = swapMb === 0 && swapTotalMb === 0;
  return {
    ...(Number.isFinite(free) && free >= 0 && free <= 100 ? { memoryAvailablePercent: free } : {}),
    ...(validSwap ? { swapUsedMb: swapMb, swapTotalMb } : zeroCapacity ? { swapUsedMb: 0 } : {}),
    ...(memoryPressureLevel ? { memoryPressureLevel } : {}),
  };
}

/** Linux: /proc/meminfo (MemAvailable/MemTotal · SwapTotal−SwapFree) ⊕ /proc/pressure/memory `some avg10`. */
export function parseLinuxMemory(meminfo: string, psi: string): LocalMemorySignals {
  const kb = (name: string) => { const m = new RegExp(`^${name}:\\s*(\\d+)\\s*kB`, 'mi').exec(meminfo); return m ? Number(m[1]) : undefined; };
  const total = kb('MemTotal'), available = kb('MemAvailable'), swapTotal = kb('SwapTotal'), swapFree = kb('SwapFree');
  const some = /^some\b.*\bavg10=(\d+(?:\.\d+)?)/m.exec(psi)?.[1];
  const swapTotalMb = swapTotal !== undefined && swapTotal > 0 ? Math.round(swapTotal / 1024) : undefined;
  const validMemory = total !== undefined && total > 0 && available !== undefined && available >= 0 && available <= total;
  const validSwap = swapTotal !== undefined && swapFree !== undefined && swapTotal > 0 && swapFree >= 0 && swapFree <= swapTotal && swapTotalMb !== undefined && swapTotalMb > 0;
  return {
    ...(validMemory ? { memoryAvailablePercent: available / total * 100 } : {}),
    ...(validSwap ? { swapUsedMb: Math.round((swapTotal - swapFree) / 1024), swapTotalMb } : {}),
    ...(some !== undefined ? { memoryPsiSomeAvg10: Number(some) } : {}),
  };
}

/** System memory signals of the patrol host; {} when unreadable (the heartbeat value stays). */
export function readLocalMemory(): LocalMemorySignals {
  try {
    if (process.platform === 'darwin') {
      const out = (cmd: string, args: string[]) => { const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 10_000 }); return r.status === 0 ? String(r.stdout) : ''; };
      return parseDarwinMemory(out('memory_pressure', []), out('sysctl', ['-n', 'vm.swapusage']), out('sysctl', ['-n', 'kern.memorystatus_vm_pressure_level']));
    }
    if (process.platform === 'linux') {
      let psi = '';
      try { psi = readFileSync('/proc/pressure/memory', 'utf8'); } catch { /* PSI not enabled */ }
      return parseLinuxMemory(readFileSync('/proc/meminfo', 'utf8'), psi);
    }
  } catch (error) { debug.log('res.patrol', 'local-memory-unread', { error: String(error) }); }
  return {};
}

/** Per-account credentials from `eln usage --json` rows (the same numbers `eln usage` prints).
 *  Quota = credits.usedPercent of that account (codex weekly window); OpenRouter is prepaid with auto top-up → no quota. */
export function credentialsFromUsageJson(value: unknown): PatrolCredential[] {
  const rows = (value as { rows?: unknown } | null)?.rows;
  if (!Array.isArray(rows)) throw new Error('usage json without rows');
  const out: PatrolCredential[] = [];
  for (const raw of rows) {
    const row = raw as { provider?: string; accountName?: string; credits?: { status?: string; usedPercent?: unknown; detail?: unknown };
      subscription?: { status?: string; remainingPercent?: unknown }; resetCredits?: { status?: string; expiresAt?: string } };
    if (!row.provider || !['codex', 'grok', 'openrouter'].includes(row.provider)) continue;
    const account = row.accountName ?? 'default';
    if (row.credits?.status === 'error') { out.push({ provider: row.provider, account, error: String(row.credits.detail ?? 'error') }); continue; }
    const credit = row.credits?.status === 'ok' && typeof row.credits.usedPercent === 'number' ? row.credits.usedPercent : null;
    const subscription = row.subscription?.status === 'available' && typeof row.subscription.remainingPercent === 'number' ? 100 - row.subscription.remainingPercent : null;
    const used = row.provider === 'openrouter' ? null : credit ?? subscription;
    const expiresAt = row.resetCredits?.status === 'expiring-soon' || row.resetCredits?.status === 'expired' ? row.resetCredits.expiresAt ?? null : null;
    out.push({ provider: row.provider, account, usedPercent: used, expiresAt });
  }
  return out;
}

/** Live pregate runs per host from RES inflight locks (`<pid> <host> <token>`); dead pids do not count. */
export function pregateInflight(dir: string, alive: (pid: number) => boolean): Record<string, number> {
  return pregateInflightExcept(dir, alive);
}

/** `excludePid` = the caller's own lock (pregate.py records its decision after taking the slot — «before me» is what counts). */
export function pregateInflightExcept(dir: string, alive: (pid: number) => boolean, excludePid?: number): Record<string, number> {
  const out: Record<string, number> = {};
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.lock')) continue;
    let raw = '';
    try { raw = readFileSync(join(dir, name), 'utf8'); } catch { continue; }
    const [pidText, host] = raw.trim().split(/\s+/);
    const pid = Number(pidText);
    if (!host || host === '-' || !Number.isSafeInteger(pid) || pid <= 1 || pid === excludePid || !alive(pid)) continue;
    out[host] = (out[host] ?? 0) + 1;
  }
  return out;
}

export function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
}

function defaultKillPid(pid: number, signal: NodeJS.Signals): { ok: boolean; detail: string } {
  try {
    process.kill(pid, signal);
    return { ok: true, detail: `sent ${signal} to pid ${pid}` };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return { ok: true, detail: `pid ${pid} already exited` };
    return { ok: false, detail: String(error) };
  }
}

export function pressureGuardPath(statePath: string): string {
  return join(dirname(statePath), 'pressure-guard.json');
}

function defaultWritePressureGuard(statePath: string, guard: PressureGuardState | null): void {
  const path = pressureGuardPath(statePath);
  if (!guard) {
    if (existsSync(path)) rmSync(path, { force: true });
    return;
  }
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(guard)}\n`, { mode: 0o600 });
  renameSync(tmp, path);
}

/**
 * Map the provider inventory onto policy hosts ⊕ the guardian's own VMs (VM ledger); running unlisted unprotected VMs keep their
 * instance name. A guardian VM is matched by its ledger instance id (or its host / `elanous-<host>` name) and marked `guardian`.
 */
export function patrolVms(policy: ResPolicy, inventory: ReadonlyArray<{ id: string; name: string; state: string; protected: true | null }>,
  guardianVms: readonly GuardianVm[] = []): PatrolVm[] {
  const out: PatrolVm[] = [];
  const claimed = new Set<string>();
  const stateOf = (state: string): PatrolVm['state'] => state === 'running' ? 'running' : ['stopped', 'terminated'].includes(state) ? 'stopped' : 'unknown';
  for (const host of policy.cloudHosts) {
    const instance = policy.cloudInstances[host];
    const row = inventory.find((item) => item.id === instance || item.name === instance || item.name === host || item.name === `elanous-${host}`);
    if (!row) continue;
    claimed.add(row.id);
    out.push({ host, state: stateOf(row.state) });
  }
  for (const vm of guardianVms) {
    if (policy.cloudHosts.includes(vm.host)) continue;
    // The ledger instance id decides; the name is only a fallback for a row without one (a reclaimed + relaunched worker leaves a
    // terminated row under the same name for a while — matching by name first would claim the dead one).
    const row = vm.instanceId !== null
      ? inventory.find((item) => !claimed.has(item.id) && item.id === vm.instanceId)
      : inventory.find((item) => !claimed.has(item.id) && (item.name === vm.host || item.name === `elanous-${vm.host}`));
    if (!row) continue;
    claimed.add(row.id);
    out.push({ host: vm.host, state: stateOf(row.state), guardian: true });
  }
  for (const row of inventory) {
    if (claimed.has(row.id) || row.state !== 'running') continue;
    out.push({ host: row.name, state: 'running', ...(row.protected ? { protected: true } : {}) });
  }
  return out;
}

/**
 * Conservative: every running policy VM is charged from local midnight (over-estimates, never under). A guardian VM is charged at
 * its ledger price (RES price when the row had none) from max(midnight, its start) while the ledger shows it up — unless the
 * inventory saw it not running (an unmeasured inventory still charges it: over, never under).
 */
export function vmSpentTodayUsd(policy: ResPolicy, vms: readonly PatrolVm[], now: Date, guardianVms: readonly GuardianVm[] = []): number {
  const midnight = new Date(now); midnight.setHours(0, 0, 0, 0);
  const hours = (now.getTime() - midnight.getTime()) / 3_600_000;
  const policySpend = vms.filter((vm) => vm.state === 'running' && policy.cloudHosts.includes(vm.host))
    .reduce((sum, vm) => sum + vmHourlyUsd(policy, vm.host) * hours, 0);
  const guardianSpend = guardianVms.filter((g) => !policy.cloudHosts.includes(g.host))
    .filter((g) => { const seen = vms.find((vm) => vm.host === g.host); return !seen || seen.state === 'running'; })
    .reduce((sum, g) => {
      const started = Date.parse(g.startedAt);
      const from = Number.isFinite(started) ? Math.max(midnight.getTime(), started) : midnight.getTime();
      return sum + (g.hourlyUsd ?? vmHourlyUsd(policy, g.host)) * Math.max(0, now.getTime() - from) / 3_600_000;
    }, 0);
  return policySpend + guardianSpend;
}

export interface PressureGuardState {
  readonly active: boolean;
  readonly host: string;
  readonly at: string;
  readonly triggeredBy: 'warn' | 'critical';
  readonly maxConcurrentHeavyTicks: number;
  readonly maxConcurrentGitOps: number;
}

export interface PressureReclaimRunSummary {
  readonly triggeredBy: 'warn' | 'critical';
  readonly orphanHoldersReclaimed: ReadonlyArray<{ readonly pid: number; readonly stateRoot: string; readonly ok: boolean; readonly detail: string }>;
  readonly seatsMigrated: ReadonlyArray<{ readonly seat: string; readonly id: string; readonly ok: boolean; readonly detail: string }>;
  readonly maxConcurrentHeavyTicks: number;
  readonly maxConcurrentGitOps: number;
}

export interface PatrolRunDeps {
  readonly now: () => Date;
  readonly config: () => ResConfigSection | undefined;
  readonly ledger: () => ResourceLedgerEvent[];
  readonly processTable: () => ProcRow[];
  /** System memory signals of the patrol host (absent = heartbeat only). */
  readonly localMemory?: () => LocalMemorySignals;
  readonly localHost: () => string;
  readonly inflightDir: () => string;
  readonly alive: (pid: number) => boolean;
  readonly cloud: () => Promise<ReadonlyArray<{ id: string; name: string; state: string; protected: true | null }> | null>;
  /** GUARDIAN-RES-SPOT-KNOWN: VMs the guardian started that the VM ledger shows up (absent = none). */
  readonly guardianVms?: () => readonly GuardianVm[];
  readonly credentials: () => Promise<PatrolCredential[]>;
  readonly renewalVaultDir?: () => string;
  readonly statePath: () => string;
  readonly applyReap: (plan: ChainPlan, rows: readonly ProcRow[]) => Promise<{ ok: boolean; detail: string }>;
  readonly runVmCommand: (command: string) => { status: number | null; output: string };
  readonly recordDecision: typeof recordResDecision;
  readonly postCard: (card: { to: string; body: string }, key: string) => void;
  /** Long-lived live TUI seats eligible for turn-boundary `els update-seat` during memory pressure. */
  readonly longLivedSeats?: (minAgeMs: number, now: Date) => readonly PatrolSeat[];
  /** Exact-PID signal sender for orphan test holders (never pkill / name-pattern). */
  readonly killPid?: (pid: number, signal: NodeJS.Signals) => { ok: boolean; detail: string };
  /** Turn-boundary migration for a long-lived TUI seat (`els update-seat --in-place`). */
  readonly migrateSeat?: (seat: PatrolSeat) => Promise<{ ok: boolean; detail: string }>;
  /** Persist or clear the heavy-tick / git-concurrency pressure guard state. */
  readonly writePressureGuard?: (guard: PressureGuardState | null) => void;
  /** Current product version. A long-lived process on an older version is listed as stale. Defaults to this installation’s package version. */
  readonly currentVersion?: string;
  /** Age (seconds) past which an older-version process is stale. Defaults to the policy minimum process age used by pressure reclamation. */
  readonly staleProcessAgeSec?: number;
  /** Append local `hq-memory-observed` rows. The live dependencies bind this to their shared ledger. */
  readonly recordObservations?: (events: readonly HqMemoryObservation[]) => void;
  /** Optional isolated observer for simulation tests; absent from production dependencies. */
  readonly simulationObserver?: (now: Date, snapshot: PatrolSnapshot) => void;
  /** Release schedules for the release-window guard; null = unreadable (forces shadow). Absent = none known. */
  readonly releaseSchedules?: () => readonly ReleaseScheduleLike[] | null;
}

export interface PatrolRunResult extends Pick<PatrolResult, 'findings' | 'fresh' | 'cleared'> {
  readonly outcome: 'ok' | 'partial';
  readonly mode: 'shadow' | 'live';
  readonly dormant: boolean;
  readonly reaped: ReadonlyArray<{ sessionId: string | null; action: string; ok: boolean; detail: string }>;
  readonly vm: ReadonlyArray<{ host: string; action: string; verdict: string; rule: string; executed: boolean; detail: string }>;
  readonly pressureReclaim: PressureReclaimRunSummary | null;
  readonly carded: string | null;
  readonly unmeasured: readonly string[];
  /** Shadow-with-cards (asked, or forced by the release window): findings card, nothing acts. */
  readonly observeOnly: boolean;
  /** Why the guardian was forced into shadow this tick (release window), else null. */
  readonly forcedShadow: string | null;
}

export async function runResPatrol(deps: PatrolRunDeps, opts: { dryRun?: boolean } = {}): Promise<PatrolRunResult> {
  return runResPatrolWith(deps, opts);
}

/** `shadowCards` = observe-only: no reaps, no VM commands, findings batched into one card per 30 minutes. */
export async function runResPatrolWith(deps: PatrolRunDeps, opts: { dryRun?: boolean; shadowCards?: boolean } = {}): Promise<PatrolRunResult> {
  const now = deps.now();
  const section = deps.config();
  const policy = resolveResPolicy(section);
  let schedules: readonly ReleaseScheduleLike[] | null = [];
  try { schedules = deps.releaseSchedules ? deps.releaseSchedules() : []; } catch { schedules = null; }
  const forcedShadow = releaseWindowGuard(now, schedules);
  const observeOnly = opts.shadowCards === true || forcedShadow !== null;
  if (forcedShadow) debug.log('res.patrol', 'forced-shadow', { reason: forcedShadow, configuredMode: section?.mode ?? 'shadow' });
  const mode = section?.mode === 'live' && !observeOnly ? 'live' : 'shadow';
  const dormant = section?.dormant === true;
  const unmeasured: string[] = [];
  const statePath = deps.statePath();
  const prev = readPatrolState(statePath);

  let events: ResourceLedgerEvent[] = [];
  try { events = deps.ledger(); } catch (error) { unmeasured.push(`ledger: ${String(error)}`); }
  const hosts = heartbeatHosts(events, now);
  let rows: ProcRow[] = [];
  try {
    rows = deps.processTable();
    if (rows.length === 0) unmeasured.push('process-table');
  } catch (error) {
    unmeasured.push(`process-table: ${String(error)}`);
  }
  const local = deps.localHost();
  let localMemory: LocalMemorySignals = {};
  try { localMemory = deps.localMemory ? deps.localMemory() : {}; } catch (error) { unmeasured.push(`local-memory: ${String(error)}`); }
  const localUsage = { ...localBunUsage(rows), ...localMemory };
  const hasMemoryMeasurement = [localMemory.memoryAvailablePercent, localMemory.swapUsedMb, localMemory.swapTotalMb,
    localMemory.memoryPsiSomeAvg10].some(value => typeof value === 'number' && Number.isFinite(value));
  const localRow = hosts.find((host) => host.host === local);
  const mergedHosts = localRow
    ? hosts.map((host) => host.host === local ? { ...host, ...localUsage } : host)
    : rows.length || hasMemoryMeasurement ? [...hosts, { host: local, at: now.toISOString(), ...localUsage }] : hosts;

  let guardianVms: readonly GuardianVm[] = [];
  try { guardianVms = deps.guardianVms ? deps.guardianVms() : []; } catch (error) { unmeasured.push(`guardian-vms: ${String(error)}`); }
  let vms: PatrolVm[] = [];
  try {
    const inventory = await deps.cloud();
    if (inventory) vms = patrolVms(policy, inventory, guardianVms); else unmeasured.push('cloud-inventory');
  } catch (error) { unmeasured.push(`cloud-inventory: ${String(error)}`); }

  let credentials: PatrolCredential[] | undefined;
  const lastCredentials = prev.credentialsCheckedAt ? Date.parse(prev.credentialsCheckedAt) : 0;
  if (!(now.getTime() - lastCredentials < CREDENTIAL_EVERY_MS)) {
    try { credentials = await deps.credentials(); } catch (error) { unmeasured.push(`credentials: ${String(error)}`); }
  }

  let longLivedSeats: readonly PatrolSeat[] = [];
  if (deps.longLivedSeats) {
    try { longLivedSeats = deps.longLivedSeats(policy.load.tuiSessionMaxAgeDays * 86_400_000, now); }
    catch (error) { unmeasured.push(`long-lived-seats: ${String(error)}`); }
  }

  const nexusMemory = readNexusMemoryFact(nexusRootDir(), now);
  const snapshot: PatrolSnapshot = {
    ...(nexusMemory && deps.alive(nexusMemory.pid) ? { nexusMemory } : {}),
    hosts: mergedHosts, chains: planReap(rows), pregateInflight: pregateInflight(deps.inflightDir(), deps.alive),
    vms, vmSpentTodayUsd: vmSpentTodayUsd(policy, vms, now, guardianVms), ...(credentials ? { credentials } : {}),
    processes: rows, longLivedSeats,
  };
  deps.simulationObserver?.(now, snapshot);
  const result = evaluatePatrol(snapshot, policy, prev, now);
  if (mode === 'live' && !opts.dryRun && deps.renewalVaultDir) {
    try {
      const { renewExpiringHandles } = await import('./credential-renewal.js');
      await renewExpiringHandles(deps.renewalVaultDir(), local, policy, now, deps.postCard);
    } catch { unmeasured.push('credential renewal unavailable'); }
  }

  const reaped: Array<{ sessionId: string | null; action: string; ok: boolean; detail: string }> = [];
  for (const plan of result.reap) {
    if (opts.dryRun || observeOnly) { reaped.push({ sessionId: plan.sessionId, action: plan.action.kind, ok: true, detail: opts.dryRun ? 'dry-run' : 'shadow (would reap)' }); continue; }
    const applied = await deps.applyReap(plan, rows);
    reaped.push({ sessionId: plan.sessionId, action: plan.action.kind, ...applied });
    debug.log('res.policy', 'allowed', { rule: 'reap-safe-chain', action: plan.action.kind, host: local, sessionId: plan.sessionId, ok: applied.ok, detail: applied.detail });
  }

  let pressureReclaim: PressureReclaimRunSummary | null = null;
  const writeGuard = deps.writePressureGuard ?? ((g: PressureGuardState | null) => defaultWritePressureGuard(statePath, g));
  if (result.pressureReclaim) {
    const plan = result.pressureReclaim;
    const orphanHoldersReclaimed: Array<{ pid: number; stateRoot: string; ok: boolean; detail: string }> = [];
    const seatsMigrated: Array<{ seat: string; id: string; ok: boolean; detail: string }> = [];
    const activeExec = !opts.dryRun && mode === 'live' && !observeOnly;
    if (activeExec) {
      const killFn = deps.killPid ?? defaultKillPid;
      for (const holder of plan.orphanHolders) {
        const res = killFn(holder.pid, 'SIGKILL');
        orphanHoldersReclaimed.push({ pid: holder.pid, stateRoot: holder.stateRoot, ...res });
        debug.log('res.policy', 'allowed', { rule: 'memory-pressure-reclaim-orphan-holder', host: local, pid: holder.pid, stateRoot: holder.stateRoot, ok: res.ok, detail: res.detail });
        try {
          deps.recordDecision({ source: 'guardian', action: 'reclaim-orphan-holder', host: local, decision: 'allow',
            rule: 'memory-pressure-reclaim-orphan-holder', policyVersion: policy.version, ref: `pid=${holder.pid} stateRoot=${holder.stateRoot}` }, now);
        } catch (error) { unmeasured.push(`record: ${String(error)}`); }
      }
      for (const seat of plan.tuiSeats) {
        const res = deps.migrateSeat ? await deps.migrateSeat(seat) : { ok: false, detail: 'migrateSeat unavailable' };
        seatsMigrated.push({ seat: seat.seat, id: seat.id, ...res });
        debug.log('res.policy', 'allowed', { rule: 'memory-pressure-update-seat', host: local, seat: seat.seat, id: seat.id, ok: res.ok, detail: res.detail });
        try {
          deps.recordDecision({ source: 'guardian', action: 'update-seat', host: local, decision: 'allow',
            rule: 'memory-pressure-update-seat', policyVersion: policy.version, ref: `seat=${seat.seat} id=${seat.id}` }, now);
        } catch (error) { unmeasured.push(`record: ${String(error)}`); }
      }
      try {
        writeGuard({ active: true, host: local, at: now.toISOString(), triggeredBy: plan.triggeredBy,
          maxConcurrentHeavyTicks: plan.maxConcurrentHeavyTicks, maxConcurrentGitOps: plan.maxConcurrentGitOps });
      } catch (error) { unmeasured.push(`pressure-guard: ${String(error)}`); }
      for (const [action, rule, ref] of [
        ['serialize-heavy-ticks', 'memory-pressure-serialize-heavy-ticks', `maxConcurrentHeavyTicks=${plan.maxConcurrentHeavyTicks}`],
        ['limit-concurrent-git', 'memory-pressure-limit-git', `maxConcurrentGitOps=${plan.maxConcurrentGitOps}`],
      ] as const) {
        debug.log('res.policy', 'allowed', { rule, host: local, ref });
        try {
          deps.recordDecision({ source: 'guardian', action, host: local, decision: 'allow', rule, policyVersion: policy.version, ref }, now);
        } catch (error) { unmeasured.push(`record: ${String(error)}`); }
      }
    }
    pressureReclaim = {
      triggeredBy: plan.triggeredBy,
      orphanHoldersReclaimed,
      seatsMigrated,
      maxConcurrentHeavyTicks: plan.maxConcurrentHeavyTicks,
      maxConcurrentGitOps: plan.maxConcurrentGitOps,
    };
  } else if (!opts.dryRun && mode === 'live' && !observeOnly) {
    try { writeGuard(null); } catch { /* fail-soft clearing absent guard */ }
  }

  const vmOut: Array<{ host: string; action: string; verdict: string; rule: string; executed: boolean; detail: string }> = [];
  for (const entry of result.vm) {
    logResDecision(entry.action, entry.decision, { mode });
    let executed = false;
    let detail = entry.decision.detail;
    const template = entry.action.kind === 'vm-start' ? section?.vmStartCommand : section?.vmStopCommand;
    if (entry.decision.verdict === 'allow' && mode === 'live' && !observeOnly && template && !opts.dryRun) {
      const run = deps.runVmCommand(template.replaceAll('{host}', entry.action.host));
      executed = run.status === 0;
      detail = `${detail} · command rc=${run.status}`;
      if (!executed) unmeasured.push(`vm-${entry.action.kind}:${entry.action.host}`);
    }
    if (!opts.dryRun) {
      try {
        deps.recordDecision({ source: 'guardian', action: entry.action.kind, host: entry.action.host, decision: entry.decision.verdict,
          rule: entry.decision.rule, policyVersion: policy.version, ref: executed ? 'executed' : mode === 'live' ? 'not-executed' : 'shadow-would' }, now);
      } catch (error) { unmeasured.push(`record: ${String(error)}`); }
    }
    vmOut.push({ host: entry.action.host, action: entry.action.kind, verdict: entry.decision.verdict, rule: entry.decision.rule, executed, detail });
  }

  const activeKeys = new Set(Object.keys(result.next.active));
  const batched = observeOnly ? shadowCardStep(prev, result.fresh, activeKeys, dormant, now, forcedShadow) : null;
  const card = batched ? batched.card : patrolCard(result.fresh, dormant);
  let carded: string | null = null;
  let cardFailed = false;
  if (card && !opts.dryRun) {
    const key = `res-patrol:${createHash('sha256').update(batched ? card.body : result.fresh.map((f) => f.key).sort().join('\n')).digest('hex').slice(0, 16)}:${now.toISOString().slice(0, 16)}`;
    // KPI-OWNERS (OP 11-29): one card to OP (RES has no reader) — was RES ⊕ OP. A failed delivery retries the whole batch.
    const recipients = [card.to];
    const delivered: string[] = [];
    for (const to of recipients) {
      try { deps.postCard({ ...card, to }, `${key}:${to}`); delivered.push(to); }
      catch (error) { cardFailed = true; unmeasured.push(`card ${to}: ${String(error)}`); }
    }
    if (!cardFailed) carded = delivered.join(',');
    if (batched && carded) debug.log('res.patrol', 'shadow-card', { to: carded, findings: card.body.split('\n').length - 2, forcedShadow });
  }
  for (const finding of result.fresh) debug.log('res.patrol', 'finding', { rule: finding.rule, subject: finding.subject, severity: finding.severity, detail: finding.detail }, { level: finding.severity === 'critical' ? 'warn' : 'info' });
  for (const key of result.cleared) debug.log('res.patrol', 'cleared', { key });
  // A dry run must not consume the «fire once» edge, or the real tick would never card it.
  if (!opts.dryRun) {
    // A failed batched card keeps its findings pending (the next tick retries) instead of losing them.
    const cardState = batched
      ? (cardFailed ? { pending: [...(prev.pending ?? []), ...result.fresh.filter((f) => !(prev.pending ?? []).some((p) => p.key === f.key))],
        ...(prev.lastCardAt ? { lastCardAt: prev.lastCardAt } : {}), ...(prev.lastCardTo ? { lastCardTo: prev.lastCardTo } : {}) }
        : { pending: batched.pending, ...(batched.lastCardAt ? { lastCardAt: batched.lastCardAt } : {}), ...(batched.lastCardTo ? { lastCardTo: batched.lastCardTo } : {}) })
      : { ...(prev.lastCardAt ? { lastCardAt: prev.lastCardAt } : {}), ...(prev.lastCardTo ? { lastCardTo: prev.lastCardTo } : {}), ...(carded ? { lastCardAt: now.toISOString(), lastCardTo: carded } : {}) };
    writePatrolState(statePath, { ...result.next, vmSpentTodayUsd: snapshot.vmSpentTodayUsd, ...cardState,
      lastTick: { at: now.toISOString(), mode: observeOnly ? 'shadow' : mode, findings: result.findings, vm: vmOut, ...(forcedShadow ? { forcedShadow } : {}) } });
  }
  if (!opts.dryRun && deps.recordObservations && deps.localMemory) {
    // This process table belongs only to this host, never to the remote heartbeat rows.
    const observed = buildHqMemoryObservations(snapshot.hosts.filter(host => host.host === local), rows,
      policy.load.swapWarnUsedPercent, now, pressureReclaim, deps.currentVersion, deps.staleProcessAgeSec ?? policy.load.orphanProbeHolderMinAgeMinutes * 60);
    if (observed.length === 0) unmeasured.push(`hq-memory-observe:${local}: swap unavailable`);
    for (const event of observed) {
      if (event.action === 'not-taken' && mode === 'live' && !observeOnly) unmeasured.push(`hq-memory-action:${local}: no successful reclaim or reroute`);
    }
    try { deps.recordObservations(observed); }
    catch (error) { unmeasured.push(`hq-memory-observe: ${error instanceof Error ? error.message : String(error)}`); }
  }
  debug.log('res.patrol', 'tick', { mode, dormant, findings: result.findings.length, fresh: result.fresh.length, cleared: result.cleared.length,
    reaped: reaped.length, vm: vmOut.length, pressureReclaim: pressureReclaim ? { orphans: pressureReclaim.orphanHoldersReclaimed.length, seats: pressureReclaim.seatsMigrated.length, heavyCap: pressureReclaim.maxConcurrentHeavyTicks, gitCap: pressureReclaim.maxConcurrentGitOps } : null,
    carded, unmeasured: unmeasured.length, dryRun: opts.dryRun === true, observeOnly, forcedShadow });
  return { outcome: unmeasured.length ? 'partial' : 'ok', mode, dormant, findings: result.findings, fresh: result.fresh, cleared: result.cleared,
    reaped, vm: vmOut, pressureReclaim, carded, unmeasured, observeOnly, forcedShadow };
}

const installedVersion = (JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string }).version;
const CURRENT_BOARD_VERSION = processVersionToken(installedVersion);

function asObservationProc(row: HqProcessMeasure): HqMemoryProcessObservation {
  return { pid: row.pid, rssKb: row.rssKb, version: row.version, ageSec: row.ageSec, command: row.command };
}

/** Local host facts with one successful pressure-action receipt. No measurement or effect is invented. */
export function buildHqMemoryObservations(
  hosts: readonly PatrolHost[],
  rows: readonly ProcRow[],
  thresholdPercent: number,
  now: Date,
  pressure: PressureReclaimRunSummary | null,
  currentVersion = CURRENT_BOARD_VERSION,
  staleProcessAgeSec = resolveResPolicy(undefined).load.orphanProbeHolderMinAgeMinutes * 60,
): HqMemoryObservation[] {
  const current = currentVersion;
  const staleAge = staleProcessAgeSec;
  const measured = measureHqProcesses(rows, current, staleAge, rows.length);
  const stale = measured.filter(row => row.stale);
  const reclaimed = pressure?.orphanHoldersReclaimed.find(row => row.ok);
  const rerouted = pressure?.seatsMigrated.find(row => row.ok);
  const events: HqMemoryObservation[] = [];
  for (const host of hosts) {
    const used = host.swapUsedMb;
    const total = host.swapTotalMb;
    if (used === undefined || total === undefined || !Number.isFinite(used) || !Number.isFinite(total) || !(total > 0) || used < 0 || used > total) continue;
    const swapUsedPercent = used / total * 100;
    const over = swapUsedPercent > thresholdPercent;
    let action: HqMemoryObservation['action'] = 'none';
    let actionRef: string | undefined;
    if (over) {
      if (reclaimed) { action = 'reclaim'; actionRef = `pid=${reclaimed.pid}`; }
      else if (rerouted) { action = 'reroute'; actionRef = `seat=${rerouted.seat}`; }
      else action = 'not-taken';
    }
    events.push({
      event: 'hq-memory-observed', at: now.toISOString(), by: 'guardian', host: host.host,
      swapUsedPercent, swapThresholdPercent: thresholdPercent,
      topRss: measured.slice(0, 5).map(asObservationProc), staleProcesses: stale.map(asObservationProc),
      action, ...(actionRef ? { actionRef } : {}),
    });
  }
  return events;
}

export function credentialsFromUsageCommand(run: { status: number | null; signal: NodeJS.Signals | null; stdout: string | Buffer | null }): PatrolCredential[] {
  if (run.signal || (run.status !== 0 && run.status !== 1)) throw new Error(`eln usage --json rc=${run.status}`);
  return credentialsFromUsageJson(JSON.parse(String(run.stdout)));
}

async function liveCredentials(): Promise<PatrolCredential[]> {
  const out: PatrolCredential[] = [];
  const { readGrokSubscriptionExpiry } = await import('../grok/credential.js');
  const grokExpiry = readGrokSubscriptionExpiry();
  if (grokExpiry) out.push({ provider: 'grok', account: 'subscription', expiresAt: grokExpiry });
  // Same binary and universe as this patrol: `eln usage --json` per account (11-25: the in-process reader misread team/third).
  const run = spawnElanousSync(['usage', '--json'], { encoding: 'utf8', timeout: 90_000, maxBuffer: 8 * 1024 * 1024 });
  out.push(...credentialsFromUsageCommand(run));
  return out;
}

export function defaultPatrolRunDeps(
  root = effectiveInstanceRoot(),
  renewalAlert: (body: string, kind: string) => boolean = (body, kind) => {
    const { sendOutbound } = require('../domains/outbound-alert.js') as typeof import('../domains/outbound-alert.js');
    return sendOutbound(body, kind);
  },
): PatrolRunDeps {
  return {
    now: () => new Date(),
    config: () => getUserConfig().res,
    ledger: () => readResourceLedger(resourceLedgerPath(root)),
    recordObservations: events => { recordResourceObservations(events, resourceLedgerPath(root)); },
    processTable: readProcessTable,
    localMemory: readLocalMemory,
    localHost: () => {
      try { return (require('../hq/hq.js') as typeof import('../hq/hq.js')).hqLocalHostName(); }
      catch { return 'local'; }
    },
    inflightDir: () => process.env.RES_INFLIGHT_DIR || join(homedir(), 'elanous-hq', 'seat-state', 'RES', 'inflight'),
    alive: pidAlive,
    cloud: async () => {
      const { cloudHostInventory } = await import('../fleet/cloud-host-inventory.js');
      const snapshot = await cloudHostInventory();
      return snapshot.providers.some((provider) => provider.status === 'measured') ? snapshot.hosts : null;
    },
    credentials: liveCredentials,
    renewalVaultDir: () => join(root, 'vault'),
    guardianVms: () => {
      const { seatStateRoot } = require('../loop-agent/bodies/run-lifecycle-shared.js') as typeof import('../loop-agent/bodies/run-lifecycle-shared.js');
      return readGuardianVms(seatStateRoot());
    },
    statePath: () => patrolStatePath(root),
    applyReap: async (plan, rows) => applyChainPlan(plan, rows),
    longLivedSeats: (minAgeMs, now) => {
      const { listLongLivedLivePtyManifest } = require('../pty-shell/pty-manifest.js') as typeof import('../pty-shell/pty-manifest.js');
      return listLongLivedLivePtyManifest(now.getTime(), minAgeMs)
        .filter((row) => row.kind === 'tui' && row.alive && !!row.seat)
        .map((row) => ({ id: row.id, seat: row.seat!, ageMs: row.ageMs }));
    },
    killPid: defaultKillPid,
    migrateSeat: async (seat) => {
      const { runSeatControl } = await import('../cli/seat-control-cli.js');
      const { listPtyManifestRowsStrict, stampPtyManifestSeat } = await import('../pty-shell/pty-manifest.js');
      const { requestRemotePtyControl } = await import('../pty-shell/pty-control-ipc.js');
      const res = await runSeatControl(seat.seat.toUpperCase(), 'migrate', {
        sender: () => 'OP',
        rows: listPtyManifestRowsStrict,
        send: (id, action, payload, options) => requestRemotePtyControl(id, action, payload, options),
        stampSeat: stampPtyManifestSeat,
      });
      return { ok: res.status === 'success', detail: JSON.stringify(res) };
    },
    writePressureGuard: (guard) => defaultWritePressureGuard(patrolStatePath(root), guard),
    runVmCommand: (command) => {
      const run = spawnSync('sh', ['-c', command], { encoding: 'utf8', timeout: 300_000 });
      return { status: run.status, output: `${run.stdout ?? ''}${run.stderr ?? ''}`.slice(-2000) };
    },
    recordDecision: (row, at) => recordResDecision(row, at, resourceLedgerPath(root)),
    releaseSchedules: () => {
      const { releaseLedgerRoot } = require('../instance/resolve.js') as typeof import('../instance/resolve.js');
      if (!existsSync(join(releaseLedgerRoot(), 'release', 'features.sqlite'))) return [];
      const { readSchedules } = require('../release-loop/feature-store.js') as typeof import('../release-loop/feature-store.js');
      return readSchedules();
    },
    postCard: (card, key) => {
      if (key.startsWith('credential-renewal:')) {
        // No credential identifiers, page facts or errors cross the human notification boundary.
        // The renewal ledger deduplicates accepted cards; rejection stays pending for the next tick.
        const body = 'Automatic browser credential renewal is blocked.\nNext step: Complete credential renewal in the browser. Never paste secrets into chat.';
        if (!renewalAlert(body, 'alert')) throw new Error('Credential renewal card not accepted');
        return;
      }
      const store = openMsgStore(join(root, 'msg', 'messages.db'));
      try { store.appendWithProvenance({ from: 'GUARDIAN', to: card.to, kind: 'incident', body: card.body }, key); }
      finally { store.close(); }
    },
  };
}
