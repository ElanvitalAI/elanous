import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import { parseReviewHoldPolicy, readReviewWaivers, reviewAdmission } from '../../../land-graph/review-hold.js';
import { parseReviewWaiverPolicy, runReviewWaiver, type ReviewWaiverPorts } from '../../../land-graph/review-waiver.js';
import { HOLD_TEXT, policyText } from '../judge/review-waiver-collect-prefilter.js';
import type { SimWorldScenario } from '../types.js';

const cardPr = 63101;
const delegatedPr = 63102;
const originalFail = '2026-12-06T00:14:00.000Z';
const newerFail = '2026-12-06T01:21:00.000Z';
const publishedAt = '2026-12-06T01:22:00.000Z';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-WAIVER-RACE-AI-FALLBACK',
  title: 'A FAIL during card drafting supersedes the card, and an AI outage preserves eligible delegation',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'review-waiver-race-ai-fallback');
    const text = policyText('2027-01-05T00:00:00Z');
    const policy = parseReviewWaiverPolicy(text);
    const hold = parseReviewHoldPolicy(HOLD_TEXT, { delegationsText: text });
    const reviewer = resourceFacts().review.primary;
    let now = new Date('2026-12-06T01:20:00.000Z');
    const ledger = new DecisionLedger({
      stateDir: join(root, 'decisions'), now: () => now,
      resolveVersion: () => ({ released: '0.4.7', dev: '0.4.8-dev.0', codename: null }),
    });
    const pr = (number: number): PrInfo => ({
      number, head: number.toString().padStart(40, '0'), base: 'main', draft: false, state: 'OPEN',
      title: `Synthetic PR ${number}`, author: 'SIM', files: ['src/sim/example.ts'],
    });
    const prs = [pr(cardPr)];
    let cardFail = originalFail;
    let providerAttempts = 0;
    const comments: { pr: number; body: string }[] = [];
    const returned: number[] = [];
    const failAt = (n: number) => n === cardPr ? cardFail : originalFail;
    const ports: ReviewWaiverPorts = {
      now: () => now, stateRoot: root, listPrs: async () => prs, hasFail: () => true,
      admission: p => reviewAdmission({
        pr: p.number, head: p.head, title: p.title, labels: [], files: p.files, landHold: null,
        pregateSecurity: { status: 'REVIEW_REQUIRED', candidates: 1 },
        reviews: [{ head: p.head, verdict: 'FAIL', reviewer, at: failAt(p.number) }],
        waivers: readReviewWaivers(root, hold, p.number),
        carries: () => ({ same: false, unmeasured: false, reason: 'PR-own diff changed' }),
      }, hold),
      pregate: p => ({ status: 'LIGHT_PASS_NOT_FULL_GATE', head: p.head, carried: false }),
      review: n => ({
        reviewer, failAt: failAt(n), mustFix: ['Missing edge-case test'],
        securityFindings: n === cardPr ? ['Synthetic security finding'] : [],
      }),
      securityPathContact: () => false,
      comments: async n => n === delegatedPr ? [{
        at: '2026-12-06T00:45:00Z', author: policy.rationaleAuthors[0]!,
        text: '[review-over-strict] This finding concerns the existing test.',
      }] : [],
      comment: async (n, body) => { comments.push({ pr: n, body }); return true; },
      prState: async () => 'OPEN', prNow: async n => prs.find(p => p.number === n) ?? null,
      prUrl: n => `https://example.test/pull/${n}`, diffStats: () => '1 file changed',
      ledger, cardMessage: () => null, cardStatus: () => {}, crownIds: () => ['1'],
      sendBack: async n => { returned.push(n.number); return { mailed: true, commented: true }; },
      digest: async () => true, reviewHoldPolicy: () => hold,
      callLLM: async () => {
        if (++providerAttempts === 1) {
          // The reviewer publishes a second FAIL on the same head while the first card is in flight.
          cardFail = newerFail;
          now = new Date(publishedAt);
        }
        throw new Error('Synthetic provider outage');
      },
    };

    const first = await runReviewWaiver(ports, policy, { root: join(root, 'first') });
    const initialCards = ledger.list({ status: 'open' });
    const originalCard = initialCards[0];
    prs.push(pr(delegatedPr));
    now = new Date('2026-12-06T01:23:00.000Z');
    const second = await runReviewWaiver(ports, policy, { root: join(root, 'second') });
    const open = ledger.list({ status: 'open' });
    const waivers = readReviewWaivers(root, hold, delegatedPr);
    ctx.recorder.event('review-waiver-race-ai-fallback:observed', {
      originalCard, newerFail, voided: second.voided, open: open.map(card => card.refs),
      waivers, repair: second.repair, returned, providerAttempts,
    });

    const problems = [
      first.escalated.length !== 1 || initialCards.length !== 1 ||
        !originalCard?.refs?.includes(`review-fail-at:${originalFail}`) ||
        Date.parse(originalCard.raisedAt ?? '') !== Date.parse(publishedAt)
        ? 'The first card must record the original FAIL and be published after the second FAIL' : '',
      second.voided.length !== 1 || second.voided[0]?.decision !== originalCard?.id ||
        second.voided[0]?.why !== 'A newer failed review superseded this card' ||
        second.escalated.length !== 1 || open.length !== 1 ||
        !open[0]?.refs?.includes(`review-fail-at:${newerFail}`)
        ? 'The newer FAIL must void and replace the original card on the same head' : '',
      providerAttempts !== 3 || second.waived.length !== 1 || second.waived[0]?.pr !== delegatedPr ||
        waivers.length !== 1 || waivers[0]?.reasonSource !== 'template' || waivers[0]?.head !== pr(delegatedPr).head ||
        !comments.some(c => c.pr === delegatedPr && c.body.includes('[Unclassified] Missing edge-case test')) ||
        second.repair.length !== 0 || returned.length !== 0 ||
        readReviewWaivers(root, hold, cardPr).length !== 0
        ? 'The provider outage must yield one template waiver and comment for the eligible PR, without repair or a security waiver' : '',
    ].filter(Boolean);
    if (problems.length) return { ok: false, reason: problems[0]!, diff: problems.join('\n') };
    return { ok: true };
  },
}];
