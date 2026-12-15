// SECURITY-PRE-LAND-GATE-REMOVE (0.4.13 P0 · 대표 12-07 21:5x «보안 4종 리뷰 = 사전 관문 아님 · 전부 사후 · 임계 이상 = 보안 FU(revert 아님)
// · 하루 2회 점수순» · 12-13 08:0x «사전 보안 결함 경로 없애라 · 왜 그런 구조가 아닌지 근본 수리»).
// 12-12 live: the post-land switch existed but four pre-land security waits survived it — an unreadable receipt security block
// («re-run pregate»), an unknown-count review FAIL, a receipt without its security block (`receipt-security-repair`), and the switch
// itself (time-boxed · missing file = blocking). The scene drives the real tickLand ⊕ the real review admission ⊕ the SHIPPED
// graphs/policies/security-review.yaml and land-review-hold.yaml (no literal policy):
// REVIEW-UNKNOWN-COUNT-FAIL-CLOSED (OP 12-14 20시대 ②): an UNKNOWN finding count is no longer a security wait to remove — it is a parse
// failure, read again before anything lands (second scene). The first scene's FAIL counts its security finding (security stays post-land).
//   ① #A touches a security-4 auth path and waits for its current-head receipt. The receipt has NO readable security block, its review
//      is a FAIL with a counted security finding AND the land graph's security facts carry a real auth finding → it lands on the next tick: 0 pre-land security decisions
//      (review-required · security-finding · receipt-security-repair), the landed row carries the post-land receipt line
//   ② the twice-daily window opens: exactly ONE post-land security review row (queued · scope security-4) ⊕ ONE security FU row
//      (owner fu_owner) ⊕ ONE board cell SECURITY-FU-<A> (owner fu_owner · contract security4 authz) · no revert
//      — the first board write fails (one `post-land-security-fu-cell-failed` row) and the next tick retries it from the FU ledger
//   ③ a further tick in the same window adds nothing (no second review · FU · cell)
// No shadow mode.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChecklistAddInput } from '../../../release-loop/checklist.js';
import { readLedger, tickLand, UNKNOWN_REVIEW_FAIL_HIT, type LandDeps, type PrInfo, type TerraReview } from '../../../land-graph/land-graph.js';
import { inSecurityWindow, loadSecurityFuPolicy, readSecurityFuQueue } from '../../../land-graph/post-land-security-fu.js';
import { loadRepairCellPolicy } from '../../../land-graph/repair-cell.js';
import { loadReviewHoldPolicy, reviewAdmission, type ReviewRecord } from '../../../land-graph/review-hold.js';
import { liveSecurityReviewState, loadSecurityReviewPolicy } from '../../../land-graph/security-review-policy.js';
import type { SimWorldScenario } from '../types.js';

const hex = (r: () => number) => Array.from({ length: 40 }, () => Math.floor(r() * 16).toString(16)).join('');
const PRE_LAND_SECURITY = new Set(['review-required', 'security-finding', 'receipt-security-repair']);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SECURITY-PRE-LAND-GATE-ZERO',
  title: 'A security-4 PR with an unreadable receipt security block, a counted security FAIL and a real finding lands first; the window opens one post-land review, one FU row and one FU cell',
  async run({ random }) {
    const root = mkdtempSync(join(tmpdir(), 'sim-sec-pre-land-zero-'));
    try {
      const sec = loadSecurityReviewPolicy();
      const fu = loadSecurityFuPolicy();
      const hold = loadReviewHoldPolicy();
      const day = Date.parse('2026-12-13T00:00:00+09:00');
      const outside = day + (8 * 60 + Math.floor(random() * 60)) * 60_000;
      const [wh, wm] = fu.windowsKst[1]!.split(':').map(Number) as [number, number];
      const inside = day + (wh * 60 + wm + Math.floor(random() * Math.max(1, fu.windowMin - 5))) * 60_000;
      if (inSecurityWindow(new Date(outside), fu.windowsKst, fu.windowMin) || !inSecurityWindow(new Date(inside), fu.windowsKst, fu.windowMin)) {
        return { ok: false, reason: 'scene clock', diff: `outside ${new Date(outside).toISOString()} · inside ${new Date(inside).toISOString()}` };
      }
      const a: PrInfo = { number: 47000 + Math.floor(random() * 900), head: hex(random), base: 'main', draft: false, state: 'OPEN', title: 'fix(oauth): refresh scope', author: 'HAND-SIM-A', files: ['src/oauth/refresh-sim.ts'] };
      let clock = outside;
      let receipted = false;
      const merged = new Set<number>();
      let liveSnapshot = false;
      let open: PrInfo[] = [a];
      const requests: Array<{ pr: number; scope: string }> = [];
      const admissions: string[] = [];
      const cells: Array<{ version: string; input: ChecklistAddInput }> = [];
      const ids = new Set<string>();
      let addFailures = 1;
      const securityFail = { head: a.head, verdict: 'fail', reviewer: 'terra', at: new Date(outside - 600_000).toISOString(), must: 1, security: 1 };
      const d: LandDeps = {
        now: () => new Date(clock), stateRoot: root, mode: 'live', slots: 1,
        listPrs: async () => open,
        // terra r2 MERGED-PR-FU-LOOKUP: after the land tick the live prNow reads the OPEN snapshot only (a merged PR is null there) —
        // the post-land window must reach it through the landed-PR door (the external boundary is the only double).
        prNow: async n => (n === a.number ? (merged.has(n) ? (liveSnapshot ? null : { ...a, state: 'MERGED' }) : a) : null),
        landedPr: async n => (n === a.number && merged.has(n) ? { ...a, state: 'MERGED' } : null),
        receipt: (n, h) => receipted && n === a.number && h === a.head
          ? { dir: `/r/${a.number}-${a.head.slice(0, 12)}-simhost`, head: a.head, host: 'simhost', focused: ['src/sim/x.test.ts'], rawDir: '/raw' }
          : null,
        olderReceiptHead: () => null, focused: () => ({ pass: 7, fail: 0 }),
        // a real security-4 finding on the land graph's own facts (binds pre-land under `mode: blocking` only)
        security: n => (n === a.number ? ['auth:refresh token accepted without scope check'] : []),
        terra: () => ({ verdict: 'fail', securityFindings: ['auth bypass: refresh token accepted without scope check'] }),
        postLandReadback: () => null,
        // the real admission: receipt security block unreadable · a counted security FAIL · post-land from the shipped switch
        reviewHold: pr => {
          const adm = reviewAdmission({
            pr: pr.number, head: pr.head, title: pr.title, labels: [], files: pr.files, landHold: null,
            pregateSecurity: 'unreadable',
            postLand: liveSecurityReviewState(new Date(clock), sec).advisory,
            reviews: [securityFail], waivers: [], carries: () => ({ same: false, unmeasured: false, reason: 'n/a' }), now: clock,
          }, hold);
          admissions.push(adm.admit ? `admit:${adm.via}` : `wait:${adm.cls}`);
          return adm;
        },
        securityReview: now => liveSecurityReviewState(now, sec),
        postLandPolicy: { ...sec.postLand, receiptLine: sec.receiptLine },
        postLandReview: (pr, _h, scope) => { requests.push({ pr, scope }); return `rv-${pr}`; },
        repairCell: {
          policy: () => loadRepairCellPolicy(),
          board: () => ({ version: '0.4.13', ids }),
          add: (version, input) => { if (addFailures-- > 0) throw new Error('board write refused (scene)'); cells.push({ version, input }); ids.add(input.id); },
        },
        land: async pr => { merged.add(pr.number); return { rc: 0, text: '' }; },
        post: () => {}, record: () => {},
      };
      // LAND-REPAIR-45932-PROOF: receipt arrival clears the ordinary train wait.
      const waiting = await tickLand(d);
      const missing = waiting.decisions.find(x => x.pr === a.number);
      if (missing?.action !== 'wait' || missing.cls !== 'no-receipt' || waiting.landed.length !== 0) {
        return { ok: false, reason: 'missing receipt did not hold the train', diff: JSON.stringify(waiting.decisions) };
      }
      receipted = true;
      clock += 60_000;
      // ① lands with the current-head receipt and no pre-land security decision
      const t1 = await tickLand(d);
      const preLand = t1.decisions.filter(x => PRE_LAND_SECURITY.has(x.cls ?? '')).map(x => `${x.pr}:${x.cls}`);
      const landedRow = readLedger(root).find(r => r.pr === a.number && r.event === 'landed');
      // ② the window: one post-land review · one FU row · one FU cell
      open = []; clock = inside; liveSnapshot = true;
      await tickLand(d);
      const afterWindow = { requests: requests.length, fu: readSecurityFuQueue(root).length, cells: cells.length };
      // the failed cell write is retried from the FU ledger on the next tick · ③ a further re-tick adds nothing
      clock += 60_000;
      await tickLand(d);
      const afterRetry = cells.length;
      clock += 60_000;
      await tickLand(d);
      const rows = readLedger(root).filter(r => r.pr === a.number);
      const reviewRows = rows.filter(r => r.event === 'post-land-review' && (r.why ?? '').startsWith('queued '));
      const fuRows = readSecurityFuQueue(root);
      const cell = cells[0]?.input;
      const got = {
        landed1: t1.landed, preLand, admissions: [...new Set(admissions)], receiptLine: !!landedRow?.why?.includes(sec.receiptLine),
        afterWindow, afterRetry, cellFailed: rows.filter(r => r.event === 'post-land-security-fu-cell-failed').length, reviewRows: reviewRows.length, requests: requests.map(r => `${r.pr}:${r.scope}`),
        fu: fuRows.map(r => `${r.pr}:${r.score}:${r.owner}:${r.source ?? '-'}`),
        cells: cells.map(c => `${c.input.id}:${c.input.owner}`), cellSecurity4: cell?.contract?.core?.[0]?.security4 ?? null,
        reverts: rows.filter(r => /revert/i.test(`${r.event} ${r.cls ?? ''}`)).length,
      };
      const ok = got.landed1.join(',') === String(a.number) && preLand.length === 0
        && got.admissions.every(x => x.startsWith('admit:')) && got.receiptLine
        && afterWindow.requests === 1 && afterWindow.fu === 1 && afterWindow.cells === 0 && afterRetry === 1 && got.cellFailed === 1
        && got.reviewRows === 1 && got.requests.join(',') === `${a.number}:${sec.postLand.scope}`
        && got.fu.join(',') === `${a.number}:1:${fu.fuOwner}:check`
        && got.cells.join(',') === `SECURITY-FU-${a.number}:${fu.fuOwner}` && got.cellSecurity4 === 'authz'
        && got.reverts === 0;
      return ok ? { ok: true } : { ok: false, reason: 'security pre-land gate not zero', diff: JSON.stringify(got) };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}, {
  // SECURITY-PRE-LAND-GATE-REMOVE (terra r1 #6): a post-land security FAIL on a NON-security-4 path lands, carries the receipt line ⊕ the
  // check hit, and the window gives it ONE security-only review (not closed blind below the threshold) · its scored readback with a
  // secret finding then opens ONE FU row ⊕ ONE SECURITY-FU cell whose contract class is the score's basis (secret — not the path).
  // REVIEW-UNKNOWN-COUNT-FAIL-CLOSED (OP 12-14 20시대 ②): the FAIL first comes with an UNKNOWN finding count — the land waits a same-head
  // re-read (review-required · nothing lands); the re-read counts one security finding and that reading lands (security post-land).
  // Re-read allowance pinned to 1 (shipped 0 until REVIEW-UNKNOWN-REREAD-LOOP).
  id: 'SECURITY-UNKNOWN-FAIL-POST-LAND-REVIEW',
  title: 'An unknown-count FAIL on a non-security path waits one re-read; the counted re-read lands, gets one post-land security review in the window, and its scored readback opens one FU cell',
  async run({ random }) {
    const root = mkdtempSync(join(tmpdir(), 'sim-sec-unknown-fail-'));
    try {
      const sec = loadSecurityReviewPolicy();
      const fu = loadSecurityFuPolicy();
      // REVIEW-UNKNOWN-COUNT-FAIL-CLOSED: the shipped re-read allowance is 0 (OP 안 A) until REVIEW-UNKNOWN-REREAD-LOOP lands — this scene
      // proves the re-read branch, so the allowance is pinned to 1 (every other knob is the shipped file's).
      const hold = { ...loadReviewHoldPolicy(), unknownCountReread: 1 };
      const day = Date.parse('2026-12-13T00:00:00+09:00');
      const [wh, wm] = fu.windowsKst[1]!.split(':').map(Number) as [number, number];
      const inside = day + (wh * 60 + wm + Math.floor(random() * Math.max(1, fu.windowMin - 10))) * 60_000;
      let clock = day + 8 * 3_600_000;
      const b: PrInfo = { number: 48000 + Math.floor(random() * 900), head: hex(random), base: 'main', draft: false, state: 'OPEN', title: 'fix(list): paging', author: 'HAND-SIM-B', files: ['src/list/paging-sim.ts'] };
      const merged = new Set<number>();
      let liveSnapshot = false;
      let open: PrInfo[] = [b];
      const requests: number[] = [];
      let readback: TerraReview | null = null;
      const cells: string[] = []; const ids = new Set<string>(); const cellClasses: string[] = [];
      const reviews: ReviewRecord[] = [{ head: b.head, verdict: 'fail', reviewer: 'terra', at: new Date(clock - 600_000).toISOString(), must: 1 }];
      const d: LandDeps = {
        now: () => new Date(clock), stateRoot: root, mode: 'live', slots: 1,
        listPrs: async () => open,
        // terra r2 MERGED-PR-FU-LOOKUP: after the land tick the live prNow reads the OPEN snapshot only (a merged PR is null there) —
        // the post-land window must reach it through the landed-PR door (the external boundary is the only double).
        prNow: async n => (n === b.number ? (merged.has(n) ? (liveSnapshot ? null : { ...b, state: 'MERGED' }) : b) : null),
        landedPr: async n => (n === b.number && merged.has(n) ? { ...b, state: 'MERGED' } : null),
        receipt: (n, h) => ({ dir: `/r/${n}-${h.slice(0, 12)}-simhost`, head: h, host: 'simhost', focused: ['src/sim/x.test.ts'], rawDir: '/raw' }),
        olderReceiptHead: () => null, focused: () => ({ pass: 5, fail: 0 }), security: () => [], terra: () => null,
        postLandReadback: () => readback,
        reviewHold: pr => reviewAdmission({
          pr: pr.number, head: pr.head, title: pr.title, labels: [], files: pr.files, landHold: null,
          pregateSecurity: { status: 'LIGHT_PASS_NOT_FULL_GATE', candidates: 0 },
          postLand: liveSecurityReviewState(new Date(clock), sec).advisory,
          reviews,
          waivers: [], carries: () => ({ same: false, unmeasured: false, reason: 'n/a' }), now: clock,
        }, hold),
        securityReview: now => liveSecurityReviewState(now, sec),
        postLandPolicy: { ...sec.postLand, receiptLine: sec.receiptLine },
        postLandReview: pr => { requests.push(pr); return `rv-${pr}`; },
        repairCell: { policy: () => loadRepairCellPolicy(), board: () => ({ version: '0.4.13', ids }), add: (_v, input) => { cells.push(input.id); ids.add(input.id); cellClasses.push(String(input.contract?.core?.[0]?.security4)); } },
        land: async pr => { merged.add(pr.number); return { rc: 0, text: '' }; },
        post: () => {}, record: () => {},
      };
      // the unknown-count FAIL: no landing · a same-head re-read asked (review-required)
      const t0 = await tickLand(d);
      const asked = t0.decisions.find(x => x.pr === b.number);
      const reread = { landed: t0.landed.length, action: asked?.action ?? null, cls: asked?.cls ?? null, unknown: !!asked?.why?.includes('finding count unknown') };
      // the re-read of the same head counts one security finding
      clock += 60_000;
      reviews.push({ head: b.head, verdict: 'fail', reviewer: 'terra', at: new Date(clock - 30_000).toISOString(), must: 1, security: 1 });
      const t1 = await tickLand(d);
      const landed = readLedger(root).find(r => r.pr === b.number && r.event === 'landed');
      open = []; clock = inside; liveSnapshot = true;
      await tickLand(d);
      const afterWindow = { requests: requests.length, fu: readSecurityFuQueue(root).length, cells: cells.length };
      readback = { verdict: 'fail', securityFindings: ['secret: api token printed to the log'] };
      clock += 60_000;
      await tickLand(d);
      clock += 60_000;
      await tickLand(d);
      const got = { reread, landed: t1.landed, line: !!landed?.why?.includes(sec.receiptLine) && !!landed?.why?.includes(UNKNOWN_REVIEW_FAIL_HIT),
        afterWindow, requests: requests.length, fu: readSecurityFuQueue(root).map(r => `${r.pr}:${r.source ?? '-'}:${(r.classes ?? []).join('+')}`), cells, cellClasses };
      const ok = reread.landed === 0 && reread.action === 'wait' && reread.cls === 'review-required' && reread.unknown
        && got.landed.join(',') === String(b.number) && got.line
        && afterWindow.requests === 1 && afterWindow.fu === 0 && afterWindow.cells === 0
        && got.requests === 1 && got.fu.join(',') === `${b.number}:review:secret` && got.cells.join(',') === `SECURITY-FU-${b.number}`
        && cellClasses.join(',') === 'secret';
      return ok ? { ok: true } : { ok: false, reason: 'unknown-count FAIL handoff mismatch', diff: JSON.stringify(got) };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
