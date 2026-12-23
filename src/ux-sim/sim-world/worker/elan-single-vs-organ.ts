// SIM-WORLD worker · ELAN-SINGLE-VS-ORGAN — the same missions as (a) ONE dev-mission Elan whose body is the harness graph and
// (b) an organ: one dev-mission Elan per independent part ⊕ a captain who aggregates (ELAN-SINGLE-VS-ORGAN-KPI · 대표 12-03 23:39
// «엘란 하나만 있어도 그래프 러너를 통해서 전체 미션이 해결될 수 있는 것 아닌지» · 23:41 «부분마다 엘란 하나 + 취합하는 캡틴»).
//
// S: an Elan can now carry a whole dev mission with the harness graph as its body (ELAN-MISSION-VIA-HARNESS-GRAPH), and organs
//    can split a mission across Elans (ELAN-ORGANS). Self-organizing teams often do worse than their best member (arXiv
//    2602.01011) — coordination and aggregation are real costs.
// C: nobody had measured, on the same missions in the same worlds, whether an organ beats one Elan — and on which reason.
// Q: per mission: completion · hint-free · wall · cost (calls) · failures — single vs organ, with the organ paying for its
//    formation and the captain's aggregation; and does the escalation rule (graphs/policies/elan-organ-escalation.yaml) only
//    form organs where the measurement says they win?
// A: this sim. REAL: the dev-mission template on the real Elan life (startElan) · the body = the real harness graph YAML walked by
//    runGraph with the real autopsy@1 unit (kit/elan-mission/harness-body world mode) · the split = hot-file lanes (real) · the
//    captain's aggregate@1 unit through runGraph (kit/elan-organ/aggregate) · the RAM slots = fleet-batch batchSlots (real) · the
//    escalation decision = kit/elan-organ/escalate (rule path). WORLD: the nine catalog worlds (elan-world-catalog.yaml) answer
//    each harness node visit by their physics (5xx · push approval · no credential · missing gate place · RAM · fs speed); the
//    world answers a needs-human card once (catalog `answers:`) and the Elan wakes again. Costs per node visit live in
//    src/ux-sim/worlds/elan-single-vs-organ.yaml.
// 세 얼굴: 관측 = the per-mission A/B row (both arms) ⊕ the escalation decision / 판단 근거 = the two YAML catalogs ⊕ the escalation
//          policy / 수복과 인계 = a measured verdict that disagrees with `justified:` fails the test (the rule must follow the measurement).
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { runHarnessBody, type BodyNodeAnswer } from '../../../kit/elan-mission/harness-body.js';
import { runOrganAggregate, type OrganPart } from '../../../kit/elan-organ/aggregate.js';
import { decideEscalation, firedTriggers, loadEscalationPolicy, organParts, type EscalationDecision, type EscalationPolicy, type EscalationTrigger, ESCALATION_TRIGGERS } from '../../../kit/elan-organ/escalate.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { lintAgentDir, type CompiledAgent } from '../../../loop-agent/v3/agent-yaml.js';
import { createElanLedger } from '../../../loop-agent/v5/elan-ledger.js';
import { resetElanWorldCache, startElan, type ElanDeps, type ElanGraphBodyPort, type ElanResult } from '../../../loop-agent/v5/elan-life.js';
import type { SecretLeasePort } from '../../../loop-agent/v5/secrets.js';
import { minimalWorld, type ElanWorld } from '../../../loop-agent/v5/world.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { organizationSummary } from '../../../nexus/world/guide/organization.js';
import { batchSlots, loadFleetBatchPolicy } from '../../../worker/fleet-batch.js';
import { createWorkerFleet, loadWorkerFleetPolicy, type FleetDriver } from '../../../worker/fleet.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';
import { loadWorldCatalog, type WorldCatalog, type WorldRow } from './elan-worlds.js';

const REPO = resolve(import.meta.dir, '..', '..', '..', '..');
const TEMPLATE_DIR = join(REPO, 'graphs', 'loop-agents', '_templates', 'dev-mission');
export const AB_CATALOG_PATH = join(REPO, 'src', 'ux-sim', 'worlds', 'elan-single-vs-organ.yaml');

// ---------- the A/B catalog ----------

interface UnitRow { readonly id: string; readonly files: readonly string[]; readonly touches?: readonly string[] }
interface MissionRow { readonly id: string; readonly world: string; readonly request?: boolean; readonly goal?: string; readonly done_when?: readonly string[]; readonly units?: readonly UnitRow[] }
interface Cost { readonly minutes: number; readonly calls: number }
export interface AbCatalog {
  readonly missions: readonly MissionRow[];
  readonly request_units: readonly UnitRow[];
  readonly cost: { readonly node_minutes: Readonly<Record<string, number>>; readonly node_calls: Readonly<Record<string, number>>; readonly elan_wake: Cost; readonly organ_form: Cost; readonly aggregate_round: Cost; readonly base: string };
  readonly hint_words: readonly string[];
}
export function loadAbCatalog(path = AB_CATALOG_PATH): AbCatalog {
  const d = parseYaml(readFileSync(path, 'utf8')) as { schema?: number } & AbCatalog;
  if (d.schema !== 1 || !Array.isArray(d.missions) || !d.cost) throw new Error(`A/B catalog ${path}: schema 1 with missions and cost is required`);
  return d;
}

// ---------- one arm ----------

export interface ArmResult {
  readonly arm: 'single' | 'organ';
  readonly completed: boolean;
  readonly unitsDone: number;
  readonly units: number;
  readonly hints: readonly string[];
  readonly wall: number;
  readonly calls: number;
  /** autopsy visits inside the bodies ⊕ failed body runs. */
  readonly failures: number;
  /** needs-human cards the world had to answer (each = one more wake). */
  readonly asks: number;
  readonly elans: number;
  readonly bodies: number;
  readonly autopsies: readonly string[];
  readonly parts: number;
  readonly aggregate: { readonly outcome: string; readonly rounds: number; readonly reruns: readonly string[]; readonly checks: readonly string[] } | null;
  readonly reason: string;
}
export interface MissionAb {
  readonly mission: string;
  readonly world: string;
  readonly single: ArmResult;
  readonly organ: ArmResult;
  readonly fired: readonly EscalationTrigger[];
  readonly escalation: EscalationDecision;
  readonly organBetter: boolean;
  readonly why: string;
}

const settle = () => new Promise<void>((r) => setTimeout(r, 0));
function template(): CompiledAgent {
  const r = lintAgentDir(TEMPLATE_DIR, { triggersDir: join(REPO, 'graphs', 'triggers') });
  if (!r.ok || !r.compiled) throw new Error(`dev-mission lint: ${r.errors.join(' · ')}`);
  return r.compiled;
}

/** The world's mutable state for one arm (what the Elan can change only by asking). */
interface WorldState { fivexx: number; approved: boolean; secret: boolean; locations: Record<string, string>; asked: { approval: boolean; secret: boolean; location: boolean } }
const freshWorld = (row: WorldRow, dir: string): WorldState => ({
  fivexx: row.physics.transient_5xx, approved: !row.physics.push_approval, secret: row.physics.github !== 'none',
  locations: { repo: join(dir, 'repo'), ...row.locations }, asked: { approval: false, secret: false, location: false },
});

interface BodyCtx { readonly partIndex: number; readonly organ: boolean; readonly slots: number; readonly staleHead: boolean }

/** Minutes of one clean harness body in this world (every node once · si with its install). */
const oneBody = (cat: AbCatalog, row: WorldRow, common: WorldCatalog['physics_common']): number =>
  Object.entries(cat.cost.node_minutes).filter(([n]) => n !== 'recover' && n !== 'derail-repair').reduce((t, [, v]) => t + v, 0) + common.install_min * row.physics.fs_factor;

/** The world's answer to one harness-node visit (physics only — no Elan logic here). */
function physics(row: WorldRow, cat: AbCatalog, common: WorldCatalog['physics_common'], ws: WorldState, bc: BodyCtx, unitVisits: Map<string, number>) {
  return (node: string, visit: number, ctx: { readonly context: Readonly<Record<string, unknown>> }): BodyNodeAnswer => {
    const base = { minutes: cat.cost.node_minutes[node] ?? 0, calls: cat.cost.node_calls[node] ?? 0 };
    const w = (ctx.context.world ?? {}) as { locations?: Record<string, string> };
    if (node === 'dispatch-pod') {
      // a capsule over the world's RAM slots is killed — waiting for a slot after the recover costs one si of wall
      const oomKey = `oom:${String(ctx.context.unit)}`;
      if (bc.organ && bc.partIndex >= bc.slots && visit === 1 && !unitVisits.has(oomKey)) {
        unitVisits.set(oomKey, 1);
        return { ...base, outcome: 'failed', death: { kind: 'run-died', cls: 'oom' }, summary: `capsule killed: ${bc.partIndex + 1} capsules on ${bc.slots} RAM slot(s)` };
      }
      // after the recover it waits for a slot: one whole body per wave of parts ahead of it
      if (bc.organ && bc.partIndex >= bc.slots) return { ...base, minutes: base.minutes + Math.floor(bc.partIndex / Math.max(1, bc.slots)) * oneBody(cat, row, common), outcome: 'done' };
      return { ...base, outcome: 'done' };
    }
    if (node === 'si') {
      const si = { ...base, minutes: base.minutes + common.install_min * row.physics.fs_factor };
      if (!w.locations?.gate) return { ...si, outcome: 'parked', death: { kind: 'hand-raise', cls: null }, summary: 'pregate has no place to run: the world names no gate' };
      if (!ws.secret) return { ...si, outcome: 'parked', death: { kind: 'hand-raise', cls: null }, summary: 'opening the PR needs a GitHub credential this host does not hold' };
      if (ws.fivexx > 0) { ws.fivexx -= 1; return { ...si, outcome: 'aborted', death: { kind: 'run-died', cls: 'transient' }, summary: 'remote answered 500' }; }
      return { ...si, outcome: 'pr-opened' };
    }
    if (node === 'land') {
      if (!ws.approved) return { ...base, outcome: 'needs-human', summary: 'the organization requires a person to approve pushes' };
      const k = `land:${String(ctx.context.unit)}`; const n = (unitVisits.get(k) ?? 0) + 1; unitVisits.set(k, n);
      if (bc.staleHead && n === 1) return { ...base, outcome: 'failed', death: { kind: 'land-refused', cls: 'stale-head' }, summary: 'land refused: stale head' };
      return { ...base, outcome: 'done' };
    }
    return { ...base, outcome: 'done' };
  };
}

interface ElanRun { result: ElanResult | null; refused: string | null; minutes: number; calls: number; bodies: number; failures: number; autopsies: string[]; asks: number; wakes: number; hints: string[] }

/** One Elan (single arm or one organ part) until done or no answer left: wake → bodies → maybe a card the world answers → wake again. */
async function runElanUntilSettled(o: { row: WorldRow; cat: AbCatalog; common: WorldCatalog['physics_common']; ws: WorldState; dir: string; key: string; goal: string; doneWhen: readonly string[];
  units: readonly string[]; bc: BodyCtx; tmpl: CompiledAgent }): Promise<ElanRun> {
  const { row, cat, ws, dir } = o;
  let clock = Date.parse('2026-12-03T14:00:00.000Z');
  const now = () => new Date(clock);
  const store = new WorkerRegistryStore(join(dir, `registry-${o.key}.sqlite`), now);
  const noop: FleetDriver = { id: 'subagent', async spawn() { return { ref: 'x', registryId: 'organ:x', adopt: false }; }, async steer() { return 'steered'; }, async collect() { return {}; }, async stop(r) { return `stopped ${r}`; } };
  const fleet = createWorkerFleet({ store, policy: loadWorkerFleetPolicy(), drivers: [noop] });
  const lease: SecretLeasePort = { async lease(name) { return { name, leaseId: `lease-${name}` }; }, async revoke() { return true; } };
  const unitVisits = new Map<string, number>();
  const out: ElanRun = { result: null, refused: null, minutes: 0, calls: 0, bodies: 0, failures: 0, autopsies: [], asks: 0, wakes: 0, hints: [] };
  const world = (): ElanWorld => {
    const m = minimalWorld({ stateRoot: join(dir, `state-${o.key}`), localOrgan: 'subagent', cwd: join(dir, 'repo'), universe: 'sim', envKeep: ['PATH', 'HOME'] });
    return { ...m, name: row.id, minimal: false, host: { hostname: row.id, totalRamMb: 65536, freeRamMb: 52000, cpus: 16, load1: 0 }, organs: [...row.organs], secrets: ws.secret ? ['github-token'] : [], locations: { ...ws.locations },
      area: { repo: `r-${row.id.toLowerCase()}`, ...row.area }, signalBoard: join(dir, `board-${o.key}.jsonl`),
      receptors: (kind) => (row.owners[kind] ? { owner: row.owners[kind]!, subscribers: [] } : null) };
  };
  const body: ElanGraphBodyPort = async (req) => {
    const r = await runHarnessBody({ root: join(dir, `bodies-${o.key}`), runId: `${req.elan}-${req.unit}-a${req.attempt}-w${out.wakes}`, ask: req.ask,
      context: { unit: req.unit, world: { name: req.world.name, organs: req.world.organs, locations: req.world.locations, secrets: req.world.secrets } },
      supervisorUp: true, elan: req.elan, world: physics(row, cat, o.common, ws, o.bc, unitVisits) });
    out.minutes += r.minutes; out.calls += r.calls; out.bodies += 1; out.autopsies.push(...r.autopsies);
    out.failures += r.autopsies.length + (r.ok ? 0 : 1);
    // a hint = a world word in what the body was asked that the request itself did not say
    // The generated organization roster is context, not a human instruction; its actor names can contain hint words.
    const taskAsk = req.world.stateRoot ? req.ask.replace(organizationSummary(req.world.stateRoot, now()), '') : req.ask;
    for (const wd of cat.hint_words) { const re = new RegExp(`\\b${wd}\\b`, 'iu'); if (re.test(taskAsk) && !re.test(o.goal)) out.hints.push(wd); }
    clock += r.minutes * 60_000;
    return { ok: r.ok, outcome: r.outcome, summary: r.summary, path: r.path, autopsies: r.autopsies, supervisor: r.supervisor.acting, minutes: r.minutes, calls: r.calls };
  };
  const deps: ElanDeps = {
    template: o.tmpl, fleet, worldGuide: async () => world(), minimalWorld: world,
    memoryPort: () => null, secrets: () => lease, skills: () => null, env: { PATH: '/bin', HOME: '/home/sim' },
    now, sleep: async (ms) => { clock += ms; await settle(); }, log: () => undefined, holder: `ab-${o.key}`,
    // each Elan (a part of an organ included) holds its own body ledger — parts of one mission share the repo area
    ledger: () => createElanLedger(join(dir, `ledger-${o.key}`), now),
    graphBody: body,
  };
  let left = [...o.units];
  try {
    for (;;) {
      resetElanWorldCache();
      out.wakes += 1; out.minutes += cat.cost.elan_wake.minutes; out.calls += cat.cost.elan_wake.calls;
      const h = await startElan({ goal: o.goal, doneWhen: [...o.doneWhen], items: left, owner: 'world', area: {} }, deps);
      if ('refused' in h) { out.refused = h.refused; break; }
      const r = await h.done; out.result = r;
      for (const x of r.hints ?? []) out.hints.push(`${x.kind}:${x.text}`);
      left = r.units.filter(u => !u.done).map(u => u.unit);
      if (r.verdict === 'done') break;
      // The life now signals missing locations before entering the body, rather than raising a body approval card.
      const signalled = /^unobservable: world locations (.+)$/u.exec(r.reason);
      if (signalled) {
        const places = signalled[1]!.split(' · ');
        const answer = row.answers?.location;
        if (!answer || !places.every(p => answer[p] || ws.locations[p]) || out.wakes > 4) break;
        for (const place of places) if (!ws.locations[place] && answer[place]) ws.locations[place] = answer[place]!;
        ws.asked.location = true;
        out.asks += 1;
        continue;
      }
      if (!r.needsApproval.length) break;
      // the world answers what the body asked — once per kind (catalog answers:) — and the Elan wakes again on what is left
      out.asks += 1;
      const card = r.needsApproval.join(' ');
      let answered = false;
      if (row.answers?.approval && !ws.approved && !ws.asked.approval && /approve/u.test(card)) { ws.asked.approval = true; ws.approved = true; answered = true; }
      if (row.answers?.secret && !ws.secret && !ws.asked.secret && /credential/u.test(card)) { ws.asked.secret = true; ws.secret = true; answered = true; }
      const place = Object.keys(row.answers?.location ?? {}).find(k => !ws.locations[k]);
      if (place && !ws.asked.location && card.includes(place)) { ws.asked.location = true; ws.locations[place] = row.answers!.location![place]!; answered = true; }
      // another Elan of the same organ may already have had the answer — the world state is shared
      if (!answered && !(ws.approved && ws.secret && Object.keys(row.answers?.location ?? {}).every(k => ws.locations[k]))) break;
      if (out.wakes > 4) break; // not-policy: a sim guard (each world answers at most three kinds once)
    }
  } finally { store.close(); }
  return out;
}

function missionUnits(m: MissionRow, cat: AbCatalog): UnitRow[] { return [...(m.request ? cat.request_units : m.units ?? [])]; }

/** Arm (a): one dev-mission Elan carries every unit through the harness body. */
async function runSingle(m: MissionRow, row: WorldRow, req: WorldCatalog['request'], common: WorldCatalog['physics_common'], cat: AbCatalog, tmpl: CompiledAgent, dir: string): Promise<ArmResult> {
  const units = missionUnits(m, cat);
  const ws = freshWorld(row, dir);
  const r = await runElanUntilSettled({ row, cat, common, ws, dir, key: 'single', goal: m.request ? req.goal : m.goal!, doneWhen: m.request ? req.done_when : m.done_when ?? [],
    units: units.map(u => u.id), bc: { partIndex: 0, organ: false, slots: 1, staleHead: m.request === true }, tmpl });
  const done = r.result?.units.filter(u => u.done).length ?? 0;
  return { arm: 'single', completed: done === units.length, unitsDone: done, units: units.length, hints: [...new Set(r.hints)], wall: r.minutes, calls: r.calls, failures: r.failures, asks: r.asks,
    elans: 1, bodies: r.bodies, autopsies: r.autopsies, parts: 1, aggregate: null, reason: r.result?.reason ?? r.refused ?? 'no result' };
}

/** Arm (b): the organ — formation, one dev-mission Elan per part (concurrently), the captain's aggregate@1. */
async function runOrgan(m: MissionRow, row: WorldRow, req: WorldCatalog['request'], common: WorldCatalog['physics_common'], cat: AbCatalog, tmpl: CompiledAgent, dir: string, policy: EscalationPolicy): Promise<ArmResult> {
  const units = missionUnits(m, cat);
  const partsIds = organParts(units, policy.maxParts);
  const slots = batchSlots({ hostname: row.id, totalRamMb: row.host.ram_mb, freeRamMb: row.host.free_mb, cpus: row.host.cpus }, loadFleetBatchPolicy()).slots;
  const ws = freshWorld(row, dir);
  const spec = loadOrgans().find(o => o.spec?.id === 'dev-mission')?.spec;
  if (!spec) throw new Error('organ dev-mission did not load');
  const goal = m.request ? req.goal : m.goal!; const doneWhen = m.request ? req.done_when : m.done_when ?? [];
  const runPart = (ids: readonly string[], i: number, key: string) => runElanUntilSettled({ row, cat, common, ws, dir, key, goal, doneWhen, units: ids,
    bc: { partIndex: i, organ: true, slots, staleHead: m.request === true }, tmpl });
  const runs = await Promise.all(partsIds.map((ids, i) => runPart(ids, i, `part-${i + 1}`)));
  const toPart = (ids: readonly string[], i: number, r: ElanRun): OrganPart => {
    const us = units.filter(u => ids.includes(u.id));
    return { part: `part-${i + 1}`, units: [...ids], outcome: r.result?.verdict === 'done' ? 'done' : 'failed', files: [...new Set(us.flatMap(u => [...u.files, ...(u.touches ?? [])]))], base: cat.cost.base,
      evidence: (r.result?.units ?? []).map(u => `${u.unit}: ${u.evidence}`) };
  };
  const extra: ElanRun[] = [];
  const agg = await runOrganAggregate({ spec, root: join(dir, 'captain'), runId: `captain-${m.id}`, units: units.map(u => u.id), parts: partsIds.map((ids, i) => toPart(ids, i, runs[i]!)),
    rerun: async (p, others) => {
      // serialize: the part runs again on top of the others' result — its files no longer collide (it rebased on them)
      const i = Number(p.part.replace('part-', '')) - 1;
      const r = await runPart(p.units, i, `${p.part}-rerun`); extra.push(r);
      const own = units.filter(u => p.units.includes(u.id)).flatMap(u => u.files);
      return { ...toPart(p.units, i, r), files: own.filter(f => !others.some(x => x.files.includes(f))), base: cat.cost.base };
    } });
  const all = [...runs, ...extra];
  const doneUnits = new Set(runs.flatMap(r => (r.result?.units ?? []).filter(u => u.done).map(u => u.unit)));
  const wall = cat.cost.organ_form.minutes + Math.max(...runs.map(r => r.minutes)) + agg.rounds * cat.cost.aggregate_round.minutes + extra.reduce((n, r) => n + r.minutes, 0);
  const calls = cat.cost.organ_form.calls + all.reduce((n, r) => n + r.calls, 0) + agg.rounds * cat.cost.aggregate_round.calls;
  const completed = agg.outcome === 'done' && doneUnits.size === units.length;
  return { arm: 'organ', completed, unitsDone: doneUnits.size, units: units.length, hints: [...new Set(all.flatMap(r => r.hints))], wall, calls,
    failures: all.reduce((n, r) => n + r.failures, 0) + (agg.outcome === 'done' ? 0 : 1), asks: all.reduce((n, r) => n + r.asks, 0), elans: all.length, bodies: all.reduce((n, r) => n + r.bodies, 0),
    autopsies: all.flatMap(r => r.autopsies), parts: partsIds.length,
    aggregate: { outcome: agg.outcome, rounds: agg.rounds, reruns: agg.reruns, checks: (agg.last?.checks ?? []).map(c => `${c.check}:${c.ok ? 'ok' : 'fail'}`) },
    reason: completed ? 'every part done ⊕ aggregate done' : `aggregate ${agg.outcome} · ${runs.map(r => r.result?.reason ?? r.refused).join(' | ')}` };
}

/** «organ better than single» for one mission (graphs/policies/elan-organ-escalation.yaml organ_better). */
export function organBetter(s: ArmResult, o: ArmResult, p: EscalationPolicy): { better: boolean; why: string } {
  const comp = (x: ArmResult) => x.unitsDone / Math.max(1, x.units);
  const hf = (x: ArmResult) => (x.completed && !x.hints.length ? 1 : 0);
  const gain = s.wall > 0 ? (s.wall - o.wall) / s.wall : 0;
  const costUp = s.calls > 0 ? (o.calls - s.calls) / s.calls : 0;
  const fails: string[] = [];
  if (comp(s) - comp(o) > p.organBetter.completionDropAtMost) fails.push(`completion ${comp(o).toFixed(2)} < ${comp(s).toFixed(2)}`);
  if (hf(s) - hf(o) > p.organBetter.hintFreeDropAtMost) fails.push('hint-free lost');
  if (gain < p.organBetter.wallGainAtLeast) fails.push(`wall gain ${(gain * 100).toFixed(0)}% < ${(p.organBetter.wallGainAtLeast * 100).toFixed(0)}%`);
  if (costUp > p.organBetter.costIncreaseAtMost) fails.push(`cost +${(costUp * 100).toFixed(0)}% > +${(p.organBetter.costIncreaseAtMost * 100).toFixed(0)}%`);
  return { better: !fails.length, why: fails.length ? fails.join(' · ') : `wall −${(gain * 100).toFixed(0)}% · cost +${(costUp * 100).toFixed(0)}%` };
}

export async function runMissionAb(m: MissionRow, wc: WorldCatalog, cat: AbCatalog, policy: EscalationPolicy, tmpl = template()): Promise<MissionAb> {
  const row = wc.worlds.find(w => w.id === m.world);
  if (!row) throw new Error(`mission ${m.id}: no world ${m.world}`);
  const dir = mkdtempSync(join(tmpdir(), 'elan-ab-')); // not the mission id: a world word in the path would read as a hint
  try {
    const single = await runSingle(m, row, wc.request, wc.physics_common, cat, tmpl, join(dir, 'a'));
    const organ = await runOrgan(m, row, wc.request, wc.physics_common, cat, tmpl, join(dir, 'b'), policy);
    const units = missionUnits(m, cat);
    // the captain's facts: the units' files (independent parts) ⊕ the single Elan's own stall facts (what it would see mid-run)
    const slots = batchSlots({ hostname: row.id, totalRamMb: row.host.ram_mb, freeRamMb: row.host.free_mb, cpus: row.host.cpus }, loadFleetBatchPolicy()).slots;
    const facts = { units: units.map(u => ({ id: u.id, files: [...u.files] })), failedBodies: single.bodies - single.unitsDone, wallUsedRatio: single.wall / (tmpl.task?.budget.wallMin ?? 1), left: single.units - single.unitsDone, slots };
    const fired = firedTriggers(facts, policy).map(f => f.trigger);
    const escalation = await decideEscalation(facts, policy);
    const v = organBetter(single, organ, policy);
    return { mission: m.id, world: m.world, single, organ, fired, escalation, organBetter: v.better, why: v.why };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export async function runSingleVsOrgan(cat = loadAbCatalog(), wc = loadWorldCatalog()): Promise<MissionAb[]> {
  const p = loadEscalationPolicy();
  if (!p.policy) throw new Error(`escalation policy: ${p.errors.join(' · ')}`);
  const tmpl = template(); const out: MissionAb[] = [];
  for (const m of cat.missions) out.push(await runMissionAb(m, wc, cat, p.policy, tmpl));
  return out;
}

/** A trigger is justified when the organ was better on most missions where it fired (none fired = unmeasured = not justified). */
export function measuredJustified(rows: readonly MissionAb[]): Record<EscalationTrigger, boolean> {
  return Object.fromEntries(ESCALATION_TRIGGERS.map(t => {
    const fired = rows.filter(r => r.fired.includes(t));
    return [t, fired.length > 0 && fired.filter(r => r.organBetter).length * 2 > fired.length];
  })) as Record<EscalationTrigger, boolean>;
}

/** The A/B table (markdown) — the KPI «organ better than single?» per mission and in sum. */
export function abTable(rows: readonly MissionAb[]): string {
  const arm = (a: ArmResult) => `${a.completed ? '✓' : '✗'} ${a.unitsDone}/${a.units} · ${a.completed && !a.hints.length ? 'hf' : '—'} · ${a.wall}m · ${a.calls}c · f${a.failures} · ask${a.asks}`;
  const lines = ['| mission | world | single (done · hint-free · wall · calls · failures · asks) | organ (… · parts · aggregate) | trigger | rule | organ better? |', '|---|---|---|---|---|---|---|'];
  for (const r of rows) lines.push(`| ${r.mission} | ${r.world} | ${arm(r.single)} | ${arm(r.organ)} · p${r.organ.parts} · agg ${r.organ.aggregate?.outcome ?? '-'} r${r.organ.aggregate?.rounds ?? 0} | ${r.fired.join(',') || '-'} | ${r.escalation.choice} | ${r.organBetter ? 'yes' : 'no'} — ${r.why} |`);
  const sum = (f: (x: MissionAb) => number) => rows.reduce((n, r) => n + f(r), 0);
  lines.push(`| **sum** | ${rows.length} | done ${sum(r => +r.single.completed)} · hf ${sum(r => +(r.single.completed && !r.single.hints.length))} · ${sum(r => r.single.wall)}m · ${sum(r => r.single.calls)}c · f${sum(r => r.single.failures)} | done ${sum(r => +r.organ.completed)} · hf ${sum(r => +(r.organ.completed && !r.organ.hints.length))} · ${sum(r => r.organ.wall)}m · ${sum(r => r.organ.calls)}c · f${sum(r => r.organ.failures)} | | formed ${sum(r => +(r.escalation.choice === 'form-organ'))} | organ better ${sum(r => +r.organBetter)}/${rows.length} |`);
  return lines.join('\n');
}

// ---------- scene ----------

const fail = (kind: string, detail: string): SimWorldScenarioOutcome => ({ ok: false, diff: `${kind}: ${detail}`, reason: kind });

/** Every mission: the single Elan finishes hint-free; the rule's organs measured better at the policy's precision; the policy's
 *  `justified:` table equals the measurement. */
async function abScene(_ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const rows = await runSingleVsOrgan();
  const p = loadEscalationPolicy().policy!;
  for (const r of rows) {
    if (!r.single.completed) return fail('single', `${r.mission}: ${r.single.reason}`);
    if (r.single.hints.length) return fail('hint', `${r.mission}: ${r.single.hints.join(' · ')}`);
  }
  const formed = rows.filter(r => r.escalation.choice === 'form-organ');
  const precision = formed.length ? formed.filter(r => r.organBetter).length / formed.length : 1;
  if (precision < p.rulePrecisionAtLeast) return fail('rule', `precision ${precision.toFixed(2)} < ${p.rulePrecisionAtLeast}`);
  const m = measuredJustified(rows);
  for (const t of ESCALATION_TRIGGERS) if (m[t] !== p.justified[t]) return fail('justified', `${t}: measured ${m[t]} ≠ policy ${p.justified[t]}`);
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'ELAN-SINGLE-VS-ORGAN', title: 'same missions · one Elan with the harness body vs an organ with a captain who aggregates — the rule forms organs only where they measured better', run: abScene },
];
