import { costOrder, type CostOrder } from '../kit/flow-council/cost-order.js';
/**
 * GUARDIAN-VM-AUTOSCALE-ONOFF (0.4.5 P0 · 대표 12-03 23:48 «노는 VM 끄고 부하 늘면 더 켜라») — node bodies of the
 * `guardian-vm-autoscale` graph (graphs/triggers/guardian-vm-autoscale.yaml). Every number: graphs/policies/guardian-vm-autoscale.yaml.
 *
 *   facts  (code)      vm-roster snapshot (running cloud VMs · table · protect · $/h) ⊕ guardian host facts (load1 · ncpu · hq) ⊕
 *                      stage-slots snapshot (waitPerSlot · blocked) ⊕ leases ⊕ month-to-date VM spend → {root}/vm-autoscale/facts.json
 *   guard  (code)      idle clocks · pressure clock · candidates (stop: idle ≥ idle_min · start: a startable cloud VM (start_role) stopped under
 *                      sustained pressure) · denials: protect · hq · keep lease · active lease · vm-stop-guard lanes (actuator
 *                      `stop-guard`) · cooldown · budget · start host not stopped → candidates.json ⊕ one events.jsonl row per deny
 *   decide (decision)  Jev closed choice stop | keep | start (kit/jev-decide site guardian.vm-autoscale) with its confidence ·
 *                      below the site threshold → keep · Jev away → the rule proposal (decidedBy rule-fallback) · a choice the
 *                      guard did not allow → keep → decision.json · outcome stop | start | keep
 *   act    (code)      RES actuator start|stop (cloud-vm.sh --apply · meter ledger · PROTECT/keep-on refused) — live by default (no shadow ·
 *                      대표 01:30): a refused stop is held · a failed start → the next startable VM in the same run (edge next → guard)
 *   verify (verify)    actuator `state` (cloud-vm.sh status) = the wanted state, else one guardian incident
 *   report (code)      last.json (the graph goal) ⊕ ledger line
 *
 * 세 얼굴: 관측 = facts.json · candidates.json · decision.json · events.jsonl · last.json / 판단 근거 = the policy ⊕ the guards ⊕
 *          Jev probabilities / 수복과 인계 = one VM action per window · cooldown · verify incident to GUARDIAN (card OP).
 */
import { fixedApproved, fixedEvidence, type FixedEvidence } from './fixed-evidence.js';
import type { StageSlots } from './spot-workers.js';
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import type { JevQuestion } from '../decide/jev.js';
import type { JevDecideDeps } from '../kit/jev-decide/index.js';
import { seatStateRoot } from '../seat/seat-identity.js';
import { loadLeases, resRoot, type Lease } from './burst.js';
import { resolveVmCap } from '../kit/ops-values/reader.js';
import { kstDay, LIVE_STATES, loadVmRosterPolicy, type VmRow } from './vm-roster.js';

const HERE = dirname(fileURLToPath(import.meta.url));
export const vmAutoscalePolicyPath = (repo = resolve(HERE, '..', '..')): string => join(repo, 'graphs', 'policies', 'guardian-vm-autoscale.yaml');
const DEFAULT_ACTUATOR = join(HERE, '..', '..', 'scripts', 'res', 'res-actuator.sh');

// ── policy ──────────────────────────────────────────────────────────────────────────────────────────────────────────
export interface VmAutoscalePolicy {
  idle: { loadPerCpuMax: number; idleMin: number };
  pressure: { stages: string[]; waitPerSlotMin: number; hostLoadPerCpuMin: number; sustainMin: number };
  /** host role (guardian ledger) of the stopped cloud VMs the guardian may start */
  startRole: string;
  cooldownMin: number;
  /** a stop cloud-vm.sh refused (keep-on label …) is not asked again for this long */
  refusedHoldMin: number;
  /** cloud-meter `source` values of starts the system made — only those VMs may be stopped here (a human's VM needs a lease/handover) */
  systemStartSources: string[];
  maxFactAgeMin: number;
  budget: { monthlyKrw: number; krwPerUsd: number; startHorizonH: number };
  decide: { jevSite: string; ruleFallback: boolean };
  protect: string[];
  incident: { owner: string; coordinator: string; severity: string };
}

type Rec = Record<string, unknown>;
const recOf = (v: unknown, where: string): Rec => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`guardian-vm-autoscale policy: ${where} must be a mapping`);
  return v as Rec;
};
const numOf = (o: Rec, k: string, where: string, positive = false): number => {
  const v = o[k];
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || (positive && v === 0)) throw new Error(`guardian-vm-autoscale policy: ${where}.${k} must be a ${positive ? 'positive' : 'non-negative'} number`);
  return v;
};
const listOf = (v: unknown, where: string, allowEmpty = false): string[] => {
  if (!Array.isArray(v) || (!allowEmpty && v.length === 0) || v.some(x => typeof x !== 'string' || !x)) throw new Error(`guardian-vm-autoscale policy: ${where} must be a ${allowEmpty ? '' : 'non-empty '}string list`);
  return v as string[];
};
const strOf = (o: Rec, k: string, where: string): string => {
  const v = o[k];
  if (typeof v !== 'string' || !v) throw new Error(`guardian-vm-autoscale policy: ${where}.${k} must be a non-empty string`);
  return v;
};

/** Strict loader — a missing or malformed field throws (the graph fails; it never acts on guessed numbers). */
export function parseVmAutoscalePolicy(text: string, stateRoot?: string): VmAutoscalePolicy {
  const d = recOf(parseYaml(text), 'root');
  if (d.schema !== 1) throw new Error('guardian-vm-autoscale policy: schema must be 1');
  const idle = recOf(d.idle, 'idle'); const pr = recOf(d.pressure, 'pressure'); const b = recOf(d.budget, 'budget');
  const de = recOf(d.decide, 'decide'); const inc = recOf(d.incident, 'incident');
  if (typeof de.rule_fallback !== 'boolean') throw new Error('guardian-vm-autoscale policy: decide.rule_fallback must be a boolean');
  return {
    idle: { loadPerCpuMax: numOf(idle, 'load_per_cpu_max', 'idle'), idleMin: numOf(idle, 'idle_min', 'idle', true) },
    pressure: { stages: listOf(pr.stages, 'pressure.stages'), waitPerSlotMin: numOf(pr, 'wait_per_slot_min', 'pressure', true),
      hostLoadPerCpuMin: numOf(pr, 'host_load_per_cpu_min', 'pressure', true), sustainMin: numOf(pr, 'sustain_min', 'pressure') },
    startRole: strOf(d, 'start_role', 'root'),
    cooldownMin: numOf(d, 'cooldown_min', 'root'),
    refusedHoldMin: numOf(d, 'refused_hold_min', 'root', true),
    systemStartSources: listOf(recOf(d.ownership, 'ownership').system_start_sources, 'ownership.system_start_sources'),
    maxFactAgeMin: numOf(d, 'max_fact_age_min', 'root', true),
    budget: { monthlyKrw: numOf({ ...b, monthly_krw: resolveVmCap(b.monthly_krw, stateRoot) }, 'monthly_krw', 'budget', true), krwPerUsd: numOf(b, 'krw_per_usd', 'budget', true), startHorizonH: numOf(b, 'start_horizon_h', 'budget') },
    decide: { jevSite: strOf(de, 'jev_site', 'decide'), ruleFallback: de.rule_fallback },
    protect: listOf(d.protect, 'protect'),
    incident: { owner: strOf(inc, 'owner', 'incident'), coordinator: strOf(inc, 'coordinator', 'incident'), severity: strOf(inc, 'severity', 'incident') },
  };
}
export function loadVmAutoscalePolicy(path = vmAutoscalePolicyPath(), stateRoot?: string): VmAutoscalePolicy { return parseVmAutoscalePolicy(readFileSync(path, 'utf8'), stateRoot); }

// ── facts ───────────────────────────────────────────────────────────────────────────────────────────────────────────
export interface HostLoad {
  host: string; ncpu: number | null; load1: number | null; loadAt: string | null; hq: boolean; healthy: boolean; gate: boolean;
  /** the policy start_role ⊕ paid and approved ⊕ not HQ (guardian ledger) — a start candidate when it is a stopped cloud VM of the host table */
  startable?: boolean;
  /** resource-facts classification; a preemptible host is live capacity, not fixed capacity. */
  preemptible?: boolean;
  justification?: FixedEvidence;
}
export interface StageWait { localRoom?: number; queueDepth?: number; localUnknown?: boolean; signalAgeMin?: number; stage: string; waitPerSlot: number | null; blocked: string | null }
export interface AutoscaleFacts {
  at: string;
  /** vm-roster snapshot time (null = no snapshot) */
  snapshotAt: string | null;
  stageSlotsAt: string | null;
  vms: VmRow[];
  hosts: HostLoad[];
  stages: StageWait[];
  leases: Lease[];
  committedUsd?: number;
  monthSpendUsd: number;
  /** $/h of the start-pool hosts (cloud-vm.sh map ⊕ cloud-rates.tsv) · null = unknown */
  startRates: Record<string, number | null>;
  /** who started each running VM (cloud meter ledger) — a VM a human started is never stopped here without ownership */
  owners?: Record<string, { source: string; at: string }>;
}

export interface ClockState {
  idleSince: Record<string, string>;
  pressureSince: string | null;
  lastAction: Record<string, { action: 'stop' | 'start'; at: string }>;
  /** a start that failed (cloud capacity · credentials · quota) — that host is skipped for cooldown_min, the next one is tried */
  failedStart?: Record<string, { at: string; why: string }>;
  /** a stop cloud-vm.sh refused (keep-on label · PROTECT · aws1 hold) — held for refused_hold_min, never retried every window */
  refused?: Record<string, { at: string; why: string }>;
}
export const emptyClock = (): ClockState => ({ idleSince: {}, pressureSince: null, lastAction: {}, failedStart: {}, refused: {} });

/** The last confirmed start per host in the cloud meter ledger (OP/cloud-meter.jsonl · cloud-vm.sh writes it): who started it. */
export function startOwners(meterJsonl: string): Record<string, { source: string; at: string }> {
  const out: Record<string, { source: string; at: string }> = {};
  for (const l of meterJsonl.split('\n')) {
    if (!l.trim()) continue;
    try {
      const r = JSON.parse(l) as { host?: string; action?: string; result?: string; source?: string; ts?: string };
      if (r.host && r.action === 'start' && r.result === 'confirmed') out[r.host] = { source: String(r.source ?? 'unknown'), at: String(r.ts ?? '') };
    } catch { /* a torn line */ }
  }
  return out;
}

const minutesBetween = (a: Date, b: Date): number => (a.getTime() - b.getTime()) / 60_000;
const parseTs = (s: string | null | undefined): Date | null => { if (!s) return null; const d = new Date(s); return Number.isNaN(d.getTime()) ? null : d; };
const isLive = (s: string): boolean => (LIVE_STATES as readonly string[]).includes(s);

/** load1/ncpu of a host from fresh guardian facts, else the vm-roster ssh signal (`load5/cpu=NN%`) · null = unmeasured. */
export function loadPerCpu(host: string, facts: AutoscaleFacts, pol: VmAutoscalePolicy, now: Date): number | null {
  const h = facts.hosts.find(x => x.host === host);
  const at = parseTs(h?.loadAt ?? null);
  if (h && h.load1 !== null && h.ncpu && h.ncpu > 0 && at && minutesBetween(now, at) <= pol.maxFactAgeMin) return h.load1 / h.ncpu;
  const sig = facts.vms.find(v => v.host === host)?.signal ?? '';
  const m = /load5\/cpu=(\d+)%/.exec(sig);
  return m ? Number(m[1]) / 100 : null;
}

/** Pressure now: a stage blocked on host room with waitPerSlot ≥ the line, or the healthy non-HQ gate hosts' mean load ≥ the line. */
export function pressureNow(facts: AutoscaleFacts, pol: VmAutoscalePolicy, now: Date): { on: boolean; why: string } {
  const stale = !parseTs(facts.stageSlotsAt) || minutesBetween(now, parseTs(facts.stageSlotsAt)!) > pol.maxFactAgeMin;
  const waits = stale ? [] : facts.stages.filter(s => pol.pressure.stages.includes(s.stage) && s.blocked === 'host-room' && (s.waitPerSlot ?? 0) >= pol.pressure.waitPerSlotMin);
  const gates = facts.hosts.filter(h => h.gate && h.healthy && !h.hq).map(h => loadPerCpu(h.host, facts, pol, now)).filter((x): x is number => x !== null);
  const mean = gates.length ? gates.reduce((a, b) => a + b, 0) / gates.length : null;
  const hot = mean !== null && mean >= pol.pressure.hostLoadPerCpuMin;
  const parts = [
    ...waits.map(s => `${s.stage} wait/slot ${s.waitPerSlot} · host-room`),
    ...(mean !== null ? [`gate load/cpu ${Math.round(mean * 100)}%${hot ? ' ≥ ' + Math.round(pol.pressure.hostLoadPerCpuMin * 100) + '%' : ''}`] : []),
    ...(stale ? ['stage-slots stale'] : []),
  ];
  return { on: waits.length > 0 || hot, why: parts.join(' · ') || 'no signal' };
}

// ── guard ───────────────────────────────────────────────────────────────────────────────────────────────────────────
export interface Candidate {
  host: string; action: 'stop' | 'start'; due: boolean; why: string;
  allowed: boolean; deny?: string; idleMin?: number; hourlyUsd?: number | null;
}
export interface GuardPorts {
  /** vm-stop-guard (land · ratchet · tsc · gate · rehearsal lanes): ok = allow · line = its result line */
  stopGuard(host: string): { ok: boolean; line: string };
  /** the cloud state of a host now (cloud-vm.sh status) · null = probe failed */
  cloudState(host: string): string | null;
}

function activeLease(leases: readonly Lease[], host: string, now: Date): Lease | null {
  return leases.find(l => l.host === host && !l.local && ['requested', 'active', 'draining'].includes(l.state)
    && (l.state === 'requested' || !l.endsAt || (parseTs(l.endsAt) ?? now) >= now)) ?? null;
}

/** Candidates ⊕ guards. Mutates `clock` (idle clocks · pressure clock). Pure apart from the two ports. */
export function guardAutoscale(facts: AutoscaleFacts, clock: ClockState, pol: VmAutoscalePolicy, now: Date, ports: GuardPorts, order?: CostOrder): { candidates: Candidate[]; pressure: { on: boolean; sustained: boolean; why: string } } {
  const out: Candidate[] = [];
  const protectedHost = (v: Pick<VmRow, 'host' | 'name' | 'protect'>) => v.protect || pol.protect.includes(v.host) || pol.protect.includes(v.name);
  const hqHosts = new Set(facts.hosts.filter(h => h.hq).map(h => h.host));
  const cooling = (host: string): string | null => {
    const last = clock.lastAction[host]; const at = parseTs(last?.at);
    return last && at && minutesBetween(now, at) < pol.cooldownMin ? `cooldown (${last.action} ${Math.round(minutesBetween(now, at))}/${pol.cooldownMin}분)` : null;
  };
  const held = (rec: Record<string, { at: string; why: string }> | undefined, host: string, min: number, word: string): string | null => {
    const r = rec?.[host]; const at = parseTs(r?.at);
    return r && at && minutesBetween(now, at) < min ? `${word}: ${r.why} (${Math.round(minutesBetween(now, at))}/${min}분)` : null;
  };
  const p = pressureNow(facts, pol, now);
  const stageAge = minutesBetween(now, parseTs(facts.stageSlotsAt) ?? new Date(0));
  const waitingOnStage = p.on && (stageAge < 0 || stageAge > pol.maxFactAgeMin || facts.stages.some(s =>
    pol.pressure.stages.includes(s.stage) && s.blocked === 'host-room' && (s.waitPerSlot ?? 0) >= pol.pressure.waitPerSlotMin));
  const fixedHosts = new Set(facts.hosts.filter(h => h.startable && !h.preemptible).map(h => h.host));
  const fixed = facts.vms.filter(v => isLive(v.status) && v.inMap && !protectedHost(v) && !hqHosts.has(v.host) && fixedHosts.has(v.host));
  const need = (h: HostLoad | undefined, extra: boolean) => {
    const j = h?.justification;
    const age = minutesBetween(now, parseTs(facts.stageSlotsAt) ?? new Date(0));
    if (!fixedApproved(j, now, extra) || age < 0 || age > pol.maxFactAgeMin) return false;
    return facts.stages.some(s => (s.stage === j!.workKind || (j!.workKind === 'gate' && ['test', 'land'].includes(s.stage)))
      && pol.pressure.stages.includes(s.stage) && !s.localUnknown && s.blocked !== 'no-signal'
      && (s.signalAgeMin ?? 0) >= 0 && (s.signalAgeMin ?? 0) + age <= pol.maxFactAgeMin
      && Number.isSafeInteger(s.localRoom) && s.localRoom! >= 0 && Number.isSafeInteger(s.queueDepth) && s.queueDepth! > s.localRoom!);
  };
  const live = new Set<string>();
  // stop side: running, in the table, not azure (no ssh signal)
  for (const v of facts.vms) {
    if (!isLive(v.status) || !v.inMap || v.provider === 'azure') continue;
    live.add(v.host);
    // idle = the guardian's OWN fresh load fact only (world facts off · a host mid-resize = unmeasured = never stopped)
    const fact = facts.hosts.find(h => h.host === v.host); const factAt = parseTs(fact?.loadAt ?? null);
    const fresh = fact && fact.load1 !== null && fact.ncpu && fact.ncpu > 0 && factAt && minutesBetween(now, factAt) <= pol.maxFactAgeMin;
    const lpc = fresh ? fact!.load1! / fact!.ncpu! : null;
    const idleNow = lpc !== null && lpc < pol.idle.loadPerCpuMax;
    if (!idleNow) { delete clock.idleSince[v.host]; continue; }
    const first = parseTs(clock.idleSince[v.host]) ?? now; clock.idleSince[v.host] = first.toISOString();
    const idleMin = Math.round(minutesBetween(now, first));
    const due = idleMin >= pol.idle.idleMin || !!order?.drain.includes(v.host);
    const c: Candidate = { host: v.host, action: 'stop', due, idleMin, hourlyUsd: v.hourlyUsd, allowed: false,
      why: `load/cpu ${Math.round(lpc * 100)}% < ${Math.round(pol.idle.loadPerCpuMax * 100)}% · idle ${idleMin}/${pol.idle.idleMin}분` };
    const lease = activeLease(facts.leases, v.host, now);
    const owner = facts.owners?.[v.host];
    const deny = protectedHost(v) ? 'protect'
      : hqHosts.has(v.host) ? 'hq'
      : lease && String(lease.reason ?? '').startsWith('keep:') ? `keep lease ~${lease.endsAt ?? '?'}`
      : lease ? `active lease ${lease.id} (${lease.requester})`
      : !owner || !pol.systemStartSources.includes(owner.source) ? `not ours: started by ${owner?.source ?? 'unknown'} — a human VM needs a lease/handover`
      : !due ? 'not idle long enough'
      : p.on && (!fact?.startable || waitingOnStage) ? `work is waiting (${p.why}) — no stop under pressure`
      : held(clock.refused, v.host, pol.refusedHoldMin, 'cloud-vm refused')
      ?? cooling(v.host);
    if (deny) { out.push({ ...c, deny }); continue; }
    const g = ports.stopGuard(v.host);
    out.push(g.ok ? { ...c, allowed: true } : { ...c, deny: `vm-stop-guard: ${g.line}` });
  }
  for (const h of Object.keys(clock.idleSince)) if (!live.has(h)) delete clock.idleSince[h];

  // start side: sustained pressure → the first start-pool host that is stopped
  if (p.on) clock.pressureSince = (parseTs(clock.pressureSince) ?? now).toISOString(); else clock.pressureSince = null;
  const sustainedFor = clock.pressureSince ? minutesBetween(now, new Date(clock.pressureSince)) : 0;
  const sustained = p.on && sustainedFor >= pol.pressure.sustainMin;
  if (p.on) {
    const budgetUsd = pol.budget.monthlyKrw / pol.budget.krwPerUsd;
    for (const host of Object.keys(facts.startRates)) {
      // already running: in the roster snapshot, or the guardian measured its load recently (a cloud probe the roster missed)
      const fact = facts.hosts.find(h => h.host === host); const at = parseTs(fact?.loadAt ?? null);
      if (live.has(host) || (fact?.load1 != null && at && minutesBetween(now, at) <= pol.maxFactAgeMin)) continue;
      const rate = facts.startRates[host] ?? null;
      const c: Candidate = { host, action: 'start', due: sustained, hourlyUsd: rate, allowed: false,
        why: `${p.why} · ${Math.round(sustainedFor)}/${pol.pressure.sustainMin}분` };
      const horizon = rate === null ? null : facts.monthSpendUsd + rate * pol.budget.startHorizonH;
      const cost = rate === null ? null : (facts.committedUsd ?? facts.monthSpendUsd) + rate * Math.max(pol.budget.startHorizonH,
        (require('./spot-workers.js') as typeof import('./spot-workers.js')).hoursLeftInMonth(now));
      let deny: string | null = pol.protect.includes(host) ? 'protect'
        : order?.usable?.pregate.length ? 'Idle paid gate capacity'
        : !sustained ? 'pressure not sustained'
        : !need(fact, fixed.length > 0) ? 'Fixed VM needs local deficit, current spot-unfit evidence and a major reason for additional capacity'
        : rate === null ? 'rate unknown (cloud-rates.tsv) — budget cannot be checked'
        : horizon! > budgetUsd ? `budget: $${horizon!.toFixed(0)} > $${budgetUsd.toFixed(0)} (월 ${pol.budget.monthlyKrw}원)`
        : cost! > budgetUsd ? `budget: $${cost!.toFixed(0)} > $${budgetUsd.toFixed(0)} (월 ${pol.budget.monthlyKrw}원)`
        : held(clock.failedStart, host, pol.cooldownMin, 'start failed')
        ?? cooling(host);
      if (!deny) {
        const st = ports.cloudState(host);
        if (st !== 'stopped') deny = `cloud state ${st ?? 'probe-failed'} (start needs stopped)`;
      }
      out.push(deny ? { ...c, deny } : { ...c, allowed: true });
      if (!deny) break; // one start candidate per window
    }
  }
  return { candidates: out, pressure: { on: p.on, sustained, why: p.why } };
}

/** The rule proposal: an allowed start wins (work waits), else the longest-idle allowed stop, else keep. */
export function ruleProposal(cands: readonly Candidate[]): { choice: 'stop' | 'start' | 'keep'; host: string | null; why: string } {
  const start = cands.find(c => c.action === 'start' && c.allowed);
  if (start) return { choice: 'start', host: start.host, why: start.why };
  const stop = cands.filter(c => c.action === 'stop' && c.allowed).sort((a, b) => (b.idleMin ?? 0) - (a.idleMin ?? 0) || a.host.localeCompare(b.host))[0];
  if (stop) return { choice: 'stop', host: stop.host, why: stop.why };
  return { choice: 'keep', host: null, why: 'no allowed candidate' };
}

// ── decide ──────────────────────────────────────────────────────────────────────────────────────────────────────────
export interface AutoscaleDecision {
  choice: 'stop' | 'start' | 'keep'; host: string | null; confidence: number | null;
  decidedBy: 'jev' | 'jev-low-confidence' | 'jev-not-allowed' | 'rule-fallback' | 'no-candidate';
  rule: { choice: 'stop' | 'start' | 'keep'; host: string | null; why: string };
  jev?: { ok: boolean; reason?: string; probabilities?: Record<string, number>; model?: string };
  why: string;
}
/** One closed question to Jev: returns {ok, probabilities} or {ok:false, reason} (the kit never throws). */
export type JevAsk = (state: unknown) => Promise<{ ok: true; probabilities: Record<string, number>; threshold: number; model: string } | { ok: false; reason: string; threshold: number }>;

export async function decideAutoscale(cands: readonly Candidate[], facts: AutoscaleFacts, pressure: { on: boolean; why: string }, pol: VmAutoscalePolicy, ask: JevAsk): Promise<AutoscaleDecision> {
  const rule = ruleProposal(cands);
  const allowed = { stop: ruleProposal(cands.filter(c => c.action === 'stop')).host, start: ruleProposal(cands.filter(c => c.action === 'start')).host };
  if (rule.choice === 'keep') return { choice: 'keep', host: null, confidence: null, decidedBy: 'no-candidate', rule, why: rule.why };
  const state = {
    facts: cands.map(c => ({ host: c.host, action: c.action, allowed: c.allowed, why: c.why, deny: c.deny ?? null, idleMin: c.idleMin ?? null, hourlyUsd: c.hourlyUsd ?? null })),
    pressure, allowed, rule, monthSpendUsd: Math.round(facts.monthSpendUsd), monthlyBudgetUsd: Math.round(pol.budget.monthlyKrw / pol.budget.krwPerUsd),
  };
  const r = await ask(state);
  if (!r.ok) {
    if (pol.decide.ruleFallback) return { choice: rule.choice, host: rule.host, confidence: null, decidedBy: 'rule-fallback', rule, jev: { ok: false, reason: r.reason }, why: `Jev ${r.reason} → rule: ${rule.why}` };
    return { choice: 'keep', host: null, confidence: null, decidedBy: 'rule-fallback', rule, jev: { ok: false, reason: r.reason }, why: `Jev ${r.reason} · rule fallback off → keep` };
  }
  let word: string | null = null; let p = 0;
  for (const [w, v] of Object.entries(r.probabilities)) if (Number.isFinite(v) && v > p) { word = w; p = v; }
  const jev = { ok: true, probabilities: r.probabilities, model: r.model };
  if (!word || p < r.threshold) return { choice: 'keep', host: null, confidence: p, decidedBy: 'jev-low-confidence', rule, jev, why: `Jev top ${word ?? '-'} ${p.toFixed(2)} < ${r.threshold}` };
  if (word === 'keep') return { choice: 'keep', host: null, confidence: p, decidedBy: 'jev', rule, jev, why: `Jev keep ${p.toFixed(2)}` };
  if (word !== 'stop' && word !== 'start') return { choice: 'keep', host: null, confidence: p, decidedBy: 'jev-not-allowed', rule, jev, why: `Jev answered off-menu ${word}` };
  const host = allowed[word];
  if (!host) return { choice: 'keep', host: null, confidence: p, decidedBy: 'jev-not-allowed', rule, jev, why: `Jev ${word} ${p.toFixed(2)} but the guard allowed no ${word}` };
  return { choice: word, host, confidence: p, decidedBy: 'jev', rule, jev, why: `Jev ${word} ${host} ${p.toFixed(2)}` };
}

/** Jev through the ONE kit (site row in graphs/policies/jev-sites.yaml). */
export function kitJevAsk(site: string, deps: JevDecideDeps = {}): JevAsk {
  return async (state) => {
    const kit = await import('../kit/jev-decide/index.js');
    let row;
    try { row = kit.jevSite(site, deps.table ?? kit.readJevSites()); } catch { return { ok: false, reason: 'no-site-row', threshold: 1 }; }
    const q = row.questions.action as JevQuestion | undefined;
    if (!q || q.type !== 'choice' || !('criteria' in q)) return { ok: false, reason: 'no-question', threshold: row.threshold };
    const r = await kit.jevDecide({ site: row, state, questions: { action: q } }, deps);
    if (!r.ok) return { ok: false, reason: r.reason, threshold: row.threshold };
    const a = r.response.answers.action;
    const probabilities = a?.probabilities ?? (a?.choice ? { [a.choice]: typeof a.confidence === 'number' ? a.confidence : 1 } : {});
    return { ok: true, probabilities, threshold: row.threshold, model: r.model };
  };
}

// ── graph nodes ─────────────────────────────────────────────────────────────────────────────────────────────────────
type ActResult = { status: number | null; stdout: string; stderr: string };
export interface AutoscaleDeps {
  restartBridge?(host: string): { allowed: boolean; bridge?: import('./supply-value.js').Bridge; why?: string };
  now: Date;
  root: string;
  seatState: string;
  stateRoot: string;
  policy: VmAutoscalePolicy;
  actuate(step: string, host: string, tag: string): ActResult;
  /** guardian host facts (resource-facts) */
  hostFacts(): HostLoad[];
  stageSlots?(): StageSlots;
  leases(): Lease[];
  jev: JevAsk;
  incident: { raise(input: { key: string; owner: string; coordinator: string; severity: string; detail: string; by: string; refs: string[] }, now: Date): string } | null;
  /** the cloud meter ledger text (OP/cloud-meter.jsonl) — who started each VM · '' = unknown (no stop) */
  meterLedger(): string;
  /** vm-roster cost sample period in minutes (graphs/policies/vm-roster.yaml) */
  rosterSampleMin(): number;
}
type Out = Record<string, unknown> & { outcome: string };

const dirOf = (d: AutoscaleDeps): string => join(d.root, 'vm-autoscale');
function readJson<T>(p: string, fb: T): T { if (!existsSync(p)) return fb; try { return JSON.parse(readFileSync(p, 'utf8')) as T; } catch { return fb; } }
function writeJson(p: string, v: unknown): void { mkdirSync(dirname(p), { recursive: true }); const t = `${p}.${process.pid}.tmp`; writeFileSync(t, `${JSON.stringify(v, null, 1)}\n`); renameSync(t, p); }
function event(d: AutoscaleDeps, row: Record<string, unknown>): void { mkdirSync(dirOf(d), { recursive: true }); appendFileSync(join(dirOf(d), 'events.jsonl'), `${JSON.stringify({ ts: d.now.toISOString(), ...row })}\n`); }

/** cloud-vm.sh map ⊕ OP/cloud-rates.tsv → $/h of a host · null = unknown (never invented). */
export function hostRate(mapStdout: string, ratesTsv: string, host: string): number | null {
  const row = mapStdout.split('\n').filter(l => l && !l.startsWith('#')).map(l => l.split('\t')).find(c => c[0] === host);
  if (!row) return null;
  const r = ratesTsv.split('\n').map(l => l.split('\t')).find(c => c[0] === 'vm' && c[1] === row[4] && c[3] === (row[5] ?? 'linux'));
  const usd = Number(r?.[4]);
  return Number.isFinite(usd) && usd > 0 ? usd : null;
}

/** Month-to-date VM spend from the vm-roster cost samples (each sample covers `sampleMin`). */
export function monthSpendUsd(samplesJsonl: string, sampleMin: number, now: Date, accountedHosts?: ReadonlySet<string>, byHost?: Map<string, number>): number {
  const month = kstDay(now).slice(0, 7);
  let usd = 0;
  for (const l of samplesJsonl.split('\n')) {
    if (!l.trim()) continue;
    try {
      const s = JSON.parse(l) as { ts: string; host?: string; hourlyUsd: number; guardianHost?: string };
      // The fleet ledger adds exact lifetimes separately.
      if (s.guardianHost && accountedHosts?.has(s.guardianHost)) continue;
      if (kstDay(new Date(s.ts)).slice(0, 7) !== month) continue;
      const cost = (s.hourlyUsd || 0) * sampleMin / 60;
      usd += cost;
      const host = s.guardianHost ?? s.host;
      if (host && byHost) byHost.set(host, (byHost.get(host) ?? 0) + cost);
    } catch { /* skip a torn line */ }
  }
  return usd;
}

export function nodeFacts(d: AutoscaleDeps): Out {
  const snap = readJson<{ ts?: string; vms?: VmRow[] } | null>(join(d.root, 'vm-roster', 'snapshot.json'), null);
  const slots = d.stageSlots ? d.stageSlots() : readJson<StageSlots>(
    join(d.stateRoot, 'loop-agents', 'guardian', 'stage-slots.json'), null);
  const snapshotAt = snap?.ts ?? null;
  const age = minutesBetween(d.now, parseTs(snapshotAt) ?? new Date(0));
  if (!snapshotAt || age < 0 || age > d.policy.maxFactAgeMin) {
    writeJson(join(dirOf(d), 'facts.json'), { at: d.now.toISOString(), stale: true, snapshotAt });
    return { outcome: 'stale', why: `vm-roster snapshot ${snapshotAt ?? 'missing'} older than ${d.policy.maxFactAgeMin}분 — no VM action on old facts` };
  }
  const sampleMin = d.rosterSampleMin(); // one cost sample covers this many minutes (graphs/policies/vm-roster.yaml timing.sample_min)
  const samples = existsSync(join(d.root, 'vm-roster', 'samples.jsonl')) ? readFileSync(join(d.root, 'vm-roster', 'samples.jsonl'), 'utf8') : '';
  // Start pool = the ledger's startable hosts (start_role ⊕ paid approved ⊕ not HQ) that are cloud VMs of the host table, in ledger
  // order — no host literal in code or policy (RESOURCE-FACTS-RATCHET).
  // world facts off (registry down · a host mid-resize) = no host facts = no idle clock and no start pool — never a guess
  let hosts: HostLoad[] = [];
  try { hosts = d.hostFacts(); } catch { hosts = []; }
  let owners: Record<string, { source: string; at: string }> = {};
  try { owners = startOwners(d.meterLedger()); } catch { owners = {}; }
  const startRates: Record<string, number | null> = {};
  const startable = hosts.filter(h => h.startable && !h.hq).map(h => h.host);
  if (startable.length) {
    const map = d.actuate('map', '-', 'vm-autoscale');
    const inTable = new Set(map.status === 0 ? map.stdout.split('\n').filter(l => l && !l.startsWith('#')).map(l => l.split('\t')[0]) : []);
    let rates = '';
    try { rates = readFileSync(join(d.seatState, 'OP', 'cloud-rates.tsv'), 'utf8'); } catch { /* unknown rates → start denied */ }
    for (const h of startable) if (inTable.has(h)) startRates[h] = hostRate(map.stdout, rates, h);
  }
  const spot = require('./spot-workers.js') as typeof import('./spot-workers.js');
  const fleet = spot.loadFleet(d.root);
  const inFleet = new Set(fleet.workers.map(w => w.host));
  // spotMonthUsd counts only the workers that began this month. One that began before keeps its samples, or its cost of this month is in neither sum.
  const spent = monthSpendUsd(samples, sampleMin, d.now, new Set(spot.monthWorkers(fleet, d.now).map(w => w.host))) + spot.spotMonthUsd(fleet, d.now);
  const hourly = (snap?.vms ?? []).filter(v => isLive(v.status) && !inFleet.has(v.guardianHost ?? v.host))
    .reduce((n, v) => n + (v.hourlyUsd ?? Infinity), 0) +
    fleet.workers.filter(w => spot.LIVE_SPOT.includes(w.state)).reduce((n, w) => n + w.hourlyUsd, 0);
  const facts: AutoscaleFacts = {
    at: d.now.toISOString(), snapshotAt, stageSlotsAt: slots?.at ?? null,
    vms: snap?.vms ?? [], hosts, leases: d.leases(),
    stages: Object.entries(slots?.stages ?? {}).map(([stage, s]) => ({ stage, localRoom: s.localRoom, localUnknown: s.localUnknown, queueDepth: s.queueDepth, signalAgeMin: s.signalAgeMin, waitPerSlot: typeof s.kpi?.waitPerSlot === 'number' ? s.kpi.waitPerSlot : null, blocked: s.blocked ?? null })),
    monthSpendUsd: spent, committedUsd: Number.isFinite(hourly) ? spent + hourly * spot.hoursLeftInMonth(d.now) : Number.MAX_VALUE, startRates, owners,
  };
  writeJson(join(dirOf(d), 'facts.json'), facts);
  return { outcome: 'ok', vms: facts.vms.length, hosts: facts.hosts.length, monthSpendUsd: Math.round(facts.monthSpendUsd) };
}

export function nodeGuard(d: AutoscaleDeps): Out {
  const facts = readJson<AutoscaleFacts | null>(join(dirOf(d), 'facts.json'), null);
  if (!facts || (facts as unknown as { stale?: boolean }).stale) return { outcome: 'none', why: 'no fresh facts' };
  const clock = readJson<ClockState>(join(dirOf(d), 'clock.json'), emptyClock());
  const ports: GuardPorts = {
    stopGuard: (host) => { const r = d.actuate('stop-guard', host, 'vm-autoscale'); return { ok: r.status === 0, line: (r.stdout || r.stderr).trim().split('\n').at(-1) ?? `exit ${r.status}` }; },
    cloudState: (host) => { const r = d.actuate('state', host, 'vm-autoscale'); return r.status === 0 ? parseCloudState(r.stdout) : null; },
  };
  const { candidates, pressure } = guardAutoscale(facts, clock, d.policy, d.now, ports, costOrder(d.stateRoot,d.now));
  writeJson(join(dirOf(d), 'clock.json'), clock);
  writeJson(join(dirOf(d), 'candidates.json'), { ts: d.now.toISOString(), candidates, pressure });
  for (const c of candidates) if (c.due && c.deny) event(d, { kind: 'guard-deny', host: c.host, action: c.action, deny: c.deny, why: c.why });
  return { outcome: candidates.some(c => c.allowed) ? 'candidates' : 'none', allowed: candidates.filter(c => c.allowed).map(c => `${c.action}:${c.host}`), denied: candidates.filter(c => c.deny && c.due).length };
}

/** `cloud-vm.sh status <host>` line → the state column (6th) · null = unreadable. */
export function parseCloudState(stdout: string): string | null {
  const line = stdout.trim().split('\n').filter(Boolean).at(-1);
  const st = line?.trim().split(/\s+/)[5];
  return st && st !== '?' ? st : null;
}

export async function nodeDecide(d: AutoscaleDeps): Promise<Out> {
  const c = readJson<{ ts?: string; candidates: Candidate[]; pressure: { on: boolean; why: string } } | null>(join(dirOf(d), 'candidates.json'), null);
  const facts = readJson<AutoscaleFacts | null>(join(dirOf(d), 'facts.json'), null);
  if (!c || !facts || !c.ts || minutesBetween(d.now, new Date(c.ts)) > d.policy.maxFactAgeMin) return { outcome: 'keep', why: 'no fresh candidates' };
  const decision = await decideAutoscale(c.candidates, facts, c.pressure, d.policy, d.jev);
  writeJson(join(dirOf(d), 'decision.json'), { ts: d.now.toISOString(), ...decision });
  event(d, { kind: 'decision', choice: decision.choice, host: decision.host, confidence: decision.confidence, decidedBy: decision.decidedBy, why: decision.why });
  return { outcome: decision.choice, host: decision.host, confidence: decision.confidence, decidedBy: decision.decidedBy };
}

export function nodeAct(d: AutoscaleDeps): Out {
  const dec = readJson<(AutoscaleDecision & { ts: string }) | null>(join(dirOf(d), 'decision.json'), null);
  if (!dec || dec.choice === 'keep' || !dec.host) return { outcome: 'fail', why: 'no stop/start decision on file' };
  if (minutesBetween(d.now, new Date(dec.ts)) > d.policy.maxFactAgeMin) return { outcome: 'fail', why: `decision stale (${dec.ts}) — not acting on an old verdict` };
  if (d.policy.protect.includes(dec.host)) return { outcome: 'fail', why: `${dec.host} protected (refused at act too)` };
  if (dec.choice === 'start' && costOrder(d.stateRoot,d.now)?.usable?.pregate.length)
    return { outcome:'fail', why:'Idle paid gate capacity' };
  const bridgeCheck = dec.choice === 'start' ? d.restartBridge?.(dec.host) : undefined;
  if (dec.choice === 'start' && bridgeCheck && !bridgeCheck.allowed) {
    const why = bridgeCheck.why ?? 'Missing active HEAL bridge';
    event(d, { kind: 'supply', tier: 'hold', host: dec.host, why });
    return { outcome: 'fail', why };
  }
  const bridge = bridgeCheck?.bridge;
  if (dec.choice === 'start') {
    // A decision can outlive its local queue, evidence or remaining budget while Jev runs.
    if (nodeFacts(d).outcome !== 'ok') return { outcome: 'fail', why: 'Start observations expired' };
    const fresh = readJson<AutoscaleFacts | null>(join(dirOf(d), 'facts.json'), null);
    const clock = readJson<ClockState>(join(dirOf(d), 'clock.json'), emptyClock());
    const check = fresh && guardAutoscale(fresh, clock, d.policy, d.now, {
      stopGuard: () => ({ ok: false, line: 'start recheck' }),
      cloudState: host => {
        const r = d.actuate('state', host, 'vm-autoscale');
        return r.status === 0 ? parseCloudState(r.stdout) : null;
      },
    });
    if (!check?.candidates.some(c => c.action === 'start' && c.host === dec.host && c.allowed))
      return { outcome: 'fail', why: 'Fixed start no longer eligible' };
  }
  const would = { bridge, action: dec.choice, host: dec.host, confidence: dec.confidence, decidedBy: dec.decidedBy, why: dec.why };
  // Live by default (대표 11-25 · 12-04 01:30 «그림자 모드 만들지 말라»): safety = the guards ⊕ the budget ⊕ cloud-vm.sh's own refusals
  // ⊕ a one-line revert PR — not a mode switch.
  const r = d.actuate(dec.choice, dec.host, `vm-autoscale ${dec.decidedBy} ${dec.confidence ?? '-'}`);
  const dry = r.status === 0 && /\bdry-run\b/.test(r.stdout);
  const ok = r.status === 0 && !dry;
  const tail = (r.stderr || r.stdout).trim().split('\n').filter(Boolean).at(-1)?.slice(0, 160) ?? `exit ${r.status}`;
  const clock = { ...emptyClock(), ...readJson<ClockState>(join(dirOf(d), 'clock.json'), emptyClock()) };
  if (ok) clock.lastAction[dec.host] = { action: dec.choice, at: d.now.toISOString() };
  // cloud-vm.sh exit 3 = a refusal (keep-on label · PROTECT · hold window): hold it, never re-ask every window
  else if (dec.choice === 'stop' && r.status === 3) (clock.refused ??= {})[dec.host] = { at: d.now.toISOString(), why: tail };
  // a failed start (capacity · credentials · quota): skip that host for the cooldown and try the next startable VM now
  else if (dec.choice === 'start') (clock.failedStart ??= {})[dec.host] = { at: d.now.toISOString(), why: tail };
  writeJson(join(dirOf(d), 'clock.json'), clock);
  event(d, { kind: 'act', ...would, exit: r.status, ok, ...(ok ? {} : { tail }) });
  if (ok) return { outcome: 'ok', ...would };
  return { outcome: dec.choice === 'start' ? 'next' : 'fail', ...would, error: dry ? 'actuator ran a dry run — VM not touched' : tail };
}

export function nodeVerify(d: AutoscaleDeps): Out {
  const dec = readJson<(AutoscaleDecision & { ts: string }) | null>(join(dirOf(d), 'decision.json'), null);
  if (!dec || dec.choice === 'keep' || !dec.host) return { outcome: 'ok', why: 'nothing to verify' };
  const want = dec.choice === 'start' ? 'running' : 'stopped';
  const r = d.actuate('state', dec.host, 'vm-autoscale');
  const got = r.status === 0 ? parseCloudState(r.stdout) : null;
  event(d, { kind: 'verify', host: dec.host, want, got });
  if (got === want) return { outcome: 'ok', host: dec.host, state: got };
  const raised = d.incident?.raise({ key: `vm-autoscale:${dec.host}:${dec.choice}`, owner: d.policy.incident.owner, coordinator: d.policy.incident.coordinator,
    severity: d.policy.incident.severity, detail: `[GUARDIAN-VM-AUTOSCALE] ${dec.choice} ${dec.host} → 상태 ${got ?? 'probe-failed'} (원함 ${want}) · ${dec.why}`,
    by: 'graph:guardian-vm-autoscale', refs: ['graphs/policies/guardian-vm-autoscale.yaml'] }, d.now) ?? 'no-incident-door';
  return { outcome: 'fail', host: dec.host, want, got, incident: raised };
}

export function nodeReport(d: AutoscaleDeps, path: string[]): Out {
  const dec = readJson<Partial<AutoscaleDecision> | null>(join(dirOf(d), 'decision.json'), null);
  const line = { ts: d.now.toISOString(), path, choice: dec?.choice ?? 'keep', host: dec?.host ?? null, decidedBy: dec?.decidedBy ?? null };
  writeJson(join(dirOf(d), 'last.json'), line);
  return { outcome: 'ok', ...line };
}

// ── live wiring (graph runner `cmd:` recipe) ───────────────────────────────────────────────────────────────────────
interface NodeContext { graphId?: string; runId?: string; input?: { stage?: string; window?: string; vars?: { stateRoot?: string; seatState?: string } }; nodeInput?: Rec }

export function liveDeps(ctx: NodeContext): AutoscaleDeps {
  const seatState = ctx.input?.vars?.seatState ?? process.env.ELANOUS_SEAT_STATE ?? seatStateRoot();
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { effectiveInstanceRoot } = require('../instance/resolve.js') as typeof import('../instance/resolve.js');
  const stateRoot = ctx.input?.vars?.stateRoot ?? process.env.ELANOUS_STATE_DIR ?? effectiveInstanceRoot();
  const root = resRoot(seatState);
  const policy = loadVmAutoscalePolicy(undefined, stateRoot);
  const timeouts: Record<string, number> = { start: 900_000, stop: 900_000, state: 120_000, map: 10_000, 'stop-guard': 30_000 }; // 출처: cloud-vm.sh waits ≤ 600–900 s per start/stop
  return {
    now: new Date(), root, seatState, stateRoot, policy,
    restartBridge(host) {
      const spot = require('./spot-workers.js') as typeof import('./spot-workers.js');
      const d = spot.liveDeps(ctx);
      const fleet = spot.loadFleet(root);
      const b = fleet.workers.find(w => w.host === host && !w.endedAt)?.bridge;
      if (!b) return { allowed: true };
      const { supply, refuseFixed, recordSupply } = require('./supply-value.js') as typeof import('./supply-value.js');
      const others = { ...fleet, workers: fleet.workers.filter(w => w.host !== host) };
      const decision = supply(d, others, b.role ?? 'gate', true, host);
      const allowed = Date.parse(b.expiry) > +d.now && !decision.deny && decision.bridge?.host === b.host && decision.bridge.eta === b.eta;
      recordSupply(d, { ...decision, bridge: b }, { restart: host }, allowed ? 'fixed' : 'hold',
        allowed ? 'Resume active bridge' : decision.deny || 'Missing current bridge', host);
      if (allowed) return { allowed: true, bridge: b };
      refuseFixed(d, 'Restart requires a current HEAL bridge for ' + host);
      return { allowed: false, why: 'Missing active HEAL bridge' };
    },
    actuate: (step, host, tag) => {
      const act = process.env.ELANOUS_RES_ACTUATOR || DEFAULT_ACTUATOR;
      const r = spawnSync(act, [step, host, tag], { encoding: 'utf8', timeout: timeouts[step] ?? 600_000 });
      return { status: r.status, stdout: String(r.stdout ?? ''), stderr: String(r.stderr ?? (r.error ? String(r.error) : '')) };
    },
    stageSlots: () => (require('./spot-workers.js') as typeof import('./spot-workers.js')).liveDeps(ctx).stageSlots!(),
    hostFacts: () => {
      const evidence = fixedEvidence(stateRoot, new Date());
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { resourceFacts } = require('../kit/resource-facts/index.js') as typeof import('../kit/resource-facts/index.js');
      return resourceFacts({ allowFallback: false }).hosts.map(h => ({ host: h.host, justification: evidence.get(h.host), ncpu: h.ncpu, load1: h.load1 ?? null, loadAt: h.loadAt ?? null, hq: h.hq,
        healthy: h.health === 'healthy', gate: (h.roles as readonly string[]).includes('gate'), preemptible: h.preemptible,
        startable: (h.roles as readonly string[]).includes(policy.startRole) && h.paid && h.paidApproved && !h.preemptible && !h.hq }));
    },
    leases: () => loadLeases(root),
    jev: kitJevAsk(policy.decide.jevSite),
    incident: (() => {
      try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const k = require('../kit/incident/index.js') as typeof import('../kit/incident/index.js');
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const live = require('../kit/incident/live.js') as typeof import('../kit/incident/live.js');
        const io = live.liveIncidentIo(stateRoot, live.msgStoreMail('GUARDIAN'));
        return io ? { raise: (input, now) => k.raise(io, input, now).outcome } : null;
      } catch { return null; }
    })(),
    meterLedger: () => { try { return readFileSync(join(seatState, 'OP', 'cloud-meter.jsonl'), 'utf8'); } catch { return ''; } },
    rosterSampleMin: () => loadVmRosterPolicy().sampleMin,
  };
}

export async function runAutoscaleNode(command: string, d: AutoscaleDeps, path: string[] = []): Promise<Out> {
  switch (command) {
    case 'facts': return nodeFacts(d);
    case 'guard': return nodeGuard(d);
    case 'decide': return nodeDecide(d);
    case 'act': return nodeAct(d);
    case 'verify': return nodeVerify(d);
    case 'report': return nodeReport(d, path);
    default: return { outcome: 'error', error: `unknown vm-autoscale node: ${command}` };
  }
}

if (import.meta.main) void (async () => {
  try {
    const p = process.env.ELANOUS_GRAPH_CONTEXT;
    const ctx = p && existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) as NodeContext : {};
    console.log(JSON.stringify(await runAutoscaleNode(process.argv[2] ?? '', liveDeps(ctx))));
  } catch (error) {
    console.log(JSON.stringify({ outcome: 'error', error: error instanceof Error ? error.message : String(error) }));
    process.exitCode = 1;
  }
})();
