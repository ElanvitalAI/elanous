import { intakeOrganMail, prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { convenerOf, loadOrgans } from '../../../kit/elan-organ/spec.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import type { SimWorldScenario } from '../types.js';

const body = '[graph-trigger exception] op-pulse window 2026-12-15T19:16:00.000Z (live) failed 2/2 attempts: goal not met by deadline: {stateRoot}/loops/op-pulse.jsonl has no line containing "goal":"met","window":"2026-12-15T19:16:00.000Z". Goal: ledger-line {stateRoot}/loops/op-pulse.jsonl. Re-run: eln loop trigger retry op-pulse --window 2026-12-15T19:16:00.000Z. Owner supervisor: loop:guardian';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-403631', title: 'op-pulse exception is delegated with evidence-based recovery',
  async run(ctx) {
    const organ = loadOrgans().find(e => e.spec?.id === 'tc')?.spec;
    if (!organ) return { ok: false, diff: 'TC organ missing' };
    const mail = { id: 403631, from: 'GRAPH-TRIGGER', kind: 'request', body };
    const other = { ...mail, id: 403632, body: body.replaceAll('2026-12-15T19:16:00.000Z', '2026-12-15T19:17:00.000Z') };
    const goals: { id: string; owner: string; source: number; body: string; claim: string }[] = [];
    let replies = 0; let seen = false;
    const port = ctx.recorder.wrapSeams({
      unread: () => [mail, other],
      reply: () => { replies++; },
      ack: (address: string, id: number, options?: { seenRequired?: boolean }) => { seen ||= address === 'TC' && id === mail.id && options?.seenRequired === true; },
      fileGoal: (id: string, _title: string, owner: string, source: number, goalBody: string, claim: string) => { goals.push({ id, owner, source, body: goalBody, claim }); return id; },
    });
    const now = new Date('2026-12-15T19:20:00Z');
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    const goal = goals[0]; const claim = `[GRAPH-TRIGGER mail#403631] ${body}`;
    const row = readRx(prescriptionsPath(ctx.universeRoot, organ.id)).find(r => r.id === 'tc:mail#403631');
    if (!seen || replies !== 2 || goals.length !== 2 || goal?.id !== 'TC-MAIL-403631' || goal.owner !== 'TC' || goal.source !== mail.id || goal.claim !== claim || row?.symptom !== claim || row.actor !== 'DSP' || row.door !== 'fleet-goal' || row.status !== 'verified') return { ok: false, diff: 'mail not preserved and delegated exactly once' };
    if (!goal.body.startsWith(body + '\n\n') || !['두 시도', 'loop:guardian', 'eln loop trigger retry', '원장', '직접', '미결'].every(s => goal.body.includes(s))) return { ok: false, diff: 'missing retry, evidence, and no-fabrication recovery guidance' };
    if (goals[1]?.body !== other.body) return { ok: false, diff: 'guidance leaked to a different window' };
    return { ok: true };
  },
}];
