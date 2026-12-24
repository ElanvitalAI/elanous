// U1: three security-path PRs, through the real land tick and post-land scorer.
import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import { loadReviewHoldPolicy, reviewAdmission } from '../../../land-graph/review-hold.js';
import { liveSecurityReviewState, loadSecurityReviewPolicy } from '../../../land-graph/security-review-policy.js';
import { loadSecurityFuPolicy, readSecurityFuQueue } from '../../../land-graph/post-land-security-fu.js';

export async function measureSecurityScores(universeRoot: string): Promise<string | null> {
  const root = join(universeRoot, 'score-cases');
  const securityPolicy = loadSecurityReviewPolicy();
  const hold = { ...loadReviewHoldPolicy(), absenceDelegation: null };
  const fu = loadSecurityFuPolicy();
  const [hour, minute] = fu.windowsKst[0]!.split(':').map(Number);
  let clock = Date.parse('2026-12-20T20:00:00+09:00');
  const prs: PrInfo[] = [201, 202, 203].map((number, i) => ({ number, head: String(i + 1).repeat(40), base: 'main', draft: false, state: 'OPEN', title: 'synthetic security path', author: 'SIM', files: [number === 201 ? 'src/pty/case-201.ts' : `src/oauth/case-${number}.ts`] }));
  const merged = new Set<number>();
  let open = prs;
  const requests: number[] = [];
  const d: LandDeps = {
    now: () => new Date(clock), stateRoot: root, mode: 'live', slots: 3,
    listPrs: async () => open,
    prNow: async n => { const p = prs.find(x => x.number === n); return p && merged.has(n) ? { ...p, state: 'MERGED' } : p ?? null; },
    receipt: (n, head) => ({ dir: `/r/${n}-${head.slice(0, 12)}-sim`, head, host: 'sim', focused: ['x.test.ts'], rawDir: '/raw' }),
    olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }),
    security: () => [], terra: () => null,
    reviewHold: pr => reviewAdmission({ pr: pr.number, head: pr.head, title: pr.title, labels: [], files: pr.files, landHold: null,
      pregateSecurity: { status: 'REVIEW_REQUIRED', candidates: 0, scanned: false }, postLand: liveSecurityReviewState(new Date(clock), securityPolicy).advisory,
      reviews: pr.number === 203 ? [{ head: pr.head, verdict: 'fail', reviewer: 'sim', at: new Date(clock).toISOString(), must: 1, security: 0, proof: { findings: [{ text: 'real defect', class: 'core' }] }, settled: false }] : [],
      waivers: [], carries: () => ({ same: false, unmeasured: false, reason: 'changed' }), now: clock }, hold),
    securityReview: now => liveSecurityReviewState(now, securityPolicy),
    postLandPolicy: { ...securityPolicy.postLand, receiptLine: securityPolicy.receiptLine },
    postLandReview: pr => { requests.push(pr); return `rv-${pr}`; },
    land: async pr => { merged.add(pr.number); return { rc: 0, text: '' }; }, post: () => {}, record: () => {},
  };
  const initial = await tickLand(d);
  const landed = [...initial.landed].sort((a, b) => a - b);
  if (landed.join(',') !== '201,202') return `security PRs landed expected 201,202 and core defect blocked 203, observed ${JSON.stringify({ landed, decisions: initial.decisions })}`;
  open = [];
  clock = Date.parse('2026-12-21T00:00:00+09:00') + (hour! * 60 + minute!) * 60_000;
  await tickLand(d);
  const rows = readSecurityFuQueue(root);
  const low = rows.find(r => r.pr === 201);
  if (low?.score !== 0.8 || low.source !== 'check' || !requests.includes(201)) return `low score PR 201 expected 0.8, check FU and review, observed ${JSON.stringify({ low, requests })}`;
  const high = rows.find(r => r.pr === 202);
  if (high?.score !== 1 || high.source !== 'check' || !requests.includes(202) || rows.length !== 2 || requests.length !== 2) return `high score PR 202 expected 1, check FU and review, observed ${JSON.stringify({ rows, requests })}`;
  return null;
}
