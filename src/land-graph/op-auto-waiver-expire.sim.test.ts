// OP-AUTO-WAIVER-EXPIRE (0.4.13 P0 · owner TRAIN-MANAGER · 대표 12-12 06:2x 승인 «아침 결정 묶음 4번 (가) 즉시 만료») — scenes.
// S: under the 대표 11-03 absence delegation a PR no rule asked a review for landed without one, and the direct-land graph's waiver node
//    stamped «OP waiver · approvedBy OP(대표 11-03 02:0x 부재 위임)» on its head — #45320 (apps/desktop · LIGHT_PASS receipt) landed
//    12-11 17:11 KST and its Terra FAIL came at 17:18.
// A: the delegation's window is a policy value (land-review-hold.yaml require_review.absence_delegation). Old window = the #45320 path
//    (admit not-required · waiver stamped). From expires_at: review-required (→ the review loop) · a clearing review / non-security
//    FAIL / DELEGATION waiver row admits · the waiver node validates only (op-waiver.sh --dry-run · nothing written).
import { describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { parse } from 'yaml';
import { decide, type Facts, type PrInfo } from './land-graph.js';
import {
  LAND_REVIEW_HOLD_POLICY_FILE, loadReviewHoldPolicy, parseReviewHoldPolicy, reviewAdmission, reviewHoldFingerprint,
  type ReviewHoldFacts, type ReviewHoldPolicy,
} from './review-hold.js';
import { absenceState } from '../land-guard/absence-delegation.js';

const REPO = resolve(import.meta.dir, '../..');
const H = '283e4823edc9e84bff0ef250cbf2222757a4b7b7';
const shipped = (): ReviewHoldPolicy => loadReviewHoldPolicy(LAND_REVIEW_HOLD_POLICY_FILE);
const OLD_NOW = Date.parse('2026-12-11T17:11:00+09:00'); // #45320 landed (inside the 11-03 window)
const NEW_NOW = Date.parse('2026-12-12T06:30:00+09:00'); // after 대표 12-12 06:2x
const NONE: ReviewHoldFacts['carries'] = () => ({ same: false, unmeasured: false, reason: 'PR-own diff changed' });
// #45320's shape: a desktop file (no security-4 path) · light pregate receipt · security review post-land · no review yet.
const pr45320 = (over: Partial<ReviewHoldFacts> = {}): ReviewHoldFacts => ({
  pr: 45320, head: H, title: 'desktop first-run hub code feedback', labels: [], files: ['apps/desktop/src/first-run-hub-code-feedback.ts'],
  landHold: null, pregateSecurity: { status: 'LIGHT_PASS_NOT_FULL_GATE', candidates: 0 }, postLand: true, reviews: [], waivers: [], carries: NONE, ...over,
});

describe('OP-AUTO-WAIVER-EXPIRE: the 11-03 absence delegation is a policy value, expired', () => {
  test('the shipped policy carries the delegation and it expired at the 12-12 06:2x decision', () => {
    const d = shipped().absenceDelegation!;
    expect(d.id).toBe('crown-1103-0200-absence');
    expect(Date.parse(d.grantedAt)).toBe(Date.parse('2026-11-03T02:00:00+09:00'));
    expect(Date.parse(d.expiresAt)).toBeLessThanOrEqual(Date.parse('2026-12-12T06:30:00+09:00'));
    expect(absenceState(shipped(), Date.now()).active).toBe(false);
  });

  test('old window = #45320: no review, admitted «not required», the waiver node stamps', () => {
    expect(reviewAdmission(pr45320({ now: OLD_NOW }), shipped())).toMatchObject({ admit: true, via: 'not-required' });
    expect(absenceState(shipped(), OLD_NOW)).toMatchObject({ active: true });
  });

  test('after expiry: the same PR with no review waits review-required → the land graph waits (review loop), the waiver node stamps nothing', () => {
    const a = reviewAdmission(pr45320({ now: NEW_NOW }), shipped());
    expect(a).toMatchObject({ admit: false, cls: 'review-required' });
    expect(!a.admit && a.why).toContain('absence delegation crown-1103-0200-absence expired');
    const pr: PrInfo = { number: 45320, head: H, base: 'main', draft: false, state: 'OPEN', title: 'desktop', author: 'UX', files: [...pr45320().files], labels: [] };
    const facts: Facts = { pr, receipt: { dir: '/r', head: H, host: 'aws2', focused: ['apps/desktop/src/first-run-hub-code-feedback.test.ts'], rawDir: '/r' },
      olderReceiptHead: null, focused: { pass: 5, fail: 0 }, hold: null, security: [], landedBefore: false, reviewHold: a };
    expect([decide(facts).action, decide(facts).cls]).toEqual(['wait', 'review-required']);
    expect(absenceState(shipped(), NEW_NOW)).toMatchObject({ active: false });
  });

  // SECURITY-PRE-LAND-GATE-REMOVE (대표 12-13 08:0x): an unknown security count is a post-land security FU, not a pre-land block —
  // it still blocks under `mode: blocking` (postLand false).
  test('after expiry the review paths admit: PASS · a FAIL with 0 security-4 findings (FU) · a DELEGATION waiver row · post-land an unknown-count FAIL (security FU)', () => {
    const at = '2026-12-12T06:40:00+09:00';
    const pass = { head: H, verdict: 'pass', reviewer: 'terra', at, security: 0, must: 0 };
    expect(reviewAdmission(pr45320({ now: NEW_NOW, reviews: [pass] }), shipped())).toMatchObject({ admit: true, via: 'clear' });
    const fail0 = { head: H, verdict: 'fail', reviewer: 'terra', at, security: 0, must: 3 };
    expect(reviewAdmission(pr45320({ now: NEW_NOW, reviews: [fail0] }), shipped())).toMatchObject({ admit: true, nonBlockingFailure: true });
    const failUnknown = { head: H, verdict: 'fail', reviewer: 'terra', at, must: 2 };
    expect(reviewAdmission(pr45320({ now: NEW_NOW, reviews: [failUnknown] }), shipped())).toMatchObject({ admit: true, nonBlockingFailure: true });
    expect(reviewAdmission(pr45320({ now: NEW_NOW, postLand: false, reviews: [failUnknown] }), shipped())).toMatchObject({ admit: false, cls: 'review-fail' });
    // the over-strict FAIL → the delegation tick (review-waiver-delegation.yaml, untouched) writes DELEGATION:<id> → admitted
    const policy = { ...shipped(), delegations: [{ id: 'crown-1205-1143-over-strict', grantedAt: '2026-12-05T11:43:00+09:00', expiresAt: '2027-01-05T00:00:00+09:00' }] };
    const w = { pr: 45320, head: H, by: 'DELEGATION:crown-1205-1143-over-strict', reason: 'over-strict', at: '2026-12-12T07:20:00+09:00' };
    expect(reviewAdmission(pr45320({ now: NEW_NOW, reviews: [failUnknown], waivers: [w] }), policy)).toMatchObject({ admit: true, via: 'waiver' });
  });

  test('a cached decision does not outlive the expiry (the fingerprint flips)', () => {
    const f = pr45320();
    expect(reviewHoldFingerprint({ ...f, now: OLD_NOW }, shipped())).not.toBe(reviewHoldFingerprint({ ...f, now: NEW_NOW }, shipped()));
  });

  test('a malformed row fails the read · the live policy without the row fails closed (never reopens «not required»)', () => {
    const text = readFileSync(LAND_REVIEW_HOLD_POLICY_FILE, 'utf8');
    expect(() => parseReviewHoldPolicy(text.replace(/expires_at: '2026-12-12T06:20:00\+09:00'/, "expires_at: 'soon'"))).toThrow(/absence_delegation/);
    const stripped = text.replace(/  absence_delegation:\n(    .*\n){3}/, '');
    expect(stripped).not.toContain('absence_delegation:');
    const dir = mkdtempSync(join(tmpdir(), 'oaw-missing-'));
    try {
      const p = join(dir, 'land-review-hold.yaml');
      writeFileSync(p, stripped.replace('delegation_policy: graphs/policies/review-waiver-delegation.yaml', `delegation_policy: ${join(REPO, 'graphs/policies/review-waiver-delegation.yaml')}`));
      expect(() => loadReviewHoldPolicy(p)).toThrow(/absence_delegation missing/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test('one window edge for both readers: 1 ms before expires_at in force · at expires_at expired', () => {
    const at = Date.parse(shipped().absenceDelegation!.expiresAt);
    expect(absenceState(shipped(), at - 1).active).toBe(true);
    expect(reviewAdmission(pr45320({ now: at - 1 }), shipped())).toMatchObject({ admit: true, via: 'not-required' });
    expect(absenceState(shipped(), at).active).toBe(false);
    expect(reviewAdmission(pr45320({ now: at }), shipped())).toMatchObject({ admit: false, cls: 'review-required' });
  });
});

describe('DOCS-ONLY-EXEMPT (12-12 07:3x decision «문서만 바꾼 PR 은 리뷰 예외»): after the expiry', () => {
  const docs = (files: string[]) => reviewAdmission(pr45320({ now: NEW_NOW, files }), shipped());
  test('the shipped policy reads docs_only_exempt = docs/ ∧ .md', () => {
    expect(shipped().docsOnlyExempt).toEqual({ prefixes: ['docs/'], suffixes: ['.md'] });
  });
  test('docs only (*.md under docs/) → review not required', () => {
    expect(docs(['docs/conductor/CONDUCTOR.md', 'docs/manual/MANUAL-x.md'])).toMatchObject({ admit: true, via: 'not-required' });
  });
  test('docs ⊕ one code / policy / graph file → review-required', () => {
    expect(docs(['docs/conductor/CONDUCTOR.md', 'src/land-graph/review-hold.ts'])).toMatchObject({ admit: false, cls: 'review-required' });
    expect(docs(['docs/conductor/CONDUCTOR.md', 'graphs/policies/land-review-hold.yaml'])).toMatchObject({ admit: false, cls: 'review-required' });
    expect(docs(['README.md'])).toMatchObject({ admit: false, cls: 'review-required' });
  });
  test('a goal contract docs/goals/*.yaml is not a doc → review-required (alone or with docs)', () => {
    expect(docs(['docs/goals/OP-AUTO-WAIVER-EXPIRE.contract.yaml'])).toMatchObject({ admit: false, cls: 'review-required' });
    expect(docs(['docs/goals/X.md', 'docs/goals/X.contract.yaml'])).toMatchObject({ admit: false, cls: 'review-required' });
  });
  test('a FAIL on a docs-only head: post-land an unknown count admits (security FU) · blocking still blocks · a malformed exemption fails the read', () => {
    const failUnknown = { head: H, verdict: 'fail', reviewer: 'terra', at: '2026-12-12T06:40:00+09:00', must: 1 };
    expect(reviewAdmission(pr45320({ now: NEW_NOW, files: ['docs/a.md'], reviews: [failUnknown] }), shipped())).toMatchObject({ admit: true, nonBlockingFailure: true });
    expect(reviewAdmission(pr45320({ now: NEW_NOW, postLand: false, files: ['docs/a.md'], reviews: [failUnknown] }), shipped())).toMatchObject({ admit: false, cls: 'review-fail' });
    const text = readFileSync(LAND_REVIEW_HOLD_POLICY_FILE, 'utf8');
    expect(() => parseReviewHoldPolicy(text.replace('    suffixes: [.md]', '    suffixes: []'))).toThrow(/docs_only_exempt/);
  });
});

describe('OP-AUTO-WAIVER-EXPIRE: the direct-land waiver node (real node command · stub op-waiver.sh)', () => {
  const node = (parse(readFileSync(join(REPO, 'graphs/ops/direct-land.yaml'), 'utf8')) as { nodes: Array<{ node_id: string; input: { run: string } }> })
    .nodes.find(n => n.node_id === 'waiver')!;
  // The runtime = this tree's src/graphs/node_modules ⊕ a stub bin/elanous.mjs whose `land review-gate` answers GATE_RC (0 admit · 3 refuse).
  const run = (policyFile: string, gateRc = 0) => {
    const seat = mkdtempSync(join(tmpdir(), 'oaw-seat-'));
    const rt = mkdtempSync(join(tmpdir(), 'oaw-rt-'));
    try {
      mkdirSync(join(seat, 'OP/tools'), { recursive: true });
      const stub = join(seat, 'OP/tools/op-waiver.sh');
      writeFileSync(stub, '#!/bin/zsh\nprint -r -- "STUB $*"\nexit 0\n'); chmodSync(stub, 0o755);
      for (const d of ['src', 'graphs', 'node_modules', 'package.json']) symlinkSync(join(REPO, d), join(rt, d));
      mkdirSync(join(rt, 'bin'));
      writeFileSync(join(rt, 'bin/elanous.mjs'), [
        "const [a, b, pr] = process.argv.slice(2); const rc = Number(process.env.GATE_RC ?? 0);",
        "if (a !== 'land' || b !== 'review-gate') process.exit(9);",
        "console.log(`REVIEW-GATE #${pr}@283e4823edc9 ${rc === 0 ? 'ADMIT · review pass by terra on this head' : 'REFUSE review-required · no clearing review on this PR-own diff'}`);",
        'process.exit(rc);'].join('\n'));
      const r = spawnSync('/bin/bash', ['-c', node.input.run], { cwd: REPO, encoding: 'utf8', env: {
        ...process.env, OPS_RUNTIME: rt, OPS_SEAT_STATE: seat, OPS_IN_PR: '45320', OPS_IN_HEAD: H, OPS_IN_REASON: 'scene', OPS_IN_EXTRA: '',
        ELANOUS_LAND_REVIEW_HOLD_POLICY: policyFile, GATE_RC: String(gateRc) } });
      return { rc: r.status, out: r.stdout };
    } finally { rmSync(seat, { recursive: true, force: true }); rmSync(rt, { recursive: true, force: true }); }
  };

  test('expired · the admission door admits (a clearing review) → op-waiver.sh runs --dry-run: the checks run, no waiver is written', () => {
    const r = run(LAND_REVIEW_HOLD_POLICY_FILE, 0);
    expect(r.rc).toBe(0);
    expect(r.out).toContain('EXPIRED crown-1103-0200-absence');
    expect(r.out).toMatch(/STUB 45320 \S+ scene\s+--dry-run/);
  });

  test('expired · no clearing review (a direct OP / CROWN run of the graph too) → REFUSE review-gate · STOP 5 before the merge · op-waiver.sh never runs', () => {
    const r = run(LAND_REVIEW_HOLD_POLICY_FILE, 3);
    expect(r.rc).toBe(5);
    expect(r.out).toContain('REFUSE review-gate');
    expect(r.out).toContain('STOP waiver rc=7');
    expect(r.out).not.toContain('STUB');
    expect(run(LAND_REVIEW_HOLD_POLICY_FILE, 1)).toMatchObject({ rc: 5 }); // unreadable door → fail closed
  });

  test('in force (old window, renewed by the crown only) → the old stamping call · unreadable policy → STOP 5', () => {
    const dir = mkdtempSync(join(tmpdir(), 'oaw-pol-'));
    try {
      const p = join(dir, 'land-review-hold.yaml');
      writeFileSync(p, readFileSync(LAND_REVIEW_HOLD_POLICY_FILE, 'utf8').replace("expires_at: '2026-12-12T06:20:00+09:00'", "expires_at: '2999-01-01T00:00:00+09:00'")
        .replace('delegation_policy: graphs/policies/review-waiver-delegation.yaml', `delegation_policy: ${join(REPO, 'graphs/policies/review-waiver-delegation.yaml')}`));
      const r = run(p);
      expect(r.rc).toBe(0);
      expect(r.out).toContain('ACTIVE crown-1103-0200-absence');
      expect(r.out).not.toContain('--dry-run');
      writeFileSync(p, 'not: [a policy');
      expect(run(p)).toMatchObject({ rc: 5 });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
