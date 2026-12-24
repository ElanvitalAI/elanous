import { intakeOrganMail } from '../../../kit/elan-organ/coordinator-observe.js';
import { convenerOf, loadOrgans } from '../../../kit/elan-organ/spec.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-490896',
  title: 'Train manager no-receipt mail retains its complete request',
  async run(ctx) {
    const organ = loadOrgans().find(e => e.spec?.id === 'tc')?.spec;
    if (!organ) return { ok: false, diff: 'TC organ missing' };
    const body = '{"reason":"no-receipt","before":51,"count":143,"owner":"GATE-DESK","request":"msg:490353,msg:490354,msg:490355,msg:490356,msg:490357,msg:490358,msg:490359,msg:490360,msg:490361,msg:490362,msg:490363,msg:490364"}';
    let acked = false;
    const filed: { cell: string; body: string; claim: string }[] = [];
    const port = ctx.recorder.wrapSeams({ unread: () => acked ? [] : [{ id: 490896, from: 'TRAIN-MANAGER', kind: 'request', body }], ack: () => { acked = true; }, reply: () => {}, fileGoal: (cell: string, _title: string, _owner: string, _mail: number, original: string, claim: string) => { filed.push({ cell, body: original, claim }); return cell; } });
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, new Date('2026-12-24T00:00:00Z'), port);
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, new Date('2026-12-24T00:00:00Z'), port);
    if (!acked || filed.length !== 1 || filed[0]?.cell !== 'TC-MAIL-490896') return { ok: false, diff: 'expected one acknowledged fleet goal' };
    if (filed[0].claim !== '[TRAIN-MANAGER mail#490896] {"reason":"no-receipt","before":51,"count":143,"owner":"GATE-DESK","request":"msg:490353,msg:490354,msg:490355,msg:490356,msg:490357,msg:490358,msg:490359,msg:490360,msg:490361,msg:490362,msg:490363,msg:490364"}') return { ok: false, diff: 'full claim missing' };
    if (filed[0].body !== '{"reason":"no-receipt","before":51,"count":143,"owner":"GATE-DESK","request":"msg:490353,msg:490354,msg:490355,msg:490356,msg:490357,msg:490358,msg:490359,msg:490360,msg:490361,msg:490362,msg:490363,msg:490364"}') return { ok: false, diff: 'original request missing' };
    return { ok: true };
  },
}];
