// SECURITY-REVIEW-POST-LAND-ALIGN (0.4.10 P0 · 대표 12-07 21:5x «보안 리뷰는 사후 리뷰로 모두» · 22:0x «revert 없음 · 임계 이상 FU» ·
// 12-09 14:5x «하루 두 번 돌릴 때 외에는 평소에 체크만 해 두고 일반 리뷰만»). 12-09 land ledger: 24 of 28 `review-required` waits were
// «Security review required because the receipt has no candidate scan» on light receipts (security=REVIEW_REQUIRED).
// The scene drives the real tickLand ⊕ the real review admission ⊕ the SHIPPED graphs/policies/security-review.yaml and
// land-review-hold.yaml (general absence delegation isolated):
//   ① #A touches a security-4 auth path, its light receipt says REVIEW_REQUIRED with no candidate scan, no review on file
//      → lands in the first tick (no wait) · #B (no security-4 path) carries an unclassified review-results finding → lands too
//   ② outside the twice-daily window: 0 security review requests · 0 FU (평소 리뷰 호출에 보안 레인 0)
//   ③ the window opens: #A (check score 1 ≥ threshold) → exactly ONE FU (owner = fu_owner) ⊕ ONE security-only review request ·
//      #B (check score 0.5 < threshold) → closed, no FU, no review · a second tick in the same window adds nothing
// No shadow mode.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readLedger, tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import { inSecurityWindow, loadSecurityFuPolicy, readSecurityFuQueue } from '../../../land-graph/post-land-security-fu.js';
import { loadReviewHoldPolicy, reviewAdmission } from '../../../land-graph/review-hold.js';
import { liveSecurityReviewState, loadSecurityReviewPolicy } from '../../../land-graph/security-review-policy.js';
import type { SimWorldScenario } from '../types.js';

const hex = (r: () => number) => Array.from({ length: 40 }, () => Math.floor(r() * 16).toString(16)).join('');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SECURITY-POST-LAND-WINDOW-FU',
  title: 'A REVIEW_REQUIRED security-4 PR lands without waiting; only the twice-daily window turns checks into security FUs by score',
  async run({ random }) {
    const root = mkdtempSync(join(tmpdir(), 'sim-sec-post-land-'));
    try {
      const sec = loadSecurityReviewPolicy();
      const fu = loadSecurityFuPolicy();
      // Isolate security from the unrelated, time-limited general review requirement.
      const hold = { ...loadReviewHoldPolicy(), absenceDelegation: null };
      // a seeded evening minute (outside) and a seeded minute inside the first declared window (KST)
      const day = Date.parse('2026-12-09T00:00:00+09:00');
      const outside = day + (20 * 60 + Math.floor(random() * 60)) * 60_000;
      const [wh, wm] = fu.windowsKst[0]!.split(':').map(Number) as [number, number];
      const inside = day + 86_400_000 + (wh * 60 + wm + Math.floor(random() * Math.max(1, fu.windowMin - 5))) * 60_000;
      if (inSecurityWindow(new Date(outside), fu.windowsKst, fu.windowMin) || !inSecurityWindow(new Date(inside), fu.windowsKst, fu.windowMin)) {
        return { ok: false, reason: 'scene clock', diff: `outside ${new Date(outside).toISOString()} · inside ${new Date(inside).toISOString()} · windows ${fu.windowsKst.join(',')}` };
      }
      const a: PrInfo = { number: 46000 + Math.floor(random() * 900), head: hex(random), base: 'main', draft: false, state: 'OPEN', title: 'fix(oauth): refresh', author: 'HAND-SIM-A', files: ['src/oauth/refresh-sim.ts'] };
      const b: PrInfo = { number: a.number + 1, head: hex(random), base: 'main', draft: false, state: 'OPEN', title: 'fix(sim): naming', author: 'HAND-SIM-B', files: ['src/sim/naming-sim.ts'] };
      let clock = outside;
      const merged = new Set<number>();
      let open: PrInfo[] = [a, b];
      const requests: Array<{ pr: number; scope: string }> = [];
      const admissions: string[] = [];
      const d: LandDeps = {
        now: () => new Date(clock), stateRoot: root, mode: 'live', slots: 2,
        listPrs: async () => open,
        prNow: async n => { const p = [a, b].find(x => x.number === n) ?? null; return p && merged.has(n) ? { ...p, state: 'MERGED' } : p; },
        receipt: (n, h) => ({ dir: `/r/${n}-${h.slice(0, 12)}-simhost`, head: h, host: 'simhost', focused: ['src/sim/x.test.ts'], rawDir: '/raw' }),
        olderReceiptHead: () => null, focused: () => ({ pass: 7, fail: 0 }),
        security: n => (n === b.number ? ['class:style:naming nit'] : []),
        terra: () => null,
        // the real admission: light receipt REVIEW_REQUIRED · no candidate scan · post-land from the shipped switch
        reviewHold: pr => {
          const adm = reviewAdmission({
            pr: pr.number, head: pr.head, title: pr.title, labels: [], files: pr.files, landHold: null,
            pregateSecurity: { status: 'REVIEW_REQUIRED', candidates: 0, scanned: false },
            postLand: liveSecurityReviewState(new Date(clock), sec).advisory,
            reviews: [], waivers: [], carries: () => ({ same: false, unmeasured: false, reason: 'n/a' }), now: clock,
          }, hold);
          admissions.push(adm.admit ? `admit:${adm.via}` : `wait:${adm.cls}`);
          return adm;
        },
        securityReview: now => liveSecurityReviewState(now, sec),
        postLandPolicy: { ...sec.postLand, receiptLine: sec.receiptLine },
        postLandReview: (pr, _h, scope) => { requests.push({ pr, scope }); return `rv-${pr}`; },
        land: async pr => { merged.add(pr.number); return { rc: 0, text: '' }; },
        post: () => {}, record: () => {},
      };
      // ① both land in the first tick — no security wait, no security refusal
      const t1 = await tickLand(d);
      const landed1 = [...t1.landed].sort();
      const secDecisions = t1.decisions.filter(x => x.cls === 'review-required' || x.cls === 'security-finding').length;
      // ② outside the window: checks only
      open = []; clock += 60_000;
      await tickLand(d);
      const outsideRequests = requests.length; const outsideFu = readSecurityFuQueue(root).length;
      // ③ the window opens: one FU for #A (score ≥ threshold) · #B closed below · a re-tick adds nothing
      clock = inside;
      await tickLand(d);
      clock += 60_000;
      await tickLand(d);
      const fuRows = readSecurityFuQueue(root);
      const closedB = readLedger(root).filter(r => r.pr === b.number && r.event === 'post-land-reviewed').map(r => r.why ?? '');
      const got = {
        landed1, secDecisions, admissions: [...new Set(admissions)], outsideRequests, outsideFu,
        requests: requests.map(r => `${r.pr}:${r.scope}`),
        fu: fuRows.map(r => `${r.pr}:${r.score}:${r.owner}:${r.source ?? '-'}`), closedB,
      };
      const ok = landed1.join(',') === [a.number, b.number].sort().join(',') && secDecisions === 0
        && got.admissions.every(x => x === 'admit:not-required')
        && outsideRequests === 0 && outsideFu === 0
        && got.requests.join(',') === `${a.number}:security-4`
        && got.fu.join(',') === `${a.number}:1:TC:check`
        && closedB.length === 1 && closedB[0]!.startsWith('clear · check score 0.5 <');
      return ok ? { ok: true } : { ok: false, reason: 'post-land security window mismatch', diff: JSON.stringify(got) };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
