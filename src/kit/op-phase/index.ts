// OP-PHASE-LEDGER (0.4.3 P0 · 대표 12-01 21:0x «'가속해 주세요'라던가 숫자를 크게 정하면 국면이 바뀌어야 되고 그것은 결국 OP 가 조율»).
// 우산 = 내부 문서 `OP-PHASE`. Pure part (no fs): the policy parse, the ledger fold, the knob overlay, the budget check, the
// show / capacity tables. The live part (files · the agent.yaml phase blocks · the incident card) is ./live.ts; the COS calibration
// (sim-world dry-run) is ./calibrate.ts.
//
// S: the operator says «가속» or «시간당 30» and each supervisor keeps its own fixed numbers — the FAST window (kit/stage-slots/fast.ts)
//    is the only lever and it moves one allocator. C: nobody turns one sentence into every supervisor's knob, nobody sees whether they
//    followed, and nobody checks whether the knob moved the number. Q: one desired row that every supervisor converges on, with what
//    each one actually runs (observed) and how much it can carry (capacity) on the same ledger? A: an append-only ledger
//    ({stateRoot}/op-phase/ledger.jsonl · schema op-phase@1 · the GATE-INTAKE capacity.jsonl row shape: id · at · by · why ·
//    expiresAt · decision) · each subscriber declares knob values per phase in its agent.yaml `phase:` block (YAML only) · the
//    shared kit overlays them on the tick and writes observed ⊕ capacity rows · COS calibrates (sim-world) · OP decides.
// 세 얼굴: 관측 = `eln phase show` (desired vs observed · gap · biggest-gap owner) · `eln phase capacity` · `eln phase explain <actor>` ·
//          판단 근거 = the ledger rows (why = the 대표 words or the calibration numbers) ⊕ graphs/policies/op-phase.yaml ·
//          수복과 인계 = until passes → one `expired` row and the default phase · a budget over its cap → refusal row + incident card ·
//          a stale subscriber → «응답 없음» gap on the show table.

import type { EscalationRow, OpCardRow, VerifyRow } from './delegate.js';

export const PHASE_SCHEMA = 'op-phase@1';
const MIN = 60_000; // not-policy: one minute in ms (unit conversion)

// ── policy (graphs/policies/op-phase.yaml) ────────────────────────────────────────────────────────────────────────────────

export interface PhaseTargets { readonly landsPerHour: number; readonly greensPerHour: number }
export interface PhaseDef { readonly name: string; readonly targets: PhaseTargets | null; readonly fast: boolean; readonly defaultUntilH: number; readonly maxUntilH: number; readonly why: string }
export interface BudgetCapSource { readonly key: string; readonly file: string; readonly path: readonly string[]; readonly unit: string }
export interface SimKnob { readonly owner: string; readonly knob: string; readonly field: string; readonly stage: string; readonly step: number; readonly max: number; readonly min?: number; readonly offset?: number; readonly scale?: number; readonly invert?: number; readonly resource?: boolean }
export function isResourceKnob(policy: PhasePolicy, owner: string, knob: string): boolean {
  return policy.simKnobs.find(k => k.owner === owner && k.knob === knob)?.resource ?? policy.resource.actors.includes(owner);
}

export interface ExcludedSimKnob { readonly owner: string; readonly knob: string; readonly why: string }
export interface PhasePolicy {
  readonly schema: string; readonly calibrator: string; readonly decider: string; readonly defaultPhase: string;
  readonly expiryWarningMin: number;
  readonly phases: Readonly<Record<string, PhaseDef>>;
  readonly budgetCaps: readonly BudgetCapSource[];
  readonly observed: { readonly everyMin: number; readonly staleAfterMin: number; readonly divergeTicks: number };
  readonly calibration: { readonly everyMin: number; readonly gapBigPct: number; readonly effectWindowMin: number; readonly effectMinPct: number; readonly historyN: number; readonly measuredRows: number; readonly autoAdoptAfterMin: number;
    readonly capacityFailRatio?: number; readonly queueAgeXTarget?: number; readonly rejectedResendQuietH?: number;
    readonly dryrun: { readonly engine: string; readonly structure: string; readonly seeds: readonly number[]; readonly hours: number; readonly prefilterMax: number; readonly variantsMax: number;
      readonly fit: Readonly<Record<string, { readonly field: string; readonly grid: readonly number[] }>> } };
  readonly bottleneckOwner: Readonly<Record<string, { readonly stage: string; readonly owner: string }>>;
  readonly simKnobs: readonly SimKnob[];
  readonly excludedSimKnobs?: readonly ExcludedSimKnob[];
  /** 대표 21:5x C안: the resource side (RES-PLANNER forecasts · GUARDIAN signs). */
  readonly recovery: { readonly autoEnter: boolean; readonly windowMin: number; readonly requester: string; readonly notify: string };
  readonly resource: { readonly planner: string; readonly signer: string; readonly horizonH: number; readonly everyMin: number; readonly staleAfterMin: number; readonly avgRows: number; readonly actors: readonly string[] };
  /** COS-CALIBRATE-AUTO-ADOPT (CEO 12-02 14:1x): inside the signed caps COS adopts by itself after the reject window · verify · revert. */
  readonly delegation: { readonly enabled: boolean; readonly rejectWindowMin: number; readonly verifyAfterMin: number; readonly verifyWaitMaxMin: number; readonly floorSdK: number; readonly kpiTolerancePct: number; readonly revertedCooldownH: number };
  /** CEO 12-02 14:2x «일급 결정»: OP decision mail deadline · then the CEO card (decisions raise). */
  readonly opCard: { readonly deadlineMin: number; readonly escalate: boolean; readonly crownDueH: number };
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const ADDR_RE = /^[A-Z][A-Z0-9-]{1,31}$/u;

/** Parse op-phase.yaml · a missing / invalid value throws (no invented number). */
export function parsePhasePolicy(doc: unknown): PhasePolicy {
  const d = obj(doc);
  const bad = (k: string): never => { throw new Error(`op-phase policy: invalid ${k}`); };
  const num = (o: Record<string, unknown>, k: string, at: string, min = 0): number => { const v = o[k]; return typeof v === 'number' && Number.isFinite(v) && v >= min ? v : bad(`${at}.${k}`); };
  const addr = (v: unknown, at: string): string => (typeof v === 'string' && ADDR_RE.test(v) ? v : bad(at));
  if (d.schema !== PHASE_SCHEMA) bad(`schema (want ${PHASE_SCHEMA})`);
  const phases: Record<string, PhaseDef> = {};
  for (const [name, raw] of Object.entries(obj(d.phases))) {
    if (!ADDR_RE.test(name)) bad(`phases.${name} (name)`);
    const p = obj(raw); const at = `phases.${name}`;
    let targets: PhaseTargets | null = null;
    if (p.targets !== null && p.targets !== undefined) { const t = obj(p.targets); targets = { landsPerHour: num(t, 'lands_per_hour', `${at}.targets`, 0), greensPerHour: num(t, 'greens_per_hour', `${at}.targets`, 0) }; }
    if (typeof p.fast !== 'boolean') bad(`${at}.fast`);
    phases[name] = { name, targets, fast: p.fast as boolean, defaultUntilH: num(p, 'default_until_h', at), maxUntilH: num(p, 'max_until_h', at), why: typeof p.why === 'string' ? p.why : '' };
  }
  const defaultPhase = addr(d.default_phase, 'default_phase');
  if (!phases[defaultPhase]) bad('default_phase (not in phases)');
  const budgetCaps: BudgetCapSource[] = Object.entries(obj(d.budget_caps)).map(([key, raw]) => {
    const b = obj(raw);
    if (typeof b.file !== 'string' || !Array.isArray(b.path) || !b.path.every(x => typeof x === 'string')) bad(`budget_caps.${key}`);
    return { key, file: b.file as string, path: b.path as string[], unit: typeof b.unit === 'string' ? b.unit : '' };
  });
  const o = obj(d.observed); const c = obj(d.calibration); const dr = obj(c.dryrun);
  const seeds = Array.isArray(dr.seeds) && dr.seeds.length && dr.seeds.every(s => Number.isInteger(s)) ? dr.seeds as number[] : bad('calibration.dryrun.seeds');
  const bottleneckOwner: Record<string, { stage: string; owner: string }> = {};
  for (const [k, raw] of Object.entries(obj(d.bottleneck_owner))) { const b = obj(raw); bottleneckOwner[k] = { stage: typeof b.stage === 'string' ? b.stage : bad(`bottleneck_owner.${k}.stage`), owner: addr(b.owner, `bottleneck_owner.${k}.owner`) }; }
  const simKnobs: SimKnob[] = (Array.isArray(d.sim_knobs) ? d.sim_knobs : []).map((raw, i) => {
    const s = obj(raw); const at = `sim_knobs[${i}]`;
    if (typeof s.knob !== 'string' || typeof s.field !== 'string' || typeof s.stage !== 'string') bad(at);
    const step = num(s, 'step', at, -Infinity);
    const min = s.min === undefined ? undefined : num(s, 'min', at, -Infinity);
    const max = num(s, 'max', at, -Infinity);
    if (!step || (min !== undefined && min > max) || (step < 0 && min === undefined)) bad(at);
    return { owner: addr(s.owner, `${at}.owner`), knob: s.knob as string, field: s.field as string, stage: s.stage as string, step, min, max,
      ...(typeof s.scale === 'number' ? { scale: s.scale } : {}), ...(typeof s.invert === 'number' ? { invert: s.invert } : {}),
      ...(s.offset === undefined ? {} : { offset: num(s, 'offset', at, -Infinity) }),
      ...(typeof s.resource === 'boolean' ? { resource: s.resource } : {}) };
  });
  const excludedSimKnobs: ExcludedSimKnob[] = (Array.isArray(d.excluded_sim_knobs) ? d.excluded_sim_knobs : []).map((raw, i) => {
    const e = obj(raw); const at = `excluded_sim_knobs[${i}]`;
    if (typeof e.knob !== 'string') bad(at);
    return { owner: addr(e.owner, `${at}.owner`), knob: e.knob as string, why: typeof e.why === 'string' ? e.why : '' };
  });
  return {
    expiryWarningMin: num(d, 'expiry_warning_min', 'phase', 1),
    schema: PHASE_SCHEMA, calibrator: addr(d.calibrator, 'calibrator'), decider: addr(d.decider, 'decider'), defaultPhase, phases, budgetCaps,
    observed: { everyMin: num(o, 'every_min', 'observed', 1), staleAfterMin: num(o, 'stale_after_min', 'observed', 1), divergeTicks: num(o, 'diverge_ticks', 'observed', 1) },
    calibration: { everyMin: num(c, 'every_min', 'calibration', 1), gapBigPct: num(c, 'gap_big_pct', 'calibration'), effectWindowMin: num(c, 'effect_window_min', 'calibration', 1),
      effectMinPct: num(c, 'effect_min_pct', 'calibration'), historyN: num(c, 'history_n', 'calibration', 1), measuredRows: num(c, 'measured_rows', 'calibration', 1),
      autoAdoptAfterMin: num(c, 'auto_adopt_after_min', 'calibration'),
      ...(c.capacity_fail_ratio === undefined ? {} : { capacityFailRatio: num(c, 'capacity_fail_ratio', 'calibration') }),
      ...(c.queue_age_x_target === undefined ? {} : { queueAgeXTarget: num(c, 'queue_age_x_target', 'calibration', 1) }),
      ...(c.rejected_resend_quiet_h === undefined ? {} : { rejectedResendQuietH: num(c, 'rejected_resend_quiet_h', 'calibration') }),
      dryrun: { engine: typeof dr.engine === 'string' ? dr.engine : bad('calibration.dryrun.engine'), structure: typeof dr.structure === 'string' ? dr.structure : bad('calibration.dryrun.structure'),
        seeds, hours: num(dr, 'hours', 'calibration.dryrun', 1), prefilterMax: num(dr, 'prefilter_max', 'calibration.dryrun', 1), variantsMax: num(dr, 'variants_max', 'calibration.dryrun', 1),
        fit: Object.fromEntries(Object.entries(obj(dr.fit)).map(([stage, raw]) => { const f = obj(raw);
          if (typeof f.field !== 'string' || !Array.isArray(f.grid) || !f.grid.length || !f.grid.every(x => typeof x === 'number')) bad(`calibration.dryrun.fit.${stage}`);
          return [stage, { field: f.field as string, grid: f.grid as number[] }]; })) } },
    bottleneckOwner, simKnobs,
    ...(excludedSimKnobs.length ? { excludedSimKnobs } : {}),
    recovery: (() => { const r = obj(d.recovery); if (typeof r.auto_enter !== 'boolean') bad('recovery.auto_enter');
      return { autoEnter: r.auto_enter as boolean, windowMin: num(r, 'window_min', 'recovery', 1), requester: addr(r.requester, 'recovery.requester'), notify: addr(r.notify, 'recovery.notify') }; })(),
    resource: (() => { const r = obj(d.resource); return { planner: addr(r.planner, 'resource.planner'), signer: addr(r.signer, 'resource.signer'), horizonH: num(r, 'horizon_h', 'resource', 1),
      everyMin: num(r, 'every_min', 'resource', 1), staleAfterMin: num(r, 'stale_after_min', 'resource', 1), avgRows: num(r, 'avg_rows', 'resource', 1),
      actors: Array.isArray(r.actors) ? r.actors.map((a, i) => addr(a, `resource.actors[${i}]`)) : bad('resource.actors') }; })(),
    delegation: (() => { const g = obj(d.delegation); if (typeof g.enabled !== 'boolean') bad('delegation.enabled');
      return { enabled: g.enabled as boolean, rejectWindowMin: num(g, 'reject_window_min', 'delegation'), verifyAfterMin: num(g, 'verify_after_min', 'delegation', 1), verifyWaitMaxMin: num(g, 'verify_wait_max_min', 'delegation', 1),
        floorSdK: num(g, 'floor_sd_k', 'delegation'), kpiTolerancePct: num(g, 'kpi_tolerance_pct', 'delegation'), revertedCooldownH: num(g, 'reverted_cooldown_h', 'delegation') }; })(),
    opCard: (() => { const c2 = obj(d.op_card); if (typeof c2.escalate !== 'boolean') bad('op_card.escalate');
      return { deadlineMin: num(c2, 'deadline_min', 'op_card', 1), escalate: c2.escalate as boolean, crownDueH: num(c2, 'crown_due_h', 'op_card', 1) }; })(),
  };
}

// ── agent.yaml `phase:` block (each subscriber's own knob table) ─────────────────────────────────────────────────────────

/** A capacity source: a JSON (or JSONL newest row) file under the state root · a key path · optionally the sum of a field over a list ·
 *  or (jsonl) `count` = the rows whose fields equal `count.where` inside the last `count.window_min` minutes (by their `at`) — a rate. */
export interface CapacitySource { readonly file: string; readonly path: readonly string[]; readonly sum?: string; readonly staleAfterMin?: number; readonly jsonl?: boolean; readonly count?: { readonly where: Readonly<Record<string, string>>; readonly windowMin: number } }
// PIPELINE-RNR-ONE-STREAM: running · executed · failed — the pipeline board tells saturation (running = cap) from failure (failed ÷
// executed) · graphs/contracts/pipeline.yaml balance.
export const CAPACITY_FIELDS = ['rate_per_h', 'room', 'queue', 'queue_age_min', 'ceiling', 'running', 'executed', 'failed'] as const;
export type CapacityField = (typeof CAPACITY_FIELDS)[number];
export interface PhaseSubscription {
  readonly actor: string;          // the mail address (GUARDIAN · TRAIN-MANAGER)
  readonly agentId: string;        // the agent dir id (guardian · train-manager)
  /** knob → phase → value · a phase not named = the agent's base policy value. */
  readonly knobs: Readonly<Record<string, Readonly<Record<string, number>>>>;
  readonly capacity: Readonly<Partial<Record<CapacityField, CapacitySource>>>;
  /** BRD-SUPPLY-PULL-ACTS: policy → the phase target it follows (agent.yaml `phase.targets`) — the KPI target in force is the phase
   *  ledger's number (`eln phase set ACCEL --land 30` → 30), not the YAML standing value (same principle as #47001). */
  readonly targets?: Readonly<Record<string, PhaseTargetName>>;
}

export type PhaseTargetName = 'lands_per_hour' | 'greens_per_hour';
const PHASE_TARGET_NAMES: readonly PhaseTargetName[] = ['lands_per_hour', 'greens_per_hour'];

/** Parse one agent.yaml (already YAML-parsed) · null = no `phase:` block (not a subscriber) · throws on a malformed block. */
export function parsePhaseSubscription(doc: unknown, phases: readonly string[]): PhaseSubscription | null {
  const d = obj(doc); if (d.phase === undefined) return null;
  const p = obj(d.phase); const ident = obj(d.identity);
  const agentId = typeof ident.id === 'string' ? ident.id : '';
  const actor = (typeof ident.address === 'string' ? ident.address : agentId).toUpperCase();
  const policies = obj(d.policies);
  const knobs: Record<string, Record<string, number>> = {};
  for (const [knob, raw] of Object.entries(obj(p.knobs))) {
    if (!(knob in policies)) throw new Error(`${agentId} phase.knobs.${knob}: not a key of its policies: block (a phase knob overlays an existing policy)`);
    const row: Record<string, number> = {};
    for (const [ph, v] of Object.entries(obj(raw))) {
      if (!phases.includes(ph)) throw new Error(`${agentId} phase.knobs.${knob}.${ph}: not a phase of graphs/policies/op-phase.yaml`);
      if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`${agentId} phase.knobs.${knob}.${ph}: not a number`);
      row[ph] = v;
    }
    knobs[knob] = row;
  }
  const capacity: Partial<Record<CapacityField, CapacitySource>> = {};
  for (const [f, raw] of Object.entries(obj(p.capacity))) {
    if (!(CAPACITY_FIELDS as readonly string[]).includes(f)) throw new Error(`${agentId} phase.capacity.${f}: one of ${CAPACITY_FIELDS.join(' · ')}`);
    const s = obj(raw);
    if (typeof s.file !== 'string' || !s.file.startsWith('{stateRoot}/') || s.file.includes('..') || !Array.isArray(s.path)) throw new Error(`${agentId} phase.capacity.${f}: { file: '{stateRoot}/…', path: [...] }`);
    let count: CapacitySource['count'];
    if (s.count !== undefined) {
      const c = obj(s.count); const w = obj(c.where);
      if (s.jsonl !== true || typeof c.window_min !== 'number' || !(c.window_min > 0) || !Object.keys(w).length || !Object.values(w).every(v => typeof v === 'string')) throw new Error(`${agentId} phase.capacity.${f}.count: { where: { field: value }, window_min: N } on a jsonl file`);
      count = { where: w as Record<string, string>, windowMin: c.window_min };
    }
    if (s.stale_after_min !== undefined && (typeof s.stale_after_min !== 'number' || !Number.isFinite(s.stale_after_min) || s.stale_after_min <= 0)) throw new Error(`${agentId} phase.capacity.${f}.stale_after_min: positive number required`);
    capacity[f as CapacityField] = { ...(typeof s.stale_after_min === 'number' ? { staleAfterMin: s.stale_after_min } : {}), file: s.file, path: s.path.map(String), ...(typeof s.sum === 'string' ? { sum: s.sum } : {}), ...(s.jsonl === true ? { jsonl: true } : {}), ...(count ? { count } : {}) };
  }
  const targets: Record<string, PhaseTargetName> = {};
  for (const [name, raw] of Object.entries(obj(p.targets))) {
    if (!(name in policies)) throw new Error(`${agentId} phase.targets.${name}: not a key of its policies: block`);
    if (!(PHASE_TARGET_NAMES as readonly unknown[]).includes(raw)) throw new Error(`${agentId} phase.targets.${name}: one of ${PHASE_TARGET_NAMES.join(' · ')}`);
    targets[name] = raw as PhaseTargetName;
  }
  return { actor, agentId, knobs, capacity, ...(Object.keys(targets).length ? { targets } : {}) };
}

// ── ledger rows (op-phase@1 · append-only · GATE-INTAKE capacity.jsonl shape: id · at · by · why · expiresAt · decision) ─────

export interface RowBase { readonly v: 1; readonly id: string; readonly type: string; readonly at: string; readonly by: string; readonly why: string }
export interface Budgets { readonly or_usd_day?: number; readonly vm_krw_month?: number; readonly hands_usd_day?: number }
export interface DesiredRow extends RowBase {
  readonly type: 'desired'; readonly phase: string; readonly targets: PhaseTargets; readonly budgets: Budgets;
  /** Target keys explicitly decided by this set; an empty request resets both to standing. Absent on legacy rows. */
  readonly targetKeys?: readonly (keyof PhaseTargets)[];
  readonly until: string | null; readonly expiresAt: string | null;
  /** Explicit human override. The reason is the required why on this row. */
  readonly shortenedFrom?: { readonly id: string; readonly until: string | null };
  /** Ledger link to the window displaced by this writer. Absent on legacy rows. */
  readonly priorDesiredId?: string;
  /** Knob values a calibration decided (actor → knob → value) · over the agent.yaml phase table. */
  readonly knobs?: Readonly<Record<string, Readonly<Record<string, number>>>>;
  readonly decision: 'approved'; readonly calibration?: string;
  /** RECOVERY (emergency path): the cause every supervisor reads — DSP · TRAIN-MANAGER · JUDGE-BUTLER · GATE-INTAKE wire it in their cells. */
  readonly recovery?: RecoveryCause;
  /** COS-CALIBRATE-AUTO-ADOPT: COS adopted `of` (a calibration) inside the signed caps · how to undo · the floor the verify holds it to. */
  readonly delegated?: true; readonly of?: string; readonly revert?: string;
  readonly priorKnobs?: Readonly<Record<string, Readonly<Record<string, number>>>>;
  readonly predict?: { readonly baseline: { lands: number | null; greens: number | null }; readonly floor: { lands: number | null; greens: number | null }; readonly verifyAt: string; readonly bestLands: number | null; readonly bestGreens: number | null };
  /** A revert row: the delegated desired it undoes. */
  readonly revertOf?: string;
  /** PIPELINE-RNR-ONE-STREAM: COS moved one pipeline stage's capacity knob (graphs/contracts/pipeline.yaml · kit/pipeline). */
  readonly stageCapacity?: { readonly stage: string; readonly actor: string; readonly knob: string; readonly from: number; readonly to: number; readonly action: 'raise' | 'relax' };
}
/** The RECOVERY payload (desired.recovery). cells · prs = the cluster's own cells / PRs (run doctor · optional — an older row has none). */
export interface RecoveryCause { readonly cause: string; readonly count: number; readonly hands: readonly string[]; readonly owner: string; readonly kinds: readonly string[]; readonly incidentId: string; readonly cells?: readonly string[]; readonly prs?: readonly number[] }
/** Run doctor rows (contract for RUN-DOCTOR-HINTS): the cluster it saw · the phase it asks · the cause gone. */
export interface IncidentRow extends RowBase { readonly type: 'incident'; readonly cause: string; readonly count: number; readonly hands: readonly string[]; readonly owner: string; readonly kinds: readonly string[] }
export interface PhaseRequestRow extends RowBase { readonly type: 'phase-request'; readonly phase: string; readonly of: string; readonly cause: string; readonly decision: 'approved' | 'refused'; readonly desiredId: string | null }
export interface ResolvedRow extends RowBase { readonly type: 'resolved'; readonly cause: string; readonly of: string | null }
export interface RefusalRow extends RowBase { readonly type: 'refusal'; readonly decision: 'refused'; readonly request: Record<string, unknown>; readonly breaches: readonly { key: string; asked: number; cap: number; source: string }[] }
export interface ExpiryWarningRow extends RowBase {
  readonly type: 'expiry-warning'; readonly decision: 'expiring'; readonly of: string; readonly phase: string; readonly until: string;
}
export interface ExpiredRow extends RowBase { readonly type: 'expired'; readonly decision: 'expired'; readonly of: string; readonly phase: string }
export interface KnobObs { readonly want: number; readonly actual: number; readonly base: number }
export interface ObservedRow extends RowBase { readonly type: 'observed'; readonly actor: string; readonly phase: string; readonly desiredId: string | null; readonly knobs: Readonly<Record<string, KnobObs>>; readonly ok: boolean; readonly dissent?: string }
export interface CapacityRow extends RowBase { readonly type: 'capacity'; readonly actor: string; readonly phase: string; readonly fields: Readonly<Partial<Record<CapacityField, number | null>>>; readonly knobs: Readonly<Record<string, number>> }
export interface CalibrationRow extends RowBase {
  readonly type: 'calibration'; readonly decision: 'recommended' | 'approved' | 'refused' | 'expired' | 'suppressed'; readonly phase: string;
  readonly of?: string;  // for a decision row: the recommended row it answers
  readonly facts?: readonly { name: string; value: string; source: string }[];
  readonly bottleneck?: { readonly stage: string; readonly owner: string; readonly from: string };
  readonly effect?: { readonly knob: string; readonly beforeLandsPerH: number | null; readonly afterLandsPerH: number | null; readonly deltaPct: number | null; readonly verdict: 'effective' | 'no-effect' | 'unknown' } | null;
  readonly plans?: readonly PlanResult[]; readonly best?: string | null;
  readonly diff?: Readonly<Record<string, Readonly<Record<string, { from: number; to: number }>>>>;
  readonly targets?: PhaseTargets;
  /** COS-CALIBRATE-AUTO-ADOPT: the route at collection (delegate · op · noop …) and, for delegate, when COS adopts unless OP rejects. */
  readonly route?: string; readonly routeWhy?: string; readonly adoptAt?: string | null;
}
export interface PlanResult {
  readonly name: string; readonly knobs: Readonly<Record<string, Readonly<Record<string, number>>>>;
  readonly lands: { readonly mean: number; readonly sd: number }; readonly greens: { readonly mean: number; readonly sd: number };
  readonly bottleneck: string; readonly seeds: readonly number[]; readonly engine: string; readonly costUsdDay: number | null; readonly prefilterOnly?: boolean;
}
/** 대표 21:3x «감독자들이 그 결과를 다시 제안해서 올릴 수 있게»: a supervisor's next proposal for its own knobs (non-blocking · any time). */
export interface ProposalRow extends RowBase { readonly type: 'proposal'; readonly actor: string; readonly phase: string; readonly knobs: Readonly<Record<string, number>>; readonly evidence: Readonly<Record<string, number | string | null>> }
/** v4 job (GATE-DESK `eln job submit` contract shape · the file adapter until 2a lands): the dry-run is submitted, never run in the tick. */
export interface JobRow extends RowBase { readonly type: 'job'; readonly kind: 'phase-dryrun'; readonly launchKey: string; readonly state: 'queued' | 'running' | 'done' | 'failed' | 'collected'; readonly of?: string; readonly receipt?: string | null }
/** 대표 21:5x C안: the resource side of a calibration — RES-PLANNER (guardian sub) forecasts, GUARDIAN signs. COS uses only the newest
 *  SIGNED plan's knob caps as the upper bound of resource knobs (no unsigned resource number). */
export interface ResourcePlanRow extends RowBase {
  readonly type: 'resource-plan'; readonly phase: string; readonly horizonH: number;
  readonly capacity: Readonly<Record<string, number | null>>;     // forecast: lane room · queue · hosts … (moving average of capacity rows)
  readonly cost: Readonly<Record<string, number | string | null>>; // forecast: or_usd_day · vm_krw_month · hands_usd_day · exhaustAt
  /** per phase: the resource knob caps (actor → knob → max value) COS may plan up to. */
  readonly plans: Readonly<Record<string, Readonly<Record<string, Readonly<Record<string, number>>>>>>;
  readonly sim: string | null; readonly refusals: readonly string[];
  /** per phase: the caps of the non-resource sim knobs (op-phase.yaml sim_knobs max) — signed with the plan, so every knob COS may
   *  adopt by itself has a signed cap. An older plan without it → non-resource knobs go to OP. */
  readonly simCaps?: Readonly<Record<string, Readonly<Record<string, Readonly<Record<string, number>>>>>>;
}
export interface SignatureRow extends RowBase { readonly type: 'signature'; readonly of: string; readonly decision: 'approved' | 'refused' }
export interface StandingRow extends RowBase {
  readonly type: 'standing'; readonly targets: PhaseTargets; readonly until: null; readonly expiresAt: null;
}

function positive(n: number): boolean { return Number.isFinite(n) && n > 0; }

/** Only an explicit standing decision survives every phase window. */
export function ledgerStanding(rows: readonly PhaseRow[], policy: PhasePolicy): PhaseTargets | null {
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i]!;
    if (r.type === 'standing' && r.by === policy.decider && typeof r.why === 'string' && r.why.trim()
      && r.until === null && r.expiresAt === null && r.targets && positive(r.targets.landsPerHour) && positive(r.targets.greensPerHour)) return r.targets;
  }
  return null;
}

export type PhaseRow = StandingRow | DesiredRow | RefusalRow | ExpiryWarningRow | ExpiredRow | ObservedRow | CapacityRow | CalibrationRow | ProposalRow | JobRow | ResourcePlanRow | SignatureRow | IncidentRow | PhaseRequestRow | ResolvedRow | OpCardRow | EscalationRow | VerifyRow | import('./goal-brief.js').GoalRow;

/** The newest resource plan GUARDIAN signed (approved) · its age · null = none. */
export function signedResourcePlan(rows: readonly PhaseRow[]): ResourcePlanRow | null {
  const signed = new Set(rows.filter((r): r is SignatureRow => r.type === 'signature' && r.decision === 'approved').map(r => r.of));
  for (let i = rows.length - 1; i >= 0; i--) { const r = rows[i]!; if (r.type === 'resource-plan' && signed.has(r.id)) return r; }
  return null;
}
/** Resource plans not signed or refused yet (the guardian's queue). */
export function unsignedResourcePlans(rows: readonly PhaseRow[]): ResourcePlanRow[] {
  const done = new Set(rows.filter((r): r is SignatureRow => r.type === 'signature').map(r => r.of));
  return rows.filter((r): r is ResourcePlanRow => r.type === 'resource-plan' && !done.has(r.id));
}

export const rowId = (type: string, at: string, salt = ''): string => `${type}-${at.replace(/[-:.TZ]/gu, '').slice(0, 14)}${salt ? `-${salt}` : ''}`;

/** A row this version reads; foreign rows are skipped. */
export const isPhaseRow = (r: PhaseRow | null): r is PhaseRow => !!r && r.v === 1 && typeof r.type === 'string' && typeof r.at === 'string';

/** Parse ledger text (one JSON row per line · torn / foreign lines skipped). */
export function parseLedger(text: string): PhaseRow[] {
  const out: PhaseRow[] = [];
  for (const l of text.split('\n')) {
    if (!l.trim()) continue;
    try { const r = JSON.parse(l) as PhaseRow; if (isPhaseRow(r)) out.push(r); } catch { /* torn line */ }
  }
  return out;
}

// ── the fold: which phase is in force now ─────────────────────────────────────────────────────────────────────────────────

export interface ActivePhase {
  readonly recovery?: RecoveryCause | null;
  readonly phase: string; readonly targets: PhaseTargets; readonly budgets: Budgets; readonly until: string | null; readonly by: string; readonly why: string;
  readonly desiredId: string | null; readonly fast: boolean; readonly knobs: Readonly<Record<string, Readonly<Record<string, number>>>>;
  /** The newest desired row whose until passed and has no expired row yet (the caller writes one). */
  readonly toExpire: DesiredRow | null;
}

/** Follow only recorded replacements, in reverse ledger order. A writer's newer
 * decision supersedes its older one even across intervening writers. */
export function desiredWindow(rows: readonly PhaseRow[], now: number): Pick<ActivePhase, 'toExpire'> & { open: DesiredRow | null } {
  const expired = new Set<string>();
  const writers = new Set<string>();
  let toExpire: DesiredRow | null = null;
  let prior: string | undefined;
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i]!;
    if (row.type === 'expired') expired.add(row.of);
    if (row.type !== 'desired' || (prior && row.id !== prior)) continue;
    if (!writers.has(row.by)) {
      if (row.until === null || Date.parse(row.until) > now) return { open: row, toExpire };
      if (!expired.has(row.id)) toExpire ??= row;
      writers.add(row.by);
    }
    prior = row.priorDesiredId;
    if (!prior) break;
  }
  return { open: null, toExpire };
}

/** The phase in force at `now`: the newest desired row still open, else the default phase (targets = the standing numbers). */
export function activePhase(rows: readonly PhaseRow[], policy: PhasePolicy, standing: PhaseTargets, now: number): ActivePhase {
  const { open, toExpire } = desiredWindow(rows, now);
  const expired = new Set(rows.filter((r): r is ExpiredRow => r.type === 'expired').map(r => r.of));
  // PHASE-TARGET-DECIDER-STICKY (12-16): the decider's own targets for the phase in force outlive a later automatic renewal of the same
  // phase — 05:51Z OP `ACCEL --land 30` (대표 12-15) was re-opened at 06:15Z by GUARDIAN KPI-TARGET-CAPACITY with the standing 50, and the
  // bottleneck doctor, the fleet and `eln phase show` all read «5/50» for the rest of the day. Other phases (SURGE · MAINT …) keep theirs.
  // only the current stretch of this phase counts: rows after the last switch to another phase or the last lapse to the default (an
  // `expired` row) — ACCEL → SURGE → automatic ACCEL must not revive an older OP ACCEL (r1 m2)
  let decided: DesiredRow | null = null;
  if (open && open.by !== policy.decider) {
    for (let k = rows.length - 1; k >= 0; k--) {
      const r = rows[k]!;
      if (r.type === 'expired') break;
      if (r.type !== 'desired') continue;
      if (r.phase !== open.phase) break;
      if (r.by === policy.decider && r.decision === 'approved' && !expired.has(r.id) && (r.until === null || Date.parse(r.until) > now)) { decided = r; break; }
    }
  }
  const decidedTargets = decided && open && !policy.phases[open.phase]?.targets
    ? deciderTargets(rows.slice(0, rows.indexOf(decided) + 1), policy) : decided?.targets;
  if (open) return { recovery: open.recovery ?? null, phase: open.phase, targets: decidedTargets ?? open.targets, budgets: open.budgets, until: open.until, by: open.by, why: open.why, desiredId: open.id, fast: policy.phases[open.phase]?.fast ?? false, knobs: open.knobs ?? {}, toExpire };

  const def = policy.phases[policy.defaultPhase]!;
  return { phase: def.name, targets: def.targets ?? ledgerStanding(rows, policy) ?? standing, budgets: {}, until: null, by: 'policy', why: def.why, desiredId: null, fast: def.fast, knobs: {},
    toExpire };
}

/** OP-PHASE subscribers (DSP · JUDGE-BUTLER · GATE-DESK) read the RECOVERY payload through this one shape: what the cause covers.
 *  null = no RECOVERY in force (the hold lifts by itself when the phase ends — resolved row or window). */
export interface RecoveryHold { readonly cause: string; readonly owner: string; readonly desiredId: string | null; readonly cells: ReadonlySet<string>; readonly prs: ReadonlySet<number>; readonly kinds: ReadonlySet<string>; readonly hands: ReadonlySet<string> }
export function recoveryHold(active: Pick<ActivePhase, 'phase' | 'recovery' | 'desiredId'>): RecoveryHold | null {
  const r = active.recovery;
  if (active.phase !== 'RECOVERY' || !r) return null;
  return { cause: r.cause, owner: r.owner, desiredId: active.desiredId, cells: new Set((r.cells ?? []).map(c => c.toUpperCase())), prs: new Set(r.prs ?? []),
    kinds: new Set(r.kinds.map(k => k.toLowerCase())), hands: new Set(r.hands.map(h => h.toUpperCase())) };
}
/** Does the hold cover this cell (id) or any of its PRs? → the line the subscriber writes, else null. */
export function recoveryCovers(hold: RecoveryHold | null, cell: string | null, prs: readonly number[] = []): string | null {
  if (!hold) return null;
  const c = cell ? cell.toUpperCase() : null;
  const pr = prs.find(p => hold.prs.has(p));
  if (c && hold.cells.has(c)) return `수습 국면 — 원인 ${hold.cause} 의 칸(주인 ${hold.owner} 수리 우선)`;
  if (pr !== undefined) return `수습 국면 — 원인 ${hold.cause} 의 PR #${pr}(주인 ${hold.owner} 수리 우선)`;
  return null;
}

/** The value of `knob` for `actor` in force: the decided knob (calibration) › the agent.yaml phase table › the base policy. */
export function knobValue(sub: PhaseSubscription, active: Pick<ActivePhase, 'phase' | 'knobs'>, knob: string, base: number): number {
  const decided = active.knobs[sub.actor]?.[knob];
  if (typeof decided === 'number' && Number.isFinite(decided)) return decided;
  const tbl = sub.knobs[knob]?.[active.phase];
  return typeof tbl === 'number' ? tbl : base;
}

/** The agent's policies with its phase knobs overlaid (the tick runs with these) · knobs of no policy key are ignored. */
export function overlayPolicies(base: Readonly<Record<string, number>>, sub: PhaseSubscription, active: Pick<ActivePhase, 'phase' | 'knobs'> & { readonly targets?: PhaseTargets }): Record<string, number> {
  const out: Record<string, number> = { ...base };
  for (const knob of Object.keys(sub.knobs)) if (typeof base[knob] === 'number') out[knob] = knobValue(sub, active, knob, base[knob]!);
  // BRD-SUPPLY-PULL-ACTS: a policy bound to a phase target reads the ledger's target in force (a knob decided for this actor still wins)
  for (const [name, t] of Object.entries(sub.targets ?? {})) {
    const v = t === 'lands_per_hour' ? active.targets?.landsPerHour : active.targets?.greensPerHour;
    if (typeof base[name] === 'number' && typeof v === 'number' && Number.isFinite(v) && v > 0) out[name] = v;
  }
  for (const [knob, v] of Object.entries(active.knobs[sub.actor] ?? {})) if (typeof base[knob] === 'number') out[knob] = v;
  return out;
}

// ── set: validate a request against the phase table and the human budget caps ────────────────────────────────────────────

export interface SetRequest { readonly phase: string; readonly land?: number; readonly green?: number; readonly budgets: Budgets; readonly untilMs?: number | null; readonly by: string; readonly why: string }
export function decideStanding(req: SetRequest, policy: PhasePolicy, base: PhaseTargets, now: Date): StandingRow {
  if (req.by !== policy.decider) throw new Error(`Only ${policy.decider} can set standing targets`);
  if (!req.why.trim()) throw new Error('Standing targets require a reason');
  if (req.untilMs != null || Object.keys(req.budgets).length) throw new Error('Standing targets cannot expire or set budgets');
  if (req.land === undefined && req.green === undefined) throw new Error('Specify --land or --green');
  const targets = { landsPerHour: req.land ?? base.landsPerHour, greensPerHour: req.green ?? base.greensPerHour };
  if (!positive(targets.landsPerHour) || !positive(targets.greensPerHour)) throw new Error('Standing targets must be positive');
  const at = now.toISOString();
  return { v: 1, type: 'standing', id: rowId('standing', at), at, by: req.by, why: req.why, targets, until: null, expiresAt: null };
}

export type SetResult = { readonly ok: true; readonly row: DesiredRow; readonly clamped: boolean } | { readonly ok: false; readonly row: RefusalRow | null; readonly error: string };

/** Turn a request into a desired row, or a refusal row (budget over a human cap) · an unknown phase / missing why = error, no row. */
/** PHASE-TARGET-CARRY (QW-1 · 12-18 진단 plans/TRAIN-MANAGER-DIAGNOSIS-1218.md): the targets the decider (OP · 대표 through OP) last set on
 *  a phase that takes the standing numbers (targets: null — NORMAL · ACCEL · RECOVERY) · null = the decider never set one. An automatic
 *  re-open (GUARDIAN KPI-TARGET-CAPACITY · `eln pulse fast`) carries these instead of copying the YAML standing number — one writer of
 *  the number (대표 12-18 19:0x «목표 쓰는 주체가 여럿이라 값이 흔들림이 결함 · 정본 = 국면 원장»): 12-18 OP ACCEL --land 30 (06:28Z ·
 *  until 08:28Z) and GUARDIAN's hourly re-open with the standing copy made the target in force swing 30 ↔ 50, and every organ (stage
 *  table · TRAIN-MANAGER · TC prescriptions) swung with it. A phase with its own targets (SURGE · MAINT …) is never carried. */
export function deciderTargets(rows: readonly PhaseRow[], policy: PhasePolicy): PhaseTargets | null {
  const persistent = ledgerStanding(rows, policy);
  if (persistent) return persistent; // Legacy carry only until OP records a standing decision.
  let latest: PhaseTargets | null = null;
  const found: Partial<Record<keyof PhaseTargets, number>> = {};
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i]!;
    if (r.type !== 'desired' || r.by !== policy.decider || r.decision !== 'approved') continue;
    const def = policy.phases[r.phase];
    if (!def || def.targets || !r.targets) continue;
    latest ??= r.targets;
    for (const key of ['landsPerHour', 'greensPerHour'] as const) {
      const value = r.targets[key];
      // A row from before `targetKeys` counts whole. Reading its standing-valued number as «only copied» walked past the CEO's 50 lands/h
      // (= the standing number) to a 13 adopted from a calibration two days earlier, and every organ worked to 13 (12-23).
      const named = r.targetKeys?.includes(key) ?? true;
      if (found[key] === undefined && named && typeof value === 'number' && Number.isFinite(value)) found[key] = value;
    }
    if (found.landsPerHour !== undefined && found.greensPerHour !== undefined) break;
  }
  return latest ? { landsPerHour: found.landsPerHour ?? latest.landsPerHour, greensPerHour: found.greensPerHour ?? latest.greensPerHour } : null;
}

/** `carry` = deciderTargets(rows) — automatic writers carry the decision, and partial decider sets preserve omitted keys.
 *  The decider's own set without --land/--green resets to standing (it is the decision). */
export function decideSet(req: SetRequest, policy: PhasePolicy, standing: PhaseTargets, caps: Readonly<Record<string, { value: number | null; source: string }>>, now: Date, carry: PhaseTargets | null = null): SetResult {
  const def = policy.phases[req.phase];
  if (!def) return { ok: false, row: null, error: `국면 ${req.phase} 없음 — ${Object.keys(policy.phases).join(' · ')}` };
  if (!req.why.trim()) return { ok: false, row: null, error: '--why 필수 — 대표 원문 또는 근거 수치' };
  if (req.by !== policy.decider && (req.land !== undefined || req.green !== undefined))
    return { ok: false, row: null, error: 'Only the phase decider may set targets; automatic writers must carry the decision.' };
  const at = now.toISOString();
  const breaches: { key: string; asked: number; cap: number; source: string }[] = [];
  for (const [k, asked] of Object.entries(req.budgets) as [keyof Budgets, number][]) {
    const cap = caps[k];
    if (!cap || cap.value === null) { breaches.push({ key: k, asked, cap: NaN, source: cap?.source ?? `budget_caps.${k} 없음` }); continue; }
    if (asked > cap.value) breaches.push({ key: k, asked, cap: cap.value, source: cap.source });
  }
  if (breaches.length) return { ok: false, error: `예산 상한 초과 — ${breaches.map(b => `${b.key} ${b.asked} > ${Number.isNaN(b.cap) ? '상한 모름' : b.cap} (${b.source})`).join(' · ')}`,
    row: { v: 1, id: rowId('refusal', at), type: 'refusal', at, by: 'GUARDIAN', why: req.why, decision: 'refused', request: { phase: req.phase, land: req.land, green: req.green, budgets: req.budgets, by: req.by }, breaches } };
  // A partial decision changes only named keys; an entirely empty decision is
  // the decider's explicit reset to standing.
  const partialDecision = req.by === policy.decider && (req.land !== undefined || req.green !== undefined);
  const base = def.targets ?? (carry && (req.by !== policy.decider || partialDecision) ? carry : standing);
  const targets = { landsPerHour: req.land ?? base.landsPerHour, greensPerHour: req.green ?? base.greensPerHour };
  let until: string | null = null; let clamped = false;
  if (def.maxUntilH > 0) {
    const max = now.getTime() + def.maxUntilH * 60 * MIN;
    const want = req.untilMs ?? now.getTime() + def.defaultUntilH * 60 * MIN;
    clamped = want > max;
    until = new Date(Math.min(want, max)).toISOString();
    if (Date.parse(until) <= now.getTime()) return { ok: false, row: null, error: `--until ${new Date(want).toISOString()} 이 이미 지났다` };
  }
  const targetKeys: (keyof PhaseTargets)[] = req.land === undefined && req.green === undefined
    ? ['landsPerHour', 'greensPerHour']
    : [...(req.land === undefined ? [] : ['landsPerHour' as const]), ...(req.green === undefined ? [] : ['greensPerHour' as const])];
  return { ok: true, clamped, row: { v: 1, id: rowId('desired', at), type: 'desired', at, by: req.by, why: req.why, phase: def.name, targets, targetKeys, budgets: req.budgets, until, expiresAt: until, decision: 'approved' } };
}

/** `22:00` (local today · tomorrow when passed) · `90m` · `2h` · ISO → epoch ms · null = unreadable. */
export function parseUntil(raw: string, now: Date): number | null {
  const s = raw.trim();
  const hm = /^(\d{1,2}):(\d{2})$/u.exec(s);
  if (hm) { const d = new Date(now); d.setHours(Number(hm[1]), Number(hm[2]), 0, 0); if (d.getTime() <= now.getTime()) d.setDate(d.getDate() + 1); return d.getTime(); }
  const dur = /^(?:(\d+)h)?(?:(\d+)m)?$/u.exec(s);
  if (dur && (dur[1] || dur[2])) return now.getTime() + (Number(dur[1] ?? 0) * 60 + Number(dur[2] ?? 0)) * MIN;
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : null;
}

// ── observed ⊕ capacity rows (written by the shared kit at the end of a subscriber's tick) ───────────────────────────────

/** The observed row for this tick · null = nothing changed and the last row is younger than every_min (no write). */
export function observedRowFor(sub: PhaseSubscription, active: ActivePhase, base: Readonly<Record<string, number>>, inForce: Readonly<Record<string, number>>, last: ObservedRow | null, everyMin: number, now: Date, dissent?: string): ObservedRow | null {
  const knobs: Record<string, KnobObs> = {};
  const names = new Set([...Object.keys(sub.knobs), ...Object.keys(active.knobs[sub.actor] ?? {})]);
  for (const k of names) {
    if (typeof base[k] !== 'number') continue;
    knobs[k] = { want: knobValue(sub, active, k, base[k]!), actual: typeof inForce[k] === 'number' ? inForce[k]! : base[k]!, base: base[k]! };
  }
  const ok = Object.values(knobs).every(k => k.actual === k.want);
  const same = last && last.desiredId === active.desiredId && last.phase === active.phase && JSON.stringify(last.knobs) === JSON.stringify(knobs) && (last.dissent ?? '') === (dissent ?? '');
  if (same && now.getTime() - Date.parse(last!.at) < everyMin * MIN) return null;
  const at = now.toISOString();
  return { v: 1, id: rowId('observed', at, sub.actor.toLowerCase()), type: 'observed', at, by: sub.actor, why: ok ? `국면 ${active.phase} 손잡이 수렴` : '손잡이가 결정값과 다름', actor: sub.actor, phase: active.phase, desiredId: active.desiredId, knobs, ok, ...(dissent ? { dissent } : {}) };
}

export function capacityRowFor(sub: PhaseSubscription, phase: string, fields: Readonly<Partial<Record<CapacityField, number | null>>>, inForce: Readonly<Record<string, number>>, last: CapacityRow | null, everyMin: number, now: Date, stale: readonly string[] = []): CapacityRow | null {
  const knobs: Record<string, number> = {};
  for (const k of Object.keys(sub.knobs)) if (typeof inForce[k] === 'number') knobs[k] = inForce[k]!;
  const why = stale.length ? `stale capacity source: ${stale.join(' · ')}; refresh source and retry` : '틱 끝 용량 공개';
  const sameReason = last && (stale.length ? last.why === why : !last.why.startsWith('stale capacity source:'));
  const same = last && sameReason && last.phase === phase && JSON.stringify(last.fields) === JSON.stringify(fields) && JSON.stringify(last.knobs) === JSON.stringify(knobs);
  if (same && now.getTime() - Date.parse(last!.at) < everyMin * MIN) return null;
  const at = now.toISOString();
  return { v: 1, id: rowId('capacity', at, sub.actor.toLowerCase()), type: 'capacity', at, by: sub.actor, why, actor: sub.actor, phase, fields, knobs };
}

/** Read one key path (and an optional sum over a list) out of a parsed JSON value · null = absent / not a number. */
export function pick(doc: unknown, path: readonly string[], sum?: string): number | null {
  let v: unknown = doc;
  for (const k of path) { if (v && typeof v === 'object') v = (v as Record<string, unknown>)[k]; else return null; }
  if (sum !== undefined) return Array.isArray(v) ? v.reduce((s: number, x) => s + (typeof obj(x)[sum] === 'number' ? obj(x)[sum] as number : 0), 0) : null;
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

// ── show / capacity / explain tables ──────────────────────────────────────────────────────────────────────────────────────

export interface Measured { readonly landedByLane?: import('../../fed-state/main-landings.js').LandingLanes; readonly lands: number | null; readonly greens: number | null; readonly verdict: string | null; readonly at: string | null; readonly source?: string }
export interface ShowLine { readonly actor: string; readonly knob: string; readonly want: number | null; readonly actual: number | null; readonly ageMin: number | null; readonly gap: string | null; readonly proposals: number; readonly adopted: number }
export interface ShowReport { readonly active: ActivePhase; readonly measured: Measured; readonly targetGaps: readonly { name: string; want: number; got: number | null; pct: number | null }[]; readonly lines: readonly ShowLine[]; readonly biggest: { owner: string; why: string } | null }

const latest = <T extends PhaseRow>(rows: readonly PhaseRow[], type: T['type'], actor: string): T | null => {
  for (let i = rows.length - 1; i >= 0; i--) { const r = rows[i]! as PhaseRow & { actor?: string }; if (r.type === type && r.actor === actor) return r as T; }
  return null;
};
export const latestObserved = (rows: readonly PhaseRow[], actor: string): ObservedRow | null => latest<ObservedRow>(rows, 'observed', actor);
export const latestCapacity = (rows: readonly PhaseRow[], actor: string): CapacityRow | null => latest<CapacityRow>(rows, 'capacity', actor);

/** desired vs observed per subscriber knob · target vs measured · the biggest gap and its owner. */
export function showReport(rows: readonly PhaseRow[], subs: readonly PhaseSubscription[], bases: Readonly<Record<string, Readonly<Record<string, number>>>>, active: ActivePhase, measured: Measured, policy: PhasePolicy, now: number): ShowReport {
  const lines: ShowLine[] = [];
  let worst: { owner: string; why: string; score: number } | null = null;
  for (const s of subs) {
    const obs = latestObserved(rows, s.actor);
    const ageMin = obs ? Math.round((now - Date.parse(obs.at)) / MIN) : null;
    const stale = ageMin === null || ageMin > policy.observed.staleAfterMin;
    for (const knob of Object.keys(s.knobs)) {
      const base = bases[s.actor]?.[knob];
      const want = typeof base === 'number' ? knobValue(s, active, knob, base) : null;
      const actual = obs?.knobs[knob]?.actual ?? null;
      const gap = stale ? (ageMin === null ? '응답 없음(observed 없음)' : `응답 없음(${ageMin}분)`) : obs!.desiredId !== active.desiredId ? '옛 결정 수렴 중' : actual !== want ? `${actual} ≠ ${want}` : null;
      const pr = proposalStats(rows, s.actor, knob);
      lines.push({ actor: s.actor, knob, want, actual, ageMin, gap, proposals: pr.n, adopted: pr.adopted });
      if (gap && (!worst || worst.score < 1)) worst = { owner: s.actor, why: `${knob} ${gap}`, score: 1 };
    }
  }
  const pct = (want: number, got: number | null): number | null => (got === null || want <= 0 ? null : Math.round((1 - got / want) * 100));
  const targetGaps = [
    { name: '착지/h', want: active.targets.landsPerHour, got: measured.lands, pct: pct(active.targets.landsPerHour, measured.lands) },
    { name: '초록/h', want: active.targets.greensPerHour, got: measured.greens, pct: pct(active.targets.greensPerHour, measured.greens) },
  ];
  const tg = targetGaps.filter(t => t.pct !== null && t.pct > 0).sort((a, b) => b.pct! - a.pct!)[0];
  if (tg) {
    const own = measured.verdict ? policy.bottleneckOwner[measured.verdict] : undefined;
    const score = 1 + tg.pct! / 100;
    if (!worst || worst.score < score) worst = { owner: own?.owner ?? 'OP', why: `${tg.name} ${tg.got}/${tg.want} (−${tg.pct}%) · 병목 ${measured.verdict ?? '?'}${own ? `(${own.stage})` : ''}`, score };
  }
  return { active, measured, targetGaps, lines, biggest: worst ? { owner: worst.owner, why: worst.why } : null };
}

export function renderShow(r: ShowReport, now: number): string {
  const a = r.active;
  const left = a.until ? Math.max(0, Math.round((Date.parse(a.until) - now) / MIN)) : null;
  const out = [`국면 ${a.phase}${a.fast ? ' · FAST' : ''} · by ${a.by}${a.until ? ` · ~${a.until.slice(11, 16)}Z(${left}분 남음)` : ''} · «${a.why.slice(0, 80)}»`];
  out.push(`목표 vs 실측 (${r.measured.at ? `${r.measured.at.slice(0, 16).replace('T', ' ')}Z · ${Math.round((now - Date.parse(r.measured.at)) / MIN)}분 전 · ${r.measured.source ?? 'throughput'}` : '실측 없음'}): ${r.targetGaps.map(t => `${t.name} ${t.got ?? '?'}/${t.want}${t.pct !== null ? ` (${t.pct > 0 ? '−' : '+'}${Math.abs(t.pct)}%)` : ''}`).join(' · ')}`);
  if (r.measured.landedByLane) out.push('Landings by lane · ' + Object.entries(r.measured.landedByLane).map(([lane, n]) => lane + ' ' + n).join(' · '));
  out.push('주체           손잡이                    결정   실제   나이  제안(채택)  격차');
  for (const l of r.lines) out.push(`${l.actor.padEnd(14)} ${l.knob.padEnd(25)} ${String(l.want ?? '?').padEnd(6)} ${String(l.actual ?? '?').padEnd(6)} ${(l.ageMin === null ? '—' : `${l.ageMin}m`).padEnd(5)} ${`${l.proposals}(${l.adopted})`.padEnd(11)} ${l.gap ?? '✓'}`);
  out.push(r.biggest ? `가장 큰 격차 → ${r.biggest.owner}: ${r.biggest.why}` : '격차 없음');
  return out.join('\n');
}

export function renderCapacity(rows: readonly PhaseRow[], subs: readonly PhaseSubscription[], policy: PhasePolicy, now: number): string {
  const out = ['주체           국면     속도/h  여유   대기  대기나이  상한   손잡이                         기록'];
  for (const s of subs) {
    const c = latestCapacity(rows, s.actor);
    const age = c ? Math.round((now - Date.parse(c.at)) / MIN) : null;
    const f = (k: CapacityField): string => { const v = c?.fields[k]; return v === null || v === undefined ? '?' : String(Math.round(v * 10) / 10); };
    const knobs = c ? Object.entries(c.knobs).map(([k, v]) => `${k}=${v}`).join(' ') : '';
    out.push(`${s.actor.padEnd(14)} ${(c?.phase ?? '—').padEnd(8)} ${f('rate_per_h').padEnd(7)} ${f('room').padEnd(6)} ${f('queue').padEnd(5)} ${f('queue_age_min').padEnd(9)} ${f('ceiling').padEnd(6)} ${knobs.slice(0, 30).padEnd(30)} ${age === null ? '⚠ 기록 없음' : age > policy.observed.staleAfterMin ? `⚠ ${age}분 전` : `${age}분 전`}`);
  }
  return out.join('\n');
}

/** Proposals a supervisor made for `knob` and how many a later approved desired row carried (same value · after the proposal). */
export function proposalStats(rows: readonly PhaseRow[], actor: string, knob: string): { n: number; adopted: number } {
  let n = 0; let adopted = 0;
  rows.forEach((r, i) => {
    if (r.type !== 'proposal' || r.actor !== actor || typeof r.knobs[knob] !== 'number') return;
    n++;
    if (rows.slice(i + 1).some(d => d.type === 'desired' && d.knobs?.[actor]?.[knob] === r.knobs[knob])) adopted++;
  });
  return { n, adopted };
}

/** COS observation duty: actors whose newest `ticks` observed rows all say ok=false under the same decision (not converging). */
export function divergingActors(rows: readonly PhaseRow[], ticks: number): { actor: string; desiredId: string | null; knobs: string[]; since: string }[] {
  const by = new Map<string, ObservedRow[]>();
  for (const r of rows) if (r.type === 'observed') by.set(r.actor, [...(by.get(r.actor) ?? []), r]);
  const out: { actor: string; desiredId: string | null; knobs: string[]; since: string }[] = [];
  for (const [actor, list] of by) {
    const tail = list.slice(-ticks);
    if (tail.length < ticks || tail.some(o => o.ok || o.desiredId !== tail[0]!.desiredId)) continue;
    const last = tail.at(-1)!;
    out.push({ actor, desiredId: last.desiredId, knobs: Object.entries(last.knobs).filter(([, k]) => k.actual !== k.want).map(([k, v]) => `${k} ${v.actual}≠${v.want}`), since: tail[0]!.at });
  }
  return out;
}

/** A proposal row (validated: knobs must be the actor's own phase knobs). */
export function proposalRow(sub: PhaseSubscription, phase: string, knobs: Readonly<Record<string, number>>, evidence: Readonly<Record<string, number | string | null>>, why: string, now: Date): ProposalRow {
  for (const k of Object.keys(knobs)) if (!(k in sub.knobs)) throw new Error(`${sub.actor} 제안 ${k}: 자기 phase.knobs 에 없는 손잡이`);
  const at = now.toISOString();
  return { v: 1, id: rowId('proposal', at, sub.actor.toLowerCase()), type: 'proposal', at, by: sub.actor, why, actor: sub.actor, phase, knobs, evidence };
}

/** Find the latest completed calibration, including a suppressed recommendation. */
export function lastCompletedCalibration(rows: readonly PhaseRow[]): CalibrationRow | undefined {
  return [...rows].reverse().find((r): r is CalibrationRow => r.type === 'calibration' && (r.decision === 'recommended' || r.decision === 'suppressed'));
}

/**
 * COS-LOOP-V4 (calibrate thread): how far the calibration thread is behind. Pure over the ledger rows. lagMin = the larger of
 * ① the oldest outstanding phase-dryrun job (queued · running · done-but-not-collected — a job is outstanding until its last state is
 * collected or failed) ② how far the newest completed calibration is past every_min (0 when inside it). No calibration and no job
 * yet = null (unknown · never 0 — a fresh install is not «on time»).
 */
export function calibrationLag(rows: readonly PhaseRow[], everyMin: number, now: number): { lagMin: number | null; waiting: number; lastAgeMin: number | null } {
  const last = new Map<string, JobRow>();
  for (const r of rows) if (r.type === 'job') last.set(r.launchKey, r);
  const first = new Map<string, number>();
  for (const r of rows) if (r.type === 'job' && !first.has(r.launchKey)) first.set(r.launchKey, Date.parse(r.at));
  const open = [...last.values()].filter(j => j.state !== 'collected' && j.state !== 'failed');
  const oldest = open.length ? Math.min(...open.map(j => first.get(j.launchKey) ?? Date.parse(j.at))) : null;
  const rec = lastCompletedCalibration(rows);
  const lastAgeMin = rec ? Math.max(0, (now - Date.parse(rec.at)) / 60_000) : null;
  if (oldest === null && lastAgeMin === null) return { lagMin: null, waiting: 0, lastAgeMin: null };
  const jobLag = oldest === null ? 0 : Math.max(0, (now - oldest) / 60_000);
  const overdue = lastAgeMin === null ? 0 : Math.max(0, lastAgeMin - everyMin);
  const r1 = (n: number): number => Math.round(n * 10) / 10;
  return { lagMin: r1(Math.max(jobLag, overdue)), waiting: open.length, lastAgeMin: lastAgeMin === null ? null : r1(lastAgeMin) };
}
