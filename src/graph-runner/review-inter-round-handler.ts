// IMPLEMENT-REVIEW-SUBGRAPH-ONE slice 1 (0.4.10 P0 · owner TC) — `handler:review-inter-round` for graphs/units/review-inter-round.yaml.
// The inter-round verdict (REVIEW-INTER-ROUND-TRIAGE · src/kit/review-loop/inter-round.ts) as a graph node every body calls at the
// end of a review round, instead of each body judging convergence in its own code. No new vocabulary: the verdicts, thresholds and
// prescriptions are graphs/policies/review-inter-round.yaml; this file only adapts a round history to triageRound and the exit.
//   context.rounds        = rounds oldest first ({ head, reviewer, verdict, mustFix }) — a body's in-memory history
//   context.pr ⊕ stateRoot = no rounds passed → the PR's saved review-results rounds (readSavedRounds · the review door's files)
//   exit                  = the verdict · `unmeasured` when there is nothing to judge (never a guess)
// Consumers: the land train round cap (live.ts · via triageRound) and the self-implement review rework stop (orchestrator.ts ·
// via runReviewInterRoundUnit) — the fleet capsule, TA and Pod all run that stop inside si-pipeline.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { InProcessHandler, InProcessHandlerContext, InProcessHandlerResult } from './in-process-registry.js';
import {
  loadInterRoundPolicy, readSavedRounds, triageRound, type InterRoundInput, type InterRoundPolicy, type ReviewRoundIn, type RoundTriage,
} from '../kit/review-loop/inter-round.js';

export const REVIEW_INTER_ROUND_UNIT = resolve(import.meta.dir, '../../graphs/units/review-inter-round.yaml');
export const REVIEW_INTER_ROUND_HANDLER = 'review-inter-round';

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

/** One round as the unit reads it — anything unreadable is dropped, never invented. */
function roundOf(v: unknown, i: number): ReviewRoundIn | null {
  if (!isObj(v)) return null;
  return {
    head: typeof v.head === 'string' && v.head ? v.head : `round-${i}`,
    reviewer: typeof v.reviewer === 'string' ? v.reviewer : '',
    verdict: typeof v.verdict === 'string' ? v.verdict : '',
    mustFix: strs(v.mustFix),
    ...(num(v.diffChars) !== undefined ? { diffChars: num(v.diffChars) } : {}),
    ...(num(v.diffFiles) !== undefined ? { diffFiles: num(v.diffFiles) } : {}),
  };
}

/** The unit's context → triageRound input (null = nothing to judge). */
export function interRoundInputOf(context: Record<string, unknown>): InterRoundInput | null {
  const pr = num(context.pr) ?? 0;
  let rounds = Array.isArray(context.rounds) ? context.rounds.map(roundOf).filter((r): r is ReviewRoundIn => r !== null) : [];
  let rejected = strs(context.rejected);
  if (!rounds.length && pr > 0 && typeof context.stateRoot === 'string' && context.stateRoot) {
    const saved = readSavedRounds(pr, context.stateRoot);
    rounds = [...saved.rounds];
    rejected = [...rejected, ...(saved.rejected ?? [])];
  }
  if (!rounds.length) return null;
  return {
    pr, rounds, rejected,
    ...(num(context.prFiles) !== undefined ? { prFiles: num(context.prFiles) } : {}),
    ...(num(context.mainTouches) !== undefined ? { mainTouches: num(context.mainTouches) } : {}),
    ...(context.mainMergedSinceReview === true ? { mainMergedSinceReview: true } : {}),
    ...(Array.isArray(context.contractNames) ? { contractNames: strs(context.contractNames) } : {}),
  };
}

export interface ReviewInterRoundHandlerDeps {
  readonly policy?: () => InterRoundPolicy;
  readonly now?: () => Date;
}

export function createReviewInterRoundHandler(deps: ReviewInterRoundHandlerDeps = {}): InProcessHandler {
  return async (context: InProcessHandlerContext): Promise<InProcessHandlerResult> => {
    const envelope = isObj(context.input) ? context.input : {};
    const ctx = isObj(envelope.context) ? envelope.context : {};
    const evidence = (extra: Record<string, unknown>) => ({ handler: REVIEW_INTER_ROUND_HANDLER, ...extra });
    let policy: InterRoundPolicy;
    try { policy = (deps.policy ?? loadInterRoundPolicy)(); } catch (error) {
      return { ok: true, outcome: 'unmeasured', result: { verdict: 'unmeasured', why: 'review-inter-round policy unreadable' },
        evidence: evidence({ policyError: error instanceof Error ? error.message : String(error) }) };
    }
    const input = interRoundInputOf(ctx);
    const triage = input ? triageRound(input, policy, (deps.now ?? (() => new Date()))()) : null;
    if (!triage) {
      return { ok: true, outcome: 'unmeasured',
        result: { verdict: 'unmeasured', why: input ? `fewer than ${policy.fromRound} rounds` : 'no rounds' },
        evidence: evidence({ rounds: input?.rounds.length ?? 0 }) };
    }
    return { ok: true, outcome: triage.verdict,
      result: { verdict: triage.verdict, why: triage.why, prescription: triage.prescription, facts: triage.facts, findings: triage.findings },
      evidence: evidence({ pr: triage.pr, rounds: input!.rounds.length }) };
  };
}

export const reviewInterRoundHandler: InProcessHandler = createReviewInterRoundHandler();

export interface RoundVerdict {
  readonly verdict: RoundTriage['verdict'] | 'unmeasured';
  readonly why: string;
  readonly prescription?: RoundTriage['prescription'];
}

/** The unit result's prescription row, read field by field (a malformed row is dropped, never cast). */
function prescriptionOf(v: unknown): RoundTriage['prescription'] | undefined {
  if (!isObj(v)) return undefined;
  const { actor, door, verify, due, dueMin } = v;
  if (typeof actor !== 'string' || typeof door !== 'string' || typeof verify !== 'string' || typeof due !== 'string' || typeof dueMin !== 'number') return undefined;
  return { actor, door, verify, due, dueMin };
}

/** Run the unit through the production graph runner (one node · its own scratch root) and return its exit and result. */
export async function runReviewInterRoundUnit(context: Record<string, unknown>, opts: { runId?: string; handler?: InProcessHandler } = {}): Promise<RoundVerdict> {
  const { runGraph } = await import('./runner.js');
  const root = mkdtempSync(join(tmpdir(), 'review-inter-round-'));
  try {
    const state = await runGraph(REVIEW_INTER_ROUND_UNIT, {
      runId: opts.runId ?? `review-inter-round-${Date.now()}`,
      input: { ask: 'what does this review round decide', context, prior: {} },
      deps: { root, inProcessHandlers: { [REVIEW_INTER_ROUND_HANDLER]: opts.handler ?? reviewInterRoundHandler } },
    });
    const out = JSON.parse(String(state.nodes[0]?.output ?? '{}')) as { result?: Record<string, unknown> };
    const r = out.result ?? {};
    const exit = state.path.at(-1) ?? 'unmeasured';
    return {
      verdict: exit as RoundVerdict['verdict'],
      why: typeof r.why === 'string' ? r.why : '',
      ...(prescriptionOf(r.prescription) ? { prescription: prescriptionOf(r.prescription)! } : {}),
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** A self-implement run's in-memory review history (must-fix per round · undefined = the round was not reviewed) → unit rounds. */
export function selfImplementReviewRounds(history: ReadonlyArray<readonly string[] | undefined>, reviewer = ''): ReviewRoundIn[] {
  return history.flatMap((mustFix, i) => (mustFix ? [{ head: `round-${i}`, reviewer, verdict: mustFix.length ? 'fail' : 'pass', mustFix: [...mustFix] }] : []));
}

// ── INTER-ROUND-VERDICT-DRIVES-STOP (0.4.11 P0 · owner TC) ────────────────────────────────────────────────────────────────────
// #44650 ran the unit at the self-implement «unconvergeable» stop but only wrote its verdict into the detail line: a `continue`
// verdict was logged and the stop ran anyway (run-a5bcc544 · PR 0). The stop now consumes the verdict through this one rule; the
// numbers are graphs/policies/review-inter-round.yaml `stop_override` (single source).

export interface InterRoundStopPolicy {
  /** Rework rounds one `continue` verdict buys. */
  readonly continueExtraRounds: number;
  /** The rework budget `continue` verdicts may reach — never past it. */
  readonly hardCapRounds: number;
  /** A review stop with work and no PR opens a draft PR (never the salvage-branch-only stop). */
  readonly draftPrBeforeStop: boolean;
}

const REVIEW_INTER_ROUND_POLICY = resolve(import.meta.dir, '../../graphs/policies/review-inter-round.yaml');

let stopPolicyOverride: InterRoundStopPolicy | null = null;
/** Tests only: suites that pin the stop's other observations at the FIRST unconvergeable stop set `hardCapRounds: 0`. */
export function setInterRoundStopPolicyForTesting(policy: InterRoundStopPolicy | null): void { stopPolicyOverride = policy; }

/** Read `stop_override` — an unreadable block throws (the caller stops on a draft PR · never guesses a budget). */
export function loadInterRoundStopPolicy(path = REVIEW_INTER_ROUND_POLICY): InterRoundStopPolicy {
  if (stopPolicyOverride && path === REVIEW_INTER_ROUND_POLICY) return stopPolicyOverride;
  const doc = parseYaml(readFileSync(path, 'utf8')) as Record<string, unknown>;
  const block = isObj(doc?.stop_override) ? doc.stop_override : undefined;
  const extra = num(block?.continue_extra_rounds);
  const cap = num(block?.hard_cap_rounds);
  if (!block || extra === undefined || extra < 1 || cap === undefined || cap < 0) {
    throw new Error('review-inter-round: stop_override needs continue_extra_rounds >= 1 and hard_cap_rounds >= 0');
  }
  return { continueExtraRounds: Math.floor(extra), hardCapRounds: Math.floor(cap), draftPrBeforeStop: block.draft_pr_before_stop !== false };
}

export type InterRoundStopAction =
  | { readonly action: 'extend'; readonly effectiveMax: number; readonly why: string }
  | { readonly action: 'prove' | 'stop'; readonly draftPr: boolean; readonly why: string };

/** What the «unconvergeable» stop does with the round verdict: continue → one more round within the cap · prove → proof on a
 *  draft PR · anything else (or continue at the cap) → stop. `draftPr` = open a draft PR before stopping when none exists. */
export function decideInterRoundStop(input: { verdict: RoundVerdict['verdict']; effectiveMax: number; policy: InterRoundStopPolicy }): InterRoundStopAction {
  const { verdict, policy } = input;
  const current = Math.max(0, input.effectiveMax);
  if (verdict === 'continue') {
    const next = Math.min(policy.hardCapRounds, current + policy.continueExtraRounds);
    if (next > current) return { action: 'extend', effectiveMax: next, why: `verdict continue → rework budget ${current} → ${next} (cap ${policy.hardCapRounds})` };
    return { action: 'stop', draftPr: policy.draftPrBeforeStop, why: `verdict continue but the round cap ${policy.hardCapRounds} is reached` };
  }
  if (verdict === 'prove') return { action: 'prove', draftPr: true, why: 'verdict prove → the proof scene runs on the draft PR head' };
  return { action: 'stop', draftPr: policy.draftPrBeforeStop, why: `verdict ${verdict} → stop` };
}
