import { intakeOrganMail, prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { convenerOf, loadOrgans } from '../../../kit/elan-organ/spec.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import type { SimWorldScenario } from '../types.js';

// Reconstruction from the board claim, not the unavailable original mail.
const body = '[사건 supply-hole:PWA-HOSTING-STRATEGY-SHELL-VS-COMPUTE · P1] supply hole PWA-HOSTING-STRATEGY-SHELL-VS-COMPUTE (area UX · stimulus 12.00 ≥ 3 · unclaimed 23431m ≥ 60m) — 책임자 TC · 감지 WORK-STIMULUS-PULL · 시계 30분(20:43Z) 만료 → OP · 닫기 = 원인 정상화 후 resolve';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-424011', title: 'Supply hole requires verified recovery before incident resolution',
  async run(ctx) {
    const organ = loadOrgans().find(e => e.spec?.id === 'tc')?.spec;
    if (!organ) return { ok: false, diff: 'TC organ missing' };
    const mail = { id: 424011, from: 'WORK-STIMULUS-PULL', kind: 'event', body };
    const goals: { id: string; owner: string; source: number; body: string; claim: string }[] = [];
    const replies: number[] = []; let seen = false;
    const port = ctx.recorder.wrapSeams({
      unread: () => [mail],
      reply: (_to: string, _from: string, _body: string, id: number) => { replies.push(id); },
      ack: (address: string, id: number, options?: { seenRequired?: boolean }) => { seen ||= address === 'TC' && id === mail.id && options?.seenRequired === true; },
      fileGoal: (id: string, _title: string, owner: string, source: number, goalBody: string, claim: string) => { goals.push({ id, owner, source, body: goalBody, claim }); return id; },
    });
    const now = new Date('2026-12-17T20:44:00Z');
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    const goal = goals[0];
    const row = readRx(prescriptionsPath(ctx.universeRoot, organ.id)).find(r => r.id === 'tc:mail#424011');
    if (!seen || replies.length !== 1 || goals.length !== 1 || goal?.id !== 'TC-MAIL-424011' || goal.owner !== 'TC' || goal.source !== mail.id || goal.claim !== `[WORK-STIMULUS-PULL mail#424011] ${body}` || row?.actor !== 'DSP' || row.door !== 'fleet-goal' || row.status !== 'verified') return { ok: false, diff: 'incident not delegated exactly once' };
    const guidance = goal.body.slice(body.length);
    if (!goal.body.startsWith(body + '\n\n') || !['PWA-HOSTING-STRATEGY-SHELL-VS-COMPUTE', '원장', '0.4.19', 'DSP', '자극', '증거', 'resolve', '미결'].every(s => guidance.includes(s))) return { ok: false, diff: 'missing recovery and safe resolution guidance' };
    return { ok: true };
  },
}];
