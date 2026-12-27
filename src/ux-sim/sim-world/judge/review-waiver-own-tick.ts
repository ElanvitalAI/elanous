// REVIEW-WAIVER-OWN-TICK (대표 12-06 10:5x) — the review waiver on its own tick, in a land universe where a heavy land tick holds the land
// lock. Real review-waiver graph · real review-hold admission · real decision ledger · fake GitHub. Expected:
//   ① the own tick decides within run.tick_every_min while the land tick holds its lock (the waiver has its own lock)
//   ② no completed run for run.stale_alarm_min → ONE channel line (no mail) · a second watch in the same episode is silent
//   ③ an over-strict FAIL with no rationale gets one AI-drafted rationale, and after auto_rationale.after_min a delegation waiver
//   ④ a security-4 FAIL is never waived and never drafted — one 대표 card. No shadow mode.
//   ⑤ a land tick that finds the waiver stale starts it beside itself and goes on: it does not wait for its end (12-25: the waiver took
//     13 and 18 min inside land ticks that are cut at 30) · a second start is refused by the waiver's lock · a failed start is said
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import { parseReviewHoldPolicy, readReviewWaivers, reviewAdmission } from '../../../land-graph/review-hold.js';
import { landTickWaiverLine, readReviewWaiverTick, runReviewWaiverTick, watchReviewWaiver } from '../../../land-graph/review-waiver-tick.js';
import { parseReviewWaiverPolicy, type ReviewWaiverPorts } from '../../../land-graph/review-waiver.js';
import type { SimWorldScenario } from '../types.js';
import { HOLD_TEXT, policyText } from './review-waiver-collect-prefilter.js';

const H = (c: string) => c.repeat(40);
const FAIL_AT = '2026-12-06T00:14:00Z';
const T0 = new Date('2026-12-06T01:20:00Z');
const OVER = 63001, SEC = 63002;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-WAIVER-OWN-TICK',
  title: 'Review waiver on its own tick: decides during a heavy land tick · 30 min stale → one channel alarm · no rationale → AI draft → waiver · security → card',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'review-waiver-own-tick');
    const text = policyText(new Date(T0.getTime() + 30 * 86_400_000).toISOString()).replace('auto_rationale: { enabled: false', 'auto_rationale: { enabled: true');
    const policy = parseReviewWaiverPolicy(text);
    const hold = parseReviewHoldPolicy(HOLD_TEXT, { delegationsText: text });
    let now = T0;
    const ledger = new DecisionLedger({ stateDir: join(root, 'decisions'), now: () => now, resolveVersion: () => ({ released: '0.4.6', dev: '0.4.7-dev.0' }) as never });
    const reviewer = resourceFacts().review.primary;
    const pr = (n: number): PrInfo => ({ number: n, head: H('c'), base: 'main', draft: false, state: 'OPEN', title: `sim ${n}`, author: 'SIM', files: ['src/sim/x.ts'] });
    const prs = [pr(OVER), pr(SEC)];
    const posted: { pr: number; body: string }[] = [];
    const channel: string[] = [];
    const ports: ReviewWaiverPorts = {
      now: () => now, stateRoot: root, listPrs: async () => prs, hasFail: () => true,
      admission: (p) => reviewAdmission({ pr: p.number, head: p.head, title: p.title, labels: [], files: p.files, landHold: null,
        pregateSecurity: { status: 'REVIEW_REQUIRED', candidates: 1 }, reviews: [{ head: p.head, verdict: 'FAIL', reviewer, at: FAIL_AT }],
        waivers: readReviewWaivers(root, hold, p.number), carries: () => ({ same: false, unmeasured: false, reason: 'PR-own diff changed' }) }, hold),
      pregate: (p) => ({ status: 'LIGHT_PASS_NOT_FULL_GATE', head: p.head, carried: false }),
      review: (n) => ({ securityFindings: n === SEC ? ['secret-leak:token in logs'] : [], mustFix: ['Missing edge-case test'], reviewer, failAt: FAIL_AT }),
      securityPathContact: () => false,
      comments: async () => [], // nobody wrote a rationale
      comment: async (n, body) => { posted.push({ pr: n, body }); return true; },
      prState: async () => 'OPEN', prNow: async (n) => prs.find(p => p.number === n) ?? null,
      prUrl: (n) => `https://example.test/pull/${n}`, diffStats: () => '1 file changed', ledger,
      cardMessage: () => null, cardStatus: () => {}, crownIds: () => ['1'],
      sendBack: async () => ({ mailed: true, commented: true }), digest: async () => true, reviewHoldPolicy: () => hold, callLLM: null,
    };
    // A heavy land tick is running and holds the land lock.
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    writeFileSync(join(root, 'land-graph', 'land.lk'), `${process.pid}\n`);
    const tick = (min: number, k: string) => { now = new Date(T0.getTime() + min * 60_000); return runReviewWaiverTick(ports, { policy, root: join(root, `graph-${k}`) }); };

    const first = await tick(0, 'a');               // ① decides now · ③ posts the AI-drafted rationale for OVER · ④ card for SEC
    const decidedIn = first.row ? (Date.parse(first.row.completedAt) - T0.getTime()) / 60_000 : Infinity;
    const drafts = posted.filter(c => c.body.includes(policy.autoRationale.marker));
    const cards = ledger.list({ status: 'open' });
    // ② the own tick stops (its trigger is gone): 30 min with no completed run → one channel line · the next watch is silent
    const alarm1 = watchReviewWaiver(root, policy, new Date(T0.getTime() + 30 * 60_000), l => channel.push(l));
    const alarm2 = watchReviewWaiver(root, policy, new Date(T0.getTime() + 40 * 60_000), l => channel.push(l));
    const later = await tick(policy.autoRationale.afterMin, 'b'); // ③ the draft has stood for after_min → the delegation waiver
    // ⑤ the waiver is stale again and its run is a long one: the land tick has its line while that run still waits for its PR list.
    const longMin = policy.autoRationale.afterMin + policy.run.staleAlarmMin + 1, at = (min: number) => new Date(T0.getTime() + min * 60_000);
    now = at(longMin);
    let release = (): void => {};
    const listed = new Promise<void>(resolve => { release = resolve; }), runs: ReturnType<typeof runReviewWaiverTick>[] = [];
    const start = (): void => { runs.push(runReviewWaiverTick({ ...ports, listPrs: async () => { await listed; return prs; } }, { policy, root: join(root, `graph-long-${runs.length}`) })); };
    const landLine = (min: number, begin: () => void) => landTickWaiverLine(root, at(min), begin, { policy });
    const beside = await landLine(longMin, start), stillRunning = readReviewWaiverTick(root)!.completedAt === later.row?.completedAt;
    await landLine(longMin, start);
    const second = await runs[1]!;
    const noStart = await landLine(longMin, () => { throw new Error('no entry'); });
    release();
    const longRun = await runs[0]!, starts = runs.length, told = await landLine(longMin + 1, start);
    ctx.recorder.event('review-waiver-own-tick:beside-the-land-tick', { beside, stillRunning, second: second.result.status, noStart, longRun: longRun.result.status, told });
    ctx.recorder.event('review-waiver-own-tick:observed', { decidedIn, drafts: drafts.map(d => d.pr), cards: cards.map(c => c.refs), channel, waived: later.result.waived.map(w => w.pr), last: readReviewWaiverTick(root) });

    const problems = [
      !(decidedIn <= policy.run.tickEveryMin) ? `own tick did not decide during the land tick (${decidedIn})` : '',
      drafts.map(d => d.pr).join(',') !== String(OVER) ? `AI-drafted rationale posted for ${drafts.map(d => d.pr).join(',') || 'none'} (want ${OVER} only)` : '',
      !(alarm1.alarmed && !alarm2.alarmed && channel.length === 1 && channel[0]!.includes('리뷰 면제 정지')) ? `stale alarm not exactly once (${channel.length})` : '',
      later.result.waived.map(w => w.pr).join(',') !== String(OVER) ? `no delegation waiver for the drafted FAIL after ${policy.autoRationale.afterMin} min` : '',
      readReviewWaivers(root, hold, SEC).length !== 0 ? 'a security-4 FAIL was waived' : '',
      !cards.some(c => c.refs?.includes(`pr:${SEC}`) && c.refs.includes('class:security')) ? 'no decision card for the security-4 FAIL' : '',
      !stillRunning || !beside.includes('started in its own process') ? `the land tick waited for the waiver: ${beside}` : '',
      second.result.status !== 'locked' ? `two waivers ran at once (${second.result.status})` : '',
      !noStart.includes('did not start') ? `a failed start is not said: ${noStart}` : '',
      longRun.row?.by !== 'own-tick' || runs.length !== starts || told.includes('stale') ? `the next land tick does not read the finished run: ${told}` : '',
    ].filter(Boolean);
    if (problems.length) return { ok: false, diff: problems.join(' · '), reason: problems[0]! };
    return { ok: true };
  },
}];
