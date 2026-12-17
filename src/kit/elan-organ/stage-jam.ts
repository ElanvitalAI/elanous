// kit/elan-organ/stage-jam — TC-STAGE-JAM-PRESCRIBE (내부 문서 `TC-SUPER-ELAN` §4.4 A7 · §6 T4 · 대표 12-17 13:4x «TC 슈퍼로
//설계해 달라 했는데 왜 아직 부족하게 도나» · No shadow mode).
// S: the TC organ read one source (seat-cells:TC) — 12-17 13:4x its acts were almost all mail-drain refusals while the pipeline end
//    sat at greens 1/h (target 10) · judge queue median 410 min · lands 9/30. TC never read those numbers (§1 C).
// C: the numbers already exist (the bottleneck doctor's observation · the phase ledger) and the Rx ledger already sweeps machine verify
//    (kit/elan-ledger) — what was missing is TC reading them and naming a technical cause and an owner.
// Q: how does the TC tick turn «the first short stage» into one row the stage owner can act on and a machine can close?
// A: pure judge over the declared table (graphs/policies/tc-stage-jam.yaml): stages in pipeline order → the first stage whose every
//    short_when condition holds (targets resolved from the phase ledger) → the first matching cause → owner · door · verify (a KPI
//    predicate with a number) · one Rx per (stage · cause · head). The writer half (coordinator-observe) keeps the head state, the
//    per-stage cap, the runaway stop and the owner liveness; the ledger sweep moves the row (verified · owner → COS → OP).
// 세 얼굴: 관측 = organ-observe.json `stageJam` (stage · cause · facts · unmeasured · capped/runaway) ⊕ the TC Rx ledger /
//   판단 근거 = tc-stage-jam.yaml ⊕ the phase targets in force / 수복과 인계 = the Rx row (owner · door · due · verify) ⊕ succession
//   [COS, OP] ⊕ one OP line on a runaway hour.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';

export const STAGE_JAM_POLICY_PATH = join(import.meta.dir, '../../../graphs/policies/tc-stage-jam.yaml');

export type CondOp = '>=' | '<=' | '>' | '<';
export interface StageCond { readonly metric: string; readonly op: CondOp; readonly value: number | `target:${string}` }
export interface StageCause { readonly id: string; readonly triage: string; readonly owner: string; readonly door: string; readonly when: readonly StageCond[]; readonly verify: StageCond }
export interface StageSpec { readonly id: string; readonly shortWhen: readonly StageCond[]; readonly causes: readonly StageCause[] }
export interface StageJamPolicy {
  readonly organ: string; readonly dueMin: number; readonly perStageHourMax: number; readonly perHourMax: number; readonly runawayFactor: number;
  readonly succession: readonly string[]; readonly ownerStalledMaxMin: number; readonly notifyTo: string; readonly stages: readonly StageSpec[];
  /** stage facts older than this are unmeasured (no new row · no verified) — r1 m1 */
  readonly factsMaxAgeMin: number;
  /** TC-SUBCOORD-WATCH: the sub-coordinators TC supervises (absent = no watch) */
  readonly subcoords: { readonly watch: readonly string[]; readonly idleTicks: number; readonly perTickMax: number; readonly eventGraceMin: number;
    /** TC-RX-LEVERS: who revives a silent sub (its loop relaunch) · null = the sub's deputy (the old rule) */
    readonly reviveBy: string | null } | null;
}
/** Stage facts: metric name → number (null / absent = unmeasured). */
export type StageFacts = Readonly<Record<string, number | null | undefined>>;
/** Targets in force (phase ledger) by name — `lands_per_hour` · `greens_per_hour`. */
export type StageTargets = Readonly<Record<string, number | null | undefined>>;

const OPS: readonly CondOp[] = ['>=', '<=', '>', '<'];
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const num = (v: unknown, at: string, errors: string[], min = 0): number => {
  if (typeof v === 'number' && Number.isFinite(v) && v >= min) return v;
  errors.push(`${at} must be a number ≥ ${min}`); return min;
};

function parseCond(v: unknown, at: string, errors: string[]): StageCond | null {
  if (!isObj(v) || typeof v.metric !== 'string' || !v.metric || !OPS.includes(v.op as CondOp)) { errors.push(`${at} must be {metric, op (${OPS.join(' ')}), value}`); return null; }
  const value = v.value;
  if (typeof value === 'number' && Number.isFinite(value)) return { metric: v.metric, op: v.op as CondOp, value };
  if (typeof value === 'string' && /^target:[a-z_]+$/u.test(value)) return { metric: v.metric, op: v.op as CondOp, value: value as `target:${string}` };
  errors.push(`${at}.value must be a number or target:<name>`); return null;
}

/** Parse the table — every malformed field is named (a malformed table is refused, never defaulted). */
export function parseStageJamPolicy(doc: unknown): { policy: StageJamPolicy | null; errors: string[] } {
  const errors: string[] = [];
  if (!isObj(doc) || doc.schema !== 'tc-stage-jam@1') return { policy: null, errors: ['schema must be tc-stage-jam@1'] };
  const organ = typeof doc.organ === 'string' && doc.organ ? doc.organ : (errors.push('organ required'), '');
  const succession = Array.isArray(doc.succession) && doc.succession.every(a => typeof a === 'string' && a) ? doc.succession as string[] : (errors.push('succession must be a list of addresses'), []);
  const notifyTo = typeof doc.notify_to === 'string' && doc.notify_to ? doc.notify_to : (errors.push('notify_to required'), '');
  const stages: StageSpec[] = [];
  const seen = new Set<string>();
  if (!Array.isArray(doc.stages) || !doc.stages.length) errors.push('stages must be a non-empty list');
  else doc.stages.forEach((s, i) => {
    const at = `stages[${i}]`;
    if (!isObj(s) || typeof s.id !== 'string' || !s.id) { errors.push(`${at}.id required`); return; }
    if (seen.has(s.id)) errors.push(`${at}: duplicate stage ${s.id}`);
    seen.add(s.id);
    const shortWhen = Array.isArray(s.short_when) && s.short_when.length ? s.short_when.flatMap((c, j) => parseCond(c, `${at}.short_when[${j}]`, errors) ?? []) : (errors.push(`${at}.short_when must be a non-empty list`), []);
    const causes: StageCause[] = [];
    if (!Array.isArray(s.causes) || !s.causes.length) errors.push(`${at}.causes must be a non-empty list`);
    else s.causes.forEach((c, j) => {
      const cat = `${at}.causes[${j}]`;
      if (!isObj(c) || typeof c.id !== 'string' || typeof c.triage !== 'string' || typeof c.owner !== 'string' || typeof c.door !== 'string' || !c.id || !c.owner || !c.door) { errors.push(`${cat} needs id · triage · owner · door`); return; }
      if (c.owner.toUpperCase() === organ.toUpperCase()) errors.push(`${cat}: owner ${c.owner} is the organ itself (self_owned_rx)`);
      const when = c.when === undefined ? [] : Array.isArray(c.when) ? c.when.flatMap((x, k) => parseCond(x, `${cat}.when[${k}]`, errors) ?? []) : (errors.push(`${cat}.when must be a list`), []);
      const verify = parseCond(c.verify, `${cat}.verify`, errors);
      if (verify) causes.push({ id: c.id, triage: c.triage, owner: c.owner.toUpperCase(), door: c.door, when, verify });
    });
    // the last cause is the stage's default — a stage whose every cause is conditional could be short with no owner
    if (causes.length && causes[causes.length - 1]!.when.length) errors.push(`${at}: the last cause must have no when (the stage default)`);
    stages.push({ id: s.id, shortWhen, causes });
  });
  const policy: StageJamPolicy = {
    organ, dueMin: num(doc.due_min, 'due_min', errors, 1), perStageHourMax: num(doc.per_stage_hour_max, 'per_stage_hour_max', errors, 1),
    perHourMax: num(doc.per_hour_max, 'per_hour_max', errors, 1), runawayFactor: num(doc.runaway_factor, 'runaway_factor', errors, 1),
    succession, ownerStalledMaxMin: num(doc.owner_stalled_max_min, 'owner_stalled_max_min', errors, 1), notifyTo, stages,
    factsMaxAgeMin: num(doc.facts_max_age_min, 'facts_max_age_min', errors, 1),
    subcoords: doc.subcoords === undefined ? null : (() => {
      const sc = doc.subcoords;
      if (!isObj(sc) || !Array.isArray(sc.watch) || !sc.watch.length || !sc.watch.every(a => typeof a === 'string' && a)) { errors.push('subcoords.watch must be a non-empty list of addresses'); return null; }
      if (sc.watch.some(a => (a as string).toUpperCase() === organ.toUpperCase())) errors.push('subcoords.watch names the organ itself');
      return { watch: (sc.watch as string[]).map(a => a.toUpperCase()), idleTicks: num(sc.idle_ticks, 'subcoords.idle_ticks', errors, 1), perTickMax: num(sc.per_tick_max, 'subcoords.per_tick_max', errors, 1), eventGraceMin: num(sc.event_grace_min, 'subcoords.event_grace_min', errors, 0),
        reviveBy: sc.revive_by === undefined ? null : typeof sc.revive_by === 'string' && /^[A-Z][A-Z0-9-]*$/u.test(sc.revive_by) && sc.revive_by !== organ.toUpperCase() ? sc.revive_by : (errors.push('subcoords.revive_by must be an upper-case address other than the organ'), null) };
    })(),
  };
  return errors.length ? { policy: null, errors } : { policy, errors };
}

let cached: { path: string; policy: StageJamPolicy | null } | null = null;
/** The shipped table for an organ (null = this organ declares none · a refused table = null with the reason on stderr once). */
export function loadStageJamPolicy(organ: string, path = STAGE_JAM_POLICY_PATH): StageJamPolicy | null {
  if (!cached || cached.path !== path) {
    let policy: StageJamPolicy | null = null;
    try {
      const r = parseStageJamPolicy(parseYaml(readFileSync(path, 'utf8')));
      if (!r.policy) process.stderr.write(`tc-stage-jam policy refused: ${r.errors.join(' · ')}\n`);
      policy = r.policy;
    } catch { policy = null; }
    cached = { path, policy };
  }
  return cached.policy && cached.policy.organ === organ ? cached.policy : null;
}

/** A condition's bound as a number (`target:<name>` → the phase target in force · null = no target). */
export function boundOf(c: StageCond, targets: StageTargets): number | null {
  if (typeof c.value === 'number') return c.value;
  const t = targets[c.value.slice('target:'.length)];
  return typeof t === 'number' && Number.isFinite(t) ? t : null;
}
/** true / false · null = unmeasured (the metric or its target is missing). */
export function condHolds(c: StageCond, facts: StageFacts, targets: StageTargets): boolean | null {
  const v = facts[c.metric]; const b = boundOf(c, targets);
  if (typeof v !== 'number' || !Number.isFinite(v) || b === null) return null;
  switch (c.op) { case '>=': return v >= b; case '<=': return v <= b; case '>': return v > b; default: return v < b; }
}
const allHold = (cs: readonly StageCond[], facts: StageFacts, targets: StageTargets): boolean | null => {
  let unknown = false;
  for (const c of cs) { const h = condHolds(c, facts, targets); if (h === false) return false; if (h === null) unknown = true; }
  return unknown ? null : true;
};
export const condLine = (c: StageCond, facts: StageFacts, targets: StageTargets): string =>
  `${c.metric} ${facts[c.metric] ?? '?'} ${c.op} ${boundOf(c, targets) ?? '?'}${typeof c.value === 'string' ? ` (${c.value})` : ''}`;

export interface StageJamJudgement {
  /** the first short stage (pipeline order) · null = every measured stage is fine */
  readonly stage: string | null;
  readonly cause: StageCause | null;
  /** the machine verify of the row: `<metric> <op> <number>` (target resolved now) */
  readonly verify: string | null;
  readonly evidence: readonly string[];
  /** stages that could not be judged (a short_when metric or target unmeasured) — never green, never prescribed on */
  readonly unmeasured: readonly string[];
}

/** Pure: facts ⊕ targets → the first short stage and its cause. */
export function judgeStageJam(p: StageJamPolicy, facts: StageFacts, targets: StageTargets): StageJamJudgement {
  const unmeasured: string[] = [];
  for (const s of p.stages) {
    const short = allHold(s.shortWhen, facts, targets);
    if (short === null) { unmeasured.push(s.id); continue; }
    if (!short) continue;
    // the first cause whose conditions all hold (an unmeasured condition does not match — the default row catches it)
    const cause = s.causes.find(c => allHold(c.when, facts, targets) === true) ?? s.causes[s.causes.length - 1]!;
    const bound = boundOf(cause.verify, targets);
    const evidence = [...s.shortWhen, ...cause.when].map(c => condLine(c, facts, targets));
    return { stage: s.id, cause, verify: bound === null ? null : `${cause.verify.metric} ${cause.verify.op} ${bound}`, evidence, unmeasured };
  }
  return { stage: null, cause: null, verify: null, evidence: [], unmeasured };
}

// ── head state (the writer's per-organ file beside its Rx ledger) ─────────────────────────────────────────────────────────
export interface StageJamState {
  /** stage → the head that has its row (cause · since · verify) — one Rx per head · cleared when the stage is no longer short */
  heads: Record<string, { cause: string; since: string; verify?: string | null }>;
  /** stage → a head the cap held back (no row yet) — re-checked every tick without a new attempt, written once the hour has room (r1 m3) */
  pending?: Record<string, { cause: string; since: string; verify: string | null }>;
  /** stage → new-head attempts (ISO) inside the last hour · drives the runaway stop */
  attempts: Record<string, string[]>;
  /** the hour key of the last runaway line (one line per hour) */
  runawayNotified?: string;
  /** wake lines whose post threw — retried next tick (the key dedupes · r1 should-2) */
  unsent?: { to: string; body: string; key: string }[];
}
export const emptyStageJamState = (): StageJamState => ({ heads: {}, pending: {}, attempts: {}, unsent: [] });
