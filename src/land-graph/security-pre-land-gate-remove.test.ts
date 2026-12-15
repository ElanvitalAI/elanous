// SECURITY-PRE-LAND-GATE-REMOVE (0.4.13 P0 · 대표 12-07 21:5x «보안 4종 리뷰 = 사전 관문 아님 · 전부 사후 · 임계 이상 = 보안 FU(revert 아님) ·
// 하루 2회 점수순» · 12-13 08:0x «사전 보안 결함 경로 없애라 · 근본 수리»). Every pre-land security reader reads the ONE switch
// (graphs/policies/security-review.yaml); post-land none of them waits, refuses, pages a human or asks the Crown before landing —
// except the delegation-scope policy files (pre_sign_paths). Expected values are independent literals.
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { simWorldScenarios } from '../ux-sim/sim-world/land/security-pre-land-gate-zero.js';
const [GATE_ZERO, UNKNOWN_FAIL] = simWorldScenarios;
import { createLiveReviewHold, createReviewIndex, loadReviewHoldPolicy, receiptSourceFp, reviewAdmission, SECURITY_BLOCK_MISSING, verifyReceiptSecurity, type RepairParkEntry } from './review-hold.js';
import { assessDeltaReview } from '../agent-substrate/self-review-cli.js';
import { parseSecurityReviewPolicy } from './security-review-policy.js';
import { decide, type Facts } from './land-graph.js';
import { judgeWaiver, loadReviewWaiverPolicy, sec4AlwaysCrown, type WaiverFacts } from './review-waiver.js';
import { loadSecurityReviewPolicy, liveSecurityReviewState } from './security-review-policy.js';
import { holdNeedsHuman } from './train/body.js';

const H = 'c'.repeat(40);
const NOW = new Date('2026-12-13T09:00:00+09:00');

describe('the switch is the standing post-land rule', () => {
  test('shipped security-review.yaml: post-land now and in 2099 (no time box)', () => {
    const p = loadSecurityReviewPolicy();
    expect(liveSecurityReviewState(NOW, p).advisory).toBe(true);
    expect(liveSecurityReviewState(new Date('2099-06-01T00:00:00Z'), p).advisory).toBe(true);
  });
});

describe('land graph scene · SECURITY-PRE-LAND-GATE-ZERO', () => {
  for (const seed of [1, 2, 3]) {
    test(`seed ${seed}: lands first · 0 pre-land security decisions · window → 1 review row · 1 FU row · 1 FU cell · no revert`, async () => {
      let x = seed * 9301 + 49297;
      const random = () => { x = (x * 9301 + 49297) % 233280; return x / 233280; };
      expect(await GATE_ZERO!.run({ random, seed } as never)).toEqual({ ok: true });
      x = seed * 9301 + 49297;
      expect(await UNKNOWN_FAIL!.run({ random, seed } as never)).toEqual({ ok: true });
    });
  }
});

describe('land train · a held security-4 car', () => {
  test('post-land: an ordinary hold (no human node) · blocking: the human node · a hub always · a transport hold never', () => {
    expect(holdNeedsHuman({ transport: false, hub: false, security: true, postLand: true })).toBe(false);
    expect(holdNeedsHuman({ transport: false, hub: false, security: true, postLand: false })).toBe(true);
    expect(holdNeedsHuman({ transport: false, hub: true, security: false, postLand: true })).toBe(true);
    expect(holdNeedsHuman({ transport: true, hub: true, security: true, postLand: false })).toBe(false);
  });
});

describe('receipt security block · information post-land', () => {
  const receiptDir = (withSecurity: boolean) => {
    const dir = mkdtempSync(join(tmpdir(), 'sec-pre-land-receipt-'));
    const receipt = JSON.stringify({ pr: 45900, head: H, host: 'hostx', status: 'LIGHT_PASS_NOT_FULL_GATE', ...(withSecurity ? { security: { status: 'REVIEW_REQUIRED', candidates: [] } } : {}) });
    writeFileSync(join(dir, 'receipt.json'), receipt);
    writeFileSync(join(dir, 'SUMMARY.json'), JSON.stringify({ head: H, status: 'LIGHT_PASS_NOT_FULL_GATE', host: 'hostx', receipt: '/r/receipt.json', receiptSha256: createHash('sha256').update(receipt).digest('hex'), pr: 45900 }));
    return dir;
  };
  test('a verified receipt without its security block: blocking → repair · post-land → verified (no security ask)', () => {
    const dir = receiptDir(false);
    try {
      expect(verifyReceiptSecurity(dir, 45900)).toEqual({ kind: 'repair', why: 'Original receipt lacks security information' });
      expect(verifyReceiptSecurity(dir, 45900, undefined, { securityOptional: true })).toEqual({ kind: 'local', head: H, security: { status: 'NOT_RECORDED', candidates: 0 } });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  test('a digest-recovered source without a security block keeps its raw (the land reads the verified source)', () => {
    const dir = receiptDir(false);
    try {
      const raw = JSON.stringify({ pr: 45900, head: H, host: 'hostx', status: 'LIGHT_PASS_NOT_FULL_GATE' });
      const hash = createHash('sha256').update(raw).digest('hex');
      writeFileSync(join(dir, 'SUMMARY.json'), JSON.stringify({ head: H, status: 'LIGHT_PASS_NOT_FULL_GATE', host: 'hostx', receipt: '/r/receipt.json', receiptSha256: hash, pr: 45900 }));
      rmSync(join(dir, 'receipt.json'));
      mkdirSync(join(dir, 'runs', hash), { recursive: true });
      writeFileSync(join(dir, 'runs', hash, 'receipt.json'), raw);
      expect(verifyReceiptSecurity(dir, 45900, undefined, { securityOptional: true })).toEqual({ kind: 'refetched', head: H, security: { status: 'NOT_RECORDED', candidates: 0 }, raw });
      expect(verifyReceiptSecurity(dir, 45900).kind).toBe('repair');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  test('the receipt integrity still binds post-land (a tampered receipt is a repair, not a security wait)', () => {
    const dir = receiptDir(true);
    try {
      writeFileSync(join(dir, 'receipt.json'), JSON.stringify({ pr: 45900, head: H, host: 'hostx', status: 'LIGHT_PASS_NOT_FULL_GATE', tampered: true }));
      mkdirSync(join(dir, 'runs'), { recursive: true });
      expect(verifyReceiptSecurity(dir, 45900, undefined, { securityOptional: true }).kind).toBe('repair');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('review-waiver judge · post-land', () => {
  const policy = loadReviewWaiverPolicy();
  const rule = policy.security4Rule!;
  const facts = (files: string[], o: Partial<WaiverFacts> = {}): WaiverFacts => ({
    pr: 45472, head: H, failHead: H, reviewed: 'same-head',
    pregate: { status: 'GREEN', head: H, carried: false },
    review: { securityFindings: [], mustFix: ['tick deadline does not bound a started admission'], reviewer: 'gpt-6.1-terra', failAt: '2026-12-13T08:00:00+09:00' },
    securityPathContact: false,
    rationale: { at: '2026-12-13T08:10:00+09:00', author: 'joosung80', text: '[review-over-strict]\n1. [over-strict] the run deadline bounds new work only' },
    sec4: { alwaysCrown: sec4AlwaysCrown(files, rule) }, ...o,
  });
  test('#45472 shape (waiver code + a sec4 auth path + a security finding): blocking → the Crown card · post-land → waived (security after landing)', () => {
    const files = ['src/land-graph/review-waiver.ts', 'src/oauth/refresh.ts'];
    const f = facts(files, { securityPathContact: true, review: { securityFindings: ['auth bypass'], mustFix: ['x'], reviewer: 'gpt-6.1-terra', failAt: '2026-12-13T08:00:00+09:00' } });
    expect(judgeWaiver(f, policy, NOW).kind).toBe('escalate');
    const j = judgeWaiver({ ...f, postLand: true }, policy, NOW);
    expect(j.kind).toBe('waive');
    expect(j.kind === 'waive' && j.why.includes('보안 사후')).toBe(true);
  });
  test('REVIEW-TRIAGE-AT-HAND-DOOR: post-land, always_crown_classes (auth · secret) are no pre-land gate — #46208 secrets/file-backend.ts lands', () => {
    for (const files of [['src/nexus/config/secrets/file-backend.ts'], ['src/oauth/refresh.ts'], ['src/hq/promote.ts', 'src/nexus/config/secrets/file-backend.ts']]) {
      expect(sec4AlwaysCrown(files, rule).some(h => h.startsWith('secret:') || h.startsWith('auth:'))).toBe(true);
      const f = facts(files, { securityPathContact: true });
      expect(judgeWaiver(f, policy, NOW).kind).toBe('escalate');
      const j = judgeWaiver({ ...f, postLand: true }, policy, NOW);
      expect(j.kind).toBe('waive');
      expect(j.kind === 'waive' && j.postLandSecurity).toBe(true);
    }
  });
  test('post-land: a delegation-scope policy file still asks the Crown BEFORE landing', () => {
    for (const file of ['graphs/policies/review-waiver-delegation.yaml', 'graphs/policies/land-review-hold.yaml', 'graphs/policies/security4-paths.yaml', 'graphs/policies/security-review.yaml']) {
      const j = judgeWaiver({ ...facts([file]), postLand: true }, policy, NOW);
      expect(j.kind).toBe('escalate');
    }
  });
  test('post-land: the waiver machinery code and graphs land (signed after landing in the daily digest)', () => {
    for (const file of ['src/land-graph/review-hold.ts', 'graphs/land/review-waiver.yaml']) {
      expect(judgeWaiver({ ...facts([file]), postLand: true }, policy, NOW).kind).toBe('waive');
    }
  });
});

describe('admission ⊕ decide · post-land handoff', () => {
  const hold = { ...loadReviewHoldPolicy(), absenceDelegation: null };
  const base = { pr: 45901, head: H, title: 't', labels: [] as string[], landHold: null, pregateSecurity: { status: 'LIGHT_PASS_NOT_FULL_GATE', candidates: 0 } as const,
    waivers: [], carries: () => ({ same: false, unmeasured: false, reason: 'n/a' }) };
  test('a classified (core/edge) review with security findings and a settled core: post-land admits and hands off · blocking holds', () => {
    const proof = { findings: [{ class: 'edge', text: 'naming' }] };
    const r = { head: H, verdict: 'fail', reviewer: 'terra', at: '2026-12-13T08:00:00Z', security: 2, must: 1, proof, settled: false } as never;
    const post = reviewAdmission({ ...base, files: ['src/x.ts'], postLand: true, reviews: [{ ...(r as object), settled: true } as never] } as never, hold);
    expect(post).toMatchObject({ admit: true, nonBlockingFailure: true });
    expect(post.why).toContain('· post-land ·');
    expect(reviewAdmission({ ...base, files: ['src/x.ts'], postLand: false, reviews: [r] } as never, hold)).toMatchObject({ admit: false, cls: 'review-fail' });
  });
  // REVIEW-UNKNOWN-COUNT-FAIL-CLOSED (OP 12-14 20시대 ② «지적 개수를 모르는 FAIL 은 admit 하지 말 것 · 같은 head 재판독 1회 → 그래도 모르면 위임
  // 판정 목록»): this was «an unknown-count FAIL lands with the receipt line». Shipped unknown_count_reread 0 (OP 안 A · no re-read loop
  // yet) → the first reading is refused into the delegation list; with the allowance pinned to 1 it waits one re-read, a second unknown
  // reading is refused, and a re-read with a counted security finding lands with the receipt line (security stays post-land).
  test('an unknown-count FAIL on a non-security-4 path: shipped → delegation list (refuse) · re-read 1: 1 reading → wait · 2 → refuse · a counted re-read lands', () => {
    const unknownFail = (at: string) => ({ head: H, verdict: 'fail', reviewer: 'terra', at, must: 1 });
    const reread1 = { ...hold, unknownCountReread: 1 };
    const rhOf = (reviews: object[], policy: typeof hold = reread1) => reviewAdmission({ ...base, files: ['src/x.ts'], postLand: true, reviews } as never, policy);
    const pr = { number: 45901, head: H, base: 'main', draft: false, state: 'OPEN' as const, title: 't', author: 'TC', files: ['src/x.ts'] };
    const org = join(mkdtempSync(join(tmpdir(), 'sec-pre-land-org-')), 'federation.yaml');
    writeFileSync(org, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
    const line = 'security-review: skipped (temp-HQ policy)';
    const decideWith = (rh: ReturnType<typeof rhOf>) => decide({ org: { path: org }, pr, receipt: { dir: '/r/45901-cccccccccccc-hostx', head: H, host: 'hostx', focused: ['src/x.test.ts'], rawDir: '/raw' },
      olderReceiptHead: null, focused: { pass: 3, fail: 0 }, hold: null, security: [], landedBefore: false, reviewHold: rh,
      securityReview: { advisory: true, why: 'security-review post-land (standing · CEO 12-07)', receiptLine: line } } satisfies Facts);
    expect(decideWith(rhOf([unknownFail('2026-12-13T08:00:00Z')], hold))).toMatchObject({ action: 'refuse', cls: 'review-must-fix' });
    const once = decideWith(rhOf([unknownFail('2026-12-13T08:00:00Z')]));
    expect(once).toMatchObject({ action: 'wait', cls: 'review-required' });
    expect(once.why).toContain('finding count unknown');
    expect(decideWith(rhOf([unknownFail('2026-12-13T08:00:00Z'), unknownFail('2026-12-13T08:30:00Z')]))).toMatchObject({ action: 'refuse', cls: 'review-must-fix' });
    const reread = decideWith(rhOf([unknownFail('2026-12-13T08:00:00Z'), { ...unknownFail('2026-12-13T08:30:00Z'), security: 1 }]));
    expect(reread.action).toBe('land');
    expect(reread.why).toContain(line);
    expect(reread.why).toContain('security-4 unknown:review-fail');
  });
});

describe('the real review ledger · a classified review stores security findings as core', () => {
  test('post-land: a security-only classified FAIL settles (admits) · an extra non-security core finding still holds the head', () => {
    const root = mkdtempSync(join(tmpdir(), 'sec-pre-land-ledger-'));
    try {
      mkdirSync(join(root, 'stage-ledger'), { recursive: true });
      const row = (pr: number, findings: Array<{ text: string; class: 'core' | 'edge' }>) => JSON.stringify({ phase: 'result', at: '2026-12-13T08:00:00Z',
        meta: { reviewed: true, verdict: 'fail', pr, head: H, reviewer: 'gpt-6.1-terra', model: 'gpt-6.1-terra', must: findings.filter(f => f.class === 'core').map(f => f.text),
          securityFindings: [{ text: 'session token written to the log in plaintext' }], findings, coreClear: true } });
      const sec = { text: 'session token written to the log in plaintext', class: 'core' as const };
      writeFileSync(join(root, 'stage-ledger', 'review.jsonl'), [
        row(46001, [sec, { text: 'rename the helper', class: 'edge' }]),
        row(46002, [sec, { text: 'the retry drops saved rows', class: 'core' }]),
      ].join('\n') + '\n');
      const index = createReviewIndex(root, () => true);
      const hold = { ...loadReviewHoldPolicy(), absenceDelegation: null };
      const adm = (pr: number) => reviewAdmission({ pr, head: H, title: 't', labels: [], files: ['src/x.ts'], landHold: null,
        pregateSecurity: { status: 'LIGHT_PASS_NOT_FULL_GATE', candidates: 0 }, postLand: true, reviews: index(pr), waivers: [],
        carries: () => ({ same: false, unmeasured: false, reason: 'n/a' }) } as never, hold);
      expect(adm(46001)).toMatchObject({ admit: true });
      expect(adm(46002)).toMatchObject({ admit: false, cls: 'review-fail' });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe('terra 45932 r1 core scenes', () => {
  test('SECURITY-PARK-TRANSITION: a blocking-era park for a missing security block is re-verified post-land (blocking keeps it)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sec-park-'));
    try {
      const receipt = JSON.stringify({ pr: 45903, head: H, host: 'hostx', status: 'LIGHT_PASS_NOT_FULL_GATE' });
      writeFileSync(join(dir, 'receipt.json'), receipt);
      writeFileSync(join(dir, 'SUMMARY.json'), JSON.stringify({ head: H, status: 'LIGHT_PASS_NOT_FULL_GATE', host: 'hostx', receipt: '/r/receipt.json', receiptSha256: createHash('sha256').update(receipt).digest('hex'), pr: 45903 }));
      const entry: RepairParkEntry = { head: H, why: SECURITY_BLOCK_MISSING, source: receiptSourceFp([dir]), attempts: 3, parkedAt: '2026-12-12T00:00:00Z' };
      const book = new Map<number, RepairParkEntry | null>([[45903, entry]]);
      const store = { get: (pr: number) => book.get(pr) ?? null, set: (pr: number, e: RepairParkEntry | null) => { book.set(pr, e); return true; } };
      const hold = (postLand: boolean) => createLiveReviewHold({ stateRoot: dir, configRoot: dir, accept: () => true,
        carries: () => ({ same: false, unmeasured: false, reason: 'n/a' }), repairPark: store, postLand: () => postLand,
        policy: () => ({ ...loadReviewHoldPolicy(), absenceDelegation: null }) });
      const pr = { number: 45903, head: H, title: 't', files: ['src/x.ts'] };
      expect(hold(false).admission(pr, dir, null)).toMatchObject({ admit: false, cls: 'receipt-security-repair' });
      expect(hold(true).admission(pr, dir, null)).toMatchObject({ admit: true });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  test('SECURITY-LEGACY-PROOF: a legacy review file splits its security findings out of the core like the ledger row', () => {
    const root = mkdtempSync(join(tmpdir(), 'sec-legacy-'));
    try {
      mkdirSync(join(root, 'review-results'), { recursive: true });
      const sec = 'session token written to the log in plaintext';
      writeFileSync(join(root, 'review-results', `pr-46010-${H}.json`), JSON.stringify({ reviewed: true, verdict: 'fail', headCommit: H, model: 'gpt-6.1-terra',
        mustFix: [sec], securityFindings: [{ text: sec }], findings: [{ text: sec, class: 'core' }, { text: 'rename', class: 'edge' }], coreClear: true, at: '2026-12-13T08:00:00Z' }));
      const rows = createReviewIndex(root, () => true)(46010);
      expect(rows.length).toBe(1);
      expect(rows[0]!.postLandProof?.findings?.map(f => f.text)).toEqual(['rename']);
      const hold = { ...loadReviewHoldPolicy(), absenceDelegation: null };
      expect(reviewAdmission({ pr: 46010, head: H, title: 't', labels: [], files: ['src/x.ts'], landHold: null,
        pregateSecurity: { status: 'LIGHT_PASS_NOT_FULL_GATE', candidates: 0 }, postLand: true, reviews: rows, waivers: [],
        carries: () => ({ same: false, unmeasured: false, reason: 'n/a' }) } as never, hold)).toMatchObject({ admit: true });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  test('SECURITY-DELTA-NONPARTIAL: without partial assessment post-land carries an unjudged security row alone · a non-security one still fails', () => {
    const sec = '`src/a.ts` writes the session token to the log in plaintext';
    const other = 'Issue in `src/foo.ts`';
    const prev = { mustFix: [sec, other], security: [true, false], partialAssessment: false } as unknown as Parameters<typeof assessDeltaReview>[1];
    const judgedOther = { requirements: ['DELTA-FINDING 2: FIXED'], mustFix: [] } as unknown as Parameters<typeof assessDeltaReview>[0];
    const judgedSec = { requirements: ['DELTA-FINDING 1: FIXED'], mustFix: [] } as unknown as Parameters<typeof assessDeltaReview>[0];
    expect(assessDeltaReview(judgedOther, prev, false, true)).toMatchObject({ valid: true });
    expect(assessDeltaReview(judgedOther, prev, false, false)).toMatchObject({ valid: false, reason: 'delta-assessment-incomplete' });
    expect(assessDeltaReview(judgedSec, prev, false, true)).toMatchObject({ valid: false, reason: 'delta-assessment-incomplete' });
    // an explicit --since-review base carries no security column: the inter-round classifier classes the row
    const bare = { mustFix: [sec, other], partialAssessment: false } as unknown as Parameters<typeof assessDeltaReview>[1];
    expect(assessDeltaReview(judgedOther, bare, false, true)).toMatchObject({ valid: true });
    expect(assessDeltaReview(judgedSec, bare, false, true)).toMatchObject({ valid: false, reason: 'delta-assessment-incomplete' });
  });
  test('MALFORMED-POST-LAND-POLICY: a non-finite readback (.inf) is malformed too → 48 h', () => {
    const p = parseSecurityReviewPolicy('version: 1\nmode: post-land\nreceipt_line: "x"\npost_land_review:\n  readback_max_h: .inf\n  cc: OP\n');
    expect([p.postLand.readbackMaxH, p.invalid]).toEqual([48, 'post_land_review readback_max_h missing — standing defaults']);
  });
  test('MALFORMED-POST-LAND-POLICY: post-land with no post_land_review keeps 48 h · cc OP and names itself', () => {
    const p = parseSecurityReviewPolicy('version: 1\nmode: post-land\nreceipt_line: "security-review: skipped (temp-HQ policy)"\n');
    expect([p.standing, p.postLand.readbackMaxH, p.postLand.cc, p.invalid]).toEqual([true, 48, 'OP', 'post_land_review readback_max_h·cc missing — standing defaults']);
  });
});
