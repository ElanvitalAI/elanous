import { intakeOrganMail, prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { convenerOf, loadOrgans } from '../../../kit/elan-organ/spec.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import type { SimWorldScenario } from '../types.js';

const body = '[사건 pr-44185-tsc · P1 · 상향 1/2 coordinator] #44185@1d1c95caa03c tsc «test: cover incident episode mail deduplication» — gate refused this head: STOP tsc-preflight rc=1 · src/kit/incident/incident-episode-dedupe.test.ts(75,5): error TS2722: Cannot invoke an object which is possibly undefined · 원인 정상화 후 resolve';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-374100', title: 'Land graph tsc incident is delegated with recovery and resolve evidence',
  async run(ctx) {
    const organ = loadOrgans().find(e => e.spec?.id === 'tc')?.spec;
    if (!organ) return { ok: false, diff: 'TC organ missing' };
    const mail = { id: 374100, from: 'LAND-GRAPH', kind: 'request', body };
    const goals: { id: string; owner: string; source: number; body: string; claim: string }[] = [];
    const replies: number[] = []; let seen = false;
    const port = ctx.recorder.wrapSeams({
      unread: () => [mail],
      reply: (_to: string, _from: string, _body: string, id: number) => { replies.push(id); },
      ack: (address: string, id: number, options?: { seenRequired?: boolean }) => { seen ||= address === 'TC' && id === mail.id && options?.seenRequired === true; },
      fileGoal: (id: string, _title: string, owner: string, source: number, goalBody: string, claim: string) => { goals.push({ id, owner, source, body: goalBody, claim }); return id; },
    });
    const now = new Date('2026-12-13T08:15:00Z');
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    const goal = goals[0]; const claim = `[LAND-GRAPH mail#374100] ${body}`;
    const row = readRx(prescriptionsPath(ctx.universeRoot, organ.id)).find(r => r.id === 'tc:mail#374100');
    if (!seen || replies.length !== 1 || replies[0] !== mail.id || goals.length !== 1 || goal?.id !== 'TC-MAIL-374100' || goal.owner !== 'TC' || goal.source !== mail.id || goal.claim !== claim || row?.symptom !== claim || row.actor !== 'DSP' || row.door !== 'fleet-goal' || row.status !== 'verified') return { ok: false, diff: 'mail not preserved and delegated exactly once' };
    if (!goal.body.startsWith(body + '\n\n') || !['현재 head', 'TS2722', 'optional notify', 'main-delta', 'deduplication 시험', '검사 증거', '뒤에만 사건을 resolve', '미결'].every(s => goal.body.includes(s))) return { ok: false, diff: 'missing incident recovery and resolve boundaries' };
    return { ok: true };
  },
}];
