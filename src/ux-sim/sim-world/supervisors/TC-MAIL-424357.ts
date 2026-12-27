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
    const seen: number[] = [];
    const port = ctx.recorder.wrapSeams({
      unread: () => [mail, other], reply: () => {}, ack: (_address: string, id: number) => { seen.push(id); },
      fileGoal: (id: string, _title: string, owner: string, source: number, goalBody: string) => { goals.push({ id, owner, source, body: goalBody }); return id; },
    });
    const now = new Date('2026-12-15T20:00:00Z');
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    const rows = readRx(prescriptionsPath(ctx.universeRoot, organ.id));
    const row = rows.find(r => r.id === 'tc:mail#424357');
    const otherRow = rows.find(r => r.id === `tc:mail#${other.id}`);
    if (goals.length || seen.length || row?.status !== 'open' || row.actor !== 'DSP' || row.door !== 'fleet-goal' || row.symptom !== `[COS mail#${mail.id}] ${body}` || !row.why?.includes('cause not known')) return { ok: false, diff: 'expected unread mail and an open fleet row without a cell' };
    if (!['msg:424357', 'msg:423797', 'APP-BUILD-NODE-LOGIC-INTO-PLUGIN', 'green', 'c-9ecc4909', 'eln commitment done c-9ecc4909 --evidence', 'eln commitment blocked c-9ecc4909 --evidence', '권한', '미결', '중복 변경하지'].every(s => row.why?.includes(s))) return { ok: false, diff: 'missing evidence, blocking or ownership boundary' };
    if (otherRow?.status !== 'open' || otherRow.door !== 'fleet-goal' || otherRow.symptom !== `[COS mail#${other.id}] ${other.body}` || otherRow.why !== 'cause not known') return { ok: false, diff: 'guidance leaked to unrelated commitment' };
    return { ok: true };
  },
}];
