// OP-AUTO-WAIVER-EXPIRE (0.4.13 P0 · owner TRAIN-MANAGER · 대표 12-12 06:2x 승인 «아침 결정 묶음 4번 (가) 즉시 만료») ⊕
// CROWN-ABSENCE-DELEGATION-1215 (P0 · 대표 12-15 11:5x «제 부재중 리뷰 면제 해주세요») — scenes.
// S: under the 대표 11-03 absence delegation a PR no rule asked a review for landed without one, and the direct-land graph's waiver node
//    stamped «OP waiver · approvedBy OP(대표 <grant> 부재 위임)» on its head — #45320 (apps/desktop · LIGHT_PASS receipt) landed
//    12-11 17:11 KST and its Terra FAIL came at 17:18. The row expired 12-12 06:20; 대표 renewed it 12-15 11:5x for the two-week absence.
// A: the delegation's window is a policy value (land-review-hold.yaml require_review.absence_delegation · [granted_at, expires_at)).
//    Inside = the #45320 path (admit not-required · waiver stamped, approvedBy named by the row's id). Outside (before granted_at · from
//    expires_at): review-required (→ the review loop) · a clearing review / non-security FAIL / DELEGATION waiver row admits · the waiver
//    node validates only (op-waiver.sh --dry-run · nothing written). Every scene reads the window from the policy (or pins a historical
//    row as an object) — no wall clock, no grant literal, so a renewal or a shortened expires_at keeps the scenes' meaning.
import { describe, expect, test } from 'bun:test';
import { readGraphFile } from '../graph-v2/graph-document.js';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { decide, type Facts, type PrInfo } from './land-graph.js';
import {
  LAND_REVIEW_HOLD_POLICY_FILE, loadReviewHoldPolicy, parseReviewHoldPolicy, reviewAdmission, reviewHoldFingerprint,
  type DelegationWindow, type ReviewHoldFacts, type ReviewHoldPolicy, type ReviewRecord,
} from './review-hold.js';
import { absenceApprovedBy, absenceState } from '../land-guard/absence-delegation.js';

const REPO = resolve(import.meta.dir, '../..');
const H = '283e4823edc9e84bff0ef250cbf2222757a4b7b7';
const HOUR = 3_600_000;
// The crown mark, written as an escape so this file carries no crown mark in code into the public export (PUBLIC-EXPORT ratchet).
const CROWN = '\u{1F451}';
const shipped = (): ReviewHoldPolicy => loadReviewHoldPolicy(LAND_REVIEW_HOLD_POLICY_FILE);
const live = (): DelegationWindow => shipped().absenceDelegation!;
// The 11-03 row as it stood until 12-12 06:20 (history · pinned as an object, not read from the file).
const ROW_1103: DelegationWindow = { id: 'crown-1103-0200-absence', grantedAt: '2026-11-03T02:00:00+09:00', expiresAt: '2026-12-12T06:20:00+09:00' };
const hist = (): ReviewHoldPolicy => ({ ...shipped(), absenceDelegation: ROW_1103 });
const OLD_NOW = Date.parse('2026-12-11T17:11:00+09:00'); // #45320 landed (inside the 11-03 window)
const NEW_NOW = Date.parse('2026-12-12T06:30:00+09:00'); // after 대표 12-12 06:2x (the 11-03 row expired)
// The live row's instants (whatever the renewal on file says).
const IN_NOW = () => Date.parse(live().grantedAt) + HOUR;
const AFTER_NOW = () => Date.parse(live().expiresAt) + HOUR;
const BEFORE_NOW = () => Date.parse(live().grantedAt) - HOUR;
const NONE: ReviewHoldFacts['carries'] = () => ({ same: false, unmeasured: false, reason: 'PR-own diff changed' });
// #45320's shape: a desktop file (no security-4 path) · light pregate receipt · security review post-land · no review yet.
const pr45320 = (over: Partial<ReviewHoldFacts> = {}): ReviewHoldFacts => ({
  pr: 45320, head: H, title: 'desktop first-run hub code feedback', labels: [], files: ['apps/desktop/src/first-run-hub-code-feedback.ts'],
  landHold: null, pregateSecurity: { status: 'LIGHT_PASS_NOT_FULL_GATE', candidates: 0 }, postLand: true, reviews: [], waivers: [], carries: NONE, ...over,
});
// The absence_delegation row of the policy text (three lines under the key) — what the node scenes rewrite.
const ROW_RE = /  absence_delegation:\n    id: .*\n    granted_at: .*\n    expires_at: .*\n/;
const withRow = (text: string, r: DelegationWindow): string => {
  expect(text).toMatch(ROW_RE);
  return text.replace(ROW_RE, `  absence_delegation:\n    id: ${r.id}\n    granted_at: '${r.grantedAt}'\n    expires_at: '${r.expiresAt}'\n`);
};

describe('OP-AUTO-WAIVER-EXPIRE: the 11-03 absence delegation (history · pinned row)', () => {
  test('old window = #45320: no review, admitted «not required», the waiver node stamps', () => {
    expect(reviewAdmission(pr45320({ now: OLD_NOW }), hist())).toMatchObject({ admit: true, via: 'not-required' });
    expect(absenceState(hist(), OLD_NOW)).toMatchObject({ active: true, approvedBy: `OP(${CROWN} crown-1103-0200-absence 부재 위임)` });
  });

  test('after expiry: the same PR with no review waits review-required → the land graph waits (review loop), the waiver node stamps nothing', () => {
    const a = reviewAdmission(pr45320({ now: NEW_NOW }), hist());
    expect(a).toMatchObject({ admit: false, cls: 'review-required' });
    expect(!a.admit && a.why).toContain('absence delegation crown-1103-0200-absence expired');
    const pr: PrInfo = { number: 45320, head: H, base: 'main', draft: false, state: 'OPEN', title: 'desktop', author: 'UX', files: [...pr45320().files], labels: [] };
    const facts: Facts = { pr, receipt: { dir: '/r', head: H, host: 'aws2', focused: ['apps/desktop/src/first-run-hub-code-feedback.test.ts'], rawDir: '/r' },
      olderReceiptHead: null, focused: { pass: 5, fail: 0 }, hold: null, security: [], landedBefore: false, reviewHold: a };
    expect([decide(facts).action, decide(facts).cls]).toEqual(['wait', 'review-required']);
    expect(absenceState(hist(), NEW_NOW)).toMatchObject({ active: false });
  });

  // SECURITY-PRE-LAND-GATE-REMOVE (대표 12-13 08:0x): a counted security finding is a post-land security FU, not a pre-land block.
  // REVIEW-UNKNOWN-COUNT-FAIL-CLOSED (OP 12-14 20시대 ②): an UNKNOWN finding count is no longer that FU — shipped unknown_count_reread 0
  // (OP 안 A) sends it to the delegation list (review-fail) in either mode · a DELEGATION waiver still admits it.
  test('after expiry the review paths admit: PASS · a FAIL with 0 security-4 findings (FU) · a DELEGATION waiver row · an unknown-count FAIL goes to the delegation list', () => {
    const at = '2026-12-12T06:40:00+09:00';
    const pass = { head: H, verdict: 'pass', reviewer: 'terra', at, security: 0, must: 0 };
    expect(reviewAdmission(pr45320({ now: NEW_NOW, reviews: [pass] }), hist())).toMatchObject({ admit: true, via: 'clear' });
    const fail0 = { head: H, verdict: 'fail', reviewer: 'terra', at, security: 0, must: 3 };
    expect(reviewAdmission(pr45320({ now: NEW_NOW, reviews: [fail0] }), hist())).toMatchObject({ admit: true, nonBlockingFailure: true });
    const failUnknown = { head: H, verdict: 'fail', reviewer: 'terra', at, must: 2 };
    expect(reviewAdmission(pr45320({ now: NEW_NOW, reviews: [failUnknown] }), hist())).toMatchObject({ admit: false, cls: 'review-fail' });
    expect(reviewAdmission(pr45320({ now: NEW_NOW, postLand: false, reviews: [failUnknown] }), hist())).toMatchObject({ admit: false, cls: 'review-fail' });
    // the over-strict FAIL → the delegation tick (review-waiver-delegation.yaml, untouched) writes DELEGATION:<id> → admitted
    const policy = { ...hist(), delegations: [{ id: 'crown-1205-1143-over-strict', grantedAt: '2026-12-05T11:43:00+09:00', expiresAt: '2027-01-05T00:00:00+09:00' }] };
    const w = { pr: 45320, head: H, by: 'DELEGATION:crown-1205-1143-over-strict', reason: 'over-strict', at: '2026-12-12T07:20:00+09:00' };
    expect(reviewAdmission(pr45320({ now: NEW_NOW, reviews: [failUnknown], waivers: [w] }), policy)).toMatchObject({ admit: true, via: 'waiver' });
  });

  test('a cached decision does not outlive the expiry (the fingerprint flips)', () => {
    const f = pr45320();
    expect(reviewHoldFingerprint({ ...f, now: OLD_NOW }, hist())).not.toBe(reviewHoldFingerprint({ ...f, now: NEW_NOW }, hist()));
  });
});

describe('CROWN-ABSENCE-DELEGATION-1215 · STANDING-DELEGATION-1230: the live row (crown 12-30 17:06 «무기한 연장») — same scope', () => {
  test('the shipped row is a crown grant and an approvedBy named by its id · only a standing one is longer than a month', () => {
    const d = live();
    expect(d.id).toMatch(/^crown-\d{4}-\d{4}-(?:absence|standing)$/);
    const span = Date.parse(d.expiresAt) - Date.parse(d.grantedAt);
    expect(span).toBeGreaterThan(0);
    if (!d.id.endsWith('-standing')) expect(span).toBeLessThanOrEqual(31 * 24 * HOUR);
    expect(absenceApprovedBy(d)).toBe(`OP(${CROWN} ${d.id} 부재 위임)`);
    expect(absenceApprovedBy(d)).not.toContain('11-03');
  });

  test('inside the window: a PR with no review → not-required · the waiver node stamps under this grant', () => {
    expect(reviewAdmission(pr45320({ now: IN_NOW() }), shipped())).toMatchObject({ admit: true, via: 'not-required' });
    expect(reviewAdmission(pr45320({ now: IN_NOW(), postLand: false }), shipped())).toMatchObject({ admit: true, via: 'not-required' });
    expect(absenceState(shipped(), IN_NOW())).toEqual({ active: true, line: `ACTIVE ${live().id} until ${live().expiresAt}`, approvedBy: absenceApprovedBy(live()) });
  });

  test('inside the window the gates stay: security-4 path contact (pre-land security mode) · held marks', () => {
    const sec4 = reviewAdmission(pr45320({ now: IN_NOW(), postLand: false, files: ['src/auth/session.ts'] }), shipped());
    expect(sec4).toMatchObject({ admit: false, cls: 'review-required' });
    expect(!sec4.admit && sec4.why).toMatch(/security-4|review-first path/);
    expect(reviewAdmission(pr45320({ now: IN_NOW(), labels: ['hold:review'] }), shipped())).toMatchObject({ admit: false, cls: 'held' });
    expect(reviewAdmission(pr45320({ now: IN_NOW(), title: 'x [verification · do-not-land]' }), shipped())).toMatchObject({ admit: false, cls: 'held' });
    expect(reviewAdmission(pr45320({ now: IN_NOW(), landHold: 'OP hold' }), shipped())).toMatchObject({ admit: false, cls: 'held' });
  });

  test('inside the window a FAIL already on file is never covered: open core · unknown count · security-4 findings (pre-land) · fail_blocks_head', () => {
    const at = new Date(IN_NOW() - HOUR / 2).toISOString();
    const later = new Date(IN_NOW() - HOUR / 4).toISOString();
    const core: ReviewRecord = { head: H, verdict: 'fail', reviewer: 'terra', at, security: 0, must: 1, proof: { findings: [{ text: 'core defect', class: 'core' }] } };
    expect(reviewAdmission(pr45320({ now: IN_NOW(), reviews: [core] }), shipped())).toMatchObject({ admit: false, cls: 'review-fail' });
    const unknown: ReviewRecord = { head: H, verdict: 'fail', reviewer: 'terra', at, must: 2 };
    expect(reviewAdmission(pr45320({ now: IN_NOW(), reviews: [unknown] }), shipped())).toMatchObject({ admit: false, cls: 'review-fail' });
    const sec: ReviewRecord = { head: H, verdict: 'fail', reviewer: 'terra', at, security: 1, must: 1 };
    expect(reviewAdmission(pr45320({ now: IN_NOW(), postLand: false, reviews: [sec] }), shipped())).toMatchObject({ admit: false, cls: 'review-fail' });
    // fail_blocks_head: a later PASS by another reviewer on the SAME head does not lift the FAIL
    const pass: ReviewRecord = { head: H, verdict: 'pass', reviewer: 'claude-acp', at: later, security: 0, must: 0 };
    expect(reviewAdmission(pr45320({ now: IN_NOW(), reviews: [core, pass] }), shipped())).toMatchObject({ admit: false, cls: 'review-fail' });
  });

  test('outside the window = review-required: before granted_at (the 12-12→renewal gap) and from expires_at', () => {
    const before = reviewAdmission(pr45320({ now: BEFORE_NOW() }), shipped());
    expect(before).toMatchObject({ admit: false, cls: 'review-required' });
    expect(!before.admit && before.why).toContain(`absence delegation ${live().id} not in force before`);
    expect(absenceState(shipped(), BEFORE_NOW())).toMatchObject({ active: false });
    expect(absenceState(shipped(), BEFORE_NOW()).line).toStartWith(`NOT-YET ${live().id}`);
    const after = reviewAdmission(pr45320({ now: AFTER_NOW() }), shipped());
    expect(after).toMatchObject({ admit: false, cls: 'review-required' });
    expect(!after.admit && after.why).toContain(`absence delegation ${live().id} expired ${live().expiresAt}`);
    expect(absenceState(shipped(), AFTER_NOW()).line).toStartWith(`EXPIRED ${live().id}`);
    // docs-only stays exempt outside the window (DOCS-ONLY-EXEMPT) · a clearing review admits
    expect(reviewAdmission(pr45320({ now: AFTER_NOW(), files: ['docs/manual/MANUAL-x.md'] }), shipped())).toMatchObject({ admit: true, via: 'not-required' });
    const pass: ReviewRecord = { head: H, verdict: 'pass', reviewer: 'terra', at: new Date(AFTER_NOW()).toISOString(), security: 0, must: 0 };
    expect(reviewAdmission(pr45320({ now: AFTER_NOW(), reviews: [pass] }), shipped())).toMatchObject({ admit: true, via: 'clear' });
  });

  test('one window edge for both readers: granted_at in force · 1 ms before expires_at in force · at expires_at expired · 1 ms before granted_at not', () => {
    const g = Date.parse(live().grantedAt);
    const e = Date.parse(live().expiresAt);
    for (const [now, active] of [[g - 1, false], [g, true], [e - 1, true], [e, false]] as const) {
      expect(absenceState(shipped(), now).active).toBe(active);
      expect(reviewAdmission(pr45320({ now }), shipped())).toMatchObject(active ? { admit: true, via: 'not-required' } : { admit: false, cls: 'review-required' });
    }
  });

  test('a cached decision flips across the window edges and across a renewal (the row id is in the key)', () => {
    const f = pr45320();
    const fp = (now: number, p: ReviewHoldPolicy = shipped()) => reviewHoldFingerprint({ ...f, now }, p);
    expect(fp(IN_NOW())).not.toBe(fp(AFTER_NOW()));
    expect(fp(IN_NOW())).not.toBe(fp(BEFORE_NOW()));
    // the 11-03 row after its expiry vs the live row after its expiry: both «required», but a renewal must re-measure
    expect(fp(AFTER_NOW(), hist())).not.toBe(fp(AFTER_NOW()));
  });

  test('a malformed row fails the read · the live policy without the row fails closed (never reopens «not required»)', () => {
    const text = readFileSync(LAND_REVIEW_HOLD_POLICY_FILE, 'utf8');
    for (const key of ['expires_at', 'granted_at'] as const) {
      const raw = `${key}: '${key === 'expires_at' ? live().expiresAt : live().grantedAt}'`;
      expect(text).toContain(raw);
      expect(() => parseReviewHoldPolicy(text.replace(raw, `${key}: 'soon'`))).toThrow(/absence_delegation/);
    }
    const stripped = text.replace(/  absence_delegation:\n(    .*\n){3}/, '');
    expect(stripped).not.toContain('absence_delegation:');
    const dir = mkdtempSync(join(tmpdir(), 'oaw-missing-'));
    try {
      const p = join(dir, 'land-review-hold.yaml');
      writeFileSync(p, stripped.replace('delegation_policy: graphs/policies/review-waiver-delegation.yaml', `delegation_policy: ${join(REPO, 'graphs/policies/review-waiver-delegation.yaml')}`));
      expect(() => loadReviewHoldPolicy(p)).toThrow(/absence_delegation missing/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('DOCS-ONLY-EXEMPT (12-12 07:3x decision «문서만 바꾼 PR 은 리뷰 예외»): after the expiry', () => {
  const docs = (files: string[]) => reviewAdmission(pr45320({ now: NEW_NOW, files }), hist());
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
  // REVIEW-UNKNOWN-COUNT-FAIL-CLOSED (OP 12-14 20시대 ②): an unknown count no longer admits post-land as a security FU — shipped
  // unknown_count_reread 0 (OP 안 A) → the delegation list (review-fail).
  test('a FAIL on a docs-only head: an unknown count goes to the delegation list (either mode) · a counted security FAIL admits post-land · a malformed exemption fails the read', () => {
    const failUnknown = { head: H, verdict: 'fail', reviewer: 'terra', at: '2026-12-12T06:40:00+09:00', must: 1 };
    expect(reviewAdmission(pr45320({ now: NEW_NOW, files: ['docs/a.md'], reviews: [failUnknown] }), hist())).toMatchObject({ admit: false, cls: 'review-fail' });
    expect(reviewAdmission(pr45320({ now: NEW_NOW, postLand: false, files: ['docs/a.md'], reviews: [failUnknown] }), hist())).toMatchObject({ admit: false, cls: 'review-fail' });
    expect(reviewAdmission(pr45320({ now: NEW_NOW, files: ['docs/a.md'], reviews: [{ ...failUnknown, security: 1 }] }), hist())).toMatchObject({ admit: true, nonBlockingFailure: true });
    const text = readFileSync(LAND_REVIEW_HOLD_POLICY_FILE, 'utf8');
    expect(() => parseReviewHoldPolicy(text.replace('    suffixes: [.md]', '    suffixes: []'))).toThrow(/docs_only_exempt/);
  });
});

describe('OP-AUTO-WAIVER-EXPIRE ⊕ CROWN-ABSENCE-DELEGATION-1215: the direct-land waiver node (real node command · stub op-waiver.sh)', () => {
  const node = (readGraphFile(join(REPO, 'graphs/ops/direct-land.yaml')) as { nodes: Array<{ node_id: string; input: { run: string } }> })
    .nodes.find(n => n.node_id === 'waiver')!;
  // The runtime = this tree's src/graphs/node_modules ⊕ a stub bin/elanous.mjs whose `land review-gate` answers GATE_RC (0 admit · 3 refuse)
  // — or, with GATE_FIXTURE, the REAL admission (reviewAdmission ⊕ the policy file the node reads ⊕ the wall clock) over a #45320-shaped PR
  // carrying that fixture's reviews (`none` · `core-fail` = a same-head non-security core FAIL), printed and exited like the real door.
  // The stub op-waiver.sh echoes its argv and the approvedBy the node handed it (OP_WAIVER_APPROVED_BY).
  const run = (policyFile: string, gateRc = 0, fixture?: 'none' | 'core-fail') => {
    const seat = mkdtempSync(join(tmpdir(), 'oaw-seat-'));
    const rt = mkdtempSync(join(tmpdir(), 'oaw-rt-'));
    try {
      mkdirSync(join(seat, 'OP/tools'), { recursive: true });
      const stub = join(seat, 'OP/tools/op-waiver.sh');
      writeFileSync(stub, '#!/bin/zsh\nprint -r -- "STUB $* AB=${OP_WAIVER_APPROVED_BY:-unset}"\nexit 0\n'); chmodSync(stub, 0o755);
      for (const d of ['src', 'graphs', 'node_modules', 'package.json']) symlinkSync(join(REPO, d), join(rt, d));
      mkdirSync(join(rt, 'bin'));
      writeFileSync(join(rt, 'bin/elanous.mjs'), [
        "import { loadReviewHoldPolicy, reviewAdmission } from '../src/land-graph/review-hold.ts';",
        "const [a, b, pr] = process.argv.slice(2); const rc = Number(process.env.GATE_RC ?? 0); const fx = process.env.GATE_FIXTURE;",
        "if (a !== 'land' || b !== 'review-gate') process.exit(9);",
        "if (fx) {",
        `  const H = '${H}';`,
        "  const reviews = fx === 'core-fail' ? [{ head: H, verdict: 'fail', reviewer: 'terra', at: new Date(Date.now() - 60000).toISOString(), security: 0, must: 1,",
        "    proof: { findings: [{ text: 'core defect', class: 'core' }] } }] : [];",
        "  const g = reviewAdmission({ pr: Number(pr), head: H, title: 'desktop', labels: [], files: ['apps/desktop/src/first-run-hub-code-feedback.ts'], landHold: null,",
        "    pregateSecurity: { status: 'LIGHT_PASS_NOT_FULL_GATE', candidates: 0 }, postLand: true, reviews, waivers: [],",
        "    carries: () => ({ same: false, unmeasured: false, reason: 'scene' }) }, loadReviewHoldPolicy());",
        "  console.log(`REVIEW-GATE #${pr}@283e4823edc9 ${g.admit ? 'ADMIT' : 'REFUSE ' + g.cls} · ${g.why}`);",
        "  process.exit(g.admit ? 0 : 3);",
        "}",
        "console.log(`REVIEW-GATE #${pr}@283e4823edc9 ${rc === 0 ? 'ADMIT · review pass by terra on this head' : 'REFUSE review-required · no clearing review on this PR-own diff'}`);",
        'process.exit(rc);'].join('\n'));
      const env: Record<string, string | undefined> = {
        ...process.env, OPS_RUNTIME: rt, OPS_SEAT_STATE: seat, OPS_IN_PR: '45320', OPS_IN_HEAD: H, OPS_IN_REASON: 'scene', OPS_IN_EXTRA: '',
        ELANOUS_LAND_REVIEW_HOLD_POLICY: policyFile, GATE_RC: String(gateRc), ...(fixture ? { GATE_FIXTURE: fixture } : {}) };
      delete env.OP_WAIVER_APPROVED_BY;
      if (!fixture) delete env.GATE_FIXTURE;
      const r = spawnSync('/bin/bash', ['-c', node.input.run], { cwd: REPO, encoding: 'utf8', env });
      return { rc: r.status, out: r.stdout };
    } finally { rmSync(seat, { recursive: true, force: true }); rmSync(rt, { recursive: true, force: true }); }
  };
  // A copy of the shipped policy with the absence row replaced (the delegation registry path made absolute for the temp dir).
  const withPolicy = <T>(row: DelegationWindow | null, body: (p: string) => T): T => {
    const dir = mkdtempSync(join(tmpdir(), 'oaw-pol-'));
    try {
      const p = join(dir, 'land-review-hold.yaml');
      const text = readFileSync(LAND_REVIEW_HOLD_POLICY_FILE, 'utf8')
        .replace('delegation_policy: graphs/policies/review-waiver-delegation.yaml', `delegation_policy: ${join(REPO, 'graphs/policies/review-waiver-delegation.yaml')}`);
      writeFileSync(p, row ? withRow(text, row) : 'not: [a policy');
      return body(p);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  };
  const PAST: DelegationWindow = { id: 'crown-0101-0000-absence', grantedAt: '2000-01-01T00:00:00+09:00', expiresAt: '2000-01-02T00:00:00+09:00' };
  const FOREVER: DelegationWindow = { id: 'crown-0102-0000-absence', grantedAt: '2000-01-01T00:00:00+09:00', expiresAt: '2999-01-01T00:00:00+09:00' };
  const FUTURE: DelegationWindow = { id: 'crown-0103-0000-absence', grantedAt: '2999-01-01T00:00:00+09:00', expiresAt: '2999-01-15T00:00:00+09:00' };

  test('expired · the admission door admits (a clearing review) → op-waiver.sh runs --dry-run: the checks run, no waiver is written', () => {
    const r = withPolicy(PAST, p => run(p, 0));
    expect(r.rc).toBe(0);
    expect(r.out).toContain(`EXPIRED ${PAST.id}`);
    expect(r.out).toMatch(/STUB 45320 \S+ scene\s+--dry-run/);
  });

  test('expired · no clearing review (a direct OP / CROWN run of the graph too) → REFUSE review-gate · STOP 5 before the merge · op-waiver.sh never runs', () => {
    withPolicy(PAST, p => {
      const r = run(p, 3);
      expect(r.rc).toBe(5);
      expect(r.out).toContain('REFUSE review-gate');
      expect(r.out).toContain('STOP waiver rc=7');
      expect(r.out).not.toContain('STUB');
      expect(run(p, 1)).toMatchObject({ rc: 5 }); // unreadable door → fail closed
    });
  });

  test('not yet in force (before granted_at) → the same path as expired: the door decides, nothing is stamped', () => {
    withPolicy(FUTURE, p => {
      const r = run(p, 0);
      expect(r.rc).toBe(0);
      expect(r.out).toContain(`NOT-YET ${FUTURE.id}`);
      expect(r.out).toMatch(/--dry-run/);
      expect(run(p, 3)).toMatchObject({ rc: 5 });
    });
  });

  test('in force → the stamping call, approvedBy named by the policy row (not the 11-03 default) · unreadable policy → STOP 5', () => {
    const r = withPolicy(FOREVER, p => run(p));
    expect(r.rc).toBe(0);
    expect(r.out).toContain(`ACTIVE ${FOREVER.id}`);
    expect(r.out).toContain(`APPROVED_BY OP(${CROWN} ${FOREVER.id} 부재 위임)`);
    expect(r.out).toContain(`AB=OP(${CROWN} ${FOREVER.id} 부재 위임)`);
    expect(r.out).not.toContain('--dry-run');
    expect(r.out).not.toContain('11-03');
    expect(withPolicy(null, p => run(p))).toMatchObject({ rc: 5 });
  });

  // Review #46607 r1 (오후 목자): in force the node used to skip the door — op-waiver.sh collects only security FAILs, so it stamped an OP
  // waiver (no time bound) over a same-head NON-security core FAIL and the direct-land path covered it. The door now runs first, in force too.
  test('in force · a same-head non-security core FAIL → the real admission refuses (review-fail) → STOP 5 · op-waiver.sh never runs (no OP waiver over a core FAIL)', () => {
    const r = withPolicy(FOREVER, p => run(p, 0, 'core-fail'));
    expect(r.out).toContain(`ACTIVE ${FOREVER.id}`);
    expect(r.out).toContain('REFUSE review-fail');
    expect(r.out).toContain('REFUSE review-gate');
    expect(r.out).toContain('STOP waiver rc=7');
    expect(r.out).not.toContain('STUB');
    expect(r.rc).toBe(5);
  });

  test('in force · no review yet → the real admission reads not-required (rc 0) → the stamping call under this grant (the window frees only the wait)', () => {
    const r = withPolicy(FOREVER, p => run(p, 3, 'none'));
    expect(r.out).toContain('ADMIT · review not required');
    expect(r.out).toContain(`AB=OP(${CROWN} ${FOREVER.id} 부재 위임)`);
    expect(r.out).not.toContain('--dry-run');
    expect(r.rc).toBe(0);
    // the same PR after the window closed: the real admission refuses (review-required) → STOP 5 before anything is stamped
    const closed = withPolicy(PAST, p => run(p, 0, 'none'));
    expect(closed.out).toContain('REFUSE review-required');
    expect(closed.out).not.toContain('STUB');
    expect(closed.rc).toBe(5);
  });

  test('the shipped policy runs through the node and names its own grant (ACTIVE stamps under it · EXPIRED / NOT-YET dry-run)', () => {
    const r = run(LAND_REVIEW_HOLD_POLICY_FILE, 0);
    expect(r.rc).toBe(0);
    expect(r.out).toContain(live().id);
    if (r.out.includes(`ACTIVE ${live().id}`)) expect(r.out).toContain(`AB=${absenceApprovedBy(live())}`);
    else expect(r.out).toMatch(/--dry-run/);
  });
});
