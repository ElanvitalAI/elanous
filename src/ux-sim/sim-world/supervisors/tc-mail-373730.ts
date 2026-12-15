import { intakeOrganMail, prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { convenerOf, loadOrgans } from '../../../kit/elan-organ/spec.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import type { SimWorldScenario } from '../types.js';

const body = '[DSP (배정자) → TC] HAND-14 mail#373078: msg:373078: HAND-14의 POST-LAND-CORE-45603은 TC #372992에서 COS 판정 위임 후 대기 중. work block --on COS 및 --on DSP 모두 live pane 없음으로 exit 2. 강제 소유 변경 없이 원장에 막힘을 등록할 경로와 COS 판정 연결을 확인해 달라.';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-373730', title: 'DSP handoff retains the block and COS decision boundaries',
  async run(ctx) {
    const organ = loadOrgans().find(e => e.spec?.id === 'tc')?.spec;
    if (!organ) return { ok: false, diff: 'TC organ missing' };
    const mail = { id: 373730, from: 'DSP', kind: 'request', body };
    const goals: { id: string; owner: string; source: number; body: string; claim: string }[] = [];
    const replies: number[] = []; let seen = false;
    const port = ctx.recorder.wrapSeams({
      unread: () => [mail],
      reply: (_to: string, _from: string, _body: string, id: number) => { replies.push(id); },
      ack: (address: string, id: number, options?: { seenRequired?: boolean }) => { seen ||= address === 'TC' && id === mail.id && options?.seenRequired === true; },
      fileGoal: (id: string, _title: string, owner: string, source: number, goalBody: string, claim: string) => { goals.push({ id, owner, source, body: goalBody, claim }); return id; },
    });
    const now = new Date('2026-12-13T08:15:00Z');
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    const goal = goals[0];
    const claim = `[DSP mail#373730] ${body}`;
    const row = readRx(prescriptionsPath(ctx.universeRoot, organ.id)).find(r => r.id === 'tc:mail#373730');
    if (!seen || replies.length !== 1 || replies[0] !== mail.id || goals.length !== 1 || goal?.id !== 'TC-MAIL-373730' || goal.owner !== 'TC' || goal.source !== mail.id || goal.claim !== claim || row?.symptom !== claim || row.actor !== 'DSP' || row.door !== 'fleet-goal' || row.status !== 'verified') return { ok: false, diff: 'mail not preserved and delegated exactly once' };
    if (!goal.body.startsWith(body + '\n\n') || !['cell-blocks', 'wait park', '강제 변경하지 않는', 'COS의 실제 판정', '미결', '임의 원장 쓰기'].every(s => goal.body.includes(s))) return { ok: false, diff: 'missing non-forced ledger path, decision linkage or unresolved boundary guidance' };
    return { ok: true };
  },
}];
