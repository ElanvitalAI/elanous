// REVIEW-WAIVER-COLLECT-THROUGHPUT (P0 · 12-11 03:39 KST land audit: refusal #1 = review-hold 16 · the own tick measured 3/406 PRs a
// run · collect 123–364 s · deferred 107 · heads read from the open-PR snapshot · #45141 #45172 — p0 · [review-over-strict] after
// contradictory review rounds — never judged). Replay of that night: 406 open PRs · 107 with a FAIL · each admission 20 s of wall clock.
//   ① the 6 priority PRs (3 p0 lane lines · 3 over-strict rationale comments) are all measured in the FIRST run · the rest deferred
//   ② p0 ⊕ rationale ⊕ require holds → DELEGATION waiver row (the same judge — ordering only)
//   ③ over-strict PR whose snapshot head is old → measured and waived on its current head (prNow), never the snapshot head
//   ④ over-strict PR with a security finding → no waiver · crown decision card
//   ⑤ p0 PR without a rationale → returned for repair (never waived)
// REVIEW-WAIVER-PRIORITY-FAIRNESS (three ticks · 9 p0 ⊕ 5 over-strict > max_per_run 6 · 25 FAIL PRs > comment_reads_per_run 20):
//   ⑥ the priority slots rotate — every priority PR gets a slot within 3 ticks
//   ⑦ a priority PR whose current head is unreadable is held (never measured on its snapshot head)
//   ⑧ comment reads rotate — rationale comments behind 20 always-active PRs (whose reads fail) are found by the 2nd tick
//   ⑨ a newer FAIL after the rationale drops the PR from the priority set (a cached hit is not reused once its key changed)
// REVIEW-WAIVER-PRIORITY-SLOT-WASTE (replay of 12-10 22:03Z ⊕ 22:27Z · three ticks · 6 p0 lane ⊕ 6 over-strict > max_per_run 6):
//   ⑩ 22:03 — local-git-latest stale: every priority read fails → held 6, and the held lane PRs keep their turn (no slot stamp)
//   ⑪ 22:27 — the same lane PRs (#45141 · #45171 …) take the slots ahead of the over-strict PRs whose admission on this head is
//      already settled (waived · not-required · receipt-security-repair) → measured and judged (waiver) in that tick
//   ⑫ a settled priority PR never spends a slot or a current-head read (settled counted · 0 prNow for them over all ticks)
// No shadow mode.
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import { parseReviewHoldPolicy, readReviewWaivers, reviewAdmission, type ReviewAdmission } from '../../../land-graph/review-hold.js';
import { parseReviewWaiverPolicy, runReviewWaiver, type ReviewWaiverPorts } from '../../../land-graph/review-waiver.js';
import type { SimWorldScenario } from '../types.js';
import { HOLD_TEXT, policyText } from './review-waiver-collect-prefilter.js';

const H = (c: string) => c.repeat(40);
const FAIL_AT = '2026-12-10T17:30:00Z';
const NOW = new Date('2026-12-10T18:39:00Z');
const OPEN = 406, FAILING = 107, COST_MS = 20_000;
// p0 lane ⊕ rationale · p0 lane (stacked line form) ⊕ rationale · p0 lane without rationale
const P0_WAIVE = 45141, P0_STACK = 45172, P0_NORAT = 45167;
// over-strict comment · old snapshot head · security finding
const OS_WAIVE = 45163, OS_MOVED = 45166, OS_SEC = 45171;
const PRIORITY = [P0_WAIVE, P0_STACK, P0_NORAT, OS_WAIVE, OS_MOVED, OS_SEC];
const PRIORITY_TEXT = `
priority: { lane_tags: [p0], over_strict: true, comment_reads_per_run: 20, max_per_run: 6 }
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-WAIVER-COLLECT-THROUGHPUT',
  title: 'Review waiver replay of 12-11 night: 406 PRs / 107 FAIL at 20 s each → the 6 p0 ⊕ over-strict PRs are measured first on their current head · waiver / card / repair by the same rules',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'review-waiver-collect-throughput');
    const text = policyText(new Date(NOW.getTime() + 30 * 86_400_000).toISOString()) + PRIORITY_TEXT;
    const policy = parseReviewWaiverPolicy(text);
    const hold = parseReviewHoldPolicy(HOLD_TEXT, { delegationsText: text });
    const reviewer = resourceFacts().review.primary;
    const ledger = new DecisionLedger({ stateDir: join(root, 'decisions'), now: () => NOW, resolveVersion: () => ({ released: '0.4.9', dev: '0.4.10-dev.0' }) as never });
    const pr = (n: number, head = H('a'), updatedAt = '2026-12-10T12:00:00Z'): PrInfo =>
      ({ number: n, head, base: 'main', draft: false, state: 'OPEN', title: `sim ${n}`, author: 'SIM', files: ['src/sim/x.ts'], updatedAt });
    // Listing order puts the priority PRs last (the old fair order measured them never); over-strict PRs were active most recently.
    const others = Array.from({ length: OPEN - PRIORITY.length }, (_, i) => pr(40000 + i));
    const prs = [...others, ...PRIORITY.map(n => pr(n, H('a'), [OS_WAIVE, OS_MOVED, OS_SEC].includes(n) ? '2026-12-10T18:20:00Z' : '2026-12-10T12:00:00Z'))];
    const failing = new Set([...others.slice(0, FAILING - PRIORITY.length).map(p => p.number), ...PRIORITY]);
    const current = (n: number) => (n === OS_MOVED ? H('b') : H('a'));
    let wall = 0;
    const measured: { pr: number; head: string }[] = [];
    const rationale = (n: number) => ({ at: '2026-12-10T18:15:00Z', author: 'claude-op', url: `https://example.test/pull/${n}#c`,
      text: '[review-over-strict] r1 r3 r5 contradict each other · edge-case wording only, no runtime path changes' });
    const ports: ReviewWaiverPorts = {
      now: () => NOW, stateRoot: root, clock: () => wall,
      listPrs: async () => prs,
      laneLines: () => [`${P0_WAIVE}|p0 head=aaaaaaaaaaaa receipt=sim · review fail = contradictory rounds → [review-over-strict]`,
        `${P0_STACK}|stack: base #1 landed · GREEN · p0 head=aaaaaaaaaaaa`, `${P0_NORAT}|p0 head=aaaaaaaaaaaa · lecture integ`,
        `${others[0]!.number}|p1 green-intake head=aaaaaaaaaaaa`],
      hasFail: (n) => failing.has(n),
      lastFailAt: (n) => (failing.has(n) ? FAIL_AT : null),
      admissionKey: (p) => `${p.head}|sim`,
      admission: (p) => {
        wall += COST_MS; measured.push({ pr: p.number, head: p.head });
        return reviewAdmission({ pr: p.number, head: p.head, title: p.title, labels: [], files: p.files, landHold: null,
          pregateSecurity: { status: 'REVIEW_REQUIRED', candidates: 1 }, reviews: [{ head: current(p.number), verdict: 'FAIL', reviewer, at: FAIL_AT }],
          waivers: readReviewWaivers(root, hold, p.number), carries: () => ({ same: false, unmeasured: false, reason: 'PR-own diff changed' }) }, hold);
      },
      pregate: (p) => ({ status: 'LIGHT_PASS_NOT_FULL_GATE', head: p.head, carried: false }),
      review: (n) => ({ securityFindings: n === OS_SEC ? ['token written to a world-readable log'] : [], mustFix: ['Missing edge-case test'], reviewer, failAt: FAIL_AT }),
      securityPathContact: () => false,
      comments: async (n) => (n === P0_NORAT || !PRIORITY.includes(n) ? [] : [rationale(n)]),
      comment: async () => true,
      prState: async () => 'OPEN',
      prNow: async (n) => { const p = prs.find(x => x.number === n); return p ? { ...p, head: current(n) } : null; },
      prUrl: (n) => `https://example.test/pull/${n}`, diffStats: () => '1 file changed', ledger,
      cardMessage: () => null, cardStatus: () => {}, crownIds: () => ['1'],
      sendBack: async () => ({ mailed: true, commented: true }), digest: async () => true,
      reviewHoldPolicy: () => hold, callLLM: null,
    };
    const r = await runReviewWaiver(ports, policy, { root: join(root, 'graph-state') });
    const waivers = (n: number) => readReviewWaivers(root, hold, n);
    const cards = ledger.list({ status: 'all' });
    ctx.recorder.event('review-waiver-collect-throughput:run', { status: r.status, timing: r.timing, measured: measured.length,
      waived: r.waived, escalated: r.escalated.map(e => e.pr), repair: r.repair.map(x => x.pr) });
    const firstSix = measured.slice(0, PRIORITY.length).map(m => m.pr).sort().join(',');
    const problems = [
      firstSix !== [...PRIORITY].sort().join(',') ? `the first ${PRIORITY.length} measured were ${firstSix} (want the p0 ⊕ over-strict PRs)` : '',
      r.timing?.priority?.lane !== 3 || r.timing?.priority?.overStrict !== 3 || r.timing?.priority?.measured !== 6 ? `priority timing ${JSON.stringify(r.timing?.priority)}` : '',
      (r.timing?.deferred?.measure ?? 0) === 0 ? 'nothing deferred (the budget did not bind — the scene proves nothing)' : '',
      measured.some(m => m.pr === OS_MOVED && m.head !== H('b')) ? `${OS_MOVED} measured on its snapshot head` : '',
      ![P0_WAIVE, P0_STACK, OS_WAIVE].every(n => waivers(n).some(w => w.by.startsWith('DELEGATION:'))) ? `p0 / over-strict waivers missing (${r.waived.map(w => w.pr).join(',') || 'none'})` : '',
      !waivers(OS_MOVED).some(w => w.head === H('b') && w.by.startsWith('DELEGATION:')) || waivers(OS_MOVED).some(w => w.head === H('a')) ? `${OS_MOVED} not waived on its current head` : '',
      waivers(OS_SEC).length !== 0 || !cards.some(e => e.refs?.some(x => x.includes(`:${OS_SEC}:`))) ? `${OS_SEC} (security finding) waived or no crown card` : '',
      waivers(P0_NORAT).length !== 0 || !r.repair.some(x => x.pr === P0_NORAT) ? `${P0_NORAT} (no rationale) waived or not returned for repair` : '',
    ].filter(Boolean);
    if (problems.length) return { ok: false, diff: problems.join(' · '), reason: problems[0]! };
    return { ok: true };
  },
}, {
  id: 'REVIEW-WAIVER-PRIORITY-FAIRNESS',
  title: 'Review waiver priority over three ticks: slots and comment reads rotate · unreadable head held · a newer FAIL drops a cached over-strict hit',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'review-waiver-priority-fairness');
    const text = policyText(new Date(NOW.getTime() + 30 * 86_400_000).toISOString()) + PRIORITY_TEXT;
    const policy = parseReviewWaiverPolicy(text);
    const hold = parseReviewHoldPolicy(HOLD_TEXT, { delegationsText: text });
    const reviewer = resourceFacts().review.primary;
    const ledger = new DecisionLedger({ stateDir: join(root, 'decisions'), now: () => NOW, resolveVersion: () => ({ released: '0.4.9', dev: '0.4.10-dev.0' }) as never });
    const LANE = Array.from({ length: 9 }, (_, i) => 46001 + i);
    const BUSY = Array.from({ length: 20 }, (_, i) => 47001 + i);
    const OVER = Array.from({ length: 5 }, (_, i) => 47101 + i);
    const IDLE = Array.from({ length: 20 }, (_, i) => 48001 + i);
    const LATE_FAIL = '2026-12-10T18:50:00Z';
    let now = NOW, tick = 0, wall = 0;
    const failAtOf = (n: number) => (n === OVER[0] && tick === 3 ? LATE_FAIL : FAIL_AT);
    const prs = (): PrInfo[] => [...LANE, ...BUSY, ...OVER, ...IDLE].map(n => ({ number: n, head: H('a'), base: 'main', draft: false, state: 'OPEN' as const,
      title: `sim ${n}`, author: 'SIM', files: ['src/sim/x.ts'], updatedAt: BUSY.includes(n) ? now.toISOString() : '2026-12-10T12:00:00Z' }));
    const measured: Record<number, number[]> = {};
    const slots: Record<number, number[]> = {};
    const ports: ReviewWaiverPorts = {
      now: () => now, stateRoot: root, clock: () => wall,
      listPrs: async () => prs(),
      laneLines: () => LANE.map(n => `${n}|p0 head=aaaaaaaaaaaa`),
      hasFail: (n) => !IDLE.includes(n),
      lastFailAt: (n) => (IDLE.includes(n) ? null : failAtOf(n)),
      admissionKey: (p) => `${p.head}|${failAtOf(p.number)}`,
      admission: (p) => {
        wall += COST_MS; (measured[tick] ??= []).push(p.number);
        return reviewAdmission({ pr: p.number, head: p.head, title: p.title, labels: [], files: p.files, landHold: null,
          pregateSecurity: { status: 'REVIEW_REQUIRED', candidates: 1 }, reviews: [{ head: p.head, verdict: 'FAIL', reviewer, at: failAtOf(p.number) }],
          waivers: readReviewWaivers(root, hold, p.number), carries: () => ({ same: false, unmeasured: false, reason: 'PR-own diff changed' }) }, hold);
      },
      pregate: (p) => ({ status: 'LIGHT_PASS_NOT_FULL_GATE', head: p.head, carried: false }),
      review: (n) => ({ securityFindings: [], mustFix: ['Missing edge-case test'], reviewer, failAt: failAtOf(n) }),
      securityPathContact: () => false,
      comments: async (n) => {
        // The 20 always-active PRs' comments are unreadable every tick: a failed read still rotates (no starvation of OVER).
        if (BUSY.includes(n) || (n === OVER[0] && tick === 3)) throw new Error('comments unreadable');
        return OVER.includes(n) ? [{ at: '2026-12-10T18:15:00Z', author: 'claude-op', url: `https://example.test/pull/${n}#c`, text: '[review-over-strict] contradictory rounds · wording only, no runtime path changes' }] : [];
      },
      comment: async () => true,
      prState: async () => 'OPEN',
      // Collect asks prNow once per priority slot (waive asks again only for a PR it waives).
      prNow: async (n) => {
        if ((slots[tick] ??= []).includes(n)) return prs().find(x => x.number === n) ?? null;
        slots[tick]!.push(n);
        return n === LANE[0] && tick === 1 ? null : prs().find(x => x.number === n) ?? null;
      },
      prUrl: (n) => `https://example.test/pull/${n}`, diffStats: () => '1 file changed', ledger,
      cardMessage: () => null, cardStatus: () => {}, crownIds: () => ['1'],
      sendBack: async () => ({ mailed: true, commented: true }), digest: async () => true,
      reviewHoldPolicy: () => hold, callLLM: null,
    };
    const timings: unknown[] = [];
    for (tick = 1; tick <= 3; tick++) {
      now = new Date(NOW.getTime() + (tick - 1) * 5 * 60_000);
      const r = await runReviewWaiver(ports, policy, { root: join(root, `graph-state-${tick}`) });
      timings.push(r.timing?.priority);
    }
    ctx.recorder.event('review-waiver-priority-fairness:run', { timings, slots, measured });
    const got = (t: number) => (timings[t - 1] ?? {}) as { lane?: number; overStrict?: number; held?: number };
    const slotted = new Set(Object.values(slots).flat());
    const problems = [
      [...LANE, ...OVER].some(n => !slotted.has(n)) ? `priority PRs without a slot in 3 ticks: ${[...LANE, ...OVER].filter(n => !slotted.has(n)).join(',')}` : '',
      !LANE.slice(6).every(n => slots[2]?.includes(n)) ? `the 2nd tick did not rotate to ${LANE.slice(6).join(',')} (slots ${slots[2]?.join(',')})` : '',
      got(1).held !== 1 || measured[1]?.includes(LANE[0]!) ? `unreadable head not held (held ${got(1).held} · measured ${measured[1]?.includes(LANE[0]!)})` : '',
      // REVIEW-WAIVER-PRIORITY-SLOT-WASTE ①: a held PR is not stamped — it keeps its turn and takes a slot in the very next tick.
      !slots[2]?.includes(LANE[0]!) ? `the PR held in tick 1 lost its turn (tick 2 slots ${slots[2]?.join(',')})` : '',
      got(1).overStrict !== 0 || got(2).overStrict !== OVER.length ? `over-strict found ${got(1).overStrict} → ${got(2).overStrict} (want 0 → ${OVER.length})` : '',
      got(3).overStrict !== OVER.length - 1 ? `a newer FAIL kept the cached over-strict hit (tick 3 over-strict ${got(3).overStrict})` : '',
    ].filter(Boolean);
    if (problems.length) return { ok: false, diff: problems.join(' · '), reason: problems[0]! };
    return { ok: true };
  },
}, {
  id: 'REVIEW-WAIVER-PRIORITY-SLOT-WASTE',
  title: 'Review waiver replay of 12-10 22:03Z ⊕ 22:27Z: held p0 PRs keep their turn and are judged next tick · settled over-strict PRs take no slot',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'review-waiver-priority-slot-waste');
    const text = policyText(new Date(NOW.getTime() + 30 * 86_400_000).toISOString()) + PRIORITY_TEXT;
    const policy = parseReviewWaiverPolicy(text);
    const hold = parseReviewHoldPolicy(HOLD_TEXT, { delegationsText: text });
    const reviewer = resourceFacts().review.primary;
    const ledger = new DecisionLedger({ stateDir: join(root, 'decisions'), now: () => NOW, resolveVersion: () => ({ released: '0.4.9', dev: '0.4.10-dev.0' }) as never });
    // 22:03 lane: four review-fail p0 PRs with a rationale · two p0 lines whose review is not required on this head.
    const FAILING_P0 = [45141, 45171, 45091, 45149], NOT_REQ_P0 = [43813, 44155];
    const LANE = [...FAILING_P0, ...NOT_REQ_P0];
    // over-strict rationale comments on PRs already settled on this head (the 22:27 slots): receipt repair · waived ×4 · not required.
    const OVER = [42843, 42856, 42883, 42890, 42909, 42941];
    const settledOf = (n: number): ReviewAdmission | null => n === 42843
      ? { admit: false, cls: 'receipt-security-repair', why: 'Original receipt lacks security information' }
      : n === 42941 || NOT_REQ_P0.includes(n) ? { admit: true, via: 'not-required', why: 'review not required' }
        : OVER.includes(n) ? { admit: true, via: 'waiver', why: 'review · waived by DELEGATION on this head' } : null;
    const TICKS = ['2026-12-10T22:03:48Z', '2026-12-10T22:27:16Z', '2026-12-10T22:33:00Z'].map(t => new Date(t));
    let tick = 0, wall = 0;
    const prs = (): PrInfo[] => [...LANE, ...OVER].map(n => ({ number: n, head: H('a'), base: 'main', draft: false, state: 'OPEN' as const,
      title: `sim ${n}`, author: 'SIM', files: ['src/sim/x.ts'], updatedAt: '2026-12-10T12:00:00Z' }));
    const reads: Record<number, number[]> = {};
    const measured: Record<number, number[]> = {};
    const ports: ReviewWaiverPorts = {
      now: () => TICKS[tick - 1]!, stateRoot: root, clock: () => wall,
      listPrs: async () => prs(),
      laneLines: () => LANE.map(n => `${n}|p0 head=aaaaaaaaaaaa`),
      hasFail: () => true,
      lastFailAt: () => FAIL_AT,
      // The admission key carries the waivers (live: head ⊕ reviews ⊕ waivers) — a new waiver unsettles nothing by accident.
      admissionKey: (p) => `${p.head}|w${readReviewWaivers(root, hold, p.number).length}`,
      // 1 s admissions: the budget does not bind here — every readable PR is measured (and cached) the run it is seen.
      admission: (p) => {
        wall += 1_000; (measured[tick] ??= []).push(p.number);
        return settledOf(p.number) ?? reviewAdmission({ pr: p.number, head: p.head, title: p.title, labels: [], files: p.files, landHold: null,
          pregateSecurity: { status: 'REVIEW_REQUIRED', candidates: 1 }, reviews: [{ head: p.head, verdict: 'FAIL', reviewer, at: FAIL_AT }],
          waivers: readReviewWaivers(root, hold, p.number), carries: () => ({ same: false, unmeasured: false, reason: 'PR-own diff changed' }) }, hold);
      },
      pregate: (p) => ({ status: 'LIGHT_PASS_NOT_FULL_GATE', head: p.head, carried: false }),
      review: () => ({ securityFindings: [], mustFix: ['Missing edge-case test'], reviewer, failAt: FAIL_AT }),
      securityPathContact: () => false,
      comments: async () => [{ at: '2026-12-10T18:15:00Z', author: 'claude-op', url: 'https://example.test/pull/1#c',
        text: '[review-over-strict] contradictory rounds · wording only, no runtime path changes' }],
      comment: async () => true,
      prState: async () => 'OPEN',
      // 22:03: local-git-latest stale → every current-head read fails closed (live: resolveLandPrNow → null).
      prNow: async (n) => { (reads[tick] ??= []).push(n); return tick === 1 ? null : prs().find(x => x.number === n) ?? null; },
      prUrl: (n) => `https://example.test/pull/${n}`, diffStats: () => '1 file changed', ledger,
      cardMessage: () => null, cardStatus: () => {}, crownIds: () => ['1'],
      sendBack: async () => ({ mailed: true, commented: true }), digest: async () => true,
      reviewHoldPolicy: () => hold, callLLM: null,
    };
    const timings: Array<{ held?: number; measured?: number; settled?: number } | undefined> = [];
    for (tick = 1; tick <= TICKS.length; tick++) {
      const r = await runReviewWaiver(ports, policy, { root: join(root, `graph-state-${tick}`) });
      timings.push(r.timing?.priority);
    }
    ctx.recorder.event('review-waiver-priority-slot-waste:run', { timings, reads, measured });
    const waived = (n: number) => readReviewWaivers(root, hold, n).some(w => w.by.startsWith('DELEGATION:'));
    const t = (k: number) => timings[k - 1] ?? {};
    const overReads = Object.values(reads).flat().filter(n => OVER.includes(n));
    const problems = [
      t(1).held !== LANE.length || (t(1).measured ?? 0) !== 0 ? `22:03 not held ${LANE.length} (held ${t(1).held} · measured ${t(1).measured})` : '',
      ![45141, 45171].every(n => reads[2]?.includes(n) && measured[2]?.includes(n)) ? `22:27 did not read ⊕ measure 45141 · 45171 (reads ${reads[2]?.join(',')})` : '',
      !FAILING_P0.every(waived) ? `p0 review-fail PRs not judged to a waiver (${FAILING_P0.filter(n => !waived(n)).join(',')})` : '',
      overReads.length ? `settled over-strict PRs spent a current-head read: ${overReads.join(',')}` : '',
      (t(3).settled ?? 0) < OVER.length ? `settled PRs not left out at 22:33 (settled ${t(3).settled})` : '',
    ].filter(Boolean);
    if (problems.length) return { ok: false, diff: problems.join(' · '), reason: problems[0]! };
    return { ok: true };
  },
}];
