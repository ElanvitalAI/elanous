import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { normalizeInquiry } from './normalize.js';
import { answerStageInquiryCard, type StageInquiryCard } from './stage-card.js';

const card: StageInquiryCard = {
  status: 'awaiting-approval', reason: 'waiting-for-decision', decisionId: 'review',
  organ: 'acme', company: 'Acme', task: 'Consulting', headline: 'New inquiry',
  pdf: { id: 'proposal.pdf', url: null, thumb: null, pages: 1, previewPage: 1 },
  steerTo: 'reply', actions: ['approve-send', 'request-changes'],
};
const approve = { action: 'approve-send', who: 'owner' } as const;
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture(email = 'client@example.org') {
  const inquiryDir = mkdtempSync(join(tmpdir(), 'inquiry-mail-'));
  roots.push(inquiryDir);
  normalizeInquiry({ email }, inquiryDir);
  return { inquiryDir, accessToken: 'synthetic', approvedBody: 'See you on Friday.' };
}

test('mail denial and missing draft receipt leave approval uncommitted', async () => {
  const mail = fixture();
  expect(await answerStageInquiryCard(card, { ...approve, mail: {
    ...mail, fetchImpl: async () => new Response(null, { status: 403 }),
  } })).toEqual({ ok: false, reason: 'mail-permission-required', next: 'connect-mail' });
  expect(await answerStageInquiryCard(card, { ...approve, mail: {
    ...mail, fetchImpl: async () => Response.json({}),
  } })).toEqual({ ok: false, reason: 'draft-not-confirmed', next: 'check-mail-drafts' });
});

test('invalid contact and empty reply never reach mail', async () => {
  let calls = 0;
  const mail = {
    ...fixture('client@example.org\r\nBcc: other@example.org'),
    fetchImpl: async () => { calls++; return Response.json({ id: 'unexpected' }); },
  };
  expect(await answerStageInquiryCard(card, { ...approve, mail })).toMatchObject({ ok: false, reason: 'recipient-invalid' });
  expect(await answerStageInquiryCard(card, { ...approve, mail: { ...mail, approvedBody: ' ' } })).toMatchObject({ ok: false, reason: 'reply-empty' });
  expect(calls).toBe(0);
});
