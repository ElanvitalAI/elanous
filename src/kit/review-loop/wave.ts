import { runCaptain } from '../grid/captain.js';
import { envelopeId, parseEnvelope, type WorkEnvelope } from '../grid/envelope.js';
import {
  assignReview,
  recordReviewResult,
  requestReview,
  startReviewRun,
  type ReviewIo,
} from '../stage-ledger/review.js';

export interface ReviewWavePr {
  readonly pr: number;
  readonly branch: string;
  readonly head: string;
  readonly authorMaker: string;
  readonly scope?: string;
  readonly cell?: string;
}

export interface ReviewerBrain {
  readonly id: string;
  readonly maker: string;
}

export interface ReaderReviewOutput {
  readonly reviewed: boolean;
  readonly verdict: 'PASS' | 'FAIL' | 'incomplete';
  readonly coreFindings: readonly string[];
  readonly edgeFindings: readonly string[];
  readonly securityFindings?: readonly string[];
  readonly rationale: string;
  readonly answeredBy: {
    readonly provider: string;
    readonly model: string;
    readonly maker: string;
  };
}

export interface ThirdReviewerDecision {
  readonly readers: readonly [
    { readonly id: string; readonly maker: string; readonly verdict: string; readonly coreFindings: readonly string[]; readonly rationale: string },
    { readonly id: string; readonly maker: string; readonly verdict: string; readonly coreFindings: readonly string[]; readonly rationale: string },
  ];
  readonly decider: {
    readonly id: string;
    readonly maker: string;
    readonly verdict: 'PASS' | 'FAIL';
    readonly coreFindings: readonly string[];
    readonly rationale: string;
  };
}

export interface ReviewWaveItemResult {
  readonly pr: number;
  readonly head: string;
  readonly authorMaker: string;
  readonly reviewer: string | null;
  readonly reviewerMaker: string | null;
  readonly verdict: 'PASS' | 'FAIL' | null;
  readonly coreFindings: readonly string[];
  readonly edgeFindings: readonly string[];
  readonly staleHead: boolean;
  readonly disagreement?: ThirdReviewerDecision;
  readonly receiptWritten: boolean;
  readonly reason: string;
}

export interface ReviewWaveResult {
  readonly results: readonly ReviewWaveItemResult[];
  readonly done: number;
  readonly stuck: number;
}

export type ReviewOnceFn = (req: {
  readonly pr: number;
  readonly branch: string;
  readonly head: string;
  readonly authorMaker: string;
  readonly reviewer: ReviewerBrain;
  readonly role: 'primary' | 'second' | 'third';
  readonly disagreementContext?: {
    readonly first: ReaderReviewOutput;
    readonly second: ReaderReviewOutput;
  };
}) => Promise<ReaderReviewOutput>;

export interface RunReviewWaveOptions {
  readonly prs: readonly ReviewWavePr[];
  readonly reviewers: readonly ReviewerBrain[];
  readonly places?: number;
  readonly now?: () => number;
  readonly currentHead: (pr: number) => string | Promise<string>;
  readonly reviewOnce: ReviewOnceFn;
  readonly reviewIo: ReviewIo;
  readonly actor?: string;
  /** When true (default), consult a second independent reader when available so core-finding disagreements are caught and resolved. */
  readonly twoReaders?: boolean;
}

const normMaker = (maker: string | undefined): string => (maker ?? '').trim().toLowerCase();

function isIndependentMaker(authorMaker: string, reviewerMaker: string): boolean {
  const a = normMaker(authorMaker);
  const r = normMaker(reviewerMaker);
  return Boolean(a && a !== '?' && r && r !== '?' && a !== r);
}

function normalizeFindings(findings: readonly string[]): string[] {
  return [...new Set(findings.map((f) => f.trim().toLowerCase()).filter(Boolean))].sort();
}

export function coreFindingsDisagree(first: ReaderReviewOutput, second: ReaderReviewOutput): boolean {
  if ((first.verdict === 'PASS') !== (second.verdict === 'PASS')) return true;
  const a = normalizeFindings(first.coreFindings);
  const b = normalizeFindings(second.coreFindings);
  if (a.length !== b.length) return true;
  return a.some((item, idx) => item !== b[idx]);
}

function makeReviewEnvelope(pr: ReviewWavePr, reviewerId: string): WorkEnvelope {
  const raw: WorkEnvelope = {
    schema: 'grid-envelope@1',
    kind: 'pr-review',
    verb: 'verify',
    gives: 'data',
    do: `Static review of pull request #${pr.pr} at head ${pr.head}.`,
    done: [{ id: 'D1', text: `Verdict recorded on exact head ${pr.head}.` }],
    inputs: [],
    write: [],
    skills: [],
    brain: reviewerId,
    limits: { minutes: 15, gb: 1, tries: 1 },
    about: pr.head,
    result: 'review-verdict',
    never: ['Do not use GitHub credentials or mutate the repository.'],
    ask: 'none',
  };
  const parsed = parseEnvelope(raw);
  if (!parsed.ok) {
    throw new Error(`invalid review envelope for PR #${pr.pr}: ${parsed.errors.join('; ')}`);
  }
  return parsed.envelope;
}

/**
 * Run a concurrent captain-led review wave across multiple PRs.
 * Enforces maker independence, head-move invalidation, 3rd-reviewer disagreement resolution,
 * and HQ-owned writing through the review door (ReviewIo).
 */
export async function runReviewWave(opts: RunReviewWaveOptions): Promise<ReviewWaveResult> {
  const now = opts.now ?? Date.now;
  const actor = opts.actor ?? 'HQ';
  const twoReaders = opts.twoReaders !== false;
  const places = opts.places ?? Math.max(1, opts.prs.length);
  const byEnvelope = new Map<string, { pr: ReviewWavePr; reviewers: ReviewerBrain[] }>();
  const envelopes: WorkEnvelope[] = [];
  const resultsByPr = new Map<number, ReviewWaveItemResult>();

  for (const pr of opts.prs) {
    const independent = opts.reviewers.filter((r) => isIndependentMaker(pr.authorMaker, r.maker));
    const primary = independent[0];
    const env = makeReviewEnvelope(pr, primary?.id ?? 'unassigned');
    envelopes.push(env);
    byEnvelope.set(envelopeId(env), { pr, reviewers: independent });
  }

  const settleOutcome = (id: string, pr: ReviewWavePr, result: ReviewWaveItemResult, ok: boolean): string => {
    resultsByPr.set(pr.pr, result);
    return `GRID_RECEIPT ${id}\nD1 ${ok ? 'proven' : 'not-done'} ${result.reason}\nGRID_END`;
  };

  const captainSummary = await runCaptain({
    lease: {
      batch: `review-wave-${now()}`,
      captain: 'review-wave-captain',
      until: now() + 30 * 60_000,
      envelopes,
    },
    places,
    now,
    renew: () => now() + 30 * 60_000,
    settle: (receipt) => (receipt.complete ? 'taken' : 'stuck'),
    batch: async (group) => {
      const answers = [];
      for (const env of group) {
        const id = envelopeId(env);
        const entry = byEnvelope.get(id)!;
        const { pr, reviewers } = entry;
        const failResult = (reason: string, staleHead = false): ReviewWaveItemResult => ({
          pr: pr.pr,
          head: pr.head,
          authorMaker: pr.authorMaker,
          reviewer: null,
          reviewerMaker: null,
          verdict: null,
          coreFindings: [],
          edgeFindings: [],
          staleHead,
          receiptWritten: false,
          reason,
        });

        if (!reviewers.length) {
          answers.push({ envelope: id, reply: settleOutcome(id, pr, failResult('no independent reviewer maker available'), false) });
          continue;
        }
        if ((await opts.currentHead(pr.pr)) !== pr.head) {
          answers.push({ envelope: id, reply: settleOutcome(id, pr, failResult('head moved before reading', true), false) });
          continue;
        }

        const primary = reviewers[0]!;
        const first = await opts.reviewOnce({
          pr: pr.pr,
          branch: pr.branch,
          head: pr.head,
          authorMaker: pr.authorMaker,
          reviewer: primary,
          role: 'primary',
        });

        if ((await opts.currentHead(pr.pr)) !== pr.head) {
          answers.push({ envelope: id, reply: settleOutcome(id, pr, failResult('head moved during reading', true), false) });
          continue;
        }
        if (!first.reviewed || first.verdict === 'incomplete' || !isIndependentMaker(pr.authorMaker, first.answeredBy.maker)) {
          answers.push({
            envelope: id,
            reply: settleOutcome(id, pr, failResult('primary review incomplete or same-maker answer'), false),
          });
          continue;
        }

        let finalVerdict: 'PASS' | 'FAIL' = first.verdict;
        let finalCore = [...first.coreFindings];
        let finalEdge = [...first.edgeFindings];
        let finalSecurity = [...(first.securityFindings ?? [])];
        let decidingReviewer = primary;
        let decidingModel = first.answeredBy.model;
        let decidingMaker = first.answeredBy.maker;
        let disagreement: ThirdReviewerDecision | undefined;
        let receiptReason = `verdict=${finalVerdict} head=${pr.head} reviewer=${primary.id} (${decidingMaker})`;

        const secondReviewer = twoReaders ? reviewers.find((r) => r.id !== primary.id) : undefined;
        if (secondReviewer) {
          const second = await opts.reviewOnce({
            pr: pr.pr,
            branch: pr.branch,
            head: pr.head,
            authorMaker: pr.authorMaker,
            reviewer: secondReviewer,
            role: 'second',
          });
          if ((await opts.currentHead(pr.pr)) !== pr.head) {
            answers.push({ envelope: id, reply: settleOutcome(id, pr, failResult('head moved during second reading', true), false) });
            continue;
          }
          if (!second.reviewed || second.verdict === 'incomplete' || !isIndependentMaker(pr.authorMaker, second.answeredBy.maker)) {
            answers.push({
              envelope: id,
              reply: settleOutcome(id, pr, failResult('second review incomplete or same-maker answer'), false),
            });
            continue;
          }

          if (coreFindingsDisagree(first, second)) {
            const thirdReviewer = reviewers.find((r) => r.id !== primary.id && r.id !== secondReviewer.id);
            if (!thirdReviewer) {
              answers.push({
                envelope: id,
                reply: settleOutcome(id, pr, failResult('core finding disagreement with no third independent reviewer'), false),
              });
              continue;
            }
            const third = await opts.reviewOnce({
              pr: pr.pr,
              branch: pr.branch,
              head: pr.head,
              authorMaker: pr.authorMaker,
              reviewer: thirdReviewer,
              role: 'third',
              disagreementContext: { first, second },
            });
            if ((await opts.currentHead(pr.pr)) !== pr.head) {
              answers.push({ envelope: id, reply: settleOutcome(id, pr, failResult('head moved during third-reviewer tie-break', true), false) });
              continue;
            }
            if (!third.reviewed || third.verdict === 'incomplete' || !isIndependentMaker(pr.authorMaker, third.answeredBy.maker)) {
              answers.push({
                envelope: id,
                reply: settleOutcome(id, pr, failResult('third-reviewer tie-break incomplete or same-maker answer'), false),
              });
              continue;
            }

            finalVerdict = third.verdict;
            finalCore = [...third.coreFindings];
            finalEdge = [...new Set([...first.edgeFindings, ...second.edgeFindings, ...third.edgeFindings])];
            finalSecurity = [...new Set([...(first.securityFindings ?? []), ...(second.securityFindings ?? []), ...(third.securityFindings ?? [])])];
            decidingReviewer = thirdReviewer;
            decidingModel = third.answeredBy.model;
            decidingMaker = third.answeredBy.maker;
            disagreement = {
              readers: [
                { id: primary.id, maker: first.answeredBy.maker, verdict: first.verdict, coreFindings: first.coreFindings, rationale: first.rationale },
                { id: secondReviewer.id, maker: second.answeredBy.maker, verdict: second.verdict, coreFindings: second.coreFindings, rationale: second.rationale },
              ],
              decider: {
                id: thirdReviewer.id,
                maker: decidingMaker,
                verdict: finalVerdict,
                coreFindings: finalCore,
                rationale: third.rationale,
              },
            };
            receiptReason = `disagreement resolved by ${thirdReviewer.id} (${decidingMaker}): ${third.rationale}`;
          }
        }

        // Final head check immediately before HQ writes through the present review door.
        if ((await opts.currentHead(pr.pr)) !== pr.head) {
          answers.push({ envelope: id, reply: settleOutcome(id, pr, failResult('head moved before HQ wrote verdict', true), false) });
          continue;
        }

        const ts = new Date(now());
        requestReview(opts.reviewIo, {
          pr: pr.pr,
          head: pr.head,
          actor,
          via: 'review-loop',
          scope: pr.scope,
          cell: pr.cell,
          reason: receiptReason,
        }, ts);
        assignReview(opts.reviewIo, {
          pr: pr.pr,
          head: pr.head,
          actor,
          via: 'review-loop',
          reviewer: decidingReviewer.id,
          engine: decidingReviewer.id,
          slotToken: null,
        }, ts);
        startReviewRun(opts.reviewIo, {
          pr: pr.pr,
          head: pr.head,
          actor,
          via: 'review-loop',
          reviewer: decidingReviewer.id,
          engine: decidingReviewer.id,
          slotToken: null,
          pid: null,
        }, ts);
        const written = recordReviewResult(opts.reviewIo, {
          pr: pr.pr,
          head: pr.head,
          actor,
          via: 'review-loop',
          reviewer: decidingReviewer.id,
          model: decidingModel,
          reviewed: true,
          verdict: finalVerdict,
          must: finalCore,
          edge: finalEdge,
          securityFindings: finalSecurity,
          reason: receiptReason,
        }, ts);

        const res: ReviewWaveItemResult = {
          pr: pr.pr,
          head: pr.head,
          authorMaker: pr.authorMaker,
          reviewer: decidingReviewer.id,
          reviewerMaker: decidingMaker,
          verdict: finalVerdict,
          coreFindings: finalCore,
          edgeFindings: finalEdge,
          staleHead: false,
          ...(disagreement ? { disagreement } : {}),
          receiptWritten: written.ok,
          reason: receiptReason,
        };
        answers.push({ envelope: id, reply: settleOutcome(id, pr, res, written.ok) });
      }
      return answers;
    },
  });

  return {
    results: opts.prs.map((p) => resultsByPr.get(p.pr)!),
    done: captainSummary.done,
    stuck: captainSummary.stuck,
  };
}
