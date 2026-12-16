import { intakeOrganMail, prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { convenerOf, loadOrgans } from '../../../kit/elan-organ/spec.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import type { SimWorldScenario } from '../types.js';

// Synthetic board claim, not a copy of the unavailable original mail.
const body = '[HQ CPU] other: 10706.944521508813 CPU-s/h > 3600 CPU-s/h — 범주 부하를 줄이거나 외부로 옮겨 주세요.';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-403046', title: 'Guardian CPU breach is delegated with measurable mitigation boundaries',
  async run(ctx) {
    const organ = loadOrgans().find(e => e.spec?.id === 'tc')?.spec;
    if (!organ) return { ok: false, diff: 'TC organ missing' };
    const mail = { id: 403046, from: 'GUARDIAN', kind: 'request', body };
    const other = { ...mail, id: 403047, body: body.replace('other:', 'another:') };
    const goals: { id: string; owner: string; source: number; body: string; claim: string }[] = [];
    let replies = 0; let seen = false;
    const port = ctx.recorder.wrapSeams({
      unread: () => [mail, other],
      reply: () => { replies++; },
      ack: (address: string, id: number, options?: { seenRequired?: boolean }) => { seen ||= address === 'TC' && id === mail.id && options?.seenRequired === true; },
      fileGoal: (id: string, _title: string, owner: string, source: number, goalBody: string, claim: string) => { goals.push({ id, owner, source, body: goalBody, claim }); return id; },
    });
    const now = new Date('2026-12-15T19:50:00Z');
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    const goal = goals[0]; const claim = `[GUARDIAN mail#403046] ${body}`;
    const row = readRx(prescriptionsPath(ctx.universeRoot, organ.id)).find(r => r.id === 'tc:mail#403046');
    if (!seen || replies !== 2 || goals.length !== 2 || goal?.id !== 'TC-MAIL-403046' || goal.owner !== 'TC' || goal.source !== mail.id || goal.claim !== claim || row?.symptom !== claim || row.actor !== 'DSP' || row.door !== 'fleet-goal' || row.status !== 'verified') return { ok: false, diff: 'mail not preserved and delegated exactly once' };
    if (!goal.body.startsWith(body + '\n\n') || !['msg:403046', '10706.944521508813', '3600', 'CPU-s/h', 'other', '소유자', '외부', '전후', '미결', '회신'].every(s => goal.body.includes(s))) return { ok: false, diff: 'missing attribution, measurable mitigation and unresolved boundaries' };
    if (goals[1]?.body !== other.body) return { ok: false, diff: 'guidance leaked to unrelated category' };
    return { ok: true };
  },
}];
