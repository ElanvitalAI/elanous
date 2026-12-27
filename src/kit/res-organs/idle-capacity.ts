// GUARDIAN-IDLE-WHILE-QUEUED: existing desk + resource facts; no observation probes.
import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { selfBreachLogPath } from '../elan-organ/lever-pulls.js';
import { parse } from 'yaml';
import { opsNumber } from '../ops-values/reader.js';
import { fileAgentMemory } from '../../loop-agent/memory.js';
import { resourceFacts } from '../resource-facts/index.js';
import { liveReadinessGate, readinessBlocks, readinessCurrent } from '../host-readiness/index.js';
import { eligibility } from '../resource-facts/route.js';
import { lifecycleHold } from '../../res-graphs/machine-lifecycle.js';
import type { ScaleTickReport } from '../gate-desk/live.js';
import type { HostFact } from '../resource-facts/types.js';

/** Existing conductor and gate-desk events relevant to a host review window. */
export type HostWorkEvent = { at?: string; ts?: string; kind?: string; ev?: string; host?: string; batch?: string; key?: string };
export type HostWorkSummary = { placed: number; finished: number | null; gateFinished: number; conductorFinished: number };

/**
 * Attribute completions without assuming a missing host means zero work. Gate
 * completions often omit the host; match them to their launch by key. Likewise
 * conductor harvests may be attributed to the placement by batch. Input must
 * include the earlier placements when a job spans the beginning of the window.
 */
export function summarizeHostWork(events: readonly HostWorkEvent[], hosts: readonly string[], start: Date, end: Date): Record<string, HostWorkSummary> {
  const from = +start, until = +end;
  const result: Record<string, HostWorkSummary> = Object.fromEntries(hosts.map(h => [h, { placed: 0, finished: null, gateFinished: 0, conductorFinished: 0 }]));
  if (!Number.isFinite(from) || !Number.isFinite(until) || from > until) return result;
  const ordered = events.map(e => ({ e, t: Date.parse(e.at ?? e.ts ?? '') })).filter(x => Number.isFinite(x.t) && x.t <= until).sort((a, b) => a.t - b.t);
  const batches = new Map<string, string>(), jobs = new Map<string, string>();
  const completions = new Set<string>();
  for (const { e, t } of ordered) {
    if (e.kind === 'placed' && e.batch && e.host) batches.set(e.batch, e.host);
    if (e.ev === 'launched' && e.key && e.host) jobs.set(e.key, e.host);
    const host = e.host ?? (e.ev ? (e.key ? jobs.get(e.key) : undefined) : (e.batch ? batches.get(e.batch) : undefined));
    const row = host ? result[host] : undefined;
    if (!row || t < from) continue;
    if (e.kind === 'placed' || e.ev === 'launched') row.placed++;
    const gate = e.ev === 'done', conductor = e.kind === 'batch-harvested';
    if (!gate && !conductor) continue;
    const id = gate ? e.key : e.batch;
    const dedupe = id ? `${gate ? 'gate' : 'conductor'}:${id}` : null;
    if (dedupe && completions.has(dedupe)) continue;
    if (dedupe) completions.add(dedupe);
    if (gate) row.gateFinished++; else row.conductorFinished++;
    row.finished = row.gateFinished + row.conductorFinished;
  }
  return result;
}

type Policy = { queued: number; spread: number; maxAge: number; retry: number; repeats: number; idle: number; overloaded: number; penalty: number; owners: Record<string, string>; purposes: Record<string, string> };
type Attempt = { action: string; count: number; at: number; evidence: number };
type State = { attempts: Record<string, Attempt>; penalties: Record<string, number>; until: number };
export type IdlePorts = { post(key: string, to: string, body: string): number | null; reprobe(): boolean; clearReady?(host: HostFact): boolean };
export type IdleInput = { desk: ScaleTickReport | null; hosts: readonly HostFact[]; eligible(host: HostFact, lane: string): boolean; ready(host: HostFact): boolean;
  /** Why another graph keeps this host closed · null = nobody does. */ held?(host: HostFact): string | null };
export function idlePolicy(root: string): Policy {
  const n = (key: string) => opsNumber(`guardian-idle-capacity.yaml#${key}`, root);
  const doc = parse(readFileSync(join(import.meta.dir, '../../../graphs/policies/guardian-idle-capacity.yaml'), 'utf8'));
  return { queued: n('queued_while_room_min'), spread: n('local_load_spread'), maxAge: n('max_age_min'), retry: n('retry_min'), repeats: n('repeat_max'), idle: n('idle_ratio'), overloaded: n('overloaded_ratio'), penalty: n('placement_penalty'), owners: doc.owners, purposes: doc.purposes };
}
function read<T>(path: string, fallback: T): T { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return fallback; } }
const home = (root: string) => join(root, 'loop-agents/guardian');
export function liveIdleInput(root: string, now: Date, p: Policy): IdleInput {
  const hosts = resourceFacts({ fresh: true, now }).hosts;
  const gate = liveReadinessGate(now.getTime(), hosts);
  return { hosts, held: h => lifecycleHold(root, h.host), desk: read(join(root, 'gate-desk/last-scale.json'), null),
    ready: h => readinessCurrent(h)?.verdict === 'ready' && !!gate.policy && now.getTime() - Date.parse(h.readiness!.at) >= 0 && now.getTime() - Date.parse(h.readiness!.at) <= p.maxAge * 60_000,
    eligible: (h, lane) => { const purpose = p.purposes[lane]; return !!purpose && eligibility(h, purpose as Parameters<typeof eligibility>[1], undefined, gate, now.getTime()).ok && !readinessBlocks(h, purpose, gate.policy, gate.done, gate.contract, now.getTime()); } };
}
/** Runs on every live pulse; failed/refused or unchanged evidence twice → owner escalation, not another scale request. */
export function runIdleCapacity(root: string, now: Date, ports: IdlePorts, input?: IdleInput, policy = idlePolicy(root)) {
  const dir = home(root); mkdirSync(dir, { recursive: true });
  const ledger = selfBreachLogPath(root, 'GUARDIAN'); mkdirSync(dirname(ledger), { recursive: true });
  const path = join(dir, 'idle-capacity.json'); const ms = now.getTime();
  const state = read<State>(path, { attempts: {}, penalties: {}, until: 0 });
  const i = input ?? liveIdleInput(root, now, policy);
  const age = i.desk ? (ms - Date.parse(i.desk.at)) / 60_000 : NaN;
  const lanes = Number.isFinite(age) && age >= 0 && age <= policy.maxAge ? i.desk!.lanes : null;
  const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
  const measured = lanes !== null && lanes.every(l => [l.queued, l.room, l.hostRoom, l.running, l.oldestAgeMin, l.targetMin].every(finite) && (l.capRoom === null || finite(l.capRoom)));
  const waiting = measured ? lanes!.filter(l => l.queued > 0 && l.hostRoom! > 0 && l.oldestAgeMin > l.targetMin) : [];
  const queued = measured ? Math.max(0, ...waiting.map(l => l.oldestAgeMin - l.targetMin)) : null;
  const ready = i.hosts.filter(h => !h.paid && !h.hq && i.ready(h) && h.registryHealth === 'ready');
  const load = (h: HostFact) => h.load1! / h.ncpu!;
  const known = ready.length > 0 && ready.every(h => finite(h.load1) && finite(h.ncpu) && h.ncpu! > 0 && ms - Date.parse(h.loadAt ?? h.factsAt ?? '') >= 0 && ms - Date.parse(h.loadAt ?? h.factsAt ?? '') <= policy.maxAge * 60_000);
  const spread = known ? Math.max(...ready.map(load)) - Math.min(...ready.map(load)) : null;
  const kpis = { queued_while_room_min: queued, local_load_spread: spread };
  const ok = queued !== null && spread !== null && queued <= policy.queued && spread <= policy.spread;
  for (const [name, value] of Object.entries(kpis)) appendFileSync(ledger, JSON.stringify({ at: now.toISOString(), actor: 'GUARDIAN', kpi: name, result: value === null ? 'held' : value > (name === 'local_load_spread' ? policy.spread : policy.queued) ? 'unverified' : 'verified', value, why: value === null ? 'Unmeasured KPI is a breach' : 'Existing desk and resource snapshot' }) + '\n');
  const active = new Set<string>(); const actions: string[] = []; const penalties: Record<string, number> = {};
  const act = (key: string, action: string, owner: string, evidence: number, detail: string, effect?: () => boolean) => {
    active.add(key); const prev = state.attempts[key];
    if (prev && ms >= prev.at && ms - prev.at < policy.retry * 60_000) return;
    const count = prev && evidence >= prev.evidence ? prev.count : 0;
    const escalate = count >= policy.repeats;
    if (prev?.action === 'escalate' && count >= policy.repeats) return;
    const chosen = escalate ? 'escalate' : action;
    const body = `[P0] ${chosen}: ${detail}; previous attempts=${count}; use existing room, no scale-up. ${action === 'cap-request' ? 'TC/GATE: adjust the stage-slot ledger lever with this evidence.' : ''}`;
    let accepted = false;
    try { accepted = !escalate && effect ? effect() : ports.post(`guardian-idle:${key}:${now.toISOString()}`, escalate ? 'OP' : owner, body) !== null; } catch { /* persisted as refused */ }
    state.attempts[key] = { action: chosen, count: count + 1, at: ms, evidence };
    actions.push(chosen);
    appendFileSync(ledger, JSON.stringify({ at: now.toISOString(), actor: 'GUARDIAN', kpi: 'queued_while_room_min', result: accepted ? (escalate ? 'escalated' : 'pulled') : 'failed', lever: chosen, value: queued, target: policy.queued, why: body, ref: key }) + '\n');
  };
  if (!measured || !known) act('unmeasured', 'restore-observation', 'TC', 1, `Unmeasured KPI: ${JSON.stringify(kpis)}`);
  for (const l of waiting) {
    if (l.oldestAgeMin - l.targetMin <= policy.queued) continue;
    const peers = ready.filter(h => l.eligibleHosts?.includes(h.host) && i.eligible(h, l.lane) && load(h) <= policy.idle);
    const detail = JSON.stringify({ ...l, eligibleIdle: peers.map(h => ({ host: h.host, loadRatio: load(h) })) });
    const capped = l.capRoom !== null && l.capRoom! <= l.hostRoom!;
    act(`lane:${l.lane}:${l.jobKind ?? ''}`, capped ? 'cap-request' : 'dispatcher-underfill', capped ? 'TC' : policy.owners[l.lane] ?? 'TC', l.queued, detail);
    if (spread !== null && spread > policy.spread && peers.length) for (const h of ready.filter(h => i.eligible(h, l.lane) && load(h) > policy.overloaded)) {
      penalties[h.host] = policy.penalty;
      act(`placement:${h.host}`, 'placement-weight', 'GUARDIAN', load(h), detail, () => {
        const weighted = { ...state, penalties: { ...penalties }, until: ms + policy.maxAge * 60_000 };
        writeFileSync(`${path}.tmp`, JSON.stringify(weighted)); renameSync(`${path}.tmp`, path); return true;
      });
    }
    // A host its own graph closed is not a conflict: that graph reopens it when the cause is gone.
    for (const h of i.hosts.filter(h => h.registryHealth === 'degraded' && i.ready(h) && !i.held?.(h))) {
      const key = `health:${h.host}`; const prev = state.attempts[key];
      const verified = prev && Date.parse(h.readiness?.at ?? '') > prev.at;
      act(key, verified ? 'health-clear' : 'readiness-reprobe', 'GUARDIAN', verified ? 0 : 1, `${h.host}: degraded health conflicts with fresh ready evidence`,
        verified ? () => ports.clearReady?.(h) ?? false : ports.reprobe);
    }
  }
  for (const key of Object.keys(state.attempts)) if (!active.has(key)) delete state.attempts[key];
  state.penalties = penalties; state.until = ms + policy.maxAge * 60_000;
  const report = { ...state, at: now.toISOString(), kpis, verdicts: { queued_while_room_min: queued !== null && queued <= policy.queued, local_load_spread: spread !== null && spread <= policy.spread }, ok, lanes, hosts: i.hosts.map(h => ({ host: h.host, ready: i.ready(h), loadRatio: finite(h.load1) && finite(h.ncpu) && h.ncpu! > 0 ? load(h) : null })), actions };
  writeFileSync(`${path}.tmp`, JSON.stringify(report)); renameSync(`${path}.tmp`, path);
  return report;
}
/** Placement reads the pulse's expiring weights, retaining its own eligibility and capacity gates. */
export function idlePlacementPenalty(root: string, host: string, now: number): number {
  const state = read<State | null>(join(home(root), 'idle-capacity.json'), null);
  const v = state?.penalties[host];
  return state && state.until > now && typeof v === 'number' && Number.isFinite(v) ? Math.max(0, v) : 0;
}
export function recordGuardianKpi(root: string, now: Date, value: number | null, ok: boolean) {
  const mem = fileAgentMemory(root, 'guardian', 'OP'); const s = mem.readState(); const at = now.toISOString();
  s.lastTickAt = at; s.ticks++; s.lastKpi = value; s.kpiOk = ok && value !== null;
  s.breachSince = s.kpiOk ? null : s.breachSince ?? at;
  s.kpiHistory = [...s.kpiHistory.filter(h => h.at !== at), { at, v: value }]; mem.writeState(s);
}

/** Guardian's whole-machine review state lives in the existing agent state. */
export function runMachineReview(root: string, now: Date, probes: readonly import('../../guardian-agent/hosts.js').HostProbe[], post: IdlePorts['post']): void {
  const { fileAgentMemory } = require('../../loop-agent/memory.js') as typeof import('../../loop-agent/memory.js');
  const { liveRegistryFacts, writeHost } = require('../../resource-ledger/host-registry.js') as typeof import('../../resource-ledger/host-registry.js');
  const { resourceLedgerPath } = require('../../resource-ledger/resource-ledger.js') as typeof import('../../resource-ledger/resource-ledger.js');
  const { loadHostTagSchema } = require('../resource-facts/host-tags.js') as typeof import('../resource-facts/host-tags.js');
  const { reviewMachines } = require('../../guardian/host-pools.js') as typeof import('../../guardian/host-pools.js');
  const n = (key: string) => opsNumber(`guardian-idle-capacity.yaml#${key}`, root);
  const policy = { reviewEveryMin: n('review_every_min'), maxGapMin: n('review_sample_gap_max_min'), idleRatio: n('idle_ratio'), checkWaitRiseMaxMin: n('review_check_wait_rise_max_min'), holdAfterUndoMin: n('hold_after_undo_min') };
  const mem = fileAgentMemory(root, 'guardian', 'OP');
  type ReviewState = import('../../guardian/host-pools.js').MachineReviewState;
  type Sample = import('../../guardian/host-pools.js').ReviewSample;
  const state = mem.readState() as ReturnType<typeof mem.readState> & { machineReview?: ReviewState; machineReviewSamples?: Record<string, Sample[]> };
  const previous = state.machineReview ?? { at: null, pending: [], holds: {}, rows: [] };
  const samples = state.machineReviewSamples ?? {};
  const cutoff = +now - (policy.reviewEveryMin + policy.maxGapMin) * 60_000;
  for (const p of probes) {
    samples[p.host] = [...(samples[p.host] ?? []).filter(s => Date.parse(s.at) >= cutoff && Date.parse(s.at) < +now), { at: now.toISOString(), reachable: p.reachable, load1: p.load1, ncpu: p.ncpu, memAvailGb: p.memAvailGb ?? null }];
  }
  const last = previous.at ? Date.parse(previous.at) : NaN;
  if (Number.isFinite(last) && (+now < last || +now - last < policy.reviewEveryMin * 60_000)) {
    state.machineReviewSamples = samples;
    mem.writeState(state);
    return;
  }
  const active = liveRegistryFacts(now).active;
  const lines = (path: string): HostWorkEvent[] => { try { return readFileSync(path, 'utf8').split('\n').filter(Boolean).flatMap(s => { try { return [JSON.parse(s) as HostWorkEvent]; } catch { return []; } }); } catch { return []; } };
  const events = [...lines(join(root, 'loop-agents/fleet-conductor/events.jsonl')), ...lines(join(root, 'gate-desk/events.jsonl'))];
  const work = summarizeHostWork(events, active.map(h => h.host), new Date(+now - policy.reviewEveryMin * 60_000), now);
  // Per-host check wait is only known where desk submission and launch can be joined.
  const submitted = new Map<string, number>(), waits = new Map<string, number[]>();
  for (const e of events.filter(e => e.ev).sort((a, b) => Date.parse(a.at ?? '') - Date.parse(b.at ?? ''))) {
    const t = Date.parse(e.at ?? '');
    if (e.ev === 'submitted' && e.key && Number.isFinite(t)) submitted.set(e.key, t);
    if (e.ev === 'launched' && e.key && e.host && /check|test|pregate/i.test(e.kind ?? '')) {
      const start = submitted.get(e.key);
      if (start !== undefined && t >= cutoff && t <= +now && t >= start) waits.set(e.host, [...(waits.get(e.host) ?? []), (t - start) / 60_000]);
    }
  }
  const stages = read(join(root, 'loop-agents/guardian/stage-slots.json'), null);
  const input = active.map(h => { const w = (waits.get(h.host) ?? []).sort((a, b) => a - b); return { host: h, samples: samples[h.host] ?? [], work: work[h.host]!, registryReason: h.note, checkWaitMin: w.length ? w[Math.floor(w.length / 2)]! : null }; });
  const schema = loadHostTagSchema();
  const reviewed = reviewMachines(now, previous, input, schema, stages, policy, {
    current: host => liveRegistryFacts(now).active.find(h => h.host === host) ?? null,
    role: (h, tag, add, reason) => {
      const role = tag.slice(5);
      const roles = add ? [...new Set([...h.roles, role])] : h.roles.filter(r => r !== role);
      return writeHost({ op: 'tag', host: h.host, by: 'GUARDIAN', reason, roles, ...(add ? { addTags: [tag] } : { removeTags: [tag] }) }, {
        now, schema, ledgerPath: resourceLedgerPath(root), guard: row => !!row?.registered && row.state === 'active' && JSON.stringify([...(row.roles ?? [])].sort()) === JSON.stringify([...h.roles].sort()),
      }).result === 'applied';
    },
    // The existing retire graph is async and demand-gated. Do not bypass it from this synchronous pulse.
    spot: () => false,
    card: (h, row) => post(`guardian-machine-review:${h.host}:${now.toISOString()}`, 'OP', JSON.stringify(row)) !== null,
  });
  state.machineReview = reviewed.state;
  state.machineReviewSamples = samples;
  mem.writeState(state);
}
