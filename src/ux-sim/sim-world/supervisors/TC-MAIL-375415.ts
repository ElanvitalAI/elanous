import { intakeOrganMail, prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { convenerOf, loadOrgans } from '../../../kit/elan-organ/spec.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import type { SimWorldScenario } from '../types.js';

// Synthetic request based on the board claim; not a copy of the unavailable original mail.
const body = '[COS · 확인 요청 · 규칙 dependency-wait] 이 손이 당신의 원장 확인(발사·수행선·결과 좌표)을 기다린다 — 한 줄로 답하거나 칸에 근거를 남겨 달라 · 기다리는 손 HAND-04 ✋ #375394 — [✋ ESCALATED · DSP → OP · no outcome in 10m] No outcome from the decision owner for request #375316. · from HAND-04 #375316: [✋ NEED HUMAN · HAND-04] KD가 HAND-04 소유 목록에 없고 COS에 재할당을 요청한 상태입니다.';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-375415', title: 'COS dependency wait preserves the KD reassignment request',
  async run(ctx) {
    const organ = loadOrgans().find(e => e.spec?.id === 'tc')?.spec;
    if (!organ) return { ok: false, diff: 'TC organ missing' };
    const mail = { id: 375415, from: 'COS', kind: 'request', body };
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
    const goal = goals[0]; const claim = `[COS mail#375415] ${body}`;
    const row = readRx(prescriptionsPath(ctx.universeRoot, organ.id)).find(r => r.id === 'tc:mail#375415');
    if (!seen || replies.length !== 1 || replies[0] !== mail.id || goals.length !== 1 ||
        goal?.id !== 'TC-MAIL-375415' || goal.owner !== 'TC' || goal.source !== mail.id || goal.claim !== claim ||
        row?.actor !== 'DSP' || row.door !== 'fleet-goal' || row.status !== 'verified')
      return { ok: false, diff: 'mail not delegated exactly once' };
    if (row.symptom !== claim) return { ok: false, diff: 'ledger lost the HAND-04 KD reassignment request' };
    const guidance = goal.body.slice(body.length);
    if (!goal.body.startsWith(body + '\n\n') ||
        !['발사', '수행선', '결과 좌표', '소유 목록', '재할당', '한 줄', '칸에 근거', '미결'].every(s => guidance.includes(s)))
      return { ok: false, diff: 'missing ledger evidence and unresolved decision instructions' };
    return { ok: true };
  },
}];
