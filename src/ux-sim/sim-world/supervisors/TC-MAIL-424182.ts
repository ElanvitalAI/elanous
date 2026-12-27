import { intakeOrganMail, prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { convenerOf, loadOrgans } from '../../../kit/elan-organ/spec.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import type { SimWorldScenario } from '../types.js';

// Reconstructed from the board claim, not the original mail or live ledger.
const body = '[COS · 약속 재촉 · OP → TC] OP 의 약속 1건의 기한이 지났다 — 주인은 TC. 닫거나(eln commitment done <id> --evidence …) 못 하면 사유(eln commitment blocked <id> --evidence …) · 한 기한 더 지나면 사건 ⊕ 자동 닫힘 — c-f0f8a890 «Watch file:seat-state/OP/evidence/op-load-421833-421834.md (mess»';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-424182', title: 'Overdue OP commitment requires evidence or a blocked reason',
  async run(ctx) {
    const organ = loadOrgans().find(e => e.spec?.id === 'tc')?.spec;
    if (!organ) return { ok: false, diff: 'TC organ missing' };
    const mail = { id: 424182, from: 'COS', kind: 'request', body };
    const other = { ...mail, id: 424183, body: body.replace('c-f0f8a890', 'c-unrelated') };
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
    const row = rows.find(r => r.id === 'tc:mail#424182');
    const otherRow = rows.find(r => r.id === `tc:mail#${other.id}`);
    if (goals.length || seen.length || row?.status !== 'open' || row.actor !== 'DSP' || row.door !== 'fleet-goal' || row.symptom !== `[COS mail#${mail.id}] ${body}` || !row.why?.includes('cause not known')) return { ok: false, diff: 'expected unread mail and an open fleet row without a cell' };
    const required = ['msg:424182', 'c-f0f8a890', 'seat-state/OP/evidence/op-load-421833-421834.md', 'eln commitment done c-f0f8a890 --evidence', 'eln commitment blocked c-f0f8a890 --evidence', '권한', '미결', '중복 변경하지'];
    if (!required.every(s => row.why?.includes(s))) return { ok: false, diff: 'missing evidence, blocking or ownership boundary' };
    if (otherRow?.status !== 'open' || otherRow.door !== 'fleet-goal' || otherRow.symptom !== `[COS mail#${other.id}] ${other.body}` || otherRow.why !== 'cause not known') return { ok: false, diff: 'guidance leaked to unrelated commitment' };
    return { ok: true };
  },
}];
