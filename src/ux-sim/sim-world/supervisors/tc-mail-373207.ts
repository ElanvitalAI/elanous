import { intakeOrganMail, prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { convenerOf, loadOrgans } from '../../../kit/elan-organ/spec.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import type { SimWorldScenario } from '../types.js';

const body = '[판정 집사 · 필수 반송] SECRET-CLOUD-BACKUP: 필수 1 반송: 필수 미충족 — «조직 봉투 저장» · 반대 근거 PR-45295: PR은 조직 GCS 봉투 저장이 남은 작업이라고 명시한다. / «sim L2 ④(클라우드 불가)» · 반대 근거 PR-45295: 클라우드 불가 시 오류 분류와 원장 보존 시험은 있으나, 요청된 sim 장면은 구현되지 않았다.. 서명하지 않음 — 채우면 다음 틱에 다시 판정.';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-373207', title: 'Judge return preserves both cloud backup gaps for DSP',
  async run(ctx) {
    const organ = loadOrgans().find(e => e.spec?.id === 'tc')?.spec;
    if (!organ) return { ok: false, diff: 'TC organ missing' };
    const mail = { id: 373207, from: 'JUDGE-BUTLER', kind: 'request', body };
    const goals: { body: string; claim: string; id: string; owner: string; source: number }[] = [];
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
    const claim = `[JUDGE-BUTLER mail#373207] ${body}`;
    const row = readRx(prescriptionsPath(ctx.universeRoot, organ.id)).find(r => r.id === 'tc:mail#373207');
    if (!seen || replies.length !== 1 || replies[0] !== mail.id || goals.length !== 1 || goal?.id !== 'TC-MAIL-373207' || goal.owner !== 'TC' || goal.source !== mail.id || goal.claim !== claim || row?.symptom !== claim || row.actor !== 'DSP' || row.door !== 'fleet-goal' || row.status !== 'verified') return { ok: false, diff: 'judge return was not fully preserved and delegated exactly once' };
    if (!goal.body.startsWith(body + '\n\n') || !goal.body.includes('조직 GCS') || !goal.body.includes('sim L2 ④') || !goal.body.includes('원장') || !goal.body.includes('PR-45295')) return { ok: false, diff: 'missing explicit organization storage and cloud-unavailable scene evidence guidance' };
    return { ok: true };
  },
}];
