// REVIEW-NO-HARDCODED-REVIEWERS B3a (대표 12-17 07:5x) — the reviewer set is the review.yaml `reviewers` keys; no name list in code.
//   PARITY      the shipped policy keeps the old set · order · mix keys · fingerprint (omit_at_zero rows absent at 0)
//   ADD-ROW     a new reviewer row at weight 0 appears in the set with no code change — the decisions of every PR stay the same
//   ADD-WEIGHT  the same row given a weight takes PRs (it is a reviewer like any other)
//   GUARD       every review-host-caps placement key is a policy reviewer (the parse checks the form only — B3a)
import { describe, expect, test } from 'bun:test';
import { decideReviewer, loadReviewMixPolicy, parseReviewMixPolicy, reviewersOf, type ReviewSignals } from './index.js';
import { llmPackView } from '../resource-facts/llm-pack.js';
import { loadReviewPlacementPolicy, parseReviewPlacementPolicy } from '../../agent-substrate/review-placement.js';

const base = (): Record<string, unknown> => JSON.parse(JSON.stringify(llmPackView('review-mix'))) as Record<string, unknown>;
const ok: ReviewSignals = { codexLevel: 'L0', claude: { account: 'a1', home: null, looked: [], unmeasured: false }, grokUsable: true, weeklyUsableAt: () => true, geminiBlocked: null };
// source: a run of consecutive PR numbers wide enough to visit every slot of the shipped mix (≤ 100 slots)
const PRS = Array.from({ length: 200 }, (_, i) => 46000 + i);

describe('REVIEW-NO-HARDCODED-REVIEWERS B3a', () => {
  test('PARITY: the shipped set and order are the review.yaml keys · omit_at_zero rows are absent from the mix at weight 0', () => {
    const p = loadReviewMixPolicy();
    const keys = Object.keys((base().reviewers ?? {}) as Record<string, unknown>);
    expect(reviewersOf(p)).toEqual(keys);
    for (const r of keys) {
      if (p.reviewers[r]!.omitAtZero && !(p.mix[r]! > 0)) expect(Object.hasOwn(p.mix, r)).toBe(false);
      if (!p.reviewers[r]!.omitAtZero) expect(Object.hasOwn(p.mix, r)).toBe(true);
    }
  });
  test('FINGERPRINT (#47157 r1b): the decision fingerprint and line are the old fixed-order strings — cached decisions and sticky pins stay valid', () => {
    // 출처: the pre-B3a reviewerFingerprint form (MIX_REVIEWERS order terra/claude-acp/gemini-acp · agy-claude·grok written only when weighted)
    const pinned = { ...loadReviewMixPolicy(), mix: { terra: 1, 'claude-acp': 1, 'gemini-acp': 0 }, adaptive: undefined };
    const d = decideReviewer({ pr: 7, policy: pinned, signals: ok });
    expect(d.fingerprint).toBe('reviewer=claude-acp · primary=claude-acp · mix=terra:1/claude-acp:1/gemini-acp:0 · slot=1/2 · pr=7 · account=a1');
    expect(d.line.startsWith('[review-mix] #7 slot 1/2 → primary claude-acp → claude-acp (account a1)')).toBe(true);
    const t = decideReviewer({ pr: 8, policy: pinned, signals: ok });
    expect(t.fingerprint).toBe('reviewer=terra · primary=terra · mix=terra:1/claude-acp:1/gemini-acp:0 · slot=0/2 · pr=8');
  });
  test('ADD-ROW: a new reviewer row at weight 0 joins the set with no code change · every decision stays the same', () => {
    const v = base();
    const rv = v.reviewers as Record<string, Record<string, unknown>>;
    const fam = ((v.independence as Record<string, unknown>).reviewer_family ?? {}) as Record<string, string>;
    const added = parseReviewMixPolicy({ ...v, reviewers: { ...rv, 'new-acp': { engine: 'claude-acp', acp_backend: 'claude', channels: ['acp'] } },
      independence: { ...(v.independence as Record<string, unknown>), reviewer_family: { ...fam, 'new-acp': 'claude' } } });
    const shipped = parseReviewMixPolicy(v);
    expect(reviewersOf(added)).toEqual([...reviewersOf(shipped), 'new-acp']);
    expect(added.mix['new-acp']).toBe(0);
    for (const pr of PRS) {
      const a = decideReviewer({ pr, policy: added, signals: ok });
      const b = decideReviewer({ pr, policy: shipped, signals: ok });
      expect([a.reviewer, a.order]).toEqual([b.reviewer, b.order]);
    }
  });
  test('ADD-WEIGHT: the new row with a weight takes PRs like any reviewer', () => {
    const v = base();
    const rv = v.reviewers as Record<string, Record<string, unknown>>;
    const fam = ((v.independence as Record<string, unknown>).reviewer_family ?? {}) as Record<string, string>;
    const mix = { ...(v.review_mix as Record<string, number>), 'new-acp': 1 };
    const weighted = parseReviewMixPolicy({ ...v, review_mix: mix, adaptive: undefined,
      reviewers: { ...rv, 'new-acp': { engine: 'claude-acp', acp_backend: 'claude', channels: ['acp'] } },
      independence: { ...(v.independence as Record<string, unknown>), reviewer_family: { ...fam, 'new-acp': 'claude' } } });
    expect(PRS.some((pr) => decideReviewer({ pr, policy: weighted, signals: ok }).reviewer === 'new-acp')).toBe(true);
  });
  test('GUARD: every review-host-caps placement key is a reviewer of the policy', () => {
    const keys = reviewersOf(loadReviewMixPolicy());
    const placement = loadReviewPlacementPolicy();
    for (const k of [...Object.keys(placement.localSlots ?? {}), ...Object.keys(placement.relay?.backends ?? {})]) expect(keys).toContain(k);
    // #47157 r1 should ②: the shipped HQ lane covers every reviewer the shipped mix weighs (the ops value stays in range)
    const p = loadReviewMixPolicy();
    for (const r of reviewersOf(p).filter((x) => (p.mix[x] ?? 0) > 0)) expect([r, (placement.localSlots?.[r] ?? 0) > 0]).toEqual([r, true]);
  });
  test('FORBID (#47157 r1 should ①): a placement key naming a forbidden family is refused at parse (the pack forbid list · no name in code)', () => {
    const doc = { placement: { acp_local_slots: { [`${loadReviewMixPolicy().forbid[0]}-x`]: 1 }, remote_entry: 'e', remote_config_dir: 'c',
      ssh_connect_timeout_sec: 5, hosts_tried_max: 3, wait_poll_sec: 60, wait_max_min: 30 } }; // 출처: review-host-caps.yaml 출하 꼴(#47157 장면)
    expect(() => parseReviewPlacementPolicy(doc)).toThrow(/is not a reviewer/u);
    expect(() => parseReviewPlacementPolicy({ ...doc, placement: { ...doc.placement, acp_local_slots: { 'new-acp': 1 } } })).not.toThrow();
  });
});
