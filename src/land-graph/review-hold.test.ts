// LAND-TRAIN-HOLD-REVIEW-REQUIRED (0.4.6 P0) — literal scenes of the 12-05 incident. Policy below is a literal (independent of the
// shipped YAML); one scene only proves the shipped YAML parses with the same rules.
import { describe, expect, test } from 'bun:test';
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

describe('review admission (12-05 incident scenes)', () => {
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
    const a = reviewAdmission(base({ reviews: [{ head: H0, verdict: 'fail', reviewer: 'gpt-6.1-terra', at: 't' }],
      waivers: [{ pr: 42831, head: H0, by: 'OP', reason: 'over-strict', at: 't' }], carries: only(H0) }), POLICY);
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

  test('OP waiver on this head → admitted even over a FAIL', () => {
    const a = reviewAdmission(base({
      reviews: [{ head: H1, verdict: 'fail', reviewer: 'gpt-6.1-terra', at: 't' }],
      waivers: [{ pr: 42831, head: H1, by: 'OP', reason: 'over-strict: edge findings only', at: 't' }],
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
      const policy = loadReviewHoldPolicy();
      const reviewDir = join(root, 'review-results');
      mkdirSync(reviewDir);
      const file = join(reviewDir, `pr-${pr.number}-${H1.slice(0, 12)}.json`);
      const fail = { reviewed: true, verdict: 'fail', headCommit: H1, model: 'gpt-6.1-terra' };
      const old = new Date('2026-12-05T03:00:00Z');
      const newer = new Date('2026-12-05T05:00:00Z');
      const waivedAt = new Date('2026-12-05T04:00:00Z');
      writeFileSync(file, JSON.stringify(fail));
      utimesSync(file, old, old);
      writeFileSync(join(root, 'receipt.json'), JSON.stringify({ security: { status: 'REVIEW_REQUIRED', candidates: [{}] } }));
      writeReviewWaiver(root, policy, {
        pr: pr.number, head: H1, by: 'DELEGATION:crown-1205-1143-over-strict', reason: 'Overly strict finding', via: 'policy',
      }, waivedAt);
      const live = createLiveReviewHold({ configRoot: root, stateRoot: root, accept: () => true, carries: NONE, policy: () => policy });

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
    expect(p.requireStatuses).toEqual(['REVIEW_REQUIRED']);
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
