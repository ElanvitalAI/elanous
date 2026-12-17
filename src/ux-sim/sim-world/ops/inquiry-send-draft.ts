import { join } from 'node:path';
import { normalizeInquiry } from '../../../kit/inquiry/normalize.js';
import { answerStageInquiryCard, deriveStageInquiryCard } from '../../../kit/inquiry/stage-card.js';
import { normalizeOrganEvent, type OrganEvent } from '../../../work-canvas/organ-event.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'INQUIRY-SEND-DRAFT',
  title: 'Approved inquiry reply becomes an unsent mail draft',
  async run(ctx) {
    const inquiryDir = join(ctx.universeRoot, 'inquiries', 'acme');
    const { inquiry } = normalizeInquiry({ company: 'Acme', email: 'buyer@acme.example' }, inquiryDir);
    const events: OrganEvent[] = [];
    function append(raw: Record<string, unknown>) {
      const result = normalizeOrganEvent(raw, 'acme', events.length + 1, new Date('2026-12-18T00:00:00Z'));
      if (!('event' in result)) throw new Error(result.error);
      events.push(result.event);
    }
    append({ type: 'goal.received', inquiry });
    append({ type: 'artifact.produced', dept: 'publish', artifact: { id: 'proposal.pdf', kind: 'pdf' } });
    append({ type: 'human.needed', decisionId: 'review', dept: 'reply' });
    const card = deriveStageInquiryCard(events);
    const calls: string[] = [];
    let message = '';
    const mail = {
      inquiryDir, approvedBody: 'Hello Acme,\n\nThursday works for us. 감사합니다!', accessToken: 'synthetic',
      async fetchImpl(url: string, init: RequestInit) {
        calls.push(`${init.method} ${url}`);
        message = Buffer.from(JSON.parse(String(init.body)).message.raw, 'base64url').toString();
        return Response.json({ id: 'draft-42' });
      },
    };
    const approve = { action: 'approve-send', who: 'owner', mail } as const;
    const rework = await answerStageInquiryCard(card, { action: 'request-changes', who: 'owner', text: 'Revise dates', mail });
    if (!rework.ok || rework.status !== 'changes-requested' || calls.length) return simWorldFailure('Rework must only steer');
    const result = await answerStageInquiryCard(card, approve);
    if (!result.ok || !('draftId' in result) || result.draftId !== 'draft-42') return simWorldFailure('Missing Gmail draft receipt');
    const [headers, encoded] = message.split('\r\n\r\n');
    if (!headers?.split('\r\n').includes('To: buyer@acme.example') || !encoded ||
        Buffer.from(encoded, 'base64').toString() !== 'Hello Acme,\n\nThursday works for us. 감사합니다!') {
      return simWorldFailure('Draft recipient or approved body changed');
    }
    for (const event of result.events) append(event);
    const replay = await answerStageInquiryCard(deriveStageInquiryCard(events), approve);
    if (replay.ok || replay.reason !== 'not-awaiting-approval:approved') return simWorldFailure('Approval replay accepted');
    ctx.recorder.event('mail.requests', { calls });
    if (calls.join(',') !== 'POST https://gmail.googleapis.com/gmail/v1/users/me/drafts') return simWorldFailure('Expected only one draft POST');
    return { ok: true };
  },
}];
