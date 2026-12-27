import { intakeOrganMail, prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { convenerOf, loadOrgans } from '../../../kit/elan-organ/spec.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import type { SimWorldScenario } from '../types.js';

// Reconstruction from the board claim, not the unavailable original mail.
const body = '[사건 supply-hole:APP-WEB-DRIVE · P1] supply hole APP-WEB-DRIVE (area UX · stimulus 12.00 ≥ 3 · unclaimed 23410m ≥ 60m) — 책임자 UX · 감지 WORK-STIMULUS-PULL · 시계 30분(20:43Z) 만료 → OP · 닫기 = 원인 정상화 후 resolve';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'UX-MAIL-424012', title: 'Supply hole requires verified recovery before incident resolution',
  async run(ctx) {
    const organ = loadOrgans().find(e => e.spec?.id === 'ux')?.spec;
    if (!organ) return { ok: false, diff: 'UX organ missing' };
    const mail = { id: 424012, from: 'WORK-STIMULUS-PULL', kind: 'event', body };
    const other = { ...mail, id: 424013, body: body.replaceAll('APP-WEB-DRIVE', 'APP-WEB-OTHER') };
    const goals: { id: string; owner: string; source: number; body: string; claim: string }[] = [];
    const replies: number[] = []; let seen = false;
    const port = ctx.recorder.wrapSeams({
      unread: () => [mail, other],
      reply: (_to: string, _from: string, _body: string, id: number) => { replies.push(id); },
      ack: (address: string, id: number, options?: { seenRequired?: boolean }) => { seen ||= address === 'UX' && id === mail.id; },
      fileGoal: (id: string, _title: string, owner: string, source: number, goalBody: string, claim: string) => { goals.push({ id, owner, source, body: goalBody, claim }); return id; },
    });
    const now = new Date('2026-12-17T20:44:00Z');
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    const rows = readRx(prescriptionsPath(ctx.universeRoot, organ.id));
    const row = rows.find(r => r.id === 'ux:mail#424012');
    const otherRow = rows.find(r => r.id === `ux:mail#${other.id}`);
    if (seen || replies.includes(mail.id) || goals.length || row?.actor !== 'DSP' || row.door !== 'fleet-goal' || row.status !== 'open' || row.symptom !== `mail #424012 from WORK-STIMULUS-PULL: ${body.slice(0, 160)}` || !row.why?.includes('cause not known')) return { ok: false, diff: 'expected unread mail and an open fleet row without a cell' };
    if (otherRow?.status !== 'open' || otherRow.door !== 'fleet-goal' || otherRow.symptom !== `mail #${other.id} from WORK-STIMULUS-PULL: ${other.body.slice(0, 160)}` || otherRow.why !== 'cause not known') return { ok: false, diff: 'guidance leaked to unrelated incident' };
    const guidance = row.why ?? '';
    if (!['msg:424012', 'APP-WEB-DRIVE', '원장', '0.4.19', 'DSP', '자극', '증거', 'resolve', '미결'].every(s => guidance.includes(s))) return { ok: false, diff: 'missing recovery and safe resolution guidance' };
    return { ok: true };
  },
}];
