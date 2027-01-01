// LAND-TRAIN-HOLD-REVIEW-REQUIRED (0.4.6 P0) — literal scenes of the 12-05 incident. Policy below is a literal (independent of the
// shipped YAML); one scene only proves the shipped YAML parses with the same rules.
import { describe, expect, test } from 'bun:test';
import { gitAt } from '../git-fs/smart-run.js';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decide, type Facts, type PrInfo } from './land-graph.js';
import {
  createLiveReviewHold, createReviewIndex, heldMark, loadReviewHoldPolicy, LAND_REVIEW_HOLD_POLICY_FILE, parseReviewHoldPolicy, readPregateSecurity,
  readReviewWaivers, reviewAdmission, writeReviewWaiver, type ReviewHoldFacts,
} from './review-hold.js';
import { parsePrTriagePolicy, prAgingPolicyPath, triageRows, type TriagePr } from '../kit/pr-aging/index.js';
import * as proxy from '../proxy/proxy-identity.js';
import { SCENE_ABSENCE_WINDOW } from '../ux-sim/sim-world/scene-absence-window.js';
import { fixtureAdmissions, withOwnDiffFixture } from '../ux-sim/sim-world/supervisors/own-diff-carry-and-hunk-guard.js';

const POLICY = parseReviewHoldPolicy(`
version: 1
require_review:
  pregate_status: [REVIEW_REQUIRED]
  min_candidates: 1
  security4_path_contact: true
clear_verdicts: [pass, warn]
fail_verdicts: [fail]
fail_blocks_head: true
waiver:
  ledger: land-graph/review-waivers.jsonl
  actors: [CROWN, OP]
held:
  labels: ['hold:review', 'elanous:do-not-land']
  title_markers: ['[verification · do-not-land]']
`);

const H1 = '1c553a0cbfb1cdc3c891719d0f8544b2c59b496d';
const H0 = '3b09f64835d04cd98dfe6aebd284888f0b06f2d5';
// Identity fakes (the real git identity is proven in src/kit/receipt-identity/receipt-identity.test.ts).
const NONE: ReviewHoldFacts['carries'] = () => ({ same: false, unmeasured: false, reason: 'PR-own diff changed' });
const only = (h0: string): ReviewHoldFacts['carries'] => (_k, h) => (h === h0 ? { same: true, via: 'patch-id', patchId: 'p'.repeat(40) } : { same: false, unmeasured: false, reason: 'changed' });
const ALL: ReviewHoldFacts['carries'] = () => ({ same: true, via: 'patch-id', patchId: 'p'.repeat(40) });
const base = (over: Partial<ReviewHoldFacts> = {}): ReviewHoldFacts => ({
  pr: 42831, head: H1, title: 'fix(pty): reflow scrollback', labels: [], files: ['src/pty/registry.ts'], landHold: null,
  pregateSecurity: { status: 'REVIEW_REQUIRED', candidates: 3 }, reviews: [], waivers: [], carries: NONE, ...over,
});

test('absence delegation rejects empty and reversed windows', () => {
  const policy = readFileSync(LAND_REVIEW_HOLD_POLICY_FILE, 'utf8');
  const withWindow = (granted: string, expires: string) => policy.replace(/(absence_delegation:\s*\n(?:[^\n]*\n)*?\s*granted_at:)\s*[^\n]+/, `$1 ${granted}`).replace(/(absence_delegation:\s*\n(?:[^\n]*\n)*?\s*expires_at:)\s*[^\n]+/, `$1 ${expires}`);
  for (const [granted, expires] of [['2026-12-12T00:00:00Z', '2026-12-12T00:00:00Z'], ['2026-12-13T00:00:00Z', '2026-12-12T00:00:00Z']]) {
    expect(() => parseReviewHoldPolicy(withWindow(granted!, expires!))).toThrow('absence_delegation');
  }
});

describe('KEY-CODE-READ-BEFORE-LANDING', () => {
  const policy = loadReviewHoldPolicy(), now = Date.parse(policy.absenceDelegation!.grantedAt) + 3_600_000;
  const pass = { head: H1, verdict: 'pass', reviewer: 'terra', at: '2026-12-26T00:41:52.000Z', security: 0, must: 0 };
  const ask = (files: string[], over: Partial<ReviewHoldFacts> = {}) => reviewAdmission(base({ files, postLand: true, reviews: [pass], now, ...over }), policy);
  const WIRING = ['src/onboarding/provider-tool-wiring.ts'];

  test('a clear and a waiver are no reading · DIRECTOR reading this head lets it land', () => {
    expect(ask(WIRING)).toMatchObject({ admit: false, cls: 'held', why: expect.stringContaining('REVIEW-42831-EDGE') });
    expect(ask(WIRING, { waivers: [{ pr: 42831, head: H1, by: 'OP', reason: 'ok', at: pass.at }] })).toMatchObject({ admit: false, cls: 'held' });
    expect(ask(WIRING, { directorRead: () => false })).toMatchObject({ admit: false, cls: 'held' });
    expect(ask(WIRING, { directorRead: () => true })).toMatchObject({ admit: true });
  });

  test('narrow: tests, scenes and other key files are not asked for it', () => {
    for (const f of ['src/onboarding/provider-tool-wiring.test.ts', 'src/ux-sim/sim-world/desktop/ai-connect-key-to-tools.ts', 'src/onboarding/key-setup.ts', 'src/nexus/api/vault-api.ts', 'src/app-run/closed-linux.test.ts', 'src/nexus/apps/app-catalog.ts'])
      expect(ask([f])).toMatchObject({ admit: true });
    for (const f of ['src/cli/ai-connect-cli.ts', 'src/cli/secret-cli.ts', 'src/codex-config/migrate.ts', 'src/kit/studio-mcp/claude-desktop.ts', 'src/app-run/closed-linux.ts', 'src/nexus/apps/app-service-runtime.ts', 'src/shell-primitive/closed-place.ts', 'src/plugins/core/isolated-studio-runtime.ts'])
      expect(ask(['docs/x.md', f])).toMatchObject({ admit: false, cls: 'held' });
  });

  test('the live gate asks for exactly this head, and its cache key turns when the reading comes', () => {
    const root = mkdtempSync(join(tmpdir(), 'read-first-'));
    try {
      const read = new Set<string>();
      const live = createLiveReviewHold({ configRoot: root, stateRoot: root, accept: () => true, carries: NONE, policy: () => policy, postLand: () => true, directorRead: (pr, head) => read.has(`${pr}@${head}`) });
      const pr = { number: 7, head: H1, title: 't', files: WIRING };
      expect(live.admission(pr, null, null)).toMatchObject({ admit: false, cls: 'held' });
      const before = live.fp(pr);
      read.add(`7@${H0}`); expect(live.fp(pr)).toBe(before);
      read.add(`7@${H1}`); expect(live.fp(pr)).not.toBe(before);
      expect(live.admission(pr, null, null)).not.toMatchObject({ cls: 'held' });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe('review admission (12-05 incident scenes)', () => {
  // SEC4-REVIEW-PATH-ONLY (대표 12-07 21:5x): 12-07 21:5x #43881 «review pass … — blocks» · #43845 «review warn … — blocks» —
  // a classified (#43779) PASS/WARN with an unsettled core proof counted as FAIL. Knob off = it clears (proof → FU) · a FAIL stays.
  test('SEC4-REVIEW-PATH-ONLY: classified WARN with unsettled core proof clears when proof_blocks_clear_verdict=false · FAIL still blocks', () => {
    const proof = { findings: [{ text: 'x', class: 'core' as const }] };
    const warn = { head: H1, verdict: 'warn', reviewer: 'claude-acp', at: '2026-12-07T12:48:00Z', security: 0, proof, settled: false };
    expect(reviewAdmission(base({ reviews: [warn] }), POLICY)).toMatchObject({ admit: false, cls: 'review-fail' });
    const off = { ...POLICY, proofBlocksClearVerdict: false };
    expect(reviewAdmission(base({ reviews: [warn] }), off)).toMatchObject({ admit: true, via: 'clear' });
    expect(reviewAdmission(base({ reviews: [{ ...warn, verdict: 'fail' }] }), off)).toMatchObject({ admit: false, cls: 'review-fail' });
    expect(reviewAdmission(base({ reviews: [{ ...warn, security: 1 }] }), off)).toMatchObject({ admit: false, cls: 'review-fail' });
    // the shipped policy: the heuristic receipt asks nothing (no path contact → not required) and the knob is off
    // the security axis alone — the expired absence delegation (OP-AUTO-WAIVER-EXPIRE) has its own scene below
    const shipped = { ...loadReviewHoldPolicy(LAND_REVIEW_HOLD_POLICY_FILE), absenceDelegation: null };
    expect(shipped.proofBlocksClearVerdict).toBe(false);
    expect(reviewAdmission(base({ files: ['src/kit/sample/queue.ts'] }), shipped)).toMatchObject({ admit: true, via: 'not-required' });
    expect(reviewAdmission(base({ files: ['src/pty/registry.ts'] }), shipped)).toMatchObject({ admit: true, via: 'not-required' });
  });

  // SECURITY-REVIEW-POST-LAND-ALIGN (대표 12-09 14:5x «평소에는 체크만 · 일반 리뷰만»): replaces «post-land still blocks a known security
  // FAIL» and «post-land retains the receipt security checks» — post-land, security never waits or holds before landing.
  // SECURITY-PRE-LAND-GATE-REMOVE (대표 12-13 08:0x «사전 보안 결함 경로 없애라»): the last two «still hold» lines were pre-land security
  // waits in all but name — an unknown-count FAIL and an unreadable receipt security block now admit post-land too (→ security FU).
  // REVIEW-UNKNOWN-COUNT-FAIL-CLOSED (OP 12-14 20시대 ② «지적 개수를 모르는 FAIL 은 admit 하지 말 것»): the unknown-count FAIL no longer admits
  // post-land — shipped unknown_count_reread 0 (OP 안 A · no re-read loop yet) → review-fail (the delegation list) · its own tests elsewhere.
  test('post-land: path contact · no-candidate-scan receipt · counted security FAIL · unreadable receipt security block admit · an unknown-count FAIL does not', () => {
    // the security axis alone — the expired absence delegation (OP-AUTO-WAIVER-EXPIRE) has its own scene below
    const policy = { ...loadReviewHoldPolicy(LAND_REVIEW_HOLD_POLICY_FILE), absenceDelegation: null };
    const pathContact = base({ postLand: true });
    expect(reviewAdmission(pathContact, policy)).toMatchObject({ admit: true, via: 'not-required' });
    expect(reviewAdmission({ ...pathContact, postLand: false }, policy)).toMatchObject({ admit: true, via: 'not-required' });
    const noScan = { status: 'REVIEW_REQUIRED', candidates: 0, scanned: false } as const;
    expect(reviewAdmission(base({ postLand: true, pregateSecurity: noScan }), policy)).toMatchObject({ admit: true, via: 'not-required' });
    expect(reviewAdmission(base({ postLand: false, pregateSecurity: noScan }), policy)).toMatchObject({ admit: false, cls: 'review-required' });

    const fail = { head: H1, verdict: 'fail', reviewer: 'terra', at: '2026-12-07T12:48:00Z', security: 1, must: 1 };
    expect(reviewAdmission({ ...pathContact, reviews: [fail] }, policy)).toMatchObject({ admit: true });
    expect(reviewAdmission({ ...pathContact, postLand: false, reviews: [fail] }, policy)).toMatchObject({ admit: false, cls: 'review-fail' });
    const { security: _unknown, ...unknownCount } = fail;
    expect(reviewAdmission({ ...pathContact, reviews: [unknownCount] }, policy)).toMatchObject({ admit: false, cls: 'review-fail' });
    expect(reviewAdmission({ ...pathContact, postLand: false, reviews: [unknownCount] }, policy)).toMatchObject({ admit: false, cls: 'review-fail' });
    expect(reviewAdmission(base({ postLand: true, pregateSecurity: 'unreadable' }), policy)).toMatchObject({ admit: true, via: 'not-required' });
    expect(reviewAdmission(base({ postLand: false, pregateSecurity: 'unreadable' }), policy)).toMatchObject({ admit: false, cls: 'review-required' });
  });

  test('REVIEW_REQUIRED receipt + no review → refused review-required', () => {
    const a = reviewAdmission(base(), POLICY);
    expect(a.admit).toBe(false);
    expect(a.admit === false && a.cls).toBe('review-required');
  });

  test('FAIL on this head → refused review-fail', () => {
    const a = reviewAdmission(base({ reviews: [{ head: H1, verdict: 'fail', reviewer: 'gpt-6.1-terra', at: '2026-12-05T00:55:52Z' }] }), POLICY);
    expect(a.admit === false && a.cls).toBe('review-fail');
  });

  test('#42831: Terra FAIL then a later ACP WARN on the SAME head → still refused (no reviewer shopping)', () => {
    const a = reviewAdmission(base({ reviews: [
      { head: H1, verdict: 'fail', reviewer: 'gpt-6.1-terra', at: '2026-12-05T00:55:52Z' },
      { head: H1, verdict: 'warn', reviewer: 'acp:claude/opus', at: '2026-12-05T01:26:24Z' },
    ] }), POLICY);
    expect(a.admit === false && a.cls).toBe('review-fail');
  });

  test('PASS on the same head → admitted', () => {
    const a = reviewAdmission(base({ reviews: [{ head: H1, verdict: 'pass', reviewer: 'gpt-6.1-terra', at: 't' }] }), POLICY);
    expect(a.admit).toBe(true);
    expect(a.admit && a.via).toBe('clear');
  });

  test('PASS on an old head with a changed PR-own diff → refused', () => {
    const a = reviewAdmission(base({ reviews: [{ head: H0, verdict: 'pass', reviewer: 'gpt-6.1-terra', at: 't' }], carries: NONE }), POLICY);
    expect(a.admit === false && a.cls).toBe('review-required');
  });

  test('PASS on an old head whose PR-own diff is unchanged (main merged in) → admitted as carried', () => {
    const a = reviewAdmission(base({ reviews: [{ head: H0, verdict: 'pass', reviewer: 'gpt-6.1-terra', at: 't' }], carries: only(H0) }), POLICY);
    expect(a.admit && a.via).toBe('carried');
  });

  test('a FAIL carries with the same PR-own diff (LAND-SMART-RECEIPT-PATCHID · symmetric) — a later clear does not lift it', () => {
    const a = reviewAdmission(base({ reviews: [
      { head: H0, verdict: 'fail', reviewer: 'gpt-6.1-terra', at: 't1' }, { head: H0, verdict: 'pass', reviewer: 'acp:claude/opus', at: 't2' },
    ], carries: ALL }), POLICY);
    expect(a.admit === false && a.cls).toBe('review-fail');
    expect(a.carried?.kind).toBe('review-fail');
    expect(a.carried?.fromHead).toBe(H0);
  });

  test('the newest FAIL of the identity is the one reported and carried, whichever head it was on', () => {
    const a = reviewAdmission(base({ reviews: [
      { head: H1, verdict: 'fail', reviewer: 'acp:claude/opus', at: 't1' }, { head: H0, verdict: 'fail', reviewer: 'gpt-6.1-terra', at: 't2' },
    ], carries: only(H0) }), POLICY);
    expect(a.admit === false && a.cls).toBe('review-fail');
    expect(a.admit === false && a.why).toContain('gpt-6.1-terra');
    expect(a.carried).toEqual({ kind: 'review-fail', fromHead: H0, patchId: 'p'.repeat(40), via: 'patch-id' });
  });

  test('main merged → PASS carries (carried receipt named for receipt.carried)', () => {
    const a = reviewAdmission(base({ reviews: [{ head: H0, verdict: 'pass', reviewer: 'gpt-6.1-terra', at: 't' }], carries: only(H0) }), POLICY);
    expect(a.admit && a.via).toBe('carried');
    expect(a.carried).toEqual({ kind: 'review-clear', fromHead: H0, patchId: 'p'.repeat(40), via: 'patch-id' });
  });

  test('main merged → FAIL carries even when the receipt asks no review', () => {
    const a = reviewAdmission(base({ pregateSecurity: { status: 'REVIEW_REQUIRED', candidates: 0 }, files: ['docs/a.md'],
      reviews: [{ head: H0, verdict: 'fail', reviewer: 'gpt-6.1-terra', at: 't' }], carries: only(H0) }), POLICY);
    expect(a.admit === false && a.cls).toBe('review-fail');
  });

  test('own hunk edited → PASS invalid', () => {
    const a = reviewAdmission(base({ reviews: [{ head: H0, verdict: 'pass', reviewer: 'gpt-6.1-terra', at: 't' }], carries: NONE }), POLICY);
    expect(a.admit === false && a.cls).toBe('review-required');
    expect(a.carried).toBeUndefined();
  });

  test('waiver then main merge → the waiver carries', () => {
    // LAND-GATE-WAIVER-NOT-REVIEW-WAIVER C2: the waiver is signed after the FAIL it answers (an unreadable order voids it).
    const a = reviewAdmission(base({ reviews: [{ head: H0, verdict: 'fail', reviewer: 'gpt-6.1-terra', at: '2026-12-05T01:00:00Z' }],
      waivers: [{ pr: 42831, head: H0, by: 'OP', reason: 'over-strict', at: '2026-12-05T02:00:00Z' }], carries: only(H0) }), POLICY);
    expect(a.admit && a.via).toBe('waiver');
    expect(a.carried?.kind).toBe('waiver');
  });

  test('FAIL → fix commit (new identity) → PASS on the fix → admitted', () => {
    const a = reviewAdmission(base({ reviews: [
      { head: H0, verdict: 'fail', reviewer: 'gpt-6.1-terra', at: 't1' }, { head: H1, verdict: 'pass', reviewer: 'gpt-6.1-terra', at: 't2' },
    ], carries: NONE }), POLICY);
    expect(a.admit && a.via).toBe('clear');
  });

  test('identity unmeasured (patch-id failed) → nothing carries (fail closed)', () => {
    const a = reviewAdmission(base({ reviews: [{ head: H0, verdict: 'pass', reviewer: 'gpt-6.1-terra', at: 't' }],
      carries: () => ({ same: false, unmeasured: true, reason: 'patch-id failed' }) }), POLICY);
    expect(a.admit === false && a.cls).toBe('review-required');
  });

  test('identity.carry.review_fail off → a FAIL does not carry (policy decides)', () => {
    const carries: ReviewHoldFacts['carries'] = (k, h) => (k === 'review-fail' ? { same: false, unmeasured: false, reason: 'identity.carry.review-fail off' } : only(H0)(k, h));
    const a = reviewAdmission(base({ reviews: [{ head: H0, verdict: 'fail', reviewer: 'gpt-6.1-terra', at: 't' }], carries }), POLICY);
    expect(a.admit === false && a.cls).toBe('review-required');
  });

  test('OP waiver on this head → admitted even over a FAIL (signed after it)', () => {
    const a = reviewAdmission(base({
      reviews: [{ head: H1, verdict: 'fail', reviewer: 'gpt-6.1-terra', at: '2026-12-05T01:00:00Z' }],
      waivers: [{ pr: 42831, head: H1, by: 'OP', reason: 'over-strict: edge findings only', at: '2026-12-05T02:00:00Z' }],
    }), POLICY);
    expect(a.admit && a.via).toBe('waiver');
  });

  test('a waiver by a hand seat or for another head does not count', () => {
    const a = reviewAdmission(base({ waivers: [
      { pr: 42831, head: H1, by: 'HAND-01', reason: 'x', at: 't' }, { pr: 42831, head: H0, by: 'OP', reason: 'x', at: 't' },
    ] }), POLICY);
    expect(a.admit === false && a.cls).toBe('review-required');
  });

  test('a FAIL on this head blocks even when the receipt did not ask for a review', () => {
    const a = reviewAdmission(base({ pregateSecurity: { status: 'REVIEW_REQUIRED', candidates: 0 }, files: ['docs/a.md'],
      reviews: [{ head: H1, verdict: 'fail', reviewer: 'gpt-6.1-terra', at: 't' }] }), POLICY);
    expect(a.admit === false && a.cls).toBe('review-fail');
  });

  test('a receipt whose security block is unreadable needs a review (fail closed)', () => {
    const a = reviewAdmission(base({ pregateSecurity: 'unreadable', files: ['docs/a.md'] }), POLICY);
    expect(a.admit === false && a.cls).toBe('review-required');
  });

  test('an unreadable receipt is not cleared by a review — only a new pregate or a waiver', () => {
    const a = reviewAdmission(base({ pregateSecurity: 'unreadable', reviews: [{ head: H1, verdict: 'pass', reviewer: 'r', at: 't' }] }), POLICY);
    expect(a.admit === false && a.cls).toBe('review-required');
  });

  test('no candidates and no security-4 path → review not required', () => {
    const a = reviewAdmission(base({ pregateSecurity: { status: 'REVIEW_REQUIRED', candidates: 0 }, files: ['docs/a.md'] }), POLICY);
    expect(a.admit && a.via).toBe('not-required');
  });

  test('held label / title / land hold → held, before anything else', () => {
    expect(heldMark({ title: 't', labels: ['hold:review'] }, POLICY)).toBe('label hold:review');
    expect(heldMark({ title: '[verification · do-not-land] x', labels: [] }, POLICY)).toBe('title [verification · do-not-land]');
    const a = reviewAdmission(base({ labels: ['hold:review'], reviews: [{ head: H1, verdict: 'pass', reviewer: 'r', at: 't' }] }), POLICY);
    expect(a.admit === false && a.cls).toBe('held');
    expect(reviewAdmission(base({ landHold: 'OP: review first' }), POLICY).admit).toBe(false);
  });
});

describe('land graph decide() with the review gate', () => {
  const pr: PrInfo = { number: 42826, head: H0, base: 'main', draft: false, state: 'OPEN', title: 'kit(homeostasis)', author: 'TC', files: ['src/kit/homeostasis/lease.ts'], labels: [] };
  const facts = (over: Partial<Facts>): Facts => ({
    pr, receipt: { dir: '/r', head: H0, host: 'aws2', focused: ['src/kit/homeostasis/homeostasis.test.ts'], rawDir: '/r' },
    olderReceiptHead: null, focused: { pass: 8, fail: 0 }, hold: null, security: [], landedBefore: false, ...over,
  });
  test('no review → wait review-required', () => {
    const d = decide(facts({ reviewHold: { admit: false, cls: 'review-required', why: 'pregate security=REVIEW_REQUIRED · no clearing review' } }));
    expect([d.action, d.cls]).toEqual(['wait', 'review-required']);
  });
  test('FAIL → refuse review-must-fix', () => {
    const d = decide(facts({ reviewHold: { admit: false, cls: 'review-fail', why: 'review fail by gpt-6.1-terra on this head' } }));
    expect([d.action, d.cls]).toEqual(['refuse', 'review-must-fix']);
  });
  test('held mark on a READY PR (someone readied it) → hold', () => {
    const d = decide(facts({ pr: { ...pr, labels: ['hold:review'] }, reviewHold: { admit: false, cls: 'held', why: 'held (label hold:review)' } }));
    expect([d.action, d.cls]).toEqual(['hold', 'held']);
  });
  test('admitted → land', () => {
    expect(decide(facts({ reviewHold: { admit: true, via: 'clear', why: 'review pass on this head' } })).action).toBe('land');
  });
});

describe('held draft is never auto-readied (PR triage)', () => {
  test('a draft with a same-head GREEN and the hold:review label stays keep, an unmarked one is readied', () => {
    const pol = parsePrTriagePolicy(readFileSync(prAgingPolicyPath(), 'utf8'));
    const now = Date.parse('2026-12-05T01:27:07Z');
    const p = (n: number, labels: string[]): TriagePr => ({
      pr: n, head: `${n}`.padEnd(40, 'a'), base: 'main', draft: true, title: `pr ${n}`, labels, headAt: { at: now - 3_600_000, source: 'commit' },
      held: false, green: 'LIGHT_PASS_NOT_FULL_GATE', olderReceipt: false, redSteps: [], landRefusals: [], cell: null,
    });
    const rows = triageRows([p(42826, ['hold:review']), p(42831, ['elanous:do-not-land']), p(42900, []),
      { ...p(42901, []), title: '[verification · do-not-land] probe' }, { ...p(42902, []), held: true }], pol, now);
    const cls = Object.fromEntries(rows.map((r) => [r.pr, r.cls]));
    expect(cls[42901]).toBe('keep');
    expect(cls[42902]).toBe('keep');
    expect(cls[42826]).toBe('keep');
    expect(cls[42831]).toBe('keep');
    expect(cls[42900]).toBe('ready');
  });
});

describe('live readers', () => {
  test('simulation: a delegated waiver covers an older legacy FAIL and a newer FAIL reopens the hold', () => {
    const root = mkdtempSync(join(tmpdir(), 'review-waiver-failat-'));
    try {
      const pr = { number: 42855, head: H1, title: 'Fix review admission', files: [] };
      // the receipt trigger is pinned on here (the shipped policy dropped it · SEC4-REVIEW-PATH-ONLY) — this scene is about waivers
      const policy = { ...loadReviewHoldPolicy(), requireStatuses: ['REVIEW_REQUIRED'] };
      const reviewDir = join(root, 'review-results');
      mkdirSync(reviewDir);
      const file = join(reviewDir, `pr-${pr.number}-${H1.slice(0, 12)}.json`);
      // #43067/#43103: only a security-4 FAIL blocks (a legacy file without securityFindings = 0 findings → admits),
      // so the FAIL a waiver has to cover — and a newer one reopens — carries a security finding.
      // REVIEW-UNKNOWN-COUNT-FAIL-CLOSED: the file carries its must list (the writer always does) — without one its finding count is
      // unknown and it would be read again (review-required) instead of blocking; this scene is about the waiver's time, not that.
      const fail = { reviewed: true, verdict: 'fail', headCommit: H1, model: 'gpt-6.1-terra', mustFix: ['token printed'],
        securityFindings: [{ text: 'token printed', kind: 'security-only', securityClass: 'secret-leak' }] };
      const old = new Date('2026-12-05T03:00:00Z');
      const newer = new Date('2026-12-05T05:00:00Z');
      const waivedAt = new Date('2026-12-05T04:00:00Z');
      writeFileSync(file, JSON.stringify(fail));
      utimesSync(file, old, old);
      // A verified receipt (#42888: the admission reads security only from a receipt bound to its SUMMARY digest).
      const receiptBytes = JSON.stringify({ pr: pr.number, head: H1, host: 'test', status: 'GREEN', security: { status: 'REVIEW_REQUIRED', candidates: [{}] } });
      writeFileSync(join(root, 'receipt.json'), receiptBytes);
      writeFileSync(join(root, 'SUMMARY.json'), JSON.stringify({ pr: pr.number, head: H1, host: 'test', status: 'GREEN',
        receipt: join(root, 'receipt.json'), receiptSha256: createHash('sha256').update(receiptBytes).digest('hex') }));
      writeReviewWaiver(root, policy, {
        pr: pr.number, head: H1, by: 'DELEGATION:crown-1205-1143-over-strict', reason: 'Overly strict finding', via: 'policy',
      }, waivedAt);
      // blocking mode pinned: post-land, a counted security FAIL is a security FU and never reopens a hold (SECURITY-REVIEW-POST-LAND-ALIGN)
      const live = createLiveReviewHold({ configRoot: root, stateRoot: root, accept: () => true, carries: NONE, policy: () => policy, postLand: () => false });

      expect(live.admission(pr, root, null)).toMatchObject({ admit: true, via: 'waiver' });
      const oldFingerprint = live.fp(pr);
      utimesSync(file, newer, newer);
      expect(live.fp(pr)).not.toBe(oldFingerprint);
      expect(live.admission(pr, root, null)).toMatchObject({ admit: false, cls: 'review-fail' });

      // Explicit time takes precedence over file metadata, even when the metadata looks older.
      writeFileSync(file, JSON.stringify({ ...fail, at: newer.toISOString() }));
      utimesSync(file, old, old);
      expect(live.admission(pr, root, null)).toMatchObject({ admit: false, cls: 'review-fail' });
      writeFileSync(file, JSON.stringify({ ...fail, reviewedAt: old.getTime() }));
      utimesSync(file, newer, newer);
      expect(live.admission(pr, root, null)).toMatchObject({ admit: true, via: 'waiver' });
      writeFileSync(file, JSON.stringify({ ...fail, verdict: 'pass', at: newer.toISOString() }));
      rmSync(join(root, policy.waiverLedger));
      expect(live.admission(pr, root, null)).toMatchObject({ admit: true, via: 'clear' });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('review index keeps EVERY result row of a head (fail then warn) and the waiver ledger round-trips', () => {
    const root = mkdtempSync(join(tmpdir(), 'review-hold-'));
    mkdirSync(join(root, 'stage-ledger'), { recursive: true });
    const row = (verdict: string, reviewer: string, at: string, disposition: string, must: string[]) => JSON.stringify({ schema: 'stage-ledger/1', stage: 'review', phase: 'result', at,
      meta: { pr: 42831, head: H1, reviewer, model: reviewer, reviewed: true, verdict, disposition, must, securityFindings: [], failed: false } });
    writeFileSync(join(root, 'stage-ledger', 'review.jsonl'), [
      row('fail', 'gpt-6.1-terra', '2026-12-05T00:55:52Z', 'author-card', ['registry.ts loses the offset']),
      row('warn', 'acp:claude/opus', '2026-12-05T01:26:24Z', 'clear', []),
      JSON.stringify({ phase: 'request', meta: { pr: 42831 } }),
    ].join('\n') + '\n');
    const idx = createReviewIndex(root, () => true);
    expect(idx(42831).map((r) => r.verdict)).toEqual(['fail', 'warn']);
    expect(reviewAdmission(base({ reviews: idx(42831) }), POLICY).admit).toBe(false);
    expect(() => writeReviewWaiver(root, POLICY, { pr: 42831, head: H1, by: 'HAND-01', reason: 'x' })).toThrow();
    // a legacy projection FAIL of the same head is kept next to the ledger rows
    mkdirSync(join(root, 'review-results'), { recursive: true });
    writeFileSync(join(root, 'review-results', `pr-42831-${H1.slice(0, 12)}.json`), JSON.stringify({ reviewed: true, verdict: 'fail', headCommit: H1, model: 'gpt-6.1-terra' }));
    const idx2 = createReviewIndex(root, () => true);
    expect(idx2(42831).map((r) => r.verdict)).toEqual(['fail', 'fail', 'warn']);
    writeReviewWaiver(root, POLICY, { pr: 42831, head: H1, by: 'op', reason: 'over-strict' }, new Date('2026-12-05T02:00:00Z'));
    expect(readReviewWaivers(root, POLICY, 42831)).toEqual([{ pr: 42831, head: H1, by: 'OP', reason: 'over-strict', at: '2026-12-05T02:00:00.000Z' }]);
  });

  test('pregate receipt security block is read with its candidate count', () => {
    const dir = mkdtempSync(join(tmpdir(), 'review-hold-receipt-'));
    writeFileSync(join(dir, 'receipt.json'), JSON.stringify({ security: { status: 'REVIEW_REQUIRED', candidates: [{ path: 'a', line: 1, category: 'value-output' }, { path: 'b', line: 2, category: 'path-traversal' }] } }));
    expect(readPregateSecurity(dir)).toEqual({ status: 'REVIEW_REQUIRED', candidates: 2 });
    writeFileSync(join(dir, 'receipt.json'), JSON.stringify({ security: { status: 'REVIEW_REQUIRED' } }));
    expect(readPregateSecurity(dir)).toBe('unreadable');
    expect(readPregateSecurity(join(dir, 'missing'))).toBe('unreadable');
  });

  test('the shipped policy parses and holds the same rules', () => {
    const p = loadReviewHoldPolicy(LAND_REVIEW_HOLD_POLICY_FILE);
    // SEC4-REVIEW-PATH-ONLY (대표 12-07): the heuristic receipt status no longer asks for a pre-land review
    expect(p.requireStatuses).toEqual([]);
    expect(p.security4PathContact).toBe(false);
    expect(p.failBlocksHead).toBe(true);
    expect(p.waiverActors).toEqual(['CROWN', 'OP']);
    expect(p.heldLabels).toContain('hold:review');
  });
});

describe('waiver signer identity (eln land graph waive-review)', () => {
  test('an agent process (stdin not a TTY) is refused as CROWN; a claimed proxy with no grant is refused, never silently OP', () => {
    const t = proxy.humanTerminalPreflight({ selfPid: 4242, stdinIsTTY: false, lookup: () => undefined, command: 'land graph waive-review' });
    expect(t.ok === false && t.reason).toBe('not-a-terminal');
    expect(proxy.PROXY_ALLOWED_OPS).toContain('land-waive-review');
    const r = proxy.resolveProxyActor({ claimed: 'CLAUDE-OP', op: 'land-waive-review', target: '#42831', stateRoot: mkdtempSync(join(tmpdir(), 'rh-proxy-')), lookup: () => undefined, notify: () => {} });
    expect(r.kind).toBe('refused');
  });
});

// REVIEW-FAIL-SECURITY-ONLY (대표 standing «Terra 지적은 보안4 실결함만 구속») — literal 12-06 scenes: #43056 Terra FAIL · must 2 ·
// securityFindings [] (stage-ledger/review.jsonl 07:18:24Z) held the land entry. Policy = the literal above ⊕ the one new key.
describe('a FAIL blocks only on security-4 findings (fail_blocks_security_only)', () => {
  const SEC_ONLY = { ...POLICY, failBlocksSecurityOnly: true };
  const H = 'ce0f07eb66097a5dc5be3fc0f5ede887db1ab1ec';
  const at = '2026-12-06T07:18:24.178Z';
  test('#43056: Terra FAIL with 0 security-4 findings → admitted, non-blocking, must → FU', () => {
    const a = reviewAdmission(base({ pr: 43056, head: H, reviews: [{ head: H, verdict: 'fail', reviewer: 'gpt-6.1-terra', at, security: 0, must: 2 }] }), SEC_ONLY);
    expect(a.admit).toBe(true);
    expect(a.why).toContain('non-blocking · must 2 → FU');
  });
  test('a FAIL with ≥1 security-4 finding still blocks', () => {
    const a = reviewAdmission(base({ head: H, reviews: [{ head: H, verdict: 'fail', reviewer: 'gpt-6.1-terra', at, security: 1, must: 1 }] }), SEC_ONLY);
    expect(a.admit === false && a.cls).toBe('review-fail');
  });
  test('a FAIL whose finding count is unknown still blocks (fail closed)', () => {
    const a = reviewAdmission(base({ head: H, reviews: [{ head: H, verdict: 'fail', reviewer: 'gpt-6.1-terra', at }] }), SEC_ONLY);
    expect(a.admit === false && a.cls).toBe('review-fail');
  });
  test('no review on a REVIEW_REQUIRED receipt still blocks · the flag off keeps the 12-05 rule', () => {
    expect(reviewAdmission(base({ head: H }), SEC_ONLY).admit).toBe(false);
    const off = reviewAdmission(base({ head: H, reviews: [{ head: H, verdict: 'fail', reviewer: 'gpt-6.1-terra', at, security: 0, must: 2 }] }), POLICY);
    expect(off.admit === false && off.cls).toBe('review-fail');
  });
  test('a security FAIL then a non-security FAIL on the same head → still blocked (no reviewer shopping)', () => {
    const a = reviewAdmission(base({ head: H, reviews: [
      { head: H, verdict: 'fail', reviewer: 'gpt-6.1-terra', at: '2026-12-06T07:00:00Z', security: 1, must: 1 },
      { head: H, verdict: 'fail', reviewer: 'acp:claude', at, security: 0, must: 3 },
    ] }), SEC_ONLY);
    expect(a.admit === false && a.cls).toBe('review-fail');
  });
  test('the shipped YAML turns it on', () => {
    expect(loadReviewHoldPolicy().failBlocksSecurityOnly).toBe(true);
  });
  test('the ledger reader carries the security-4 count and must count', () => {
    const root = mkdtempSync(join(tmpdir(), 'rh-sec-only-'));
    try {
      mkdirSync(join(root, 'stage-ledger'), { recursive: true });
      writeFileSync(join(root, 'stage-ledger', 'review.jsonl'), `${JSON.stringify({ phase: 'result', at, meta: { pr: 43056, head: H, reviewer: 'gpt-6.1-terra', model: 'gpt-6.1-terra', reviewed: true, verdict: 'fail', disposition: 'author-card', must: ['a', 'b'], securityFindings: [], failed: false } })}\n`);
      const rows = createReviewIndex(root, () => true)(43056);
      expect(rows).toEqual([{ head: H, verdict: 'fail', reviewer: 'gpt-6.1-terra', at, security: 0, must: 2 }]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  test('REVIEW-LEGACY-SEC-COUNT: a legacy FAIL projection takes the security count of its paired ledger row (#43028 12-06 08:16Z)', () => {
    const root = mkdtempSync(join(tmpdir(), 'rh-legacy-sec-'));
    try {
      mkdirSync(join(root, 'stage-ledger'), { recursive: true });
      mkdirSync(join(root, 'review-results'), { recursive: true });
      writeFileSync(join(root, 'stage-ledger', 'review.jsonl'), `${JSON.stringify({ phase: 'result', at: '2026-12-06T08:16:18.347Z', meta: { pr: 43028, head: H, reviewer: 'gpt-6.1-terra', model: 'gpt-6.1-terra', reviewed: true, verdict: 'fail', disposition: 'author-card', must: ['a', 'b', 'c', 'd'], securityFindings: [], failed: false } })}\n`);
      writeFileSync(join(root, 'review-results', `pr-43028-${H.slice(0, 12)}.json`), JSON.stringify({ reviewed: true, verdict: 'fail', headCommit: H, model: 'gpt-6.1-terra', mustFix: ['a', 'b', 'c', 'd'], at: '2026-12-06T08:15:20.520Z' }));
      const rows = createReviewIndex(root, () => true)(43028);
      expect(rows.map(r => r.security)).toEqual([0, 0]);
      const a = reviewAdmission(base({ head: H, reviews: rows }), SEC_ONLY);
      expect(a.admit).toBe(true);
      // no paired ledger row (another head · or hours apart) → unknown → still blocks
      writeFileSync(join(root, 'stage-ledger', 'review.jsonl'), `${JSON.stringify({ phase: 'result', at: '2026-12-06T11:16:18.347Z', meta: { pr: 43028, head: H, reviewer: 'gpt-6.1-terra', model: 'gpt-6.1-terra', reviewed: true, verdict: 'fail', disposition: 'author-card', must: ['a'], securityFindings: [], failed: false } })}\n`);
      const rows2 = createReviewIndex(root, () => true)(43028);
      expect(rows2[0]!.security).toBeUndefined();
      // two reviews of the same head ⊕ verdict in the window (different security counts) → ambiguous → unknown → blocks
      const lr = (atx: string, sec: string[]) => JSON.stringify({ phase: 'result', at: atx, meta: { pr: 43028, head: H, reviewer: 'gpt-6.1-terra', model: 'gpt-6.1-terra', reviewed: true, verdict: 'fail', disposition: 'author-card', must: ['a', 'b', 'c', 'd'], securityFindings: sec, failed: false } });
      writeFileSync(join(root, 'stage-ledger', 'review.jsonl'), `${lr('2026-12-06T08:16:18Z', [])}\n${lr('2026-12-06T08:16:40Z', ['secret'])}\n`);
      const amb = createReviewIndex(root, () => true)(43028);
      expect(amb[0]!.security).toBeUndefined();
      expect(reviewAdmission(base({ head: H, reviews: amb }), SEC_ONLY).admit).toBe(false);
      // a different must count (another review's finding list) is not the pair
      writeFileSync(join(root, 'stage-ledger', 'review.jsonl'), `${lr('2026-12-06T08:16:18Z', []).replace('"must":["a","b","c","d"]', '"must":["a"]')}\n`);
      expect(createReviewIndex(root, () => true)(43028)[0]!.security).toBeUndefined();
      // another reviewer model in the window is not the pair
      writeFileSync(join(root, 'stage-ledger', 'review.jsonl'), `${lr('2026-12-06T08:16:18Z', []).replace(/gpt-6\.1-terra/g, 'acp:claude')}\n`);
      expect(createReviewIndex(root, () => true)(43028)[0]!.security).toBeUndefined();
      // a different verdict in the window is not the pair
      writeFileSync(join(root, 'stage-ledger', 'review.jsonl'), `${lr('2026-12-06T08:16:18Z', []).replace('"verdict":"fail"', '"verdict":"pass"')}\n`);
      expect(createReviewIndex(root, () => true)(43028)[0]!.security).toBeUndefined();
      const b = reviewAdmission(base({ head: H, reviews: rows2 }), SEC_ONLY);
      expect(b.admit === false && b.cls).toBe('review-fail');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

// TRAIN-REVIEW-HOLD-LEGACY-SECURITY (12-06 P0 · landings 2/h) — literal scenes: native Terra reviews of #43076 · #43090 wrote only
// the legacy projection `review-results/pr-N-<head12>.json` (no stage-ledger row) and the writer omits an empty `securityFindings`.
// The admission index read the absent key as «unknown» → FAIL blocks (fail closed) → train.parked 35/h while the land graph's own
// reader (readTerraReview) read the same file as 0 findings. #43080 had a ledger row (securityFindings []) AND the legacy file: the
// legacy «unknown» FAIL still held it. One reader now (legacyReviewSecurity).
describe('legacy review files: the security axis has one reader (absent key = 0)', () => {
  const SEC_ONLY = { ...POLICY, failBlocksSecurityOnly: true };
  const H = '6b08d264c6634cf3b2ad3c2e2b4cfdf8a1a2b3c4';
  const scene = (file: Record<string, unknown>, ledger?: Record<string, unknown>) => {
    const root = mkdtempSync(join(tmpdir(), 'rh-legacy-sec-'));
    mkdirSync(join(root, 'review-results'), { recursive: true });
    writeFileSync(join(root, 'review-results', `pr-43076-${H.slice(0, 12)}.json`), JSON.stringify({ reviewed: true, invalid: false, verdict: 'fail', headCommit: H, model: 'gpt-6.1-terra', mustFix: ['clampDims resets to the default'], at: '2026-12-06T08:41:05.000Z', ...file }));
    if (ledger) {
      mkdirSync(join(root, 'stage-ledger'), { recursive: true });
      writeFileSync(join(root, 'stage-ledger', 'review.jsonl'), JSON.stringify({ phase: 'result', at: '2026-12-06T08:41:25.251Z', meta: { pr: 43076, head: H, reviewer: 'gpt-6.1-terra', model: 'gpt-6.1-terra', reviewed: true, verdict: 'fail', disposition: 'author-card', must: ['a'], failed: false, ...ledger } }) + '\n');
    }
    try { return reviewAdmission(base({ pr: 43076, head: H, reviews: createReviewIndex(root, () => true)(43076) }), SEC_ONLY); } finally { rmSync(root, { recursive: true, force: true }); }
  };
  test('#43076: native Terra FAIL, legacy file only, no securityFindings key → admitted (non-blocking · must → FU) — boards a car', () => {
    const a = scene({});
    expect(a.admit).toBe(true);
    expect(a.why).toContain('non-blocking · must 1 → FU');
  });
  test('#43080: ledger row securityFindings [] ⊕ the legacy file of the same head → admitted (the legacy row no longer reads «unknown»)', () => {
    expect(scene({}, { securityFindings: [] }).admit).toBe(true);
  });
  test('a legacy FAIL with a security-4 finding still blocks (parked) — structured, class line, or an undisposed category', () => {
    for (const f of [{ securityFindings: [{ text: 'token printed', kind: 'security-only', securityClass: 'secret-leak' }] }, { securityClass: 'unauth-remote' }, { findings: [{ category: 'auth', title: 'no check' }] }]) {
      const a = scene(f);
      expect(a.admit === false && a.cls).toBe('review-fail');
    }
  });
  test('a parked head unparks on the next admission without a head change (same files · the read alone flips)', () => {
    // the train parks with a backoff and the unpark re-reads this admission (queue.ts) — the same head, the same files, now admitted
    expect(scene({}).admit).toBe(true);
    expect(scene({}).admit).toBe(scene({ securityFindings: [] }).admit);
  });
});

describe("TRAIN-LANES ① docs-only security-4 not-applicable", () => {
  const POL = { ...POLICY, heuristicExemptPrefixes: ["docs/"] };
  test("docs-only with a heuristic REVIEW_REQUIRED receipt is admitted · mixed / unreadable / empty / no key still wait", () => {
    expect(reviewAdmission(base({ files: ["docs/conductor/X.md"] }), POL)).toMatchObject({ admit: true, via: "not-required" });
    expect(reviewAdmission(base({ files: ["docs/conductor/X.md", "src/auth/session.ts"] }), POL)).toMatchObject({ admit: false, cls: "review-required" });
    expect(reviewAdmission(base({ files: ["docs/conductor/X.md"], pregateSecurity: "unreadable" }), POL)).toMatchObject({ admit: false, cls: "review-required" });
    expect(reviewAdmission(base({ files: [] }), POL)).toMatchObject({ admit: false, cls: "review-required" });
    expect(reviewAdmission(base({ files: ["docs/conductor/X.md"] }), POLICY)).toMatchObject({ admit: false, cls: "review-required" });
  });
});

// REVIEW-DISPOSITION-CARRY-FORWARD 1차 (대표 12-13 15:5x · 11-28 «자기 diff 가 같으면 유효»): a Telegram signature carries to a head of the
// same PR-own diff when waiver.head_exact_same_diff is on — never across an own-diff change, and never when the knob is off.
describe('REVIEW-WAIVER-FRESH-HEAD · head-exact signature on the same PR-own diff', () => {
  // The file's POLICY with the head-exact signature knobs (no new bound: the review section is POLICY's own).
  const SAME_DIFF_ON = `
version: 1
require_review:
  pregate_status: [REVIEW_REQUIRED]
  min_candidates: ${POLICY.minCandidates}
  security4_path_contact: true
clear_verdicts: [pass, warn]
fail_verdicts: [fail]
fail_blocks_head: true
waiver:
  ledger: land-graph/review-waivers.jsonl
  actors: [CROWN, OP]
  head_exact_via: [telegram]
  head_exact_same_diff: true
held: { labels: ['hold:review'], title_markers: ['[hold:review]'] }
`;
  const policyWith = (sameDiff: boolean) => parseReviewHoldPolicy(sameDiff ? SAME_DIFF_ON : SAME_DIFF_ON.replace('head_exact_same_diff: true', 'head_exact_same_diff: false'));
  const facts = (carries: ReviewHoldFacts['carries']) => base({
    reviews: [{ head: H0, verdict: 'FAIL', reviewer: 'gpt-6.1-terra', at: '2026-12-13T04:00:00Z', security: 1 }],
    waivers: [{ pr: 42831, head: H0, by: 'CROWN', via: 'telegram', reason: '대표 telegram 서명', at: '2026-12-13T04:10:00Z' }],
    carries,
  });
  test('same PR-own diff (main merge only) → admitted by the carried signature', () => {
    expect(reviewAdmission(facts(only(H0)), policyWith(true))).toMatchObject({ admit: true, via: 'waiver', carried: { kind: 'waiver', fromHead: H0 } });
  });
  test('knob off → exactly the signed head (the old rule)', () => {
    expect(reviewAdmission(facts(only(H0)), policyWith(false))).toMatchObject({ admit: false, cls: 'review-fail' });
  });
  test('own-diff change → not covered', () => {
    expect(reviewAdmission(facts(NONE), policyWith(true))).toMatchObject({ admit: false });
  });
  test('the shipped policy turns the knob on and reads the evidence of a carried signature back', () => {
    expect(loadReviewHoldPolicy().headExactSameDiff).toBe(true);
    const root = mkdtempSync(join(tmpdir(), 'rh-evidence-'));
    try {
      writeReviewWaiver(root, POLICY, { pr: 42831, head: H1, by: 'CROWN', via: 'telegram', reason: 'signed', evidence: { signedHead: H0, carriedVia: 'own-diff' } });
      expect(readReviewWaivers(root, POLICY, 42831)).toMatchObject([{ head: H1, evidence: { signedHead: H0, carriedVia: 'own-diff' } }]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe('REVIEW-RESULT-FIRST-AT · one review id = one review (12-13 16:10:33Z re-record voided 36 delegated waivers in 24h)', () => {
  // the real 12-13 rows: the review loop graph agent writes the result (16:01:17), the delegation waives (16:07:38), REVIEW-LOOP writes
  // the SAME review id's result again on its next tick (16:10:33) — before this fix that re-record read as a newer FAIL
  const resultRow = (id: string | undefined, at: string, actor: string) => JSON.stringify({ schema: 'stage-ledger/1', stage: 'review', ...(id ? { id } : {}), phase: 'result', at, actor,
    meta: { pr: 45750, head: H1, reviewer: 'gpt-6.1-terra', model: 'gpt-6.1-terra', reviewed: true, verdict: 'fail', disposition: 'author-card', must: ['cycle-0 proof'],
      securityFindings: [{ text: 'token printed', kind: 'security-only', securityClass: 'secret-leak' }], failed: false } });
  const scene = (rows: string[]) => {
    const root = mkdtempSync(join(tmpdir(), 'review-first-at-'));
    mkdirSync(join(root, 'stage-ledger'), { recursive: true });
    writeFileSync(join(root, 'stage-ledger', 'review.jsonl'), `${rows.join('\n')}\n`);
    return root;
  };
  const policy = { ...loadReviewHoldPolicy(), requireStatuses: ['REVIEW_REQUIRED'] };
  const waived = { pr: 45750, head: H1, by: 'DELEGATION:CROWN-1205-1143-OVER-STRICT', reason: 'over-strict', via: 'policy', at: '2026-12-13T16:07:38.319Z' };

  test('the re-recorded result keeps the first result time — the delegated waiver signed in between still admits', () => {
    const root = scene([resultRow('review-mxm0rr0c-yuf-j', '2026-12-13T16:01:17.816Z', 'GRAPH:REVIEW-LOOP-AGENT/e739'),
      resultRow('review-mxm0rr0c-yuf-j', '2026-12-13T16:10:33.040Z', 'REVIEW-LOOP')]);
    try {
      const reviews = createReviewIndex(root, () => true)(45750);
      expect(reviews.map(r => `${r.verdict}@${r.at}`)).toEqual(['fail@2026-12-13T16:01:17.816Z']);
      expect(reviewAdmission(base({ pr: 45750, reviews, waivers: [] }), policy)).toMatchObject({ admit: false, cls: 'review-fail' });
      expect(reviewAdmission(base({ pr: 45750, reviews, waivers: [waived] }), policy)).toMatchObject({ admit: true, via: 'waiver' });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('terra r1 (#46116): A → waiver → a NEW classified FAIL B → A re-recorded — B stands (A was superseded), the hold reopens', () => {
    const classified = (id: string, at: string) => JSON.stringify({ schema: 'stage-ledger/1', stage: 'review', id, phase: 'result', at, actor: 'REVIEW-LOOP',
      meta: { pr: 45750, head: H1, reviewer: 'gpt-6.1-terra', model: 'gpt-6.1-terra', reviewed: true, verdict: 'fail', disposition: 'author-card', must: ['x'],
        findings: [{ text: 'a core defect', class: 'core' }], securityFindings: [{ text: 'token printed', kind: 'security-only', securityClass: 'secret-leak' }], failed: false } });
    const root = scene([classified('review-a', '2026-12-13T16:01:17.816Z'), classified('review-b', '2026-12-13T16:09:00.000Z'), classified('review-a', '2026-12-13T16:10:33.040Z')]);
    try {
      const reviews = createReviewIndex(root, () => true)(45750);
      expect(reviews.map(r => r.at)).toEqual(['2026-12-13T16:09:00.000Z']);
      expect(reviewAdmission(base({ pr: 45750, reviews, waivers: [waived] }), policy)).toMatchObject({ admit: false, cls: 'review-fail' });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('terra r2 (#46116): unclassified A → classified B → A re-recorded classified — the id settles first, then B supersedes it', () => {
    const plainA = JSON.stringify({ schema: 'stage-ledger/1', stage: 'review', id: 'review-a', phase: 'result', at: '2026-12-13T16:01:17.816Z', actor: 'GRAPH:REVIEW-LOOP-AGENT/e739',
      meta: { pr: 45750, head: H1, reviewer: 'gpt-6.1-terra', model: 'gpt-6.1-terra', reviewed: true, verdict: 'fail', disposition: 'author-card', must: ['x'],
        securityFindings: [{ text: 'token printed', kind: 'security-only', securityClass: 'secret-leak' }], failed: false } });
    const classified = (id: string, at: string) => JSON.stringify({ schema: 'stage-ledger/1', stage: 'review', id, phase: 'result', at, actor: 'REVIEW-LOOP',
      meta: { pr: 45750, head: H1, reviewer: 'gpt-6.1-terra', model: 'gpt-6.1-terra', reviewed: true, verdict: 'fail', disposition: 'author-card', must: ['x'],
        findings: [{ text: 'a core defect', class: 'core' }], securityFindings: [{ text: 'token printed', kind: 'security-only', securityClass: 'secret-leak' }], failed: false } });
    const root = scene([plainA, classified('review-b', '2026-12-13T16:09:00.000Z'), classified('review-a', '2026-12-13T16:10:33.040Z')]);
    try {
      const reviews = createReviewIndex(root, () => true)(45750);
      expect(reviews.map(r => `${r.at}${r.proof ? ' proof' : ''}`)).toEqual(['2026-12-13T16:09:00.000Z proof']);
      expect(reviewAdmission(base({ pr: 45750, reviews, waivers: [waived] }), policy)).toMatchObject({ admit: false, cls: 'review-fail' });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('a NEW review (another id) after the waiver still reopens the hold · rows without an id are kept as before', () => {
    const root = scene([resultRow('review-a', '2026-12-13T16:01:17.816Z', 'REVIEW-LOOP'), resultRow('review-b', '2026-12-13T16:10:33.040Z', 'REVIEW-LOOP'),
      resultRow(undefined, '2026-12-13T15:00:00.000Z', 'REVIEW-LOOP'), resultRow(undefined, '2026-12-13T15:30:00.000Z', 'REVIEW-LOOP')]);
    try {
      const reviews = createReviewIndex(root, () => true)(45750);
      expect(reviews.map(r => r.at)).toEqual(['2026-12-13T16:01:17.816Z', '2026-12-13T16:10:33.040Z', '2026-12-13T15:00:00.000Z', '2026-12-13T15:30:00.000Z']);
      expect(reviewAdmission(base({ pr: 45750, reviews, waivers: [waived] }), policy)).toMatchObject({ admit: false, cls: 'review-fail' });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

test('REVIEW-FAIL-NEW-HEAD: an unclassified FAIL with no security finding holds the next head until its delta clears', async () => {
  const { loadReviewHoldPolicy, reviewAdmission } = await import('./review-hold.js');
  const old = 'a'.repeat(40), head = 'b'.repeat(40), policy = { ...loadReviewHoldPolicy(), absenceDelegation: SCENE_ABSENCE_WINDOW };
  const fail = { head: old, verdict: 'fail', reviewer: 'terra', at: '2026-12-22T09:12:00Z', security: 0, must: 4 };
  const admit = (reviews: import('./review-hold.js').ReviewRecord[]) => reviewAdmission({ pr: 50404, head, title: 't', labels: [], files: ['src/x.ts'], landHold: null, pregateSecurity: null,
    reviews, waivers: [], now: Date.parse('2026-12-22T09:22:00Z'), postLand: true, repairPush: () => false, carries: () => ({ same: false }) as never }, policy);
  expect(admit([fail])).toMatchObject({ admit: false, cls: 'review-required', openCore: true });
  expect(admit([fail, { head, verdict: 'pass', reviewer: 'terra', at: '2026-12-22T09:21:00Z', security: 0, must: 0 }]).admit).toBe(true);
  // Security findings are read after landing: a FAIL of nothing else passes as before, one more must holds.
  expect(admit([{ ...fail, security: 1, must: 1 }]).admit).toBe(true);
  expect(admit([{ ...fail, security: 1, must: 2 }])).toMatchObject({ admit: false, cls: 'review-required', openCore: true });
  // An edge-only FAIL never held the next head, and still does not.
  expect(admit([{ ...fail, proof: { findings: [{ text: 'e', class: 'edge' }] } }]).admit).toBe(true);
}, 20000);

test('classified review follows unchanged own lines across a real main merge', () => {
  withOwnDiffFixture(tmpdir(), ({ repo, base, main, old, merged, lost }) => {
    const { pass, fail } = fixtureAdmissions(repo, main, old, merged);
    // LAND-OVERLAP-ONE-FUNCTION (#48918): review-clear refuses to carry when main also touched hot.ts; review-fail still carries.
    expect(pass).toMatchObject({ admit: false, cls: 'review-required' });
    expect(fail).toMatchObject({ admit: false, cls: 'review-fail', carried: { kind: 'review-fail', fromHead: old, via: 'own-change-lines' } });
    // When main only touches a disjoint file, review-clear still carries across the main merge.
    const git = gitAt(repo);
    const checked = (...args: string[]) => {
      const result = git(args);
      if (result.status !== 0) throw new Error(`git ${args[0]}: ${result.stderr}`);
      return result.stdout.trim();
    };
    checked('read-tree', base);
    writeFileSync(join(repo, 'disjoint.ts'), 'export const disjoint = true;\n');
    checked('add', 'disjoint.ts');
    const disjointMain = checked('commit-tree', checked('write-tree'), '-p', base, '-m', 'disjoint main');
    checked('read-tree', old);
    writeFileSync(join(repo, 'disjoint.ts'), 'export const disjoint = true;\n');
    checked('add', 'disjoint.ts');
    const disjointMerged = checked('commit-tree', checked('write-tree'), '-p', old, '-p', disjointMain, '-m', 'disjoint merge');
    expect(fixtureAdmissions(repo, disjointMain, old, disjointMerged).pass).toMatchObject({
      admit: true, via: 'carried', carried: { kind: 'review-clear', fromHead: old },
    });
    expect(fixtureAdmissions(repo, main, old, lost).pass).toMatchObject({ admit: false, cls: 'review-required' });
    expect(fixtureAdmissions(repo, main, 'missing-head', merged).pass).toMatchObject({ admit: false, cls: 'review-required' });
    expect(fixtureAdmissions(repo, main, merged, merged).pass).toMatchObject({ admit: true, via: 'clear' });
  });
});

// TRAIN-MANAGER-REVIEW-FAIL-REPAIR-LEVER (#47545 · OP 12-17): the absence delegation does not cover an auto-repair push head
describe('#47545 repairPushNeed · repairPushMarkOf', () => {
  test('inside the window: FAIL on file ⊕ marked → review · unmarked → none · unreadable / no port → review (fail closed) · no FAIL → none', async () => {
    const { loadReviewHoldPolicy, repairPushNeed } = await import('./review-hold.js');
    const policy = loadReviewHoldPolicy();
    expect(policy.absenceRepairPush).toEqual({ trailer: 'Land-Repair', value: 'rro', ownClearOnly: true });
    const now = Date.parse(policy.absenceDelegation!.grantedAt) + 60_000;
    const fail = [{ head: 'a'.repeat(40), verdict: 'FAIL', reviewer: 'x', at: '2026-12-16T00:00:00Z' }];
    const f = (repairPush?: () => boolean | null, reviews = fail) => ({ head: 'b'.repeat(40), reviews, now, ...(repairPush ? { repairPush } : {}) });
    expect(repairPushNeed(f(() => true), policy)).toContain('auto-repair push Land-Repair: rro');
    expect(repairPushNeed(f(() => false), policy)).toBeNull();
    expect(repairPushNeed(f(() => null), policy)).toContain('fail closed');
    expect(repairPushNeed(f(() => { throw new Error('git'); }), policy)).toContain('fail closed');
    expect(repairPushNeed(f(), policy)).toContain('fail closed');
    expect(repairPushNeed(f(() => true, []), policy)).toBeNull();
    expect(repairPushNeed(f(() => true, [{ ...fail[0]!, head: 'b'.repeat(40) }]), policy)).toBeNull(); // a FAIL on this head blocks by itself
    expect(repairPushNeed({ ...f(() => true), now: Date.parse(policy.absenceDelegation!.expiresAt) + 1 }, policy)).toBeNull(); // outside: every PR needs one anyway
    expect(repairPushNeed(f(() => true), { ...policy, absenceRepairPush: null })).toBeNull();
  });
  test('the live load refuses a policy without the rule · a bad rule is loud', async () => {
    const { parseReviewHoldPolicy } = await import('./review-hold.js');
    const raw = readFileSync(join(import.meta.dir, '../../graphs/policies/land-review-hold.yaml'), 'utf8');
    expect(() => parseReviewHoldPolicy(raw.replace('absence_excludes_repair_push: { trailer: Land-Repair, value: rro, own_clear_only: true }', 'absence_excludes_repair_push: { trailer: "bad key", value: rro, own_clear_only: true }'))).toThrow('absence_excludes_repair_push');
    expect(parseReviewHoldPolicy(raw.replace(/\n  absence_excludes_repair_push:[^\n]*/u, '')).absenceRepairPush).toBeNull();
  });
  test('repairPushMarkOf reads every commit of the PR range merge-base(main)..head on a real repo · a push on top keeps the mark · unreadable → null', async () => {
    const { repairPushMarkOf } = await import('./review-hold.js');
    const { execFileSync } = await import('node:child_process');
    const dir = mkdtempSync(join(tmpdir(), 'rpm-'));
    try {
      const git = (...a: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=s', '-c', 'user.email=s@s.invalid', ...a], { encoding: 'utf8' }).trim();
      git('init', '-q', '-b', 'main'); git('commit', '-q', '--allow-empty', '-m', 'main');
      git('checkout', '-q', '-b', 'pr'); git('commit', '-q', '--allow-empty', '-m', 'pr work');
      const plain = git('rev-parse', 'HEAD');
      git('commit', '-q', '--allow-empty', '-m', 'repair #1: mark\n\nLand-Repair: rro\nRepair-Of: ' + plain);
      const marked = git('rev-parse', 'HEAD');
      git('commit', '-q', '--allow-empty', '-m', 'author on top');
      const stacked = git('rev-parse', 'HEAD');
      const rule = { trailer: 'Land-Repair', value: 'rro' };
      const g = gitAt(dir);
      expect([repairPushMarkOf(g, marked, rule, 'main'), repairPushMarkOf(g, plain, rule, 'main'), repairPushMarkOf(g, stacked, rule, 'main')]).toEqual([true, false, true]);
      // the old head-only read misses the stacked head (the r3 bypass)
      expect(repairPushMarkOf(g, stacked, rule, 'main', { headOnly: true })).toBe(false);
      expect([repairPushMarkOf(g, 'f'.repeat(40), rule, 'main'), repairPushMarkOf(g, 'HEAD', rule, 'main'), repairPushMarkOf(g, stacked, rule, 'no-such-ref')]).toEqual([null, null, null]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  test('r1c: a marked head admits only on its own clear — an earlier same-diff PASS / waiver never carries · a FAIL still does · unmarked keeps the carry', async () => {
    const { loadReviewHoldPolicy, repairOwnClearOnly, reviewAdmission } = await import('./review-hold.js');
    const policy = loadReviewHoldPolicy();
    const inWin = Date.parse(policy.absenceDelegation!.grantedAt) + 60_000;
    const after = Date.parse(policy.absenceDelegation!.expiresAt) + 60_000;
    const A = 'a'.repeat(40); const B = 'b'.repeat(40); const M = 'c'.repeat(40);
    const reviews = [{ head: A, verdict: 'FAIL', reviewer: 'x', at: '2026-12-16T00:00:00Z' }, { head: B, verdict: 'PASS', reviewer: 'x', at: '2026-12-16T01:00:00Z', must: 0, security: 0 }];
    const f = (mark: boolean | null, now: number, rs = reviews) => ({ pr: 1, head: M, title: 't', labels: [], files: ['src/x.ts'], landHold: null, pregateSecurity: null, postLand: true,
      reviews: rs, waivers: [], now, carries: () => ({ same: true, via: 'patch-id', patchId: 'p' }) as never, repairPush: () => mark });
    for (const now of [inWin, after]) {
      expect(reviewAdmission(f(true, now), policy).admit).toBe(false);
      expect(reviewAdmission(f(true, now, [...reviews, { head: M, verdict: 'PASS', reviewer: 'x', at: '2026-12-16T02:00:00Z', must: 0, security: 0 }]), policy).admit).toBe(true);
      expect(reviewAdmission(f(false, now), policy).admit).toBe(true); // an unmarked head keeps the ordinary carry
      expect(reviewAdmission(f(true, now), { ...policy, absenceRepairPush: { ...policy.absenceRepairPush!, ownClearOnly: false } }).admit).toBe(true); // the old rule
    }
    // r1d: an unreadable mark needs the head's own clear in ANY window (the r1c window-only rule was fail-open)
    expect([repairOwnClearOnly(f(null, inWin), policy) !== null, repairOwnClearOnly(f(null, after), policy) !== null]).toEqual([true, true]);
    for (const now of [inWin, after]) {
      expect(reviewAdmission(f(null, now), policy).admit).toBe(false);
      expect(reviewAdmission(f(null, now, [...reviews, { head: M, verdict: 'PASS', reviewer: 'x', at: '2026-12-16T02:00:00Z', must: 0, security: 0 }]), policy).admit).toBe(true);
      // control: no FAIL on file → untouched (the earlier PASS carries)
      expect(reviewAdmission(f(null, now, [reviews[1]!]), policy).admit).toBe(true);
    }
    const { repairOwnClearMutation } = await import('./review-hold.js');
    repairOwnClearMutation.nullCarriesOutsideWindow = true;
    try { expect(reviewAdmission(f(null, after), policy).admit).toBe(true); } finally { repairOwnClearMutation.nullCarriesOutsideWindow = false; }
    // r1e: no early admit for an own-clear-only head — docs-only (any window) · no absence row on file — only its own clear / own waiver
    const own = { head: M, verdict: 'PASS', reviewer: 'x', at: '2026-12-16T02:00:00Z', must: 0, security: 0 };
    // the real repair shape: the FAIL's head has another PR-own diff (it does not carry) · the PASS head B has the same diff as M
    const docs = (mark: boolean | null, now: number, rs = reviews, waivers: readonly object[] = []) => ({ ...f(mark, now, rs), files: ['docs/x.md'], waivers: waivers as never,
      carries: (_k: unknown, h: string) => (h === B ? { same: true, via: 'patch-id', patchId: 'p' } : { same: false, unmeasured: false, reason: 'diff changed' }) as never });
    const noRow = { ...policy, absenceDelegation: null };
    for (const now of [inWin, after]) {
      for (const mark of [true, null]) {
        expect(reviewAdmission(docs(mark, now), policy).admit).toBe(false);
        expect(reviewAdmission(docs(mark, now, [...reviews, own]), policy).admit).toBe(true);
        expect(reviewAdmission({ ...docs(mark, now), files: ['src/x.ts'] }, noRow).admit).toBe(false);
        expect(reviewAdmission({ ...docs(mark, now, [...reviews, own]), files: ['src/x.ts'] }, noRow).admit).toBe(true);
        // a waiver signed on an earlier head never carries · one signed on this head admits
        expect(reviewAdmission(docs(mark, now, reviews, [{ pr: 1, head: B, by: 'CROWN', reason: 'r', at: '2026-12-16T03:00:00Z', via: 'telegram' }]), policy).admit).toBe(false);
        expect(reviewAdmission(docs(mark, now, reviews, [{ pr: 1, head: M, by: 'CROWN', reason: 'r', at: '2026-12-16T03:00:00Z', via: 'telegram' }]), policy).admit).toBe(true);
      }
      // controls: an unmarked docs-only head (and a docs-only PR with no FAIL) keep «review not required»
      expect(reviewAdmission(docs(false, now), policy)).toMatchObject({ admit: true, via: 'not-required' });
      expect(reviewAdmission(docs(true, now, [reviews[1]!]), policy)).toMatchObject({ admit: true, via: 'not-required' });
    }
    repairOwnClearMutation.earlyAdmit = true;
    try { expect(reviewAdmission(docs(true, after), policy)).toMatchObject({ admit: true, via: 'not-required' }); } finally { repairOwnClearMutation.earlyAdmit = false; }
  });

  test('LAND-ADMIT-MODEL-FAIL-HELD: WARN with demotedCore is preserved and holds green head across scoped, route, and stage-ledger-gap lanes', () => {
    const policy = loadReviewHoldPolicy(LAND_REVIEW_HOLD_POLICY_FILE);
    const pr = 46768;
    const text = 'Concurrent writes lose the saved record';
    const r1Eval = { v: 1, head: H1, core: [], edges: [{ text, source: 'should', cls: 'core', rule: 'core#4.2', disposition: 'scene' }] };
    const cases: Array<{ lane: string; file: string; extra?: Record<string, unknown> }> = [
      { lane: 'scoped', file: `scoped-security-${pr}-${H1.slice(0, 12)}.json` },
      { lane: 'route', file: `route-opus-${pr}-${H1.slice(0, 12)}.json` },
      { lane: 'stage-ledger-gap', file: `pr-${pr}-${H1.slice(0, 12)}.json`, extra: { stageLedgerGap: 'ledger-missing' } },
    ];
    for (const c of cases) {
      const root = mkdtempSync(join(tmpdir(), `demoted-core-${c.lane}-`));
      try {
        const dir = join(root, 'review-results');
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, c.file), JSON.stringify({
          pr, headCommit: H1, reviewed: true, model: 'acp:claude/opus', respondedModel: 'opus[1m]',
          at: '2026-12-16T01:20:00Z', verdict: 'warn', modelVerdict: 'fail', r1Eval,
          securityFindings: [], mustFix: [], shouldFix: [text], findings: [{ class: 'edge', text }], coreClear: true,
          ...c.extra,
        }));
        const rows = createReviewIndex(root, () => true)(pr);
        expect(rows.length).toBe(1);
        expect(rows[0]!.demotedCore).toContain(text);
        expect(rows[0]!.demotedCore).toContain(c.file);
        const adm = reviewAdmission(base({
          pr, head: H1, pregateSecurity: { status: 'OK', candidates: 0 }, files: ['docs/a.md'], reviews: rows,
        }), policy);
        expect(adm).toMatchObject({ admit: false, cls: 'review-fail' });
        expect(!adm.admit && adm.why).toContain(text);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  });
});

test('a closed-r1 cap refusal routes a protected unresolved FAIL to delegation', () => {
  const policy = loadReviewHoldPolicy(LAND_REVIEW_HOLD_POLICY_FILE);
  const failed = { head: H0, verdict: 'fail', reviewer: 'reviewer', at: '2026-12-23T00:00:00Z', security: 0, must: 1,
    proof: { findings: [{ text: 'data is lost', class: 'core' as const }] } };
  const facts = base({ files: ['src/land-graph/review-hold.ts'], reviews: [failed], postLand: false,
    budgetStop: () => ({ pr: 42831, head: H1, rounds: 5, why: 'r1-core-closed', at: '2026-12-23T01:00:00Z' }) });
  expect(reviewAdmission(facts, policy)).toMatchObject({ admit: false, cls: 'review-fail' });
  expect(reviewAdmission({ ...facts, budgetStop: undefined }, policy)).toMatchObject({ admit: false, cls: 'review-required' });
});

test('closed cap carries only the latest measured PASS after a FAIL', () => {
  const policy = loadReviewHoldPolicy(LAND_REVIEW_HOLD_POLICY_FILE);
  const failed = { head: H0, verdict: 'fail', reviewer: 'reviewer', at: '2026-12-22T00:00:00Z', security: 0, must: 1 };
  const pass = { head: 'a'.repeat(40), verdict: 'pass', reviewer: 'reviewer', at: '2026-12-23T00:00:00Z', security: 0, must: 0 };
  const stop = () => ({ pr: 42831, head: H1, rounds: 5, why: 'r1-core-closed', at: '2026-12-23T01:00:00Z' });
  const facts = base({ files: ['src/agent-mission/review-loop.ts'], reviews: [failed, pass], postLand: true, repairPush: () => false, budgetStop: stop });
  expect(reviewAdmission(facts, policy)).toMatchObject({ admit: true, via: 'clear' });
  expect(reviewAdmission({ ...facts, budgetStop: undefined }, policy)).toMatchObject({ admit: false, cls: 'review-required' });
  expect(reviewAdmission({ ...facts, reviews: [failed, { ...pass, security: undefined }] }, policy)).toMatchObject({ admit: false, cls: 'review-required' });
  expect(reviewAdmission({ ...facts, reviews: [failed, { ...pass, at: failed.at }] }, policy)).toMatchObject({ admit: false, cls: 'review-required' });
  expect(reviewAdmission({ ...facts, repairPush: () => null }, policy)).toMatchObject({ admit: false, cls: 'review-required' });
});
