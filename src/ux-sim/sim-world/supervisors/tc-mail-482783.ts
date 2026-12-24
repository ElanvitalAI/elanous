// Partial evidence only: intake preserves the reported request; it does not execute a live run.
import { intakeOrganMail, type OrganMail, type OrganMailPort } from '../../../kit/elan-organ/coordinator-mail.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const body = '[DSP (배정자) → TC] COS mail#482715: mail#482715(b-00mxywkukk-b60ed5·b-00mxywkm5c-e91e58): HAND-28 TAILNET-ERR-TRANSIENT-PRESERVE(PR #50645) live 런 실행 경로·대상·런 ID 기록 방법 및 담당 지정 요청(기술·검증 경계)';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-482783',
  title: 'TC intake preserves the HAND-28 live run request',
  async run(ctx) {
    const spec = loadOrgans().find(o => o.name === 'tc')?.spec;
    if (!spec) return simWorldFailure('TC organ missing');
    const box: OrganMail[] = [{ id: 482783, from: 'DSP', kind: 'request', body }];
    const filed: Array<{ cell: string; owner: string; mail: number | string; body: string; claim: string }> = [];
    const port: OrganMailPort = {
      unread: address => address === 'TC' ? box.slice() : [],
      reply: () => {},
      ack: (_address, id) => { const i = box.findIndex(m => m.id === id); if (i >= 0) box.splice(i, 1); },
      fileGoal: (cell, _title, owner, mail, goalBody, claim) => { filed.push({ cell, owner, mail, body: goalBody, claim }); return cell; },
    };
    const now = new Date('2026-12-24T00:00:00.000Z');
    const first = intakeOrganMail(spec, 'tc-super-agent', ctx.universeRoot, now, port);
    const replay = intakeOrganMail(spec, 'tc-super-agent', ctx.universeRoot, now, port);
    const goal = filed[0];
    if (first.read !== 1 || first.routed?.['fleet-goal'] !== 1 || replay.read !== 0 || filed.length !== 1 ||
        goal?.cell !== 'TC-MAIL-482783' || goal.owner !== 'TC' || goal.mail !== 482783)
      return simWorldFailure('synthetic mail was not filed once');
    if (!goal.body.includes('mail#482715(b-00mxywkukk-b60ed5·b-00mxywkm5c-e91e58)') ||
        !goal.claim.includes('HAND-28 TAILNET-ERR-TRANSIENT-PRESERVE(PR #50645)') ||
        !goal.claim.includes('live 런 실행 경로·대상·런 ID 기록 방법 및 담당 지정 요청(기술·검증 경계)'))
      return simWorldFailure('live run request boundary was lost');
    ctx.recorder.event('mail-intake', { filed: 1, liveRun: 'unmeasured', assignments: 'unmeasured' });
    return { ok: true };
  },
}];
