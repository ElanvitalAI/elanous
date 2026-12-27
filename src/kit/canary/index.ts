// kit/canary — measure a build swap and decide «keep · roll back · hand over» (RAIL-CANARY-AUTO-ROLLBACK · 0.3.40 P0 ·
// 대표 11-29 02:3x «등록이 아니라 당장 바로 시작»).
// RAIL-CANARY-ATTRIBUTION (0.4.4 P0 · 대표 12-02): three false rollbacks of one shape (12-01 · 12-02 16:04 land-tick-age 31 min
// → healthy 2e256d71 rolled back to 38525dd4, a build whose guardian agent.yaml the lint refuses). Now: ① attribution — an age
// probe whose stall began BEFORE the install (source time < swap) is not the new build's fault · ② ladder — restart the doors
// once and re-probe after restart_settle_min before any rollback · ③ target — the rollback lands only on a build the canary saw
// healthy (no failing probe on it · never rolled back from) — else one card naming the last healthy build · ④ a probe can be
// card-only (pack `on_fail: card` · or an expiring override in the agent home) · ⑤ the cards carry the attribution evidence.
//
// S: on 11-28 night three regressions reached operations through the 2-hourly rail (installed build swap) and each stopped
//    work 1–4 h — #40735 made every hand pane seat=null (fed snapshot hands 0 → wakeups/assign stopped → landings 0/h),
//    the GH mirror insteadOf turned `git remote get-url origin` into a local path (claim refused), a seat's GitHub budget hit
//    300/300. Nothing measured the swap; rail-watch (src/land-graph/rail-watch.ts) smokes four CLI exits and cards a revert
//    PR, but the broken build stays installed until a person acts.
// C: the facts already exist (install.json commit · previous · installedAt · `els ls` panes · land-steward last tick · the
//    gh-governor ledger · the fed snapshot) and the rollback door exists (`eln self-update --rollback`: current ↔ previous).
//    The numbers and the probe list belong in YAML; a new supervisor is a plugin (no per-agent TS).
// Q: what is the smallest shared piece that any canary instance can run from its agent.yaml policies ⊕ its probe pack?
// A: this kit — pure: the probe pack schema (`parseCanaryPack`) · value extraction (`extractValue`) · one probe judgment vs
//    the previous build (`judgeReading`) · the swap state machine (`noteBuild` · `decide` · `noteRollback` · `kpiOf`) · the
//    card text (`rollbackCard` · `handoverCard`). No clock, no mail, no CLI. The executor kind `canary.check`
//    (src/loop-agent/v3/canary-kind.ts) wires it to the runtime and the doors.
//
// 세 얼굴: 관측 = the readings per probe per build in <home>/canary.json (a probe that cannot be read — timeout · exit ≠ 0 ·
//          not JSON — is «측정 못 함» (ok null · unmeasured), re-read unmeasured_retries times, and NEVER a fail: 12-02 09:41 a
//          healthy build was rolled back on `els side ls: timeout 20s` under host load ~100 · the same read gave 25 right after)
//          / 판단 근거 = regression = a MEASURED value that fails now (confirm_reads reads) AND passed on
//          the previous build, inside watch_window_min after the swap · a probe with no previous reading cannot regress /
//          수복과 인계 = roll back once per build sha (the existing door) ⊕ restart doors ⊕ one card naming prev..new
//          suspects · the second regression of the same sha, a previous build the canary never saw healthy, and a rollback
//          that did not fix the probe (false rollback) are cards to the L0, never a second automatic move · an error_is_fail
//          probe still unmeasured when the window closes is ONE card «측정 불가 — 부하?» (never a rollback).
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { evaluateDecisionNode, parseGraphDecisionNodeSpec } from '../../graph-runner/decision-node.js';

const recoveryPath = new URL('../../../graphs/policies/canary-recovery.yaml', import.meta.url);

async function recoveryRung(restartedAt: string | undefined, settleRemainingMs: number, policyPath: URL) {
  const errors: Array<{ path: string; message: string }> = [];
  const spec = parseGraphDecisionNodeSpec(parse(readFileSync(policyPath, 'utf8')).decision, 'decision', errors);
  if (spec?.mode !== 'rule' || errors.length) {
    throw new Error(`Invalid canary recovery decision: ${errors.map(error => error.message).join('; ') || 'expected a rule node'}`);
  }
  return evaluateDecisionNode({ spec, input: { restarted: restartedAt !== undefined, settle_remaining_ms: settleRemainingMs } });
}

export { CANARY_POLICY_NAMES } from './policy-names.js';

const MIN = 60_000; // 출처: one minute in ms (unit, not a bound)

// ── policy (every number from the agent.yaml policies: block) ───────────────────────────────────────────────────────
export interface CanaryPolicy {
  readonly windowMin: number; readonly confirmReads: number; readonly confirmGapSec: number; readonly rollbacksPerShaMax: number;
  readonly verifyMin: number; readonly stepTimeoutSec: number; readonly suspectsMax: number; readonly falseRollbackWindowH: number;
  /** Re-reads (confirm_gap_sec apart) of a probe that could not be measured, inside the window. */
  readonly unmeasuredRetries: number;
  /** RAIL-CANARY-ATTRIBUTION ②: after the restart doors ran for a regressed build, wait this long before a rollback is judged. */
  readonly restartSettleMin: number;
  /** LOOP-V4-WAVE2-RAIL-CANARY: main-tick decision budget & worker thread bounds (COS v4 pattern). */
  readonly tickBudgetSec: number;
  readonly heavyFloorSec: number;
  readonly threadObserveBudgetSec: number;
  readonly threadLadderBudgetSec: number;
  readonly threadObserveLagTargetMin: number;
  readonly threadLadderLagTargetMin: number;
  readonly threadBacklogTicks: number;
  readonly canaryStallAfterMin: number;
}
/** `pn` = the runtime's policy reader (throws on a missing name — no default here). */
export function canaryPolicy(pn: (name: string) => number): CanaryPolicy {
  return {
    windowMin: pn('watch_window_min'), confirmReads: Math.max(1, Math.round(pn('confirm_reads'))), confirmGapSec: pn('confirm_gap_sec'),
    rollbacksPerShaMax: pn('rollbacks_per_sha_max'), verifyMin: pn('verify_min'), stepTimeoutSec: pn('step_timeout_sec'),
    suspectsMax: pn('suspects_max'), falseRollbackWindowH: pn('false_rollback_window_h'), unmeasuredRetries: Math.max(0, Math.round(pn('unmeasured_retries'))),
    restartSettleMin: pn('restart_settle_min'),
    tickBudgetSec: pn('tick_budget_sec'), heavyFloorSec: pn('heavy_floor_sec'),
    threadObserveBudgetSec: pn('thread_observe_budget_sec'), threadLadderBudgetSec: pn('thread_ladder_budget_sec'),
    threadObserveLagTargetMin: pn('thread_observe_lag_target_min'), threadLadderLagTargetMin: pn('thread_ladder_lag_target_min'),
    threadBacklogTicks: Math.max(1, Math.round(pn('thread_backlog_ticks'))), canaryStallAfterMin: pn('canary_stall_after_min'),
  };
}

// ── the probe pack (graphs/policies/<pack>.yaml) ────────────────────────────────────────────────────────────────────
export interface ProbeExtract {
  /** Dotted path: a number, or an array (its length · with `countPresent` the rows whose field is a non-empty value). */
  readonly path: string | null;
  readonly countPresent: string | null;
  /** Sum of these dotted paths (null when one is not a number). */
  readonly sum: readonly string[] | null;
  /** Minutes since this field (ISO time or epoch ms). */
  readonly ageOf: string | null;
}
export type ReadSpec =
  | { readonly kind: 'cmd'; readonly argv: readonly string[]; readonly timeoutSec: number; readonly json: ProbeExtract | null }
  | { readonly kind: 'file'; readonly path: string; readonly json: ProbeExtract; readonly maxAgeMin: number | null; readonly format?: 'jsonl-last'; readonly jsonlLast?: boolean }
  | { readonly kind: 'sensor'; readonly sensor: string; readonly args: Readonly<Record<string, string>> };
export interface FailIf { readonly dropPctOver?: number; readonly over?: number; readonly under?: number; readonly notMatch?: string
  /** A cmd probe whose exit status IS the verdict (exit ≠ 0 = fail · a timeout stays «측정 못 함») — RAIL-CANARY-ATTRIBUTION guardian-lint. */
  readonly exitNonzero?: true }
export interface ProbeSpec { readonly id: string; readonly what: string; readonly read: ReadSpec; readonly failIf: FailIf; readonly errorIsFail: boolean
  /** What a confirmed regression of this probe does: `rollback` (default · absent) or `card` only (RAIL-CANARY-ATTRIBUTION ④). */
  readonly onFail?: 'rollback' | 'card' }
export interface DoorStep { readonly id: string; readonly argv: readonly string[]; readonly optional: boolean }
export interface CanaryPack {
  readonly build: { readonly file: string; readonly shaPath: string; readonly previousPath: string; readonly installedAtPath: string };
  readonly probes: readonly ProbeSpec[];
  readonly rollback: readonly string[];
  readonly restart: readonly DoorStep[];
  /** The undo of a rollback (re-install the new build) — a person / the L0 runs it, never the canary. */
  readonly undo: readonly string[];
  readonly suspectsRepo: string;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const argvOf = (v: unknown): string[] | null => (Array.isArray(v) && v.length && v.every(x => typeof x === 'string' && x.length) ? v as string[] : null);
const numOf = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const ID_RE = /^[a-z][a-z0-9-]{0,62}$/u;
export const SENSORS: readonly string[] = ['gh-graphql-used-pct'];

function extractOf(v: unknown, at: string, errors: string[]): ProbeExtract | null {
  if (v === undefined) return null;
  const e = isObj(v) ? v : (errors.push(`${at} must be a map {path · count_present · sum · age_of}`), {});
  const sum = e.sum === undefined ? null : Array.isArray(e.sum) && e.sum.every(x => typeof x === 'string') ? e.sum as string[] : (errors.push(`${at}.sum must be a list of paths`), null);
  const ex: ProbeExtract = { path: str(e.path) || null, countPresent: str(e.count_present) || null, sum, ageOf: str(e.age_of) || null };
  if (!ex.path && !ex.sum && !ex.ageOf) errors.push(`${at} needs path, sum or age_of`);
  return ex;
}

/** Parse + validate a probe pack. Never throws; `pack` is null when there is any error. */
export function parseCanaryPack(text: string): { pack: CanaryPack | null; errors: string[] } {
  const errors: string[] = [];
  let j: Record<string, unknown>;
  try { const v = parse(text) as unknown; j = isObj(v) ? v : {}; } catch (e) { return { pack: null, errors: [`bad yaml — ${e instanceof Error ? e.message : String(e)}`] }; }
  if (j.schema !== 1) errors.push('schema must be 1');
  const b = isObj(j.build) ? j.build : {};
  const build = { file: str(b.file), shaPath: str(b.sha_path) || 'commit', previousPath: str(b.previous_path) || 'previous', installedAtPath: str(b.installed_at_path) || 'installedAt' };
  if (!build.file) errors.push('build.file is required (the installed build identity — install.json)');
  const probes: ProbeSpec[] = [];
  (Array.isArray(j.probes) ? j.probes : []).forEach((raw, i) => {
    const p = isObj(raw) ? raw : {}; const at = `probes[${i}]`;
    const id = str(p.id);
    if (!ID_RE.test(id)) { errors.push(`${at}.id must match ${ID_RE}`); return; }
    if (probes.some(x => x.id === id)) errors.push(`${at}: duplicate probe ${id}`);
    const r = isObj(p.read) ? p.read : {};
    let read: ReadSpec | null = null;
    if (r.cmd !== undefined) {
      const argv = argvOf(r.cmd);
      if (!argv) errors.push(`${at}.read.cmd must be a non-empty argv list (no shell)`);
      const t = numOf(r.timeout_sec);
      if (t === undefined || t <= 0) errors.push(`${at}.read.timeout_sec is required (a hung probe must end)`);
      read = { kind: 'cmd', argv: argv ?? [], timeoutSec: t ?? 0, json: extractOf(r.json, `${at}.read.json`, errors) };
    } else if (r.file !== undefined) {
      const path = str(r.file); const json = extractOf(r.json, `${at}.read.json`, errors);
      if (!path) errors.push(`${at}.read.file must be a path template`);
      if (!json) errors.push(`${at}.read.json is required for a file probe`);
      if (r.format !== undefined && r.format !== 'jsonl-last') errors.push(`${at}.read.format must be jsonl-last`);
      if (r.jsonl_last !== undefined && typeof r.jsonl_last !== 'boolean') errors.push(`${at}.read.jsonl_last must be boolean`);
      read = { kind: 'file', path, json: json ?? { path: null, countPresent: null, sum: null, ageOf: null }, maxAgeMin: numOf(r.max_age_min) ?? null, ...(r.format === 'jsonl-last' ? { format: 'jsonl-last' as const } : {}), ...(r.jsonl_last === true ? { jsonlLast: true } : {}) };
    } else if (r.sensor !== undefined) {
      const sensor = str(r.sensor);
      if (!SENSORS.includes(sensor)) errors.push(`${at}.read.sensor ${sensor || '—'} is not one of ${SENSORS.join(', ')}`);
      const args: Record<string, string> = {};
      for (const [k, v] of Object.entries(r)) if (k !== 'sensor' && typeof v === 'string') args[k] = v;
      read = { kind: 'sensor', sensor, args };
    } else errors.push(`${at}.read needs cmd, file or sensor`);
    const f = isObj(p.fail_if) ? p.fail_if : {};
    const failIf: FailIf = { ...(numOf(f.drop_pct_over) !== undefined ? { dropPctOver: numOf(f.drop_pct_over) } : {}), ...(numOf(f.over) !== undefined ? { over: numOf(f.over) } : {}),
      ...(numOf(f.under) !== undefined ? { under: numOf(f.under) } : {}), ...(str(f.not_match) ? { notMatch: str(f.not_match) } : {}),
      ...(f.exit_nonzero === true ? { exitNonzero: true as const } : {}) };
    if (!Object.keys(failIf).length) errors.push(`${at}.fail_if needs drop_pct_over, over, under, not_match or exit_nonzero`);
    if (failIf.exitNonzero && read?.kind !== 'cmd') errors.push(`${at}.fail_if.exit_nonzero needs a cmd probe`);
    if (failIf.notMatch) { try { new RegExp(failIf.notMatch, 'u'); } catch { errors.push(`${at}.fail_if.not_match is not a regex`); } }
    if (failIf.notMatch && read?.kind === 'cmd' && read.json) errors.push(`${at}: not_match reads the command text — drop read.json`);
    if (p.on_fail !== undefined && p.on_fail !== 'rollback' && p.on_fail !== 'card') errors.push(`${at}.on_fail must be rollback or card`);
    if (read) probes.push({ id, what: str(p.what) || id, read, failIf, errorIsFail: p.error_is_fail === true, onFail: p.on_fail === 'card' ? 'card' : 'rollback' });
  });
  if (!probes.length) errors.push('probes needs at least one probe');
  const rb = isObj(j.rollback) ? j.rollback : {};
  const rollback = argvOf(rb.cmd); const undo = argvOf(rb.undo);
  if (!rollback) errors.push('rollback.cmd must be the existing rollback door as an argv list');
  if (!undo) errors.push('rollback.undo must be the argv that re-installs the new build (every executed act is reversible)');
  const restart: DoorStep[] = [];
  (Array.isArray(rb.restart) ? rb.restart : []).forEach((raw, i) => {
    const s = isObj(raw) ? raw : {}; const argv = argvOf(s.cmd); const id = str(s.id);
    if (!ID_RE.test(id) || !argv) { errors.push(`rollback.restart[${i}] needs id and cmd`); return; }
    restart.push({ id, argv, optional: s.optional === true });
  });
  const sus = isObj(j.suspects) ? j.suspects : {};
  const suspectsRepo = str(sus.repo);
  if (!suspectsRepo) errors.push('suspects.repo is required (git log prev..new --first-parent runs there)');
  return errors.length ? { pack: null, errors } : { pack: { build, probes, rollback: rollback!, restart, undo: undo!, suspectsRepo }, errors };
}

// ── values ──────────────────────────────────────────────────────────────────────────────────────────────────────────
function at(obj: unknown, path: string): unknown {
  let v: unknown = obj;
  for (const k of path.split('.')) { if (!isObj(v)) return undefined; v = v[k]; }
  return v;
}
const present = (v: unknown): boolean => v !== null && v !== undefined && v !== '';

/** The number a probe reads from a JSON value · null = 모름 (missing path · not a number). */
export function extractValue(obj: unknown, ex: ProbeExtract, nowMs: number, exactAge = false): number | null {
  if (ex.ageOf) {
    const v = at(obj, ex.ageOf);
    const ms = typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' ? Date.parse(v) : NaN;
    const age = (nowMs - ms) / MIN;
    return Number.isFinite(ms) ? Math.max(0, exactAge ? age : Math.round(age)) : null;
  }
  if (ex.sum) {
    let s = 0;
    for (const p of ex.sum) { const v = at(obj, p); if (typeof v !== 'number' || !Number.isFinite(v)) return null; s += v; }
    return s;
  }
  const v = ex.path ? at(obj, ex.path) : obj;
  if (Array.isArray(v)) return ex.countPresent ? v.filter(r => isObj(r) && present(r[ex.countPresent!])).length : v.length;
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

// ── one probe judgment ──────────────────────────────────────────────────────────────────────────────────────────────
/** ok null = 모름 (could not be read · stale source) — never counted as a fail · `unmeasured` = the read itself failed (timeout ·
 *  exit ≠ 0 · unreadable) as opposed to a value that does not apply (stale · no value). */
export interface Reading { readonly ok: boolean | null; readonly value: number | null; readonly detail: string; readonly at: string; readonly unmeasured?: true }
export interface RawRead { readonly value: number | null; readonly text?: string; readonly error?: string; readonly stale?: boolean }

/** Judge one read of `probe` against the reading of the previous build (`base`, undefined = never read there). */
export function judgeReading(probe: ProbeSpec, raw: RawRead, base: Reading | undefined, atIso: string): Reading {
  const f = probe.failIf;
  // a read that failed is «측정 못 함», never a fail — a host under load times out on a healthy build (12-02 09:41 false rollback)
  if (raw.error) return { ok: null, value: null, detail: `측정 못 함 · ${raw.error}`.slice(0, 200), at: atIso, unmeasured: true };
  if (raw.stale) return { ok: null, value: raw.value, detail: 'source stale', at: atIso };
  if (f.exitNonzero) {
    const ok = raw.value === 1;
    return { ok, value: raw.value, detail: ok ? 'exit 0' : `exit ≠ 0 · ${(raw.text ?? '').trim().split('\n')[0]?.slice(0, 80) ?? ''}`, at: atIso };
  }
  if (f.notMatch !== undefined) {
    const text = (raw.text ?? '').trim();
    const ok = new RegExp(f.notMatch, 'u').test(text);
    return { ok, value: ok ? 1 : 0, detail: `«${text.slice(0, 80)}»${ok ? '' : ` ≠ /${f.notMatch}/`}`, at: atIso };
  }
  const v = raw.value;
  if (v === null) return { ok: null, value: null, detail: 'no value', at: atIso };
  if (f.over !== undefined && v > f.over) return { ok: false, value: v, detail: `${v} > ${f.over}`, at: atIso };
  if (f.under !== undefined && v < f.under) return { ok: false, value: v, detail: `${v} < ${f.under}`, at: atIso };
  if (f.dropPctOver !== undefined && base?.value !== null && base?.value !== undefined && base.value > 0) {
    const drop = Math.round(((base.value - v) / base.value) * 100);
    if (drop > f.dropPctOver) return { ok: false, value: v, detail: `${base.value}→${v} (−${drop}% > ${f.dropPctOver}%)`, at: atIso };
    return { ok: true, value: v, detail: `${base.value}→${v}`, at: atIso };
  }
  return { ok: true, value: v, detail: String(v), at: atIso };
}

/** A regression = failed now AND observed passing on the previous build (a probe the previous build never passed cannot regress). */
export const isRegression = (now: Reading, base: Reading | undefined): boolean => now.ok === false && base?.ok === true;

/** RAIL-CANARY-ATTRIBUTION ①: an age probe (`age_of`) measures minutes since its source last moved. When that moment is BEFORE
 *  the swap the stall began on the previous build — the new build is not its cause (12-02 16:04: land tick 31 min at 26 min
 *  after the install). Pure · null = not an age probe / no value / no swap time. */
export function preInstallStall(probe: ProbeSpec, reading: Reading, swapAt: string | null, nowMs: number): { since: string; swapAt: string } | null {
  const ageOf = probe.read.kind === 'cmd' ? probe.read.json?.ageOf : probe.read.kind === 'file' ? probe.read.json.ageOf : null;
  if (!ageOf || reading.ok !== false || reading.value === null || !swapAt) return null;
  const since = nowMs - reading.value * MIN;
  const swap = Date.parse(swapAt);
  return Number.isFinite(swap) && since < swap ? { since: new Date(since).toISOString(), swapAt } : null;
}

/** RAIL-CANARY-ATTRIBUTION ④: an expiring per-probe override (the agent home `probe-overrides.yaml`) —
 *  `probes: { <id>: { on_fail: card | rollback, until: <ISO>, why: <text> } }` · an expired / malformed row is ignored (listed). */
export interface ProbeOverride { readonly onFail: 'rollback' | 'card'; readonly until: string; readonly why: string }
export function parseProbeOverrides(text: string | null, now: Date): { active: Record<string, ProbeOverride>; ignored: string[] } {
  const active: Record<string, ProbeOverride> = {}; const ignored: string[] = [];
  if (!text) return { active, ignored };
  let j: unknown;
  try { j = parse(text) as unknown; } catch (e) { return { active, ignored: [`bad yaml — ${e instanceof Error ? e.message : String(e)}`] }; }
  const probes = isObj(j) && isObj(j.probes) ? j.probes : {};
  for (const [id, raw] of Object.entries(probes)) {
    const o = isObj(raw) ? raw : {};
    const until = str(o.until); const onFail = o.on_fail;
    if ((onFail !== 'card' && onFail !== 'rollback') || !Number.isFinite(Date.parse(until))) { ignored.push(`${id}: needs on_fail (card|rollback) and until`); continue; }
    if (Date.parse(until) <= now.getTime()) { ignored.push(`${id}: expired ${until}`); continue; }
    active[id] = { onFail, until, why: str(o.why) };
  }
  return { active, ignored };
}

// ── state (one file in the agent home) ──────────────────────────────────────────────────────────────────────────────
export type CanaryWorkerAction = 'confirm-unmeasured' | 'confirm-regression' | 'restart' | 'rollback' | 'restore-build';
export type CanaryWorkerStatus = 'queued' | 'running' | 'held' | 'done' | 'cancelled' | 'failed';
export interface CanaryWorkerJob {
  readonly id: string;
  readonly action: CanaryWorkerAction;
  readonly sha: string;
  readonly targetSha: string | null;
  readonly probes: readonly string[];
  readonly status: CanaryWorkerStatus;
  readonly queuedAt: string;
  readonly updatedAt: string;
  readonly attempts: number;
  readonly why: string;
  readonly heldReason?: string;
  readonly resultLine?: string;
}
export interface CanaryWorkerState {
  readonly jobs: readonly CanaryWorkerJob[];
  readonly lastRunAt: string | null;
  readonly lastOutcome: string | null;
}
export interface CanaryV4Telemetry {
  readonly budget: { readonly limitSec: number; readonly usedSec: number; readonly deferred: number };
  readonly threads: ReadonlyArray<{ readonly id: string; readonly usedSec: number | null; readonly budgetSec: number; readonly lagMin: number | null; readonly done: number; readonly deferred: number; readonly over: number }>;
  readonly threadKpi: { readonly observeLagMin: number | null; readonly ladderLagMin: number | null; readonly workerJobsOpen: number; readonly workerJobsDone: number };
}
export interface RollbackRow {
  readonly from: string; readonly to: string; readonly at: string; readonly failSince: string; readonly probes: readonly string[];
  readonly minutes: number; readonly verdict: 'pending' | 'fixed' | 'false' | 'unmeasured' | 'reversed'; readonly verdictAt?: string;
  readonly reversedAt?: string; readonly reversedReason?: string;
}
export interface CanaryState {
  readonly v: 1;
  /** Installed build (sha12) at the last tick · its predecessor · when it was installed · how it got there. */
  sha: string | null; prevSha: string | null; swapAt: string | null; origin: 'first' | 'swap' | 'rollback';
  /** The last reading per probe per build (sha12 → probe → reading) — the previous build's row is the baseline. */
  readings: Record<string, Record<string, Reading>>;
  /** First tick a confirmed regression was seen on `sha` (open episode) · the probes. */
  failSince: string | null; regressed: string[];
  rollbacks: RollbackRow[];
  /** error_is_fail probes the swapped build has not been able to measure (probe → first unmeasured tick) — cleared when measured. */
  unmeasured: Record<string, string>;
  /** Hand-over cards already decided (kind:sha12) — one per episode. */
  carded: string[];
  lastFailToRollbackMin: number | null;
  /** RAIL-CANARY-ATTRIBUTION ②: when the restart doors ran for a regressed build (sha12 → ISO) — one restart per build. */
  restarted: Record<string, string>;
  /** RAIL-CANARY-ATTRIBUTION ③: builds this canary rolled back FROM — never a rollback target again. */
  bad: string[];
  /** LOOP-V4-WAVE2-RAIL-CANARY: consecutive ticks each thread exceeded lag target (kit/loop-threads). */
  threadOver?: Record<string, number>;
  /** LOOP-V4-WAVE2-RAIL-CANARY: regression confirmation & rollback ladder worker jobs. */
  worker?: CanaryWorkerState;
}
export const emptyWorkerState = (): CanaryWorkerState => ({ jobs: [], lastRunAt: null, lastOutcome: null });
export const emptyCanaryState = (): CanaryState => ({ v: 1, sha: null, prevSha: null, swapAt: null, origin: 'first', readings: {}, failSince: null, regressed: [], unmeasured: {}, rollbacks: [], carded: [], lastFailToRollbackMin: null, restarted: {}, bad: [] });
export const CANARY_FILE = 'canary.json';
const KEEP_BUILDS = 6; // 출처: three rails of history each side of a rollback (2-hourly rail ⇒ half a day)
const KEEP_ROWS = 20; // 출처: rollbacks / cards kept for the KPI window (a week of incidents at the 11-28 rate ≈ 3/night)

export function readCanaryState(home: string): CanaryState {
  try {
    const j = JSON.parse(readFileSync(join(home, CANARY_FILE), 'utf8')) as Partial<CanaryState>;
    const e = emptyCanaryState();
    const w = isObj(j.worker) ? j.worker : null;
    const worker: CanaryWorkerState | undefined = w ? {
      jobs: Array.isArray(w.jobs) ? w.jobs as CanaryWorkerJob[] : [],
      lastRunAt: typeof w.lastRunAt === 'string' ? w.lastRunAt : null,
      lastOutcome: typeof w.lastOutcome === 'string' ? w.lastOutcome : null,
    } : undefined;
    return { ...e, ...j, v: 1, readings: isObj(j.readings) ? j.readings as CanaryState['readings'] : {}, regressed: Array.isArray(j.regressed) ? j.regressed : [],
      unmeasured: isObj(j.unmeasured) ? j.unmeasured as Record<string, string> : {},
      rollbacks: Array.isArray(j.rollbacks) ? j.rollbacks : [], carded: Array.isArray(j.carded) ? j.carded : [],
      restarted: isObj(j.restarted) ? j.restarted as Record<string, string> : {},
      ...(isObj(j.threadOver) ? { threadOver: j.threadOver as Record<string, number> } : {}),
      ...(worker ? { worker } : {}),
      // a build rolled back from is bad — the rows of a state written before this field still say so
      bad: Array.isArray(j.bad) ? j.bad : [...new Set((Array.isArray(j.rollbacks) ? j.rollbacks : []).map(r => (r as RollbackRow).from).filter((x): x is string => typeof x === 'string'))] };
  } catch { return emptyCanaryState(); }
}
export function writeCanaryState(home: string, s: CanaryState, kpi?: Readonly<Record<string, number | null>>, v4?: CanaryV4Telemetry): void {
  mkdirSync(home, { recursive: true });
  const keep = new Set([s.sha, s.prevSha, ...Object.keys(s.readings).slice(-KEEP_BUILDS)].filter((x): x is string => !!x));
  const readings = Object.fromEntries(Object.entries(s.readings).filter(([k]) => keep.has(k)));
  const p = join(home, CANARY_FILE); const tmp = `${p}.${process.pid}.tmp`;
  const restarted = Object.fromEntries(Object.entries(s.restarted ?? {}).filter(([k]) => keep.has(k)));
  const worker = s.worker ? { ...s.worker, jobs: s.worker.jobs.slice(-KEEP_ROWS) } : undefined;
  writeFileSync(tmp, JSON.stringify({
    ...s, readings, restarted, bad: (s.bad ?? []).slice(-KEEP_ROWS), rollbacks: s.rollbacks.slice(-KEEP_ROWS), carded: s.carded.slice(-KEEP_ROWS),
    ...(worker ? { worker } : {}),
    ...(kpi ? { kpi } : {}),
    ...(v4 ? { budget: v4.budget, threads: v4.threads, threadKpi: v4.threadKpi } : {}),
  }, null, 2));
  renameSync(tmp, p); // atomic: a crash mid-write never reads back as «no baseline»
}
export const canaryStatePresent = (home: string): boolean => existsSync(join(home, CANARY_FILE));

// ── the installed build ─────────────────────────────────────────────────────────────────────────────────────────────
export interface BuildInfo { readonly sha: string; readonly previousSha: string | null; readonly previousDir: string | null; readonly installedAt: string | null }
export const sha12 = (s: string): string => s.trim().toLowerCase().slice(0, 12);
/** «versions/<판>-<sha12>» · «versions/<판>-dev.<sha12>» → sha12 (the rollback target's identity). */
export function versionDirSha(dir: string | null): string | null {
  const m = /-(?:dev\.)?([0-9a-f]{12})(?:-dirty)?$/u.exec((dir ?? '').trim());
  return m ? m[1]! : null;
}
/** install.json (any record shape) → the build identity · null = unreadable / no commit. */
export function buildOf(record: unknown, pack: CanaryPack['build']): BuildInfo | null {
  const c = at(record, pack.shaPath);
  if (typeof c !== 'string' || !/^[0-9a-f]{7,40}$/iu.test(c.trim())) return null;
  const prev = at(record, pack.previousPath); const ia = at(record, pack.installedAtPath);
  const previousDir = typeof prev === 'string' && prev.trim() ? prev.trim() : null;
  return { sha: sha12(c), previousDir, previousSha: versionDirSha(previousDir), installedAt: typeof ia === 'string' && Number.isFinite(Date.parse(ia)) ? ia : null };
}

/** Fold the installed build into the state: a new sha is a swap (or the canary's own rollback landing). Mutates `s`. */
export function noteBuild(s: CanaryState, b: BuildInfo, now: Date): 'first' | 'same' | 'swap' {
  if (s.sha === b.sha) return 'same';
  if (s.sha === null) { s.sha = b.sha; s.prevSha = b.previousSha; s.swapAt = now.toISOString(); s.origin = 'first'; s.failSince = null; s.regressed = []; s.unmeasured = {}; return 'first'; }
  // installedAt bounds the window when it is believable (not in the future, not older than the last build we saw)
  const ia = b.installedAt ? Date.parse(b.installedAt) : NaN;
  s.prevSha = s.sha; s.sha = b.sha; s.origin = 'swap'; s.failSince = null; s.regressed = []; s.unmeasured = {};
  s.swapAt = Number.isFinite(ia) && ia <= now.getTime() ? new Date(ia).toISOString() : now.toISOString();
  return 'swap';
}

export const inWindow = (s: CanaryState, p: CanaryPolicy, now: Date): boolean =>
  s.origin === 'swap' && !!s.prevSha && !!s.swapAt && now.getTime() - Date.parse(s.swapAt) <= p.windowMin * MIN;
/** Still judging the swap: inside the window, or an episode opened in it whose restart ladder has not finished (② — a
 *  regression confirmed at minute 28 still gets its re-probe after the restart). */
export const judging = (s: CanaryState, p: CanaryPolicy, now: Date): boolean =>
  inWindow(s, p, now) || (s.origin === 'swap' && !!s.sha && !!s.failSince && !!s.restarted?.[s.sha]);

export type Decision =
  | { readonly kind: 'none'; readonly why: string }
  | { readonly kind: 'rollback'; readonly from: string; readonly to: string; readonly probes: readonly string[] }
  | { readonly kind: 'restart'; readonly sha: string; readonly probes: readonly string[] }
  | { readonly kind: 'limit' | 'no-target' | 'unmeasured' | 'card-only'; readonly sha: string; readonly probes: readonly string[]; readonly why: string }
  | { readonly kind: 'false-rollback'; readonly row: RollbackRow; readonly probes: readonly string[] };

/** RAIL-CANARY-ATTRIBUTION ③: a build the canary saw healthy — read at least once with no failing probe, never rolled back from. */
export function healthyBuild(s: CanaryState, sha: string | null): boolean {
  if (!sha || (s.bad ?? []).includes(sha)) return false;
  const r = Object.values(s.readings[sha] ?? {});
  return r.some(x => x.ok === true) && !r.some(x => x.ok === false);
}
/** The newest healthy build other than `except` (readings keep insertion order — the newest build last) · null = none seen. */
export function lastHealthyBuild(s: CanaryState, except: readonly (string | null)[]): string | null {
  const keys = Object.keys(s.readings).filter(k => !except.includes(k));
  for (let i = keys.length - 1; i >= 0; i--) if (healthyBuild(s, keys[i]!)) return keys[i]!;
  return null;
}

/** The error_is_fail probes this tick could not measure although the previous build measured them passing. */
export const unmeasuredOf = (probes: readonly ProbeSpec[], readingsNow: Readonly<Record<string, Reading>>, base: Readonly<Record<string, Reading>>): string[] =>
  probes.filter(p => p.errorIsFail && readingsNow[p.id]?.unmeasured === true && base[p.id]?.ok === true).map(p => p.id);

/** One tick's decision from the confirmed regressions on the installed build. Mutates `s` (episode · verdicts). `unmeasuredNow` =
 *  unmeasuredOf(...) this tick — never a rollback; still unmeasured when the window closes = one «측정 불가» card. */
export async function decide(s: CanaryState, b: BuildInfo, regressed: readonly string[], readingsNow: Readonly<Record<string, Reading>>, p: CanaryPolicy, now: Date, unmeasuredNow: readonly string[] = [],
  cardOnly: ReadonlySet<string> = new Set(), recoveryPolicyPath: URL = recoveryPath): Promise<Decision> {
  const nowIso = now.toISOString();
  // a rollback this canary made: did the build it rolled back to bring the failed probes back?
  const last = s.rollbacks[s.rollbacks.length - 1];
  if (s.origin === 'rollback' && last && last.verdict === 'pending' && last.to === s.sha) {
    const still = last.probes.filter(id => readingsNow[id]?.ok === false);
    const allOk = last.probes.every(id => readingsNow[id]?.ok === true);
    const due = now.getTime() - Date.parse(last.at) >= p.verifyMin * MIN;
    if (allOk) { s.rollbacks[s.rollbacks.length - 1] = { ...last, verdict: 'fixed', verdictAt: nowIso }; return { kind: 'none', why: `rollback verified — ${last.probes.join(', ')} back on ${s.sha}` }; }
    if (due && still.length) { const row = { ...last, verdict: 'false' as const, verdictAt: nowIso }; s.rollbacks[s.rollbacks.length - 1] = row; return { kind: 'false-rollback', row, probes: still }; }
    if (due) { s.rollbacks[s.rollbacks.length - 1] = { ...last, verdict: 'unmeasured', verdictAt: nowIso }; return { kind: 'none', why: 'rollback verify window passed with unreadable probes' }; }
    return { kind: 'none', why: `verifying rollback (${still.length ? `${still.join(', ')} still failing` : 'probes unread'})` };
  }
  if (!judging(s, p, now)) {
    s.failSince = null; s.regressed = [];
    const left = Object.keys(s.unmeasured ?? {});
    if (s.origin === 'swap' && s.sha && left.length) {
      return { kind: 'unmeasured', sha: s.sha, probes: left, why: `감시 창 ${p.windowMin}분 동안 ${left.join(', ')} 를 재지 못했다 (처음 ${Object.values(s.unmeasured).sort()[0]}) — 되돌리지 않음` };
    }
    return { kind: 'none', why: s.origin === 'swap' ? 'outside the watch window — baseline only' : `no swap to watch (${s.origin})` };
  }
  const um: Record<string, string> = {};
  for (const id of unmeasuredNow) um[id] = s.unmeasured?.[id] ?? now.toISOString();
  s.unmeasured = um;
  if (!regressed.length) { s.failSince = null; s.regressed = []; return { kind: 'none', why: unmeasuredNow.length ? `no measured regression (측정 못 함: ${unmeasuredNow.join(', ')})` : 'no regression' }; }
  s.failSince ??= nowIso; s.regressed = [...regressed];
  const sha = s.sha!;
  // ④ card-only probes never move the host — when every regressed probe is one, the regression is one card
  const moving = regressed.filter(id => !cardOnly.has(id));
  if (!moving.length) return { kind: 'card-only', sha, probes: regressed, why: `${regressed.join(', ')} 은(는) 카드만(on_fail: card) — 되돌리지 않음` };
  if (s.rollbacks.filter(r => r.from === sha).length >= p.rollbacksPerShaMax) return { kind: 'limit', sha, probes: moving, why: `${sha} was rolled back ${p.rollbacksPerShaMax}× already — not again` };
  if (!b.previousSha || b.previousSha !== s.prevSha) return { kind: 'no-target', sha, probes: moving, why: `install.json previous (${b.previousDir ?? 'none'}) is not the build watched healthy (${s.prevSha})` };
  // ③ never onto a build the canary did not see healthy (a probe failing on it · rolled back from it before)
  if (!healthyBuild(s, s.prevSha)) {
    const last = lastHealthyBuild(s, [sha, s.prevSha]);
    return { kind: 'no-target', sha, probes: moving, why: `이전 빌드 ${s.prevSha} 는 캐너리가 건강하게 본 적 없는 판(${(s.bad ?? []).includes(s.prevSha!) ? '전에 되돌렸던 판' : `실패 탐침 ${Object.entries(s.readings[s.prevSha!] ?? {}).filter(([, r]) => r.ok === false).map(([id]) => id).join(',') || '기록 없음'}`}) — 마지막 건강한 판 ${last ?? '모름'}` };
  }
  // Only a freshly confirmed regression with an eligible target reaches the rule node.
  const restartedAt = s.restarted?.[sha];
  const remainingMs = restartedAt ? p.restartSettleMin * MIN - (now.getTime() - Date.parse(restartedAt)) : p.restartSettleMin * MIN;
  const rung = await recoveryRung(restartedAt, remainingMs, recoveryPolicyPath);
  if (rung.choice === 'restart' && !restartedAt) return { kind: 'restart', sha, probes: moving };
  if (rung.choice === 'wait') {
    const why = restartedAt
      ? `Waiting ${p.restartSettleMin} min to re-probe ${moving.join(', ')} after restart at ${restartedAt.slice(11, 16)}Z`
      : `Waiting before restart for ${moving.join(', ')}: ${rung.rationale}`;
    return { kind: 'none', why };
  }
  if (rung.choice === 'rollback' && restartedAt && remainingMs <= 0) return { kind: 'rollback', from: sha, to: s.prevSha!, probes: moving };
  throw new Error(`Canary recovery decision refused: ${rung.rationale}`);
}

const ACTIVE_WORKER_STATUSES: ReadonlySet<CanaryWorkerStatus> = new Set(['queued', 'running', 'held']);

/** Idempotently enqueue or reuse a canary regression/ladder worker job keyed by `<sha>:<action>`. Mutates `s`. */
export function enqueueCanaryWorkerJob(
  s: CanaryState,
  spec: { readonly action: CanaryWorkerAction; readonly sha: string; readonly targetSha: string | null; readonly probes: readonly string[]; readonly why: string },
  now: Date,
): CanaryWorkerJob {
  const nowIso = now.toISOString();
  const id = `${spec.sha}:${spec.action}`;
  const w = s.worker ?? emptyWorkerState();
  const idx = w.jobs.findIndex(j => j.id === id);
  const existing = idx >= 0 ? w.jobs[idx] : undefined;
  if (existing && ACTIVE_WORKER_STATUSES.has(existing.status)) {
    const updated: CanaryWorkerJob = { ...existing, probes: [...spec.probes], why: spec.why, targetSha: spec.targetSha, updatedAt: nowIso };
    s.worker = { ...w, jobs: w.jobs.map((j, i) => (i === idx ? updated : j)) };
    return updated;
  }
  const job: CanaryWorkerJob = {
    id, action: spec.action, sha: spec.sha, targetSha: spec.targetSha, probes: [...spec.probes],
    status: 'queued', queuedAt: nowIso, updatedAt: nowIso, attempts: existing?.attempts ?? 0, why: spec.why,
  };
  const rest = w.jobs.filter(j => j.id !== id);
  s.worker = { ...w, jobs: [...rest, job].slice(-KEEP_ROWS) };
  return job;
}

/** Update a canary worker job status and summary outcome. Mutates `s`. */
export function settleCanaryWorkerJob(
  s: CanaryState,
  id: string,
  update: { readonly status: CanaryWorkerStatus; readonly heldReason?: string; readonly resultLine?: string; readonly incrementAttempt?: boolean },
  now: Date,
): CanaryWorkerJob | null {
  const w = s.worker;
  if (!w) return null;
  const idx = w.jobs.findIndex(j => j.id === id);
  if (idx < 0) return null;
  const cur = w.jobs[idx]!;
  const nowIso = now.toISOString();
  const next: CanaryWorkerJob = {
    ...cur,
    status: update.status,
    updatedAt: nowIso,
    attempts: cur.attempts + (update.incrementAttempt ? 1 : 0),
    ...(update.heldReason !== undefined ? { heldReason: update.heldReason } : {}),
    ...(update.resultLine !== undefined ? { resultLine: update.resultLine } : {}),
  };
  s.worker = {
    jobs: w.jobs.map((j, i) => (i === idx ? next : j)),
    lastRunAt: nowIso,
    lastOutcome: update.resultLine ?? `${id}:${update.status}`,
  };
  return next;
}

/** Cancel open worker jobs that no longer target the current build. Mutates `s`. */
export function cancelSupersededWorkerJobs(s: CanaryState, activeSha: string | null, now: Date, reason: string): number {
  const w = s.worker;
  if (!w) return 0;
  let cancelled = 0;
  const nowIso = now.toISOString();
  const jobs = w.jobs.map(j => {
    if (!ACTIVE_WORKER_STATUSES.has(j.status) || (activeSha !== null && j.sha === activeSha)) return j;
    cancelled += 1;
    return { ...j, status: 'cancelled' as const, updatedAt: nowIso, resultLine: reason };
  });
  if (cancelled > 0) s.worker = { ...w, jobs, lastRunAt: nowIso, lastOutcome: reason };
  return cancelled;
}

/** The rollback landed (install.json names `to`): record it and switch the state to the rolled-back build. Mutates `s`. */
export function noteRollback(s: CanaryState, d: Extract<Decision, { kind: 'rollback' }>, now: Date): RollbackRow {
  const failSince = s.failSince ?? now.toISOString();
  const minutes = Math.max(0, Math.round((now.getTime() - Date.parse(failSince)) / MIN));
  const row: RollbackRow = { from: d.from, to: d.to, at: now.toISOString(), failSince, probes: [...d.probes], minutes, verdict: 'pending' };
  s.rollbacks.push(row);
  s.bad = [...new Set([...(s.bad ?? []), d.from])];
  s.sha = d.to; s.prevSha = d.from; s.origin = 'rollback'; s.swapAt = row.at; s.failSince = null; s.regressed = []; s.unmeasured = {}; s.lastFailToRollbackMin = minutes;
  return row;
}

/** Reverse a rollback verdict cleanly when `restore-build` restores the swapped build (`from`). Keeps `bad` (1 rollback per sha). Mutates `s`. */
export function noteRollbackReversed(s: CanaryState, now: Date, reason: string): RollbackRow | null {
  const last = s.rollbacks[s.rollbacks.length - 1];
  if (!last) return null;
  const nowIso = now.toISOString();
  const reversed: RollbackRow = { ...last, verdict: 'reversed', verdictAt: last.verdictAt ?? nowIso, reversedAt: nowIso, reversedReason: reason };
  s.rollbacks[s.rollbacks.length - 1] = reversed;
  s.sha = last.from;
  s.prevSha = last.to;
  s.origin = 'swap';
  s.swapAt = nowIso;
  s.failSince = null;
  s.regressed = [];
  s.unmeasured = {};
  cancelSupersededWorkerJobs(s, last.from, now, reason);
  return reversed;
}

/** KPIs: canary_fail_to_rollback_minutes = an open confirmed regression's age (0 when none) · false_rollbacks in the window. */
export function kpiOf(s: CanaryState, p: CanaryPolicy, now: Date): { canary_fail_to_rollback_minutes: number; false_rollbacks: number } {
  const open = s.failSince ? Math.max(0, Math.round((now.getTime() - Date.parse(s.failSince)) / MIN)) : 0;
  const from = now.getTime() - p.falseRollbackWindowH * 60 * MIN;
  return { canary_fail_to_rollback_minutes: open, false_rollbacks: s.rollbacks.filter(r => r.verdict === 'false' && Date.parse(r.verdictAt ?? r.at) >= from).length };
}

// ── cards (Korean: operations mail) ─────────────────────────────────────────────────────────────────────────────────
export interface SuspectRow { readonly pr: number; readonly sha: string; readonly title: string }
const suspectLines = (sus: readonly SuspectRow[] | null, prev: string, next: string, max: number): string[] => sus === null
  ? [`  용의자: main 기록을 못 읽었다 — git log --first-parent --oneline ${prev}..${next}`]
  : !sus.length ? ['  용의자: 범위에 squash PR 없음 (호스트·설정 변경?) — 레일 로그 확인']
    : [`  용의자 (${prev}..${next} --first-parent · ${sus.length}개 · 최신 먼저):`, ...sus.slice(0, max).map(x => `    #${x.pr} «${x.title.slice(0, 70)}» ${x.sha.slice(0, 12)}`), ...(sus.length > max ? [`    … 외 ${sus.length - max}`] : [])];

export function rollbackCard(i: { name: string; row: RollbackRow; swapAt: string | null; failed: ReadonlyArray<{ id: string; base: Reading | undefined; now: Reading | undefined }>;
  restarts: readonly string[]; suspects: readonly SuspectRow[] | null; suspectsMax: number; undo: string; holdHint: string; restartedAt?: string | null }): string {
  const sinceSwap = i.swapAt ? Math.round((Date.parse(i.row.at) - Date.parse(i.swapAt)) / MIN) : null;
  return [
    `[${i.name} → OP · 자동 되돌림] 설치 빌드 ${i.row.from} → ${i.row.to} 로 되돌렸다${sinceSwap !== null ? ` (교체 후 ${sinceSwap}분` : ' ('}· 실패 확인 후 ${i.row.minutes}분).`,
    ...i.failed.map(f => `  ✗ ${f.id}: 이전 빌드 ${f.base?.detail ?? '?'} → 지금 ${f.now?.detail ?? '?'}`),
    // RAIL-CANARY-ATTRIBUTION ⑤: why it is this build's fault — passed before the swap, failing after it, still failing after a restart
    `  귀속: 교체 ${i.swapAt?.slice(11, 16) ?? '?'}Z 전 이전 빌드에서 통과 · 교체 뒤 시작한 실패${i.restartedAt ? ` · 재기동(${i.restartedAt.slice(11, 16)}Z) 뒤 재탐침에도 빨강` : ''}`,
    `  재기동: ${i.restarts.join(' · ') || '없음'}`,
    ...suspectLines(i.suspects, i.row.to, i.row.from, i.suspectsMax),
    `  취소(새 빌드 다시 설치): ${i.undo} · 같은 빌드는 다시 자동으로 되돌리지 않는다 — main 을 고친(revert PR) 뒤 다음 레일 · 자동 되돌림 멈춤: ${i.holdHint}`,
  ].join('\n');
}

export function handoverCard(i: { name: string; d: Exclude<Decision, { kind: 'none' } | { kind: 'rollback' } | { kind: 'restart' }>; readings: Readonly<Record<string, Reading>>; undo: string; suspects: readonly SuspectRow[] | null; prev: string | null; suspectsMax: number; load?: string }): string {
  const probeLine = (ids: readonly string[]) => ids.map(id => `${id} ${i.readings[id]?.detail ?? '?'}`).join(' · ');
  if (i.d.kind === 'false-rollback') {
    const r = i.d.row;
    return [`[${i.name} → OP · 되돌림 효과 없음] ${r.from} → ${r.to} 되돌림 뒤에도 ${i.d.probes.join(', ')} 가 실패한다 — 빌드가 원인이 아니었다(거짓 되돌림).`,
      `  지금: ${probeLine(i.d.probes)}`, `  새 빌드로 돌아가려면: ${i.undo} · 원인은 호스트·설정·바깥(GitHub·els 서버) 쪽을 본다`].join('\n');
  }
  if (i.d.kind === 'unmeasured') {
    return [`[${i.name} → OP · 측정 불가 — 부하?] 빌드 ${i.d.sha} 교체 뒤 감시 창 동안 ${i.d.probes.join(', ')} 를 재지 못했다 — 회귀가 측정되지 않아 되돌리지 않았다.`,
      `  지금: ${probeLine(i.d.probes)}${i.load ? ` · ${i.load}` : ''}`,
      `  판단: 호스트 부하(uptime) 를 먼저 본다 · 손으로 재기: eln side ls --json · 빌드 탓이 맞으면: eln self-update --rollback`].join('\n');
  }
  const head = i.d.kind === 'limit'
    ? `[${i.name} → OP · 되돌림 안 함 · 한도] 빌드 ${i.d.sha} 가 또 회귀했다 — 이 빌드는 이미 한 번 되돌렸다(빌드당 1회).`
    : i.d.kind === 'card-only'
      ? `[${i.name} → OP · 회귀 · 카드만] 빌드 ${i.d.sha} — ${i.d.why}.`
      : `[${i.name} → OP · 되돌림 안 함 · 대상 불명] 빌드 ${i.d.sha} 회귀 — ${i.d.why}.`;
  return [head, `  실패: ${probeLine(i.d.probes)}`, ...(i.prev ? suspectLines(i.suspects, i.prev, i.d.sha, i.suspectsMax) : []),
    `  판단: main 을 고치거나(revert PR) 레일 HOLD · 손으로 되돌리기: eln self-update --rollback`].join('\n');
}

/** «{a} {b}» templates of the pack: {stateRoot} {installRoot} {hqRepo} {uid} {date} (UTC yyyymmdd) · argv item `{eln}` = this build's CLI. */
export interface TemplateVars { readonly stateRoot: string; readonly installRoot: string; readonly hqRepo: string; readonly uid: string; readonly eln: readonly string[] }
export function expand(t: string, v: TemplateVars, now: Date): string {
  return t.replaceAll('{stateRoot}', v.stateRoot).replaceAll('{installRoot}', v.installRoot).replaceAll('{hqRepo}', v.hqRepo).replaceAll('{uid}', v.uid)
    .replaceAll('{date}', now.toISOString().slice(0, 10).replace(/-/gu, ''));
}
export const expandArgv = (argv: readonly string[], v: TemplateVars, now: Date): string[] => argv.flatMap(a => (a === '{eln}' ? [...v.eln] : [expand(a, v, now)]));
