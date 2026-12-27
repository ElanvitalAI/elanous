// 수호자 (guardian) — loop agent v2 body (L1 · LLM 0). Same skeleton as the judge-butler (내부 문서 `LOOP-AGENT`):
//   observe (host probes · process lists · supply) → judge vs goal (load/ncpu ≤ 1 · orphans > 2 h = 0 · hands ≈ ready supply)
//   → act (sanitize · route · hand-scale proposals) → verify → evidence (cases) → report (RES digest) ⊕ escalate (paid VM → OP).
//
// S: 11-27 07:3x — msb1 load 135/32 with 234 orphaned test universes while minim5/minih/mbp idled; the CEO: «원격 손탭 많이
//    늘려도 됩니다 · 자원 새너타이징은 자원국이 해야 할 일이고 수호자와 함께».
// C: nothing owned «processes nobody needs», «which host runs the next check» or «enough hands for the ready supply».
// A: one tick: ① sanitize — kill expired/orphaned test universes by exact PID (reaper.ts) ② route — write the least-loaded local
//    host to `<state>/res/route.json` (pregate · self gate --remote read it) ③ hand-scale — when ready cells ≥ 2 × idle hands and
//    a local host has headroom, propose remote hand tabs there (sanitize → one real task PASS → enroll · tier by difficulty) to
//    RES; idle hands > 4 h → propose scale-down; no local headroom → escalate a paid VM start to OP (never started here).
import { dirname } from 'node:path';
import { pickHost, ratio, isPaid, type HostProbe } from './hosts.js';
import { browserPlan, reapBrowser, type BrowserShell, type Candidate } from '../kit/reap/browser.js';
import { gp } from './def.js';
import { countCard, dayCount, loadPaidVmCardGate, sustained, type PaidVmCardGate } from '../kit/paid-vm-card-gate/index.js';
import { planReap, type reapHostGitLocks, type Proc, type ReapCandidate, type Registration } from '../kit/reap/index.js';
import { guardianPolicyDefaults, resolveCapacityConflict, type GuardianPolicy } from '../kit/guardian-pulse/hardening.js';
import { fixed, kpiBreached, type KpiTarget } from '../kit/kpi/index.js';
import type { ButlerLevel, ButlerMemory, Case } from '../judge-butler/memory.js';

export const GUARDIAN_ID = 'guardian';
export const GUARDIAN_SEAT = 'GUARDIAN';
// KPI-OWNERS (OP 11-29 16:5x · D12): the guardian's coordinator is eln OP — the RES seat has no reader since 11-25 (ABSORBED_SEATS ·
// org map resource-supervision → OP); scale-up/down proposals and the digest go to OP. RES stays a demoter (its old authority).
export const GUARDIAN_SUPERVISOR = 'OP';
export const GUARDIAN_DEMOTERS = new Set(['RES', 'OP', 'CLAUDE-OP', 'CEO']);
// GUARDIAN-V3-SMART: every number below is an agent.yaml policy (graphs/loop-agents/guardian · def.ts gp()) — scale_ratio ·
// scale_headroom · idle_hand_scale_down_h · proposal_every_min · digest_every_min · host_load_per_cpu_max. No copy here.

import { ageHandTui, type SeatRelaunchEvent } from '../kit/stall-elan/relaunch-age.js';

export interface HandIn { readonly pid?: number; readonly seat: string; readonly host: string | null; readonly state: 'idle' | 'working' | 'no-pane'; readonly idleMs: number; readonly etimeMs?: number; readonly relaunchAtMs?: number }
export interface GuardianView {
  readonly now: Date;
  readonly probes: readonly HostProbe[];
  /** Live readers provide registry and cloud evidence on demand. In-memory callers may supply prequalified probes. */
  readonly handScaleHosts?: () => ReadonlySet<string>;
  /** host → its processes (null = could not list) */
  readonly procs: ReadonlyMap<string, readonly Proc[] | null>;
  readonly registry: ReadonlyMap<string, readonly Registration[]>;
  /** The servers were not asked for their processes: an empty `procs` then says nothing about orphans. */
  readonly unswept?: boolean;
  /** ready (yellow, unowned) cells in the target release, by difficulty */
  readonly ready: { readonly total: number; readonly p0: number } | null;
  readonly hands: readonly HandIn[] | null;
  readonly idleCpuTarget?: number;
  /** pids this tick must never touch, per host (itself and its parents) */
  readonly self?: ReadonlyMap<string, ReadonlySet<number>>;
  /** RES thresholds (YAML/code defaults when policy doc is missing · LAND-REPAIR-40385-2) */
  readonly policy?: GuardianPolicy;
  /** 연료관 verdict: an account is >= 90% (lease vs fuel contract · LAND-REPAIR-40385-2) */
  readonly fuelLow?: boolean;
  /** release cut window / reservation active (capacity wins over budget) */
  readonly cutWindow?: boolean;
  /** DETECT-TO-ACTION: «미정상화 사건» (kit/case-ledger open cases · target 0) · null/absent = unread. */
  readonly cases?: { readonly open: number; readonly overdue: number } | null;
  /** GUARDIAN-PAID-VM-CARD-GATE: guardian-paid-vm-card.yaml ⊕ ops-value overlay (absent = loaded live). */
  readonly paidVmGate?: PaidVmCardGate;
  /** The spot fleet's own last decision: how many it runs, how many it wants, and the work it can take now. */
  readonly spotFleet?: string;
  /** Recent seat-control-relaunch events and policy age window (min) for aging hand TUIs. */
  readonly relaunchEvents?: readonly SeatRelaunchEvent[];
  readonly handRelaunchFreshMin?: number;
}

export interface GuardianPorts {
  readonly memory: ButlerMemory;
  kill(host: string, cands: readonly ReapCandidate[]): { killed: number[]; skipped: number[] };
  browserShell?: BrowserShell;
  reapGitLocks?(host: string): ReturnType<typeof reapHostGitLocks>;
  writeRoute(route: { host: string | null; why: string; ranked: Array<{ host: string; ratio: number }>; at: string }): void;
  /** number = mail id · `bus:<id>` = a notice that went to the bus (kit/bus-post) · null = already sent. */
  post(key: string, to: string, body: string, kind?: string): number | string | null;
  audit(row: Record<string, unknown>): void;
  /** shared reaper lock (live: withReapLock) — kill ⊕ audit run inside it · absent = run as is */
  reapLock?<T>(fn: () => T): T;
  /** `${host}:${pid}` reaped within the window by any actor (shared reaper audit) — read inside reapLock · absent = none */
  recentReaps?(nowMs: number): ReadonlySet<string>;
}

export interface GuardianPlan {
  readonly reap: Map<string, Candidate[]>;
  readonly route: ReturnType<typeof pickHost>;
  readonly scaleUp: { readonly hosts: string[]; readonly count: number; readonly tier: 'high' | 'mid'; readonly why: string } | null;
  readonly scaleDown: string[];
  readonly idlePressure: string[];
  readonly paidEscalation: string | null;
  /** idle hands > gate.idleHandsMax with ready demand and no local room = an assignment problem (DSP), never a VM card. */
  readonly assignSignal?: string | null;
  readonly budgetHold?: string | null;
  readonly staleByAgeHands?: readonly string[];
  readonly kpi: { maxRatio: number | null; overloaded: string[]; orphansOver2h: number; unnormalized?: number | null };
}

/** 임대관 KPI «load/ncpu ≤ host_load_per_cpu_max» — a host above it is overloaded. */
const loadKpi = (target: number): KpiTarget => ({ target, dir: 'at_most' });

/** One observation → the plan. Scale evidence is read only when there is demand and measured room. */
export function planGuardian(view: GuardianView): GuardianPlan {
  const nowMs = view.now.getTime();
  const pol = view.policy ?? guardianPolicyDefaults();
  const reap = new Map<string, Candidate[]>();
  for (const [host, procs] of view.procs) if (procs) {
    const registry = view.registry.get(host) ?? [];
    const self = view.self?.get(host) ?? new Set<number>();
    reap.set(host, browserPlan(procs, registry, nowMs, self, planReap(procs, registry, nowMs, { self })));
  }
  const idlePressure: string[] = [];
  const probes = view.probes.map(p => {
    if (!p.reachable || !p.ncpu || p.load1 === null) return p;
    const ids = new Set(view.hands?.filter(h => h.host === p.host && h.state === 'idle').map(h => h.pid));
    const rows = view.procs.get(p.host) ?? [];
    const idle = rows.reduce((sum, r) => sum + (ids.has(r.pid) && r.cpu >= (view.idleCpuTarget ?? 0) && /\belanous\.mjs\b/u.test(r.command) ? r.cpu / 100 : 0), 0);
    // Load already includes runnable hands. Use observed CPU as a floor, never subtract it twice.
    const load1 = Math.max(p.load1, idle);
    if (idle > load1 / 2) idlePressure.push(`${p.host}: idle hands ${idle.toFixed(2)} cores, effective free ${(p.ncpu - load1).toFixed(2)}`);
    return { ...p, load1 };
  });
  const route = pickHost(probes);
  const measured = probes.filter(p => p.reachable && p.load1 !== null && p.ncpu);
  const LOAD_KPI = loadKpi(pol.headroom);
  const overloaded = measured.filter(p => kpiBreached(LOAD_KPI, ratio(p)) === true).map(p => p.host); // raw ratio vs target (kit/kpi)
  const maxRatio = measured.length ? Math.max(...measured.map(ratio)) : null;
  const orphansOver2h = [...reap.values()].reduce((n, c) => n + c.length, 0);
  let scaleUp: GuardianPlan['scaleUp'] = null; let paidEscalation: string | null = null; let assignSignal: string | null = null;
  const gate = view.paidVmGate ?? loadPaidVmCardGate();
  const idle = view.hands?.filter(h => h.state === 'idle').length ?? null;
  const SCALE_RATIO = pol.scaleRatio; const SCALE_HEADROOM = pol.scaleHeadroom; const IDLE_HAND_SCALE_DOWN_MS = gp('idle_hand_scale_down_h') * 3_600_000;
  if (view.ready && idle !== null && view.ready.total >= SCALE_RATIO * Math.max(1, idle)) {
    const belowLimit = measured.filter(p => !isPaid(p.host) && !p.hq && !p.reserved && ratio(p) < SCALE_HEADROOM);
    const eligible = belowLimit.length ? view.handScaleHosts?.() : undefined;
    const room = belowLimit.filter(p => !eligible || eligible.has(p.host)).sort((a, b) => ratio(a) - ratio(b));
    const want = Math.max(1, Math.ceil(view.ready.total / SCALE_RATIO) - idle);
    if (room.length) {
      const hosts: string[] = [];
      for (let i = 0; i < want; i++) hosts.push(room[i % room.length]!.host);
      scaleUp = { hosts, count: want, tier: view.ready.p0 > 0 ? 'high' : 'mid', why: `ready ${view.ready.total} ≥ ${SCALE_RATIO} × idle ${idle} · headroom ${room.map(p => `${p.host} ${ratio(p).toFixed(2)}`).join(' ')}` };
    } else if (idle <= gate.idleHandsMax) paidEscalation = `ready ${view.ready.total} ≥ ${SCALE_RATIO} × idle ${idle} but no local host under ${SCALE_HEADROOM} load/ncpu — a paid VM (res lease) is OP's call`;
  }
  // GUARDIAN-PAID-VM-CARD-GATE: idle hands next to ready cells = an assignment problem, whatever the room or the ratio (OPS-RULES 12-19)
  if (view.ready && idle !== null && view.ready.total > 0 && idle > gate.idleHandsMax) assignSignal = `유휴 손 ${idle} · 준비 칸 ${view.ready.total} — 배정 문제 (VM 아님 · 유휴 손 > ${gate.idleHandsMax})`;
  let budgetHold: string | null = null;
  if (scaleUp || paidEscalation) {
    const conflict = resolveCapacityConflict({ scaleWanted: true, fuelLow: !!view.fuelLow, cutWindow: !!view.cutWindow, p0Ready: view.ready?.p0 ?? 0 });
    if (conflict.winner === 'budget') { budgetHold = conflict.why; scaleUp = null; paidEscalation = null; }
  }
  const scaleDown = (view.hands ?? []).filter(h => h.state === 'idle' && h.idleMs >= IDLE_HAND_SCALE_DOWN_MS).map(h => h.seat);
  const freshMin = view.handRelaunchFreshMin;
  const staleByAgeHands: string[] = [];
  if (typeof freshMin === 'number' && Number.isFinite(freshMin) && freshMin >= 0) {
    for (const h of view.hands ?? []) {
      const hostProcs = h.host ? (view.procs.get(h.host) ?? null) : null;
      const proc = h.pid !== undefined ? hostProcs?.find(p => p.pid === h.pid) : undefined;
      const etimeMs = h.etimeMs ?? proc?.ageMs ?? null;
      const events = h.relaunchAtMs !== undefined
        ? [...(view.relaunchEvents ?? []), { seat: h.seat, ...(h.pid !== undefined ? { pid: h.pid } : {}), atMs: h.relaunchAtMs }]
        : view.relaunchEvents;
      const aged = ageHandTui({ seat: h.seat, pid: h.pid, etimeMs, relaunchEvents: events, nowMs, policyMaxAgeMin: freshMin });
      if (aged.staleByAge) staleByAgeHands.push(h.seat);
    }
  }
  return { reap, route, scaleUp, scaleDown, idlePressure, paidEscalation, ...(assignSignal ? { assignSignal } : {}), ...(budgetHold ? { budgetHold } : {}), ...(staleByAgeHands.length ? { staleByAgeHands } : {}), kpi: { maxRatio, overloaded, orphansOver2h, ...(view.cases !== undefined ? { unnormalized: view.cases?.open ?? null } : {}) } };
}

export interface GuardianReport {
  readonly level: ButlerLevel;
  readonly at: string;
  readonly reaped: Record<string, number>;
  readonly skipped: Record<string, number>;
  readonly gitLocks?: Record<string, ReturnType<typeof reapHostGitLocks>>;
  readonly route: string | null;
  readonly proposals: string[];
  readonly escalations: string[];
  readonly kpi: GuardianPlan['kpi'];
}

const kase = (k: Case['kind'], subject: string, why: string, now: Date, refs?: readonly string[], extra?: Record<string, unknown>): Case =>
  ({ at: now.toISOString(), kind: k, subject, why, ...(refs?.length ? { refs } : {}), decidedBy: GUARDIAN_SEAT, supervisedBy: GUARDIAN_SUPERVISOR, ...(extra ? { extra } : {}) });

/** One tick. `off` = nothing · `shadow` = plan only · `L1`/`live` = act (the voice is the only difference). */
/** `steps` = which sub-agent duties run (대식세포 sanitize · 임대관 route + scale); default all (the 15-min maintenance tick). */
export type GuardianStep = 'sanitize' | 'route' | 'scale';
export function runGuardian(view: GuardianView, ports: GuardianPorts, steps: ReadonlySet<GuardianStep> = new Set(['sanitize', 'route', 'scale'])): GuardianReport {
  const mem = ports.memory; const now = view.now; const nowMs = now.getTime();
  const level = mem.level().level;
  const plan = planGuardian(view);
  const report: GuardianReport = { level, at: now.toISOString(), reaped: {}, skipped: {}, route: plan.route.host, proposals: [], escalations: [], kpi: plan.kpi };
  if (level === 'off' || level === 'shadow') return report;
  const state = mem.readState();
  // ① sanitize — exact PID, re-verified, audited
  for (const [host, cands] of steps.has('sanitize') ? plan.reap : new Map<string, Candidate[]>()) {
    if (!cands.length) continue;
    let already = 0;
    const res = (ports.reapLock ?? (<T,>(fn: () => T) => fn()))(() => {
      // re-validate INSIDE the lock (Terra #40447 must-fix 2): the plan was computed before it — a target another actor (the
      // macrophage card) reaped in the window is skipped, so one target is signalled and audited once
      const recent = ports.recentReaps?.(now.getTime()) ?? new Set<string>();
      const todo = cands.filter(c => !recent.has(`${host}:${c.pid}`));
      already = cands.length - todo.length;
      const exact = todo.filter(c => !c.userDataDir);
      const r = exact.length ? ports.kill(host, exact) : { killed: [] as number[], skipped: [] as number[] };
      for (const c of todo) if (c.userDataDir) {
        const gone = ports.browserShell && reapBrowser(host, c, ports.browserShell);
        (gone ? r.killed : r.skipped).push(c.pid);
        if (!gone) report.escalations.push(`Browser group ${host}/${c.pgid} skipped or still present. Inspect before retrying.`);
      }
      for (const c of todo) if (r.killed.includes(c.pid)) ports.audit({ at: now.toISOString(), host, pid: c.pid, pgid: c.pgid, ageH: Math.round(c.ageMs / 3_600_000), cpu: c.cpu, why: c.why, ...(c.userDataDir ? { userDataDir: c.userDataDir, ageMs: c.ageMs } : { command: c.command.slice(0, 120) }), by: GUARDIAN_SEAT });
      return { killed: r.killed, skipped: [...r.skipped, ...cands.filter(c => recent.has(`${host}:${c.pid}`)).map(c => c.pid)] };
    });
    report.reaped[host] = res.killed.length; report.skipped[host] = res.skipped.length;
    mem.appendCase(kase('reap', host, `killed ${res.killed.length} · skipped ${res.skipped.length} (changed/gone${already ? ` · ${already} already reaped by another actor` : ''}) of ${cands.length}: ${[...new Set(cands.map(c => c.why.split(' ').slice(0, 2).join(' ')))].join(', ')}`, now, res.killed.slice(0, 20).map(p => `pid:${host}:${p}`)));
  }
  if (steps.has('sanitize') && ports.reapGitLocks) {
    const results = Object.fromEntries([...plan.reap.keys()].map(host => [host, ports.reapGitLocks!(host)]));
    Object.assign(report, { gitLocks: results });
    for (const [host, result] of Object.entries(results)) {
      if (result.removed.length || result.errors.length) {
        mem.appendCase(kase('reap', host,
          `Git locks removed ${result.removed.length} of ${result.candidates.length} · errors ${result.errors.length}`,
          now, undefined, { ...result }));
      }
    }
  }
  // ② route
  if (steps.has('route')) ports.writeRoute({ ...plan.route, at: now.toISOString() });
  if (steps.has('route') && plan.route.host) mem.appendCase(kase('route', plan.route.host, plan.route.why, now));
  // ③ hand-scale (proposals within rights · paid VM escalated)
  const PROPOSAL_EVERY_MS = gp('proposal_every_min') * 60_000; const IDLE_H = gp('idle_hand_scale_down_h');
  const hourly = (key: string) => { const at = state.sent[key]; return !at || nowMs - Date.parse(at) >= PROPOSAL_EVERY_MS; };
  if (steps.has('scale') && plan.idlePressure.length && hourly('idle-pressure')) {
    const id = ports.post('idle-pressure:' + now.toISOString().slice(0, 13), GUARDIAN_SUPERVISOR,
      '[WATCH] Idle hand CPU dominates host load. Check seat parking and active leases. ' + plan.idlePressure.join(' · '), 'incident');
    if (id !== null) { state.sent['idle-pressure'] = now.toISOString(); report.escalations.push('idle-pressure#' + id); }
  }
  if (steps.has('scale') && plan.scaleUp && hourly('scale-up')) {
    const s = plan.scaleUp;
    const body = `[수호자 · 손 늘리기 제안] ${s.why}. 원격 손 탭 ${s.count}개: ${s.hosts.join(', ')} · 모델 등급 ${s.tier}(P0 칸 있으면 high). 절차 = 새너타이즈(eln res reap --apply --host <h>) → 실제 작업 1회 PASS → 편입(memory resource-onboard-verify-first). 수호자는 제안만 — 탭 기동은 RES.`;
    const id = ports.post(`scale-up:${now.toISOString().slice(0, 13)}`, GUARDIAN_SUPERVISOR, body, 'request');
    if (id !== null) { state.sent['scale-up'] = now.toISOString(); report.proposals.push(`scale-up#${id}`); mem.appendCase(kase('hand-propose', s.hosts.join(','), s.why, now, [`msg:${id}`])); }
  }
  if (steps.has('scale') && plan.budgetHold && hourly('budget-hold')) {
    state.sent['budget-hold'] = now.toISOString();
    mem.appendCase(kase('hand-propose', 'held', `scale-up held by the lease-vs-fuel contract: ${plan.budgetHold}`, now));
  }
  if (steps.has('scale') && plan.scaleDown.length && hourly('scale-down')) {
    const id = ports.post(`scale-down:${now.toISOString().slice(0, 13)}`, GUARDIAN_SUPERVISOR, `[수호자 · 손 줄이기 제안] ${IDLE_H}h 넘게 유휴: ${plan.scaleDown.slice(0, 12).join(', ')} — 닫기 전 몫 이관(seat-close-needs-ownership-handoff).`, 'request');
    if (id !== null) { state.sent['scale-down'] = now.toISOString(); report.proposals.push(`scale-down#${id}`); mem.appendCase(kase('hand-scale-down', plan.scaleDown.join(','), `idle > ${IDLE_H}h`, now, [`msg:${id}`])); }
  }
  // GUARDIAN-PAID-VM-CARD-GATE: idle hands → one DSP «배정 문제» signal per window (the DSP assign door · pulse.ts assign-proposal)
  const gate = view.paidVmGate ?? loadPaidVmCardGate();
  const every = (key: string, min: number) => { const at = state.sent[key]; return !at || nowMs - Date.parse(at) >= min * 60_000; };
  if (steps.has('scale') && plan.assignSignal && every('assign-signal', gate.assignSignalEveryMin)) {
    const id = ports.post(`guardian-assign:${now.toISOString().slice(0, 16)}`, 'DSP', `[수호자 → DSP · 배정 문제] ${plan.assignSignal} — 준비 칸을 쉬는 손에 배정 (유료 VM 카드는 내지 않음)`, 'request');
    if (id !== null) { state.sent['assign-signal'] = now.toISOString(); report.proposals.push(`assign#${id}`); mem.appendCase(kase('hand-propose', 'DSP', plan.assignSignal, now, [`msg:${id}`])); }
  }
  // The OP VM card only when idle ≤ max ∧ ready > ready_min held ≥ sustain_min (first-seen kept in state) · ≤ per_day_max per KST day.
  // The standing-no → spot ladder keeps its old trigger (no sustain · no ready_min — OP 12-19 «스팟 적극 · 수호자 통제»).
  const vmCond = steps.has('scale') && !!plan.paidEscalation && (view.ready?.total ?? 0) > gate.readyMin;
  const held = steps.has('scale') ? sustained(state.sent, vmCond, now, gate) : { ok: false, heldMin: 0 };
  if (steps.has('scale') && plan.paidEscalation) {
    // fileMemory lives at <stateRoot>/loop-agents/<agent>; both ledgers share that instance root.
    const stateRoot = dirname(dirname(mem.root));
    const { DecisionLedger } = require('../decisions/decision-ledger.js') as typeof import('../decisions/decision-ledger.js');
    const ledger = new DecisionLedger({ stateDir: stateRoot });
    const defaultHours = gp('paid_vm_standing_default_h');
    let standing: ReturnType<typeof ledger.paidVmStanding> = null;
    try {
      const localOverload = view.probes.some(p => plan.kpi.overloaded.includes(p.host) && !isPaid(p.host) && !p.hq && !p.reserved);
      if (vmCond && localOverload) standing = ledger.paidVmStanding(now, defaultHours);
    } catch (error) {
      if (hourly('paid-standing-read-error')) {
        const why = error instanceof Error ? error.message : String(error);
        mem.appendCase(kase('paid-escalate', 'standing-read-error', why, now));
        state.sent['paid-standing-read-error'] = now.toISOString();
      }
    }
    let spotUnavailable = false;
    if (standing && hourly('paid-spot')) {
      const { openTriggerRegistry, requestFire } = require('../loops/trigger-registry.js') as typeof import('../loops/trigger-registry.js');
      const graph = 'guardian-spot-workers';
      try {
        const db = openTriggerRegistry(stateRoot);
        try {
          const trigger = db.query('SELECT stage FROM graph_trigger_registry WHERE graph_id = ?').get(graph) as { stage: string } | null;
          if (!trigger || trigger.stage === 'retired') spotUnavailable = true;
          else {
            const queued = requestFire(db, graph, now, `paid-escalate:standing-no → spot (${standing.ref})`);
            if (queued) {
              state.sent['paid-spot'] = now.toISOString();
              mem.appendCase(kase('paid-escalate', 'standing-no → spot', plan.paidEscalation, now, [standing.ref, `${graph}:${queued.window}`]));
            }
          }
        } finally { db.close(); }
      } catch (error) {
        spotUnavailable = true;
        mem.appendCase(kase('paid-escalate', 'spot-trigger-error', error instanceof Error ? error.message : String(error), now));
      }
    }
    if ((!standing || spotUnavailable) && vmCond && held.ok && hourly('paid') && dayCount(state.sent, now) < gate.perDayMax) {
      const id = ports.post(`paid-vm:${now.toISOString().slice(0, 13)}`, 'OP', `[수호자 → OP · 유료 VM 판단] ${plan.paidEscalation}. 수호자는 유료 VM 을 켜지 않는다 — eln res lease request --host <vm> 은 OP 결정.`, 'request');
      if (id !== null) { state.sent['paid'] = now.toISOString(); countCard(state.sent, now); report.escalations.push(`paid#${id}`); mem.appendCase(kase('paid-escalate', 'OP', plan.paidEscalation, now, [`msg:${id}`])); }
    }
  }
  // report: RES digest at most every 30 min, only when something moved
  const moved = Object.values(report.reaped).reduce((a, b) => a + b, 0) + report.proposals.length + report.escalations.length;
  if (moved && (!state.lastDigestAt || nowMs - Date.parse(state.lastDigestAt) >= gp('digest_every_min') * 60_000)) {
    ports.post(`guardian-digest:${now.toISOString().slice(0, 16)}`, GUARDIAN_SUPERVISOR,
      `[수호자 · 30분] 정리 ${Object.entries(report.reaped).map(([h, n]) => `${h} ${n}`).join(' · ') || '0'} · 경로 ${plan.route.host ?? '?'} · 과부하 ${plan.kpi.overloaded.join(',') || '없음'} (최대 load/ncpu ${fixed(plan.kpi.maxRatio)})${plan.kpi.unnormalized !== undefined ? ` · 미정상화 사건 ${plan.kpi.unnormalized ?? '?'}(목표 0)` : ''} · 제안 ${report.proposals.length} · OP 올림 ${report.escalations.length} — eln loop guardian status`, 'status');
    state.lastDigestAt = now.toISOString();
  }
  state.lastTickAt = now.toISOString();
  mem.writeState(state);
  return report;
}
