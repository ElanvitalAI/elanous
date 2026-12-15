// R1-EDGE-JUDGEMENT-HONORED — the delegation verdict reads the reviewer seat's r1 classification row before the engine label.
// Scene 2: an edge reason line delegates; no reason or no reviewer row keeps the engine core; a #45971-style over-strict tag
// with no reviewer reason does not waive. Drives the real waiver graph (runReviewWaiver) against fake review files in
// ctx.universeRoot. Expected values are literals, never read back from the product as the expectation.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import { loadReviewHoldPolicy, readReviewWaivers, reviewAdmission } from '../../../land-graph/review-hold.js';
import { loadReviewTriagePolicy } from '../../../land-graph/review-finding-triage.js';
import { loadReviewWaiverPolicy, readAudit, runReviewWaiver, type ReviewWaiverPorts } from '../../../land-graph/review-waiver.js';
import type { SimWorldScenario } from '../types.js';

const HEAD_46504 = '5caaa995aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const HEAD_45971 = '4d377272bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const OLD_HEAD = '1111111111111111111111111111111111111111';
const CORE_63 = '두 호출이 동시에 실행되어 같은 칸을 두 번 처리한다';
const UNCLASSIFIED = '응답 순서가 바뀌면 화면의 마지막 줄이 기대와 다르다';
const HOLD_42 = '재시작 뒤 대기 파일이 덮어써져 이전 결과가 유실된다';
const SECRET = '토큰을 argv에 노출하므로 secret leak 가능성이 있다';
const FAIL_AT = '2026-12-14T18:00:00Z';

interface Line { readonly cls: string; readonly reason?: string }
interface Case {
  readonly pr: number;
  readonly head: string;
  readonly findings: readonly string[];
  readonly security?: readonly string[];
  readonly row?: { readonly head: string; readonly by: string; readonly lines: readonly Line[] } | null;
  readonly want: 'delegate' | 'repair';
  readonly wantCls: readonly string[];
  readonly wantRow: string | null;
}

function reviewFile(root: string, c: Case): void {
  const dir = join(root, 'review-results');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `pr-${c.pr}-${c.head.slice(0, 12)}.json`), JSON.stringify({
    pr: c.pr, reviewed: true, headCommit: c.head, at: FAIL_AT, verdict: 'fail', respondedModel: 'terra',
    mustFix: c.findings,
    ...(c.row ? { reviewerClassification: c.row } : {}),
  }));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'R1-EDGE-JUDGEMENT-HONORED',
    title: 'A reviewer edge rationale is honored before the engine core label',
    async run(ctx) {
      const root = ctx.universeRoot;
      const cases: readonly Case[] = [
        {
          pr: 46504, head: HEAD_46504, findings: [CORE_63, UNCLASSIFIED], want: 'delegate',
          wantCls: ['edge', 'edge'], wantRow: HEAD_46504.slice(0, 12),
          row: { head: HEAD_46504, by: 'NIGHT-SHEPHERD', lines: [
            { cls: 'edge', reason: 'performance only — the second call returns the same result' },
            { cls: 'edge', reason: 'display order is not a defect of the changed behavior' },
          ] },
        },
        {
          pr: 46505, head: HEAD_46504, findings: [CORE_63], want: 'repair', wantCls: ['core'], wantRow: null,
          row: { head: HEAD_46504, by: 'NIGHT-SHEPHERD', lines: [{ cls: 'edge' }] },
        },
        { pr: 46506, head: HEAD_46504, findings: [CORE_63], want: 'repair', wantCls: ['core'], wantRow: null, row: null },
        {
          pr: 45971, head: HEAD_45971, findings: [HOLD_42], want: 'repair', wantCls: ['core'], wantRow: null,
          row: { head: HEAD_45971, by: 'OP', lines: [{ cls: 'core', reason: 'hold — data loss on restart is a real defect' }] },
        },
        {
          pr: 45972, head: HEAD_45971, findings: [`[over-strict] ${HOLD_42}`], want: 'repair', wantCls: ['core'], wantRow: null,
          row: { head: HEAD_45971, by: 'OP', lines: [{ cls: 'over-strict' }] },
        },
        {
          pr: 45973, head: HEAD_46504, findings: [CORE_63], want: 'repair', wantCls: ['core'], wantRow: null,
          row: { head: OLD_HEAD, by: 'NIGHT-SHEPHERD', lines: [{ cls: 'edge', reason: 'performance only on the previous head' }] },
        },
        {
          pr: 45974, head: HEAD_46504, findings: [SECRET], security: [SECRET], want: 'delegate',
          wantCls: ['security-post'], wantRow: null,
          row: { head: HEAD_46504, by: 'NIGHT-SHEPHERD', lines: [{ cls: 'edge', reason: 'not a real leak' }] },
        },
      ];
      for (const c of cases) reviewFile(root, c);
      const now = new Date('2026-12-14T20:00:00Z');
      const hold = loadReviewHoldPolicy();
      const policy = loadReviewWaiverPolicy();
      const byPr = new Map(cases.map(c => [c.pr, c]));
      const items: PrInfo[] = cases.map(c => ({
        number: c.pr, head: c.head, base: 'main', draft: false, state: 'OPEN', title: `sample #${c.pr}`, author: 'sim', files: ['src/feature.ts'],
      }));
      const ledger = new DecisionLedger({ stateDir: join(root, 'decisions'), now: () => now, resolveVersion: () => ({ released: '0.4.15', dev: '0.4.16' }) as never });
      const ports: ReviewWaiverPorts = {
        now: () => now, stateRoot: root, listPrs: async () => items,
        admission: p => reviewAdmission({
          pr: p.number, head: p.head, title: p.title, labels: [], files: p.files, landHold: null,
          pregateSecurity: { status: 'REVIEW_REQUIRED', candidates: 1 },
          reviews: [{ head: p.head, verdict: 'FAIL', reviewer: 'terra', at: FAIL_AT, must: byPr.get(p.number)!.findings.length,
            proof: { findings: byPr.get(p.number)!.findings.map(text => ({ text, class: 'core' as const })) } }],
          waivers: readReviewWaivers(root, hold, p.number),
          carries: () => ({ same: false, unmeasured: false, reason: 'different' }),
        }, hold),
        pregate: p => ({ status: 'GREEN', head: p.head, carried: false }),
        review: pr => ({ securityFindings: [...(byPr.get(pr)!.security ?? [])], mustFix: [...byPr.get(pr)!.findings], reviewer: 'terra', failAt: FAIL_AT }),
        securityPathContact: () => false,
        securityPostLand: () => true,
        comments: async () => [],
        comment: async () => true,
        prState: async () => 'OPEN',
        prNow: async n => items.find(i => i.number === n) ?? null,
        prUrl: () => null,
        diffStats: () => '2 files changed, 40 insertions(+), 4 deletions(-)',
        ledger, cardMessage: () => null, cardStatus: () => {}, crownIds: () => [],
        sendBack: async () => ({ mailed: false, commented: false }), digest: async () => true,
        reviewHoldPolicy: () => hold,
        reviewTriagePolicy: () => loadReviewTriagePolicy(),
        callLLM: null,
      };
      ctx.recorder.event('reviewer-row.ready', { cases: cases.length, root });
      const out = await runReviewWaiver(ports, policy, { root: join(root, 'graph-state') });
      const audit = readAudit(root, policy);
      const failed: string[] = [];
      for (const c of cases) {
        const triaged = audit.find(a => a.outcome === 'triaged' && a.pr === c.pr);
        const got = triaged ? String(triaged.verdict) : null;
        const classes = ((triaged as { findings?: { cls: string; reviewerRow?: string }[] } | undefined)?.findings ?? []).map(f => f.cls);
        const row = (triaged as { reviewerRow?: string } | undefined)?.reviewerRow ?? null;
        const waived = out.waived.some(w => w.pr === c.pr);
        const repaired = out.repair.some(r => r.pr === c.pr);
        const waiver = readReviewWaivers(root, hold, c.pr)[0];
        const waiverRow = (waiver?.evidence as { reviewerRow?: string } | undefined)?.reviewerRow ?? null;
        ctx.recorder.event('delegation.verdict', { pr: c.pr, want: c.want, got, classes, row, waived, repaired });
        if (got !== c.want) failed.push(`#${c.pr} verdict ${got} != ${c.want}`);
        if (JSON.stringify(classes) !== JSON.stringify(c.wantCls)) failed.push(`#${c.pr} classes ${JSON.stringify(classes)} != ${JSON.stringify(c.wantCls)}`);
        if (row !== c.wantRow) failed.push(`#${c.pr} reviewer row ${row} != ${c.wantRow}`);
        if (c.want === 'delegate' && !waived) failed.push(`#${c.pr} not waived`);
        if (c.want === 'repair' && (waived || !repaired)) failed.push(`#${c.pr} repair expected, waived=${waived} repaired=${repaired}`);
        if (c.want === 'delegate' && c.wantRow && waiverRow !== c.wantRow) failed.push(`#${c.pr} waiver row ${waiverRow} != ${c.wantRow}`);
        if (c.want === 'repair' && waiver) failed.push(`#${c.pr} wrote a waiver`);
      }
      const exempt = audit.filter(a => a.pr === 45972 && a.outcome === 'auto-waived').length
        + out.waived.filter(w => w.pr === 45972).length;
      if (exempt !== 0) failed.push(`#45971-style exemption count ${exempt} != 0`);
      if (failed.length) return { ok: false, diff: failed.join('; '), reason: failed[0] };
      ctx.recorder.event('simkit.metric', { tasks: cases.length, completed: cases.length, hints: 0, calls: 1, costUsd: 0, timeMs: 1 });
      return { ok: true };
    },
  },
];
