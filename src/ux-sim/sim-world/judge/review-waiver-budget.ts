// REVIEW-WAIVER-BUDGET (12-06 02:36Z: the first own-tick run measured 57 FAIL PRs at 3–12 s each, hit the 15-min recipe timeout in
// `waive` and left no tick row). Scene: 200 open PRs · 60 with a FAIL · each admission costs 10 s on the run's wall clock.
//   ① a land tick holds the review-waiver lock → the own tick records a «blocked» attempt at once and ends (no wait)
//   ② lock free → every run ends inside 2 × budget_sec (collect ½ · judge to 1× · waive to 2×) and writes its tick row
//   ③ deferred PRs go first next run · measured ones are reused → all 60 measured within ceil(60 / per-run) runs
// No shadow mode.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import { parseReviewHoldPolicy, readReviewWaivers, reviewAdmission } from '../../../land-graph/review-hold.js';
import { readReviewWaiverAttempt, readReviewWaiverTick, runReviewWaiverTick } from '../../../land-graph/review-waiver-tick.js';
import { parseReviewWaiverPolicy, type ReviewWaiverPorts } from '../../../land-graph/review-waiver.js';
import type { SimWorldScenario } from '../types.js';
import { HOLD_TEXT, policyText } from './review-waiver-collect-prefilter.js';

const H = (c: string) => c.repeat(40);
const FAIL_AT = '2026-12-06T00:14:00Z';
const T0 = new Date('2026-12-06T02:36:00Z');
const OPEN = 200, FAILING = 60, COST_MS = 10_000;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-WAIVER-BUDGET',
  title: 'Review waiver run is bounded: lock-blocked → blocked attempt at once · 200 PRs / 60 FAIL at 10 s each → every run inside budget, all measured across runs',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'review-waiver-budget');
    const text = policyText(new Date(T0.getTime() + 30 * 86_400_000).toISOString());
    const policy = parseReviewWaiverPolicy(text);
    const hold = parseReviewHoldPolicy(HOLD_TEXT, { delegationsText: text });
    const ledger = new DecisionLedger({ stateDir: join(root, 'decisions'), now: () => T0, resolveVersion: () => ({ released: '0.4.6', dev: '0.4.7-dev.0' }) as never });
    const reviewer = resourceFacts().review.primary;
    const pr = (n: number): PrInfo => ({ number: n, head: H('d'), base: 'main', draft: false, state: 'OPEN', title: `sim ${n}`, author: 'SIM', files: ['src/sim/x.ts'] });
    const prs = Array.from({ length: OPEN }, (_, i) => pr(64000 + i));
    const failing = new Set(prs.slice(0, FAILING).map(p => p.number));
    let wall = 0;
    let now = T0;
    const measured = new Set<number>();
    const ports: ReviewWaiverPorts = {
      now: () => now, stateRoot: root, listPrs: async () => prs, clock: () => wall,
      hasFail: (n) => failing.has(n), admissionKey: (p) => `${p.head}|sim`,
      admission: (p) => { wall += COST_MS; measured.add(p.number); return reviewAdmission({ pr: p.number, head: p.head, title: p.title, labels: [], files: p.files, landHold: null,
        pregateSecurity: { status: 'REVIEW_REQUIRED', candidates: 1 }, reviews: [{ head: p.head, verdict: 'FAIL', reviewer, at: FAIL_AT }],
        waivers: readReviewWaivers(root, hold, p.number), carries: () => ({ same: false, unmeasured: false, reason: 'PR-own diff changed' }) }, hold); },
      pregate: (p) => ({ status: 'LIGHT_PASS_NOT_FULL_GATE', head: p.head, carried: false }),
      review: () => ({ securityFindings: [], mustFix: ['Missing edge-case test'], reviewer, failAt: FAIL_AT }),
      securityPathContact: () => false, comments: async () => [], comment: async () => true,
      prState: async () => 'OPEN', prNow: async (n) => prs.find(p => p.number === n) ?? null, prUrl: () => null, diffStats: () => null, ledger,
      cardMessage: () => null, cardStatus: () => {}, crownIds: () => ['1'], sendBack: async () => ({ mailed: true, commented: true }), digest: async () => true,
      reviewHoldPolicy: () => hold, callLLM: null,
    };
    // ① a land tick holds the waiver lock
    const lock = join(root, dirname(policy.statePath), 'review-waiver.lock');
    mkdirSync(dirname(lock), { recursive: true });
    writeFileSync(lock, `${process.pid}\n`);
    const blocked = await runReviewWaiverTick({ ...ports, now: () => new Date() }, { policy, root: join(root, 'g0') });
    const attempt = readReviewWaiverAttempt(root);
    rmSync(lock, { force: true });
    // ② ③ runs until every FAIL PR was measured once
    const perRun: { wallSec: number; measured: number; row: boolean }[] = [];
    // Collect gets half of budget_sec (judge keeps the rest) → ceil(budget/2 / cost) admissions per run.
    const perRunMeasure = Math.ceil(policy.run.budgetSec * 500 / COST_MS);
    const expectRuns = Math.ceil(FAILING / perRunMeasure);
    for (let i = 0; i < expectRuns + 2 && measured.size < FAILING; i++) {
      now = new Date(T0.getTime() + i * 5 * 60_000);
      const start = wall;
      const { row, result } = await runReviewWaiverTick(ports, { policy, root: join(root, `g${i + 1}`) });
      perRun.push({ wallSec: (wall - start) / 1000, measured: result.timing?.measured ?? -1, row: !!row });
    }
    const rows = readFileSync(join(root, 'land-graph/review-waiver-ticks.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line) as { kind: string; status: string; at: string });
    const firstThree = rows.slice(0, 3);
    const overruns = perRun.slice(0, 3).filter(r => r.wallSec > 120).length;
    ctx.recorder.event('review-waiver-budget:observed', { blocked: blocked.result.status, attempt, perRun, measured: measured.size, rows, overruns, last: readReviewWaiverTick(root) });
    const problems = [
      firstThree.length !== 3 || firstThree.some((row, i) => row.kind !== 'run' || row.status !== 'done' || row.at !== ['2026-12-06T02:36:00.000Z', '2026-12-06T02:41:00.000Z', '2026-12-06T02:46:00.000Z'][i]) ? 'three consecutive completed tick ledger rows not found' : '',
      overruns !== 0 ? `first three ticks exceeded 120 seconds ${overruns} times` : '',
      blocked.result.status !== 'locked' || attempt?.status !== 'blocked' ? `lock-blocked tick did not record a blocked attempt (${blocked.result.status} · ${attempt?.status ?? 'none'})` : '',
      // collect ⊕ judge stop starting at budget_sec · waive (it re-reads the admission of each PR it waives) at 2 × budget_sec
      perRun.some(r => r.wallSec > 2 * policy.run.budgetSec + COST_MS / 1000) ? `a run outlived its budget (${perRun.map(r => r.wallSec).join(',')} s)` : '',
      perRun.some(r => !r.row) ? 'a run left no tick row' : '',
      measured.size !== FAILING ? `measured ${measured.size}/${FAILING}` : '',
      perRun.length > expectRuns ? `took ${perRun.length} runs (want ≤ ${expectRuns})` : '',
      [...measured].some(n => !failing.has(n)) ? 'a PR without a FAIL was measured' : '',
    ].filter(Boolean);
    if (problems.length) return { ok: false, diff: problems.join(' · '), reason: problems[0]! };
    return { ok: true };
  },
}];
