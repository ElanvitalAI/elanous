// REVIEW-WAIVER-RACE-AI-FALLBACK-1 — FAIL-event ordering and AI-error template delegation preserve waiver eligibility.
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import { parseReviewHoldPolicy, readReviewWaivers, reviewAdmission } from '../../../land-graph/review-hold.js';
import {
  FAIL_AT_REF_PREFIX,
  parseReviewWaiverPolicy,
  runReviewWaiver,
  type ReviewWaiverPorts,
} from '../../../land-graph/review-waiver.js';
import { HOLD_TEXT, policyText } from '../judge/review-waiver-collect-prefilter.js';
import type { SimWorldScenario } from '../types.js';

const CARD_PR = 64101;
const DELEGATED_PR = 64102;
const INITIAL_FAIL_AT = '2026-12-06T00:10:00.000Z';
const PRE_RAISE_NEWER_FAIL_AT = '2026-12-06T00:55:00.000Z';
const CARD_RAISED_AT = '2026-12-06T01:00:00.000Z';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'REVIEW-WAIVER-RACE-AI-FALLBACK-1',
    title: 'FAIL-event ordering and AI-error template delegation preserve waiver eligibility',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'review-waiver-race-ai-fallback-1');
      const text = policyText('2027-01-05T00:00:00Z');
      const policy = parseReviewWaiverPolicy(text);
      const hold = parseReviewHoldPolicy(HOLD_TEXT, { delegationsText: text });
      const reviewer = resourceFacts().review.primary;
      let now = new Date(CARD_RAISED_AT);
      const ledger = new DecisionLedger({
        stateDir: join(root, 'decisions'),
        now: () => now,
        resolveVersion: () => ({ released: '0.4.7', dev: '0.4.8-dev.0', codename: null }),
      });
      const makePr = (number: number): PrInfo => ({
        number,
        head: number.toString().padStart(40, '0'),
        base: 'main',
        draft: false,
        state: 'OPEN',
        title: `Synthetic PR ${number}`,
        author: 'SIM',
        files: ['src/sim/example.ts'],
      });
      const prs = [makePr(CARD_PR)];
      let cardFailAt = INITIAL_FAIL_AT;
      const comments: Array<{ pr: number; body: string }> = [];
      let llmCalls = 0;

      const ports: ReviewWaiverPorts = {
        now: () => now,
        stateRoot: root,
        listPrs: async () => prs,
        hasFail: () => true,
        admission: (p) => reviewAdmission({
          pr: p.number,
          head: p.head,
          title: p.title,
          labels: [],
          files: p.files,
          landHold: null,
          pregateSecurity: { status: 'REVIEW_REQUIRED', candidates: 1 },
          reviews: [{ head: p.head, verdict: 'FAIL', reviewer, at: p.number === CARD_PR ? cardFailAt : INITIAL_FAIL_AT }],
          waivers: readReviewWaivers(root, hold, p.number),
          carries: () => ({ same: false, unmeasured: false, reason: 'PR-own diff changed' }),
        }, hold),
        pregate: (p) => ({ status: 'LIGHT_PASS_NOT_FULL_GATE', head: p.head, carried: false }),
        review: (n) => ({
          reviewer,
          failAt: n === CARD_PR ? cardFailAt : INITIAL_FAIL_AT,
          mustFix: ['Missing boundary check'],
          securityFindings: n === CARD_PR ? ['Synthetic security finding'] : [],
        }),
        securityPathContact: () => false,
        comments: async (n) => (n === DELEGATED_PR
          ? [{
              at: '2026-12-06T00:30:00.000Z',
              author: policy.rationaleAuthors[0]!,
              text: '[review-over-strict] Untagged non-security finding covered by existing guard.',
            }]
          : []),
        comment: async (n, body) => { comments.push({ pr: n, body }); return true; },
        prState: async () => 'OPEN',
        prNow: async (n) => prs.find((p) => p.number === n) ?? null,
        prUrl: (n) => `https://example.test/pull/${n}`,
        diffStats: () => '1 file changed',
        ledger,
        cardMessage: () => null,
        cardStatus: () => {},
        crownIds: () => ['1'],
        sendBack: async () => ({ mailed: true, commented: true }),
        digest: async () => true,
        reviewHoldPolicy: () => hold,
        callLLM: async () => {
          llmCalls += 1;
          throw new Error('Synthetic AI provider outage');
        },
      };

      // 1. Raise card with INITIAL_FAIL_AT (00:10) and raisedAt (01:00).
      const first = await runReviewWaiver(ports, policy, { root: join(root, 'run-1') });
      const initialCard = ledger.list({ status: 'open' })[0];
      if (first.escalated.length !== 1 || !initialCard?.refs?.includes(`${FAIL_AT_REF_PREFIX}${INITIAL_FAIL_AT}`)) {
        return { ok: false, reason: 'initial-card-missing', diff: 'expected initial card with INITIAL_FAIL_AT' };
      }

      // 2. Newer FAIL (00:55) is still < raisedAt (01:00) yet > INITIAL_FAIL_AT (00:10) -> must supersede & void!
      cardFailAt = PRE_RAISE_NEWER_FAIL_AT;
      now = new Date('2026-12-06T01:01:00.000Z');
      prs.push(makePr(DELEGATED_PR));
      const second = await runReviewWaiver(ports, policy, { root: join(root, 'run-2') });
      const replacement = ledger.list({ status: 'open' })[0];
      const waivers = readReviewWaivers(root, hold, DELEGATED_PR);
      if (
        second.voided.length !== 1
        || second.voided[0]?.decision !== initialCard.id
        || !replacement?.refs?.includes(`${FAIL_AT_REF_PREFIX}${PRE_RAISE_NEWER_FAIL_AT}`)
      ) {
        return {
          ok: false,
          reason: 'fail-ordering-ignored-pre-raise-fail',
          diff: `expected card supersession when failAt (${PRE_RAISE_NEWER_FAIL_AT}) < raisedAt (${CARD_RAISED_AT})`,
        };
      }
      if (
        llmCalls < 1
        || second.waived.length !== 1
        || second.waived[0]?.pr !== DELEGATED_PR
        || waivers.length !== 1
        || waivers[0]?.reasonSource !== 'template'
        || !comments.some((c) => c.pr === DELEGATED_PR && c.body.includes('[Unclassified] Missing boundary check'))
        || second.repair.length !== 0
        || readReviewWaivers(root, hold, CARD_PR).length !== 0
      ) {
        return {
          ok: false,
          reason: 'ai-fallback-template-delegation-failed',
          diff: 'expected untagged non-security template waiver during AI outage',
        };
      }

      ctx.recorder.event('review-waiver-race-ai-fallback-1:verified', {
        supersededId: initialCard.id,
        replacementId: replacement.id,
        waiverSource: waivers[0]!.reasonSource,
        llmCalls,
      });
      return { ok: true };
    },
  },
];
