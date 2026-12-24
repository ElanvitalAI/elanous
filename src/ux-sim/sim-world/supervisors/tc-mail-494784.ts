import { intakeOrganMail, prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { convenerOf, loadOrgans } from '../../../kit/elan-organ/spec.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-494784',
  title: 'TC forwards the RX evidence correction without changing its meaning',
  async run(ctx) {
    const organ = loadOrgans().find(entry => entry.spec?.id === 'tc')?.spec;
    if (!organ) return simWorldFailure('TC organ did not load');
    const body = '추가 정정: 방금 인계의 #52742는 RX가 아닙니다(트리아지 terminal-stall 별도 PR). RX scene의 확인된 PR은 #52743뿐이며 simulation pack/scenario 추가입니다. RX 구현 PR 번호는 아직 미확인입니다. #52742를 RX 근거로 사용하지 마세요.';
    const mail = { id: 494784, from: 'HAND-17', kind: 'request', body };
    let acked = false;
    const filed: { cell: string; title: string; body: string; claim?: string }[] = [];
    const port = ctx.recorder.wrapSeams({
      unread: () => acked ? [] : [mail],
      reply: () => {},
      ack: () => { acked = true; },
      fileGoal: (cell: string, title: string, _owner: string, _mail: number, original: string, claim?: string) => {
        filed.push({ cell, title, body: original, claim });
        return cell;
      },
    });
    const now = new Date('2026-12-24T00:00:00Z');
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    const goal = filed[0];
    const expected = '[HAND-17 mail#494784] 추가 정정: 방금 인계의 #52742는 RX가 아닙니다(트리아지 terminal-stall 별도 PR). RX scene의 확인된 PR은 #52743뿐이며 simulation pack/scenario 추가입니다. RX 구현 PR 번호는 아직 미확인입니다. #52742를 RX 근거로 사용하지 마세요.';
    if (!acked || filed.length !== 1 || goal?.cell !== 'TC-MAIL-494784' || goal.claim !== expected || goal.title !== expected || goal.body !== body)
      return simWorldFailure('mail correction was not forwarded intact exactly once');
    const rx = readRx(prescriptionsPath(ctx.universeRoot, organ.id)).find(row => row.id === 'tc:mail#494784');
    if (rx?.status !== 'verified' || rx.actor !== 'DSP') return simWorldFailure('mail delegation was not recorded as verified');
    return { ok: true };
  },
}];
