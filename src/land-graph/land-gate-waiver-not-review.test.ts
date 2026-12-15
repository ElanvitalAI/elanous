// LAND-GATE-WAIVER-NOT-REVIEW-WAIVER (0.4.17 P0 · owner OP · 12-16) — the landing door's gate stamp (review-results/opwaiver-<PR>-<head12>.json,
// the real 12-16 #46741 shape) is never a review: the admission and `pr land` never read it as one (pinned), the round cap and the r1 /
// inter-round readers skip it (the two leaks this cell closes), and a CROWN / OP waiver row answers only the FAILs before it (C2).
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { greenIntakeReviewOverCap, greenIntakeRoundCapRelease, reviewClearedHeads } from '../agent-substrate/self-review-cli.js';
import { REVIEW_CAP_R5_LIMIT } from '../agent-substrate/review-cap-policy.js';
import { verifyAllSameHeadReviews } from '../cli/pr-land-overlap-evidence.js';
import { readSavedRounds } from '../kit/review-loop/inter-round.js';
import { isLandGateWaiver, landGateWaiverFile } from '../kit/review-loop/land-gate-waiver.js';
import { readPrReviewRows } from '../kit/review-loop/r1-eval.js';
import {
  createLiveReviewHold, createReviewIndex, parseReviewHoldPolicy, readReviewWaivers, reviewAdmission, reviewFailKey, reviewFailKeys, writeReviewWaiver,
  type ReviewHoldFacts,
} from './review-hold.js';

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
  delegated_actor_prefix: 'DELEGATION:'
held:
  labels: ['hold:review']
  title_markers: ['[hold:review]']
`);

const PR = 46741;
const H = '51e48979e05a763e7f37e176868e644a7c81036a';
const NONE: ReviewHoldFacts['carries'] = () => ({ same: false, unmeasured: false, reason: 'PR-own diff changed' });
const base = (over: Partial<ReviewHoldFacts> = {}): ReviewHoldFacts => ({
  pr: PR, head: H, title: 'feat(authz): member session contract', labels: [], files: ['src/tui/member-session-contract.ts'], landHold: null,
  pregateSecurity: { status: 'REVIEW_REQUIRED', candidates: 3 }, reviews: [], waivers: [], carries: NONE, ...over,
});
const fail = (at: string) => ({ head: H, verdict: 'fail', reviewer: 'gpt-6.1-terra', at, must: 3 });
const row = (by: string, at: string) => ({ pr: PR, head: H, by, reason: 'over-strict', at });

/** The gate stamp exactly as op-waiver.sh (plain mode · train extra «{}») wrote it for #46741 on 12-16 01:25:42 KST. */
const gateStamp = (pr: number, head: string, extra: Record<string, unknown> = {}) => `${JSON.stringify({ pr, headCommit: head, reviewed: true, verdict: 'pass', mustFix: [],
  reviewer: 'OP-waiver', waiver: { by: 'OP', approvedBy: 'OP(11-03 02:0x absence delegation)', range: 'exact head', mode: 'plain',
    reason: 'land-train (12-04 05:57 bundled landing) — combined ratchet+tsc+isolation passed on main f8c064e06fa1 ⊕ train fb308fb1a152 · GREEN 46741-51e48979e05a', adjudicates: 'none' },
  ...extra })}\n`;

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
function universe(): { root: string; dir: string } {
  const root = mkdtempSync(join(tmpdir(), 'land-gate-waiver-'));
  roots.push(root);
  const dir = join(root, 'review-results');
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(root, 'land-graph'), { recursive: true });
  return { root, dir };
}
/** The r1 FAIL as the review door saved it (classified · 3 open core musts). */
const CORES = ['`src/tui/member-session-contract.ts` reads a session file with no owner check', '`a.ts` b', '`c.ts` d'];
function r1Fail(dir: string, pr: number, head: string, at: string) {
  writeFileSync(join(dir, `pr-${pr}-${head.slice(0, 12)}.json`), `${JSON.stringify({ pr: String(pr), headCommit: head, currentHeadCommit: head, reviewed: true,
    verdict: 'fail', model: 'gpt-6.1-terra', reviewer: 'terra', securityFindings: [], mustFix: CORES, shouldFix: [], at,
    findings: CORES.map(text => ({ text, class: 'core' })) })}\n`);
}

describe('the gate stamp is never a review (C1)', () => {
  test('the predicate knows the stamp by name and by record · the door writes the name op-waiver.sh writes', () => {
    expect(landGateWaiverFile(PR, H.toUpperCase())).toBe('opwaiver-46741-51e48979e05a.json');
    expect(isLandGateWaiver('opwaiver-46741-51e48979e05a.json')).toBe(true);
    expect(isLandGateWaiver('x-46741-51e48979e05a.json', JSON.parse(gateStamp(PR, H)))).toBe(true);
    expect(isLandGateWaiver('pr-46741-51e48979e05a.json', { reviewer: 'terra', verdict: 'pass' })).toBe(false);
  });

  test('the admission index reads no stamp: a stamp alone is no review · a stamp after the r1 FAIL does not clear it', () => {
    const { root, dir } = universe();
    writeFileSync(join(dir, landGateWaiverFile(PR, H)), gateStamp(PR, H));
    expect(createReviewIndex(root, () => true)(PR)).toEqual([]);
    r1Fail(dir, PR, H, '2026-12-15T16:17:22.885Z');
    const reviews = createReviewIndex(root, () => true)(PR);
    expect(reviews.map(r => r.verdict)).toEqual(['fail']);
    expect(readReviewWaivers(root, POLICY, PR)).toEqual([]);
  });

  test('pr land refuses the stamp (no exact-head test run) and never lets it cover a FAIL of its head', () => {
    const { dir } = universe();
    const io = { pr: PR, expectedHead: H, reviewResultsDir: dir, readFile: (p: string) => readFileSync(p, 'utf8'), listDir: (d: string) => readdirSync(d) };
    writeFileSync(join(dir, landGateWaiverFile(PR, H)), gateStamp(PR, H));
    expect(verifyAllSameHeadReviews(io)).toEqual({ ok: false, reason: 'review-op-waiver-head-test-missing' });
    r1Fail(dir, PR, H, '2026-12-15T16:30:00.000Z');
    expect(verifyAllSameHeadReviews(io).ok).toBe(false);
  });

  test('leak (a) closed: the stamp is no cleared head — it no longer releases the green intake round cap', () => {
    const { root, dir } = universe();
    const sha = (n: number) => n.toString(16).padStart(12, '0') + 'b'.repeat(28);
    for (let i = 1; i <= REVIEW_CAP_R5_LIMIT + 1; i += 1) {
      writeFileSync(join(dir, `pr-${PR}-${sha(i).slice(0, 12)}.json`), JSON.stringify({ pr: String(PR), reviewed: true, verdict: 'fail', headCommit: sha(i), reviewedAt: i, mustFix: ['`a.ts` defect'] }));
    }
    const head = sha(REVIEW_CAP_R5_LIMIT + 1);
    writeFileSync(join(dir, landGateWaiverFile(PR, head)), gateStamp(PR, head));
    expect(reviewClearedHeads(PR, root).has(head)).toBe(false);
    expect(greenIntakeRoundCapRelease(PR, head, root)).toBeNull();
    expect(greenIntakeReviewOverCap(PR, head, root)).toBe(true);
  });

  test('leak (b) closed: the r1 and inter-round readers never take the stamp for a round — not even one carrying a later `at`', () => {
    const { root, dir } = universe();
    r1Fail(dir, PR, H, '2026-12-15T16:17:22.885Z');
    const later = '2026-12-15T16:25:42.000Z';
    const H2 = 'f'.repeat(40);
    writeFileSync(join(dir, landGateWaiverFile(PR, H)), gateStamp(PR, H, { at: later }));
    writeFileSync(join(dir, landGateWaiverFile(PR, H2)), gateStamp(PR, H2, { at: later }));
    const rows = readPrReviewRows(PR, root);
    expect(rows.map(r => r.file)).toEqual([`pr-${PR}-${H.slice(0, 12)}.json`]);
    expect(rows[0]!.row.verdict).toBe('fail');
    const saved = readSavedRounds(PR, root);
    expect(saved.rounds.map(r => [r.head, r.verdict])).toEqual([[H, 'fail']]);
  });
});

describe('a review waiver row answers only the FAILs before it (C2)', () => {
  test('CROWN / OP signed after the FAIL → admitted · signed before a later FAIL → held again', () => {
    for (const by of ['CROWN', 'OP']) {
      expect(reviewAdmission(base({ reviews: [fail('2026-12-15T16:17:00Z')], waivers: [row(by, '2026-12-15T16:20:00Z')] }), POLICY)).toMatchObject({ admit: true, via: 'waiver' });
      expect(reviewAdmission(base({ reviews: [fail('2026-12-15T16:17:00Z'), fail('2026-12-15T16:30:00Z')], waivers: [row(by, '2026-12-15T16:20:00Z')] }), POLICY))
        .toMatchObject({ admit: false, cls: 'review-fail' });
    }
  });

  test('a tie or an unreadable FAIL time the row does not name voids it · with no FAIL the row still admits a head waiting for a first review', () => {
    expect(reviewAdmission(base({ reviews: [fail('2026-12-15T16:20:00Z')], waivers: [row('CROWN', '2026-12-15T16:20:00Z')] }), POLICY)).toMatchObject({ admit: false, cls: 'review-fail' });
    expect(reviewAdmission(base({ reviews: [fail('t')], waivers: [row('CROWN', '2026-12-15T16:20:00Z')] }), POLICY)).toMatchObject({ admit: false, cls: 'review-fail' });
    expect(reviewAdmission(base({ waivers: [row('OP', '2026-12-15T16:20:00Z')] }), POLICY)).toMatchObject({ admit: true, via: 'waiver' });
  });

  test('r1 must: the FAIL kept on file (unreadable time) → a new signature naming it (answers) → admitted · a different FAIL after it → held', () => {
    const kept = { ...fail(''), proof: { findings: CORES.map(text => ({ text, class: 'core' as const })) } };
    const signed = { ...row('CROWN', '2026-12-15T16:40:00Z'), answers: reviewFailKeys(PR, [kept], ['fail'], [H]) };
    expect(reviewAdmission(base({ reviews: [kept], waivers: [row('CROWN', '2026-12-15T16:40:00Z')] }), POLICY)).toMatchObject({ admit: false, cls: 'review-fail' });
    expect(reviewAdmission(base({ reviews: [kept], waivers: [signed] }), POLICY)).toMatchObject({ admit: true, via: 'waiver' });
    const other = { ...fail('2026-12-15T16:50:00Z'), must: 1, proof: { findings: [{ text: '`b.ts` a new core', class: 'core' as const }] } };
    expect(reviewAdmission(base({ reviews: [kept, other], waivers: [signed] }), POLICY)).toMatchObject({ admit: false, cls: 'review-fail' });
  });

  test('r1 should ②: the same FAIL saved again after the signature (or as a scoped copy) stays answered by a row that names it · a legacy row (time only) is voided', () => {
    const r1 = { ...fail('2026-12-15T16:17:00Z'), proof: { findings: CORES.map(text => ({ text, class: 'core' as const })) } };
    const resaved = { ...r1, at: '2026-12-15T16:45:00Z', proof: { findings: [...CORES].reverse().map(text => ({ text: `${text}  `, class: 'core' as const })) } };
    const signed = { ...row('CROWN', '2026-12-15T16:20:00Z'), answers: reviewFailKeys(PR, [r1], ['fail'], [H]) };
    expect(reviewFailKey(PR, resaved)).toBe(reviewFailKey(PR, r1));
    expect(reviewAdmission(base({ reviews: [r1, resaved], waivers: [signed] }), POLICY)).toMatchObject({ admit: true, via: 'waiver' });
    expect(reviewAdmission(base({ reviews: [r1, resaved], waivers: [row('CROWN', '2026-12-15T16:20:00Z')] }), POLICY)).toMatchObject({ admit: false, cls: 'review-fail' });
  });

  test('r2: the answered keys are bound to (PR, head) — the same finding recurring on a main-merged head after the signature asks again', () => {
    const H0 = '3b09f64835d04cd98dfe6aebd284888f0b06f2d5';
    const proof = { findings: CORES.map(text => ({ text, class: 'core' as const })) };
    const onH0 = { ...fail('2026-12-15T16:17:00Z'), head: H0, proof };
    const recurred = { ...fail('2026-12-15T16:50:00Z'), proof };
    expect(reviewFailKey(PR, recurred)).not.toBe(reviewFailKey(PR, onH0));
    expect(reviewFailKey(PR + 1, onH0)).not.toBe(reviewFailKey(PR, onH0));
    const sameDiff: ReviewHoldFacts['carries'] = (_k, h) => (h === H0 ? { same: true, via: 'patch-id', patchId: 'p'.repeat(40) } : { same: false, unmeasured: false, reason: 'changed' });
    const signed = { ...row('CROWN', '2026-12-15T16:20:00Z'), head: H0, answers: reviewFailKeys(PR, [onH0], ['fail'], [H0]) };
    expect(reviewAdmission(base({ reviews: [onH0], waivers: [signed], carries: sameDiff }), POLICY)).toMatchObject({ admit: true, via: 'waiver' });
    expect(reviewAdmission(base({ reviews: [onH0, recurred], waivers: [signed], carries: sameDiff }), POLICY)).toMatchObject({ admit: false, cls: 'review-fail' });
    // the signer writes only the FAILs of the heads it signs for
    expect(reviewFailKeys(PR, [onH0, recurred], ['fail'], [H0])).toEqual([reviewFailKey(PR, onH0)]);
  });

  test('the waiver ledger keeps the answers a signer wrote', () => {
    const { root } = universe();
    writeReviewWaiver(root, POLICY, { pr: PR, head: H, by: 'CROWN', via: 'telegram', reason: 'signed', answers: ['rf1:abc'] }, new Date('2026-12-15T16:20:00Z'));
    expect(readReviewWaivers(root, POLICY, PR)).toMatchObject([{ by: 'CROWN', answers: ['rf1:abc'] }]);
  });

  test('no agent or script signs one: a seat, the land train or the stamp reviewer is refused by the waiver ledger writer', () => {
    const { root } = universe();
    for (const by of ['HAND-11', 'land-train', 'OP-waiver', 'TRAIN-MANAGER']) {
      expect(() => writeReviewWaiver(root, POLICY, { pr: PR, head: H, by, reason: 'land-train bundled' })).toThrow(/not a waiver actor/);
    }
    expect(readReviewWaivers(root, POLICY, PR)).toEqual([]);
  });
});

describe('the refusal names the gate stamp beside the open must (E1)', () => {
  test('a review-fail names the stamp · an admit never asks for it · an unreadable stamp names nothing', () => {
    const asked: string[] = [];
    const gateWaiver = () => { asked.push('x'); return landGateWaiverFile(PR, H); };
    const held = reviewAdmission(base({ reviews: [fail('2026-12-15T16:17:00Z')], gateWaiver }), POLICY);
    expect(held).toMatchObject({ admit: false, cls: 'review-fail' });
    expect(held.why).toContain('review fail by gpt-6.1-terra');
    expect(held.why).toContain('gate waiver opwaiver-46741-51e48979e05a.json (bundled preflight only · not a review waiver)');
    asked.length = 0;
    expect(reviewAdmission(base({ reviews: [{ ...fail('2026-12-15T16:17:00Z'), verdict: 'pass' }], gateWaiver }), POLICY)).toMatchObject({ admit: true });
    expect(asked).toEqual([]);
    const thrown = reviewAdmission(base({ reviews: [fail('2026-12-15T16:17:00Z')], gateWaiver: () => { throw new Error('EACCES'); } }), POLICY);
    expect(thrown.admit === false && thrown.why).not.toContain('gate waiver');
  });

  test('the live hold reads the stamp from review-results and names it on the held head', () => {
    const { root, dir } = universe();
    r1Fail(dir, PR, H, '2026-12-15T16:17:22.885Z');
    writeFileSync(join(dir, landGateWaiverFile(PR, H)), gateStamp(PR, H));
    const hold = createLiveReviewHold({ stateRoot: root, configRoot: root, accept: () => true, policy: () => POLICY, postLand: () => false,
      carries: () => ({ same: false, unmeasured: false, reason: 'one head' }), nowIso: () => '2026-12-15T16:25:45.000Z' });
    const a = hold.admission({ number: PR, head: H, title: 'feat(authz)', labels: [], files: ['src/tui/member-session-contract.ts'] }, null, null);
    expect(a).toMatchObject({ admit: false, cls: 'review-fail' });
    expect(a.why).toContain(`gate waiver ${landGateWaiverFile(PR, H)}`);
  });
});
