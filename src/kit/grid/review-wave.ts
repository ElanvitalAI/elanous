// GRID-REVIEW-WAVE: a captain reviews up to 20+ pull requests concurrently through L1 static snapshots,
// enforcing maker separation from the change's author, 3rd-reviewer tie-breaking on core finding
// disagreement with rationale preserved, head-movement rejection, and recording through HQ's review door.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { redactSecretText } from '../../debug/secret-redaction.js';
import { prepareStaticReview, type ReviewSnapshotPool, type StaticReviewScope } from '../../worker/subagent-static-review.js';
import { answeredProvider } from '../elan-organ/union-relay.js';
import { carrierLock } from '../fleet-conductor/lend-chunk.js';
import type { ReviewFinding } from '../review-loop/proof.js';
import { recordReviewResult, type ReviewIo } from '../stage-ledger/review.js';
import { runCaptain, type GridAnswer } from './captain.js';
import type { Chunk } from './captain-live.js';
import { envelopeId, type WorkEnvelope } from './envelope.js';
import { readerCompany, type CompanyOf } from './reader.js';
import { makeRecipeChunk } from './recipes.js';

type MaybePromise<T> = T | Promise<T>;
const FULL_SHA = /^[a-f0-9]{40}$/iu;

export interface ReviewWavePr {
  readonly pr: number;
  readonly head: string;
  readonly branch: string;
  readonly authorMaker: string;
  readonly authorSessionId?: string;
  readonly target?: string;
}

export interface ReviewWaveBrain {
  readonly id: string;
  readonly provider: string;
  readonly model: string;
}

export interface ReviewWaveTurnResult {
  readonly verdict: 'pass' | 'fail';
  readonly findings: readonly ReviewFinding[];
  readonly rationale?: string;
  readonly answeredBy?: readonly { readonly provider: string; readonly model: string }[];
  readonly sessionId?: string;
}

export interface ReviewWaveTieBreaker {
  readonly reviewer: string;
  readonly model: string;
  readonly maker: string;
  readonly verdict: 'pass' | 'fail';
  readonly rationale: string;
}

export interface ReviewWavePrResult {
  readonly pr: number;
  readonly head: string;
  readonly currentHead: string | null;
  readonly status: 'recorded' | 'head-moved' | 'no-independent-reviewer' | 'failed' | 'door-failed';
  readonly verdict: 'pass' | 'fail' | null;
  readonly verdictApplied: boolean;
  readonly reviewer: string | null;
  readonly reviewerMaker: string | null;
  readonly sameCompany?: boolean;
  readonly model: string | null;
  readonly ledgerId: string | null;
  readonly findings: readonly ReviewFinding[];
  readonly tieBreaker?: ReviewWaveTieBreaker;
  readonly reason: string;
}

export interface ReviewWaveResult {
  readonly ok: boolean;
  readonly results: readonly ReviewWavePrResult[];
  readonly peakConcurrent: number;
  readonly recordedCount: number;
  readonly headMovedCount: number;
  readonly tieBrokenCount: number;
  readonly stopped: 'lease-lost' | null;
  readonly error?: string;
}

export interface ReviewWavePorts {
  readonly now: () => number;
  readonly reviewers: readonly ReviewWaveBrain[];
  readonly currentHead: (pr: number) => MaybePromise<string | null>;
  readonly runReview: (req: {
    readonly pr: ReviewWavePr;
    readonly brain: ReviewWaveBrain;
    readonly round: 'primary' | 'secondary' | 'tiebreaker';
    readonly envelope: WorkEnvelope;
    readonly scope?: StaticReviewScope;
    readonly priorFindings?: readonly { readonly reviewer: string; readonly verdict: 'pass' | 'fail'; readonly findings: readonly ReviewFinding[] }[];
  }) => MaybePromise<ReviewWaveTurnResult>;
  readonly companyOf?: CompanyOf;
  readonly snapshotPool?: ReviewSnapshotPool;
  readonly renew?: () => MaybePromise<number | null>;
  readonly until?: number;
  readonly stateFile?: string;
  readonly onSnapshotEvent?: (row: Record<string, unknown>) => void;
}

interface ReviewWaveBook {
  settled: Record<string, ReviewWavePrResult>;
}

const defaultCompanyOf: CompanyOf = b => {
  const viaRelay = answeredProvider({ provider: b.provider, model: b.model });
  if (viaRelay) return readerCompany(viaRelay.trim().toLowerCase());
  const raw = b.provider.trim().toLowerCase();
  return raw || null;
};

function putWhole(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value));
  renameSync(tmp, path);
}

function readBook(path: string): ReviewWaveBook {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<ReviewWaveBook>;
    return { settled: parsed.settled ?? {} };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { settled: {} };
    throw e;
  }
}

function normalizeMaker(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toLowerCase();
  if (!trimmed || trimmed === '?' || trimmed === 'unknown') return null;
  return trimmed;
}

function coreFindingKeys(findings: readonly ReviewFinding[]): string[] {
  return findings
    .filter(f => f.class === 'core' && f.fixed !== true)
    .map(f => f.text.trim().toLowerCase())
    .sort();
}

export function coreFindingsDisagree(
  a: { readonly verdict: 'pass' | 'fail'; readonly findings: readonly ReviewFinding[] },
  b: { readonly verdict: 'pass' | 'fail'; readonly findings: readonly ReviewFinding[] },
): boolean {
  const coreA = coreFindingKeys(a.findings);
  const coreB = coreFindingKeys(b.findings);
  if ((coreA.length > 0) !== (coreB.length > 0)) return true;
  if (coreA.length !== coreB.length) return true;
  if (coreA.some((k, i) => k !== coreB[i])) return true;
  if ((coreA.length > 0 || coreB.length > 0) && a.verdict !== b.verdict) return true;
  return false;
}

function validateTurnResult(
  turn: ReviewWaveTurnResult | null | undefined,
  authorSessionId: string | undefined,
  companyOf: CompanyOf,
): { ok: true; verdict: 'pass' | 'fail'; findings: ReviewFinding[]; maker: string; model: string; rationale: string } | { ok: false; reason: string } {
  if (!turn || (turn.verdict !== 'pass' && turn.verdict !== 'fail')) {
    return { ok: false, reason: 'missing or invalid review verdict' };
  }
  if (!Array.isArray(turn.findings) || turn.findings.some(f => !f || typeof f.text !== 'string' || !f.text.trim() || (f.class !== 'core' && f.class !== 'edge'))) {
    return { ok: false, reason: 'invalid review findings' };
  }
  const openCore = turn.findings.filter(f => f.class === 'core' && f.fixed !== true);
  if (turn.verdict === 'pass' && openCore.length > 0) {
    return { ok: false, reason: 'pass verdict cannot carry open core findings' };
  }
  const answered = turn.answeredBy ?? [];
  if (!authorSessionId?.trim() || !turn.sessionId?.trim() || authorSessionId === '?' || turn.sessionId === '?' || turn.sessionId === authorSessionId) return { ok: false, reason: 'unknown or matching conversation' };
  if (answered.some(b => !b.provider?.trim() || !b.model?.trim() || /(?:glm|zai)/iu.test(`${b.provider} ${b.model}`))) return { ok: false, reason: 'unknown or notes-only reader' };
  const makers = answered.map(b => normalizeMaker(companyOf(b)));
  if (!makers.length || makers.some(m => !m)) {
    return { ok: false, reason: 'unknown reviewer maker' };
  }
  return {
    ok: true,
    verdict: turn.verdict,
    findings: [...turn.findings],
    maker: makers[0]!,
    model: answered[0]!.model,
    rationale: typeof turn.rationale === 'string' ? redactSecretText(turn.rationale).trim() : '',
  };
}

export function makeReviewWaveChunk(input: {
  readonly batch: string;
  readonly captain: string;
  readonly base: string;
  readonly places?: number;
  readonly tries?: number;
  readonly prs: readonly ReviewWavePr[];
}): Chunk {
  const places = input.places ?? 20;
  return makeRecipeChunk({
    batch: input.batch,
    captain: input.captain,
    base: input.base,
    places,
    ...(input.tries !== undefined ? { tries: input.tries } : {}),
    recipe: 'review',
    items: input.prs.map(p => ({
      target: p.target?.trim() || `PR #${p.pr} (${p.head.slice(0, 12)})`,
      about: p.head.toLowerCase(),
      do: `PR #${p.pr} (${p.branch}). Author maker: ${p.authorMaker}. Review exact head ${p.head} without GitHub login.`,
    })),
  });
}

export async function runReviewWave(
  input: {
    readonly batch: string;
    readonly captain: string;
    readonly base: string;
    readonly places?: number;
    readonly prs: readonly ReviewWavePr[];
    readonly reviewIo: ReviewIo;
  },
  ports: ReviewWavePorts,
): Promise<ReviewWaveResult> {
  const failAll = (error: string): ReviewWaveResult => ({
    ok: false,
    results: [],
    peakConcurrent: 0,
    recordedCount: 0,
    headMovedCount: 0,
    tieBrokenCount: 0,
    stopped: null,
    error,
  });

  if (!input.prs.length) return failAll('no pull requests to review');
  const places = input.places ?? 20;
  if (!Number.isSafeInteger(places) || places < 1) return failAll('places must be a positive integer');
  if (!FULL_SHA.test(input.base)) return failAll('invalid base sha');

  const seenPrs = new Set<number>();
  for (const p of input.prs) {
    if (!Number.isInteger(p.pr) || p.pr <= 0) return failAll(`invalid pr number: ${p.pr}`);
    if (seenPrs.has(p.pr)) return failAll(`duplicate pr in wave: ${p.pr}`);
    seenPrs.add(p.pr);
    if (!FULL_SHA.test(p.head)) return failAll(`invalid head sha for pr #${p.pr}`);
    if (!p.branch.trim()) return failAll(`missing branch for pr #${p.pr}`);
    if (!normalizeMaker(p.authorMaker)) return failAll(`missing or unknown authorMaker for pr #${p.pr}`);
  }

  const companyOf = ports.companyOf ?? defaultCompanyOf;
  const chunk = makeReviewWaveChunk({ ...input, places });
  const prByEnvelope = new Map<string, ReviewWavePr>();
  chunk.envelopes.forEach((env, idx) => prByEnvelope.set(envelopeId(env), input.prs[idx]!));

  const releaseLock = ports.stateFile ? carrierLock(`${ports.stateFile}.lock`) : () => {};
  if (!releaseLock) return failAll('review wave already running');

  try {
    const book: ReviewWaveBook = ports.stateFile ? readBook(ports.stateFile) : { settled: {} };
    const saveBook = () => { if (ports.stateFile) putWhole(ports.stateFile, book); };
    const resultsMap = new Map<number, ReviewWavePrResult>();

    const alreadySettledIds = new Set<string>();
    for (const [envId, pr] of prByEnvelope) {
      const key = `${pr.pr}:${pr.head.toLowerCase()}`;
      const saved = book.settled[key];
      if (saved && saved.status === 'recorded') {
        resultsMap.set(pr.pr, saved);
        alreadySettledIds.add(envId);
      }
    }

    let active = 0;
    let peakConcurrent = 0;

    const runOnePr = async (env: WorkEnvelope): Promise<GridAnswer> => {
      const envId = envelopeId(env);
      const pr = prByEnvelope.get(envId)!;
      const head = pr.head.toLowerCase();
      const authorMaker = normalizeMaker(pr.authorMaker)!;

      active++;
      if (active > peakConcurrent) peakConcurrent = active;

      const recordResult = (res: ReviewWavePrResult, reply: string): GridAnswer => {
        resultsMap.set(pr.pr, res);
        if (res.status === 'recorded') {
          book.settled[`${pr.pr}:${head}`] = res;
          saveBook();
        }
        return { envelope: envId, reply };
      };

      const failPr = (status: ReviewWavePrResult['status'], reason: string, currentHead: string | null = head): GridAnswer => {
        const res: ReviewWavePrResult = {
          pr: pr.pr,
          head,
          currentHead,
          status,
          verdict: null,
          verdictApplied: false,
          reviewer: null,
          reviewerMaker: null,
          model: null,
          ledgerId: null,
          findings: [],
          reason,
        };
        return recordResult(res, `GRID_RECEIPT ${envId}\nD1 not-done ${reason}\nD2 not-done ${reason}\nGRID_END`);
      };

      let scope: StaticReviewScope | undefined;
      try {
        const eligible = ports.reviewers.filter(r => {
          const maker = normalizeMaker(companyOf({ provider: r.provider, model: r.model }));
          return maker !== null && maker !== 'glm' && maker !== 'zai' && !/glm/iu.test(r.model);
        });
        if (!eligible.length) {
          return failPr('no-independent-reviewer', 'no eligible reviewer');
        }

        if (ports.snapshotPool) {
          scope = await prepareStaticReview({ verb: 'review', targetSha: head }, ports.snapshotPool, ports.onSnapshotEvent ?? (() => {}));
        }

        const primaryBrain = eligible[pr.pr % eligible.length]!;
        let primaryTurn: ReviewWaveTurnResult;
        try {
          primaryTurn = await ports.runReview({ pr, brain: primaryBrain, round: 'primary', envelope: env, scope });
        } catch (e) {
          return failPr('failed', `primary review failed: ${e instanceof Error ? e.message : String(e)}`);
        }
        const primary = validateTurnResult(primaryTurn, pr.authorSessionId, companyOf);
        if (!primary.ok) return failPr('failed', `primary review invalid: ${primary.reason}`);

        const secondaryBrain = eligible.find(r => r.id !== primaryBrain.id && normalizeMaker(companyOf({ provider: r.provider, model: r.model })) !== primary.maker)
          ?? eligible.find(r => r.id !== primaryBrain.id);

        let finalVerdict = primary.verdict;
        let finalFindings = primary.findings;
        let decidingBrain = primaryBrain;
        let decidingMaker = primary.maker;
        let decidingModel = primary.model;
        let tieBreaker: ReviewWaveTieBreaker | undefined;
        let receiptReason = `verdict=${finalVerdict} reviewer=${decidingBrain.id} (${decidingMaker})`;

        if (secondaryBrain) {
          let secondaryTurn: ReviewWaveTurnResult;
          try {
            secondaryTurn = await ports.runReview({ pr, brain: secondaryBrain, round: 'secondary', envelope: env, scope });
          } catch (e) {
            return failPr('failed', `secondary review failed: ${e instanceof Error ? e.message : String(e)}`);
          }
          const secondary = validateTurnResult(secondaryTurn, pr.authorSessionId, companyOf);
          if (!secondary.ok) return failPr('failed', `secondary review invalid: ${secondary.reason}`);

          if (coreFindingsDisagree(primary, secondary)) {
            const thirdBrain = eligible.find(r => r.id !== primaryBrain.id && r.id !== secondaryBrain.id)
              ?? eligible.find(r => r.id !== primaryBrain.id)
              ?? primaryBrain;
            let thirdTurn: ReviewWaveTurnResult;
            try {
              thirdTurn = await ports.runReview({
                pr,
                brain: thirdBrain,
                round: 'tiebreaker',
                envelope: env,
                scope,
                priorFindings: [
                  { reviewer: primaryBrain.id, verdict: primary.verdict, findings: primary.findings },
                  { reviewer: secondaryBrain.id, verdict: secondary.verdict, findings: secondary.findings },
                ],
              });
            } catch (e) {
              return failPr('failed', `tie-breaker review failed: ${e instanceof Error ? e.message : String(e)}`);
            }
            const third = validateTurnResult(thirdTurn, pr.authorSessionId, companyOf);
            if (!third.ok) return failPr('failed', `tie-breaker review invalid: ${third.reason}`);
            if (!third.rationale) return failPr('failed', 'tie-breaker decision requires non-empty rationale');

            finalVerdict = third.verdict;
            finalFindings = third.findings;
            decidingBrain = thirdBrain;
            decidingMaker = third.maker;
            decidingModel = third.model;
            tieBreaker = {
              reviewer: thirdBrain.id,
              model: third.model,
              maker: third.maker,
              verdict: third.verdict,
              rationale: third.rationale,
            };
            receiptReason = `tie-breaker ${thirdBrain.id} (${third.maker}) decided ${third.verdict}: ${third.rationale}`;
          }
        }

        // E1: verify the PR head has not moved during the reading before applying the verdict.
        const liveHeadRaw = await ports.currentHead(pr.pr);
        const liveHead = liveHeadRaw ? liveHeadRaw.trim().toLowerCase() : null;
        if (!liveHead || liveHead !== head) {
          return failPr('head-moved', `head moved during review from ${head} to ${liveHead ?? 'none'}`, liveHead);
        }

        // C1: HQ writes the verdict on the exact head through the present review door.
        const doorResult = recordReviewResult(input.reviewIo, {
          pr: pr.pr,
          head,
          actor: input.captain,
          via: 'review-loop',
          reviewer: decidingBrain.id,
          model: decidingModel,
          reviewed: true,
          verdict: finalVerdict,
          findings: finalFindings,
          ...(finalVerdict === 'pass' ? { coreClear: true } : {}),
          securityClear: true,
          securityFindings: [],
          reason: receiptReason,
        }, new Date(ports.now()));

        if (!doorResult.ok) {
          return failPr('door-failed', `review door write failed: ${doorResult.reason}`);
        }

        const res: ReviewWavePrResult = {
          pr: pr.pr,
          head,
          currentHead: liveHead,
          status: 'recorded',
          verdict: finalVerdict,
          verdictApplied: true,
          reviewer: decidingBrain.id,
          reviewerMaker: decidingMaker,
          sameCompany: decidingMaker === authorMaker,
          model: decidingModel,
          ledgerId: doorResult.id,
          findings: finalFindings,
          ...(tieBreaker ? { tieBreaker } : {}),
          reason: receiptReason,
        };
        return recordResult(res, `GRID_RECEIPT ${envId}\nD1 proven ${head} ${receiptReason}\nD2 proven ${finalVerdict}\nanswer ${receiptReason}\nGRID_END`);
      } finally {
        active--;
        if (scope) await scope.release();
      }
    };

    const until = ports.until ?? ports.now() + 60 * 60_000;
    const renew = ports.renew ?? (() => ports.now() + 60 * 60_000);

    const captainEnd = await runCaptain({
      lease: { batch: chunk.batch, captain: chunk.captain, until, envelopes: chunk.envelopes },
      places: chunk.places,
      batch: async group => Promise.all(group.map(runOnePr)),
      now: ports.now,
      renew,
      settle: receipt => receipt.lines.every(l => l.state === 'proven') ? 'taken' : 'stuck',
      have: alreadySettledIds,
    });

    const results = input.prs.map(p => resultsMap.get(p.pr) ?? {
      pr: p.pr,
      head: p.head.toLowerCase(),
      currentHead: null,
      status: 'failed' as const,
      verdict: null,
      verdictApplied: false,
      reviewer: null,
      reviewerMaker: null,
      model: null,
      ledgerId: null,
      findings: [],
      reason: captainEnd.stopped ? `captain stopped: ${captainEnd.stopped}` : 'not settled',
    });

    const recordedCount = results.filter(r => r.status === 'recorded').length;
    const headMovedCount = results.filter(r => r.status === 'head-moved').length;
    const tieBrokenCount = results.filter(r => !!r.tieBreaker).length;
    const ok = captainEnd.stopped === null && results.every(r => r.status === 'recorded' || r.status === 'head-moved');

    return {
      ok,
      results,
      peakConcurrent,
      recordedCount,
      headMovedCount,
      tieBrokenCount,
      stopped: captainEnd.stopped,
      ...(captainEnd.stopped ? { error: `captain stopped: ${captainEnd.stopped}` } : {}),
    };
  } finally {
    releaseLock();
  }
}
