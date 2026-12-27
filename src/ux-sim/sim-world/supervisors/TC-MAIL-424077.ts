import { intakeOrganMail, prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { convenerOf, loadOrgans } from '../../../kit/elan-organ/spec.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import type { SimWorldScenario } from '../types.js';

// Reconstructed from the board claim; the original mail and live receipts are not available here.
const body = '기존 #423916 baton 복구선 후속: #424075에서 대행 unhealthy로 OP 재시작이 또 건너뛰어졌습니다. DSP 위임 원장의 대행 자리 식별·실제 건강 원영수와 안전 인계 상태를 20:45Z까지 확인하고 기존 baton-restart-421965.md에 기록하거나 구체 차단·주인·기한을 남겨 주세요. 건강과 인계 검증 전 OP 재시작 금지.';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-424077', title: 'Baton recovery requires real health and safe handoff evidence',
  async run(ctx) {
    const organ = loadOrgans().find(e => e.spec?.id === 'tc')?.spec;
    if (!organ) return { ok: false, diff: 'TC organ missing' };
    const mail = { id: 424077, from: 'OP', kind: 'request', body };
    const other = { ...mail, id: 424078, body: '다른 OP 요청' };
    const goals: { id: string; owner: string; source: number; body: string; claim: string }[] = [];
    const replies: number[] = []; let seen = false;
    const port = ctx.recorder.wrapSeams({
      unread: () => [mail, other],
      reply: (_to: string, _from: string, _body: string, id: number) => { replies.push(id); },
      ack: (address: string, id: number, options?: { seenRequired?: boolean }) => { seen ||= address === 'TC' && id === mail.id; },
      fileGoal: (id: string, _title: string, owner: string, source: number, goalBody: string, claim: string) => { goals.push({ id, owner, source, body: goalBody, claim }); return id; },
    });
    const now = new Date('2026-12-17T20:44:00Z');
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    const rows = readRx(prescriptionsPath(ctx.universeRoot, organ.id));
    const row = rows.find(r => r.id === 'tc:mail#424077');
    if (seen || replies.includes(mail.id) || goals.length || row?.actor !== 'DSP' || row.door !== 'fleet-goal' || row.status !== 'open' || row.symptom !== `mail #424077 from OP: ${body.slice(0, 160)}` || !row.why?.includes('cause not known')) return { ok: false, diff: 'expected unread mail and an open fleet row without a cell or receipt' };
    const otherRow = rows.find(r => r.id === 'tc:mail#424078');
    if (otherRow?.status !== 'open' || otherRow.door !== 'fleet-goal' || otherRow.symptom !== `mail #424078 from OP: ${other.body}` || otherRow.why !== 'cause not known') return { ok: false, diff: 'guidance leaked to unrelated request' };
    const guidance = row.why ?? '';
    const required = [
      'msg:424077', '#423916', '#424075', 'DSP delegation ledger', 'acting seat and its owner',
      'original health receipt', 'safe handoff', 'evidence and timestamps',
      'seat-state/OP/evidence/baton-restart-421965.md', 'specific blocker, owner, 20:45Z deadline and next check',
      'Do not restart OP until both health and handoff are verified', 'Never infer either from an acknowledgment',
    ];
    if (!required.every(s => guidance.includes(s)) || guidance.includes('/Users/')) {
      return { ok: false, diff: 'missing safety guidance or machine-specific evidence path' };
    }
    return { ok: true };
  },
}];
