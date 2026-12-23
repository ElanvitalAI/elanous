// GOAL-TC-RX-MULTI-SUBJECT-AND-SUBJECT-FIELD-PROOF (0.4.23 P0 · cell SCENE-AUTHOR-5ADAE41F676152F91F88C069).
// S: TC-RX-MULTI-SUBJECT-AND-SUBJECT-FIELD ④ landed in the real lever (src/kit/elan-organ/rx-levers-bodies.ts
//    reviewerSwapPull · «one pull takes the worst reviewer AND every other reviewer that failed as a dead one
//    does — never the last one standing»), but nothing proved it at a real entry point with synthetic events.
// Q: does one reviewerSwapLever pull, fed the synthetic review-loop state of a two-dead-reviewer hour, exclude
//    BOTH dead reviewers in that one pull (never just the worst), keep a one-stray-run reviewer, and refuse to
//    swap the last reviewer standing?
// A: drive the SHIPPED lever (imported, not re-implemented) with synthetic ReviewSwapState/Ports — the same shape
//    liveReviewSwapPorts returns — and judge the pull result text + resulting state. Expect green: the ④ row in
//    the TC-FLOW-CAPACITY-SIM expect table (TC-FLOW-S2-REVIEWER-DEATH green since 2026-12-20) already depends on
//    this behaviour; this scene is its entry-point proof. No shadow mode.
// 세 얼굴: 관측 = recorder events goal-tc-rx-multi-subject (pull texts · state deltas) /
//   판단 근거 = the judge lines below (the ④ acceptance lines) /
//   수복과 인계 = a red here means rx-levers-bodies ④ regressed — hand the diff to the TC organ owner.
import { reviewerSwapLever, type ReviewSwapPorts, type ReviewSwapState } from '../../../kit/elan-organ/rx-levers-bodies.js';
import type { OwedRx } from '../../../kit/elan-organ/rx-actor.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const HOUR_MIN = 60;
/** synthetic state: run keys «pr@iso» as noResultByReviewer parses them · picks name the reviewer of each run */
function state(opts: { dead: [string, number][]; stray?: [string, number]; picks?: Array<{ at: string; pr: number; reviewer: string }> }): ReviewSwapState {
  const headRuns: ReviewSwapState['headRuns'] = {};
  const picks = [...(opts.picks ?? [])];
  let pr = 500;
  for (const [who, n] of [...opts.dead, ...(opts.stray ? [opts.stray] : [])]) {
    for (let i = 0; i < n; i++) {
      pr += 1;
      headRuns[`${pr}@2026-12-21T10:${String(10 + pr % 50).padStart(2, '0')}:00.000Z`] = { n: 1, at: '2026-12-21T10:30:00.000Z' };
      picks.push({ pr, reviewer: who, at: '2026-12-21T10:30:00.000Z' });
    }
  }
  return { overload: {}, headRuns, picks };
}
function ports(s: ReviewSwapState, reviewers: string[], policy = { streakMax: 3, coolMin: 30 }): ReviewSwapPorts {
  return {
    read: () => s,
    write: (x) => { Object.assign(s, x); return true; },
    policy: () => policy,
    reviewers,
  };
}
const at = (iso: string) => new Date(iso);
const T = '2026-12-21T11:00:00.000Z'; // now: every headRun above is < 1 h old
const RX: OwedRx = {
  kind: 'rx', id: 'reviewer-swap-scene', elan: 'tc', kpi: 'reviewer-swap', symptom: 'synthetic reviewer no-result state',
  actor: 'TC', door: 'reviewer-swap', due: T, verify: 'reviewer-swap measured', succession: ['OP'], step: 0,
  status: 'open', at: T, organ: 'tc',
};

async function pullOnce(label: string, s: ReviewSwapState, reviewers: string[]) {
  const pull = reviewerSwapLever(ports(s, reviewers));
  const res = pull(RX, at(T));
  return { label, res };
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const gaps: string[] = [];
  const pulls: string[] = [];

  // ④ main proof — two dead reviewers of the same cause go out in ONE tick
  const s1 = state({ dead: [['acp-claude', 5], ['agy-claude', 4]] });
  const p1 = await pullOnce('two-dead', s1, ['terra', 'acp-claude', 'agy-claude']);
  pulls.push(`${p1.label}: ok=${p1.res.ok} ${p1.res.ok ? p1.res.why : p1.res.why}`);
  if (!p1.res.ok) gaps.push(`one pull on two dead reviewers returned ok:false (${p1.res.why}) — ④ says ONE tick takes both`);
  else {
    if (!/also out: .*agy-claude/u.test(p1.res.why) || !p1.res.why.includes('acp-claude')) gaps.push(`pull text does not name BOTH dead reviewers out: «${p1.res.why}»`);
    const out1 = Object.keys(s1.overload);
    if (!out1.includes('acp-claude') || !out1.includes('agy-claude')) gaps.push(`resulting overload state has [${out1.join(', ')}] — both dead reviewers must be swapped out in one pull`);
  }

  // a reviewer with one stray no-result run (< overload_streak_max) stays
  const s2 = state({ dead: [['acp-claude', 5]], stray: ['agy-claude', 1] });
  const p2 = await pullOnce('stray-stays', s2, ['terra', 'acp-claude', 'agy-claude']);
  pulls.push(`${p2.label}: ${p2.res.ok ? p2.res.why : p2.res.why}`);
  if ('agy-claude' in s2.overload) gaps.push(`a 1-run reviewer was swapped (${p2.res.why}) — ④ keeps a reviewer with one stray no-result run`);
  if ('acp-claude' in s2.overload === false) gaps.push(`the 5-run reviewer was not swapped (${p2.res.why}) — ④ must still swap the dead one`);

  // never the last one standing
  const s3 = state({ dead: [['terra', 5]] });
  const p3 = await pullOnce('last-standing', s3, ['terra']);
  pulls.push(`${p3.label}: ${p3.res.ok ? p3.res.why : p3.res.why}`);
  if (p3.res.ok) gaps.push(`the last reviewer standing was swapped out (${p3.res.why}) — ④ forbids swapping the last enabled reviewer`);
  else if (!/last reviewer standing/u.test(p3.res.why)) gaps.push(`last-standing refusal lost its reason: «${p3.res.why}»`);

  ctx.recorder.event('goal-tc-rx-multi-subject', { pulls: pulls.join(' · '), gaps: gaps.join(' · ') || 'none' });
  if (!gaps.length) return { ok: true };
  return { ok: false, reason: 'entry-point proof of TC-RX-MULTI-SUBJECT ④ failed (reviewerSwapLever regressed or the synthetic state shape drifted)', diff: JSON.stringify({ gaps, pulls }) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-TC-RX-MULTI-SUBJECT-AND-SUBJECT-FIELD-PROOF',
  title: 'TC-RX-MULTI-SUBJECT ④ 진입점 증명 — reviewerSwapLever 한 풀에 죽은 리뷰어 전원 교체·한 번 실수 리뷰어 유지·마지막 1명 보존',
  engines: ['graph'] as const,
  run,
}];
