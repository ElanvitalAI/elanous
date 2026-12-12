import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import { parseReviewHoldPolicy, readReviewWaivers, reviewAdmission } from '../../../land-graph/review-hold.js';
import { REVIEW_WAIVER_TICK_LEDGER, runReviewWaiverTick, type ReviewWaiverTickRow } from '../../../land-graph/review-waiver-tick.js';
import { loadReviewWaiverPolicy } from '../../../land-graph/review-waiver.js';
import type { SimWorldScenario } from '../types.js';
import { HOLD_TEXT } from './review-waiver-collect-prefilter.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-WAIVER-TICK-THROUGHPUT',
  title: 'Settle 15 priority review failures in one waiver tick',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'review-waiver-tick-throughput');
    const start = Date.parse('2026-12-11T18:50:00Z');
    const recent = '2026-12-11T18:30:00Z';
    const stale = '2026-12-06T18:50:00Z';
    let wall = 0;
    const now = () => new Date(start + wall);
    const policyPath = join(import.meta.dir, '../../../../graphs/policies/review-waiver-delegation.yaml');
    const policy = loadReviewWaiverPolicy(policyPath);
    const hold = parseReviewHoldPolicy(HOLD_TEXT, { delegationsText: readFileSync(policyPath, 'utf8') });
    const ledger = new DecisionLedger({ stateDir: join(root, 'decisions'), now });
    const reviewer = resourceFacts().review.primary;
    const prs: PrInfo[] = Array.from({ length: 459 }, (_, i) => ({
      number: 40001 + i, head: 'a'.repeat(40), base: 'main', draft: false, state: 'OPEN',
      title: `Fixture PR ${40001 + i}`, author: 'sim', files: ['src/sim/x.ts'],
      updatedAt: i >= 444 ? '2026-12-11T18:40:00Z' : stale,
    }));
    const priority = new Set(prs.slice(-15).map(p => p.number));
    const failTimes = new Map(prs.slice(0, 70).map(p => [p.number, stale]));
    for (const n of priority) failTimes.set(n, recent);
    const measured: number[] = [];
    let open = prs;
    const tick = (id: string) => runReviewWaiverTick({
      stateRoot: root, ledger, now, clock: () => wall,
      listPrs: async () => { wall += 297_000; return open; },
      laneLines: () => [...priority].slice(0, 8).map(n => `${n}|p0 review-fail`),
      hasFail: n => failTimes.has(n),
      lastFailAt: n => failTimes.get(n) ?? null,
      admission: p => {
        wall += 25_000;
        measured.push(p.number);
        return reviewAdmission({
          pr: p.number, head: p.head, title: p.title, labels: [], files: p.files, landHold: null,
          pregateSecurity: { status: 'REVIEW_REQUIRED', candidates: 1 },
          reviews: [{ head: p.head, verdict: 'FAIL', reviewer, at: failTimes.get(p.number)! }],
          waivers: readReviewWaivers(root, hold, p.number),
          carries: () => ({ same: false, unmeasured: false, reason: 'Fixture uses the current head' }),
        }, hold);
      },
      pregate: p => ({ status: 'LIGHT_PASS_NOT_FULL_GATE', head: p.head, carried: false }),
      review: n => ({ securityFindings: n === 40459 ? ['Secret written to a public log'] : [],
        mustFix: ['Missing edge-case test'], reviewer, failAt: failTimes.get(n) ?? null }),
      securityPathContact: () => false,
      comments: async n => priority.has(n) ? [{
        at: '2026-12-11T18:40:00Z', author: 'joosung80',
        text: '[review-over-strict] An existing test already covers the empty input.',
      }] : [],
      comment: async () => true,
      prState: async () => 'OPEN',
      prNow: async n => open.find(p => p.number === n) ?? null,
      prUrl: () => null, diffStats: () => null,
      cardMessage: () => null, cardStatus: () => {}, crownIds: () => ['1'],
      sendBack: async () => ({ mailed: true, commented: true }), digest: async () => true,
      reviewHoldPolicy: () => hold, callLLM: null,
    }, { policy, root: join(root, id) });

    const first = await tick('first');
    const waived = prs.flatMap(p => readReviewWaivers(root, hold, p.number));
    const cards = ledger.list({ status: 'open' });
    // Cases leave the intake after disposition. With fresh budget, only the recent non-priority FAIL should cost an admission.
    const disposed = new Set([...first.result.waived, ...first.result.escalated].map(p => p.pr));
    open = prs.filter(p => !disposed.has(p.number));
    failTimes.set(40071, now().toISOString());
    measured.length = 0;
    wall += 360_000;
    const second = await tick('second');
    const secondMeasured = [...measured];
    measured.length = 0;
    wall += 60 * 60_000;
    const third = await tick('sweep');
    const sweepMeasured = [...measured];
    const rows = readFileSync(join(root, REVIEW_WAIVER_TICK_LEDGER), 'utf8').trim().split('\n')
      .map(line => JSON.parse(line) as ReviewWaiverTickRow);
    const observed = { rows, waived: waived.map(w => ({ pr: w.pr, by: w.by })), cards: cards.map(c => c.refs), secondMeasured, sweepMeasured };
    ctx.recorder.event('review-waiver-tick-throughput:observed', observed);
    const problems = [
      rows[0]?.timing?.prs !== 459 || rows[0].timing.priority?.measured !== 15 || rows[0].timing.totalMs !== 1_097_000 ? `first ledger row: ${rows[0]?.line}` : '',
      first.result.waived.length !== 14 || waived.length !== 14 || waived.some(w => w.pr < 40445 || w.pr > 40458 || !w.by.startsWith('DELEGATION:')) ? `delegation waivers: ${JSON.stringify(observed.waived)}` : '',
      first.result.escalated.length !== 1 || first.result.escalated[0]?.pr !== 40459 || cards.length !== 1 || !cards[0]?.refs?.some(ref => ref.includes(':40459:')) ? `security cards: ${JSON.stringify(observed.cards)}` : '',
      second.result.status !== 'done' || secondMeasured.join(',') !== '40071' ? `second tick measured: ${secondMeasured.join(',')}` : '',
      third.result.status !== 'done' || !sweepMeasured.some(n => n <= 40070) ? `periodic sweep measured: ${sweepMeasured.join(',')}` : '',
    ].filter(Boolean);
    return problems.length ? { ok: false, diff: problems.join(' · '), reason: problems[0]! } : { ok: true };
  },
}];
