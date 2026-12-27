// Partial evidence only: a synthetic reconstruction of the supplied cell body, not the original mail or a judge verdict.
import { readRx } from '../../../kit/elan-ledger/index.js';
import { intakeOrganMail, prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { convenerOf, loadOrgans } from '../../../kit/elan-organ/spec.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const body = '[리뷰 루프 → TC] HAND-29 mail#521019: msg:521080 · WEAVE-SAME-ENGINE-INPUT @5fd58511c272: 기능 완료선에 대한 judge-butler 판정 요청. 테스트 12 통과이나 전체 inventory에 different 11·refused 56이 있어 보안 리뷰 루프가 완료 판정을 대신할 수 없다.';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-521106', title: 'TC mail preserves the functional completion request',
  async run(ctx) {
    const organ = loadOrgans().find(x => x.spec?.id === 'tc')?.spec;
    if (!organ) return simWorldFailure('TC organ missing');
    const mail = { id: 521106, from: 'REVIEW-LOOP', kind: 'request', body };
    let acked = false;
    const goals: string[] = [];
    const replies: string[] = [];
    const port = ctx.recorder.wrapSeams({ unread: () => acked ? [] : [mail],
      reply: (_to: string, _from: string, text: string) => { replies.push(text); },
      ack: () => { acked = true; },
      fileGoal: (id: string, _title: string, _owner: string, _source: number, goalBody: string) => { goals.push(goalBody); return id; } });
    const now = new Date('2026-12-26T00:00:00Z');
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    const rows = readRx(prescriptionsPath(ctx.universeRoot, 'tc')).filter(r => r.id === 'tc:mail#521106');
    ctx.recorder.event('tc-mail-521106.intake', { acked, goals, replies, rows });
    if (rows.length !== 1 || rows[0]?.status !== 'open' || acked || goals.length !== 0)
      return simWorldFailure('Synthetic request must remain open, not be declared complete', JSON.stringify({ acked, goals, replies, rows }));
    return { ok: true };
  },
}];
