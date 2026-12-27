import { intakeOrganMail, prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { convenerOf, loadOrgans } from '../../../kit/elan-organ/spec.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import type { SimWorldScenario } from '../types.js';

const cell = 'TC-MAIL-372053';
// Synthetic replay of the request from the HQ message ledger.
const mail = {
  id: 372053, from: 'COS', kind: 'request',
  body: '[COS (OP 비서실장) → TC] TC mail#372047: mail#372047 · BRD mail#372024: readyCells 72 대비 최근 1시간 claim 14건의 기술 원인 확인 요청. 준비 큐와 claim 경로의 자격·판 위치·오류를 대조하고 BRD가 수정할 구체 칸·근거 id·검증 결과를 회신해 주세요. DSP 배정 요청은 이미 발송됐으므로 중복 배정 요청 없이 기술 조사만 기존 수행선에서 진행. OP 결정은 현재 필요하지 않습니다.',
  at: '2026-12-12T08:35:22.630Z',
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: cell,
  title: 'TC preserves the BRD claim-gap investigation on the existing fleet route',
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
        seen ||= address === 'TC' && id === mail.id;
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
    const row = readRx(prescriptionsPath(ctx.universeRoot, organ.id)).find(row => row.id === `tc:mail#${mail.id}`);
    if (seen || cards || replies.length || goals.length || row?.actor !== 'DSP' || row.door !== 'fleet-goal' || row.status !== 'open' ||
        row.symptom !== `[COS mail#${mail.id}] ${mail.body.replace(/\s+/gu, ' ')}` || !row.why?.includes('cause not known')) {
      return { ok: false, diff: 'expected unread mail and an open fleet row without a cell or receipt' };
    }
    const why = row.why;
    if (!['판 버전과 집계 시각', '성공 claim', '거절·오류', '근거 ID', 'BRD에 회신', '미확인', 'DSP 재배정 요청'].every(text => why.includes(text))) {
      return { ok: false, diff: 'open row lacks the board/eligibility comparison and evidence-backed BRD reply requirements' };
    }
    return { ok: true };
  },
}];
