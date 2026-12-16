import { intakeOrganMail, prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { convenerOf, loadOrgans } from '../../../kit/elan-organ/spec.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import type { SimWorldScenario } from '../types.js';

const body = 'GRAPH-TRIGGER mail#403094: 18:42Z els-update-all window 예외 mail #403094: report 노드가 이유 없이 실패 분기. 이전 #402868과 같은 보고 형태이나 원인 및 wave.json 갱신 여부 미확인. 조사 요청; 재시도하지 않음.';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-403109', title: 'release manager report exception investigation without retry',
  async run(ctx) {
    const organ = loadOrgans().find(e => e.spec?.id === 'tc')?.spec;
    if (!organ) return { ok: false, diff: 'TC organ missing' };
    const mail = { id: 403109, from: 'RELEASE-ROCKET', kind: 'request', body };
    const other = { ...mail, id: 403110, body: body.replaceAll('403094', '403095') };
    const goals: { id: string; owner: string; source: number; body: string; claim: string }[] = [];
    let replies = 0; let seen = false;
    const port = ctx.recorder.wrapSeams({
      unread: () => [mail, other],
      reply: () => { replies++; },
      ack: (address: string, id: number, options?: { seenRequired?: boolean }) => { seen ||= address === 'TC' && id === mail.id && options?.seenRequired === true; },
      fileGoal: (id: string, _title: string, owner: string, source: number, goalBody: string, claim: string) => { goals.push({ id, owner, source, body: goalBody, claim }); return id; },
    });
    const now = new Date('2026-12-15T19:00:00Z');
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    const goal = goals[0]; const claim = `[RELEASE-ROCKET mail#403109] ${body}`;
    const row = readRx(prescriptionsPath(ctx.universeRoot, organ.id)).find(r => r.id === 'tc:mail#403109');
    if (!seen || replies !== 2 || goals.length !== 2 || goal?.id !== 'TC-MAIL-403109' || goal.owner !== 'TC' || goal.source !== mail.id || goal.claim !== claim || row?.symptom !== claim || row.actor !== 'DSP' || row.door !== 'fleet-goal' || row.status !== 'verified') return { ok: false, diff: 'mail not preserved and delegated exactly once' };
    if (!goal.body.startsWith(body + '\n\n') || !['403094', '402868', '18:42Z', 'report', 'wave.json', '재시도하지', '원인', '미결', 'RELEASE-ROCKET'].every(s => goal.body.slice(body.length).includes(s))) return { ok: false, diff: 'missing evidence-based investigation and no-retry guidance' };
    if (goals[1]?.body !== other.body) return { ok: false, diff: 'guidance leaked to a different incident' };
    return { ok: true };
  },
}];
