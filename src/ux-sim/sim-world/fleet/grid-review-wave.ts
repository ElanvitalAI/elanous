// GRID-REVIEW-WAVE — A captain gets twenty pull requests reviewed at once, each by a brain of another maker than the change
import { join } from 'node:path';
import { catalogRouteModelId } from '../../../kit/resource-facts/llm-catalog.js';
import { runReviewWave, type ReviewWaveBrain, type ReviewWavePr } from '../../../kit/grid/review-wave.js';
import { fileReviewLedgerStore, loadReviewStagePolicy, projectReviewLedger, reviewSubject, type ReviewIo } from '../../../kit/stage-ledger/review.js';
import type { ReviewSnapshotPool } from '../../../worker/subagent-static-review.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const sha = (n: number): string => n.toString(16).padStart(40, '0');

export function checkReviewSessions(
  pr: Pick<ReviewWavePr, 'pr' | 'authorSessionId'>,
  sessions: readonly (string | undefined)[],
) {
  if (!pr.authorSessionId?.trim() || pr.authorSessionId === '?' || !sessions.length || sessions.some(s => !s?.trim() || s === '?' || s === pr.authorSessionId)) {
    return simWorldFailure('reviewer did not use a new conversation', `pr=${pr.pr} authorSession=${pr.authorSessionId ?? ''} reviewerSessions=${sessions.join(',')}`);
  }
  return { ok: true } as const;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GRID-REVIEW-WAVE',
    title: 'A captain gets twenty pull requests reviewed at once, each by a brain of another maker than the change',
    async run(ctx) {
      const policy = loadReviewStagePolicy().policy;
      if (!policy) return simWorldFailure('review stage policy missing', 'loadReviewStagePolicy returned null');
      const reviewIo: ReviewIo = { store: fileReviewLedgerStore(join(ctx.universeRoot, 'hq-state')), policy, pidAlive: () => true };

      const authors = ['codex', 'claude', 'grok', 'gemini'] as const;
      const prs: ReviewWavePr[] = Array.from({ length: 20 }, (_, i) => ({
        pr: 60001 + i,
        head: sha(60001 + i),
        branch: `fleet/pr-${60001 + i}`,
        authorMaker: authors[i % authors.length]!,
        authorSessionId: `author-${i}`,
        target: `PR #${60001 + i}`,
      }));

      const reviewers: ReviewWaveBrain[] = [
        { id: 'rev-claude', provider: 'claude', model: catalogRouteModelId('claude-acp') },
        { id: 'rev-codex', provider: 'codex', model: catalogRouteModelId('terra') },
        { id: 'rev-grok', provider: 'grok', model: catalogRouteModelId('grok') },
        { id: 'rev-gemini', provider: 'gemini', model: catalogRouteModelId('gemini-neon-acp') },
      ];

      const movedPr = 60003;
      const movedToHead = sha(999999);
      const disagreePr = 60002;
      const tieRationale = 'Confirmed core race in state transition; block until lock guard is added.';

      const currentHeads = new Map<number, string>(prs.map(p => [p.pr, p.head]));
      const snapshotPool: ReviewSnapshotPool = {
        async acquire(targetSha) {
          return {
            targetSha,
            readOnly: true,
            sharedHit: true,
            async readGit(operation, path) {
              return operation === 'tree' ? 'src/kit/grid/review-wave.ts' : `// snapshot ${targetSha} ${path ?? ''}`;
            },
            async release() {},
          };
        },
      };

      // Barrier so all 20 primary reviews are in flight at once, proving places=20 concurrency.
      let primaryInFlight = 0;
      const releasePrimary: Array<() => void> = [];
      const seenReviewerMakers = new Map<number, string[]>();
      const seenReviewerSessions = new Map<number, string[]>();
      const snapshotEvents: Record<string, unknown>[] = [];

      const wave = await runReviewWave(
        {
          batch: 'sim-review-wave-20',
          captain: 'CAPTAIN-SIM',
          base: sha(1),
          places: 20,
          prs,
          reviewIo,
        },
        {
          now: () => Date.parse('2026-12-26T00:00:00Z'),
          reviewers,
          snapshotPool,
          onSnapshotEvent: row => snapshotEvents.push(row),
          stateFile: join(ctx.universeRoot, 'wave-state.json'),
          currentHead: pr => currentHeads.get(pr) ?? null,
          runReview: async ({ pr, brain, round, scope }) => {
            if (!scope) throw new Error('expected L1 static review scope');
            await scope.dispatchTool('SnapshotRead', { operation: 'tree' });
            const list = seenReviewerMakers.get(pr.pr) ?? [];
            list.push(brain.provider);
            seenReviewerMakers.set(pr.pr, list);
            const sessionId = `reader-${pr.pr}-${round}`;
            const sessions = seenReviewerSessions.get(pr.pr) ?? [];
            sessions.push(sessionId);
            seenReviewerSessions.set(pr.pr, sessions);

            if (round === 'primary') {
              primaryInFlight++;
              if (primaryInFlight === 20) {
                for (const unlock of releasePrimary.splice(0)) unlock();
              } else {
                await new Promise<void>(resolve => releasePrimary.push(resolve));
              }
            }

            if (pr.pr === movedPr && round === 'primary') {
              currentHeads.set(movedPr, movedToHead);
            }

            if (pr.pr === disagreePr) {
              if (round === 'primary') {
                return {
                  verdict: 'fail',
                  findings: [{ class: 'core', text: 'missing lock guard on concurrent transition' }],
                  sessionId,
                  answeredBy: [{ provider: brain.provider, model: brain.model }],
                };
              }
              if (round === 'secondary') {
                return {
                  verdict: 'pass',
                  findings: [],
                  sessionId,
                  answeredBy: [{ provider: brain.provider, model: brain.model }],
                };
              }
              return {
                verdict: 'fail',
                findings: [{ class: 'core', text: 'missing lock guard on concurrent transition' }],
                rationale: tieRationale,
                sessionId,
                  answeredBy: [{ provider: brain.provider, model: brain.model }],
              };
            }

            return {
              verdict: 'pass',
              findings: [],
              sessionId,
                  answeredBy: [{ provider: brain.provider, model: brain.model }],
            };
          },
        },
      );

      ctx.recorder.event('review.wave', {
        ok: wave.ok,
        peakConcurrent: wave.peakConcurrent,
        recordedCount: wave.recordedCount,
        headMovedCount: wave.headMovedCount,
        tieBrokenCount: wave.tieBrokenCount,
      });
      ctx.recorder.event('simkit.metric', {
        tasks: 20,
        completed: wave.recordedCount + wave.headMovedCount,
        calls: snapshotEvents.length,
      });

      // Check 1 (U1): 20 PRs reviewed concurrently, each by a new conversation.
      if (!wave.ok || wave.peakConcurrent !== 20) {
        return simWorldFailure('twenty PRs were not reviewed concurrently', `ok=${wave.ok} peak=${wave.peakConcurrent} error=${wave.error ?? ''}`);
      }
      for (const p of prs) {
        const makers = seenReviewerMakers.get(p.pr) ?? [];
        if (!makers.length) {
          return simWorldFailure('reviewer was not recorded', `pr=${p.pr} author=${p.authorMaker} reviewers=${makers.join(',')}`);
        }
        const sessionCheck = checkReviewSessions(p, seenReviewerSessions.get(p.pr) ?? []);
        if (!sessionCheck.ok) return sessionCheck;
      }

      // Check 2 (C1): Every non-moved PR has a verdict on its exact head written through HQ's review door.
      const read = reviewIo.store.read();
      if (!read.ok) return simWorldFailure('review ledger unreadable', read.error ?? 'unknown');
      const proj = projectReviewLedger(read.rows);
      if (wave.recordedCount !== 19) {
        return simWorldFailure('expected 19 recorded verdicts on exact heads', `recorded=${wave.recordedCount}`);
      }
      for (const p of prs) {
        if (p.pr === movedPr) continue;
        const entry = proj.entries.get(reviewSubject(p.pr, p.head));
        if (!entry || !entry.reviewed || entry.head !== p.head) {
          return simWorldFailure('missing exact-head verdict in HQ review ledger', `pr=${p.pr} head=${p.head}`);
        }
      }

      // Check 3 (C2): Disagreement on a core finding is decided by a 3rd reviewer and rationale stays in the receipt.
      const disagreeRes = wave.results.find(r => r.pr === disagreePr);
      const disagreeLedger = proj.entries.get(reviewSubject(disagreePr, sha(disagreePr)));
      if (!disagreeRes?.tieBreaker || disagreeRes.tieBreaker.rationale !== tieRationale || disagreeRes.verdict !== 'fail') {
        return simWorldFailure('tie-breaker decision or rationale missing from wave receipt', JSON.stringify(disagreeRes));
      }
      if (!disagreeLedger || !disagreeLedger.must.some(m => m.includes('missing lock guard')) || !read.rows.some(r => r.subject === reviewSubject(disagreePr, sha(disagreePr)) && r.reason.includes(tieRationale))) {
        return simWorldFailure('tie-breaker rationale not preserved in HQ review ledger', JSON.stringify(disagreeLedger));
      }

      // Check 4 (E1): A head that moved during the reading is not given the old verdict.
      const movedRes = wave.results.find(r => r.pr === movedPr);
      if (!movedRes || movedRes.status !== 'head-moved' || movedRes.verdictApplied !== false || wave.headMovedCount !== 1) {
        return simWorldFailure('moved head was not rejected', JSON.stringify(movedRes));
      }
      if (proj.entries.has(reviewSubject(movedPr, movedToHead)) || proj.entries.has(reviewSubject(movedPr, sha(movedPr)))) {
        return simWorldFailure('old verdict leaked to moved PR in HQ review ledger', `pr=${movedPr}`);
      }

      return { ok: true };
    },
  },
];
