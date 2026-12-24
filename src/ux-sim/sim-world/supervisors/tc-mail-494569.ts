// Partial proof: the TC mail intake preserves the request; it does not prove receipt repair.
import { intakeOrganMail } from '../../../kit/elan-organ/coordinator-observe.js';
import { convenerOf, loadOrgans } from '../../../kit/elan-organ/spec.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-494569',
  title: 'Train manager no-receipt mail preserves the full request',
  async run(ctx) {
    const organ = loadOrgans().find(e => e.spec?.id === 'tc')?.spec;
    if (!organ) return { ok: false, diff: 'TC organ missing' };
    const body = '{"reason":"no-receipt","before":75,"count":91,"owner":"GATE-DESK","request":"msg:493966,msg:493967,msg:493968,msg:493969,msg:493970,msg:493971,msg:494024,msg:494025,msg:493972,msg:494026,msg:494027,msg:494028"}';
    let acked = false;
    const filed: { cell: string; body: string; claim: string }[] = [];
    const port = ctx.recorder.wrapSeams({ unread: () => acked ? [] : [{ id: 494569, from: 'TRAIN-MANAGER', kind: 'request', body }], ack: () => { acked = true; }, reply: () => {}, fileGoal: (cell: string, _title: string, _owner: string, _mail: number, original: string, claim: string) => { filed.push({ cell, body: original, claim }); return cell; } });
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, new Date('2026-12-24T00:00:00Z'), port);
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, new Date('2026-12-24T00:00:00Z'), port);
    ctx.recorder.event('mail-intake', { acked, filed });
    if (!acked || filed.length !== 1 || filed[0]?.cell !== 'TC-MAIL-494569') return { ok: false, diff: 'expected one acknowledged fleet goal' };
    if (filed[0].claim !== '[TRAIN-MANAGER mail#494569] {"reason":"no-receipt","before":75,"count":91,"owner":"GATE-DESK","request":"msg:493966,msg:493967,msg:493968,msg:493969,msg:493970,msg:493971,msg:494024,msg:494025,msg:493972,msg:494026,msg:494027,msg:494028"}') return { ok: false, diff: 'full claim missing' };
    if (filed[0].body !== '{"reason":"no-receipt","before":75,"count":91,"owner":"GATE-DESK","request":"msg:493966,msg:493967,msg:493968,msg:493969,msg:493970,msg:493971,msg:494024,msg:494025,msg:493972,msg:494026,msg:494027,msg:494028"}') return { ok: false, diff: 'original request missing' };
    return { ok: true };
  },
}];
