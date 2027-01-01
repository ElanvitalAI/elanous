// kit/loop-threads — LOOP-AGENT v4 threads (COS-LOOP-V4 · 0.4.4 P0 · 대표 12-02 16:4x «COS 를 루프 에이전트 v4 로 · 메시지 처리 + 연방
// 용량 결정 동시에» · «합침 + v4 쓰레드»). Umbrella: 내부 문서 `LOOP-AGENT-V4` §7 · 내부 문서 `DECISION-TIERS` §11.
//
// S: COS (steward-mail) is the one doorkeeper of OP's box and also the federation's capacity calibrator (op-phase-calibrate). One
//    agent, two jobs — if either job runs long the other starves, and a dead COS made OP blind or flooded.
// C: v4 already says «the main tick decides, heavy work is a separate run». A loop agent with several jobs needs each job's own
//    budget and lag, a backlog that becomes an incident, and a stop that someone else notices.
// Q: how does one agent.yaml declare its threads so the shared kind, the run doctor and the door read the same numbers?
// A: agent.yaml `threads:` (this parser) — per thread: id · mode (in-tick = a slice of the main tick's budget · trigger = its own
//    trigger tick, the main tick only watches its lag) · budget_sec · lag_target_min. Declaration-level: stall_after_min (no tick
//    this long = stalled → the incident owner's case · the door's first-class-only fallback) · backlog_ticks (a thread over its lag
//    target this many ticks in a row → one incident) · incident_owner. Numbers may be `$policies.<name>` (the agent's own policies).
//    Plugin principle: no agent-specific TS — any agent.yaml with `threads:` gets the same watch.
//
// 세 얼굴: 관측 = the kind writes `threads` into its file (usedSec · lagMin · done · deferred per thread) / 판단 근거 = agent.yaml
//   threads ⊕ policies / 수복과 인계 = backlog → incident (owner = incident_owner) · stall → the run doctor's incident ⊕ the door
//   sends only first-class ⊕ crown to OP (the rest waits in the doorkeeper's box — lost 0).
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

export type ThreadMode = 'in-tick' | 'trigger';
export interface ThreadSpec {
  readonly id: string; readonly mode: ThreadMode; readonly budgetSec: number; readonly lagTargetMin: number;
  /** trigger mode: the trigger id whose tick does the work (graphs/triggers/<id>.yaml). */
  readonly trigger: string | null;
  readonly what: string;
}
/** Independent main-tick heartbeat for agents whose workers have their own lifecycle. */
export interface LoopStallWatch {
  readonly file: string;
  readonly stallAfterMin: number;
  readonly incidentOwner: string;
}

export interface LoopThreadsDecl {
  readonly threads: readonly ThreadSpec[];
  readonly stallAfterMin: number;
  readonly backlogTicks: number;
  readonly incidentOwner: string;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const SEAT = /^[A-Z][A-Z0-9_-]{0,63}$/u;

/** Parse an agent.yaml document's `threads:` block · null = none · errors = refused rows (loud). Pure. */
export function parseLoopThreads(doc: unknown): { decl: LoopThreadsDecl | null; errors: string[] } {
  const errors: string[] = [];
  if (!isObj(doc) || doc.threads === undefined) return { decl: null, errors };
  const t = doc.threads;
  if (!isObj(t)) return { decl: null, errors: ['threads: a mapping { incident_owner, stall_after_min, backlog_ticks, list }'] };
  const policies = isObj(doc.policies) ? doc.policies : {};
  const num = (v: unknown, at: string, min = 0): number => {
    const ref = typeof v === 'string' && v.startsWith('$policies.') ? policies[v.slice('$policies.'.length)] : v;
    if (typeof ref === 'number' && Number.isFinite(ref) && ref >= min) return ref;
    errors.push(`${at}: a number ≥ ${min} (or $policies.<name>)`); return Number.NaN;
  };
  const owner = typeof t.incident_owner === 'string' ? t.incident_owner.trim().toUpperCase() : '';
  if (!SEAT.test(owner)) errors.push('threads.incident_owner: one seat address');
  const stallAfterMin = num(t.stall_after_min, 'threads.stall_after_min', 1);
  const backlogTicks = num(t.backlog_ticks, 'threads.backlog_ticks', 1);
  const threads: ThreadSpec[] = [];
  const seen = new Set<string>();
  for (const [i, raw] of (Array.isArray(t.list) ? t.list : []).entries()) {
    if (!isObj(raw)) { errors.push(`threads.list[${i}]: a mapping`); continue; }
    const id = typeof raw.id === 'string' ? raw.id.trim() : '';
    if (!/^[a-z][a-z0-9-]{0,40}$/u.test(id) || seen.has(id)) { errors.push(`threads.list[${i}].id: a unique kebab id`); continue; }
    seen.add(id);
    const mode = raw.mode === 'trigger' ? 'trigger' : raw.mode === 'in-tick' ? 'in-tick' : null;
    if (!mode) { errors.push(`threads ${id}: mode in-tick | trigger`); continue; }
    const trigger = typeof raw.trigger === 'string' && /^[a-z][a-z0-9-]{0,62}$/u.test(raw.trigger) ? raw.trigger : null;
    if (mode === 'trigger' && !trigger) errors.push(`threads ${id}: trigger mode names its trigger id`);
    threads.push({ id, mode, budgetSec: num(raw.budget_sec, `threads ${id}.budget_sec`), lagTargetMin: num(raw.lag_target_min, `threads ${id}.lag_target_min`, 1), trigger, what: typeof raw.what === 'string' ? raw.what.trim() : '' });
  }
  if (!threads.length) errors.push('threads.list: at least one thread');
  return { decl: errors.length ? null : { threads, stallAfterMin, backlogTicks, incidentOwner: owner }, errors };
}

/** `policies: policies.yaml` is a sibling file. Inline mappings stay as they are. Unreadable file = the inline doc. */
function withPolicyFile(doc: unknown, agentDir: string): unknown {
  if (!isObj(doc) || typeof doc.policies !== 'string') return doc;
  const name = doc.policies.trim();
  if (!/^[A-Za-z0-9._-]+\.yaml$/u.test(name)) return doc;
  try {
    const policies = parse(readFileSync(join(agentDir, name), 'utf8'));
    return isObj(policies) ? { ...doc, policies } : doc;
  } catch { return doc; }
}

/** One agent's declaration from graphs/loop-agents/<id>/agent.yaml · null = none / unreadable / refused. */
export function readLoopThreads(agentId: string, defsRoot: string): LoopThreadsDecl | null {
  try {
    const agentDir = join(defsRoot, agentId);
    return parseLoopThreads(withPolicyFile(parse(readFileSync(join(agentDir, 'agent.yaml'), 'utf8')), agentDir)).decl;
  } catch { return null; }
}

/** One thread's numbers for one tick (null lag = unknown — never read as 0). */
export interface ThreadStat { readonly id: string; readonly usedSec: number | null; readonly budgetSec: number; readonly lagMin: number | null; readonly done: number; readonly deferred: number }
export interface ThreadIncident { readonly key: string; readonly owner: string; readonly detail: string; readonly severity?: string; readonly refs?: readonly string[] }

/**
 * Pure: the backlog verdict of one tick. `prev` = consecutive over-target ticks per thread (state) → `next`. A thread over its lag
 * target for `backlogTicks` ticks in a row → one incident `loop-thread-backlog:<agent>:<thread>` (the incident ledger merges repeats).
 * Unknown lag keeps the count (neither breach nor recovery).
 */
export function threadBacklog(agent: string, decl: LoopThreadsDecl, stats: readonly ThreadStat[], prev: Readonly<Record<string, number>>): { next: Record<string, number>; incidents: ThreadIncident[]; over: string[] } {
  const next: Record<string, number> = {}; const incidents: ThreadIncident[] = []; const over: string[] = [];
  for (const spec of decl.threads) {
    const s = stats.find(x => x.id === spec.id);
    const was = prev[spec.id] ?? 0;
    if (!s || s.lagMin === null) { next[spec.id] = was; continue; }
    const n = s.lagMin > spec.lagTargetMin ? was + 1 : 0;
    next[spec.id] = n;
    if (n > 0) over.push(spec.id);
    if (n >= decl.backlogTicks) incidents.push({ key: `loop-thread-backlog:${agent}:${spec.id}`, owner: decl.incidentOwner, severity: 'P1',
      detail: `${agent} 쓰레드 ${spec.id} 적체 — 지연 ${s.lagMin}분 > 목표 ${spec.lagTargetMin}분 · ${n}틱 연속 (미룸 ${s.deferred} · ${spec.what})`,
      refs: [`loop:${agent}`, `thread:${spec.id}`] });
  }
  return { next, incidents, over };
}

function tickTime(stateRoot: string, agentId: string, file: string, field: string): number {
  try {
    const value = (JSON.parse(readFileSync(join(stateRoot, 'loop-agents', agentId, file), 'utf8')) as Record<string, unknown>)[field];
    return typeof value === 'string' ? Date.parse(value) : Number.NaN;
  } catch { return Number.NaN; }
}

/** A loop agent's last tick age (state.json lastTickAt ⊕ last-tick.json at · the newer) · null = never / unreadable. */
export function loopTickAgeMs(stateRoot: string, agentId: string, nowMs: number): number | null {
  const last = Math.max(...[tickTime(stateRoot, agentId, 'state.json', 'lastTickAt'), tickTime(stateRoot, agentId, 'last-tick.json', 'at')].filter(Number.isFinite), Number.NEGATIVE_INFINITY);
  return Number.isFinite(last) ? Math.max(0, nowMs - last) : null;
}

function parseStallWatch(doc: unknown): LoopStallWatch | null {
  if (!isObj(doc) || !isObj(doc.stall_watch)) return null;
  const { file, stall_after_min: stallAfterMin, incident_owner: incidentOwner } = doc.stall_watch;
  if (typeof file !== 'string' || !/^[a-z][a-z0-9-]*\.json$/u.test(file)) return null;
  if (typeof stallAfterMin !== 'number' || !Number.isFinite(stallAfterMin) || stallAfterMin < 1) return null;
  if (typeof incidentOwner !== 'string' || !SEAT.test(incidentOwner)) return null;
  return { file, stallAfterMin, incidentOwner };
}

/** Agents whose declared main-tick heartbeat has stopped. */
export interface LoopStall { readonly agent: string; readonly ageMin: number | null; readonly stallAfterMin: number; readonly owner: string }
export function stalledLoopAgents(stateRoot: string, defsRoot: string, nowMs: number, ageOf: (agent: string) => number | null = a => loopTickAgeMs(stateRoot, a, nowMs)): LoopStall[] {
  let ids: string[] = [];
  try { ids = readdirSync(defsRoot, { withFileTypes: true }).filter(d => d.isDirectory() && !d.name.startsWith('_')).map(d => d.name).sort(); } catch { return []; }
  const out: LoopStall[] = [];
  for (const agent of ids) {
    let doc: unknown;
    try { doc = parse(readFileSync(join(defsRoot, agent, 'agent.yaml'), 'utf8')); } catch { continue; }
    const watch = parseStallWatch(doc);
    const decl = watch ?? parseLoopThreads(doc).decl;
    if (!decl) continue;
    // a cut round renews `at` too; its report names the last full round in `fullAt`
    const full = watch ? tickTime(stateRoot, agent, watch.file, 'fullAt') : Number.NaN;
    const at = watch && !Number.isFinite(full) ? tickTime(stateRoot, agent, watch.file, 'at') : full;
    const ms = watch ? (Number.isFinite(at) ? Math.max(0, nowMs - at) : null) : ageOf(agent);
    // A missing heartbeat can also mean the agent has never been deployed here.
    if (ms === null || ms < decl.stallAfterMin * 60_000) continue;
    out.push({ agent, ageMin: Math.round(ms / 60_000), stallAfterMin: decl.stallAfterMin, owner: decl.incidentOwner });
  }
  return out;
}

/** The run doctor's incident for one stall (key = the fault: the agent's main tick stopped). */
export function stallIncident(s: LoopStall): ThreadIncident {
  return { key: `loop-stalled:${s.agent}`, owner: s.owner, severity: 'P1', refs: [`loop:${s.agent}`],
    detail: `${s.agent} main tick stalled for ${s.ageMin ?? '?'} min (threshold ${s.stallAfterMin} min). Check whether the tick has restarted.` };
}

/** RUN-DOCTOR cannot open its own stop (the main tick is what stopped). WATCH (FED-AUDITOR · coordinator vitals in the GRD space) is the
 *  independent watcher — GRD-SPACE-ORG-RENAME: was the space name «SUP», which no actor reads. */
export const RUN_DOCTOR_SELF_STALL_OWNER = 'FED-AUDITOR';

export interface RunDoctorWatch {
  readonly stalled: boolean;
  readonly ageMin: number | null;
  readonly stallAfterMin: number;
  readonly incident: ThreadIncident | null;
}

/**
 * Independent of the run-doctor tick. A missing or fresh tick is not a stop. A tick older than the agent's own
 * stall_after_min opens exactly one incident key (`loop-stalled:run-doctor`) for WATCH (FED-AUDITOR) — callers merge repeats.
 */
export function watchRunDoctor(stateRoot: string, defsRoot: string, nowMs: number, ageOf?: (agent: string) => number | null): RunDoctorWatch {
  const decl = readLoopThreads('run-doctor', defsRoot);
  const stallAfterMin = decl?.stallAfterMin ?? 15;
  const age = (ageOf ?? ((agent: string) => loopTickAgeMs(stateRoot, agent, nowMs)))('run-doctor');
  if (age === null || age < stallAfterMin * 60_000) return { stalled: false, ageMin: age === null ? null : Math.round(age / 60_000), stallAfterMin, incident: null };
  const ageMin = Math.round(age / 60_000);
  return {
    stalled: true, ageMin, stallAfterMin,
    incident: {
      key: 'loop-stalled:run-doctor', owner: RUN_DOCTOR_SELF_STALL_OWNER, severity: 'P1', refs: ['loop:run-doctor'],
      detail: `런 닥터 메인 틱 정지 ${ageMin}분(기준 ${stallAfterMin}분) — 독립 감시. 틱 재기동 확인 · 수리 쓰레드는 그 예산 안에서만 돈다`,
    },
  };
}
