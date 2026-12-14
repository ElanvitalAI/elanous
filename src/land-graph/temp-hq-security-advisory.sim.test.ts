// TEMP-HQ-SECURITY-ADVISORY — synthetic test-universe scene (E4) over the real tickLand:
//   ① temp HQ on  → a security-4 PR with no review lands · its landed row carries the skip line · next tick queues a post-land
//                   security review of the landed head (scope security-4).
//   ①′ (SECURITY-REVIEW-POST-LAND-ALIGN) outside the twice-daily window nothing is requested; inside it the check score
//      queues the review and writes ONE FU (owner TC · author kept).
//   ② the review finds a security-4 defect → still one FU with OP in cc · the row closes.
//   ③ (SECURITY-PRE-LAND-GATE-REMOVE · 대표 12-13 08:0x) the HQ is back on an office host → the legacy advisory falls back to the
//      standing post-land rule: a new security-4 PR still lands (only an explicit `mode: blocking` brings the wait back).
import { expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readLedger, tickLand, type LandDeps, type PrInfo, type TerraReview } from './land-graph.js';
import { readSecurityFuQueue } from './post-land-security-fu.js';
import { parseSecurityReviewPolicy, securityReviewState } from './security-review-policy.js';

const LINE = 'security-review: skipped (temp-HQ policy)';
const POLICY = parseSecurityReviewPolicy([
  'version: 1', 'mode: advisory', 'while: hq-temporary', 'until: 2026-12-17T00:00:00+09:00',
  `receipt_line: "${LINE}"`, 'post_land_review:', '  scope: security-4', '  readback_max_h: 48', '  cc: OP',
].join('\n'));

test('temp HQ: security-4 PR lands → post-land review queued → finding → security FU · HQ back → still lands (post-land standing)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'temp-hq-secrev-'));
  const org = join(root, 'federation.yaml');
  writeFileSync(org, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
  const head = 'c'.repeat(40);
  const sec: PrInfo = { number: 42234, head, base: 'main', draft: false, state: 'OPEN', title: 'onboarding sign-in', author: 'HAND-09', files: ['src/oauth/codex.ts'] };
  let merged = false;
  let hqTemporary: boolean | null = true;
  let review: TerraReview | null = null;
  const queued: Array<{ pr: number; head: string; scope: string }> = [];
  const posts: Array<{ to: string; body: string }> = [];
  let open: PrInfo[] = [sec];
  let clock = Date.parse('2026-12-03T12:00:00Z');
  const d: LandDeps = {
    now: () => new Date(clock), stateRoot: root, mode: 'live', slots: 2, org: { path: org },
    listPrs: async () => open,
    prNow: async n => { const p = [sec, ...open].find(x => x.number === n)!; return merged && p.number === sec.number ? { ...p, state: 'MERGED' } : p; },
    receipt: (n, h) => ({ dir: `/r/${n}-${h.slice(0, 12)}-hostx`, head: h, host: 'hostx', focused: ['src/oauth/codex.test.ts'], rawDir: '/raw' }),
    olderReceiptHead: () => null, focused: () => ({ pass: 12, fail: 0 }), security: () => [],
    terra: () => review,
    securityReview: now => securityReviewState(POLICY, { now, hqTemporary }),
    postLandPolicy: { ...POLICY.postLand, receiptLine: POLICY.receiptLine },
    postLandReview: (pr, h, scope) => { queued.push({ pr, head: h, scope }); return `rv-${pr}`; },
    land: async () => { merged = true; return { rc: 0, text: '' }; },
    post: (to, body) => { posts.push({ to, body }); }, record: () => {},
  };

  // ① lands without a review, the receipt line is on the landed row
  const t1 = await tickLand(d);
  expect(t1.landed).toEqual([42234]);
  const landedRow = readLedger(root).find(r => r.pr === 42234 && r.event === 'landed');
  expect(landedRow?.why).toContain('security-review: skipped (temp-HQ policy)');

  // SECURITY-REVIEW-POST-LAND-ALIGN: 21:01 KST is outside the twice-daily window → checked only (0 review requests · 0 FU)
  open = []; clock += 60_000;
  await tickLand(d);
  expect([queued, readSecurityFuQueue(root)]).toEqual([[], []]);
  // the 02:00 KST window opens → the check (auth path · score 1) queues the security review once and writes ONE FU (owner TC)
  clock = Date.parse('2026-12-03T17:05:00Z');
  await tickLand(d);
  await tickLand(d);
  expect(queued).toEqual([{ pr: 42234, head, scope: 'security-4' }]);
  expect(readLedger(root).filter(r => r.event === 'post-land-review').map(r => r.why)).toEqual(['queued rv-42234 · scope security-4 · check score 1']);
  expect(readSecurityFuQueue(root)).toEqual([expect.objectContaining({ pr: 42234, head, score: 1, owner: 'TC', author: 'HAND-09', cc: 'OP', source: 'check' })]);

  // ② the review finds a real security-4 finding → still ONE FU · the row closes
  review = { verdict: 'fail', securityFindings: ['secret-leak:token in log'] };
  await tickLand(d);
  await tickLand(d);
  expect(posts.filter(p => p.body.includes('[land-graph · post-land security] #42234'))).toEqual([]);
  expect(readSecurityFuQueue(root)).toHaveLength(1);
  expect(readLedger(root).filter(r => r.event === 'post-land-reviewed').map(r => r.why)).toEqual(['security-fu score 1']);

  // ③ the HQ is back on an office host → no pre-land security wait (post-land standing)
  hqTemporary = false;
  const next: PrInfo = { ...sec, number: 42300, head: 'd'.repeat(40), author: 'TC' };
  open = [next]; review = null;
  const t3 = await tickLand(d);
  expect(t3.landed).toEqual([42300]);
});
