/**
 * Condition triggers — a graph runs when a ledger/state predicate becomes true, not when a clock says so.
 *
 * Predicates are STRUCTURED (no regex on prose). Each evaluation returns { met, key, evidence }:
 *   met      — the predicate holds now
 *   key      — what the truth is about (the PR, the idle seats, the state digest, the hour …). The registry fires a
 *              condition trigger at most once per key (edge-triggered dedupe): a predicate that stays true with the
 *              same key never re-fires; a flapping predicate is held off by cooldown.
 *   evidence — the ledger line the run and its card cite.
 *
 * Kinds reuse the COND-WATCH outcomes from #40074 (`watch: 'pr-merged:N' | 'pregate-receipt:N' | 'cell-status:…' |
 * 'seat-idle:S' | 'file-exists:P' | 'mail-from:S'`) and add the minimum the migrated graphs and the release graph need.
 * Probes are injected (sims use fakes); defaults read gh · checklist · els · the filesystem · npm.
 *
 * TRIGGER-PRED-ABSENCE-MISMATCH (SCHEDULE-TIME-MAP 11-29 · one predicate retires many watchers):
 *   absent   — an expected occurrence (ledger row · file mtime · JSON timestamp · mail from a seat) did NOT appear within
 *              `within_min`, optionally only while a guard holds (`while:` a predicate, or `{quantity, at_least}`).
 *              key = source + silence start (the last occurrence, or `never`): one silence fires once.
 *   mismatch — two measurements of the same quantity differ beyond `tolerance` for `for` consecutive evaluations
 *              (the streak lives in the registry's per-trigger memo). key = pair + bucketed values: a new disagreement
 *              (or the same pair drifting into another bucket) is a new edge; an unchanged one never re-fires.
 *   An unreadable quantity is «unmeasured», never a disagreement (the streak resets).
 *
 * TRIGGER-ABSENT-BOUNDARY (the Prefect proactive-trigger window bugs · PrefectHQ/prefect#17685): `absent` rules, all
 * kept in the trigger's memo (`pred_memo`, persisted by the registry — a restart loses none of it):
 *   never      — a source never seen counts its silence from the first evaluation that watched it (`watchingSince`) and
 *                fires only after `grace_min` (default `within_min`): no fire on register or restart.
 *   boundary   — met when now − silence start ≥ within (inclusive); fire latency ≤ within + one registry tick.
 *   re-arm     — a new occurrence is a new silence start → a new key → fires again; the same silence fires once.
 *   unknown    — an unreadable source (probe error · unparsable JSON · a time without a zone) is NOT an absence: no fire;
 *                `unknown_alarm_after` (default 3) consecutive unknown evaluations raise one alarm card per episode.
 *   time       — ISO with Z or ±hh:mm, epoch ms, epoch seconds (< 1e11) normalise to epoch ms; a zone-less string is unknown.
 *   guard      — `while:` only gates firing; a guard that flickers false never resets the window (it counts from the last
 *                occurrence), so a silence that crossed the boundary while the guard was false fires on the first true tick.
 *   clock jump — an evaluator gap longer than the window (sleep/wake · registry down) or a clock that went back (NTP)
 *                restarts the window at that evaluation for older occurrences: time nobody watched is never «silence».
 */
import { ROOM_MESSAGE_TOPIC, triggerFolderSnapshot } from './trigger-events.js';
import { worldSweepProofAt } from '../resource-ledger/world-sweep-proof.js';
import { spawnSync as spawnGit } from 'node:child_process';
import { createHash } from 'node:crypto';
import { liveFacts, parseTimeExpr, resolveTime, type Facts } from './trigger-facts.js';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { burstPoolHosts as resBurstPoolHosts, READY_MAX_AGE_DAYS as RES_READY_MAX_AGE_DAYS, dueKey, dueLeases, releasePhase, resTickBucket, staleHosts } from '../res-graphs/burst.js';
import { boardVersion } from '../release-loop/board-version.js';

export type Predicate =
  | { kind: 'all' | 'any'; of: Predicate[] }
  | { kind: 'not'; of: Predicate }
  /** COND-WATCH outcome (#40074) in its own grammar, e.g. `pr-merged:40111`. */
  | { kind: 'watch'; watch: string }
  /** Wall-clock minute within the hour ≥ minute (retro «by :15»). */
  | { kind: 'minute-at-least'; minute: number }
  /** Absolute time reached (release cutAt). */
  | { kind: 'time-reached'; at: string }
  /** The file has not been modified since the start of the current hour/day (or does not exist). */
  | { kind: 'not-updated-since'; path: string; since: 'hour-start' | 'day-start' }
  /** A JSON file's field equals a value (rehearsal receipt verdict PASS for a sha). */
  | { kind: 'json-field'; path: string; field: string; equals: string | number | boolean }
  /** Checklist cells with this status number exactly `equals` (release: red = 0). */
  | { kind: 'cell-count'; status: 'green' | 'yellow' | 'red' | 'done'; equals: number }
  /**
   * A hand seat idle for ≥ idle_min with at least one open cell of `status` it owns (idle triage). IDLE-WITH-WORK-WAKE-ELS:
   * `readyFrom: fed-kpi` also counts an idle seat the federation KPI lists as idle-with-work (pane idle · `eln work next`
   * not empty since) — READY work it would pull · `exclude` = seats never targeted (OP's main tab · people). With either
   * field the key is per seat AND idle episode (`SEAT@since:cells`): a new idle episode or a new seat is a new edge.
   */
  | { kind: 'idle-with-open-cell'; status: 'yellow' | 'red'; idleMin: number; readyFrom?: 'fed-kpi'; exclude?: string[] }
  /** Material change of structured state since the last fire: always met; the key is the digest. */
  | { kind: 'folder-changed'; path: string; glob: string }
  | { kind: 'state-changed'; parts: Array<'landed-count' | 'idle-seats' | 'hands-up-count' | { file: string } | { federation_view: string }> }
  /** The registry publishes this version (npm dist-tag / GitHub release). */
  | { kind: 'version-published'; version: string }
  /** The installed runtime is at this version. */
  | { kind: 'installed-version'; equals: string }
  /**
   * Rocket-launch GO/NO-GO poll (RELEASE-ROCKET L-2/L-3): every voter's LATEST answer in the poll ledger (jsonl rows
   * {poll, voter, answer: GO|NO-GO, sha, evidence}) is GO, bound to the cut sha, with non-empty evidence.
   * No answer / no evidence / another sha ≠ GO. Any NO-GO → `blocked` (recovery edge + card, never an advance).
   */
  | { kind: 'poll-go'; ledger: string; poll: string; voters: string[]; sha: ShaRef }
  /**
   * OP-PULSE: a pulse is due — the phase changed (fire at once), the phase cadence elapsed since the last pulse, or a CEO
   * crown line carries urgency urgent/all-in. `rhythm` = the rhythm yaml (graphs/triggers/op-pulse.rhythm.yaml).
   */
  | { kind: 'pulse-due'; rhythm: string }
  /**
   * RES burst pool (src/res-graphs/burst.ts · RES-READY-POOL-RESERVATION): `ready-stale` = a burst host never verified or
   * verified > maxAgeDays ago (key = the stale set + day) · `lease-due` = a lease to activate or drain · `release-phase` =
   * always met, key = the reservation class (reserved@version | idle) so each phase transition fires once.
   */
  | { kind: 'res'; check: 'ready-stale' | 'lease-due' | 'service-due' | 'release-phase' | 'release-load-tick'; root: string; stateRoot: string; /** null = the registry's burst pool, read at each check */ hosts: string[] | null; maxAgeDays: number }
  /**
   * Compound-trigger atoms (SCHEDULER-TO-GRAPH-RUNNER · src/loops/trigger-facts.ts). Times are fact expressions
   * («release.cutAt - 2h»), so the key is the RESOLVED instant: one fire per release, never per tick.
   */
  | { kind: 'time'; after?: string; before?: string }
  /** A named fact (release.* · res.*) equals a value / is one of a set. Release facts key on the release version. */
  | { kind: 'fact'; fact: string; equals?: Scalar; in?: Scalar[] }
  /** A row in a jsonl event ledger whose fields match, at/after `since` (a time expression). Key = the first such row. */
  | { kind: 'event'; ledger: string; match: Record<string, Scalar>; since?: string; inputs?: string[]; namedFirst?: { inputs: string[]; min: number } }
  /** Deadline branch: met once `after` passes; key carries `then` so the graph routes to its timeout path once. */
  | { kind: 'timeout'; after: string; then: string }
  /** A — expected-missing: `source` showed nothing for `withinMin` (only while the guard holds, when given). */
  | { kind: 'absent'; name?: string; source: Occurrence; withinMin: number; graceMin: number; unknownAlarmAfter: number; while?: Predicate; whileAtLeast?: { quantity: Quantity; atLeast: number } }
  /** B — disagree: `a` and `b` differ beyond `tolerance` on `forEvals` consecutive evaluations. */
  | { kind: 'mismatch'; name?: string; a: Quantity; b: Quantity; tolerance: number; forEvals: number; bucket: number }
  /** C — forecast exhaustion: linear slope projects hitting `cap` inside `horizonMin`. */
  | { kind: 'forecast'; name?: string; series: Quantity; cap: number; horizonMin: number; maxGapMin: number }
  /**
   * HOST-SCHEDULE-INTERNAL — a state predicate over one quantity: the value is above / at-least / below / at-most `bound`
   * and has stayed so for `forMin` (0 = the moment it turns true). One episode = one key (the first true evaluation), so a
   * condition that persists fires once; it re-arms when the value goes back across the bound. «Repeat pattern» (the same
   * refusal N times in M minutes) is this over a `count` quantity with `within_min`.
   */
  | { kind: 'threshold'; name?: string; quantity: Quantity; op: 'above' | 'at-least' | 'below' | 'at-most'; bound: number; forMin: number }
  /**
   * E (TRIGGER-PRED-SLOPE-RELATE · 0.4.13): price/indicator slope threshold over a rolling window.
   * Fires once per crossing episode (`key = slope-window:<id>@<episodeStart>`) and re-arms once slope drops below threshold.
   */
  | {
      kind: 'slope';
      name?: string;
      series: Quantity;
      windowMin: number;
      direction: 'rising' | 'falling' | 'either';
      minSlopePerMin: number;
      unit: 'absolute' | 'pct';
      maxGapMin?: number;
    }
  /**
   * F (TRIGGER-PRED-SLOPE-RELATE · 0.4.13): relational edge shock propagation predicate.
   * Computes `propagatedImpact = sourceDelta * edge.weight * sign(edge.direction)` over a rolling window and fires once per shock episode.
   */
  | {
      kind: 'relate';
      name?: string;
      source: Quantity;
      target: Quantity;
      edge: {
        from: string;
        to: string;
        relation: string;
        weight: number;
        direction: 'same' | 'inverse';
      };
      sourceMinDelta: number;
      minImpact: number;
      windowMin: number;
      confirmTarget: boolean;
      /** Smallest target move (same sign as the impact) that confirms the shock reached the target; noise below it does not. */
      targetMinDelta?: number;
    }
  /** D — idle-capacity: load <= maxLoad AND queue >= minQueue for `forEvals` consecutive evaluations. */
  | { kind: 'idle-capacity'; name?: string; load: Quantity; maxLoad: number; queue: Quantity; minQueue: number; forEvals: number }
  /** E — slope: rate-of-change (units/min) or ratio change vs previous evaluation window crosses `threshold`. */
  | { kind: 'slope'; name?: string; series: Quantity; direction: 'up' | 'down' | 'abs'; threshold: number; maxGapMin: number; mode: 'rate' | 'ratio'; baselineFloor: number }
  /** F — relate-changed: declared policy/code sources changed digest -> notify dependent units once per digest. */
  | { kind: 'relate-changed'; name?: string; sources: Array<{ file: string } | { json: string; field: string }>; dependents: string[] }
  /** G — presence: owner/human activity state (`active` | `sleeping` | `away`) from structured occurrence + KST sleep window. */
  | { kind: 'presence'; name?: string; source: Occurrence; activeWithinMin: number; sleepHoursKst?: [number, number]; expect: 'active' | 'sleeping' | 'away' };
export type Scalar = string | number | boolean;

/** A path given literally, or read from a JSON file field (the gh mirror's `mirror` dir in mirror.json). */
export type PathRef = string | { path: string; field: string };

/** Where an expected occurrence shows up — each yields the instant of its latest occurrence, or null (never seen). */
export type Occurrence =
  /** The newest jsonl row whose fields match; its time is `atField` (ISO or epoch ms). */
  | { ledger: string; match: Record<string, Scalar>; atField: string }
  | { file: string }
  | { worldSweepProof: string }
  /** A timestamp field of a JSON file (ISO or epoch ms), e.g. the gh mirror's lastOkAt. */
  | { json: string; field: string }
  /** The newest mail from a seat (optionally of one kind). */
  | { mail: { from: string; kind?: string } }
  /** OUTCOME-CHECK-ONE: the newest `seen`-or-later receipt a seat left on any mail (it opened its inbox) — «P0 N분 seen 없음». */
  | { seen: { by: string } };

/** Built-in live quantities (probes below). */
export const quantityValues = ['landed-count', 'hands-up-count', 'installed-version', 'seats-with-pane'] as const;
export type QuantityValue = typeof quantityValues[number];

/** One measurement: a JSON field · a count of matching jsonl rows · a built-in probe · a git ref (local, or advertised by a remote). */
export type Quantity =
  | { json: string; field: string }
  /** Rows matching `match` (OUTCOME-CHECK-ONE: only those whose `at_field` time is inside the last `withinMin`, when given). */
  | { count: string; match: Record<string, Scalar>; withinMin?: number; atField?: string }
  | { value: QuantityValue }
  | { git: { dir: PathRef; ref: string; remote?: PathRef } };

/** A sha given literally, or read from a receipt JSON field (e.g. the cut receipt's `cutSha`). */
export type ShaRef = string | { path: string; field: string };

export interface ConditionProbes {
  now(): Date;
  /** BURST-POOL-FROM-REGISTRY seam — absent = the GUARDIAN registry's burst hosts (res-graphs/burst.ts burstPoolHosts) */
  burstPool?(): string[];
  /** COND-WATCH evidence line, or null while not met (reuses the #40074 probe semantics). */
  watch(watch: string, sinceIso: string): Promise<string | null>;
  mtimeMs(path: string): number | null;
  readJson(path: string): unknown;
  /** Lines of a ledger file ([] when missing). */
  readLines(path: string): string[];
  cells(): Promise<Array<{ id: string; status: string; owner?: string | null }>>;
  /** Seats whose every pane is idle, with the idle-since time when the journal knows it. */
  idleSeats(): Promise<Array<{ seat: string; sinceMs: number | null }>>;
  /** The idle seats of every registered host, and the hosts that did not answer. Absent = the seats of this host alone. */
  idleSeatsAllHosts?(): Promise<{ seats: Array<{ seat: string; sinceMs: number | null }>; unread: string[] }>;
  /** IDLE-WITH-WORK-WAKE-ELS — hands the federation KPI counts idle-with-work (fed-state facts · src/fed-state/kpi.ts). */
  /** `only`: the seats the caller needs an answer for. */
  idleWithWork?(only?: ReadonlySet<string>): Promise<Array<{ seat: string; sinceMs: number }>>;
  /** Commits on origin/main of the dev repo. Throws when it cannot be counted — never resolves 0 for «unmeasured». */
  landedCount(): Promise<number>;
  handsUpCount(): Promise<number>;
  publishedVersions(): Promise<string[]>;
  installedVersion(): Promise<string | null>;
  /** OP-PULSE due check (default: op-pulse-run.pulseDueNow over the live probes). */
  pulseDue?(rhythmPath: string): Promise<{ met: boolean; key: string; evidence: string }>;
  /** Named facts for time/fact atoms (default: trigger-facts.liveFacts over {stateRoot}/{seatState}). */
  facts?(): Facts;
  /** `absent` mail source: epoch ms of the newest TURN mail from `from` (of `kind`, when given — automatic-door rows skipped); null = none. */
  lastMailAt?(from: string, kind?: string): Promise<number | null>;
  /** `absent` seen source (OUTCOME-CHECK-ONE): epoch ms of the newest seen-or-later receipt `seat` left · null = none. Throws when unreadable. */
  lastSeenAt?(seat: string): Promise<number | null>;
  /** `seats-with-pane` quantity: seats holding at least one pane in els. Throws when els cannot be read. */
  seatsWithPane?(): Promise<number>;
  /** `git` quantity: the sha of `ref` in `dir`, or advertised by `remote` (ls-remote from `dir`); null = unreadable. */
  gitRev?(dir: string, ref: string, remote?: string): Promise<string | null>;
}

export interface PredicateResult {
  /** Keep the matched row with its edge so a later append cannot change the target. */
  eventInput?: { key: string; fields: Record<string, unknown>; id?: string; at?: string };
  /** The urgent request that waits behind the named one that was taken. */
  urgentBehind?: Record<string, unknown>;
  met: boolean; key: string; evidence: string;
  /** A positive NO-GO (not merely «not yet»): the registry cards the owner once per key and never fires. */
  blocked?: string;
  /** A source unreadable for too long (`absent` unknown streak): the registry cards the owner once per alarm key. */
  alarm?: { key: string; text: string };
  /** The predicate could not be measured (an `absent` source unknown) — `not` keeps it unknown instead of flipping it. */
  unknown?: boolean;
}

const sha = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 12);

function hourStart(now: Date): Date { const d = new Date(now); d.setMinutes(0, 0, 0); return d; }
function dayStart(now: Date): Date { const d = new Date(now); d.setHours(0, 0, 0, 0); return d; }

function field(value: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((at, part) => at && typeof at === 'object' ? (at as Record<string, unknown>)[part] : undefined, value);
}

function scalarMatch(raw: unknown, at: string): Record<string, Scalar> {
  if (raw === undefined) return {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Object.values(raw).every(v => ['string', 'number', 'boolean'].includes(typeof v)))
    throw new Error(`${at} must be an object of scalars`);
  return raw as Record<string, Scalar>;
}

function nonEmpty(value: unknown, at: string): string {
  if (typeof value !== 'string' || !value) throw new Error(`${at} must be a non-empty string`);
  return value;
}

function parsePathRef(raw: unknown, at: string): PathRef {
  if (typeof raw === 'string' && raw) return raw;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const r = raw as Record<string, unknown>;
    return { path: nonEmpty(r.path, `${at}.path`), field: nonEmpty(r.field, `${at}.field`) };
  }
  throw new Error(`${at} must be a path or {path, field}`);
}

/** `absent` source — exactly one of ledger · file · json · mail. */
export function parseOccurrence(raw: unknown, at: string): Occurrence {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${at} must be an object`);
  const o = raw as Record<string, unknown>;
  const keys = ['ledger', 'file', 'json', 'mail', 'seen', 'world_sweep_proof'].filter(k => o[k] !== undefined);
  if (keys.length !== 1) throw new Error(`${at} needs exactly one of ledger | file | json | mail | seen | world_sweep_proof`);
  if (o.seen !== undefined) {
    const v = o.seen as Record<string, unknown> | null;
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`${at}.seen must be {by}`);
    return { seen: { by: nonEmpty(v.by, `${at}.seen.by`).toUpperCase() } };
  }
  if (o.ledger !== undefined) return { ledger: nonEmpty(o.ledger, `${at}.ledger`), match: scalarMatch(o.match, `${at}.match`), atField: o.at_field === undefined ? 'at' : nonEmpty(o.at_field, `${at}.at_field`) };
  if (o.world_sweep_proof !== undefined) return { worldSweepProof: nonEmpty(o.world_sweep_proof, `${at}.world_sweep_proof`) };
  if (o.file !== undefined) return { file: nonEmpty(o.file, `${at}.file`) };
  if (o.json !== undefined) return { json: nonEmpty(o.json, `${at}.json`), field: nonEmpty(o.field, `${at}.field`) };
  const m = o.mail as Record<string, unknown> | null;
  if (!m || typeof m !== 'object' || Array.isArray(m)) throw new Error(`${at}.mail must be {from, kind?}`);
  return { mail: { from: nonEmpty(m.from, `${at}.mail.from`).toUpperCase(), ...(m.kind !== undefined ? { kind: nonEmpty(m.kind, `${at}.mail.kind`) } : {}) } };
}

/** `mismatch` side / `absent` guard quantity — exactly one of json · count · value · git. */
export function parseQuantity(raw: unknown, at: string): Quantity {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${at} must be an object`);
  const q = raw as Record<string, unknown>;
  const keys = ['json', 'count', 'value', 'git'].filter(k => q[k] !== undefined);
  if (keys.length !== 1) throw new Error(`${at} needs exactly one of json | count | value | git`);
  if (q.json !== undefined) return { json: nonEmpty(q.json, `${at}.json`), field: nonEmpty(q.field, `${at}.field`) };
  if (q.count !== undefined) {
    if (q.within_min !== undefined && !(typeof q.within_min === 'number' && Number.isInteger(q.within_min) && q.within_min >= 1)) throw new Error(`${at}.within_min must be an integer ≥ 1`);
    return { count: nonEmpty(q.count, `${at}.count`), match: scalarMatch(q.match, `${at}.match`),
      ...(q.within_min !== undefined ? { withinMin: q.within_min as number, atField: q.at_field === undefined ? 'at' : nonEmpty(q.at_field, `${at}.at_field`) } : {}) };
  }
  if (q.value !== undefined) {
    if (!(quantityValues as readonly unknown[]).includes(q.value)) throw new Error(`${at}.value must be ${quantityValues.join('|')}`);
    return { value: q.value as QuantityValue };
  }
  const g = q.git as Record<string, unknown> | null;
  if (!g || typeof g !== 'object' || Array.isArray(g)) throw new Error(`${at}.git must be {dir, ref, remote?}`);
  return { git: { dir: parsePathRef(g.dir, `${at}.git.dir`), ref: nonEmpty(g.ref, `${at}.git.ref`), ...(g.remote !== undefined ? { remote: parsePathRef(g.remote, `${at}.git.remote`) } : {}) } };
}

/** Validate a predicate from YAML; throws with the offending path so a bad declaration is refused at register time. */
export function parsePredicate(raw: unknown, at = 'condition'): Predicate {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${at}: predicate must be an object`);
  const p = raw as Record<string, unknown>;
  const str = (k: string) => { if (typeof p[k] !== 'string' || !(p[k] as string)) throw new Error(`${at}.${k} must be a non-empty string`); return p[k] as string; };
  const int = (k: string) => { if (typeof p[k] !== 'number' || !Number.isInteger(p[k]) || (p[k] as number) < 0) throw new Error(`${at}.${k} must be a non-negative integer`); return p[k] as number; };
  switch (p.kind) {
    case 'all': case 'any': {
      if (!Array.isArray(p.of) || !p.of.length) throw new Error(`${at}.of must be a non-empty list`);
      return { kind: p.kind, of: p.of.map((x, i) => parsePredicate(x, `${at}.of[${i}]`)) };
    }
    case 'not': return { kind: 'not', of: parsePredicate(p.of, `${at}.of`) };
    case 'watch': return { kind: 'watch', watch: str('watch') };
    case 'minute-at-least': { const minute = int('minute'); if (minute > 59) throw new Error(`${at}.minute must be 0–59`); return { kind: 'minute-at-least', minute }; }
    case 'time-reached': { const value = str('at'); if (Number.isNaN(Date.parse(value))) throw new Error(`${at}.at must be an ISO time`); return { kind: 'time-reached', at: value }; }
    case 'not-updated-since': {
      if (p.since !== 'hour-start' && p.since !== 'day-start') throw new Error(`${at}.since must be hour-start|day-start`);
      return { kind: 'not-updated-since', path: str('path'), since: p.since };
    }
    case 'json-field': {
      if (!['string', 'number', 'boolean'].includes(typeof p.equals)) throw new Error(`${at}.equals must be a scalar`);
      return { kind: 'json-field', path: str('path'), field: str('field'), equals: p.equals as string | number | boolean };
    }
    case 'cell-count': {
      if (!['green', 'yellow', 'red', 'done'].includes(String(p.status))) throw new Error(`${at}.status must be green|yellow|red|done`);
      return { kind: 'cell-count', status: p.status as 'red', equals: int('equals') };
    }
    case 'idle-with-open-cell': {
      if (p.status !== 'yellow' && p.status !== 'red') throw new Error(`${at}.status must be yellow|red`);
      if (p.ready_from !== undefined && p.ready_from !== 'fed-kpi') throw new Error(`${at}.ready_from must be fed-kpi`);
      if (p.exclude !== undefined && (!Array.isArray(p.exclude) || !p.exclude.every(x => typeof x === 'string' && x.trim()))) throw new Error(`${at}.exclude must be a list of seats`);
      return { kind: 'idle-with-open-cell', status: p.status, idleMin: p.idle_min === undefined ? 0 : int('idle_min'),
        ...(p.ready_from === 'fed-kpi' ? { readyFrom: 'fed-kpi' as const } : {}),
        ...(Array.isArray(p.exclude) ? { exclude: (p.exclude as string[]).map(x => x.trim().toUpperCase()) } : {}) };
    }
    case 'folder-changed': return { kind: 'folder-changed', path: str('path'), glob: str('glob') };
    case 'state-changed': {
      if (!Array.isArray(p.parts) || !p.parts.length) throw new Error(`${at}.parts must be a non-empty list`);
      const parts = p.parts.map((part, i) => {
        if (part === 'landed-count' || part === 'idle-seats' || part === 'hands-up-count') return part;
        if (part && typeof part === 'object' && typeof (part as { file?: unknown }).file === 'string') return { file: (part as { file: string }).file };
        if (part?.federation_view === 'hand-triage.yaml#period_min') return { federation_view: part.federation_view as string };
        throw new Error(`${at}.parts[${i}] must be landed-count|idle-seats|hands-up-count|{file}`);
      });
      return { kind: 'state-changed', parts };
    }
    case 'version-published': return { kind: 'version-published', version: str('version') };
    case 'installed-version': return { kind: 'installed-version', equals: str('equals') };
    case 'poll-go': {
      if (!Array.isArray(p.voters) || !p.voters.length || !p.voters.every(v => typeof v === 'string' && v)) throw new Error(`${at}.voters must be a non-empty list of seats`);
      const sha = p.sha;
      const shaRef: ShaRef = typeof sha === 'string' && sha ? sha
        : sha && typeof sha === 'object' && typeof (sha as { path?: unknown }).path === 'string' && typeof (sha as { field?: unknown }).field === 'string'
          ? { path: (sha as { path: string }).path, field: (sha as { field: string }).field }
          : (() => { throw new Error(`${at}.sha must be a sha or {path, field}`); })();
      return { kind: 'poll-go', ledger: str('ledger'), poll: str('poll'), voters: (p.voters as string[]).map(v => v.toUpperCase()), sha: shaRef };
    }
    case 'pulse-due': return { kind: 'pulse-due', rhythm: str('rhythm') };
    case 'res': {
      const check = str('check');
      if (!['ready-stale', 'lease-due', 'service-due', 'release-phase', 'release-load-tick'].includes(check)) throw new Error(`${at}.check must be ready-stale|lease-due|service-due|release-phase|release-load-tick`);
      const hosts = p.hosts === undefined ? null : Array.isArray(p.hosts) && p.hosts.every(h => typeof h === 'string') ? p.hosts as string[]
        : (() => { throw new Error(`${at}.hosts must be a list of hosts`); })();
      return { kind: 'res', check: check as 'ready-stale', root: typeof p.root === 'string' ? p.root : '{seatState}/RES/graph-state',
        stateRoot: typeof p.state_root === 'string' ? p.state_root : '{stateRoot}', hosts, maxAgeDays: p.max_age_days === undefined ? RES_READY_MAX_AGE_DAYS : int('max_age_days') };
    }
    case 'time': {
      if (p.after === undefined && p.before === undefined) throw new Error(`${at}: time needs after and/or before`);
      for (const k of ['after', 'before'] as const) if (p[k] !== undefined) parseTimeExpr(str(k));
      return { kind: 'time', ...(p.after !== undefined ? { after: p.after as string } : {}), ...(p.before !== undefined ? { before: p.before as string } : {}) };
    }
    case 'fact': {
      const scalar = (v: unknown) => ['string', 'number', 'boolean'].includes(typeof v);
      if (p.equals === undefined && p.in === undefined) throw new Error(`${at}: fact needs equals or in`);
      if (p.equals !== undefined && !scalar(p.equals)) throw new Error(`${at}.equals must be a scalar`);
      if (p.in !== undefined && !(Array.isArray(p.in) && p.in.length && p.in.every(scalar))) throw new Error(`${at}.in must be a non-empty scalar list`);
      return { kind: 'fact', fact: str('fact'), ...(p.equals !== undefined ? { equals: p.equals as Scalar } : {}), ...(p.in !== undefined ? { in: p.in as Scalar[] } : {}) };
    }
    case 'event': {
      if (!p.match || typeof p.match !== 'object' || Array.isArray(p.match)) throw new Error(`${at}.match must be an object`);
      if (p.since !== undefined) parseTimeExpr(str('since'));
      if (p.inputs !== undefined && (!Array.isArray(p.inputs) || !p.inputs.every(k => typeof k === 'string' && /^[a-z][a-z0-9_]*$/u.test(k))))
        throw new Error(`${at}.inputs must be a list of field names`);
      const named = p.named_first as { inputs?: unknown; min?: unknown } | undefined;
      if (named !== undefined && (!Array.isArray(named?.inputs) || !named.inputs.length || !named.inputs.every(k => (p.inputs as unknown[] | undefined)?.includes(k)) || typeof named?.min !== 'number' || !(named.min > 0)))
        throw new Error(`${at}.named_first needs a list of declared inputs and a number of minutes`);
      return { kind: 'event', ledger: str('ledger'), match: p.match as Record<string, Scalar>,
        ...(p.inputs ? { inputs: p.inputs as string[] } : {}), ...(named ? { namedFirst: { inputs: named.inputs as string[], min: named.min as number } } : {}), ...(p.since !== undefined ? { since: p.since as string } : {}) };
    }
    case 'timeout': parseTimeExpr(str('after')); return { kind: 'timeout', after: str('after'), then: str('then') };
    case 'absent':
    case 'expected-missing': {
      const withinMin = int('within_min');
      if (withinMin < 1) throw new Error(`${at}.within_min must be ≥ 1`);
      const source = parseOccurrence(p.source, `${at}.source`);
      const graceMin = p.grace_min === undefined ? withinMin : int('grace_min');
      const unknownAlarmAfter = p.unknown_alarm_after === undefined ? 3 : int('unknown_alarm_after');
      if (unknownAlarmAfter < 1) throw new Error(`${at}.unknown_alarm_after must be ≥ 1`);
      const name = { ...(p.name === undefined ? {} : { name: str('name') }), graceMin, unknownAlarmAfter };
      if (p.while === undefined) return { kind: 'absent', source, withinMin, ...name };
      const w = p.while as Record<string, unknown> | null;
      if (w && typeof w === 'object' && !Array.isArray(w) && 'quantity' in w) {
        if (typeof w.at_least !== 'number' || !Number.isFinite(w.at_least)) throw new Error(`${at}.while.at_least must be a number`);
        return { kind: 'absent', source, withinMin, ...name, whileAtLeast: { quantity: parseQuantity(w.quantity, `${at}.while.quantity`), atLeast: w.at_least } };
      }
      return { kind: 'absent', source, withinMin, ...name, while: parsePredicate(p.while, `${at}.while`) };
    }
    case 'forecast': {
      const number = (key: string, positive: boolean) => {
        const v = p[key];
        if (typeof v !== 'number' || !Number.isFinite(v) || (positive && v <= 0)) throw new Error(`${at}.${key} must be ${positive ? 'positive and finite' : 'finite'}`);
        return v;
      };
      return { kind: 'forecast', ...(p.name === undefined ? {} : { name: str('name') }), series: parseQuantity(p.series, `${at}.series`),
        cap: number('cap', false), horizonMin: number('horizon_min', true), maxGapMin: p.max_gap_min === undefined ? 30 : number('max_gap_min', true) };
    }
    case 'threshold': {
      const ops = (['above', 'at_least', 'below', 'at_most'] as const).filter(k => p[k] !== undefined);
      if (ops.length !== 1) throw new Error(`${at} needs exactly one of above | at_least | below | at_most`);
      const bound = p[ops[0]!];
      if (typeof bound !== 'number' || !Number.isFinite(bound)) throw new Error(`${at}.${ops[0]} must be a finite number`);
      const forMin = p.for_min === undefined ? 0 : p.for_min;
      if (typeof forMin !== 'number' || !Number.isFinite(forMin) || forMin < 0) throw new Error(`${at}.for_min must be a number ≥ 0`);
      return { kind: 'threshold', ...(p.name === undefined ? {} : { name: str('name') }), quantity: parseQuantity(p.quantity, `${at}.quantity`),
        op: ops[0]!.replace('_', '-') as 'above', bound, forMin };
    }
    case 'mismatch':
    case 'disagree': {
      const num = (k: string, dflt: number, min: number, integer: boolean) => {
        if (p[k] === undefined) return dflt;
        const v = p[k];
        if (typeof v !== 'number' || !Number.isFinite(v) || v < min || (integer && !Number.isInteger(v))) throw new Error(`${at}.${k} must be ${integer ? 'an integer' : 'a number'} ≥ ${min}`);
        return v;
      };
      const bucket = num('bucket', 1, 0, false);
      if (bucket <= 0) throw new Error(`${at}.bucket must be > 0`);
      return { kind: 'mismatch', ...(p.name === undefined ? {} : { name: str('name') }), a: parseQuantity(p.a, `${at}.a`), b: parseQuantity(p.b, `${at}.b`),
        tolerance: num('tolerance', 0, 0, false), forEvals: num('for', 1, 1, true), bucket };
    }
    case 'idle-capacity': {
      const num = (k: string, min: number, integer: boolean, dflt?: number) => {
        const raw = p[k] === undefined ? dflt : p[k];
        if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < min || (integer && !Number.isInteger(raw))) {
          throw new Error(`${at}.${k} must be ${integer ? 'an integer' : 'a number'} ≥ ${min}`);
        }
        return raw;
      };
      return {
        kind: 'idle-capacity',
        ...(p.name === undefined ? {} : { name: str('name') }),
        load: parseQuantity(p.load, `${at}.load`),
        maxLoad: num('max_load', 0, false),
        queue: parseQuantity(p.queue, `${at}.queue`),
        minQueue: num('min_queue', 1, false),
        forEvals: num('for', 1, true, 1),
      };
    }
    case 'slope': {
      if (p.window_min !== undefined || p.min_slope_per_min !== undefined) {
        if (p.threshold !== undefined || p.mode !== undefined || p.baseline_floor !== undefined) {
          throw new Error(`${at} cannot combine rolling-window and previous-evaluation slope fields`);
        }
        const posNum = (k: string) => {
          const v = p[k];
          if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) throw new Error(`${at}.${k} must be positive and finite`);
          return v;
        };
        const direction = p.direction === undefined ? 'either' : p.direction;
        if (direction !== 'rising' && direction !== 'falling' && direction !== 'either') {
          throw new Error(`${at}.direction must be rising|falling|either`);
        }
        const unit = p.unit === undefined ? 'absolute' : p.unit;
        if (unit !== 'absolute' && unit !== 'pct') throw new Error(`${at}.unit must be absolute|pct`);
        return {
          kind: 'slope',
          ...(p.name === undefined ? {} : { name: str('name') }),
          series: parseQuantity(p.series, `${at}.series`),
          windowMin: posNum('window_min'),
          direction,
          minSlopePerMin: posNum('min_slope_per_min'),
          unit,
          ...(p.max_gap_min === undefined ? {} : { maxGapMin: posNum('max_gap_min') }),
        };
      }
      const dir = p.direction === undefined ? 'up' : p.direction;
      if (dir !== 'up' && dir !== 'down' && dir !== 'abs') throw new Error(`${at}.direction must be up | down | abs`);
      const mode = p.mode === undefined ? 'rate' : p.mode;
      if (mode !== 'rate' && mode !== 'ratio') throw new Error(`${at}.mode must be rate | ratio`);
      const pos = (k: string, dflt?: number) => {
        const raw = p[k] === undefined ? dflt : p[k];
        if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) throw new Error(`${at}.${k} must be positive and finite`);
        return raw;
      };
      return {
        kind: 'slope',
        ...(p.name === undefined ? {} : { name: str('name') }),
        series: parseQuantity(p.series, `${at}.series`),
        direction: dir,
        threshold: pos('threshold'),
        maxGapMin: pos('max_gap_min', 30), // 출처: 내부 문서 `GRAPH-SCHEDULER` (default evaluation gap cap)
        mode,
        baselineFloor: pos('baseline_floor', 1),
      };
    }
    case 'relate': {
      const posNum = (k: string) => {
        const v = p[k];
        if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) throw new Error(`${at}.${k} must be positive and finite`);
        return v;
      };
      const rawEdge = p.edge as Record<string, unknown> | null;
      if (!rawEdge || typeof rawEdge !== 'object' || Array.isArray(rawEdge)) throw new Error(`${at}.edge must be an object`);
      const edgeStr = (k: string) => {
        if (typeof rawEdge[k] !== 'string' || !(rawEdge[k] as string).trim()) throw new Error(`${at}.edge.${k} must be a non-empty string`);
        return (rawEdge[k] as string).trim();
      };
      const weight = rawEdge.weight;
      if (typeof weight !== 'number' || !Number.isFinite(weight) || weight <= 0) throw new Error(`${at}.edge.weight must be positive and finite`);
      const direction = rawEdge.direction === undefined ? 'same' : rawEdge.direction;
      if (direction !== 'same' && direction !== 'inverse') throw new Error(`${at}.edge.direction must be same|inverse`);
      if (p.confirm_target !== undefined && typeof p.confirm_target !== 'boolean') throw new Error(`${at}.confirm_target must be a boolean`);
      if (p.target_min_delta !== undefined && p.confirm_target !== true) throw new Error(`${at}.target_min_delta requires confirm_target: true`);
      return {
        kind: 'relate',
        ...(p.name === undefined ? {} : { name: str('name') }),
        source: parseQuantity(p.source, `${at}.source`),
        target: parseQuantity(p.target, `${at}.target`),
        edge: { from: edgeStr('from'), to: edgeStr('to'), relation: edgeStr('relation'), weight, direction },
        sourceMinDelta: posNum('source_min_delta'),
        minImpact: posNum('min_impact'),
        windowMin: posNum('window_min'),
        confirmTarget: p.confirm_target === true,
        ...(p.target_min_delta === undefined ? {} : { targetMinDelta: posNum('target_min_delta') }),
      };
    }
    case 'relate-changed': {
      if (!Array.isArray(p.sources) || !p.sources.length) throw new Error(`${at}.sources must be a non-empty list`);
      const sources: Array<{ file: string } | { json: string; field: string }> = [];
      for (let i = 0; i < p.sources.length; i += 1) {
        const item = p.sources[i] as Record<string, unknown> | null;
        if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(`${at}.sources[${i}] must be an object`);
        if (typeof item.file === 'string' && item.file.trim()) {
          sources.push({ file: item.file.trim() });
        } else if (typeof item.json === 'string' && item.json.trim() && typeof item.field === 'string' && item.field.trim()) {
          sources.push({ json: item.json.trim(), field: item.field.trim() });
        } else {
          throw new Error(`${at}.sources[${i}] must specify { file } or { json, field }`);
        }
      }
      if (!Array.isArray(p.dependents) || !p.dependents.length || p.dependents.some(d => typeof d !== 'string' || !d.trim())) {
        throw new Error(`${at}.dependents must be a non-empty string list`);
      }
      return {
        kind: 'relate-changed',
        ...(p.name === undefined ? {} : { name: str('name') }),
        sources,
        dependents: (p.dependents as string[]).map(d => d.trim()),
      };
    }
    case 'presence': {
      const expectState = p.expect;
      if (expectState !== 'active' && expectState !== 'sleeping' && expectState !== 'away') {
        throw new Error(`${at}.expect must be active | sleeping | away`);
      }
      const activeWithinMin = p.active_within_min === undefined ? 30 : int('active_within_min'); // 출처: 내부 문서 `GRAPH-SCHEDULER` (default presence window)
      if (activeWithinMin < 1) throw new Error(`${at}.active_within_min must be ≥ 1`);
      let sleepHoursKst: [number, number] | undefined;
      if (p.sleep_hours_kst !== undefined) {
        if (
          !Array.isArray(p.sleep_hours_kst)
          || p.sleep_hours_kst.length !== 2
          || !p.sleep_hours_kst.every(h => typeof h === 'number' && Number.isInteger(h) && h >= 0 && h <= 23) // 출처: 내부 문서 `GRAPH-SCHEDULER` (24-hour clock bounds)
          || p.sleep_hours_kst[0] === p.sleep_hours_kst[1]
        ) {
          throw new Error(`${at}.sleep_hours_kst must be [startHour, endHour] with distinct integers 0–23`);
        }
        sleepHoursKst = [p.sleep_hours_kst[0] as number, p.sleep_hours_kst[1] as number];
      }
      return {
        kind: 'presence',
        ...(p.name === undefined ? {} : { name: str('name') }),
        source: parseOccurrence(p.source, `${at}.source`),
        activeWithinMin,
        ...(sleepHoursKst ? { sleepHoursKst } : {}),
        expect: expectState,
      };
    }
    default: throw new Error(`${at}.kind ${String(p.kind)} is not a known predicate`);
  }
}

/**
 * The compound `when:` form (CEO 11-25 23:5x):
 *   when: { all: [ {time: {after: "release.cutAt - 2h"}}, {fact: release.rehearsal, in: [...]}, {event: {...}} ],
 *           any: [ ... ], timeout: { after: "release.publishAt + 2h", then: abort-restore } }
 * = (all ∧ any) ∨ timeout. Items: {time:{after,before}} · {fact, equals|in} · {event: "<fact name>", equals} (a named
 * state event is a fact) · {event: {ledger, match, since?}} · nested {all|any} · or any `kind:` predicate.
 */
export function parseWhen(raw: unknown, at = 'when'): Predicate {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${at} must be an object`);
  const w = raw as Record<string, unknown>;
  if ('kind' in w) return parsePredicate(w, at);
  if ('time' in w) return parsePredicate({ kind: 'time', ...(w.time as object) }, at);
  if ('fact' in w) return parsePredicate({ ...w, kind: 'fact' }, at);
  if ('event' in w) {
    if (typeof w.event === 'string') return parsePredicate({ kind: 'fact', fact: w.event, equals: w.equals, in: w.in }, at);
    return parsePredicate({ kind: 'event', ...(w.event as object) }, at);
  }
  const parts: Predicate[] = [];
  for (const k of ['all', 'any'] as const) {
    if (w[k] === undefined) continue;
    if (!Array.isArray(w[k]) || !(w[k] as unknown[]).length) throw new Error(`${at}.${k} must be a non-empty list`);
    parts.push({ kind: k, of: (w[k] as unknown[]).map((x, i) => parseWhen(x, `${at}.${k}[${i}]`)) });
  }
  if (!parts.length) throw new Error(`${at} needs all | any | time | fact | event`);
  const main: Predicate = parts.length === 1 ? parts[0]! : { kind: 'all', of: parts };
  if (w.timeout === undefined) return main;
  const t = w.timeout as Record<string, unknown>;
  return { kind: 'any', of: [main, parsePredicate({ kind: 'timeout', after: t?.after, then: t?.then }, `${at}.timeout`)] };
}

type Expand = (s: string) => string;
type Measured = number | string | null;

const matches = (row: Record<string, unknown>, match: Record<string, Scalar>) => Object.entries(match).every(([k, v]) => field(row, k) === v);
const matchId = (match: Record<string, Scalar>) => Object.keys(match).length ? `{${Object.entries(match).map(([k, v]) => `${k}=${String(v)}`).join(',')}}` : '';
/**
 * A timestamp normalised to epoch ms: ISO text WITH a zone (Z · ±hh:mm) · epoch ms · epoch seconds (< 1e11 — 1973 in ms).
 * A zone-less string means a different instant on every host's timezone, so it is «no time» (null), like garbage.
 */
export function instant(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value < 1e11 ? value * 1000 : value;
  if (typeof value === 'string' && /(?:Z|[+-]\d\d:?\d\d)$/u.test(value.trim())) { const t = Date.parse(value.trim()); return Number.isNaN(t) ? null : t; }
  return null;
}
const pathRefId = (ref: PathRef, expand: Expand) => typeof ref === 'string' ? expand(ref) : `${expand(ref.path)}#${ref.field}`;

export function occurrenceId(o: Occurrence, expand: Expand): string {
  if ('ledger' in o) return `ledger:${expand(o.ledger)}${matchId(o.match)}`;
  if ('worldSweepProof' in o) return `world-sweep-proof:${expand(o.worldSweepProof)}`;
  if ('file' in o) return `file:${expand(o.file)}`;
  if ('json' in o) return `json:${expand(o.json)}#${o.field}`;
  if ('seen' in o) return `seen:${o.seen.by}`;
  return `mail:${o.mail.from}${o.mail.kind ? `/${o.mail.kind}` : ''}`;
}

export function quantityId(q: Quantity, expand: Expand): string {
  if ('json' in q) return `json:${expand(q.json)}#${q.field}`;
  if ('count' in q) return `count:${expand(q.count)}${matchId(q.match)}${q.withinMin ? `@${q.withinMin}m` : ''}`;
  if ('value' in q) return q.value;
  return `git:${pathRefId(q.git.remote ?? q.git.dir, expand)}@${q.git.ref}`;
}

/**
 * The newest occurrence: `{ at }` (epoch ms · null = never seen — a missing ledger/file/field is «never») or
 * `{ unknown }` when the source cannot be read (probe error · existing JSON that does not parse · a matching row or JSON
 * field whose time is present but has no zone / does not parse). Unknown is never an absence.
 */
export async function lastOccurrence(o: Occurrence, probes: ConditionProbes, expand: Expand): Promise<{ at: number | null } | { unknown: string }> {
  try {
    if ('ledger' in o) {
      const lines = probes.readLines(expand(o.ledger));
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        let row: Record<string, unknown>; try { row = JSON.parse(lines[i]!) as Record<string, unknown>; } catch { continue; }
        if (!row || typeof row !== 'object' || !matches(row, o.match)) continue;
        const raw = field(row, o.atField);
        if (raw === undefined || raw === null) continue; // an untimed row is not an occurrence
        const t = instant(raw);
        return t === null ? { unknown: `newest matching row has ${o.atField}=${JSON.stringify(raw)} (no zone / not a time)` } : { at: t };
      }
      return { at: null };
    }
    if ('worldSweepProof' in o) {
      const path = expand(o.worldSweepProof);
      const doc = probes.readJson(path);
      if (doc === undefined && probes.mtimeMs(path) === null) return { at: null };
      const at = worldSweepProofAt(doc);
      return at === null ? { unknown: `${path} has no valid host sweep result` } : { at };
    }
    if ('file' in o) return { at: probes.mtimeMs(expand(o.file)) };
    if ('json' in o) {
      const path = expand(o.json);
      const doc = probes.readJson(path);
      if (doc === undefined) return probes.mtimeMs(path) === null ? { at: null } : { unknown: `${path} exists but does not parse` };
      const raw = field(doc, o.field);
      if (raw === undefined || raw === null) return { at: null };
      const t = instant(raw);
      return t === null ? { unknown: `${o.field}=${JSON.stringify(raw)} (no zone / not a time)` } : { at: t };
    }
    if ('seen' in o) {
      if (!probes.lastSeenAt) throw new Error('absent seen source needs the lastSeenAt probe');
      return { at: await probes.lastSeenAt(o.seen.by) };
    }
    if (!probes.lastMailAt) throw new Error('absent mail source needs the lastMailAt probe');
    return { at: await probes.lastMailAt(o.mail.from, o.mail.kind) };
  } catch (error) {
    return { unknown: error instanceof Error ? error.message : String(error) };
  }
}

/** Per-trigger `absent` memory (pred_memo slot `absent:<id>`). Times are epoch ms of the evaluator clock. */
interface AbsentMemo { watchingSince?: number; lastEvalAt?: number; resumedAt?: number; unknownStreak?: number; unknownSince?: string }

function resolvePathRef(ref: PathRef, probes: ConditionProbes, expand: Expand): string | null {
  if (typeof ref === 'string') return expand(ref);
  const v = field(probes.readJson(expand(ref.path)), ref.field);
  return typeof v === 'string' && v ? expand(v) : null;
}

/** One measurement; null = unmeasured (missing file/field · unreadable ref). Probe errors propagate (condition-error). */
async function measure(q: Quantity, probes: ConditionProbes, expand: Expand): Promise<Measured> {
  if ('json' in q) {
    const v = field(probes.readJson(expand(q.json)), q.field);
    return typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' || typeof v === 'boolean' ? String(v) : null;
  }
  if ('count' in q) {
    let n = 0;
    const from = q.withinMin ? probes.now().getTime() - q.withinMin * 60_000 : null;
    for (const line of probes.readLines(expand(q.count))) {
      let row: Record<string, unknown>; try { row = JSON.parse(line) as Record<string, unknown>; } catch { continue; }
      if (!row || typeof row !== 'object' || !matches(row, q.match)) continue;
      if (from !== null) { const t = instant(field(row, q.atField ?? 'at')); if (t === null || t < from) continue; }
      n += 1;
    }
    return n;
  }
  if ('value' in q) {
    if (q.value === 'landed-count') return probes.landedCount();
    if (q.value === 'hands-up-count') return probes.handsUpCount();
    if (q.value === 'installed-version') return probes.installedVersion();
    if (!probes.seatsWithPane) throw new Error('seats-with-pane needs the seatsWithPane probe');
    return probes.seatsWithPane();
  }
  if (!probes.gitRev) throw new Error('git quantity needs the gitRev probe');
  const dir = resolvePathRef(q.git.dir, probes, expand);
  const remote = q.git.remote === undefined ? undefined : resolvePathRef(q.git.remote, probes, expand);
  if (dir === null || remote === null) return null;
  return probes.gitRev(dir, q.git.ref, remote);
}

const show = (v: Measured) => v === null ? 'unmeasured' : typeof v === 'string' && /^[0-9a-f]{40}$/u.test(v) ? v.slice(0, 12) : String(v);
const bucketOf = (v: number | string, bucket: number) => typeof v === 'number' ? String(Math.floor(v / bucket) * bucket) : show(v);
const minutes = (ms: number) => Math.floor(ms / 60_000);

/** Evaluate one predicate. `expand` resolves path templates ({seatState} …); `sinceIso` bounds watch outcomes.
 *  `memo` is the trigger's evaluation memory (the registry persists it per trigger) — `mismatch` keeps its streak there. */
/** One idle seat with work: its open cells (owned, of the predicate's status) and/or READY work from the fed KPI. */
export interface IdleWorkTarget { seat: string; sinceMs: number | null; idleMin: number | null; cells: string[]; ready: boolean }

export const targetLine = (t: IdleWorkTarget): string =>
  `${t.seat}(${t.cells.length ? t.cells.join('+') : 'work next'}${t.idleMin === null ? '' : ` · idle ${t.idleMin}m`})`;

/**
 * The seats `idle-with-open-cell` is about — shared by the predicate (the edge) and the idle-wake node (one wake per seat).
 * A seat counts only while its els panes are idle (a busy pane is never a target) for ≥ idle_min (idle-since unknown is
 * not «idle long enough»), and it owns an open cell of `status` or (readyFrom fed-kpi) the KPI lists it idle-with-work.
 */
export async function idleWorkTargets(pred: Extract<Predicate, { kind: 'idle-with-open-cell' }>, probes: ConditionProbes, nowMs: number, note?: { unread: string[] }): Promise<IdleWorkTarget[]> {
  const exclude = new Set(pred.exclude ?? []);
  // The hands sit on other hosts: asked of this host alone, no hand was ever idle (12-16 to 12-29, no wake).
  const all = probes.idleSeatsAllHosts ? await probes.idleSeatsAllHosts() : { seats: await probes.idleSeats(), unread: [] };
  note?.unread.push(...all.unread);
  const idle = new Map(all.seats
    .filter(s => pred.idleMin === 0 || (s.sinceMs !== null && nowMs - s.sinceMs >= pred.idleMin * 60_000))
    .map(s => [s.seat.toUpperCase(), s.sinceMs] as const)
    .filter(([seat]) => !exclude.has(seat)));
  // Only these can be a target. The questions below cost seconds a seat, so they are asked of these alone, and of nobody when there is none.
  if (!idle.size) return [];
  const cellsOf = new Map<string, string[]>();
  for (const c of (await probes.cells()).filter(c => c.status === pred.status && c.owner)) {
    const seat = String(c.owner).toUpperCase().split('/')[0]!;
    cellsOf.set(seat, [...(cellsOf.get(seat) ?? []), c.id]);
  }
  const ready = new Set<string>();
  if (pred.readyFrom === 'fed-kpi') {
    if (!probes.idleWithWork) throw new Error('ready_from fed-kpi needs the idleWithWork probe');
    for (const h of await probes.idleWithWork(new Set(idle.keys()))) ready.add(h.seat.toUpperCase());
  }
  const seats = [...new Set([...cellsOf.keys(), ...ready])].filter(s => idle.has(s)).sort();
  return seats.map(seat => {
    const sinceMs = idle.get(seat) ?? null;
    return { seat, sinceMs, idleMin: sinceMs === null ? null : Math.max(0, Math.floor((nowMs - sinceMs) / 60_000)), cells: [...(cellsOf.get(seat) ?? [])].sort(), ready: ready.has(seat) };
  });
}

export async function evaluatePredicate(pred: Predicate, probes: ConditionProbes, opts: { expand: (s: string) => string; sinceIso: string; facts?: Facts; memo?: Record<string, unknown> }): Promise<PredicateResult> {
  const now = probes.now();
  const facts = (): Facts => (opts.facts ??= probes.facts ? probes.facts() : liveFacts(opts.expand('{stateRoot}'), opts.expand('{seatState}'), now));
  switch (pred.kind) {
    case 'time': {
      const f = facts(); const bits: string[] = []; const keys: string[] = []; let met = true;
      for (const [k, cmp] of [['after', (t: number) => now.getTime() >= t], ['before', (t: number) => now.getTime() < t]] as const) {
        const expr = pred[k]; if (expr === undefined) continue;
        const at = resolveTime(expr, f);
        if (at === null) { met = false; keys.push(`${k}:unresolved`); bits.push(`${k} ${expr} unresolved (fact missing)`); continue; }
        const iso = new Date(at).toISOString(); const ok = cmp(at); met &&= ok;
        keys.push(`${k}@${iso}`); bits.push(`${k} ${expr} = ${iso} ${ok ? 'reached' : 'not yet'}`);
      }
      return { met, key: `time:${keys.join(',')}`, evidence: `time ${bits.join(' · ')} (now ${now.toISOString()})` };
    }
    case 'fact': {
      const f = facts(); const v = f[pred.fact];
      const met = v !== undefined && v !== null && (pred.equals !== undefined ? v === pred.equals : pred.in!.includes(v as Scalar));
      const scope = pred.fact.startsWith('rail.') && f['rail.edge'] ? `@${f['rail.edge']}` : pred.fact.startsWith('release.') ? `@${String(f['release.version'] ?? 'none')}` : '';
      const want = pred.equals !== undefined ? `=${String(pred.equals)}` : `∈{${pred.in!.join(',')}}`;
      return { met, key: `fact:${pred.fact}${want}${scope}`, evidence: `${pred.fact}=${JSON.stringify(v) ?? 'undefined'} (want ${want.slice(1)})` };
    }
    case 'event': {
      const ledger = opts.expand(pred.ledger);
      const since = pred.since === undefined ? null : resolveTime(pred.since, facts());
      if (pred.since !== undefined && since === null) return { met: false, key: `event:${ledger}@unresolved`, evidence: `event since ${pred.since} unresolved` };
      // Keep the latest matching row, ignoring redelivery of an older room message.
      const seen = new Set<string>();
      let latest: Record<string, unknown> | undefined;
      let latestLine = '';
      // RAIL-NAMED-REQUEST-FIRST: a request that names its servers and its commit was approved by somebody. 12-23 10:38: an automatic one came 11 s before it
      // and the build nobody had chosen went out. A request that names nothing waits behind it, for `min` minutes at most.
      let named: { row: Record<string, unknown>; line: string } | undefined, gaveWay = '';
      // A pending rail request for all hosts must not be narrowed by a later request.
      let allRail: { row: Record<string, unknown>; line: string } | undefined;
      // NEWEST-APPROVAL-INSTALLS: the newest answered approval is the only one. On 12-29 one of two days before, back after a failed run, hid a fresh answer for 19 minutes.
      let approved: { row: Record<string, unknown>; line: string } | undefined;
      // An urgent commit for all hosts goes before the ordinary ones: a run that took an older one would count as its answer. A named request stays first.
      let urgent: { row: Record<string, unknown>; line: string } | undefined;
      const names = (row: Record<string, unknown>) => !!pred.namedFirst?.inputs.every(k => row[k]);
      const lastFire = Date.parse(opts.sinceIso);
      for (const line of probes.readLines(ledger)) {
        let row: Record<string, unknown>;
        try { row = JSON.parse(line) as Record<string, unknown>; } catch { continue; }
        if (!row || !Object.entries(pred.match).every(([k, v]) => field(row, k) === v)) continue;
        // A rail drop consumes only this request, not other requests waiting behind it.
        if (pred.match.topic === 'rail.now' && typeof row.id === 'string' && Array.isArray(opts.memo?.railAnswered)
          && opts.memo.railAnswered.includes(row.id)) continue;
        const at = typeof row.at === 'string' ? Date.parse(row.at) : NaN;
        if (since !== null && !(at >= since)) continue;
        // A commit-only ask waits for the landing decision and its own event.
        if (pred.match.topic === 'rail.now' && row.expected_sha && !row.hosts) continue;
        // The raw event shares the rail door with named requests; leave an unnamed ask pending while the landing clock holds it.
        if (pred.match.topic === 'rail.now' && !row.hosts && !row.expected_sha && !row.urgent_sha) {
          const ask = (require('./rail-landing-policy.js') as typeof import('./rail-landing-policy.js')).landingPolicy(opts.expand('{stateRoot}')).ask_now;
          if (ask.actors.includes(String(row.actor)) && (facts()['rail.askSpacing'] || +now - at >= ask.valid_min * 60_000)) continue;
        }
        if (row.topic === ROOM_MESSAGE_TOPIC && typeof row.dedupeKey === 'string') {
          if (seen.has(row.dedupeKey)) continue;
          seen.add(row.dedupeKey);
        }
        if (pred.namedFirst) {
          if (pred.match.topic === 'rail.now' && typeof row.approved_sha === 'string') {
            const { approvalOver, decisions, rows } = require('./rail-landing.js') as typeof import('./rail-landing.js');
            const root = opts.expand('{stateRoot}');
            const done = probes.mtimeMs(opts.expand('{stateRoot}/ops-graphs/rail.done'));
            if (rows(decisions(root)).filter(r => r.pair?.endsWith('..' + row.approved_sha) && r.decision).at(-1)?.decision === 'superseded') continue;
            approved = undefined; // whatever became of this one, an approval before it is over
            // A successful graph can lack a rail row; a failed graph leaves this mark untouched.
            if ((at <= lastFire && done !== null && done >= at) || approvalOver(root, row)) continue;
            approved = { row, line };
            continue;
          } else if (at <= lastFire) continue;
          // The answer of an open question becomes an approval within a minute. A run before that is refused (12-29 15:26), and the approval starts its own.
          if (pred.match.topic === 'rail.now' && typeof row.urgent_sha === 'string'
            && (require('./rail-landing.js') as typeof import('./rail-landing.js')).answerNotWritten(opts.expand('{stateRoot}'), row.urgent_sha)) continue;
          if (row.urgent_sha && (!row.hosts || row.hosts === 'all')) urgent = { row, line };
          if (pred.match.topic === 'rail.now' && (!row.hosts || row.hosts === 'all')) allRail ??= { row, line };
          if (names(row)) {
            if (now.getTime() - at < pred.namedFirst.min * 60_000) named = { row, line };
            else gaveWay = ` · the approved request of ${String(row.at)} could not start for ${pred.namedFirst.min} min and gave way`;
          }
        }
        latest = row;
        latestLine = line;
      }
      if (named) { latest = named.row; latestLine = named.line; gaveWay = ''; }
      else if (urgent) { latest = urgent.row; latestLine = urgent.line; gaveWay = ''; }
      else if (approved) { latest = approved.row; latestLine = approved.line; gaveWay = ''; }
      else if (allRail) { latest = allRail.row; latestLine = allRail.line; }
      else if (latest && names(latest)) gaveWay = ''; // the old one is still the only request: it runs
      if (latest) {
        const evidence = latest.topic === ROOM_MESSAGE_TOPIC
          ? `${ROOM_MESSAGE_TOPIC} ${JSON.stringify({ roomId: latest.roomId, messageId: latest.messageId, agent: latest.mentionedAgent })}`
          : `event ${JSON.stringify(pred.match)} at ${String(latest.at ?? '?')}${gaveWay}`;
        const key = `event:${ledger}#${String(latest.id ?? latest.at ?? sha(latestLine))}`;
        const fields = Object.fromEntries((pred.inputs ?? []).map(name => [name, latest[name]]));
        return { met: true, key, evidence, ...(pred.inputs ? { eventInput: { key, fields, ...(typeof latest.id === 'string' ? { id: latest.id } : {}), ...(typeof latest.at === 'string' ? { at: latest.at } : {}) } } : {}), ...(urgent && latest !== urgent.row ? { urgentBehind: urgent.row } : {}) };
      }
      return { met: false, key: `event:${ledger}@none`, evidence: `event ${JSON.stringify(pred.match)} not in ${ledger}` };
    }
    case 'absent': {
      const id = pred.name ?? occurrenceId(pred.source, opts.expand);
      const nowMs = now.getTime(); const withinMs = pred.withinMin * 60_000;
      const memo = opts.memo ?? {}; const slot = `absent:${id}`;
      const st = (memo[slot] ?? {}) as AbsentMemo;
      const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v) ? v : null;
      // Evaluator gap (clock forward by more than a window: sleep/wake · registry down) or clock back (NTP): the window
      // restarts here for older occurrences. Bookkeeping happens before the guard so a held guard never looks like a gap.
      const lastEval = num(st.lastEvalAt);
      const jumped = lastEval !== null && (nowMs - lastEval > withinMs || nowMs < lastEval);
      const prevResumed = num(st.resumedAt);
      const watching = num(st.watchingSince);
      const next: AbsentMemo = { watchingSince: watching !== null && watching <= nowMs ? watching : nowMs, lastEvalAt: nowMs,
        ...(jumped ? { resumedAt: nowMs } : prevResumed !== null && prevResumed <= nowMs ? { resumedAt: prevResumed } : {}),
        ...(num(st.unknownStreak) ? { unknownStreak: num(st.unknownStreak)!, ...(typeof st.unknownSince === 'string' ? { unknownSince: st.unknownSince } : {}) } : {}) };
      memo[slot] = next;
      if (pred.while) {
        const guard = await evaluatePredicate(pred.while, probes, opts);
        if (guard.alarm) return { met: false, key: `absent:${id}@guard`, evidence: `absent ${id}: guard false — ${guard.evidence}`, alarm: guard.alarm };
        if (!guard.met) return { met: false, key: `absent:${id}@guard`, evidence: `absent ${id}: guard false — ${guard.evidence}` };
      }
      if (pred.whileAtLeast) {
        const v = await measure(pred.whileAtLeast.quantity, probes, opts.expand);
        const qid = quantityId(pred.whileAtLeast.quantity, opts.expand);
        if (typeof v !== 'number' || v < pred.whileAtLeast.atLeast)
          return { met: false, key: `absent:${id}@guard`, evidence: `absent ${id}: guard ${qid}=${show(v)} < ${pred.whileAtLeast.atLeast}` };
      }
      const occ = await lastOccurrence(pred.source, probes, opts.expand);
      if ('unknown' in occ) {
        const streak = (next.unknownStreak ?? 0) + 1; const since = next.unknownSince ?? now.toISOString();
        memo[slot] = { ...next, unknownStreak: streak, unknownSince: since };
        const alarm = streak === pred.unknownAlarmAfter
          ? { alarm: { key: `unknown:${id}@${since}`, text: `absent ${id}: source unreadable on ${streak} consecutive evaluations since ${since} — ${occ.unknown}` } } : {};
        return { met: false, unknown: true, key: `absent:${id}@unknown`, evidence: `absent ${id}: source unknown (${occ.unknown}) · ${streak} in a row — not an absence`, ...alarm };
      }
      memo[slot] = { watchingSince: next.watchingSince, lastEvalAt: nowMs, ...(next.resumedAt !== undefined ? { resumedAt: next.resumedAt } : {}) };
      // An occurrence «in the future» (the clock went back) is just seen: never an absence.
      const last = occ.at === null ? null : Math.min(occ.at, nowMs);
      const from = Math.max(last ?? next.watchingSince!, next.resumedAt ?? -Infinity);
      const met = nowMs - from >= (last === null ? pred.graceMin : pred.withinMin) * 60_000;
      const key = `absent:${id}@${last === null ? 'never' : new Date(occ.at!).toISOString()}`;
      const restarted = next.resumedAt !== undefined && next.resumedAt > (last ?? next.watchingSince!) ? ` · window restarted ${new Date(next.resumedAt).toISOString()} (evaluator gap)` : '';
      if (last === null) return { met, key, evidence: `absent ${id}: never seen (watching since ${new Date(next.watchingSince!).toISOString()} · grace ${pred.graceMin}m)${restarted}` };
      return { met, key, evidence: `absent ${id}: last ${new Date(occ.at!).toISOString()} (${minutes(nowMs - last)}m ago) · window ${pred.withinMin}m${restarted}` };
    }
    case 'forecast': {
      const id = pred.name ?? quantityId(pred.series, opts.expand);
      const slot = `forecast:${id}`; const memo = opts.memo ?? {};
      const prev = memo[slot] as { at?: number; value?: number; episode?: string } | undefined;
      const value = await measure(pred.series, probes, opts.expand);
      const t = now.getTime();
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        delete memo[slot];
        return { met: false, key: `${slot}@unmeasured`, evidence: `forecast ${id}: unmeasured` };
      }
      if (!prev || typeof prev.at !== 'number' || typeof prev.value !== 'number' || t <= prev.at || t - prev.at > pred.maxGapMin * 60_000) {
        memo[slot] = { at: t, value };
        return { met: false, key: `${slot}@baseline`, evidence: `forecast ${id}: baseline ${value}` };
      }
      const slope = (value - prev.value) / ((t - prev.at) / 60_000);
      const remaining = slope > 0 ? (pred.cap - value) / slope : Infinity;
      const met = value < pred.cap && slope > 0 && remaining <= pred.horizonMin;
      const episode = met ? prev.episode ?? now.toISOString() : undefined;
      memo[slot] = { at: t, value, ...(episode ? { episode } : {}) };
      return { met, key: `${slot}@${episode ?? 'clear'}`, evidence: `forecast ${id}: value=${value} cap=${pred.cap} slope=${slope}/min remaining=${Number.isFinite(remaining) ? remaining : 'unknown'}m horizon=${pred.horizonMin}m` };
    }
    case 'threshold': {
      const id = pred.name ?? quantityId(pred.quantity, opts.expand);
      const slot = `threshold:${id}`; const memo = opts.memo ?? {};
      const prev = (memo[slot] ?? {}) as { since?: unknown };
      const value = await measure(pred.quantity, probes, opts.expand);
      const want = `${pred.op} ${pred.bound}${pred.forMin ? ` for ${pred.forMin}m` : ''}`;
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        // Unmeasured is not «below the bound»: the episode is kept (a blip in the probe does not restart a long hold).
        return { met: false, unknown: true, key: `${slot}@unmeasured`, evidence: `threshold ${id}: unmeasured (want ${want})` };
      }
      const beyond = pred.op === 'above' ? value > pred.bound : pred.op === 'at-least' ? value >= pred.bound
        : pred.op === 'below' ? value < pred.bound : value <= pred.bound;
      if (!beyond) { delete memo[slot]; return { met: false, key: `${slot}@clear`, evidence: `threshold ${id}: ${value} (want ${want})` }; }
      const since = typeof prev.since === 'string' && Date.parse(prev.since) <= now.getTime() ? prev.since : now.toISOString();
      memo[slot] = { since };
      const heldMin = (now.getTime() - Date.parse(since)) / 60_000;
      return { met: heldMin >= pred.forMin, key: `${slot}@${since}`, evidence: `threshold ${id}: ${value} ${pred.op} ${pred.bound} since ${since} (${Math.floor(heldMin)}m · want ${pred.forMin}m)` };
    }
    case 'mismatch': {
      const id = pred.name ?? `${quantityId(pred.a, opts.expand)}~${quantityId(pred.b, opts.expand)}`;
      const a = await measure(pred.a, probes, opts.expand); const b = await measure(pred.b, probes, opts.expand);
      const memo = opts.memo ?? {}; const slot = `mismatch:${id}`;
      const prev = (memo[slot] ?? {}) as { streak?: unknown; since?: unknown };
      if (a === null || b === null) {
        memo[slot] = { streak: 0 };
        return { met: false, key: `mismatch:${id}@unmeasured`, evidence: `mismatch ${id}: a=${show(a)} b=${show(b)} — unmeasured, not a disagreement` };
      }
      const differ = typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) > pred.tolerance : String(a) !== String(b);
      const streak = differ ? (typeof prev.streak === 'number' && prev.streak > 0 ? prev.streak : 0) + 1 : 0;
      // The episode starts at the first disagreeing evaluation: a mismatch that recovers and comes back with the same
      // values is a new episode (a new key), while one that persists keeps its key until its values change bucket.
      const since = streak > 1 && typeof prev.since === 'string' ? prev.since : now.toISOString();
      memo[slot] = differ ? { streak, since } : { streak: 0 };
      return { met: differ && streak >= pred.forEvals, key: `mismatch:${id}:${bucketOf(a, pred.bucket)}|${bucketOf(b, pred.bucket)}@${differ ? since : 'agree'}`,
        evidence: `mismatch ${id}: a=${show(a)} b=${show(b)} (tolerance ${pred.tolerance}) · streak ${streak}/${pred.forEvals}` };
    }
    case 'idle-capacity': {
      const id = pred.name ?? `${quantityId(pred.load, opts.expand)}|${quantityId(pred.queue, opts.expand)}`;
      const loadVal = await measure(pred.load, probes, opts.expand);
      const queueVal = await measure(pred.queue, probes, opts.expand);
      const memo = opts.memo ?? {}; const slot = `idle-capacity:${id}`;
      const prev = (memo[slot] ?? {}) as { streak?: unknown; since?: unknown };
      if (typeof loadVal !== 'number' || typeof queueVal !== 'number') {
        memo[slot] = { streak: 0 };
        return { met: false, key: `${slot}@unmeasured`, evidence: `idle-capacity ${id}: load=${show(loadVal)} queue=${show(queueVal)} — unmeasured` };
      }
      const surplus = loadVal <= pred.maxLoad && queueVal >= pred.minQueue;
      const streak = surplus ? (typeof prev.streak === 'number' && prev.streak > 0 ? prev.streak : 0) + 1 : 0;
      const since = streak > 1 && typeof prev.since === 'string' ? prev.since : now.toISOString();
      memo[slot] = surplus ? { streak, since } : { streak: 0 };
      return {
        met: surplus && streak >= pred.forEvals,
        key: `${slot}@${surplus ? since : 'busy'}`,
        evidence: `idle-capacity ${id}: load=${loadVal}<=${pred.maxLoad} queue=${queueVal}>=${pred.minQueue} · streak ${streak}/${pred.forEvals}`,
      };
    }
    case 'slope': {
      if ('windowMin' in pred) {
        const id = pred.name ?? quantityId(pred.series, opts.expand);
        const slot = `slope-window:${id}`; const memo = opts.memo ?? {};
        const value = await measure(pred.series, probes, opts.expand);
        const t = now.getTime();
        if (typeof value !== 'number' || !Number.isFinite(value)) {
          return { met: false, unknown: true, key: `${slot}@unmeasured`, evidence: `slope ${id}: unmeasured` };
        }
        const prev = (memo[slot] ?? {}) as { samples?: Array<{ at: number; value: number }>; episode?: string };
        const priorSamples = Array.isArray(prev.samples) ? prev.samples : [];
        const last = priorSamples[priorSamples.length - 1];
        const windowMs = pred.windowMin * 60_000; // Source: 내부 문서 `CONDUCTOR` (minute-to-ms conversion)
        const gapExceeded = last !== undefined && (t <= last.at || (pred.maxGapMin !== undefined && t - last.at > pred.maxGapMin * 60_000)); // Source: 내부 문서 `CONDUCTOR` (minute-to-ms conversion)
        const retained = gapExceeded ? [] : priorSamples.filter((s) => t - s.at <= windowMs && s.at < t);
        const samples = [...retained, { at: t, value }];
        if (samples.length < 2) {
          memo[slot] = { samples };
          return { met: false, key: `${slot}@baseline`, evidence: `slope ${id}: baseline ${value}` };
        }
        const anchor = samples[0]!;
        const dtMin = (t - anchor.at) / 60_000; // Source: 내부 문서 `CONDUCTOR` (minute-to-ms conversion)
        if (dtMin <= 0 || (pred.unit === 'pct' && anchor.value === 0)) {
          memo[slot] = { samples };
          return { met: false, unknown: true, key: `${slot}@unmeasured`, evidence: `slope ${id}: invalid baseline for ${pred.unit}` };
        }
        const rawDelta = pred.unit === 'pct'
          ? ((value - anchor.value) / Math.abs(anchor.value)) * 100
          : (value - anchor.value);
        const slopePerMin = rawDelta / dtMin;
        const met = pred.direction === 'rising'
          ? slopePerMin >= pred.minSlopePerMin
          : pred.direction === 'falling'
            ? -slopePerMin >= pred.minSlopePerMin
            : Math.abs(slopePerMin) >= pred.minSlopePerMin;
        const episode = met ? prev.episode ?? now.toISOString() : undefined;
        memo[slot] = { samples, ...(episode ? { episode } : {}) };
        return {
          met,
          key: `${slot}@${episode ?? 'clear'}`,
          evidence: `slope ${id}: value=${value} anchor=${anchor.value} slope=${slopePerMin.toFixed(4)}/min (${pred.unit}, ${pred.direction} >= ${pred.minSlopePerMin})`,
        };
      }
      const id = pred.name ?? quantityId(pred.series, opts.expand);
      const slot = `slope:${id}`; const memo = opts.memo ?? {};
      const prev = memo[slot] as { at?: number; value?: number; episode?: string } | undefined;
      const value = await measure(pred.series, probes, opts.expand);
      const t = now.getTime();
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        delete memo[slot];
        return { met: false, key: `${slot}@unmeasured`, evidence: `slope ${id}: unmeasured` };
      }
      if (!prev || typeof prev.at !== 'number' || typeof prev.value !== 'number' || t <= prev.at || t - prev.at > pred.maxGapMin * 60_000) { // 출처: 내부 문서 `GRAPH-SCHEDULER` (minute to ms)
        memo[slot] = { at: t, value };
        return { met: false, key: `${slot}@baseline`, evidence: `slope ${id}: baseline ${value}` };
      }
      const dtMin = (t - prev.at) / 60_000; // 출처: 내부 문서 `GRAPH-SCHEDULER` (minute to ms)
      const delta = value - prev.value;
      const metric = pred.mode === 'rate' ? delta / dtMin : delta / Math.max(Math.abs(prev.value), pred.baselineFloor);
      const met = pred.direction === 'up' ? metric >= pred.threshold
        : pred.direction === 'down' ? -metric >= pred.threshold
          : Math.abs(metric) >= pred.threshold;
      const episode = met ? prev.episode ?? now.toISOString() : undefined;
      memo[slot] = { at: t, value, ...(episode ? { episode } : {}) };
      const unit = pred.mode === 'rate' ? '/min' : 'x';
      return {
        met,
        key: `${slot}@${episode ?? 'clear'}`,
        evidence: `slope ${id}: value=${value} prev=${prev.value} ${pred.mode}=${Number(metric.toFixed(4))}${unit} dir=${pred.direction} threshold=${pred.threshold}`,
      };
    }
    case 'relate': {
      const id = pred.name ?? `${pred.edge.from}->${pred.edge.to}:${pred.edge.relation}`;
      const slot = `relate:${id}`; const memo = opts.memo ?? {};
      const sourceVal = await measure(pred.source, probes, opts.expand);
      const targetVal = await measure(pred.target, probes, opts.expand);
      const t = now.getTime();
      if (typeof sourceVal !== 'number' || !Number.isFinite(sourceVal) || typeof targetVal !== 'number' || !Number.isFinite(targetVal)) {
        return { met: false, unknown: true, key: `${slot}@unmeasured`, evidence: `relate ${id}: unmeasured` };
      }
      const prev = (memo[slot] ?? {}) as { samples?: Array<{ at: number; source: number; target: number }>; episode?: string };
      const priorSamples = Array.isArray(prev.samples) ? prev.samples : [];
      const last = priorSamples[priorSamples.length - 1];
      const windowMs = pred.windowMin * 60_000; // Source: 내부 문서 `CONDUCTOR` (minute-to-ms conversion)
      const reset = last !== undefined && t <= last.at;
      const retained = reset ? [] : priorSamples.filter((s) => t - s.at <= windowMs && s.at < t);
      const samples = [...retained, { at: t, source: sourceVal, target: targetVal }];
      if (samples.length < 2) {
        memo[slot] = { samples };
        return { met: false, key: `${slot}@baseline`, evidence: `relate ${id}: baseline source=${sourceVal} target=${targetVal}` };
      }
      const anchor = samples[0]!;
      const sourceDelta = sourceVal - anchor.source;
      const targetDelta = targetVal - anchor.target;
      const sign = pred.edge.direction === 'inverse' ? -1 : 1;
      const propagatedImpact = sourceDelta * pred.edge.weight * sign;
      const targetConfirmed = !pred.confirmTarget || (propagatedImpact !== 0 && Math.sign(targetDelta) === Math.sign(propagatedImpact)
        && (pred.targetMinDelta === undefined || Math.abs(targetDelta) >= pred.targetMinDelta));
      const met = Math.abs(sourceDelta) >= pred.sourceMinDelta && Math.abs(propagatedImpact) >= pred.minImpact && targetConfirmed;
      const episode = met ? prev.episode ?? now.toISOString() : undefined;
      memo[slot] = { samples, ...(episode ? { episode } : {}) };
      return {
        met,
        key: `${slot}@${episode ?? 'clear'}`,
        evidence: `relate ${id} (${pred.edge.from}->${pred.edge.to} w=${pred.edge.weight} ${pred.edge.direction}): sourceDelta=${sourceDelta.toFixed(4)} impact=${propagatedImpact.toFixed(4)} targetDelta=${targetDelta.toFixed(4)}${pred.targetMinDelta === undefined ? '' : ` targetMin=${pred.targetMinDelta} confirmed=${targetConfirmed}`}`,
      };
    }
    case 'relate-changed': {
      const id = pred.name ?? pred.dependents.join(',');
      const slot = `relate-changed:${id}`; const memo = opts.memo ?? {};
      const prev = memo[slot] as { digest?: string; snapshot?: Record<string, string> } | undefined;
      const snapshot: Record<string, string> = {};
      for (const src of pred.sources) {
        if ('file' in src) {
          const p = opts.expand(src.file);
          const mtime = probes.mtimeMs(p);
          snapshot[`file:${p}`] = mtime === null ? 'missing' : String(mtime);
        } else {
          const p = opts.expand(src.json);
          const v = field(probes.readJson(p), src.field);
          snapshot[`json:${p}#${src.field}`] = v === undefined ? 'missing' : JSON.stringify(v);
        }
      }
      const digest = sha(JSON.stringify(snapshot));
      if (!prev?.digest) {
        memo[slot] = { digest, snapshot };
        return { met: false, key: `${slot}@baseline:${digest}`, evidence: `relate-changed ${id}: baseline ${digest} (dependents: ${pred.dependents.join(',')})` };
      }
      if (prev.digest === digest) {
        return { met: false, key: `${slot}@${digest}`, evidence: `relate-changed ${id}: unchanged ${digest}` };
      }
      const changed = Object.keys(snapshot).filter(k => snapshot[k] !== prev.snapshot?.[k]);
      memo[slot] = { digest, snapshot };
      return {
        met: true,
        key: `${slot}@${digest}`,
        evidence: `relate-changed ${id}: changed [${changed.join(', ')}] -> dependents [${pred.dependents.join(', ')}]`,
      };
    }
    case 'presence': {
      const id = pred.name ?? occurrenceId(pred.source, opts.expand);
      const slot = `presence:${id}`; const memo = opts.memo ?? {};
      const occ = await lastOccurrence(pred.source, probes, opts.expand);
      if ('unknown' in occ) {
        return { met: false, unknown: true, key: `${slot}@unknown`, evidence: `presence ${id}: source unknown (${occ.unknown})` };
      }
      const nowMs = now.getTime();
      const lastMs = occ.at === null ? null : Math.min(occ.at, nowMs);
      const active = lastMs !== null && nowMs - lastMs <= pred.activeWithinMin * 60_000; // 출처: 내부 문서 `GRAPH-SCHEDULER` (minute to ms)
      const kstHour = new Date(nowMs + 9 * 3_600_000).getUTCHours(); // 출처: 내부 문서 `GRAPH-SCHEDULER` (Asia/Seoul UTC+9)
      const inSleepWindow = (() => {
        if (!pred.sleepHoursKst) return false;
        const [startH, endH] = pred.sleepHoursKst;
        return startH < endH ? kstHour >= startH && kstHour < endH : kstHour >= startH || kstHour < endH;
      })();
      const state: 'active' | 'sleeping' | 'away' = active ? 'active' : inSleepWindow ? 'sleeping' : 'away';
      const prev = memo[slot] as { state?: string; since?: string } | undefined;
      const since = prev?.state === state && typeof prev.since === 'string' ? prev.since : now.toISOString();
      memo[slot] = { state, since };
      return {
        met: state === pred.expect,
        key: `${slot}:${state}@${since}`,
        evidence: `presence ${id}: state=${state} expect=${pred.expect} kstHour=${kstHour}${lastMs !== null ? ` last=${new Date(occ.at!).toISOString()}` : ' last=never'}`,
      };
    }
    case 'timeout': {
      const at = resolveTime(pred.after, facts());
      if (at === null) return { met: false, key: `timeout:${pred.then}@unresolved`, evidence: `timeout ${pred.after} unresolved` };
      const iso = new Date(at).toISOString(); const met = now.getTime() >= at;
      return { met, key: `timeout:${pred.then}@${iso}`, evidence: `timeout ${pred.after} = ${iso} ${met ? `passed → ${pred.then}` : 'not yet'}` };
    }
    case 'all': case 'any': {
      const parts = [];
      for (const p of pred.of) parts.push(await evaluatePredicate(p, probes, opts));
      const met = pred.kind === 'all' ? parts.every(x => x.met) : parts.some(x => x.met);
      const relevant = pred.kind === 'all' ? parts : parts.filter(x => x.met);
      const eventInput = relevant.find(x => x.eventInput)?.eventInput;
      const blocked = parts.map(x => x.blocked).filter((b): b is string => !!b);
      const alarm = parts.find(x => x.alarm)?.alarm;
      // An independently proven OR branch is sufficient; unknown siblings remain visible in evidence.
      // AND and an OR without a proven branch still fail closed on unreadable sources.
      const unknown = parts.some(x => x.unknown) && !(pred.kind === 'any' && met);
      return { met: met && !blocked.length && !unknown, key: relevant.map(x => x.key).join('&'), evidence: parts.map(x => `${x.unknown ? '?' : x.met ? '✓' : '✗'} ${x.evidence}`).join(' · '),
        ...(eventInput ? { eventInput } : {}), ...(blocked.length ? { blocked: blocked.join(' · ') } : {}), ...(unknown ? { unknown: true } : {}), ...(alarm ? { alarm } : {}) };
    }
    case 'not': {
      const inner = await evaluatePredicate(pred.of, probes, opts);
      // not(unknown) is still unknown — an unreadable inner absent never flips into «present».
      if (inner.unknown) return { met: false, unknown: true, key: `not(${inner.key})`, evidence: `not: ${inner.evidence}`, ...(inner.alarm ? { alarm: inner.alarm } : {}) };
      return { met: !inner.met, key: `not(${inner.key})`, evidence: `not: ${inner.evidence}`, ...(inner.alarm ? { alarm: inner.alarm } : {}) };
    }
    case 'watch': {
      const line = await probes.watch(pred.watch, opts.sinceIso);
      return { met: line !== null, key: pred.watch, evidence: line ?? `${pred.watch} not yet` };
    }
    case 'minute-at-least':
      return { met: now.getMinutes() >= pred.minute, key: `minute≥${pred.minute}@${hourStart(now).toISOString()}`, evidence: `minute ${now.getMinutes()} vs ${pred.minute}` };
    case 'time-reached':
      return { met: now.getTime() >= Date.parse(pred.at), key: `time@${pred.at}`, evidence: `now ${now.toISOString()} vs ${pred.at}` };
    case 'not-updated-since': {
      const path = opts.expand(pred.path);
      const since = (pred.since === 'hour-start' ? hourStart(now) : dayStart(now));
      const mtime = probes.mtimeMs(path);
      const met = mtime === null || mtime < since.getTime();
      return { met, key: `stale:${path}@${since.toISOString()}`, evidence: mtime === null ? `${path} missing` : `${path} updated ${new Date(mtime).toISOString()} (since ${since.toISOString()})` };
    }
    case 'json-field': {
      const path = opts.expand(pred.path);
      const value = field(probes.readJson(path), pred.field);
      const key = `${path}#${pred.field}=${String(pred.equals)}`;
      if (value === undefined) return { met: false, unknown: true, key, evidence: `${path} ${pred.field} unreadable or missing` };
      return { met: value === pred.equals, key, evidence: `${path} ${pred.field}=${JSON.stringify(value)}` };
    }
    case 'cell-count': {
      const count = (await probes.cells()).filter(c => c.status === pred.status).length;
      return { met: count === pred.equals, key: `cells:${pred.status}=${pred.equals}`, evidence: `${count} ${pred.status} cells (want ${pred.equals})` };
    }
    case 'idle-with-open-cell': {
      const note = { unread: [] as string[] };
      const targets = await idleWorkTargets(pred, probes, now.getTime(), note);
      const blind = note.unread.length ? ` · not read: ${note.unread.join(', ')}` : '';
      if (pred.readyFrom === undefined && pred.exclude === undefined) {
        const seats = targets.map(t => t.seat);
        return { met: seats.length > 0, key: `idle-open:${seats.join(',')}`, evidence: seats.length ? `idle with ${pred.status} cells: ${seats.join(', ')}${blind}` : `no idle seat owns a ${pred.status} cell${blind}` };
      }
      return { met: targets.length > 0, key: `idle-work:${targets.map(t => `${t.seat}@${t.sinceMs ?? '?'}:${t.cells.join('+') || 'work-next'}`).join(',')}`,
        evidence: `${targets.length ? `idle with work: ${targets.map(targetLine).join(', ')}` : 'no idle seat with open or ready work'}${blind}` };
    }
    case 'folder-changed': {
      const path = opts.expand(pred.path);
      const slot = `folder-changed:${JSON.stringify([path, pred.glob])}`;
      const current = triggerFolderSnapshot(path, pred.glob);
      const memo = opts.memo ?? {};
      const prior = memo[slot] as { baseline: string; current: string; since: string } | undefined;
      // Keep the edge pending through cooldown and in-flight holds. After a dispatch,
      // advance to the last measured snapshot so writes during the run still register.
      const baseline = prior?.since === opts.sinceIso ? prior.baseline : prior?.current ?? current;
      memo[slot] = { baseline, current, since: opts.sinceIso };
      const met = baseline !== current;
      return { met, key: `${slot}@${opts.sinceIso}:${current}`, evidence: `${path} (${pred.glob}): ${met ? 'matching files changed' : 'baseline or unchanged'}` };
    }
    case 'state-changed': {
      const values: string[] = [];
      for (const part of pred.parts) {
        if (part === 'landed-count') values.push(`landed=${await probes.landedCount()}`);
        else if (part === 'idle-seats') values.push(`idle=${(await probes.idleSeats()).map(s => s.seat.toUpperCase()).sort().join(',')}`);
        else if (part === 'hands-up-count') values.push(`hands=${await probes.handsUpCount()}`);
        else if ('federation_view' in part) {
          const { triageWindow } = await import('../kit/stall-elan/triage-policy.js');
          values.push('federation-view=' + triageWindow(now.getTime()));
        }
        else { const path = opts.expand(part.file); values.push(`file=${path}@${probes.mtimeMs(path) ?? 'missing'}`); }
      }
      return { met: true, key: `state:${sha(values.join('|'))}`, evidence: values.join(' · ') };
    }
    case 'version-published': {
      const published = await probes.publishedVersions();
      return { met: published.includes(pred.version), key: `published:${pred.version}`, evidence: `published ${published.slice(-3).join(', ') || 'none'} (want ${pred.version})` };
    }
    case 'installed-version': {
      const installed = await probes.installedVersion();
      return { met: installed === pred.equals, key: `installed:${pred.equals}`, evidence: `installed ${installed ?? 'unknown'} (want ${pred.equals})` };
    }
    case 'pulse-due': {
      if (!probes.pulseDue) throw new Error('pulse-due needs the pulseDue probe');
      const rhythm = opts.expand(pred.rhythm);
      return probes.pulseDue(rhythm.startsWith('/') ? rhythm : `${import.meta.dir}/../../graphs/triggers/${rhythm}`);
    }
    case 'poll-go': {
      const sha = typeof pred.sha === 'string' ? pred.sha : field(probes.readJson(opts.expand(pred.sha.path)), pred.sha.field);
      if (typeof sha !== 'string' || !sha) return { met: false, key: `poll:${pred.poll}@none`, evidence: `poll ${pred.poll}: no cut sha yet` };
      const ledger = opts.expand(pred.ledger);
      const latest = new Map<string, { answer?: unknown; sha?: unknown; evidence?: unknown }>();
      for (const line of probes.readLines(ledger)) {
        let row: Record<string, unknown>;
        try { row = JSON.parse(line) as Record<string, unknown>; } catch { continue; }
        if (row.poll !== pred.poll || typeof row.voter !== 'string') continue;
        latest.set(row.voter.toUpperCase(), row);
      }
      const go: string[] = []; const missing: string[] = []; const noGo: string[] = [];
      for (const voter of pred.voters) {
        const row = latest.get(voter);
        const bound = row && row.sha === sha && typeof row.evidence === 'string' && row.evidence.trim() !== '';
        if (row?.answer === 'NO-GO' && row.sha === sha) noGo.push(voter);
        else if (row?.answer === 'GO' && bound) go.push(voter);
        else missing.push(voter);
      }
      const evidence = `poll ${pred.poll} @${sha.slice(0, 12)}: GO ${go.join(',') || '—'} · NO-GO ${noGo.join(',') || '—'} · missing/unbound ${missing.join(',') || '—'}`;
      return { met: go.length === pred.voters.length, key: `poll:${pred.poll}@${sha}`, evidence,
        ...(noGo.length ? { blocked: `NO-GO from ${noGo.join(',')} on ${pred.poll} @${sha.slice(0, 12)}` } : {}) };
    }
    case 'res': {
      const root = opts.expand(pred.root);
      if (pred.check === 'ready-stale') {
        const hosts = pred.hosts ?? (probes.burstPool ?? resBurstPoolHosts)();
        const stale = staleHosts(root, hosts, pred.maxAgeDays, now);
        return { met: stale.length > 0, key: `res-stale:${stale.map(s => s.host).join(',')}@${dayStart(now).toISOString()}`,
          evidence: stale.length ? stale.map(s => `${s.host} ${s.why}`).join(' · ') : `all of ${hosts.join(',') || '(no registry burst host)'} ready ≤ ${pred.maxAgeDays}d (or leased)` };
      }
      if (pred.check === 'service-due') {
        const { dueServices, loadServicePolicy } = await import('../res-graphs/service-host.js');
        const due = dueServices(root, loadServicePolicy());
        // Re-arm even when a busy lock or unavailable inbox leaves the row unchanged.
        return { met: due.length > 0, key: `res-service:${due.map(l => l.id).join(',')}@${now.toISOString()}`,
          evidence: due.map(l => `${l.id} ${l.state} attempt ${l.attempts}`).join(', ') || 'no service due' };
      }
      if (pred.check === 'lease-due') {
        const due = dueLeases(root, now);
        return { met: due.length > 0, key: `res-lease:${dueKey(due, now)}`,
          evidence: due.length ? due.map(d => `${d.action} ${d.lease.id}${d.action === 'drain' ? ` (${d.why})` : ''}`).join(' · ') : 'no lease due' };
      }
      if (pred.check === 'release-load-tick') return { met: true, key: `release-load:${resTickBucket(now)}`, evidence: 'release host load remeasurement' };
      const ph = releasePhase(opts.expand(pred.stateRoot), now);
      const cls = ph.phase === 'idle' ? 'idle' : `reserved@${ph.version}`;
      return { met: true, key: `res-phase:${cls}`, evidence: `release phase ${ph.phase}${ph.version ? ` ${ph.version} until ${ph.until}` : ''}` };
    }
  }
}

/** Default probes: the COND-WATCH probes (#40074) plus small ledger reads. Every external call is lazy. */
async function localElsPanes(socketPath?: string): Promise<Array<import('../kit/els-idle/index.js').ElsPaneLike & { workspace?: string }>> {
  const [{ requestEls }, { elsSocketPath }] = await Promise.all([import('../els/client.js'), import('../els/protocol.js')]);
  const result = await requestEls(socketPath ?? elsSocketPath(), { op: 'ls' }, 15_000);
  if (result.exitCode !== 0) throw new Error(`els ls: ${result.message}`);
  const answer: unknown = JSON.parse(result.message);
  if (!answer || typeof answer !== 'object' || !Array.isArray((answer as { panes?: unknown }).panes)) {
    throw new Error('els ls: invalid panes');
  }
  const panes = (answer as { panes: unknown[] }).panes;
  if (panes.some(p => !p || typeof p !== 'object' || Array.isArray(p))) throw new Error('els ls: invalid panes');
  return panes as Array<import('../kit/els-idle/index.js').ElsPaneLike & { workspace?: string }>;
}

export function defaultConditionProbes(deps: { watchProbes?: import('../msg/self-timer-watch.js').WaitProbes; now?: () => Date; elsSocketPath?: string } = {}): ConditionProbes {
  const now = deps.now ?? (() => new Date());
  return {
    now,
    async watch(watch, sinceIso) {
      const { parseWaitCondition, defaultWaitProbes, measurePredicate } = await import('../msg/self-timer-watch.js');
      const c = parseWaitCondition(watch);
      const p = deps.watchProbes ?? defaultWaitProbes();
      switch (c.kind) {
        case 'kpi':
        case 'pr-merged':
        case 'file': {
          const result = await measurePredicate(watch, { seat: 'OP', sinceIso }, { probes: p, now });
          if (result.kind === 'missing') throw new Error(result.reason);
          return result.kind === 'met' ? result.evidence : null;
        }
        case 'pregate-receipt': {
          if (!p.pregateReceipt) return null;
          const res = await p.pregateReceipt(c.pr, c.head, sinceIso, p.hostReachable);
          return typeof res === 'string' ? res : res?.met ? res.evidence : null;
        }
        case 'seat-idle': return p.seatIdle && await p.seatIdle(c.seat) ? `seat ${c.seat} idle` : null;
        case 'cell-status': {
          const cell = p.cellStatus ? await p.cellStatus(c.cell) : null;
          if (!cell) return null;
          const met = c.owner !== undefined ? (cell.owner ?? '').toUpperCase().split('/')[0] === c.owner : cell.status === c.status;
          return met ? `cell ${c.cell} status=${cell.status}` : null;
        }
        case 'mail-from': {
          const id = p.mailFrom ? await p.mailFrom(c.seat, 'OP', sinceIso) : null;
          return id === null ? null : `mail #${id} from ${c.seat}`;
        }
        default: throw new Error(`watch ${watch}: not an outcome condition`);
      }
    },
    mtimeMs: path => existsSync(path) ? statSync(path).mtimeMs : null,
    readJson: path => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return undefined; } },
    readLines: path => {
      // These two move-only ledgers have dated history; other ledger contracts are unchanged.
      const name = path.split(/[\\/]/u).at(-1);
      if (name === 'work-next.jsonl' || name === 'git-ref-hygiene.jsonl') {
        const { datedLedgerFiles } = require('../kit/audit-ledger/dated.js') as typeof import('../kit/audit-ledger/dated.js');
        return datedLedgerFiles(path).flatMap(file => readFileSync(file, 'utf8').split('\n').filter(Boolean));
      }
      return existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean) : [];
    },
    async cells() {
      const { listChecklist } = await import('../release-loop/checklist.js');
      return listChecklist(boardVersion()).items.map(i => ({ id: i.id, status: i.status, owner: i.owner ?? null }));
    },
    async idleSeats() {
      const [{ idleSeatsFromPanes }, panes] = await Promise.all([import('../kit/els-idle/index.js'), localElsPanes(deps.elsSocketPath)]);
      // Seats are panes (pane.seat), not els workspaces: a space holds many seats and an always-WORKING loops tab.
      return idleSeatsFromPanes(panes);
    },
    async idleSeatsAllHosts() {
      const [{ idleSeatsFromPanes }, { federation, parseFederationPoolPanes }] = await Promise.all([import('../kit/els-idle/index.js'), import('../els/federation-client.js')]);
      const answer = await federation().list();
      const panes = answer.exitCode === 0 ? parseFederationPoolPanes(answer.message) : null;
      if (!panes) throw new Error(`els federation: ${answer.exitCode === 0 ? 'invalid panes' : answer.message}`);
      const hosts = (JSON.parse(answer.message) as { hosts?: Array<{ name?: unknown; reach?: unknown }> }).hosts ?? [];
      return { seats: idleSeatsFromPanes(panes as import('../kit/els-idle/index.js').ElsPaneLike[]), unread: hosts.filter(h => h.reach === 'down').map(h => String(h.name)) };
    },
    async idleWithWork(only) {
      // The KPI's own live reading (panes of every host · leases · «has work» as `eln work next` answers it). The facts ledger this read
      // before has no «idle» row of a hand on another host, and cost 2.5 GB to read whole.
      const { measureIdleKpi } = await import('../fed-state/idle-kpi-live.js');
      const seen = await measureIdleKpi(now(), undefined, only).catch(error => { throw new Error(`idle hands with work were not measured: ${error instanceof Error ? error.message : String(error)}`); });
      const found = [...seen.idleWithWork, ...seen.holdersWithWork ?? []];
      if (seen.unmeasuredSeats?.length && !found.length) throw new Error(`no answer to «has work» for ${seen.unmeasuredSeats.join(', ')}`);
      return found;
    },
    async landedCount() {
      const { resolveDevRepoRoot } = await import('./throughput-controller-live.js');
      const repo = resolveDevRepoRoot();
      const n = countOriginMain(repo);
      // Unmeasured throws (the caller's settle → null → «측정 실패»); a failed count is never 0.
      if (n === null) throw new Error(repo ? `git rev-list --count origin/main failed in ${repo}` : 'no git repo with origin/main (ELANOUS_REPO · repo.path · ~/elanous-hq/repo.git)');
      return n;
    },
    async handsUpCount() {
      // ✋ proxy: OP's unread mail count (hands raised to the coordinator land there first).
      const { readUnreadCount } = await import('../msg/msg-store.js');
      return readUnreadCount('OP') ?? 0;
    },
    async publishedVersions() {
      const { spawnSync } = await import('node:child_process');
      const out = spawnSync('npm', ['view', 'elanous', 'versions', '--json'], { encoding: 'utf8', timeout: 30_000 }); // Source: one registry read per tick.
      if (out.status !== 0) return [];
      const parsed = JSON.parse(out.stdout) as string[] | string;
      return Array.isArray(parsed) ? parsed : [parsed];
    },
    async pulseDue(rhythmPath) {
      const [{ pulseDueNow }, { livePulseProbes }] = await Promise.all([import('./op-pulse-run.js'), import('./op-pulse-live.js')]);
      const { join } = await import('node:path');
      const { effectiveInstanceRoot } = await import('../instance/resolve.js');
      return pulseDueNow(livePulseProbes(), { rhythmPath, seatState: process.env.ELANOUS_SEAT_STATE ?? join(process.env.HOME ?? '', 'elanous-hq', 'seat-state'), stateRoot: effectiveInstanceRoot() });
    },
    async lastMailAt(from, kind) {
      const [{ openMsgStoreReadOnly, canonicalSeatId }, { lastTurnMailAt }] = await Promise.all([import('../msg/msg-store.js'), import('../kit/mail-door/index.js')]);
      const store = openMsgStoreReadOnly();
      // OP-SILENCE-TURN-MAIL — only the seat's own turn speaks: rows an automatic door posted in its name do not count.
      try { return lastTurnMailAt(store.db, canonicalSeatId(from), kind); } finally { store.close(); }
    },
    async lastSeenAt(seat) {
      const [{ openMsgStoreReadOnly, canonicalSeatId }, { lastSeenAtOn }] = await Promise.all([import('../msg/msg-store.js'), import('../kit/outcome-check/live.js')]);
      const store = openMsgStoreReadOnly();
      try { return lastSeenAtOn(store.db, canonicalSeatId(seat)); } finally { store.close(); }
    },
    async seatsWithPane() {
      const panes = await localElsPanes(deps.elsSocketPath);
      return new Set(panes.map(p => (p.workspace ?? '').toUpperCase()).filter(Boolean)).size;
    },
    async gitRev(dir, ref, remote) {
      const args = remote ? ['--git-dir', dir, 'ls-remote', remote, ref] : ['--git-dir', dir, 'rev-parse', '--verify', '--quiet', ref];
      const r = spawnGit('git', args, { encoding: 'utf8', timeout: 30_000 }); // Source: one small ref read (ls-remote of one ref) per tick.
      if (r.status !== 0) return null;
      const rev = String(r.stdout ?? '').trim().split(/\s+/u)[0] ?? '';
      return /^[0-9a-f]{40}$/u.test(rev) ? rev : null;
    },
    async installedVersion() {
      const { installedCronRoot } = await import('../domains/schedule-registry.js');
      const root = installedCronRoot();
      if (!root) return null;
      try { return (JSON.parse(readFileSync(`${root}/package.json`, 'utf8')) as { version?: string }).version ?? null; } catch { return null; }
    },
  };
}

// OP-OBSERVE-LANDED (11-27 22:39 live): on an install `repoRoot()` is the package dir — not a git repo — so `git rev-list`
// printed nothing and `Number('') || 0` told OP «main 총 0» while 8 PRs had landed that hour. The count now reads the dev
// repo (resolveDevRepoRoot) and every failure is null: no repo · git non-zero · empty/non-numeric output · a zero count
// (origin/main always has commits, so 0 is a broken read, not a fact).
export function countOriginMain(
  repo: string | null,
  run: (args: string[]) => { status: number | null; stdout: string } = (args) => {
    const r = spawnGit('git', args, { encoding: 'utf8', timeout: 15_000 });
    return { status: r.status, stdout: String(r.stdout ?? '') };
  },
): number | null {
  if (!repo) return null;
  let out: { status: number | null; stdout: string };
  try { out = run(['-C', repo, 'rev-list', '--count', 'origin/main']); } catch { return null; }
  if (out.status !== 0) return null;
  const text = out.stdout.trim();
  if (!/^\d+$/u.test(text)) return null;
  const n = Number(text);
  return n > 0 ? n : null;
}
