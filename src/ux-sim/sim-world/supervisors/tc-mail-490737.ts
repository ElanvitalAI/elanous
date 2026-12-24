// Partial evidence: intake retains the reminder, not the unavailable original request or a substantive reply.
import { intakeOrganMail, type OrganMail, type OrganMailPort } from '../../../kit/elan-organ/coordinator-mail.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-490737',
  title: 'HAND reminder reaches TC intake with its reply boundary',
  async run(ctx) {
    const spec = loadOrgans().find(o => o.name === 'tc')?.spec;
    if (!spec) return simWorldFailure('TC organ missing');
    const box: OrganMail[] = [{ id: 490737, from: 'HAND-01', kind: 'request', body: '[⏳ reminder] HAND-01 is still waiting for your reply to #490307 (54m) — reply with: eln msg post --from TC --to HAND-01 --reply-to 490307 "<answer>"' }];
    const filed: Array<{ cell: string; owner: string; mail: number | string; body: string; claim: string }> = [];
    const port: OrganMailPort = {
      unread: address => address === 'TC' ? box.slice() : [],
      reply: () => {},
      ack: (_address, id) => { const index = box.findIndex(m => m.id === id); if (index >= 0) box.splice(index, 1); },
      fileGoal: (cell, _title, owner, mail, body, claim) => { filed.push({ cell, owner, mail, body, claim }); return cell; },
    };
    const now = new Date('2026-12-24T00:00:00.000Z');
    const first = intakeOrganMail(spec, 'tc-super-agent', ctx.universeRoot, now, port);
    const second = intakeOrganMail(spec, 'tc-super-agent', ctx.universeRoot, now, port);
    const goal = filed[0];
    if (first.read !== 1 || first.routed?.['fleet-goal'] !== 1 || second.read !== 0 || filed.length !== 1 || goal?.cell !== 'TC-MAIL-490737' || goal.owner !== 'TC' || goal.mail !== 490737)
      return simWorldFailure('reminder must route exactly once to TC');
    if (!goal.body.includes('eln msg post --from TC --to HAND-01 --reply-to 490307 "<answer>"'))
      return simWorldFailure('original thread reply boundary was lost');
    ctx.recorder.event('mail-boundary', { filed: 1, substantiveReply: 'unmeasured' });
    return { ok: true };
  },
}];
