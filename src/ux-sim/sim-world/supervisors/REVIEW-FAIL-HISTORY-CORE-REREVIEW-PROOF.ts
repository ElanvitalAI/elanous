// REVIEW-FAIL-HISTORY-CORE-REREVIEW-PROOF (0.4.19 P1 · 대표 12-18 12:5x 결정 B).
// S: 12-16 #46741 (security-4 authz) landed with r1's 3 core musts open; and inside the absence delegation window a fix head of a FAILed
//    core PR whose own diff changed is «review not required» — the r1 FAIL does not carry to it (new own diff), so nobody reads the fix.
// C: 대표 «리뷰 FAIL 이력이 있는 PR 이 새 head 를 올리면 — 코어·보안 경로는 새 head 에 새 리뷰(clear) 필수 · 나머지(엣지)는 스마트 영수증 승계 유지».
// A: graphs/policies/land-review-hold.yaml require_review.fail_history_rereview (path sets = the EXISTING security-4 · gate-code ·
//    review-depth core tables · clear_scope own-diff). The real admission (reviewAdmission over the shipped policy, inside the window):
//   C1  core path (review_core) · FAIL on H0 · new own diff H1 with no review → review-required · why starts FAIL-HISTORY-CORE-REREVIEW
//   C1s security-4 path (src/auth/…) · same history → review-required (same code)
//   C2  the same core PR with a PASS on H1 → admit clear (the rule asks a review, it never blocks a reviewed head)
//   C3  core PR · PASS on H1 · H2 = main-merge-only head of H1 (same PR-own diff) → admit carried (smart receipt · clear_scope own-diff)
//       · the same with clear_scope head (policy variant) → review-required (only this exact head)
//   E1  edge path (apps/…) · same FAIL history · no review → admit not-required (receipt-carry / the window unchanged for edge)
//   E2  core path · no FAIL history → admit not-required (unchanged)
//   E3  FAIL history · files unreadable (empty list) → review-required (fail closed)
//   E4  a live policy copy without fail_history_rereview → load fails closed
// 세 얼굴: 관측 = admission why «FAIL-HISTORY-CORE-REREVIEW: …» (decision cls review-required) · 판단 근거 = land-review-hold.yaml
//          fail_history_rereview ⊕ the three path tables · 수복과 인계 = review-required → the review loop reviews the new head once. No shadow mode.
import { SCENE_ABSENCE_WINDOW } from '../scene-absence-window.js';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { FAIL_HISTORY_REREVIEW_CODE, LAND_REVIEW_HOLD_POLICY_FILE, loadReviewHoldPolicy, reviewAdmission, type ReviewHoldFacts, type ReviewHoldPolicy, type ReviewRecord } from '../../../land-graph/review-hold.js';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const H0 = 'a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0';
const H1 = 'b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1';
const H2 = 'c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2';
/** H2 is a main-merge-only head of H1 (same PR-own diff) · H0 is an older own diff. */
const carries: ReviewHoldFacts['carries'] = (_k, old) => old === H1
  ? { same: true, via: 'patch-id', patchId: 'p1' }
  : { same: false, unmeasured: false, reason: 'PR-own diff changed' };

export function failHistoryCase() {
  const policy = { ...loadReviewHoldPolicy(LAND_REVIEW_HOLD_POLICY_FILE), absenceDelegation: SCENE_ABSENCE_WINDOW };
  const now = Date.parse(policy.absenceDelegation!.grantedAt) + 3_600_000;
  const at = (m: number) => new Date(now - m * 60_000).toISOString();
  // r1: a classified FAIL · 0 security-4 · edge-only (non-blocking) — the old path admitted any new own diff «not required» in the window
  const fail: ReviewRecord = { head: H0, verdict: 'fail', reviewer: 'terra', at: at(30), security: 0, must: 1,
    proof: { findings: [{ text: 'missing edge recipe', class: 'edge' }] } as unknown as ReviewRecord['proof'] };
  const pass = (head: string): ReviewRecord => ({ head, verdict: 'pass', reviewer: 'terra', at: at(5), security: 0, must: 0 });
  const facts = (head: string, files: string[], reviews: ReviewRecord[]): ReviewHoldFacts => ({
    pr: 48001, head, title: 'fix after r1', labels: [], files, landHold: null,
    pregateSecurity: { status: 'LIGHT_PASS_NOT_FULL_GATE', candidates: 0 }, postLand: true, reviews, waivers: [], carries, now,
    repairPush: () => false, // not an auto-repair head (#47545 rule stays out of this scene)
  });
  const show = (a: ReturnType<typeof reviewAdmission>) => (a.admit ? `admit:${a.via}` : a.cls);
  const run = (head: string, files: string[], reviews: ReviewRecord[], p: ReviewHoldPolicy = policy) => reviewAdmission(facts(head, files, reviews), p);
  const CORE = ['src/agent-mission/review-loop.ts'];
  const SEC = ['src/auth/session-guard.ts'];
  const EDGE = ['apps/desktop/src/first-run-hub.ts'];
  const c1 = run(H1, CORE, [fail]);
  const c1s = run(H1, SEC, [fail]);
  const c2 = run(H1, CORE, [fail, pass(H1)]);
  const c3 = run(H2, CORE, [fail, pass(H1)]);
  const headScope: ReviewHoldPolicy = { ...policy, failHistoryRereview: { ...policy.failHistoryRereview!, clearScope: 'head' } };
  const c3head = run(H2, CORE, [fail, pass(H1)], headScope);
  const e1 = run(H1, EDGE, [fail]);
  const e2 = run(H1, CORE, []);
  const e3 = run(H1, [], [fail]);
  const dir = mkdtempSync(join(tmpdir(), 'fail-history-missing-'));
  let e4 = 'loaded';
  try {
    const text = readFileSync(LAND_REVIEW_HOLD_POLICY_FILE, 'utf8');
    const stripped = text.replace(/ {2}fail_history_rereview:\n( {4}\S.*\n)+/, '');
    const p = join(dir, 'land-review-hold.yaml');
    writeFileSync(p, stripped.replace('delegation_policy: graphs/policies/review-waiver-delegation.yaml', `delegation_policy: ${join(REPO, 'graphs/policies/review-waiver-delegation.yaml')}`));
    try { loadReviewHoldPolicy(p); } catch (e) { e4 = /fail_history_rereview missing/.test(String(e)) ? 'fail-closed' : `other: ${String(e).slice(0, 80)}`; }
  } finally { rmSync(dir, { recursive: true, force: true }); }
  const coded = (a: ReturnType<typeof reviewAdmission>) => !a.admit && a.why.includes(FAIL_HISTORY_REREVIEW_CODE);
  const observed = {
    c1: show(c1), c1Code: coded(c1), c1s: show(c1s), c1sCode: coded(c1s) && !c1s.admit && /security4:auth:src\/auth\//.test(c1s.why),
    c2: show(c2), c3: show(c3), c3head: show(c3head), e1: show(e1), e2: show(e2), e3: show(e3), e3Code: coded(e3), e4,
  };
  const expected = {
    c1: 'review-required', c1Code: true, c1s: 'review-required', c1sCode: true,
    c2: 'admit:clear', c3: 'admit:carried', c3head: 'review-required', e1: 'admit:not-required', e2: 'admit:not-required',
    e3: 'review-required', e3Code: true, e4: 'fail-closed',
  };
  return { observed, expected };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-FAIL-HISTORY-CORE-REREVIEW-PROOF',
  title: 'A core / security PR with a review FAIL on an earlier head needs a clearing review of its new head; edge keeps the receipt carry',
  async run(ctx) {
    const { observed, expected } = failHistoryCase();
    const wrong = Object.keys(expected).filter(k => JSON.stringify((observed as Record<string, unknown>)[k]) !== JSON.stringify((expected as Record<string, unknown>)[k]));
    ctx.recorder.event('review.fail-history-core-rereview', { observed });
    if (wrong.length) return { ok: false, reason: 'observed ≠ expected', diff: wrong.map(k => `${k}=${JSON.stringify((observed as Record<string, unknown>)[k])} (want ${JSON.stringify((expected as Record<string, unknown>)[k])})`).join(' · ').slice(0, 900) };
    return { ok: true };
  },
}];
