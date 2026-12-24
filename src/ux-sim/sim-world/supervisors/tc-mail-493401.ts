// Partial evidence: the real TC intake retains the request; receipt resolution and supervisor confirmation are unmeasured.
import { intakeOrganMail, type OrganMailPort } from '../../../kit/elan-organ/coordinator-mail.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-493401',
  title: 'TC intake preserves the TRAIN-MANAGER no-receipt request',
  async run(ctx) {
    const organ = loadOrgans().find(o => o.name === 'tc')?.spec;
    if (!organ) return simWorldFailure('TC organ missing');
    const body = '{"reason":"no-receipt","before":72,"count":81,"owner":"GATE-DESK","request":"msg:492942,msg:492943,msg:492944,msg:492945,msg:492946,msg:492947,msg:492948,msg:492949,msg:492950,msg:492951,msg:492952,msg:492953"}';
    let unread = true;
    let attempts = 0;
    const filed: Array<{ cell: string; body: string }> = [];
    const port: OrganMailPort = {
      unread: () => unread ? [{ id: 493401, from: 'TRAIN-MANAGER', kind: 'request', body }] : [],
      reply: () => {},
      ack: () => { if (++attempts === 1) throw new Error('synthetic seen failure'); unread = false; },
      fileGoal: (cell, _title, _owner, _mail, original) => { filed.push({ cell, body: original }); return cell; },
    };
    const tick = () => intakeOrganMail(organ, 'tc-super-agent', ctx.universeRoot, new Date('2026-12-24T00:00:00Z'), port, undefined, undefined, () => new Set());
    tick();
    if (!unread) return simWorldFailure('failed seen must leave mail unread');
    tick();
    tick();
    if (unread || filed.length !== 1 || filed[0]?.cell !== 'TC-MAIL-493401') return simWorldFailure('request must be filed exactly once after seen retry');
    if (filed[0]?.body !== '{"reason":"no-receipt","before":72,"count":81,"owner":"GATE-DESK","request":"msg:492942,msg:492943,msg:492944,msg:492945,msg:492946,msg:492947,msg:492948,msg:492949,msg:492950,msg:492951,msg:492952,msg:492953"}') return simWorldFailure('case must preserve the full original request');
    ctx.recorder.event('request-preserved', { mail: 493401, receiptResolution: 'unmeasured', supervisorConfirmation: 'unmeasured' });
    return { ok: true };
  },
}];
