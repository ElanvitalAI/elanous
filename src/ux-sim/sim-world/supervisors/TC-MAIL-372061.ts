import { intakeOrganMail, prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { convenerOf, loadOrgans } from '../../../kit/elan-organ/spec.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import type { SimWorldScenario } from '../types.js';

const cell = 'TC-MAIL-372061';
// Synthetic replay of the request supplied with the cell.
const mail = {
  id: 372061, from: 'RUN-DOCTOR', kind: 'request',
  body: '[런 닥터 → TC] HOMEOSTASIS mail#371986: mail #371986 · 사건 loops.sidecar-stale-install:run-doctor 드리프트 반복, 재기동 성공에도 근본 원인 미확인. 재성공 96/283=0.34로 12-07T17:26부터 목표 미달: 구조 원인과 KPI 위반 조사 요청.',
  at: '2026-12-12T08:35:22.630Z',
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: cell,
  title: 'TC files the run-doctor drift and recovery KPI investigation',
  async run(ctx) {
    const organ = loadOrgans().find(entry => entry.spec?.id === 'tc')?.spec;
    if (!organ) return { ok: false, diff: 'TC organ did not load' };
    const goals: { id: string; owner: string; source: number; body: string; claim: string }[] = [];
    const replies: { to: string; from: string; source: number }[] = [];
    let seen = false;
    let cards = 0;
    const port = ctx.recorder.wrapSeams({
      unread: () => [mail],
      reply: (to: string, from: string, _body: string, source: number) => { replies.push({ to, from, source }); },
      ack: (address: string, id: number, options?: { seenRequired?: boolean }) => {
        seen ||= address === 'TC' && id === mail.id && options?.seenRequired === true;
      },
      fileGoal: (id: string, _title: string, owner: string, source: number, body: string, claim: string) => {
        goals.push({ id, owner, source, body, claim });
        return id;
      },
      cosCard: () => { cards++; return true; },
    });
    const now = new Date('2026-12-12T08:39:11.306Z');
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    const [goal] = goals;
    const [reply] = replies;
    const row = readRx(prescriptionsPath(ctx.universeRoot, organ.id)).find(row => row.id === `tc:mail#${mail.id}`);
    if (!seen || cards || replies.length !== 1 || reply?.to !== 'RUN-DOCTOR' || reply.from !== 'TC' || reply.source !== mail.id ||
        goals.length !== 1 || goal?.id !== cell || goal.owner !== 'TC' || goal.source !== mail.id ||
        goal.claim !== `[RUN-DOCTOR mail#${mail.id}] ${mail.body.replace(/\s+/gu, ' ')}` ||
        row?.actor !== 'DSP' || row.door !== 'fleet-goal' || row.status !== 'verified') {
      return { ok: false, diff: 'expected one verified fleet filing, one seen receipt, and no COS decision card on replay' };
    }
    const guidance = goal.body.slice(mail.body.length);
    if (!goal.body.startsWith(mail.body + '\n\n') ||
        !['heartbeat build', '설치 build', '재기동 전후', 're_success_ratio', '분자·분모', '후속 GREEN', '인과', '미확인'].every(text => guidance.includes(text))) {
      return { ok: false, diff: 'fleet goal lacks the build drift and recovery KPI evidence requirements' };
    }
    return { ok: true };
  },
}];
