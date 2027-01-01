import { join } from 'node:path';
import { intakeOrganMail, prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { convenerOf, loadOrgans } from '../../../kit/elan-organ/spec.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import type { SimWorldScenario } from '../types.js';

// Reconstruction from the board claim, not the unavailable original mail.
const body = '[사건 supply-hole:SOLAR-OPTIMIZE · P1] supply hole SOLAR-OPTIMIZE (area SOLAR · stimulus 12.00 ≥ 3 · unclaimed 2942m ≥ 60m) — 책임자 TC · 감지 WORK-STIMULUS-PULL · 시계 30분(20:43Z) 만료 → OP · 닫기 = 원인 정상화 후 resolve';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-424015', title: 'SOLAR-OPTIMIZE supply hole requires verified recovery before incident resolution',
  async run(ctx) {
    const organ = loadOrgans().find(e => e.spec?.id === 'tc')?.spec;
    if (!organ) return { ok: false, diff: 'TC organ missing' };
    const mail = { id: 424015, from: 'WORK-STIMULUS-PULL', kind: 'event', body };
    // The original unknown-cause check gets its own input: an explicit unknown incident ref.
    const unknownMail = { ...mail, refs: ['incident:unknown'], at: '2026-12-16T20:43:00Z' };
    const legacyRoot = join(ctx.universeRoot, 'unknown-cause');
    const goals: { id: string; owner: string; source: number; body: string; claim: string }[] = [];
    const replies: number[] = []; let seen = false;
    const port = ctx.recorder.wrapSeams({
      unread: () => [unknownMail],
      reply: (_to: string, _from: string, _body: string, id: number) => { replies.push(id); },
      ack: (address: string, id: number, options?: { seenRequired?: boolean }) => { seen ||= address === 'TC' && id === mail.id; },
      fileGoal: (id: string, _title: string, owner: string, source: number, goalBody: string, claim: string) => { goals.push({ id, owner, source, body: goalBody, claim }); return id; },
    });
    const now = new Date('2026-12-17T20:44:00Z');
    intakeOrganMail(organ, convenerOf(organ).agent!, legacyRoot, now, port);
    intakeOrganMail(organ, convenerOf(organ).agent!, legacyRoot, now, port);
    const rows = readRx(prescriptionsPath(legacyRoot, organ.id));
    const row = rows.find(r => r.id === 'tc:mail#424015');
    if (seen || replies.includes(mail.id) || goals.length || row?.actor !== 'DSP' || row.door !== 'fleet-goal' || row.status !== 'open' || row.symptom !== `mail #424015 from WORK-STIMULUS-PULL: ${body.slice(0, 160)}` || !row.why?.includes('cause not known')) return { ok: false, diff: 'expected unread mail and an open fleet row without a cell or receipt' };
    const guidance = row.why ?? '';
    if (!['SOLAR-OPTIMIZE', '원장', 'DSP', '자극', '증거', 'resolve', '미결'].every(s => guidance.includes(s))) return { ok: false, diff: 'missing recovery and safe resolution guidance' };

    // Exercise the recognized body, with the send time needed by incident recovery.
    const alert = { ...mail, at: '2026-12-17T20:13:00Z' };
    const filed: { id: string; title: string; owner: string; source: number; body: string; claim: string }[] = [];
    const receipts: { to: string; from: string; body: string; id: number }[] = [];
    const acks: { address: string; id: number; seenRequired?: boolean }[] = [];
    let unread = true;
    const recognizedPort = ctx.recorder.wrapSeams({
      unread: () => unread ? [alert] : [],
      reply: (to: string, from: string, text: string, id: number) => { receipts.push({ to, from, body: text, id }); },
      ack: (address: string, id: number, options?: { seenRequired?: boolean }) => { acks.push({ address, id, seenRequired: options?.seenRequired }); unread = false; },
      fileGoal: (id: string, title: string, owner: string, source: number, goalBody: string, claim: string) => { filed.push({ id, title, owner, source, body: goalBody, claim }); return id; },
    });
    const recognizedRoot = join(ctx.universeRoot, 'recognized-cause');
    intakeOrganMail(organ, convenerOf(organ).agent!, recognizedRoot, now, recognizedPort);
    intakeOrganMail(organ, convenerOf(organ).agent!, recognizedRoot, now, recognizedPort);
    const actualRow = readRx(prescriptionsPath(recognizedRoot, organ.id)).find(r => r.id === 'tc:mail#424015');
    if (unread || acks.length !== 1 || acks[0]?.address !== 'TC' || acks[0]?.id !== mail.id || !acks[0]?.seenRequired) return { ok: false, diff: `expected one TC seen ack for msg:424015 and read mail; observed unread=${unread} acks=${JSON.stringify(acks)}` };
    if (actualRow?.actor !== 'DSP' || actualRow.door !== 'fleet-goal' || actualRow.status !== 'verified' || actualRow.due !== '2026-12-17T20:43:00.000Z') return { ok: false, diff: `expected verified DSP fleet-goal row due 20:43Z; observed ${JSON.stringify(actualRow)}` };
    const goal = filed[0];
    if (filed.length !== 1 || goal?.id !== 'TC-CAUSE-SOLAR-OPTIMIZE-1' || goal.owner !== 'TC' || goal.source !== mail.id || !goal.body.startsWith(body + '\n\n') || !goal.body.includes('msg:424015')) return { ok: false, diff: `expected one TC SOLAR-OPTIMIZE cause goal containing msg:424015; observed ${JSON.stringify(filed)}` };
    if (!['0.4.22', '원장', 'DSP', '자극', '증거', 'resolve', '미결', '접수나 위임만으로 해결을 주장하지 않는다'].every(s => goal.body.includes(s)) || !goal.claim.includes('resolves only after verification')) return { ok: false, diff: `expected recovery and resolve-after-verification boundaries in filed goal; observed ${JSON.stringify(goal)}` };
    if (receipts.length !== 1 || receipts[0]?.to !== mail.from || receipts[0]?.from !== 'TC' || receipts[0]?.id !== mail.id || !receipts[0]?.body.includes('위임:') || !receipts[0]?.body.includes(goal.id)) return { ok: false, diff: `expected one 위임 receipt for ${goal.id} to ${mail.from}; observed ${JSON.stringify(receipts)}` };
    return { ok: true };
  },
}];
