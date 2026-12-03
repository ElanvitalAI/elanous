// Elan life — the ONE shared executor kind of every `mode: task` agent.yaml (node kind `elan.life` · no agent-specific TS · D19).
// RFC 내부 문서 `LOOP-AGENT-V5` §5 (S0~S7) · 대표 12-02 22:1x~23:2x.
//
// S: TA runs one card in a Pod and forgets · a hand forgets per tab · a loop agent is a singleton that cannot take a finite job.
// C: lifetime · isolation · memory are welded to the shape; a small job pays for a Pod, and the second job starts from zero.
// Q: what is the one life that wakes a template instance, does the job with its OWN body, then cleans, learns and sleeps — light
//    for a one-liner, heavy only when the job is heavy — and stays the same on HQ, a laptop or a customer PC?
// A: this life. An Elan has its own body from the start: a light core (this process: supervise tick ⊕ Elan memory ⊕ Elan pack ⊕
//    its workflow). The body grows organs as the job needs them (대표 23:2x «자기 몸이 기관을 키우고 막을 두른다») — the fleet drivers
//    reused as organ generators, owned by the Elan, living and dying with it (registry: the Elan's row ⊕ organ rows whose parent
//    is the Elan): feather = core thought (subagent) · normal = its own terminal (hand · PTY tab) · heavy = its own worktree layer
//    (child-harness) or a Pod membrane (ta). Which organ is the supervise tick's weight decision — no outside selector. Hand tabs
//    and TA stay separate workers; an Elan never borrows one.
//    Stages: weigh (task.weight · policy only) → wake: world guide (feather: cached) → area → claim (one active per area · pool)
//    → sanitize env ⊕ secret lease → load: Elan pack (feather: one recipe) ⊕ skills check (missing → install proposal · stop) ⊕
//    recall (Elan memory) → run: the pack workflow (graph runner v2 YAML) — `handler:elan-work` nodes run the work units on organs
//    under budgeted supervise ticks (tick_budget_sec · heavy_floor_sec = the v4 main-tick numbers) · `handler:elan-skill` nodes
//    call the skill port · `handler:elan-approval` nodes ask the approval port for one card (none · no answer → the card is listed
//    in needsApproval and the run stops there) · a work node's `input.units` scopes it to those units (one step at a time) · growing the next organ is an L1 variant choice inside the effective cap (cap-inherit.ts) · past the
//    class's top organ the Elan lifts one weight class · fewer units than heavy needs → it steps down → judge each unit by
//    done-when → collect → cleanse (organs stopped and cleaned · leases revoked · receipt: residue 0 · values 0) → hibernate
//    (episode ⊕ lessons → Elan memory · verified → template · verified across areas → Elan pack version) → dormant-warm with 0
//    organs, or retired. Self-destruct: budget · repeated failure · stop → the same cleanse, failed, one state.health incident.
// 세 얼굴: 관측 = the result envelope (weight history · organs · device calls · cleanse receipt) ⊕ the ledger row ⊕ `elan.*` log ·
// 판단 근거 = agent.yaml task: ⊕ $policies ⊕ the world model ⊕ recalled lessons (keys cited) · 수복과 인계 = grow the next organ →
// lift weight → proposal envelope → self-destruct incident (the world's state.health owner).
import { capChangeAllowed, CAP_REQUIREMENT, type CapLevel } from '../../graph-runner/cap-inherit.js';
import type { GraphMemoryPort } from '../../graph-runner/graph-memory-port.js';
import type { GraphTemplateSpec } from '../../self-implement/graph-yaml.js';
import type { FleetCleanup, WorkerFleet } from '../../worker/fleet.js';
import { batchSlots, liveBatchHost, loadFleetBatchPolicy } from '../../worker/fleet-batch.js';
import type { CompiledAgent } from '../v3/agent-yaml.js';
import { createElanLedger, type ElanLedger } from './elan-ledger.js';
import { createElanMemory, type ElanMemory } from './elan-memory.js';
import { applyElanAddNode, currentElanGraph, markElanGraphHelped, rollbackElanGraph, type ElanAddNode, type ElanGraphReceipt } from './elan-graph.js';
import { approvalCardOf, bodyGraphOf, growElanPack, loadElanPack, parseElanPack, parseElanWorkflow, recipesFor, skillOf, workflowSkills, workUnitsOf, type ElanPack, type ElanPackBase, type ElanRecipe } from './elan-pack.js';
export { DEFAULT_ELAN_WORKFLOW, parseElanWorkflow, workflowSkills } from './elan-pack.js';
import type { ElanLease, SecretLeasePort } from './secrets.js';
import { createSignalPort, type ElanSignal, type ElanSignalPort } from './signals.js';
import { ELAN_WEIGHTS, type ElanSignalKind, type ElanWeight, type TaskSpec } from './task-spec.js';
import { areaOf, askWorld, sanitizedEnv, type ElanWorld, type WorldGuidePort } from './world.js';
import { elanWorkdirRefusalLine, validateElanWorkdirContract, type ElanWorkdirContract, type ElanWorkdirPolicy } from '../../worker/workdir-contract.js';

// ---------- ports ----------

/** One approval card of an `handler:elan-approval` node — the person (or the decision owner the world names) answers it. */
export interface ElanApprovalCard { readonly elan: string; readonly template: string; readonly node: string; readonly card: string }
export interface ApprovalPort {
  /** approved · rejected · null = no answer yet (the run stops with the card in needsApproval). */
  ask(card: ElanApprovalCard): Promise<'approved' | 'rejected' | null>;
}
export interface SkillPort {
  /** Run one skill (SKILL.md · scripts · or an eln plugin bundle as a capability provider) — ok + its output line. */
  run(name: string, input: { readonly goal: string; readonly elan: string }): Promise<{ readonly ok: boolean; readonly output: string }>;
}
/** One done-when line judged against one unit's organ result. `null` ok = cannot tell (counts as not done). */
export type DoneWhenJudge = (check: string, ctx: { readonly unit: string; readonly result: { ok: boolean; summary: string }; readonly pack: ElanPackBase; readonly world: ElanWorld }) => Promise<{ ok: boolean | null; evidence: string }>;

export interface ElanRequest {
  readonly goal: string;
  readonly doneWhen?: readonly string[];
  /** Work units (PR numbers · files …) — none = the goal itself is one unit. */
  readonly items?: readonly string[];
  /** Area-key values the caller knows (the world fills the rest). */
  readonly area?: Readonly<Record<string, string>>;
  readonly owner: string;
  readonly parent?: string | null;
  /** The parent's remaining ARG cap (L0~L3) — effective = min(this, the template's). */
  readonly parentCap?: CapLevel;
  /** Wake this dormant instance (eln elan wake) instead of any warm one. */
  readonly reuse?: string | null;
  /** ELAN-HINT-FREE-KPI: what a person / OP injected OUTSIDE the world guide for this run (a CLI approval · an explicit workdir …).
   *  The Elan adds its own: request area keys and every steer note. Recorded in the envelope `hints` (hint-free = []). */
  readonly hints?: readonly ElanHint[];
}

/** One piece of information given to the Elan outside its world (대표 12-03 21:3x «힌트를 많이 주면 적응형이 떨어진다»). */
export interface ElanHint { readonly kind: 'area' | 'steer' | 'approval' | 'workdir' | 'other'; readonly from: string; readonly text: string }

export interface ElanDeps {
  readonly template: CompiledAgent;
  readonly fleet: WorkerFleet;
  readonly worldGuide: WorldGuidePort | null;
  readonly minimalWorld: () => ElanWorld;
  /** The memory store the world names (null = no memory here). */
  readonly memoryPort: (world: ElanWorld) => GraphMemoryPort | null;
  readonly secrets: (world: ElanWorld) => SecretLeasePort | null;
  readonly skills: (world: ElanWorld) => SkillPort | null;
  readonly judge?: DoneWhenJudge;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** The workflow text the pack names (read from the package) — '' = the default one-work-step workflow. */
  readonly workflowText?: string;
  readonly now: () => Date;
  readonly sleep: (ms: number) => Promise<void>;
  readonly log: (event: string, data: Record<string, unknown>) => void;
  /** This process's ledger holder token. */
  readonly holder: string;
  /** The approval port for `handler:elan-approval` nodes (absent = every card is listed in needsApproval and the run stops there). */
  readonly approval?: ApprovalPort;
  /** Ledger factory (default: the world's ledger root). */
  readonly ledger?: (world: ElanWorld) => ElanLedger;
  /** The supervise tick's graph judgement at hibernate after a failed run (a lesson · a recipe · a voice turn): an add-node on the
   *  Elan's own workflow, gated by the ARG ceiling (in the vocabulary = L2 · applied with a receipt · outside = a proposal). */
  readonly graphChange?: (view: { readonly template: string; readonly graphText: string; readonly reason: string; readonly organs: readonly { unit: string; organ: string; ok: boolean | null }[] }) => ElanAddNode | null;
  /** ELAN-WORKDIR-CONTRACT: the run's workdir contract, resolved ONCE by this parent for the claimed instance (universe · repo ·
   *  the eln entry · env · cleanup) — validated at wake, passed to every organ as params.workdir, recorded in the envelope.
   *  Absent = organs resolve their own (a sim world with in-process organs only). */
  readonly workdir?: { readonly resolve: (run: { readonly id: string; readonly world: ElanWorld }) => ElanWorkdirContract; readonly policy: ElanWorkdirPolicy };
  /** ELAN-MISSION-VIA-HARNESS-GRAPH: the body port of `handler:elan-graph` nodes — runs one unit of the mission through a graph YAML
   *  (the harness graph) under the graph's own supervisor (kit/elan-mission/harness-body). Absent = such a node fails, named. */
  readonly graphBody?: ElanGraphBodyPort;
}

/** One unit through a body graph (the harness graph): world facts ride in `world` (receptor) — the ask is the request alone. */
export interface ElanGraphBodyRun {
  readonly ok: boolean;
  /** The terminal the body ended on (done · failed · needs-human · rework). */
  readonly outcome: string;
  readonly summary: string;
  readonly path: readonly string[];
  readonly autopsies: readonly string[];
  readonly supervisor: string;
  readonly minutes?: number;
  readonly calls?: number;
}
export type ElanGraphBodyPort = (req: { readonly elan: string; readonly unit: string; readonly ask: string; readonly graph: string; readonly world: ElanWorld;
  readonly workdir: ElanWorkdirContract | null; readonly attempt: number }) => Promise<ElanGraphBodyRun>;

export interface ElanCleanseReceipt {
  readonly organsStopped: number;
  readonly worktreesLeft: number;
  readonly leases: number;
  readonly revoked: number;
  /** Lease values that appeared anywhere in the envelope (always 0 — the Elan never holds one). */
  readonly values: 0;
  readonly residue: readonly string[];
  /** Organ worktrees kept on purpose for autopsy (failed bodies · ELAN-WORKDIR-CONTRACT) — not residue. */
  readonly autopsyKept?: readonly string[];
}
export interface ElanDeviceCalls {
  world: number; secrets: number; memoryRead: number; memoryWrite: number; promote: number; packGrowth: number; signals: number; skills: number;
}
export interface ElanResult {
  readonly id: string;
  readonly template: string;
  readonly generation: number;
  readonly warm: boolean;
  readonly verdict: 'done' | 'failed';
  readonly reason: string;
  readonly weight: ElanWeight;
  readonly weights: readonly { readonly weight: ElanWeight; readonly why: string }[];
  readonly world: { readonly name: string; readonly minimal: boolean; readonly reason: string };
  readonly area: string;
  /** Organs grown (the «steps» a lesson saves). */
  readonly steps: number;
  readonly ticks: number;
  readonly organs: readonly { readonly unit: string; readonly organ: string; readonly ok: boolean | null; readonly refused?: string }[];
  readonly units: readonly { readonly unit: string; readonly done: boolean; readonly evidence: string }[];
  readonly recalled: readonly string[];
  /** A recalled lesson changed what this instance did (lesson apply KPI). */
  readonly lessonApplied: boolean;
  readonly recipes: readonly string[];
  readonly skillsRun: readonly string[];
  readonly needsApproval: readonly string[];
  readonly packVersion: number;
  readonly cleanse: ElanCleanseReceipt;
  readonly signals: readonly ElanSignal[];
  readonly devices: ElanDeviceCalls;
  readonly selfDestruct: boolean;
  /** The workflow version this run walked · what the supervise tick did to the graph after it (receipts carry before/after hashes). */
  readonly graph: { readonly version: number; readonly hash: string; readonly changes: readonly { readonly applied: boolean; readonly receipt?: ElanGraphReceipt; readonly why?: string }[] };
  /** The run's workdir contract every organ got (null = none resolved — organs resolved their own). */
  readonly workdir?: ElanWorkdirContract | null;
  /** Everything injected outside the world guide (request hints ⊕ area keys ⊕ steer notes) — [] = a hint-free run (ELAN-HINT-FREE-KPI). */
  readonly hints?: readonly ElanHint[];
  /** `handler:elan-graph` runs: one row per unit attempt through the body graph (path length · autopsy routes · who supervised). */
  readonly bodies?: readonly { readonly unit: string; readonly graph: string; readonly outcome: string; readonly steps: number; readonly autopsies: readonly string[]; readonly supervisor: string; readonly minutes: number; readonly calls: number }[];
}

export interface ElanHandle {
  readonly id: string;
  readonly done: Promise<ElanResult>;
  /** send · steer: the next organ's goal carries the note (a live organ that takes steer gets it now). */
  note(text: string): Promise<void>;
  stop(reason: string): void;
  progress(): { readonly weight: ElanWeight; readonly steps: number; readonly ticks: number; readonly stage: string };
}

// ---------- pure parts ----------

const words = (s: string): number => s.trim().split(/\s+/u).filter(Boolean).length;

/** Weigh the job (대표 23:0x «변신») — feather when small and no recipe matched, heavy when many units, else normal. */
export function weighJob(spec: TaskSpec, pack: ElanPackBase, goal: string, items: number): { weight: ElanWeight; why: string } {
  const w = spec.weight;
  const matched = recipesFor(pack, goal);
  if (items >= w.heavyItemsMin) return { weight: 'heavy', why: `${items} units ≥ heavy_items_min ${w.heavyItemsMin}` };
  if (items <= w.featherItemsMax && words(goal) <= w.featherWordsMax && matched.length === 0) return { weight: 'feather', why: `${words(goal)} words · ${items} unit · no pack recipe` };
  return { weight: 'normal', why: matched.length ? `pack recipe ${matched[0]!.id}` : `${words(goal)} words > feather_words_max ${w.featherWordsMax}` };
}

/** Default judge: `probe:<name>` → the pack judge (result_contains when given) · otherwise the organ's own verdict. */
export const defaultDoneWhenJudge: DoneWhenJudge = async (check, ctx) => {
  const m = /^probe:([a-z][a-z0-9-]*)$/u.exec(check.trim());
  if (m) {
    const j = ctx.pack.judges[m[1]!];
    if (!j) return { ok: null, evidence: `no judge ${m[1]} in the Elan pack` };
    if (j.resultContains) return { ok: ctx.result.ok && ctx.result.summary.includes(j.resultContains), evidence: `${m[1]}: result ${ctx.result.summary.includes(j.resultContains) ? 'has' : 'lacks'} «${j.resultContains}»` };
  }
  return { ok: ctx.result.ok, evidence: `organ result ${ctx.result.ok ? 'ok' : 'failed'}` };
};

// ---------- the life ----------

const worldCache = new Map<string, ElanWorld>();
/** Test seam: forget cached world answers. */
export function resetElanWorldCache(): void { worldCache.clear(); }

const RUNG_LESSON = /(?:^|\s)rung=([a-z][a-z0-9-]*)/u;

export async function startElan(req: ElanRequest, deps: ElanDeps): Promise<ElanHandle | { readonly refused: string }> {
  const t = deps.template;
  const spec = t.task;
  if (t.mode !== 'task' || !spec) return { refused: `${t.id} is not a task template (mode: task)` };
  const goal = req.goal.trim();
  const doneWhen = [...(req.doneWhen ?? []), ...spec.doneWhen].map(s => s.trim()).filter(Boolean);
  if (!goal) return { refused: 'goal is required' };
  if (!doneWhen.length) return { refused: 'done_when is required (the request or the template) — an Elan without done-when is never started' };
  const parsedPack = parseElanPack(t.domainPackText ?? '', t.id);
  if (!parsedPack.pack) return { refused: `Elan pack: ${parsedPack.errors.join('; ')}` };
  const base = parsedPack.pack;
  const baseWorkflow = deps.workflowText ?? t.workflowText ?? '';
  const wf0 = parseElanWorkflow(baseWorkflow);
  if (!wf0.graph) return { refused: `Elan workflow: ${wf0.errors.join('; ')}` };
  // no items → the units the workflow's work nodes are scoped to (a step-by-step workflow names its own steps) · else the goal
  const scoped = [...new Set(wf0.graph.nodes.filter(n => n.recipe === 'handler:elan-work').flatMap(n => workUnitsOf(n) ?? []))];
  const items = req.items?.length ? [...req.items] : scoped.length ? scoped : [goal];
  const devices: ElanDeviceCalls = { world: 0, secrets: 0, memoryRead: 0, memoryWrite: 0, promote: 0, packGrowth: 0, signals: 0, skills: 0 };

  // ── weigh ──
  const first = weighJob(spec, base, goal, items.length);
  let weight: ElanWeight = first.weight;
  const weights: { weight: ElanWeight; why: string }[] = [first];
  const cls = () => spec.weight.classes[weight];

  // ── wake: the world ──
  const guideReq = { template: t.id, goal, ladder: spec.organs.ladder, secretScope: spec.secretScope, signals: spec.signals, needs: base.needs };
  let world: ElanWorld; let worldReason: string;
  const cached = worldCache.get(t.id);
  if (cls().world === 'cached' && cached) { world = cached; worldReason = `cached world (${cached.name})`; }
  else {
    devices.world += deps.worldGuide ? 1 : 0;
    const asked = await askWorld(deps.worldGuide, guideReq, deps.minimalWorld);
    world = asked.world; worldReason = asked.reason;
    worldCache.set(t.id, world);
  }
  const slots = batchSlots(world.host ?? liveBatchHost(), loadFleetBatchPolicy());
  if (slots.slots < 1) return { refused: `no organ capacity on world host (${slots.limitedBy}: 0 slots)` };
  const area = areaOf(spec.memory.areaKey, world, req.area ?? {});
  if ('missing' in area) return { refused: `area key ${area.missing.join(' · ')} unknown in world ${world.name} — pass --area ${area.missing[0]}=…` };
  // the Elan's own graph now: the template's, or the version its supervise tick grew (elan-graph.ts · receipts · rollback)
  const graphNow = currentElanGraph(world.packRoot, t.id, baseWorkflow);
  const wf = parseElanWorkflow(graphNow.text);
  if (!wf.graph) return { refused: `Elan workflow v${graphNow.version}: ${wf.errors.join('; ')}` };
  const graph = wf.graph;
  const ladder = spec.organs.ladder.filter(r => world.organs.includes(r));
  if (!ladder.length) return { refused: `world ${world.name} offers none of the ladder rungs (${spec.organs.ladder.join(' · ')})` };

  const ledger = (deps.ledger ?? ((w: ElanWorld) => createElanLedger(w.ledgerRoot, deps.now)))(world);
  const wallMin = Math.min(spec.budget.wallMin, world.budget.wallMin ?? Infinity);
  const claim = ledger.claim({ template: t.id, area: area.id, goal, owner: req.owner, parent: req.parent ?? null, holder: deps.holder,
    maxActive: spec.pool.maxActive, staleMs: wallMin * 60_000, reuse: req.reuse ?? null });
  if (!claim.ok) return { refused: `${claim.refused}: ${claim.detail}` };
  const row = claim.row;
  const id = row.id;
  // ── the workdir contract: resolved once here, validated before any organ (a refused contract starts nothing) ──
  let workdir: ElanWorkdirContract | null = null;
  if (deps.workdir) {
    try { workdir = deps.workdir.resolve({ id, world }); } catch (error) {
      const why = `workdir contract: ${error instanceof Error ? error.message : String(error)}`;
      ledger.end(id, deps.holder, 'failed', why, null, spec.pool.maxWarm);
      return { refused: why };
    }
    const v = validateElanWorkdirContract(workdir, { scope: 'run', policy: deps.workdir.policy });
    if (!v.ok) {
      const why = elanWorkdirRefusalLine(v);
      deps.log('elan.workdir.refused', { elan: id, reasons: v.reasons });
      ledger.end(id, deps.holder, 'failed', why, null, spec.pool.maxWarm);
      return { refused: why };
    }
  }
  const signals: ElanSignalPort = createSignalPort({ world, elan: id, template: t.id, now: deps.now, log: deps.log });
  const signal = (kind: ElanSignalKind, body: string, always = false): void => {
    if (!always && !cls().signals.includes(kind)) return;
    if (!spec.signals.includes(kind)) return;
    devices.signals += 1; signals.emit(kind, body);
  };

  const notes: string[] = [];
  const hints: ElanHint[] = [...(req.hints ?? []),
    ...Object.entries(req.area ?? {}).map(([k, v]): ElanHint => ({ kind: 'area', from: req.owner, text: `${k}=${v}` }))];
  let stopReason: string | null = null;
  let stage = 'wake'; let steps = 0; let ticks = 0;
  const live = new Map<string, string>(); // unit → worker id

  const done = (async (): Promise<ElanResult> => {
    const startedMs = deps.now().getTime();
    const effCap = Math.min(req.parentCap ?? 3, spec.cap) as CapLevel;
    // a world fact the receptor could not read is named (typed · never guessed): one need.resource «unobservable» signal each
    for (const m of workdir?.missing ?? []) signal('need.resource', `unobservable: world fact workdir.${m.fact} — ${m.why}`, true);
    let verdict: 'done' | 'failed' = 'failed'; let reason = ''; let selfDestruct = false;
    const needsApproval: string[] = []; const skillsRun: string[] = []; const recalled: string[] = []; let lessonApplied = false;
    const organs: { unit: string; organ: string; ok: boolean | null; refused?: string }[] = [];
    const cleanups: FleetCleanup[] = [];
    const leases: ElanLease[] = [];
    let memory: ElanMemory | null = null;
    let pack: ElanPack = { ...base, version: 1, lessons: [] };
    let recipes: ElanRecipe[] = [];
    const units = items.map(u => ({ unit: u, rung: 0, consec: 0, done: false, evidence: '' }));

    // ── sanitize ⊕ secrets ──
    const env = sanitizedEnv(deps.env, world.envKeep);
    if (cls().secrets && spec.secretScope.length) {
      const port = deps.secrets(world);
      const allowed = spec.secretScope.filter(n => world.secrets.includes(n));
      const lacking = spec.secretScope.filter(n => !world.secrets.includes(n));
      if (lacking.length) signal('need.resource', `secret lease ${lacking.join(' · ')} not offered by world ${world.name}`);
      for (const name of port ? allowed : []) {
        devices.secrets += 1;
        const l = await port!.lease(name, wallMin);
        if ('refused' in l) signal('need.resource', `secret lease refused: ${l.refused}`); else leases.push(l);
      }
    }

    // ── load: pack · skills · recall ──
    stage = 'load';
    pack = cls().packGrowth || cls().pack === 'full' ? loadElanPack(base, world.packRoot, t.id) : pack;
    recipes = recipesFor(pack, goal);
    if (cls().pack === 'one-recipe') recipes = recipes.slice(0, 1);
    const needSkills = workflowSkills(graph);
    const skillsHere = needSkills.filter(s => world.skillsAvailable?.includes(s));
    const missing = needSkills.filter(s => !skillsHere.includes(s));
    let start = Math.max(0, ladder.indexOf(spec.organs.start));
    const recipeRung = recipes.find(r => r.rung && ladder.includes(r.rung))?.rung;
    if (recipeRung) start = ladder.indexOf(recipeRung);
    const memPort = cls().recall ? deps.memoryPort(world) : null;
    if (memPort) {
      memory = createElanMemory({ port: memPort, tenant: world.memory.tenant, template: t.id, area: area.id, instance: id, forgetAfterD: spec.memory.forgetAfterD });
      devices.memoryRead += 1;
      for (const r of await memory.recall(goal, spec.memory.recallTopK, spec.memory.maxLessons)) {
        recalled.push(`${r.scope}:${r.key}`);
        const m = RUNG_LESSON.exec(r.text);
        if (r.key === 'lesson.rung' && m && ladder.includes(m[1]!) && ladder.indexOf(m[1]!) > start) { start = ladder.indexOf(m[1]!); lessonApplied = true; }
      }
    }
    for (const u of units) u.rung = start;
    const classTop = () => Math.max(0, ladder.indexOf(cls().organMax) >= 0 ? ladder.indexOf(cls().organMax) : ladder.length - 1);
    // a recalled start above the class's top rung lifts the weight before the first organ
    while (start > classTop() && ELAN_WEIGHTS.indexOf(weight) < ELAN_WEIGHTS.length - 1) {
      weight = ELAN_WEIGHTS[ELAN_WEIGHTS.indexOf(weight) + 1]!; weights.push({ weight, why: `recalled start rung ${ladder[start]} is above the lighter class` });
    }

    const budgetOver = (): string | null => {
      const ticksMax = Math.min(spec.budget.ticks, world.budget.ticks ?? Infinity);
      const capsMax = Math.min(spec.budget.organs, world.budget.organs ?? Infinity);
      if (ticks >= ticksMax) return `budget: ticks ${ticks} ≥ ${ticksMax}`;
      if (steps >= capsMax && units.some(u => !u.done && !live.has(u.unit))) return `budget: organs ${steps} ≥ ${capsMax}`;
      if (deps.now().getTime() - startedMs >= wallMin * 60_000) return `budget: wall ${wallMin} min`;
      return null;
    };
    const composeGoal = (unit: string): string => {
      const lines = [items.length > 1 ? `${goal} — ${unit}` : goal];
      for (const r of recipes) lines.push(`recipe ${r.id}: ${r.steps.join(' → ')}`);
      for (const k of recalled) lines.push(`recalled ${k}`);
      for (const p of pack.needs) if (world.locations[p]) lines.push(`${p}: ${world.locations[p]}`);
      for (const n of notes.splice(0)) lines.push(`note: ${n}`);
      lines.push(`done when: ${doneWhen.join(' ∧ ')}`);
      return lines.join('\n');
    };
    let totalFailures = 0;

    /** The work step: every unit on the Elan's organs under budgeted supervise ticks. */
    const workStep = async (scope: readonly string[] | null): Promise<'ok' | 'fail'> => {
      const mine = scope ? units.filter(u => scope.includes(u.unit)) : units;
      if (scope && mine.length !== scope.length) { reason = `workflow: units ${scope.filter(s => !units.some(u => u.unit === s)).join(' · ')} are not work units of this run`; return 'fail'; }
      while (mine.some(u => !u.done)) {
        const tickStart = deps.now().getTime();
        ticks += 1;
        const over = budgetOver();
        // notes from any surface (eln elan steer · a fleet send from another process) reach the next organ ⊕ the live ones
        for (const n of ledger.takeNotes(id, deps.holder)) {
          notes.push(`${n.from}: ${n.text}`);
          hints.push({ kind: 'steer', from: n.from, text: n.text.slice(0, 200) });
          for (const wid of live.values()) await deps.fleet.steer(wid, n.text).catch(() => undefined);
        }
        if (stopReason || ledger.get(id)?.stopRequested) { reason = `stopped: ${stopReason ?? ledger.get(id)?.stopRequested}`; selfDestruct = true; return 'fail'; }
        if (over) { reason = over; selfDestruct = true; return 'fail'; }
        const left = mine.filter(u => !u.done).length;
        // shrink: heavy by size goes back to normal when few units are left — never under an organ the job already grew to
        const normalTop = ladder.indexOf(spec.weight.classes.normal.organMax);
        if (weight === 'heavy' && left < spec.weight.heavyItemsMin && units.every(u => u.done || u.rung <= normalTop)) { weight = 'normal'; weights.push({ weight, why: `${left} units left < heavy_items_min` }); }
        // observe ⊕ judge live organs
        for (const u of mine) {
          const wid = live.get(u.unit);
          if (!wid) continue;
          const c = await deps.fleet.collect(wid);
          if ('refused' in c) { live.delete(u.unit); u.consec += 1; totalFailures += 1; continue; }
          if (!c.final) continue;
          live.delete(u.unit);
          if (c.cleanup) cleanups.push(c.cleanup);
          const result = c.result ?? { ok: false, summary: 'no result' };
          let pass = result.ok; const ev: string[] = [];
          if (pass) for (const check of doneWhen) {
            const j = await (deps.judge ?? defaultDoneWhenJudge)(check, { unit: u.unit, result, pack, world });
            ev.push(j.evidence);
            if (j.ok !== true) pass = false;
          }
          organs.push({ unit: u.unit, organ: ladder[u.rung]!, ok: pass });
          if (pass) { u.done = true; u.evidence = ev.join(' · '); continue; }
          u.consec += 1; totalFailures += 1; u.evidence = ev.join(' · ') || result.summary;
          if (totalFailures >= spec.selfDestruct.maxFailures) { reason = `repeated failure ${totalFailures} ≥ max_failures ${spec.selfDestruct.maxFailures}`; selfDestruct = true; return 'fail'; }
          if (u.consec >= spec.organs.climbAfterFailures) {
            if (u.rung + 1 >= ladder.length) { reason = `no heavier organ left for ${u.unit}`; selfDestruct = true; return 'fail'; }
            if (!capChangeAllowed(effCap, CAP_REQUIREMENT.variantSelection)) {
              if (cls().proposals || effCap < CAP_REQUIREMENT.variantSelection) signal('proposal', `climb ${ladder[u.rung]} → ${ladder[u.rung + 1]} for ${u.unit} needs cap L${CAP_REQUIREMENT.variantSelection} (effective L${effCap})`, true);
              u.consec = 0; continue;
            }
            u.rung += 1; u.consec = 0;
            if (u.rung > classTop() && ELAN_WEIGHTS.indexOf(weight) < ELAN_WEIGHTS.length - 1) {
              weight = ELAN_WEIGHTS[ELAN_WEIGHTS.indexOf(weight) + 1]!; weights.push({ weight, why: `${u.unit} climbed to ${ladder[u.rung]}` });
            }
          }
        }
        if (!mine.some(u => !u.done)) break;
        // spawn inside the tick budget (a heavy call starts only with heavy_floor_sec left)
        for (const u of mine) {
          if (u.done || live.has(u.unit)) continue;
          if (live.size >= Math.min(cls().parallel, slots.slots)) break;
          if (budgetOver()) break;
          const usedSec = (deps.now().getTime() - tickStart) / 1000;
          if (spec.tick.budgetSec - usedSec < spec.tick.heavyFloorSec) break;
          const rung = ladder[u.rung]!;
          const r = await deps.fleet.spawn({ target: rung, goal: composeGoal(u.unit), owner: id, parent: `elan:${id}`,
            // ELAN-ORGAN-REPO-PARAM (12-03 land-repair-task on gcp3: 8 child-harness spawns refused «a child harness needs
            // params.repo» → budget suicide): the world's repo location is the organ's repo (the driver's own key).
            // ELAN-WORKDIR-CONTRACT: the run contract rides along — the organ's body derives its own dirs from it, never from PATH/HOME
            params: { env, leases: leases.map(l => ({ name: l.name, leaseId: l.leaseId })), locations: world.locations, weight, elan: id,
              ...(world.locations.repo ? { repo: world.locations.repo } : {}), ...(workdir ? { workdir } : {}) } });
          steps += 1;
          if (r.ok) live.set(u.unit, r.workerId);
          else { organs.push({ unit: u.unit, organ: rung, ok: null, ...(r.refused ? { refused: String(r.refused).slice(0, 200) } : {}) }); u.consec += 1; totalFailures += 1; deps.log('elan.organ.refused', { elan: id, rung, refused: r.refused }); }
        }
        ledger.update(id, deps.holder, { lastTickAt: deps.now().toISOString(), steps, weight });
        if (units.some(u => !u.done)) await deps.sleep(spec.tick.everySec * 1000);
      }
      return 'ok';
    };

    /** The graph body step (ELAN-MISSION-VIA-HARNESS-GRAPH): each unit walks the body graph once per attempt — the graph's own
     *  autopsy routes repair inside the run; a failed body counts as one failure; needs-human names the world question once. */
    const bodies: NonNullable<ElanResult['bodies']>[number][] = [];
    const bodyStep = async (graphRef: string | null, scope: readonly string[] | null): Promise<'ok' | 'fail'> => {
      if (!graphRef) { reason = 'workflow: an elan-graph node names no input.graph'; return 'fail'; }
      if (!deps.graphBody) { reason = `workflow: no graph body port for ${graphRef} in this process`; return 'fail'; }
      const mine = scope ? units.filter(u => scope.includes(u.unit)) : units;
      for (const u of mine) {
        let attempt = 0;
        while (!u.done) {
          ticks += 1;
          const over = budgetOver();
          for (const n of ledger.takeNotes(id, deps.holder)) { notes.push(`${n.from}: ${n.text}`); hints.push({ kind: 'steer', from: n.from, text: n.text.slice(0, 200) }); }
          if (stopReason || ledger.get(id)?.stopRequested) { reason = `stopped: ${stopReason ?? ledger.get(id)?.stopRequested}`; selfDestruct = true; return 'fail'; }
          if (over) { reason = over; selfDestruct = true; return 'fail'; }
          attempt += 1; steps += 1;
          const b = await deps.graphBody({ elan: id, unit: u.unit, ask: composeGoal(u.unit), graph: graphRef, world, workdir, attempt });
          bodies.push({ unit: u.unit, graph: graphRef, outcome: b.outcome, steps: b.path.length, autopsies: [...b.autopsies], supervisor: b.supervisor, minutes: b.minutes ?? 0, calls: b.calls ?? 0 });
          let pass = b.ok; const ev: string[] = [];
          if (pass) for (const check of doneWhen) {
            const j = await (deps.judge ?? defaultDoneWhenJudge)(check, { unit: u.unit, result: { ok: b.ok, summary: b.summary }, pack, world });
            ev.push(j.evidence);
            if (j.ok !== true) pass = false;
          }
          organs.push({ unit: u.unit, organ: `graph:${graphRef}`, ok: pass });
          ledger.update(id, deps.holder, { lastTickAt: deps.now().toISOString(), steps, weight });
          if (pass) { u.done = true; u.evidence = ev.join(' · ') || b.summary; break; }
          totalFailures += 1; u.evidence = ev.join(' · ') || b.summary;
          if (b.outcome === 'needs-human') {
            // the body asked the world a question it cannot answer from inside — one card, the run stops here (the world may answer it)
            const card = `${u.unit}: ${b.summary}`;
            needsApproval.push(card); signal('proposal', `${card} — the body graph ended at needs-human`, true);
            reason = `needs approval: ${card}`; return 'fail';
          }
          if (totalFailures >= spec.selfDestruct.maxFailures) { reason = `repeated failure ${totalFailures} ≥ max_failures ${spec.selfDestruct.maxFailures}`; selfDestruct = true; return 'fail'; }
        }
      }
      return 'ok';
    };

    // ── run: the pack workflow ──
    stage = 'run';
    if (missing.length) {
      needsApproval.push(...missing.map(s => `install skill ${s}`));
      signal('proposal', `install skill ${missing.join(' · ')} (world ${world.name} does not offer it) — approval card`, true);
      reason = `needs approval: install skill ${missing.join(' · ')}`;
    } else {
      let node = graph.entryNode; const visits = new Map<string, number>(); let outcome: 'ok' | 'fail' = 'ok';
      const edges = graph.edges;
      while (!graph.terminalNodes.includes(node)) {
        const n = graph.nodes.find(x => x.nodeId === node);
        if (!n) { reason = `workflow: no node ${node}`; break; }
        visits.set(node, (visits.get(node) ?? 0) + 1);
        if (visits.get(node)! > n.maxVisits) { reason = `workflow: ${node} over max_visits ${n.maxVisits}`; outcome = 'fail'; break; }
        if (n.recipe === 'handler:elan-work') outcome = await workStep(workUnitsOf(n));
        else if (n.recipe === 'handler:elan-graph') { outcome = await bodyStep(bodyGraphOf(n), workUnitsOf(n)); if (outcome === 'fail' && needsApproval.length) break; }
        else if (n.recipe === 'handler:elan-approval') {
          const card: ElanApprovalCard = { elan: id, template: t.id, node: node, card: approvalCardOf(n) ?? node };
          const answer = deps.approval ? await deps.approval.ask(card) : null;
          deps.log('elan.approval', { elan: id, node, card: card.card, answer });
          if (answer === 'approved') outcome = 'ok';
          else if (answer === 'rejected') { reason = `rejected: ${card.card}`; outcome = 'fail'; }
          else { needsApproval.push(card.card); signal('proposal', `${card.card} — approval card`, true); reason = `needs approval: ${card.card}`; break; }
        }
        else if (n.recipe === 'handler:elan-skill') {
          const s = skillOf(n)!; const port = deps.skills(world);
          devices.skills += 1;
          const r = port ? await port.run(s, { goal, elan: id }) : { ok: false, output: 'no skill port' };
          skillsRun.push(`${s}:${r.ok ? 'ok' : 'fail'}`);
          outcome = r.ok ? 'ok' : 'fail';
          if (r.ok) notes.push(`${s}: ${r.output}`);
        } else if (n.recipe === 'handler:elan-done-when') outcome = units.every(u => u.done) ? 'ok' : 'fail';
        else { reason = `workflow: ${node} recipe ${n.recipe} is not an Elan step`; outcome = 'fail'; break; }
        if (selfDestruct) break;
        const e = edges.find(x => x.from === node);
        const next = e && 'map' in e && e.map ? (e.map as Record<string, string>)[outcome] : undefined;
        if (!next) { reason ||= `workflow: ${node} has no ${outcome} edge`; break; }
        node = next;
      }
      if (graph.terminalNodes.includes(node) && !selfDestruct) {
        verdict = node === graph.terminalNodes[0] && units.every(u => u.done) ? 'done' : 'failed';
        reason ||= verdict === 'done' ? 'done-when passed' : `workflow ended at ${node}`;
      }
    }

    // ── collect → cleanse ──
    stage = 'cleanse';
    let stopped = 0;
    for (const [, wid] of live) {
      const s = await deps.fleet.stop(wid, reason || 'elan ended');
      stopped += 1;
      const c = await deps.fleet.collect(wid);
      if (!('refused' in c) && c.cleanup) cleanups.push(c.cleanup);
      if (!s.ok) deps.log('elan.cleanse.stop-refused', { elan: id, wid, refused: s.refused });
    }
    live.clear();
    const residue: string[] = cleanups.flatMap(c => c.left.map(l => `${l.path} (${l.reason})`));
    let revoked = 0;
    const sport = leases.length ? deps.secrets(world) : null;
    for (const l of leases) { if (sport && await sport.revoke(l)) revoked += 1; else residue.push(`lease ${l.leaseId} not revoked`); }
    if (residue.length) {
      verdict = 'failed'; reason = `cleanse: ${residue.length} residue · ${reason}`;
      signal('state.health', `cleanse residue ${residue.join(' · ')}`, true);
    }
    if (selfDestruct) signal('state.health', `self-destruct: ${reason}`, true);
    if (verdict === 'done') { signal('result.pr-ready', `${id}: ${units.map(u => u.unit).join(' · ')} done`); signal('result.evidence', units.map(u => `${u.unit}: ${u.evidence}`).join(' · ')); }

    // ── supervise the graph: a version on trial is judged by this run · a failed run may grow the graph (L2 · receipt) ──
    const graphChanges: { applied: boolean; receipt?: ElanGraphReceipt; why?: string }[] = [];
    const wasStopped = reason.startsWith('stopped:');
    if (graphNow.onTrial && !wasStopped) {
      if (verdict === 'done') markElanGraphHelped(world.packRoot, t.id, graphNow.version, deps.now());
      else {
        const rb = rollbackElanGraph(world.packRoot, t.id, baseWorkflow, id, `the first run on v${graphNow.version} failed: ${reason}`, true, deps.now());
        if (rb) { graphChanges.push({ applied: true, receipt: rb.receipt }); signal('state.health', `graph v${graphNow.version} rolled back to v${rb.to} (effect bad)`, true); }
      }
    } else if (verdict === 'failed' && !wasStopped && deps.graphChange) {
      const ch = deps.graphChange({ template: t.id, graphText: graphNow.text, reason, organs });
      if (ch) {
        const r = applyElanAddNode(world.packRoot, t.id, baseWorkflow, id, effCap, ch, deps.now());
        if (r.applied) graphChanges.push({ applied: true, receipt: r.receipt });
        else {
          graphChanges.push({ applied: false, why: r.why });
          if (r.verdict.disposition === 'propose' || r.verdict.disposition === 'refuse') signal('proposal', `graph change for ${t.id}: add-node ${ch.node.id} (${ch.node.recipe}) — ${r.why} — graph diff proposal`, true);
        }
      }
    }

    // ── hibernate: learn ──
    stage = 'hibernate';
    const gen = row.generation;
    if (memory && cls().record) {
      const rec = async (k: string, v: string) => { devices.memoryWrite += 1; try { await memory!.record(k, v); } catch (e) { deps.log('elan.memory.refused', { elan: id, key: k, error: String(e) }); } };
      await rec(`episode.g${gen}`, `${verdict} · ${weight} · steps ${steps} · ${reason}`.slice(0, 400));
      for (const r of recipes) await rec(`recipe-use.${r.id}`, `recipe ${r.id} used · ${verdict}`);
      const climbed = organs.filter(c => c.ok === true).map(c => ladder.indexOf(c.organ));
      const firstOk = climbed.length ? Math.max(...climbed) : -1;
      if (verdict === 'done' && firstOk > Math.max(0, ladder.indexOf(spec.organs.start))) await rec('lesson.rung', `rung=${ladder[firstOk]} · lighter rungs failed here before`);
      let fi = 0;
      for (const c of organs.filter(o => o.ok === false).slice(0, spec.memory.maxLessons)) { fi += 1; await rec(`failure.g${gen}.${fi}`, `${c.organ} failed on ${c.unit}`); }
      if (verdict === 'done' && cls().promote && firstOk > Math.max(0, ladder.indexOf(spec.organs.start))) {
        devices.promote += 1;
        try { await memory.promote(['lesson.rung'], 'done-when'); } catch (e) { deps.log('elan.memory.promote-refused', { elan: id, error: String(e) }); }
        if (cls().packGrowth) {
          devices.packGrowth += 1;
          const v = growElanPack(world.packRoot, t.id, { key: 'lesson.rung', text: `rung=${ladder[firstOk]}`, area: area.id }, spec.memory.packPromoteAreas, deps.now());
          if (v !== null) pack = loadElanPack(base, world.packRoot, t.id);
        }
      }
    }
    const warm = verdict === 'done' && residue.length === 0 && spec.pool.maxWarm > 0;
    ledger.update(id, deps.holder, { lastTickAt: deps.now().toISOString(), steps, weight, reason });
    ledger.end(id, deps.holder, verdict, reason, warm ? spec.pool.warmTtlMin : null, spec.pool.maxWarm);
    stage = 'dormant';
    const result: ElanResult = {
      id, template: t.id, generation: gen, warm: claim.warm, verdict, reason, weight, weights,
      world: { name: world.name, minimal: world.minimal, reason: worldReason }, area: area.id, steps, ticks, organs,
      units: units.map(u => ({ unit: u.unit, done: u.done, evidence: u.evidence })), recalled, lessonApplied,
      recipes: recipes.map(r => r.id), skillsRun, needsApproval, packVersion: pack.version,
      cleanse: { organsStopped: stopped, worktreesLeft: cleanups.reduce((n, c) => n + c.left.length, 0), leases: leases.length, revoked, values: 0, residue,
        autopsyKept: cleanups.flatMap(c => (c.kept ?? []).map(k => k.path)) },
      signals: signals.sent, devices, selfDestruct,
      graph: { version: graphNow.version, hash: graphNow.hash, changes: graphChanges },
      workdir, hints, ...(bodies.length ? { bodies } : {}),
    };
    deps.log('elan.end', { elan: id, verdict, reason, weight, steps, ticks, warm: claim.warm, residue: residue.length });
    return result;
  })();

  return {
    id, done,
    async note(text) {
      notes.push(text);
      hints.push({ kind: 'steer', from: 'note', text: text.slice(0, 200) });
      for (const wid of live.values()) await deps.fleet.steer(wid, text).catch(() => undefined);
    },
    stop(r) { stopReason = r; },
    progress: () => ({ weight, steps, ticks, stage }),
  };
}
