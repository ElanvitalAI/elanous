import { intakeOrganMail, prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { convenerOf, loadOrgans } from '../../../kit/elan-organ/spec.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import type { SimWorldScenario } from '../types.js';

// Synthetic reconstruction of the board claim, not the original messages.
const body = '[COS → TC] MK mail#474697: MK msg:474697·474698·474699·474700: task Elan decomposition delegation failures; missing bodies, evidence and execution paths. #432176 #447660 #460352; #426536 #426587. K-STEWARD-MAIL-002';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-474832', title: 'Preserve Elan delegation recovery evidence in COS handoff',
  async run(ctx) {
    const organ = loadOrgans().find(e => e.spec?.id === 'tc')?.spec;
    if (!organ) return { ok: false, diff: 'TC organ missing' };
    const mail = { id: 474832, from: 'COS', kind: 'request', body };
    const other = { ...mail, id: 474833, body: 'Unrelated request' };
    const goals: { id: string; owner: string; source: number; body: string }[] = [];
    const port = ctx.recorder.wrapSeams({
      unread: () => [mail, other], reply: () => {}, ack: () => {},
      fileGoal: (id: string, _title: string, owner: string, source: number, goalBody: string) => { goals.push({ id, owner, source, body: goalBody }); return id; },
    });
    const now = new Date('2026-12-23T12:00:00Z');
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    const goal = goals.find(g => g.source === 474832);
    const row = readRx(prescriptionsPath(ctx.universeRoot, organ.id)).find(r => r.id === 'tc:mail#474832');
    if (goals.length !== 2 || goal?.id !== 'TC-MAIL-474832' || goal.owner !== 'TC' || row?.status !== 'verified') return { ok: false, diff: 'handoff not recorded exactly once' };
    const guidance = goal.body.slice(body.length);
    if (!['474697', '474698', '474699', '474700', 'missing task body', 'failure evidence', 'existing execution path', 'Do not duplicate execution', 'blocking reason', 'to COS', '432176', '447660', '460352', '426536', '426587', 'K-STEWARD-MAIL-002', 'Determine and record', 'do not infer', 'second automatic answer'].every(s => guidance.includes(s))) return { ok: false, diff: 'delegation recovery handoff guidance missing' };
    if (goals.find(g => g.source === 474833)?.body !== other.body) return { ok: false, diff: 'guidance leaked to unrelated mail' };
    return { ok: true };
  },
}];
