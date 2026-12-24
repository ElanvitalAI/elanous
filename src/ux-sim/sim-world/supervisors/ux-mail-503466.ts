import { intakeOrganMail, prescriptionsPath } from '../../../kit/elan-organ/coordinator-mail.js';
import { convenerOf, loadOrgans } from '../../../kit/elan-organ/spec.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import type { SimWorldScenario } from '../types.js';

// Synthetic copy of the provided mail text, not evidence about the real working copy.
const body = 'CHAT-HOW-FULL 작업본 chat-how-full-20261224 기존 미커밋 ContextSummary 및 ChatLayout 변경 보존하며 실측 usage·shorten 경로 조사 중입니다. 같은 파일 작업 중이면 알려주세요.';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'UX-MAIL-503466', title: 'Chat usage and shorten mail routing preserves the request',
  async run(ctx) {
    const organ = loadOrgans().find(e => e.spec?.id === 'ux')?.spec;
    if (!organ) return { ok: false, diff: 'UX organ missing' };
    const mail = { id: 503466, from: 'HAND-09', kind: 'request', body };
    const goals: { id: string; owner: string; source: number; body: string; claim: string }[] = [];
    const port = ctx.recorder.wrapSeams({
      unread: () => [mail], reply: () => {}, ack: () => {},
      fileGoal: (id: string, _title: string, owner: string, source: number, goalBody: string, claim: string) => {
        goals.push({ id, owner, source, body: goalBody, claim }); return id;
      },
    });
    const now = new Date('2026-12-24T12:00:00Z');
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    const row = readRx(prescriptionsPath(ctx.universeRoot, 'ux')).find(r => r.id === 'ux:mail#503466');
    if (goals.length !== 1 || goals[0]?.id !== 'UX-MAIL-503466' || goals[0].owner !== 'UX' || goals[0].source !== 503466 || row?.status !== 'verified' || row.actor !== 'DSP' || row.door !== 'fleet-goal') return { ok: false, diff: 'synthetic mail not delegated exactly once' };
    if (goals[0].body !== 'CHAT-HOW-FULL 작업본 chat-how-full-20261224 기존 미커밋 ContextSummary 및 ChatLayout 변경 보존하며 실측 usage·shorten 경로 조사 중입니다. 같은 파일 작업 중이면 알려주세요.') return { ok: false, diff: 'source request boundary changed' };
    if (!goals[0].claim.includes('ContextSummary') || !goals[0].claim.includes('ChatLayout') || !goals[0].claim.includes('shorten')) return { ok: false, diff: 'claim dropped requested file or operation' };
    return { ok: true };
  },
}];
