import { intakeOrganMail, prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { convenerOf, loadOrgans } from '../../../kit/elan-organ/spec.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import type { SimWorldScenario } from '../types.js';

// Synthetic incident based on the board, not the unavailable original mail.
const body = '[사건 pr-45056-tsc · P1 · 상향 1/2 coordinator] #45056@2bda56f3f17a tsc — TS5097: release-heavy-steps-remote.test.ts import .ts';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-403054', title: 'LAND-GRAPH incident delegates bounded verification',
  async run(ctx) {
    const organ = loadOrgans().find(e => e.spec?.id === 'tc')?.spec;
    if (!organ) return { ok: false, diff: 'TC organ missing' };
    const mail = { id: 403054, from: 'LAND-GRAPH', kind: 'request', body };
    const other = { ...mail, id: 403055, body: body.replace('2bda56f3f17a', 'deadbeef') };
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
    const goal = goals[0]; const claim = `[LAND-GRAPH mail#403054] ${body}`;
    const row = readRx(prescriptionsPath(ctx.universeRoot, organ.id)).find(r => r.id === 'tc:mail#403054');
    if (!seen || replies !== 2 || goals.length !== 2 || goal?.id !== 'TC-MAIL-403054' || goal.owner !== 'TC' || goal.source !== mail.id || goal.claim !== claim || row?.symptom !== claim || row.actor !== 'DSP' || row.door !== 'fleet-goal' || row.status !== 'verified') return { ok: false, diff: 'mail not preserved and delegated exactly once' };
    if (!goal.body.startsWith(body + '\n\n') || !['msg:403054', 'TS5097', 'origin/main', 'pregate', 'resolve', '미결', '회신'].every(s => goal.body.includes(s))) return { ok: false, diff: 'missing recovery and unresolved boundaries' };
    if (goals[1]?.body !== other.body) return { ok: false, diff: 'guidance leaked to unrelated head' };
    return { ok: true };
  },
}];
