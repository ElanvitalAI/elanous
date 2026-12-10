// ELAN-IMMUNE-HEAL-TKILLER (ELAN-HEMATO-IMMUNE §4.3 · §4.6) — the killer T cell.
// Observation: the host process table (kit/reap listProcs) ⊕ the reaper registry (live owners).
// Judgment: planKill — a process is a target only when it has NO owner (orphaned: parent gone or launchd, and no unexpired
// registration holds its group) AND it outlived its policy cap (immune-killer.yaml) AND it is not tolerated. Treg
// (checkTreatment) sits in front of every plan: exact PID, ownership proof, pre-snapshot, approval line, storm stop.
// Recovery: the macrophage's kill door (kit/reap killExact · re-verifies the command prefix · TERM then KILL) — never a copy.
// Receipt: one case-ledger event per treatment (domain immune-host); the guardian pulse converges it into memory.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { moveCase, openCase, readCases } from '../case-ledger/index.js';
import type { CaseTreatmentEvent } from './memory-ledger.js';
import { checkTreatment, type TregOwnerSignal } from './treg.js';
import type { AntigenSignature, Treatment } from './types.js';
import type { Proc, ReapCandidate, Registration } from '../reap/index.js';

export const HOST_CASE_DOMAIN = 'immune-host';
const ACTION = 'kill-exact-pid';

export interface KillerTarget { id: string; command: string; max_age_min: number; min_cpu: number }
export interface KillerPolicy {
  apiVersion: 'elanous/immune@1';
  killer: { owner: string; window_min: number; targets: KillerTarget[]; tolerance_classes: Array<{ class: string; command: string }> };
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
    || k.targets.some(t => !t.id || !t.command || !(t.max_age_min > 0) || !(t.min_cpu >= 0)) || !Array.isArray(k.tolerance_classes)) {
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
  let inTick = 0;
  for (const p of input.procs) {
    if (p.pid <= 1 || input.self?.has(p.pid)) continue;
    const target = targets.find(t => t.re.test(p.command));
    if (!target) continue;
    if (p.ageMs < target.max_age_min * 60_000 || p.cpu < target.min_cpu) continue;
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
    const verdict = checkTreatment(treatment, {
      policy: input.tregPolicy, owner: killer.owner,
      target: { id: pid, classes }, action: { id: ACTION, destructive: true },
      destructiveProof: { exactTarget: pid, ownership, preSnapshot, supervisorApproval: approval },
      priorInWindow: input.priorInWindow ?? [], priorInTick: inTick,
    });
    if (!verdict.allow) {
      if (verdict.stop) out.stops.push(verdict.signal);
      out.refused.push({ pid: p.pid, reason: verdict.reason });
      continue;
    }
    inTick++;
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
}

export interface HostKillerResult { decision: KillDecision | null; killed: number[]; skipped: string | null }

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
  if (p.dryRun || !decision.plans.length) return { decision, killed: [], skipped: null };
  const res = p.kill(p.host, decision.plans.map(k => ({ pid: k.pid, pgid: k.pid, ageMs: nowMs - Date.parse(k.startedAt), cpu: 0, command: k.command, why: k.signature.cause })));
  const at = p.now.toISOString();
  for (const k of decision.plans) {
    const killed = res.killed.includes(k.pid);
    const id = `host:${p.host}:${k.pid}:${k.startedAt}`;
    if (killed) p.audit?.({ at, host: p.host, pid: k.pid, why: `t-killer ${k.signature.cause}`, command: k.command.slice(0, 120), by: p.by });
    const meta: CaseTreatmentEvent & Record<string, unknown> = {
      signature: k.signature, treatment: { action: k.treatment.action, target: k.treatment.target, undo: k.treatment.undo },
      outcome: killed ? 'success' : 'failure', at, eventId: id, reason: `orphan long runner (${k.signature.cause})`,
      host: p.host, ownership: k.ownership, preSnapshot: k.preSnapshot, approval: k.approval,
    };
    const opened = openCase(p.stateRoot, { domain: HOST_CASE_DOMAIN, id, subject: `t-killer ${p.host} pid ${k.pid}`, owner: killer.killer.owner, slaMin: 60, by: p.by, why: meta.reason!, meta }, p.now);
    if (opened) moveCase(p.stateRoot, HOST_CASE_DOMAIN, id, killed ? 'resolved' : 'escalated', { by: p.by, why: killed ? 'killed exact pid' : 'kill not confirmed' }, p.now);
  }
  return { decision, killed: res.killed, skipped: null };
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
