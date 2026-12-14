import { intakeOrganMail, prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { convenerOf, loadOrgans } from '../../../kit/elan-organ/spec.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import type { SimWorldScenario } from '../types.js';

const cell = 'TC-MAIL-371989';
const report = '[런 닥터 → TC] TRIGGER-ABSENT mail#371885: 08:18Z re_success_ratio 97/284=0.34, 12-07T17:26 이후 목표 0.5 미달 지속. 실패 유형별 기여도와 구조 원인은 미확인.';
const attribution = '같은 re_success_ratio 집계 대상에서 PR의 최초 RED를 유형별로 분류하고, 유형별 대상·후속 GREEN·미회복 건수와 전체 미회복 중 비중을 기록한다.';
const causalEvidence = '반복 실패의 공통 단계와 원인을 원본 RED/GREEN 증거로 확인하고, 증거가 없으면 구조 원인을 미확인으로 남긴다.';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: cell,
  title: 'TC delegates and retains the Run Doctor recovery investigation',
  async run(ctx) {
    const organ = loadOrgans().find(entry => entry.spec?.id === 'tc')?.spec;
    if (!organ) return { ok: false, diff: 'TC organ did not load' };
    const mail = { id: 371989, from: 'RUN-DOCTOR', kind: 'request', body: report, at: '2026-12-12T08:25:30.781Z' };
    const claim = '[RUN-DOCTOR mail#371989] ' + report;
    const goals: { id: string; owner: string; source: number; body: string; claim: string }[] = [];
    const replies: number[] = [];
    let seen = false;
    const port = ctx.recorder.wrapSeams({
      unread: () => [mail],
      reply: (to: string, from: string, _body: string, replyTo: number) => {
        if (to === mail.from && from === 'TC') replies.push(replyTo);
      },
      ack: (address: string, id: number, options?: { seenRequired?: boolean }) => {
        seen ||= address === 'TC' && id === mail.id && options?.seenRequired === true;
      },
      fileGoal: (id: string, _title: string, owner: string, source: number, body: string, claim: string) => {
        goals.push({ id, owner, source, body, claim });
        return id;
      },
    });
    const now = new Date('2026-12-12T08:32:43.271Z');
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    const [goal] = goals;
    if (!seen || replies.length !== 1 || replies[0] !== mail.id || goals.length !== 1 ||
        goal?.id !== cell || goal.owner !== 'TC' || goal.source !== mail.id ||
        goal.claim !== claim) {
      return { ok: false, diff: 'expected one acknowledged DSP delegation carrying the entire request' };
    }
    const row = readRx(prescriptionsPath(ctx.universeRoot, organ.id)).find(row => row.id === 'tc:mail#371989');
    if (row?.actor !== 'DSP' || row.door !== 'fleet-goal' || row.status !== 'verified') {
      return { ok: false, diff: 'expected the verified DSP prescription for mail#371989' };
    }
    if (row.symptom !== claim) {
      return { ok: false, diff: 'prescription lost the Run Doctor investigation scope: ' + row.symptom };
    }
    if (!goal.body.startsWith(report + '\n\n') || !goal.body.includes(attribution) || !goal.body.includes(causalEvidence)) {
      return { ok: false, diff: 'DSP received the report without failure attribution and causal evidence requirements' };
    }
    return { ok: true };
  },
}];
