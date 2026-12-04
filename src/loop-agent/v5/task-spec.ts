// Elan (LOOP-AGENT v5 · 대표 12-02 22:4x «엘란» — élan vital) — the `mode: task` knob of agent.yaml (LOOP-AGENT-V5-TASK-MODE · 대표 12-02 22:1x «바로 구현 · 캡슐형 · TA ·
// 손탭과 함께 중요 플레이어로»). RFC = 내부 문서 `LOOP-AGENT-V5` §4.
//
// S: an agent.yaml defines a singleton supervisor (v3/v4 · resident). A finite job (repair one PR · move HQ once) goes to a TA or a
//    hand, which forget everything when it ends.
// C: lifetime, isolation and memory are welded to the shape — a supervisor cannot be «one job, then sleep and remember».
// Q: what is the smallest addition to agent.yaml that lets the same definition run as an Elan (a task agent that wakes, finishes, learns and sleeps), while every resident
//    agent.yaml stays byte-for-byte valid?
// A: `mode: resident | task` (absent = resident) and, for task, one `task:` block: done-when (required at instantiate) · budget ·
//    organs (what its own body may grow: core thought · terminal · worktree · Pod membrane) · secret scope (lease NAMES only) · memory scope (area key · recall · forget)
//    · warm pool · self-destruct · the tick budget (the v4 main-tick numbers) · its domain pack (a file inside the package) · the
//    signal kinds it emits (never a receiver — the receiver is resolved from the world at wake, RFC §0b). Every number is a
//    $policies ref (fixed values 0). This file only parses; src/loop-agent/v5/elan-life.ts runs it.
import { isAbsolute, normalize } from 'node:path';
import { SECRET_SHAPE } from '../../secret/supply.js';
import { parse as parseYaml } from 'yaml';

export const AGENT_MODES = ['resident', 'task'] as const;
export type AgentMode = (typeof AGENT_MODES)[number];

/** What an Elan may emit on the shared state board (RFC §0a). Receivers are never declared — the world resolves them. */
export const ELAN_SIGNAL_KINDS = ['need.resource', 'need.capacity', 'state.health', 'result.pr-ready', 'result.evidence', 'proposal'] as const;
export type ElanSignalKind = (typeof ELAN_SIGNAL_KINDS)[number];

/** Area-key parts the instantiate request (or the world) must supply — the warm-reuse and memory scope (OP decision: repo ⊕ host
 *  by default, a template may override). */
const AREA_PART_RE = /^[a-z][a-z0-9_-]{0,31}$/u;
const SECRET_NAME_RE = /^[a-z][a-z0-9_.-]{0,63}$/u;
const RECEIVER_KEYS = ['owner', 'to', 'receiver', 'receivers', 'subscribers', 'seat'];

export interface TaskBudget {
  /** Wall clock of one instance (minutes) — over it = self-destruct (reason budget). */
  readonly wallMin: number;
  /** Supervisor ticks of one instance. */
  readonly ticks: number;
  /** Organs grown (fleet spawns) by one instance. */
  readonly organs: number;
}
export interface TaskOrganPolicy {
  /** The organs this Elan may grow, lightest first — the fleet drivers reused as organ generators (graphs/policies/worker-fleet.yaml):
   *  subagent = thinking inside the core process · hand = its own terminal (PTY tab) · child-harness = its own worktree layer · ta = a Pod membrane. */
  readonly ladder: readonly string[];
  /** The rung a first instance starts on (a recalled lesson may start a later instance higher). */
  readonly start: string;
  /** The kind of deliverable this Elan produces (code · document · data · media · …; default code). The body that makes it is
   *  chosen generically by the fleet policy (`drivers.child-harness.deliverable_runtime`) — never by the template (ELAN-DOCUMENT-BODY). */
  readonly deliverable: string;
  /** Consecutive failures of one organ before the supervise tick grows the next one (an L1 variant choice). */
  readonly climbAfterFailures: number;
}
export interface TaskMemoryScope {
  readonly areaKey: readonly string[];
  readonly recallTopK: number;
  readonly forgetAfterD: number;
  /** Template-scope rows recalled at most (size policy). */
  readonly maxLessons: number;
  /** A verified lesson joins the Elan pack (expertise across areas) once verified in this many distinct areas. */
  readonly packPromoteAreas: number;
}
/** 대표 23:0x «심플 작업이면 장치를 다 안 쓰게 가볍게 변신» — the weight classes, lightest first. */
export const ELAN_WEIGHTS = ['feather', 'normal', 'heavy'] as const;
export type ElanWeight = (typeof ELAN_WEIGHTS)[number];
/** Which devices one weight class turns on (all policy · the life code only reads these flags). */
export interface ElanWeightClass {
  /** The heaviest organ of this class — growing past it lifts the Elan one class. */
  readonly organMax: string;
  readonly recall: boolean;
  readonly record: boolean;
  readonly promote: boolean;
  readonly packGrowth: boolean;
  /** `one-recipe` = only the first matching recipe is loaded · `full` = the whole pack. */
  readonly pack: 'one-recipe' | 'full';
  readonly secrets: boolean;
  /** `cached` = the last world answer of this process (asked once when there is none) · `ask` = the guide every wake. */
  readonly world: 'cached' | 'ask';
  readonly signals: readonly ElanSignalKind[];
  readonly parallel: number;
  readonly proposals: boolean;
}
export interface ElanWeightPolicy {
  readonly classes: Readonly<Record<ElanWeight, ElanWeightClass>>;
  /** feather: at most this many goal words ∧ items, and no pack recipe / risk word matched · heavy: at least this many items. */
  readonly featherWordsMax: number;
  readonly featherItemsMax: number;
  readonly heavyItemsMin: number;
}

export interface TaskSpec {
  readonly doneWhen: readonly string[];
  readonly budget: TaskBudget;
  readonly organs: TaskOrganPolicy;
  readonly secretScope: readonly string[];
  readonly memory: TaskMemoryScope;
  readonly pool: { readonly maxActive: number; readonly maxWarm: number; readonly warmTtlMin: number };
  readonly selfDestruct: { readonly maxFailures: number };
  /** Optional bounded retries of transient organ failures; absent preserves the original behavior. */
  readonly transientRetry?: { readonly maxRetries: number; readonly intervalSec: number };
  /** v4 main tick budget (the same names as COS v4: tick_budget_sec · heavy_floor_sec). */
  readonly tick: { readonly budgetSec: number; readonly heavyFloorSec: number; readonly everySec: number };
  /** ARG cap the template declares (L0~L3) — effective = min(parent's, this) (src/graph-runner/cap-inherit.ts). */
  readonly cap: 0 | 1 | 2 | 3;
  /** Domain pack file inside the agent package (relative · null = the minimal pack). */
  readonly domainPack: string | null;
  readonly signals: readonly ElanSignalKind[];
  readonly weight: ElanWeightPolicy;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x.trim()).map(x => x.trim()) : []);

/** `$policies.<name>` → number (the agent-yaml resolver) — returns null after it has pushed its own error. */
export type PolicyResolve = (v: unknown, at: string) => number | null;

export function parseAgentMode(raw: unknown, errors: string[]): AgentMode {
  if (raw === undefined || raw === null) return 'resident';
  const m = str(raw);
  if ((AGENT_MODES as readonly string[]).includes(m)) return m as AgentMode;
  errors.push(`mode must be ${AGENT_MODES.join(' | ')} (got ${JSON.stringify(raw)})`);
  return 'resident';
}

/** Parse the `task:` block. `knownCapsules` = the fleet's driver ids (lint checks the ladder against the install). */
export function parseTaskBlock(raw: unknown, resolve: PolicyResolve, knownCapsules: readonly string[], errors: string[]): TaskSpec | null {
  if (!isObj(raw)) { errors.push('task: block is required when mode is task (done_when · budget · organs · memory_scope · pool · self_destruct · tick · weight)'); return null; }
  const at = (k: string) => `task.${k}`;
  const num = (v: unknown, k: string, min: number): number | null => {
    if (v === undefined) { errors.push(`${at(k)} is required ($policies.<name>)`); return null; }
    const n = resolve(v, at(k));
    if (n === null) return null;
    if (!(n >= min)) { errors.push(`${at(k)} must be ≥ ${min} (got ${n})`); return null; }
    return n;
  };
  const before = errors.length;
  for (const k of Object.keys(raw)) {
    if (RECEIVER_KEYS.includes(k)) errors.push(`${at(k)}: a task template never names a receiver — the receiver of a signal is resolved from the world at wake (RFC §0b)`);
  }
  const doneWhen = strs(raw.done_when);
  const b = isObj(raw.budget) ? raw.budget : {};
  const wallMin = num(b.wall_min, 'budget.wall_min', 1); const ticks = num(b.ticks, 'budget.ticks', 1); const organsMax = num(b.organs, 'budget.organs', 1);
  const cp = isObj(raw.organs) ? raw.organs : {};
  const ladder = strs(cp.ladder);
  if (!ladder.length) errors.push(`${at('organs.ladder')} needs at least one organ (a fleet driver id)`);
  for (const id of ladder) if (!knownCapsules.includes(id)) errors.push(`${at('organs.ladder')}: ${id} is not a fleet driver (graphs/policies/worker-fleet.yaml: ${knownCapsules.join(' · ')})`);
  if (ladder.includes('elan')) errors.push(`${at('organs.ladder')}: an Elan does not grow another Elan as an organ (an Elan's parent spawns Elans)`);
  const start = str(cp.start) || ladder[0] || '';
  if (start && !ladder.includes(start)) errors.push(`${at('organs.start')} ${start} is not on its ladder`);
  const climb = num(cp.climb_after_failures, 'organs.climb_after_failures', 1);
  const deliverable = str(cp.deliverable) || 'code';
  if (!/^[a-z][a-z0-9-]*$/.test(deliverable)) errors.push(`${at('organs.deliverable')} ${deliverable} is not a deliverable kind (a lowercase word: code · document · data · media …)`);
  const secretScope = strs(raw.secret_scope);
  for (const s of secretScope) if (!SECRET_NAME_RE.test(s) || SECRET_SHAPE.test(s)) errors.push(`${at('secret_scope')}: «${s.slice(0, 12)}…» is not a lease name — names only, never a value or a path`);
  const ms = isObj(raw.memory_scope) ? raw.memory_scope : {};
  const areaKey = ms.area_key === undefined ? ['repo', 'host'] : strs(ms.area_key);
  if (!areaKey.length) errors.push(`${at('memory_scope.area_key')} needs at least one part`);
  for (const p of areaKey) if (!AREA_PART_RE.test(p)) errors.push(`${at('memory_scope.area_key')}: ${p} is not an area part name`);
  const recallTopK = num(ms.recall_top_k, 'memory_scope.recall_top_k', 1);
  const forgetAfterD = num(ms.forget_after_d, 'memory_scope.forget_after_d', 1);
  const maxLessons = num(ms.max_lessons, 'memory_scope.max_lessons', 1);
  const packPromoteAreas = num(ms.pack_promote_areas, 'memory_scope.pack_promote_areas', 1);
  const pl = isObj(raw.pool) ? raw.pool : {};
  const maxActive = num(pl.max_active, 'pool.max_active', 1); const maxWarm = num(pl.max_warm, 'pool.max_warm', 0); const warmTtlMin = num(pl.warm_ttl_min, 'pool.warm_ttl_min', 1);
  const sd = isObj(raw.self_destruct) ? raw.self_destruct : {};
  const maxFailures = num(sd.max_failures, 'self_destruct.max_failures', 1);
  let transientRetry: TaskSpec['transientRetry'];
  if (raw.transient_retry !== undefined) {
    if (!isObj(raw.transient_retry)) errors.push(`${at('transient_retry')} must be a block`);
    else {
      const maxRetries = num(raw.transient_retry.max_retries, 'transient_retry.max_retries', 0);
      const intervalSec = num(raw.transient_retry.interval_sec, 'transient_retry.interval_sec', 0);
      if (maxRetries !== null && !Number.isSafeInteger(maxRetries)) errors.push(`${at('transient_retry.max_retries')} must be an integer`);
      if (intervalSec !== null && !Number.isFinite(intervalSec)) errors.push(`${at('transient_retry.interval_sec')} must be finite`);
      if (maxRetries !== null && intervalSec !== null) transientRetry = { maxRetries, intervalSec };
    }
  }
  const tk = isObj(raw.tick) ? raw.tick : {};
  const budgetSec = num(tk.budget_sec, 'tick.budget_sec', 1); const heavyFloorSec = num(tk.heavy_floor_sec, 'tick.heavy_floor_sec', 0);
  const everySec = num(tk.every_sec, 'tick.every_sec', 0);
  if (budgetSec !== null && heavyFloorSec !== null && heavyFloorSec >= budgetSec) errors.push('task.tick.heavy_floor_sec must be below task.tick.budget_sec');
  const capRaw = str(raw.cap) || 'L1';
  const capM = /^L([0-3])$/u.exec(capRaw);
  if (!capM) errors.push(`${at('cap')} must be L0 | L1 | L2 | L3 (got ${capRaw})`);
  const pack = raw.domain_pack === undefined ? null : str(raw.domain_pack);
  if (pack !== null && (!pack || isAbsolute(pack) || normalize(pack).startsWith('..'))) errors.push(`${at('domain_pack')} must be a file inside the agent package`);
  const signals = strs(raw.signals);
  for (const s of signals) if (!(ELAN_SIGNAL_KINDS as readonly string[]).includes(s)) errors.push(`${at('signals')}: ${s} is not an Elan signal kind (${ELAN_SIGNAL_KINDS.join(' · ')})`);
  const weight = parseWeight(raw.weight, ladder, signals, num, errors);
  if (errors.length > before) return null;
  return {
    doneWhen,
    budget: { wallMin: wallMin!, ticks: ticks!, organs: organsMax! },
    organs: { ladder, start, climbAfterFailures: climb!, deliverable },
    secretScope,
    memory: { areaKey, recallTopK: recallTopK!, forgetAfterD: forgetAfterD!, maxLessons: maxLessons!, packPromoteAreas: packPromoteAreas! },
    pool: { maxActive: maxActive!, maxWarm: maxWarm!, warmTtlMin: warmTtlMin! },
    selfDestruct: { maxFailures: maxFailures! },
    ...(transientRetry ? { transientRetry } : {}),
    tick: { budgetSec: budgetSec!, heavyFloorSec: heavyFloorSec!, everySec: everySec! },
    cap: Number(capM![1]) as 0 | 1 | 2 | 3,
    domainPack: pack,
    signals: signals as ElanSignalKind[],
    weight: weight!,
  };
}

function parseWeight(raw: unknown, ladder: readonly string[], signals: readonly string[], num: (v: unknown, k: string, min: number) => number | null, errors: string[]): ElanWeightPolicy | null {
  if (!isObj(raw)) { errors.push('task.weight is required (feather · normal · heavy device flags ⊕ pick thresholds)'); return null; }
  const classes: Partial<Record<ElanWeight, ElanWeightClass>> = {};
  let prevRung = -1;
  for (const w of ELAN_WEIGHTS) {
    const c = isObj(raw[w]) ? raw[w] : null;
    const at = `task.weight.${w}`;
    if (!c) { errors.push(`${at} is required`); continue; }
    const bool = (k: string): boolean => { if (typeof c[k] !== 'boolean') errors.push(`${at}.${k} must be true | false`); return c[k] === true; };
    const organMax = str(c.organ_max);
    const ri = ladder.indexOf(organMax);
    if (ri < 0) errors.push(`${at}.organ_max ${organMax || '—'} is not on task.organs.ladder`);
    else if (ri < prevRung) errors.push(`${at}.organ_max must not be below the lighter class's`);
    prevRung = Math.max(prevRung, ri);
    const pack = str(c.pack); if (pack !== 'one-recipe' && pack !== 'full') errors.push(`${at}.pack must be one-recipe | full`);
    const world = str(c.world); if (world !== 'cached' && world !== 'ask') errors.push(`${at}.world must be cached | ask`);
    const sig = strs(c.signals);
    for (const s of sig) if (!signals.includes(s)) errors.push(`${at}.signals: ${s} is not in task.signals`);
    const parallel = num(c.parallel, `weight.${w}.parallel`, 1);
    classes[w] = { organMax, recall: bool('recall'), record: bool('record'), promote: bool('promote'), packGrowth: bool('pack_growth'),
      pack: pack as 'one-recipe' | 'full', secrets: bool('secrets'), world: world as 'cached' | 'ask', signals: sig as ElanSignalKind[], parallel: parallel ?? 1, proposals: bool('proposals') };
  }
  const pk = isObj(raw.pick) ? raw.pick : {};
  const featherWordsMax = num(pk.feather_words_max, 'weight.pick.feather_words_max', 1);
  const featherItemsMax = num(pk.feather_items_max, 'weight.pick.feather_items_max', 1);
  const heavyItemsMin = num(pk.heavy_items_min, 'weight.pick.heavy_items_min', 1);
  if (featherItemsMax !== null && heavyItemsMin !== null && heavyItemsMin <= featherItemsMax) errors.push('task.weight.pick.heavy_items_min must be above feather_items_max');
  if (Object.keys(classes).length !== ELAN_WEIGHTS.length || featherWordsMax === null || featherItemsMax === null || heavyItemsMin === null) return null;
  return { classes: classes as Record<ElanWeight, ElanWeightClass>, featherWordsMax, featherItemsMax, heavyItemsMin };
}

/** The fleet driver ids this install has (lint reads graphs/policies/worker-fleet.yaml). */
export function fleetDriverIds(policyText: string): string[] {
  try {
    const doc = parseYaml(policyText) as { drivers?: Record<string, unknown> } | null;
    return Object.keys(doc?.drivers ?? {});
  } catch { return []; }
}
