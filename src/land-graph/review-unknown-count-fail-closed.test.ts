// REVIEW-UNKNOWN-COUNT-FAIL-CLOSED (0.4.15 P0 · OP 12-14 20시대 결정): ① a FAIL with security findings but no open core admits (security-4
// stays post-land) · ② a FAIL whose finding count is unknown (parse failure · truncated output) is never admitted — fail closed · the
// same head is read once more (no person) → still unknown = the delegation judgement list. One reader (review-hold.ts) for the land graph
// and the land train. Expected values are literals; the policy is the SHIPPED land-review-hold.yaml unless a scene says otherwise.
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REVIEW_UNPARSED_FAIL_PLACEHOLDER } from '../kit/review-loop/unparsed-placeholder.js';
import {
  createReviewIndex, LAND_REVIEW_HOLD_POLICY_FILE, loadReviewHoldPolicy, parseReviewHoldPolicy, reviewAdmission, reviewCountUnknown,
  savedReviewCountUnknown, type ReviewHoldFacts, type ReviewRecord,
} from './review-hold.js';

const H = 'e'.repeat(40);
const shipped = () => ({ ...loadReviewHoldPolicy(LAND_REVIEW_HOLD_POLICY_FILE), absenceDelegation: null });
// OP 안 A (#46381 r1): the shipped allowance is 0 until REVIEW-UNKNOWN-REREAD-LOOP lands — the re-read branch is pinned to 1 here.
const reread1 = () => ({ ...shipped(), unknownCountReread: 1 });
const facts = (reviews: ReviewRecord[], over: Partial<ReviewHoldFacts> = {}): ReviewHoldFacts => ({
  pr: 46400, head: H, title: 'fix(list): paging', labels: [], files: ['src/list/paging.ts'], landHold: null,
  pregateSecurity: { status: 'LIGHT_PASS_NOT_FULL_GATE', candidates: 0 }, postLand: true, reviews, waivers: [],
  carries: () => ({ same: false, unmeasured: false, reason: 'one head' }), ...over,
});
const unknownFail = (at: string): ReviewRecord => ({ head: H, verdict: 'fail', reviewer: 'gpt-6.1-terra', at, must: 1 });

describe('the shipped policy', () => {
  test('unknown_count_reread = 0 (no re-read loop yet) · a bad value fails the read · absent = undefined (= 0)', () => {
    expect(shipped().unknownCountReread).toBe(0);
    const text = readFileSync(LAND_REVIEW_HOLD_POLICY_FILE, 'utf8');
    expect(() => parseReviewHoldPolicy(text.replace('unknown_count_reread: 0', 'unknown_count_reread: -1'))).toThrow(/unknown_count_reread/);
    expect(() => parseReviewHoldPolicy(text.replace('unknown_count_reread: 0', 'unknown_count_reread: once'))).toThrow(/unknown_count_reread/);
    expect(parseReviewHoldPolicy(text.replace(/^unknown_count_reread: 0\n/m, '')).unknownCountReread).toBeUndefined();
  });
  test('shipped (0): the first unknown-count FAIL goes straight to the delegation list (review-fail) — never admitted', () => {
    expect(reviewAdmission(facts([unknownFail('2026-12-14T10:00:00Z')]), shipped())).toMatchObject({ admit: false, cls: 'review-fail' });
  });
});

describe('② an unknown-count FAIL is not admitted (post-land)', () => {
  test('an unclassified FAIL with no security-4 count: 1 reading → review-required (re-read) · 2 → review-fail (delegation list)', () => {
    const once = reviewAdmission(facts([unknownFail('2026-12-14T10:00:00Z')]), reread1());
    expect(once).toMatchObject({ admit: false, cls: 'review-required' });
    expect(!once.admit && once.why).toContain('finding count unknown (parse failure / truncated) — re-read this head once (no person)');
    const twice = reviewAdmission(facts([unknownFail('2026-12-14T10:00:00Z'), unknownFail('2026-12-14T10:40:00Z')]), reread1());
    expect(twice).toMatchObject({ admit: false, cls: 'review-fail' });
    expect(!twice.admit && twice.why).toContain('delegation judgement list');
  });
  test('the same with the security-4 axis blocking (postLand false) — the unknown branch, not a plain review-fail', () => {
    expect(reviewAdmission(facts([unknownFail('2026-12-14T10:00:00Z')], { postLand: false }), reread1())).toMatchObject({ admit: false, cls: 'review-required' });
  });
  test('a counted 0 security-4 findings stays non-blocking (REVIEW-FAIL-SECURITY-ONLY · must → FU)', () => {
    expect(reviewAdmission(facts([{ ...unknownFail('2026-12-14T10:00:00Z'), security: 0 }]), shipped())).toMatchObject({ admit: true, nonBlockingFailure: true });
  });
  test('a CROWN / OP waiver signed after the readings admits · a reading after it voids it (LAND-GATE-WAIVER-NOT-REVIEW-WAIVER C2)', () => {
    const w = (at: string) => ({ pr: 46400, head: H, by: 'OP', reason: 'parse failure read by OP', at });
    const reads = [unknownFail('2026-12-14T10:00:00Z'), unknownFail('2026-12-14T10:40:00Z')];
    expect(reviewAdmission(facts(reads, { waivers: [w('2026-12-14T10:45:00Z')] }), shipped())).toMatchObject({ admit: true, via: 'waiver' });
    expect(reviewAdmission(facts(reads, { waivers: [w('2026-12-14T10:05:00Z')] }), shipped())).toMatchObject({ admit: false, cls: 'review-fail' });
  });
  test('a held mark still wins over it', () => {
    expect(reviewAdmission(facts([unknownFail('2026-12-14T10:00:00Z')], { labels: ['hold:review'] }), shipped())).toMatchObject({ admit: false, cls: 'held' });
  });
  test('the re-read with a known count supersedes it: PASS → clear · a counted non-security FAIL → non-blocking', () => {
    const pass = { head: H, verdict: 'pass', reviewer: 'gpt-6.1-terra', at: '2026-12-14T10:40:00Z', security: 0, must: 0 };
    expect(reviewAdmission(facts([unknownFail('2026-12-14T10:00:00Z'), pass]), reread1())).toMatchObject({ admit: true });
    const fail0 = { ...unknownFail('2026-12-14T10:40:00Z'), security: 0, must: 2 };
    expect(reviewAdmission(facts([unknownFail('2026-12-14T10:00:00Z'), fail0]), reread1())).toMatchObject({ admit: true, nonBlockingFailure: true });
    // an EARLIER known reading never supersedes a later unknown one
    expect(reviewAdmission(facts([pass, unknownFail('2026-12-14T11:00:00Z')]), reread1())).toMatchObject({ admit: false, cls: 'review-required' });
  });
  test('no re-read allowed (knob absent = 0): the first unknown-count FAIL is review-fail and a later clear does not lift it', () => {
    const { unknownCountReread: _r, ...none } = shipped();
    const pass = { head: H, verdict: 'pass', reviewer: 'acp:claude/opus', at: '2026-12-14T10:40:00Z', security: 0, must: 0 };
    expect(reviewAdmission(facts([unknownFail('2026-12-14T10:00:00Z')]), none)).toMatchObject({ admit: false, cls: 'review-fail' });
    expect(reviewAdmission(facts([unknownFail('2026-12-14T10:00:00Z'), pass]), none)).toMatchObject({ admit: false, cls: 'review-fail' });
  });
  test('one review read twice (ledger row ⊕ legacy projection · within legacy_pair_min) is ONE reading', () => {
    expect(reviewAdmission(facts([unknownFail('2026-12-14T10:00:00Z'), unknownFail('2026-12-14T10:00:30Z')]), reread1())).toMatchObject({ admit: false, cls: 'review-required' });
  });
  // #46381 r1 core: a settled classified proof (coreClear · edge-only) must not outrank the unknown finding count.
  test('a classified FAIL whose proof settled (coreClear · edge only) but whose finding count is unknown is not admitted', () => {
    const proof = { findings: [{ text: 'name the constant', class: 'edge' as const }], coreClear: true as const };
    const r: ReviewRecord = { head: H, verdict: 'fail', reviewer: 'gpt-6.1-terra', at: '2026-12-14T10:00:00Z', security: 0, proof, postLandProof: proof, settled: true, unknownCount: true };
    expect(reviewAdmission(facts([r]), shipped())).toMatchObject({ admit: false, cls: 'review-fail' });
    expect(reviewAdmission(facts([r]), reread1())).toMatchObject({ admit: false, cls: 'review-required' });
  });
});

describe('① a classified FAIL with security findings and no open core admits post-land', () => {
  test('edge-only core · security counted 2 → admit (security FU) · security count absent → admit too (classified: not «unknown»)', () => {
    const proof = { findings: [{ text: 'rename the helper', class: 'edge' as const }] };
    const r: ReviewRecord = { head: H, verdict: 'fail', reviewer: 'gpt-6.1-terra', at: '2026-12-14T10:00:00Z', security: 2, must: 1, proof, postLandProof: proof, settled: false };
    expect(reviewAdmission(facts([r]), shipped())).toMatchObject({ admit: true, nonBlockingFailure: true });
    const { security: _s, ...noCount } = r;
    expect(reviewCountUnknown(noCount, shipped())).toBe(false);
    expect(reviewAdmission(facts([noCount]), shipped())).toMatchObject({ admit: true, nonBlockingFailure: true });
  });
  test('an open non-security core still blocks (review-fail · the waiver tick triages it)', () => {
    const proof = { findings: [{ text: 'the retry drops saved rows', class: 'core' as const }] };
    expect(reviewAdmission(facts([{ head: H, verdict: 'fail', reviewer: 'gpt-6.1-terra', at: '2026-12-14T10:00:00Z', security: 0, must: 1, proof, postLandProof: proof, settled: false }]), shipped()))
      .toMatchObject({ admit: false, cls: 'review-fail' });
  });
});

describe('the review index marks the unknown count (findingsUnparsed · placeholder-only must · unreadable must)', () => {
  const placeholderRow = (id: string, at: string) => JSON.stringify({ phase: 'result', id, at, meta: { reviewed: true, verdict: 'fail', pr: 46401, head: H,
    reviewer: 'gpt-6.1-terra', model: 'gpt-6.1-terra', must: [REVIEW_UNPARSED_FAIL_PLACEHOLDER], securityFindings: [],
    findings: [{ text: REVIEW_UNPARSED_FAIL_PLACEHOLDER, class: 'core' }] } });
  test('a classified ledger FAIL whose only must is the parse placeholder: 1 → review-required · a second same-head reading → review-fail', () => {
    const root = mkdtempSync(join(tmpdir(), 'review-unknown-ledger-'));
    try {
      mkdirSync(join(root, 'stage-ledger'), { recursive: true });
      const ledger = join(root, 'stage-ledger', 'review.jsonl');
      writeFileSync(ledger, placeholderRow('rv-1', '2026-12-14T10:00:00Z') + '\n');
      const one = createReviewIndex(root, () => true)(46401);
      expect(one.map(r => [r.unknownCount, r.unknownReads])).toEqual([[true, undefined]]);
      expect(reviewAdmission(facts(one, { pr: 46401 }), reread1())).toMatchObject({ admit: false, cls: 'review-required' });
      expect(reviewAdmission(facts(one, { pr: 46401 }), shipped())).toMatchObject({ admit: false, cls: 'review-fail' });
      writeFileSync(ledger, [placeholderRow('rv-1', '2026-12-14T10:00:00Z'), placeholderRow('rv-2', '2026-12-14T10:40:00Z')].join('\n') + '\n');
      const two = createReviewIndex(root, () => true)(46401);
      expect(two.map(r => [r.unknownCount, r.unknownReads])).toEqual([[true, 2]]);
      expect(reviewAdmission(facts(two, { pr: 46401 }), reread1())).toMatchObject({ admit: false, cls: 'review-fail' });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  test('a legacy file with findingsUnparsed · or with no mustFix list → unknown · a concrete must → not', () => {
    const root = mkdtempSync(join(tmpdir(), 'review-unknown-legacy-'));
    try {
      mkdirSync(join(root, 'review-results'), { recursive: true });
      const file = (pr: number, extra: Record<string, unknown>) => writeFileSync(join(root, 'review-results', `pr-${pr}-${H.slice(0, 12)}.json`),
        JSON.stringify({ reviewed: true, verdict: 'fail', headCommit: H, model: 'gpt-6.1-terra', at: '2026-12-14T10:00:00Z', ...extra }));
      file(46402, { mustFix: ['carried prior claim'], findingsUnparsed: true });
      file(46403, {});
      file(46404, { mustFix: ['the retry drops saved rows'] });
      const index = createReviewIndex(root, () => true);
      expect(index(46402)[0]!.unknownCount).toBe(true);
      expect(index(46403)[0]!.unknownCount).toBe(true);
      expect(index(46404)[0]!.unknownCount).toBeUndefined();
      expect(reviewAdmission(facts(index(46402), { pr: 46402 }), reread1())).toMatchObject({ admit: false, cls: 'review-required' });
      // writer's empty-list convention: an absent securityFindings with no ledger row = 0 → a counted non-security FAIL (non-blocking)
      expect(reviewAdmission(facts(index(46404), { pr: 46404 }), shipped())).toMatchObject({ admit: true, nonBlockingFailure: true });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe('the review door reads the same judgement (savedReviewCountUnknown)', () => {
  const policy = shipped();
  test('placeholder-only must · findingsUnparsed · malformed security count on an unclassified FAIL → unknown', () => {
    expect(savedReviewCountUnknown({ verdict: 'fail', mustFix: [REVIEW_UNPARSED_FAIL_PLACEHOLDER], findings: [{ text: REVIEW_UNPARSED_FAIL_PLACEHOLDER, class: 'core' }] }, policy)).toBe(true);
    expect(savedReviewCountUnknown({ verdict: 'fail', mustFix: ['x'], findingsUnparsed: true }, policy)).toBe(true);
    expect(savedReviewCountUnknown({ verdict: 'fail', mustFix: ['x'], securityFindings: null }, policy)).toBe(true);
  });
  test('a concrete FAIL · a PASS / WARN · a classified FAIL with a malformed security count → not unknown', () => {
    expect(savedReviewCountUnknown({ verdict: 'fail', mustFix: ['the retry drops saved rows'] }, policy)).toBe(false);
    expect(savedReviewCountUnknown({ verdict: 'pass', mustFix: [REVIEW_UNPARSED_FAIL_PLACEHOLDER] }, policy)).toBe(false);
    expect(savedReviewCountUnknown({ verdict: 'warn', findingsUnparsed: true }, policy)).toBe(false);
    expect(savedReviewCountUnknown({ verdict: 'fail', mustFix: ['x'], securityFindings: null, findings: [{ text: 'x', class: 'core' }] }, policy)).toBe(false);
  });
});
