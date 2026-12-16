import { intakeOrganMail, prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { convenerOf, loadOrgans } from '../../../kit/elan-organ/spec.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import type { SimWorldScenario } from '../types.js';

// Synthetic reconstruction of the board claim, not the unavailable original mail.
const body = '[pulse 2026-12-15T19:00:00Z] 발행 창(컷→공개+30분): 새 일 0, 발행 결함만. 기존 L-REPAIR 충돌 28건 수리선 유지; 현황 한 줄 공유. 완료는 충돌 head 20개 미만 실측.';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-403056', title: 'OP release-window pulse preserves the status-only boundary',
  async run(ctx) {
    const organ = loadOrgans().find(e => e.spec?.id === 'tc')?.spec;
    if (!organ) return { ok: false, diff: 'TC organ missing' };
    const mail = { id: 403056, from: 'OP', kind: 'request', body };
    const goals: { id: string; owner: string; source: number; body: string; claim: string }[] = [];
    const replies: number[] = []; let seen = false;
    const port = ctx.recorder.wrapSeams({
      unread: () => [mail],
      reply: (_to: string, _from: string, _body: string, id: number) => { replies.push(id); },
      ack: (address: string, id: number, options?: { seenRequired?: boolean }) => { seen ||= address === 'TC' && id === mail.id && options?.seenRequired === true; },
      fileGoal: (id: string, _title: string, owner: string, source: number, goalBody: string, claim: string) => { goals.push({ id, owner, source, body: goalBody, claim }); return id; },
    });
    const now = new Date('2026-12-15T19:01:00Z');
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    const goal = goals[0]; const claim = `[OP mail#403056] ${body}`;
    const row = readRx(prescriptionsPath(ctx.universeRoot, organ.id)).find(r => r.id === 'tc:mail#403056');
    if (!seen || replies.length !== 1 || replies[0] !== mail.id || goals.length !== 1 || goal?.id !== 'TC-MAIL-403056' || goal.owner !== 'TC' || goal.source !== mail.id || goal.claim !== claim || row?.actor !== 'DSP' || row.door !== 'fleet-goal' || row.status !== 'verified') return { ok: false, diff: 'mail not delegated exactly once' };
    if (!goal.body.startsWith(body + '\n\n') || !['컷', '공개+30분', '새 일', '발행 결함', 'L-REPAIR', '28건', '수리선', '한 줄', 'OP', '실측', '20개 미만', '미결', '미확인'].every(s => goal.body.slice(body.length).includes(s))) return { ok: false, diff: 'release-window status-only guidance missing' };
    return { ok: true };
  },
}];
