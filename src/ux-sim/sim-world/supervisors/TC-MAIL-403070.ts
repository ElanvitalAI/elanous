import { intakeOrganMail, prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { convenerOf, loadOrgans } from '../../../kit/elan-organ/spec.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import type { SimWorldScenario } from '../types.js';

// Synthetic request based on the board claim; not a copy of the unavailable original mail.
const body = '[COS · 확인 요청 · 규칙 dependency-wait] 이 손이 당신의 원장 확인(발사·수행선·결과 좌표)을 기다린다 — 한 줄로 답하거나 칸에 근거를 남겨 달라 · 기다리는 손 HAND-05 ✋ #403059 — [✋ ESCALATED · JUDGE-BUTLER → OP · no outcome in 10m] No outcome from the decision owner for request #402988. · from HAND-05 #402988: [✋ NEED HUMAN · HAND-05] 기존 실행 worktree가 사라져 기존 영수와 HEAD 결속을 복원할 수 없습니다.';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-403070', title: 'COS dependency wait preserves the missing worktree and receipt binding request',
  async run(ctx) {
    const organ = loadOrgans().find(e => e.spec?.id === 'tc')?.spec;
    if (!organ) return { ok: false, diff: 'TC organ missing' };
    const mail = { id: 403070, from: 'COS', kind: 'request', body };
    const goals: { id: string; owner: string; source: number; body: string; claim: string }[] = [];
    const replies: number[] = []; let seen = false;
    const port = ctx.recorder.wrapSeams({
      unread: () => [mail],
      reply: (_to: string, _from: string, _body: string, id: number) => { replies.push(id); },
      ack: (address: string, id: number, options?: { seenRequired?: boolean }) => { seen ||= address === 'TC' && id === mail.id && options?.seenRequired === true; },
      fileGoal: (id: string, _title: string, owner: string, source: number, goalBody: string, claim: string) => { goals.push({ id, owner, source, body: goalBody, claim }); return id; },
    });
    const now = new Date('2026-12-15T18:36:00Z');
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    const goal = goals[0]; const claim = `[COS mail#403070] ${body}`;
    const row = readRx(prescriptionsPath(ctx.universeRoot, organ.id)).find(r => r.id === 'tc:mail#403070');
    if (!seen || replies.length !== 1 || replies[0] !== mail.id || goals.length !== 1 ||
        goal?.id !== 'TC-MAIL-403070' || goal.owner !== 'TC' || goal.source !== mail.id || goal.claim !== claim ||
        row?.actor !== 'DSP' || row.door !== 'fleet-goal' || row.status !== 'verified')
      return { ok: false, diff: 'mail not delegated exactly once' };
    if (row.symptom !== claim) return { ok: false, diff: 'ledger lost the HAND-05 worktree request' };
    const guidance = goal.body.slice(body.length);
    if (!goal.body.startsWith(body + '\n\n') ||
        !['발사', '수행선', '결과 좌표', 'worktree', 'HEAD', '영수', '403059', '402988', '한 줄', '칸에 근거', '미결'].every(s => guidance.includes(s)))
      return { ok: false, diff: 'missing ledger evidence and unresolved decision instructions' };
    return { ok: true };
  },
}];
