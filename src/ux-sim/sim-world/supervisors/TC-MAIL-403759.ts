import { intakeOrganMail, prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { convenerOf, loadOrgans } from '../../../kit/elan-organ/spec.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import type { SimWorldScenario } from '../types.js';

// Synthetic reconstruction from the task; not the original message or board ledger.
const body = '#403246 기한 경과 후속: LAND-REPAIR-40558-3 현재 0.4.16 yellow, 선행 -2. HAND-09의 v3/evolve.ts 범위 밖 의존·소유 경계를 기존 작업 보존하여 처리하고 책임자·다음 단계·차단 또는 검증 영수를 20:40Z까지 기존 원장에 기록해 주세요. BRD #403666 정본 대조와 중복 배정 금지. — no reply needed';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-403759', title: 'OP landing repair follow-up preserves ownership and evidence boundaries',
  async run(ctx) {
    const organ = loadOrgans().find(e => e.spec?.id === 'tc')?.spec;
    if (!organ) return { ok: false, diff: 'TC organ missing' };
    const mail = { id: 403759, from: 'OP', kind: 'request', body };
    const other = { ...mail, id: 403760, body: body.replace('LAND-REPAIR-40558-3', 'LAND-REPAIR-40558-4') };
    const goals: { id: string; owner: string; source: number; body: string }[] = [];
    const port = ctx.recorder.wrapSeams({
      unread: () => [mail, other], reply: () => {}, ack: () => {},
      fileGoal: (id: string, _title: string, owner: string, source: number, goalBody: string) => { goals.push({ id, owner, source, body: goalBody }); return id; },
    });
    const now = new Date('2026-12-15T20:00:00Z');
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    const row = readRx(prescriptionsPath(ctx.universeRoot, organ.id)).find(r => r.id === 'tc:mail#403759');
    const goal = goals[0];
    if (goals.length !== 2 || goal?.id !== 'TC-MAIL-403759' || goal.owner !== 'TC' || goal.source !== mail.id || row?.actor !== 'DSP' || row.door !== 'fleet-goal') return { ok: false, diff: 'mail not delegated exactly once' };
    if (!goal.body.startsWith(body + '\n\n') || !['msg:403759', 'BRD #403666', 'LAND-REPAIR-40558-2', 'HAND-09', 'v3/evolve.ts', '중복 배정하지', '20:40Z', '검증', 'green', '미결', '회신은 필요 없다'].every(s => goal.body.includes(s))) return { ok: false, diff: 'missing ownership or verification boundary' };
    if (goals[1]?.body !== other.body) return { ok: false, diff: 'guidance leaked to unrelated cell' };
    return { ok: true };
  },
}];
