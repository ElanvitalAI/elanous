import { intakeOrganMail, prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { convenerOf, loadOrgans } from '../../../kit/elan-organ/spec.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import type { SimWorldScenario } from '../types.js';

// Synthetic request based on the board claim; not a copy of the unavailable original mail.
const body = '[수호자 → TC] OP #374511: elangram·elangram-wsl·elanous-svc-grant-relay 미응답. 감독자 결손 17/204 및 미분류 사망 324의 기술 진단 요청.';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-374515', title: 'Guardian diagnostic request is delegated with evidence boundaries',
  async run(ctx) {
    const organ = loadOrgans().find(e => e.spec?.id === 'tc')?.spec;
    if (!organ) return { ok: false, diff: 'TC organ missing' };
    const mail = { id: 374515, from: 'GUARDIAN', kind: 'request', body };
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
    const goal = goals[0]; const claim = `[GUARDIAN mail#374515] ${body}`;
    const row = readRx(prescriptionsPath(ctx.universeRoot, organ.id)).find(r => r.id === 'tc:mail#374515');
    if (!seen || replies.length !== 1 || replies[0] !== mail.id || goals.length !== 1 || goal?.id !== 'TC-MAIL-374515' || goal.owner !== 'TC' || goal.source !== mail.id || goal.claim !== claim || row?.symptom !== claim || row.actor !== 'DSP' || row.door !== 'fleet-goal' || row.status !== 'verified') return { ok: false, diff: 'mail not preserved and delegated exactly once' };
    if (!goal.body.startsWith(body + '\n\n') || !['msg:374515', 'OP #374511', 'heartbeat', '17/204', '324', '사건 ID', '미확인', '미결', '수호자에게 회신'].every(s => goal.body.includes(s))) return { ok: false, diff: 'missing diagnostic evidence and unresolved boundaries' };
    return { ok: true };
  },
}];
