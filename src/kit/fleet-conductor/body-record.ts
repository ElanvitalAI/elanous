// BODY-BRAIN-RECORD: which body with which brain finished its work. One table read from the conductor's own batch records (nothing is stored
// twice): a run is one goal of one finished batch. Judging these rows (grades) is another step — this only says what was measured.
import type { ExecutionPath, GoalOutcome } from './execution-yield.js';

/** What became of a run. `empty` = its task named no failure to work on, so any brain would end the same way. `environment`, `returned` and `lost` say nothing about the body: it never got to work, or its host went away. */
export type RunResult = 'done' | 'continue' | 'failed' | 'nothing' | 'empty' | 'environment' | 'returned' | 'lost';
export interface RunBrain { readonly payer: string; readonly model: string | null; /** the receipt names it (false = only what was asked for) */ readonly proven: boolean }
export interface BodyRun {
  readonly graphRunId?: string; readonly stageTimings?: readonly import('../../worker/child-harness-graph.js').CapsuleStageTiming[];
  readonly goal: string; readonly batch: string; readonly host: string; readonly body: ExecutionPath; readonly brain: RunBrain | null;
  /** the subscription's short name, never a mail or an id */ readonly account: string | null;
  readonly version: string | null; readonly at: string; readonly endedAt: string; readonly minutes: number | null; readonly peakRssMb: number | 'unmeasured'; readonly toolCalls: number | 'unmeasured'; readonly firstReviewCoreCount: number | 'unmeasured';
  readonly work: 'implement' | 'scene'; readonly result: RunResult; /** the autopsy's class for it, else its named cause */ readonly cause: string; readonly why: string; readonly pr: number | null; readonly landed: boolean | null;
  /** the batch that tried this goal before */ readonly after: string | null; /** where the body's own output lies */ readonly evidence: string }
export interface RecordedBatch {
  readonly id: string; readonly host: string; readonly at: string; readonly finishedAt?: string; readonly state: string; readonly executionPath?: ExecutionPath;
  readonly brain?: { readonly payer: string; readonly model?: string; readonly account?: string }; readonly brainRan?: string; readonly account?: string | null;
  readonly version?: { readonly sha: string }; readonly outcomes?: readonly GoalOutcome[]; readonly produced?: Readonly<Record<string, string>> }
export interface BodyRecordFacts {
  /** the goal's kind by its id (a stored kind may be wrong) */ readonly kindOf: (goal: string) => string;
  /** receipt name → payer and model · null = not a brain the catalog knows */ readonly brainOf: (ran: string) => { payer: string; model: string | null } | null;
  /** is the PR on main? null = unread */ readonly merged: (pr: number) => boolean | null;
  /** does this reason say the body had no working environment? */ readonly environment?: (reason: string) => boolean;
  /** the task's own record held nothing to work on (asked for failed runs only) */ readonly emptyTask?: (goal: string) => boolean;
  /** files a landed PR changed · null = unread */ readonly files: (pr: number) => readonly string[] | null;
  /** core finding count of the PR's first completed review · null = unread or unreviewed */ readonly firstReviewCoreCount?: (pr: number) => number | null }

const DONE = new Set(['pr', 'closed-with-evidence']);
const NOTHING = new Set(['no-change', 'verified-elsewhere', 'product-finding', 'past-promise']);
// The host had no usable tree, or our own check turned the run away (12-22: 38 of 65 agy «failures» were these two).
const ENVIRONMENT = new Set(['environment', 'worktree', 'preflight']);
function resultOf(o: GoalOutcome, batchState: string, f: BodyRecordFacts): RunResult {
  if (!DONE.has(o.class) && f.environment?.(o.reason)) return 'environment';   // rows older than the harvest that tells them apart
  // Nothing committed by a body that says it did not finish is a failed run, not «nothing to do» (12-22: 24 subagent rows).
  if (o.class === 'no-change' && o.reason.startsWith('incomplete')) return 'failed';
  if (o.class === 'continue' || o.class === 'handed-over') return 'continue';
  if (DONE.has(o.class)) return 'done';
  if (NOTHING.has(o.class)) return 'nothing';
  if (o.class === 'lost') return batchState === 'refused' ? 'returned' : 'lost';
  if (batchState === 'refused' && o.class !== 'environment') return 'returned';
  return ENVIRONMENT.has(o.class) ? 'environment' : 'failed';
}

/** The class says what the conductor did next. Where it knows none, the named cause says why (12-25: 157 failures stood as «unclassified», and half had a name). */
const causeName = (o: GoalOutcome): string => o.failureClass !== undefined && o.failureClass !== 'unclassified' ? o.failureClass
  : o.cause !== undefined && o.cause !== 'unnamed' ? o.cause : o.failureClass ?? o.class;

/** A cell whose code was already on main ends as a PR of scenes only: that is scene work, whatever the goal was called. */
export const scenesOnly = (files: readonly string[]): boolean => files.length > 0 && files.every(f => f.startsWith('src/ux-sim/') || /\.test\.tsx?$/.test(f));

function brainOf(b: RecordedBatch, o: GoalOutcome, f: BodyRecordFacts): RunBrain | null {
  const ran = o.brainRan ?? b.brainRan;
  // The relay door names HQ's session, not a brain: HQ thinks with the brain that was asked for.
  const known = ran && !/^(?:acp-)?hq\b/.test(ran) ? f.brainOf(ran) : null;
  if (known) return { payer: known.payer, model: b.brain?.payer === known.payer ? b.brain.model ?? known.model : known.model, proven: true };
  return b.brain ? { payer: b.brain.payer, model: b.brain.model ?? null, proven: false } : null;
}

export function bodyRuns(batches: readonly RecordedBatch[], since: string, f: BodyRecordFacts): BodyRun[] {
  const last = new Map<string, string>(); const out: BodyRun[] = [];
  for (const b of [...batches].sort((x, y) => x.at.localeCompare(y.at))) {
    for (const o of b.outcomes ?? []) {
      const after = last.get(o.goal) ?? null; last.set(o.goal, b.id);
      if (!b.finishedAt || b.finishedAt < since || !b.executionPath) continue;
      const pr = Number(/^pr:(\d+)$/.exec(b.produced?.[o.goal] ?? '')?.[1] ?? /^Shipped to PR #(\d+)/.exec(o.reason)?.[1]) || null;
      const landed = pr === null ? null : f.merged(pr);
      const files = pr !== null && landed ? f.files(pr) : null;
      // A PR on record is a finished run, whatever the autopsy read in its last words (12-22: 14 finished runs were filed as refusals).
      const measuredAs = pr !== null ? 'done' : resultOf(o, b.state, f); const result = measuredAs === 'failed' && f.emptyTask?.(o.goal) ? 'empty' : measuredAs;
      const reviewCore = pr === null ? null : f.firstReviewCoreCount?.(pr);
      out.push({ ...(o.graphRunId ? { graphRunId: o.graphRunId } : {}), ...(o.stageTimings ? { stageTimings: o.stageTimings } : {}), goal: o.goal, batch: b.id, host: b.host, body: b.executionPath, brain: brainOf(b, o, f), account: b.brain?.account ?? b.account ?? null, version: b.version?.sha ?? null,
        at: b.at, endedAt: b.finishedAt, minutes: o.wallMin, peakRssMb: typeof o.peakRssMb === 'number' && Number.isFinite(o.peakRssMb) && o.peakRssMb >= 0 ? o.peakRssMb : 'unmeasured',
        toolCalls: typeof o.toolCalls === 'number' && Number.isFinite(o.toolCalls) && o.toolCalls >= 0 ? o.toolCalls : 'unmeasured',
        firstReviewCoreCount: typeof reviewCore === 'number' && Number.isFinite(reviewCore) && reviewCore >= 0 ? reviewCore : 'unmeasured',
        work: f.kindOf(o.goal) === 'sim-scene' || (files && scenesOnly(files)) ? 'scene' : 'implement',
        result, cause: causeName(o), why: o.reason, pr, landed, after, evidence: `${b.host}:fleet-work/${b.id}/` });
    }
  }
  return out;
}

/** The versions HQ installed from one on (the newest alone, or an older one and all after it), and when the first install ended. */
export interface InstallMark { readonly shas: readonly string[]; readonly at: string }
/** The runs since an install only (대표 12-22: a rate counts from the latest install, never the pile): by the version their batch is pinned
 *  to, else by their start. */
export const runsOfInstall = (runs: readonly BodyRun[], install: InstallMark): BodyRun[] =>
  runs.filter(r => r.version ? install.shas.some(s => r.version!.startsWith(s) || s.startsWith(r.version!)) : r.at >= install.at);

/** Has this row measured its body? Runs that never worked say nothing. */
export const measured = (r: BodyRow): boolean => r.results.done + r.results.failed > 0;

export interface BodyRow { readonly body: ExecutionPath; readonly payer: string; readonly model: string | null; readonly work: BodyRun['work']; readonly results: Readonly<Record<RunResult, number>>;
  /** the failed runs by cause: «failed» alone does not say whether the body or its task was at fault */ readonly causes: Readonly<Record<string, number>>;
  /** different PRs these runs ended with · how many are on main (null = unread) */ readonly prs: number; readonly landed: number | null; readonly unproven: number;
  readonly medianMin: number | null; readonly last: { readonly at: string; readonly result: RunResult; readonly goal: string; readonly why: string; readonly evidence: string } }

/** One row per body × payer × model × kind of work. */
export function bodyTable(runs: readonly BodyRun[]): BodyRow[] {
  const groups = new Map<string, BodyRun[]>();
  for (const r of runs) { const k = JSON.stringify([r.body, r.brain?.payer ?? '', r.brain?.model ?? '', r.work]); groups.set(k, [...groups.get(k) ?? [], r]); }
  return [...groups.values()].map(rs => {
    const results: Record<RunResult, number> = { done: 0, continue: 0, failed: 0, nothing: 0, empty: 0, environment: 0, returned: 0, lost: 0 };
    const causes: Record<string, number> = {};
    for (const r of rs) { results[r.result]++; if (r.result === 'failed') causes[r.cause] = (causes[r.cause] ?? 0) + 1; }
    const prs = new Set(rs.flatMap(r => r.pr ?? [])); const read = rs.filter(r => r.pr !== null).every(r => r.landed !== null);
    const mins = rs.flatMap(r => r.result === 'done' || r.result === 'failed' ? r.minutes ?? [] : []).sort((a, b) => a - b);
    const last = [...rs].sort((a, b) => a.endedAt.localeCompare(b.endedAt)).at(-1)!; const first = rs[0]!;
    return { body: first.body, payer: first.brain?.payer ?? 'not recorded', model: first.brain?.model ?? null, work: first.work, results, causes, prs: prs.size,
      landed: read ? new Set(rs.flatMap(r => r.landed ? r.pr! : [])).size : null, unproven: rs.filter(r => r.brain && !r.brain.proven).length,
      medianMin: mins.length ? mins[Math.floor(mins.length / 2)]! : null, last: { at: last.endedAt, result: last.result, goal: last.goal, why: last.why.replace(/\s+/g, ' ').slice(0, 200), evidence: `${last.host}:${last.evidence}` } };
  }).sort((a, b) => a.body.localeCompare(b.body) || a.payer.localeCompare(b.payer) || a.work.localeCompare(b.work));
}
