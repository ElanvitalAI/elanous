// Partial evidence: the synthetic COS request reaches the real TC intake without losing its boundary.
// Filing a goal is not GUARDIAN confirmation, nor evidence of the live aws5 state.
import { intakeOrganMail, type OrganMail, type OrganMailPort } from '../../../kit/elan-organ/coordinator-mail.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const body = '[COS (OP 비서실장) → TC] GUARDIAN mail#459519: mail:459519 · msg:459522: aws5 worker-ssh-mesh 기준선 불일치 및 fix 미선언. 기술적 진단·수렴 수단 검토 요청; 접근 경로·권한 변경은 OP 판단. msg:459521·459520·459519의 보류·미수렴·무응답도 GUARDIAN과 확인.';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-459593',
  title: 'COS mesh request reaches TC intake with its decision and confirmation boundary',
  async run(ctx) {
    const spec = loadOrgans().find(o => o.name === 'tc')?.spec;
    if (!spec) return simWorldFailure('TC organ missing');
    const box: OrganMail[] = [{ id: 459593, from: 'COS', kind: 'request', body }];
    const filed: Array<{ cell: string; owner: string; mail: number | string; body: string; claim: string }> = [];
    const port: OrganMailPort = {
      unread: address => address === 'TC' ? box.slice() : [],
      reply: () => {},
      ack: (_address, id) => { const index = box.findIndex(m => m.id === id); if (index >= 0) box.splice(index, 1); },
      fileGoal: (cell, _title, owner, mail, goalBody, claim) => { filed.push({ cell, owner, mail, body: goalBody, claim }); return cell; },
    };
    const now = new Date('2026-12-24T00:00:00.000Z');
    const first = intakeOrganMail(spec, 'tc-super-agent', ctx.universeRoot, now, port);
    const second = intakeOrganMail(spec, 'tc-super-agent', ctx.universeRoot, now, port);
    const goal = filed[0];
    if (first.read !== 1 || first.routed?.['fleet-goal'] !== 1 || second.read !== 0 || filed.length !== 1 ||
        goal?.cell !== 'TC-MAIL-459593' || goal.owner !== 'TC' || goal.mail !== 459593)
      return simWorldFailure('synthetic request was not routed exactly once');
    if (!goal.body.includes('aws5 worker-ssh-mesh 기준선 불일치 및 fix 미선언') ||
        !goal.claim.includes('기술적 진단·수렴 수단 검토 요청') ||
        !goal.body.includes('접근 경로·권한 변경은 OP 판단') ||
        !goal.claim.includes('msg:459521·459520·459519의 보류·미수렴·무응답도 GUARDIAN과 확인'))
      return simWorldFailure('request decision or confirmation boundary was lost');
    ctx.recorder.event('mail-boundary', { filed: 1, liveConfirmation: 'unmeasured' });
    return { ok: true };
  },
}];
