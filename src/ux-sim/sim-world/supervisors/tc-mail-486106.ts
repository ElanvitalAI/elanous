// Synthetic intake evidence only: the historical author, priority and batch paths remain unmeasured.
import { intakeOrganMail, type OrganMail, type OrganMailPort } from '../../../kit/elan-organ/coordinator-mail.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const body = '[DSP (배정자) → TC] HAND-03 mail#486057: mail#486057(SCENE-AUTHOR-DBB1CF6707F869B4B934D794 기존 작성자·우선순위) 및 b-00mxzaggza-291f8e(CLEAR-TYPECHECK-3F599EBDDDAF 접근 가능한 저장소/시험 호스트 경로) 확인 요청';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-486106',
  title: 'Synthetic TC mail retains both confirmation requests',
  async run(ctx) {
    const organ = loadOrgans().find(o => o.name === 'tc')?.spec;
    if (!organ) return simWorldFailure('TC organ missing');
    const box: OrganMail[] = [{ id: 486106, from: 'DSP', kind: 'request', body }];
    const filed: Array<{ cell: string; owner: string; mail: number | string; body: string; claim: string }> = [];
    const port: OrganMailPort = {
      unread: address => address === 'TC' ? box.slice() : [],
      reply: () => {},
      ack: (_address, id) => { const index = box.findIndex(m => m.id === id); if (index >= 0) box.splice(index, 1); },
      fileGoal: (cell, _title, owner, mail, goalBody, claim) => { filed.push({ cell, owner, mail, body: goalBody, claim }); return cell; },
    };
    const now = new Date('2026-12-24T00:00:00.000Z');
    const first = intakeOrganMail(organ, 'tc-super-agent', ctx.universeRoot, now, port);
    const second = intakeOrganMail(organ, 'tc-super-agent', ctx.universeRoot, now, port);
    const goal = filed[0];
    if (first.read !== 1 || first.routed?.['fleet-goal'] !== 1 || second.read !== 0 || filed.length !== 1 ||
        goal?.cell !== 'TC-MAIL-486106' || goal.owner !== 'TC' || goal.mail !== 486106)
      return simWorldFailure('synthetic mail must route exactly once to the TC cell');
    if (!goal.claim.includes('mail#486057(SCENE-AUTHOR-DBB1CF6707F869B4B934D794 기존 작성자·우선순위)'))
      return simWorldFailure('author and priority confirmation request was lost');
    if (!goal.body.includes('b-00mxzaggza-291f8e(CLEAR-TYPECHECK-3F599EBDDDAF 접근 가능한 저장소/시험 호스트 경로) 확인 요청'))
      return simWorldFailure('repository and test-host path confirmation request was lost');
    ctx.recorder.event('mail-boundary', { filed: 1, authorPriority: 'unmeasured', batchPaths: 'unmeasured' });
    return { ok: true };
  },
}];
