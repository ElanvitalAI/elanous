import { intakeOrganMail, prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { convenerOf, loadOrgans } from '../../../kit/elan-organ/spec.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import type { SimWorldScenario } from '../types.js';

// Synthetic reconstruction, not the original mail or commitment ledger.
const body = '[COS · 약속 재촉 · OP → TC] OP 의 약속 1건의 기한이 지났다 — 주인은 TC. 닫거나(eln commitment done <id> --evidence …) 못 하면 사유(eln commitment blocked <id> --evidence …) · 한 기한 더 지나면 사건 ⊕ 자동 닫힘 — c-9ecc4909 «Watch cell-status:APP-BUILD-NODE-LOGIC-INTO-PLUGIN=green (message #423797 to TC)»';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-424357', title: 'COS overdue commitment requires evidence or a blocked reason',
  async run(ctx) {
    const organ = loadOrgans().find(e => e.spec?.id === 'tc')?.spec;
    if (!organ) return { ok: false, diff: 'TC organ missing' };
    const mail = { id: 424357, from: 'COS', kind: 'request', body };
    const other = { ...mail, id: 424358, body: body.replace('c-9ecc4909', 'c-unrelated') };
    const goals: { id: string; owner: string; source: number; body: string }[] = [];
    const port = ctx.recorder.wrapSeams({
      unread: () => [mail, other], reply: () => {}, ack: () => {},
      fileGoal: (id: string, _title: string, owner: string, source: number, goalBody: string) => { goals.push({ id, owner, source, body: goalBody }); return id; },
    });
    const now = new Date('2026-12-15T20:00:00Z');
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    const row = readRx(prescriptionsPath(ctx.universeRoot, organ.id)).find(r => r.id === 'tc:mail#424357');
    const goal = goals[0];
    if (goals.length !== 2 || goal?.id !== 'TC-MAIL-424357' || goal.owner !== 'TC' || goal.source !== mail.id || row?.status !== 'verified' || row.actor !== 'DSP' || row.door !== 'fleet-goal') return { ok: false, diff: 'mail not delegated exactly once' };
    if (!goal.body.startsWith(body + '\n\n') || !['msg:424357', 'msg:423797', 'APP-BUILD-NODE-LOGIC-INTO-PLUGIN', 'green', 'c-9ecc4909', 'eln commitment done c-9ecc4909 --evidence', 'eln commitment blocked c-9ecc4909 --evidence', '권한', '미결', '중복 변경하지'].every(s => goal.body.includes(s))) return { ok: false, diff: 'missing evidence, blocking or ownership boundary' };
    if (goals[1]?.body !== other.body) return { ok: false, diff: 'guidance leaked to unrelated commitment' };
    return { ok: true };
  },
}];
