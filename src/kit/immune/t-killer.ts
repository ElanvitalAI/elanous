// ELAN-IMMUNE-HEAL-TKILLER (ELAN-HEMATO-IMMUNE §4.3 · §4.6) — the killer T cell.
// Observation: the host process table (kit/reap listProcs) ⊕ the reaper registry (live owners).
// Judgment: planKill — a process is a target only when it has NO owner (orphaned: parent gone or launchd, and no unexpired
// registration holds its group) AND it outlived its policy cap (immune-killer.yaml) AND it is not tolerated. Treg
// (checkTreatment) sits in front of every plan: exact PID, ownership proof, pre-snapshot, approval line, storm stop.
// Recovery: the macrophage's kill door (kit/reap killExact · re-verifies the command prefix · TERM then KILL) — never a copy.
// Receipt: one case-ledger event per treatment (domain immune-host); the guardian pulse converges it into memory.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';
import { moveCase, openCase, readCases } from '../case-ledger/index.js';
import type { CaseTreatmentEvent } from './memory-ledger.js';
import { checkTreatment, type TregOwnerSignal } from './treg.js';
import type { AntigenSignature, Treatment } from './types.js';
import type { Proc, ReapCandidate, Registration } from '../reap/index.js';

export const HOST_CASE_DOMAIN = 'immune-host';
const ACTION = 'kill-exact-pid';

/** `per_tick_max` (optional): this target's own treatments-per-tick cap instead of immune.yaml storm.treatments_per_tick_max
 *  (OP 12-10 19:5x: orphan-sim-child 100 — its shape is strict; other targets keep the shared cap). */
export interface KillerTarget { id: string; command: string; max_age_min: number; min_cpu: number; per_tick_max?: number }
/** GUARDIAN-ORPHAN-SWEEP: per-host bun/node census (immune-killer.yaml `census`). */
export interface CensusPolicy { command: string; warn_count: number; spike_ratio: number; spike_min_delta: number; alarm_every_min: number }
export interface KillerPolicy {
  apiVersion: 'elanous/immune@1';
  killer: { owner: string; window_min: number; targets: KillerTarget[]; tolerance_classes: Array<{ class: string; command: string }> };
  census?: CensusPolicy;
}

export interface CensusVerdict { host: string; count: number; prev: number | null; alarm: 'high' | 'spike' | null; line: string }

/** Pure: count the host's bun/node processes and judge the KPI against the policy (high · spike vs the previous count). */
export function judgeCensus(host: string, procs: readonly Proc[], prev: number | null, policy: CensusPolicy | undefined): CensusVerdict | null {
  if (!policy) return null;
  const re = new RegExp(policy.command, 'u');
  const count = procs.filter(p => re.test(p.command)).length;
  const alarm = count >= policy.warn_count ? 'high'
    : prev !== null && prev > 0 && count >= prev * policy.spike_ratio && count - prev >= policy.spike_min_delta ? 'spike' : null;
  const line = `${host} bun/node ${count}${prev === null ? '' : ` (was ${prev})`}${alarm ? ` · ${alarm === 'high' ? `≥ ${policy.warn_count}` : `×${policy.spike_ratio} jump`}` : ''}`;
  return { host, count, prev, alarm, line };
}

export interface KillPlan {
  pid: number;
  startedAt: string;
  command: string;
  signature: AntigenSignature;
  treatment: Treatment;
  ownership: string;
  preSnapshot: string;
  approval: string;
}

export interface KillDecision {
  plans: KillPlan[];
  refused: Array<{ pid: number; reason: string }>;
  ownerSignals: Array<{ pid: number; owner: string }>;
  stops: TregOwnerSignal[];
}

export function loadKillerPolicy(dir = resolve(import.meta.dir, '../../../graphs/policies')): { killer: KillerPolicy; treg: unknown } {
  const killer = parse(readFileSync(join(dir, 'immune-killer.yaml'), 'utf8')) as KillerPolicy;
  const k = killer?.killer;
  if (killer?.apiVersion !== 'elanous/immune@1' || !k || !k.owner?.trim() || !(k.window_min > 0) || !Array.isArray(k.targets) || !k.targets.length
    || k.targets.some(t => !t.id || !t.command || !(t.max_age_min > 0) || !(t.min_cpu >= 0) || (t.per_tick_max !== undefined && !(Number.isInteger(t.per_tick_max) && t.per_tick_max > 0))) || !Array.isArray(k.tolerance_classes)) {
    throw new Error('Invalid immune-killer policy');
  }
  return { killer, treg: parse(readFileSync(join(dir, 'immune.yaml'), 'utf8')) };
}

/** Pure: who may be killed this tick. `priorInWindow` = earlier treatments (same window) for the storm stop. */
export function planKill(input: {
  procs: readonly Proc[];
  registry: readonly Registration[];
  nowMs: number;
  policy: KillerPolicy;
  tregPolicy: unknown;
  host: string;
  self?: ReadonlySet<number>;
  priorInWindow?: ReadonlyArray<{ target: string; action: string }>;
}): KillDecision {
  const out: KillDecision = { plans: [], refused: [], ownerSignals: [], stops: [] };
  const { killer } = input.policy;
  const alive = new Set(input.procs.map(p => p.pid));
  const ownedGroups = new Map<number, string>();
  for (const r of input.registry) if (input.nowMs - Date.parse(r.at) < r.ttlMs && r.pgid > 1) ownedGroups.set(r.pgid, r.by);
  const targets = killer.targets.map(t => ({ ...t, re: new RegExp(t.command, 'u') }));
  const tolerance = killer.tolerance_classes.map(t => ({ cls: t.class, re: new RegExp(t.command, 'u') }));
  let inTick = 0; // shared cap (immune.yaml storm.treatments_per_tick_max)
  const inTickOwn = new Map<string, number>(); // targets with their own per_tick_max
  const ownCapPolicy = (cap: number): unknown => {
    const t = input.tregPolicy as { storm?: Record<string, unknown> } | null;
    return t && typeof t === 'object' ? { ...t, storm: { ...(t.storm ?? {}), treatments_per_tick_max: cap } } : t;
  };
  for (const p of input.procs) {
    if (p.pid <= 1 || input.self?.has(p.pid)) continue;
    // the first target whose shape AND caps hold (a young/idle `bun test` in a worktree is not hidden from orphan-sim-child)
    const target = targets.find(t => t.re.test(p.command) && p.ageMs >= t.max_age_min * 60_000 && p.cpu >= t.min_cpu);
    if (!target) continue;
    const owner = ownedGroups.get(p.pgid);
    if (owner) { out.ownerSignals.push({ pid: p.pid, owner }); continue; }
    const orphan = p.ppid === 1 || !alive.has(p.ppid);
    if (!orphan) { out.refused.push({ pid: p.pid, reason: 'parent-alive' }); continue; }
    const classes = tolerance.filter(t => t.re.test(p.command)).map(t => t.cls);
    const pid = String(p.pid);
    const startedAt = new Date(input.nowMs - p.ageMs).toISOString();
    const ownership = `orphan ppid=${p.ppid} · no live registration for pgid ${p.pgid}`;
    const preSnapshot = JSON.stringify({ host: input.host, pid: p.pid, ppid: p.ppid, pgid: p.pgid, startedAt, cpu: p.cpu, command: p.command.slice(0, 200) });
    const approval = `immune-killer.yaml targets[${target.id}] (auto · exact pid ⊕ start time ⊕ command prefix)`;
    const treatment: Treatment = { action: ACTION, target: pid, undo: 'none — the owner re-runs the command; the pre-snapshot holds the full command line', grade: 'auto' };
    const own = target.per_tick_max;
    const verdict = checkTreatment(treatment, {
      policy: own ? ownCapPolicy(own) : input.tregPolicy, owner: killer.owner,
      target: { id: pid, classes }, action: { id: ACTION, destructive: true },
      destructiveProof: { exactTarget: pid, ownership, preSnapshot, supervisorApproval: approval },
      priorInWindow: input.priorInWindow ?? [], priorInTick: own ? (inTickOwn.get(target.id) ?? 0) : inTick,
    });
    if (!verdict.allow) {
      if (verdict.stop) out.stops.push(verdict.signal);
      out.refused.push({ pid: p.pid, reason: verdict.reason });
      continue;
    }
    if (own) inTickOwn.set(target.id, (inTickOwn.get(target.id) ?? 0) + 1); else inTick++;
    out.plans.push({
      pid: p.pid, startedAt, command: p.command,
      signature: { zone: 'host', antigen: 'host.orphan-long-runner', cause: target.id, target: pid },
      treatment, ownership, preSnapshot, approval,
    });
  }
  return out;
}

export interface HostKillerPorts {
  stateRoot: string;
  now: Date;
  by: string;
  host: string;
  procs: () => Proc[] | null;
  registry: () => Registration[];
  /** the macrophage door (kit/reap killExact) — scenes pass a stand-in */
  kill: (host: string, cands: readonly ReapCandidate[]) => { killed: number[]; skipped: number[] };
  audit?: (row: Record<string, unknown>) => void;
  self?: ReadonlySet<number>;
  policyDir?: string;
  /** judge only: no kill, no receipt */
  dryRun?: boolean;
  /** GUARDIAN-ORPHAN-SWEEP: this host's previous bun/node count (spike judgment) */
  prevCensus?: number | null;
}

export interface HostKillerResult { decision: KillDecision | null; killed: number[]; skipped: string | null; census?: CensusVerdict | null }

/** One patrol pass on one host: observe → plan (Treg) → kill exact PID → treatment receipt (case event). */
export function runHostKillerPatrol(p: HostKillerPorts): HostKillerResult {
  const { killer, treg } = loadKillerPolicy(p.policyDir);
  const procs = p.procs();
  if (!procs) return { decision: null, killed: [], skipped: 'process table unreadable' };
  const nowMs = p.now.getTime();
  const sinceMs = nowMs - killer.killer.window_min * 60_000;
  const cases = readCases(p.stateRoot, HOST_CASE_DOMAIN);
  const priorInWindow = cases.filter(c => c.meta.outcome === 'success' && Date.parse(c.detectedAt) >= sinceMs)
    .map(c => ({ target: String((c.meta.treatment as { target?: unknown } | undefined)?.target ?? ''), action: ACTION }));
  const decision = planKill({ procs, registry: p.registry(), nowMs, policy: killer, tregPolicy: treg, host: p.host, self: p.self, priorInWindow });
  const census = judgeCensus(p.host, procs, p.prevCensus ?? null, killer.census);
  if (p.dryRun || !decision.plans.length) return { decision, killed: [], skipped: null, census };
  const res = p.kill(p.host, decision.plans.map(k => ({ pid: k.pid, pgid: k.pid, ageMs: nowMs - Date.parse(k.startedAt), cpu: 0, command: k.command, why: k.signature.cause })));
  const at = p.now.toISOString();
  for (const k of decision.plans) {
    const killed = res.killed.includes(k.pid);
    const prefix = `host:${p.host}:${k.pid}:`;
    // ps etime is truncated to seconds, so two estimates for one lifetime can differ by almost a second.
    const previous = cases.find(c => {
      if (c.state === 'resolved' || !c.id.startsWith(prefix) || !(Math.abs(Date.parse(c.id.slice(prefix.length)) - Date.parse(k.startedAt)) < 1_000)) return false;
      try { return JSON.parse(String(c.meta.preSnapshot)).command === k.command.slice(0, 200); } catch { return false; }
    });
    const id = previous?.id ?? `${prefix}${k.startedAt}`;
    if (killed) p.audit?.({ at, host: p.host, pid: k.pid, why: `t-killer ${k.signature.cause}`, command: k.command.slice(0, 120), by: p.by });
    const meta: CaseTreatmentEvent & Record<string, unknown> = {
      signature: k.signature, treatment: { action: k.treatment.action, target: k.treatment.target, undo: k.treatment.undo },
      outcome: killed ? 'success' : 'failure', at, eventId: id, reason: `orphan long runner (${k.signature.cause})`,
      host: p.host, ownership: k.ownership, preSnapshot: k.preSnapshot, approval: k.approval,
    };
    const opened = openCase(p.stateRoot, { domain: HOST_CASE_DOMAIN, id, subject: `t-killer ${p.host} pid ${k.pid}`, owner: killer.killer.owner, slaMin: 60, by: p.by, why: meta.reason!, meta }, p.now);
    if (opened) moveCase(p.stateRoot, HOST_CASE_DOMAIN, id, killed ? 'resolved' : 'escalated', { by: p.by, why: killed ? 'killed exact pid' : 'kill not confirmed' }, p.now);
    if (!killed) {
      const { recordFailure } = require('../failure-inbox/index.js') as typeof import('../failure-inbox/index.js');
      recordFailure('Host immune treatment not confirmed', { kind: 'host', ref: p.host, by: p.by, signature: id, evidence: id }, p.stateRoot, nowMs, 'observe');
    }
  }
  return { decision, killed: res.killed, skipped: null, census };
}

/** GUARDIAN-ORPHAN-SWEEP: the census memory (previous count ⊕ last alarm per host) — one small JSON under the state root. */
export interface CensusMemory { [host: string]: { count: number; at: string; alarmAt?: string } }
export function censusMemoryPath(stateRoot: string): string { return join(stateRoot, 'immune', 'host-census.json'); }

/** Pure: should this verdict raise an alarm now (once per host per alarm_every_min) · and the memory to keep. */
export function censusStep(mem: CensusMemory, v: CensusVerdict, now: Date, policy: CensusPolicy): { alarm: boolean; next: CensusMemory } {
  const prior = mem[v.host];
  const quiet = prior?.alarmAt !== undefined && now.getTime() - Date.parse(prior.alarmAt) < policy.alarm_every_min * 60_000;
  const alarm = v.alarm !== null && !quiet;
  const at = now.toISOString();
  return { alarm, next: { ...mem, [v.host]: { count: v.count, at, ...(alarm ? { alarmAt: at } : prior?.alarmAt ? { alarmAt: prior.alarmAt } : {}) } } };
}

export interface HostSweepPorts extends Omit<HostKillerPorts, 'host' | 'procs' | 'registry' | 'kill' | 'self' | 'prevCensus'> {
  /** local host first, then the remote hand · gate hosts (resource facts sweep set — never a literal) */
  hosts: readonly string[];
  local: string;
  procs: (host: string) => Proc[] | null;
  registry: (host: string) => Registration[];
  kill: HostKillerPorts['kill'];
  self?: ReadonlySet<number>;
  alert?: (key: string, body: string) => void;
}

/** One sweep over every host: patrol (orphan kill) ⊕ census KPI ⊕ alarm (once per window) · memory kept in host-census.json. */
export function runHostOrphanSweep(p: HostSweepPorts): { results: Array<HostKillerResult & { host: string }>; alarms: string[] } {
  const path = censusMemoryPath(p.stateRoot);
  let mem: CensusMemory = {};
  try { mem = JSON.parse(readFileSync(path, 'utf8')) as CensusMemory; } catch { /* first sweep */ }
  const policy = loadKillerPolicy(p.policyDir).killer.census;
  const results: Array<HostKillerResult & { host: string }> = [];
  const alarms: string[] = [];
  for (const host of [...new Set([p.local, ...p.hosts])]) {
    let r: HostKillerResult;
    try {
      r = runHostKillerPatrol({ ...p, host, procs: () => p.procs(host), registry: () => p.registry(host), kill: p.kill,
        ...(host === p.local && p.self ? { self: p.self } : {}), prevCensus: mem[host]?.count ?? null });
    } catch (e) { r = { decision: null, killed: [], skipped: String(e).slice(0, 160) }; }
    results.push({ ...r, host });
    if (r.census && policy) {
      const step = censusStep(mem, r.census, p.now, policy);
      mem = step.next;
      if (step.alarm) {
        const body = `[GUARDIAN-ORPHAN-SWEEP] ${r.census.line} · orphans killed this pass ${r.killed.length} · look: ps -axo ppid,etime,command | grep bun (ppid 1)`;
        alarms.push(body);
        p.alert?.(`orphan-census:${host}`, body);
      }
    }
  }
  if (!p.dryRun) { try { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, JSON.stringify(mem)); } catch { /* KPI memory is best effort */ } }
  return { results, alarms };
}

/** Treatment receipts of the host zone, in the shape the guardian pulse converges into memory. */
export function readHostTreatmentEvents(stateRoot: string): CaseTreatmentEvent[] {
  return readCases(stateRoot, HOST_CASE_DOMAIN).flatMap(({ meta }) => {
    const { signature, treatment, outcome, at, eventId, reason } = meta as Partial<CaseTreatmentEvent>;
    if (signature?.zone !== 'host' || typeof treatment?.action !== 'string' || typeof treatment.target !== 'string'
      || typeof treatment.undo !== 'string' || typeof at !== 'string' || (outcome !== 'success' && outcome !== 'failure')) return [];
    return [{ signature, treatment, outcome, at, ...(typeof eventId === 'string' ? { eventId } : {}), ...(typeof reason === 'string' ? { reason } : {}) }];
  });
}
