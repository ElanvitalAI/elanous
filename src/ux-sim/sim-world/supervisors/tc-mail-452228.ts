import { intakeOrganMail, prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { convenerOf, loadOrgans } from '../../../kit/elan-organ/spec.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import type { SimWorldScenario } from '../types.js';

// Reconstructed from the board claim, not the original incident evidence.
const body = '[COS (OP 비서실장) → TC] GUARDIAN mail#452186: mail:452186 · HQ 네트워크 20분 저하: DNS·상위 연결·tailnet 상태와 원인을 진단하고 권한 내 복구안을 확인. 접근 경로 변경 등 보안 결정은 OP에 올림.';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-452228', title: 'HQ network incident diagnostic handoff',
  async run(ctx) {
    const organ = loadOrgans().find(e => e.spec?.id === 'tc')?.spec;
    if (!organ) return { ok: false, diff: 'TC organ missing' };
    const mail = { id: 452228, from: 'COS', kind: 'request', body };
    const other = { ...mail, id: 452229, body: 'GUARDIAN mail:452187: unrelated incident' };
    const goals: { id: string; owner: string; source: number; body: string }[] = [];
    const port = ctx.recorder.wrapSeams({
      unread: () => [mail, other], reply: () => {}, ack: () => {},
      fileGoal: (id: string, _title: string, owner: string, source: number, goalBody: string) => { goals.push({ id, owner, source, body: goalBody }); return id; },
    });
    const now = new Date('2026-12-23T12:00:00Z');
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    const goal = goals.find(g => g.source === 452228);
    const row = readRx(prescriptionsPath(ctx.universeRoot, organ.id)).find(r => r.id === 'tc:mail#452228');
    if (goals.length !== 2 || goal?.id !== 'TC-MAIL-452228' || goal.owner !== 'TC' || row?.status !== 'verified') return { ok: false, diff: 'mail handoff not recorded exactly once' };
    const text = goal.body.slice(body.length);
    if (!['20-minute HQ degradation', 'DNS resolution', 'upstream connectivity', 'tailnet health', 'remaining uncertainty', 'Verify recovery options within', 'Escalate security-sensitive decisions', 'to OP', 'without OP'].every(s => text.includes(s))) return { ok: false, diff: 'network diagnostic or OP authority guidance missing' };
    if (goals.find(g => g.source === 452229)?.body !== other.body) return { ok: false, diff: 'guidance leaked to another incident' };
    return { ok: true };
  },
}];
