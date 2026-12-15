// REVIEW-UNKNOWN-COUNT-FAIL-CLOSED (0.4.15 P0 · OP 12-14 20시대 결정 · 칸 REVIEW-TRIAGE-AT-HAND-DOOR)
// S: SECURITY-PRE-LAND-GATE-REMOVE read a FAIL with an unknown security count as a post-land «security FU», so a FAIL whose findings never
//    parsed (the reviewer's «구체 지적 미파싱» placeholder · a truncated output) could land with its core unknown.
// C: OP ① «보안 지적이 있는 FAIL 이라도 열린 core 가 없으면 admit — 보안 4종 사후 그대로» · ② «지적 개수를 모르는 FAIL 은 admit 하지 말 것 — fail
//    closed · 같은 head 재판독 1회(사람 허용 없이 자동) → 그래도 모르면 위임 판정 목록 · 열차 쪽도 같은 규칙(한 리더)».
// The scene drives the ONE reader both landers read — the real review index (stage-ledger/review.jsonl) ⊕ reviewAdmission ⊕ the SHIPPED
// graphs/policies/land-review-hold.yaml and security-review.yaml — then the land graph's decide() and the train's trainReviewVerdict():
//   ⓪ #A on the SHIPPED allowance (unknown_count_reread 0 · OP 안 A until REVIEW-UNKNOWN-REREAD-LOOP): the first unknown-count reading →
//      review-fail (the delegation list) · land graph refuses review-must-fix · the train holds FAIL — never admitted, never stalled
//   ① #A with the allowance pinned to 1 (the re-read branch): a classified FAIL whose only must is the parse placeholder → review-required
//      (re-read · no person) · land graph waits · the train asks REVIEW-LOOP once
//   ② #A: the same head read again, still the placeholder → review-fail (the delegation tick's list) · land graph refuses review-must-fix ·
//      the train holds FAIL without a second ask
//   ③ #B: a classified FAIL whose security finding is its only core (no open non-security core) → admitted post-land · the land graph lands
//      it with the post-land receipt line (security stays post-land)
//   ④ #C: an unknown-count reading answered by a re-read that counts its findings (edge only) → admitted (the re-read decides)
// No shadow mode — the shipped policy is live on landing.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import { REVIEW_UNPARSED_FAIL_PLACEHOLDER } from '../../../kit/review-loop/unparsed-placeholder.js';
import { decide, type Facts } from '../../../land-graph/land-graph.js';
import { createReviewIndex, loadReviewHoldPolicy, reviewAdmission, type ReviewAdmission } from '../../../land-graph/review-hold.js';
import { liveSecurityReviewState, loadSecurityReviewPolicy } from '../../../land-graph/security-review-policy.js';
import { trainReviewVerdict } from '../../../land-graph/train/review-dispatch.js';
import type { SimWorldScenario } from '../types.js';

const hex = (r: () => number) => Array.from({ length: 40 }, () => Math.floor(r() * 16).toString(16)).join('');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-UNKNOWN-COUNT-FAIL-CLOSED',
  title: 'A FAIL whose finding count is unknown is read once more, then goes to the delegation list (land graph and train alike); a security FAIL with no open core still lands post-land',
  async run({ random }) {
    const root = mkdtempSync(join(tmpdir(), 'sim-review-unknown-count-'));
    try {
      const hold = loadReviewHoldPolicy();
      const reread1 = { ...hold, unknownCountReread: 1 };
      const sec = loadSecurityReviewPolicy();
      const now = new Date('2026-12-14T11:00:00Z');
      const security = liveSecurityReviewState(now, sec);
      const base = 46500 + Math.floor(random() * 400);
      const A = base, B = base + 1, C = base + 2;
      const head = { [A]: hex(random), [B]: hex(random), [C]: hex(random) } as Record<number, string>;
      mkdirSync(join(root, 'stage-ledger'), { recursive: true });
      const ledger = join(root, 'stage-ledger', 'review.jsonl');
      const rows: string[] = [];
      const reviewer = resourceFacts().review.primary;
      const write = (id: string, pr: number, at: string, meta: Record<string, unknown>) => {
        rows.push(JSON.stringify({ phase: 'result', id, at, meta: { reviewed: true, verdict: 'fail', pr, head: head[pr], reviewer, model: reviewer, ...meta } }));
        writeFileSync(ledger, rows.join('\n') + '\n');
      };
      const placeholder = { must: [REVIEW_UNPARSED_FAIL_PLACEHOLDER], securityFindings: [], findings: [{ text: REVIEW_UNPARSED_FAIL_PLACEHOLDER, class: 'core' }] };
      const org = join(root, 'federation.yaml');
      writeFileSync(org, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
      const admission = (pr: number, policy = hold): ReviewAdmission => reviewAdmission({
        pr, head: head[pr]!, title: `sim #${pr}`, labels: [], files: ['src/sim/feature.ts'], landHold: null,
        pregateSecurity: { status: 'LIGHT_PASS_NOT_FULL_GATE', candidates: 0 }, postLand: security.advisory, now: now.getTime(),
        reviews: createReviewIndex(root, () => true)(pr), waivers: [], carries: () => ({ same: false, unmeasured: false, reason: 'one head' }),
      }, policy);
      const land = (pr: number, rh: ReviewAdmission) => decide({ org: { path: org },
        pr: { number: pr, head: head[pr]!, base: 'main', draft: false, state: 'OPEN', title: `sim #${pr}`, author: 'HAND-SIM', files: ['src/sim/feature.ts'] },
        receipt: { dir: `/r/${pr}-${head[pr]!.slice(0, 12)}-simhost`, head: head[pr]!, host: 'simhost', focused: ['src/sim/feature.test.ts'], rawDir: '/raw' },
        olderReceiptHead: null, focused: { pass: 4, fail: 0 }, hold: null, security: [], landedBefore: false, reviewHold: rh, securityReview: security } satisfies Facts);
      const train = (rh: ReviewAdmission) => {
        let asks = 0;
        const v = trainReviewVerdict({ admission: rh, terra: null, supplyEmpty: null,
          dispatch: () => { asks += 1; return { state: 'asked', line: 'review requested from REVIEW-LOOP (scene)' }; }, record: () => {} });
        return `${v.verdict}:${asks}`;
      };
      const line = (rh: ReviewAdmission) => (rh.admit ? `admit:${rh.via}` : `${rh.cls}`);

      // ⓪ ① one unknown-count reading — shipped (0) · then the re-read branch (1)
      write('rv-a1', A, '2026-12-14T10:00:00Z', placeholder);
      const a0 = admission(A);
      const zero = { admission: line(a0), land: `${land(A, a0).action}:${land(A, a0).cls ?? '-'}`, train: train(a0) };
      const a1 = admission(A, reread1);
      const one = { admission: line(a1), unknown: !a1.admit && a1.why.includes('finding count unknown'), land: `${land(A, a1).action}:${land(A, a1).cls ?? '-'}`, train: train(a1) };
      // ② the same head read again — still unknown
      write('rv-a2', A, '2026-12-14T10:40:00Z', placeholder);
      const a2 = admission(A, reread1);
      const two = { admission: line(a2), land: `${land(A, a2).action}:${land(A, a2).cls ?? '-'}`, train: train(a2) };
      // ③ a security finding is the only core (no open non-security core) — post-land
      const secText = 'session token written to the log in plaintext';
      write('rv-b1', B, '2026-12-14T10:10:00Z', { must: [secText], securityFindings: [{ text: secText }], coreClear: true,
        findings: [{ text: secText, class: 'core' }, { text: 'rename the helper', class: 'edge' }] });
      const b = admission(B);
      const landedB = land(B, b);
      const three = { admission: line(b), land: landedB.action, receiptLine: !!security.receiptLine && landedB.why.includes(security.receiptLine) };
      // ④ unknown, then a re-read that counts its findings (edge only)
      write('rv-c1', C, '2026-12-14T10:20:00Z', placeholder);
      write('rv-c2', C, '2026-12-14T10:50:00Z', { must: [], securityFindings: [], findings: [{ text: 'name the constant', class: 'edge' }] });
      const four = { admission: line(admission(C)) };

      const got = { zero, one, two, three, four, postLand: security.advisory, reread: hold.unknownCountReread };
      const ok = got.postLand && got.reread === 0
        && zero.admission === 'review-fail' && zero.land === 'refuse:review-must-fix' && zero.train === 'FAIL:0'
        && one.admission === 'review-required' && one.unknown && one.land === 'wait:review-required' && one.train === 'none:1'
        && two.admission === 'review-fail' && two.land === 'refuse:review-must-fix' && two.train === 'FAIL:0'
        && three.admission.startsWith('admit:') && three.land === 'land' && three.receiptLine
        && four.admission.startsWith('admit:');
      return ok ? { ok: true } : { ok: false, reason: 'unknown-count FAIL admission mismatch', diff: JSON.stringify(got) };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
