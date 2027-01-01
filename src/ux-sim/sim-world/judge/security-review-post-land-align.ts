import { deepStrictEqual, ok } from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { appendLedger, decide, readLedger, tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { loadSecurityFuPolicy, readSecurityFuQueue, type SecurityFuRow } from '../../../land-graph/post-land-security-fu.js';
import { loadRepairCellPolicy } from '../../../land-graph/repair-cell.js';
import { loadReviewHoldPolicy, reviewAdmission, type ReviewRecord } from '../../../land-graph/review-hold.js';
import { liveSecurityReviewState, loadSecurityReviewPolicy, parseSecurityReviewPolicy } from '../../../land-graph/security-review-policy.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SECURITY-REVIEW-POST-LAND-ALIGN',
  title: 'Security review follows landing in two daily windows for qualifying scores',
  async run({ universeRoot, recorder, random }) {
    const policy = loadSecurityReviewPolicy();
    // The scene's day lies inside an absence delegation, and it states that window itself (a scene reads no wall-clock window).
    const hold = { ...loadReviewHoldPolicy(), absenceDelegation: { id: 'scene-window', grantedAt: '2026-12-15T00:00:00Z', expiresAt: '2026-12-31T00:00:00Z' } }; // not-policy: the scene's own window
    const score = loadSecurityFuPolicy();
    const day = Date.parse('2026-12-17T00:00:00+09:00');
    let minute = Math.floor(random() * 110);
    const now = () => new Date(day + minute * 60_000);
    const prs = [101, 102, 103, 104, 105].map((number): PrInfo => ({
      number, head: Array.from({ length: 40 }, () => Math.floor(random() * 16).toString(16)).join(''),
      base: 'main', draft: false, state: 'OPEN', title: 'Refresh session', author: 'HAND-SIM',
      files: [number === 102 ? 'src/oauth/refresh.ts' : 'src/list/page-' + number + '.ts'],
    }));
    const receipt = (n: number, head: string): Receipt => ({
      dir: join(universeRoot, String(n)), head, host: 'sim', focused: ['page.test.ts'], rawDir: universeRoot,
    });
    const fail = { head: prs[2]!.head, verdict: 'fail', reviewer: 'terra', must: 1, at: now().toISOString() };
    const admit = (pr: PrInfo, reviews: ReviewRecord[], postLand: boolean) => reviewAdmission({
      pr: pr.number, head: pr.head, title: pr.title, labels: [], files: pr.files, landHold: null,
      pregateSecurity: { status: 'REVIEW_REQUIRED', candidates: 0, scanned: false },
      postLand, reviews, waivers: [], now: now().getTime(),
      carries: () => ({ same: false, unmeasured: false, reason: 'new diff' }),
    }, hold);
    const merged = new Set<number>();
    const requests: string[] = [];
    const ids = new Set<string>();
    const writes: string[] = [];
    let open = prs.slice(0, 3);
    const deps: LandDeps = {
      stateRoot: universeRoot, mode: 'live', slots: 3, now, listPrs: async () => open,
      prNow: async n => {
        const pr = prs.find(p => p.number === n);
        return pr && merged.has(n) ? { ...pr, state: 'MERGED' } : pr ?? null;
      },
      receipt, olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }),
      security: n => n === 101 ? ['destroy:unsafe delete'] : n === 104 ? ['secret:logged credential'] : [],
      terra: () => null, securityReview: date => liveSecurityReviewState(date, policy),
      reviewHold: pr => admit(pr, pr.number === 103 ? [{ ...fail, security: 1 }] : [], liveSecurityReviewState(now(), policy).advisory),
      postLandPolicy: { ...policy.postLand, receiptLine: policy.receiptLine },
      postLandReview: (n, head, scope) => {
        requests.push([minute, n, scope, merged.has(n) && prs.some(p => p.number === n && p.head === head)].join('/'));
        return 'review-' + n;
      },
      postLandReadback: n => n === 105 ? { verdict: 'fail', securityFindings: ['secret:logged credential'] } : null,
      repairCell: {
        policy: () => loadRepairCellPolicy(), board: () => ({ version: '0.4.10', ids }),
        add: (_version, input) => {
          writes.push(minute + '/' + input.id);
          if (input.id === 'SECURITY-FU-101' && minute < 240) throw new Error('Board unavailable');
          ids.add(input.id);
        },
      },
      land: async pr => { merged.add(pr.number); return { rc: 0, text: '' }; },
      post: () => {}, record: () => {},
    };
    const tick = async (at: number) => {
      minute = at;
      await tickLand(deps);
      recorder.event('land.tick', { minute, requests: requests.length, fus: readSecurityFuQueue(universeRoot).length });
    };
    try {
      deepStrictEqual([score.windowsKst, score.windowMin, score.threshold], [['02:00', '14:00'], 120, 0.6]);
      const pr = prs[1]!;
      const facts = { pr, receipt: receipt(pr.number, pr.head), olderReceiptHead: null, focused: { pass: 1, fail: 0 },
        hold: null, security: [], landedBefore: false };
      const blocking = liveSecurityReviewState(now(), parseSecurityReviewPolicy('version: 1\nmode: blocking\n'));
      deepStrictEqual(decide({ ...facts, securityReview: blocking }).cls, 'review-required');
      deepStrictEqual(decide({ ...facts, securityReview: blocking, security: ['auth:scope'] }).cls, 'security-finding');
      deepStrictEqual(decide({ ...facts, securityReview: liveSecurityReviewState(now(), policy), focused: 'unreadable' }).cls, 'focused-unreadable');
      const unknown = admit(prs[2]!, [fail], true);
      deepStrictEqual(!unknown.admit && unknown.cls, 'review-fail');

      await tick(minute);
      open = [];
      await tick(119);
      deepStrictEqual([...merged].sort(), [101, 102, 103]);
      deepStrictEqual([requests, readSecurityFuQueue(universeRoot)], [[], []]);
      await tick(120);
      await tick(239);
      deepStrictEqual(requests, ['120/102/security-4/true', '120/101/security-4/true']);
      deepStrictEqual(readSecurityFuQueue(universeRoot).map(r => r.pr), [102, 101]);
      // A previously queued review returns after the first window, before a new landing.
      merged.add(105);
      appendLedger(universeRoot, { mode: 'live', event: 'post-land-review', pr: 105, head: prs[4]!.head,
        at: now().toISOString(), why: 'queued review-105 · scope security-4' });
      open = [prs[3]!];
      await tick(240);
      open = [];
      await tick(839);
      deepStrictEqual(readSecurityFuQueue(universeRoot).map(r => r.pr), [102, 101]);
      await tick(840);
      await tick(959);
      await tick(960);
      deepStrictEqual(requests, ['120/102/security-4/true', '120/101/security-4/true', '840/104/security-4/true']);
      deepStrictEqual(writes.filter(w => w.endsWith('/SECURITY-FU-101')),
        ['120/SECURITY-FU-101', '239/SECURITY-FU-101', '840/SECURITY-FU-101']);
      const ledger = readLedger(universeRoot);
      deepStrictEqual(ledger.filter(r => r.cls === 'review-required' || r.cls === 'security-finding'), []);
      const landed = ledger.filter(r => r.event === 'landed');
      deepStrictEqual(landed.map(r => r.pr).sort(), [101, 102, 103, 104]);
      ok(landed.every(r => r.why?.includes('security-review: skipped (temp-HQ policy)')));
      deepStrictEqual(ledger.filter(r => r.pr === 103 && r.event === 'post-land-reviewed').map(r => r.why),
        ['clear · check score 0.5 < 0.6 · no security review']);
      // Inspect physical rows so reader deduplication cannot hide repeated writes.
      const rows = readFileSync(join(universeRoot, 'land-graph/security-fu.jsonl'), 'utf8').trim().split('\n')
        .map(line => JSON.parse(line) as SecurityFuRow);
      deepStrictEqual(rows.map(r => [r.pr, r.score, r.owner, r.cc, r.source]), [
        [102, 1, 'TC', 'OP', 'check'], [101, 0.8, 'TC', 'OP', 'check'],
        [104, 1, 'TC', 'OP', 'check'], [105, 1, 'TC', 'OP', 'review'],
      ]);
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error).replaceAll('\n', ' '), 'Post-land security contract failed'); }
  },
}];
