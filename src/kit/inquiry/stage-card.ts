// STAGE-INQUIRY-CARD — the stage's inquiry card (INQUIRY-TO-PROPOSAL §5). Reads an inquiry organ's organ-event@1 lines
// and gives the card: «New inquiry · <company> · <task>» (public inquiry fields only), the Work shelf PDF first-page
// preview, and the decision actions «Approve & send» / «Request changes». A change request becomes a `signal.sent`
// steer to the department that owns the PDF (the same door as ELAN-MISSION-CHECKS-REWORK). Approve closes the card as
// approved under the policy's `send_mode` (default draft). A run without an `inquiry` on goal.received is not a card.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { artifactRef, type OrganEvent } from '../../work-canvas/organ-event.js';

const POLICY = resolve(import.meta.dir, '../../../graphs/policies/inquiry-proposal.yaml');

export interface StageCardPolicy { readonly sendMode: 'draft' | 'send'; readonly previewPage: number; readonly steerTextMax: number }

export function loadStageCardPolicy(file: string = POLICY): StageCardPolicy {
  const block = (parse(readFileSync(file, 'utf8')) as { stage_card?: Record<string, unknown> } | null)?.stage_card;
  const sendMode = block?.send_mode;
  const previewPage = block?.preview_page;
  const steerTextMax = block?.steer_text_max;
  if ((sendMode !== 'draft' && sendMode !== 'send') || !Number.isSafeInteger(previewPage) || (previewPage as number) < 1
    || !Number.isSafeInteger(steerTextMax) || (steerTextMax as number) < 1) {
    throw new Error('Inquiry policy requires stage_card { send_mode: draft|send, preview_page, steer_text_max }.');
  }
  return { sendMode, previewPage: previewPage as number, steerTextMax: steerTextMax as number };
}

export type StageInquiryAction = 'approve-send' | 'request-changes';
export type StageInquiryStatus = 'working' | 'awaiting-approval' | 'approved' | 'changes-requested';

export interface StageInquiryPdfPreview {
  readonly id: string;
  readonly url: string | null;
  readonly thumb: string | null;
  readonly pages: number | null;
  readonly previewPage: number;
}

export interface StageInquiryCardView {
  readonly status: StageInquiryStatus;
  /** Why the card shows what it shows: `ready` · `pdf-missing` (QC failed, no PDF) · `waiting-for-decision` · the last answer. */
  readonly reason: string;
  readonly organ: string;
  readonly company: string;
  readonly task: string;
  readonly headline: string;
  readonly pdf: StageInquiryPdfPreview | null;
  /** The department a change request steers — the PDF's owner, else the department that asked. */
  readonly steerTo: string | null;
  readonly decisionId: string | null;
  readonly actions: readonly StageInquiryAction[];
}

export type StageInquiryCard = StageInquiryCardView | { readonly status: 'ignored'; readonly reason: 'not-an-inquiry' };

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

const isPdf = (event: OrganEvent): boolean => {
  const ref = artifactRef(event.artifact);
  if (!ref) return false;
  const mime = text(event.mime) || text((event.artifact as { mime?: unknown } | undefined)?.mime);
  return ref.kind === 'pdf' || mime === 'application/pdf' || /\.pdf$/iu.test(ref.url ?? ref.id);
};

const pageCount = (event: OrganEvent): number | null => {
  const pages = event.pages ?? (event.artifact as { pages?: unknown } | undefined)?.pages;
  return typeof pages === 'number' && Number.isSafeInteger(pages) && pages > 0 ? pages : null;
};

export function deriveStageInquiryCard(events: readonly OrganEvent[], policy: StageCardPolicy = loadStageCardPolicy()): StageInquiryCard {
  const goal = events.find(e => e.type === 'goal.received' && e.inquiry && typeof e.inquiry === 'object' && !Array.isArray(e.inquiry));
  if (!goal) return { status: 'ignored', reason: 'not-an-inquiry' };
  const inquiry = goal.inquiry as Record<string, unknown>;
  const company = text(inquiry.company) || text(inquiry.domain);
  const task = text(inquiry.task);

  let pdf: StageInquiryPdfPreview | null = null;
  let pdfDept: string | null = null;
  let decisionId: string | null = null;
  let askDept: string | null = null;
  let answer: { status: StageInquiryStatus; reason: string } | null = null;
  for (const e of events) {
    if (e.type === 'artifact.produced' && isPdf(e)) {
      const ref = artifactRef(e.artifact)!;
      pdf = { id: ref.id, url: ref.url ?? null, thumb: ref.thumb ?? null, pages: pageCount(e), previewPage: policy.previewPage };
      pdfDept = text(e.dept) || null;
    } else if (e.type === 'human.needed') {
      decisionId = text(e.decisionId) || decisionId;
      askDept = text(e.dept) || askDept;
      answer = null;
    } else if (e.type === 'human.replied' && decisionId && text(e.decisionId) === decisionId) {
      answer = text(e.text) === 'approve-send'
        ? { status: 'approved', reason: 'approved' }
        : { status: 'changes-requested', reason: 'changes-requested' };
    }
  }

  const base = { organ: goal.organ, company, task, headline: ['New inquiry', company, task].filter(Boolean).join(' · '), pdf, steerTo: pdfDept ?? askDept, decisionId };
  if (answer) return { ...base, ...answer, actions: [] };
  if (!decisionId) return { ...base, status: 'working', reason: pdf ? 'ready' : 'pdf-missing', actions: [] };
  return { ...base, status: 'awaiting-approval', reason: pdf ? 'waiting-for-decision' : 'pdf-missing', actions: pdf ? ['approve-send', 'request-changes'] : ['request-changes'] };
}

export type StageInquiryAnswer =
  | { readonly action: 'approve-send'; readonly who: string }
  | { readonly action: 'request-changes'; readonly who: string; readonly text: string };

export type StageInquiryAnswerResult =
  | { readonly ok: true; readonly status: 'approved'; readonly sendMode: 'draft' | 'send'; readonly nextAction: 'create-reply-draft' | 'send-reply'; readonly events: readonly Record<string, unknown>[] }
  | { readonly ok: true; readonly status: 'changes-requested'; readonly nextAction: 'rework'; readonly steerTo: string; readonly events: readonly Record<string, unknown>[] }
  | { readonly ok: false; readonly reason: string; readonly next: string };

/** Turn a press on the card into organ-event lines to append (human.replied ⊕ the steer), or a refusal with the next step. */
function planAnswer(card: StageInquiryCard, answer: StageInquiryAnswer, policy: StageCardPolicy): StageInquiryAnswerResult {
  if (card.status === 'ignored') return { ok: false, reason: 'not-an-inquiry', next: 'none' };
  if (card.status !== 'awaiting-approval' || !card.decisionId) return { ok: false, reason: `not-awaiting-approval:${card.status}`, next: 'wait-for-decision-card' };
  if (!card.actions.includes(answer.action)) return { ok: false, reason: card.reason, next: card.actions[0] ?? 'none' };
  const replied = { type: 'human.replied', decisionId: card.decisionId, who: answer.who, text: answer.action };
  if (answer.action === 'approve-send') {
    return { ok: true, status: 'approved', sendMode: policy.sendMode, nextAction: policy.sendMode === 'send' ? 'send-reply' : 'create-reply-draft', events: [replied] };
  }
  const sentence = answer.text.trim().slice(0, policy.steerTextMax);
  if (!sentence) return { ok: false, reason: 'steer-text-empty', next: 'write-the-change' };
  if (!card.steerTo) return { ok: false, reason: 'no-steer-target', next: 'ask-captain' };
  return {
    ok: true,
    status: 'changes-requested',
    nextAction: 'rework',
    steerTo: card.steerTo,
    events: [replied, { type: 'signal.sent', from: 'person', who: answer.who, to: card.steerTo, kind: 'steer', text: sentence }],
  };
}

interface InquiryMail {
  readonly inquiryDir: string;
  readonly approvedBody: string;
  readonly accessToken: string;
  readonly fetchImpl?: (url: string, init: RequestInit) => Promise<Response>;
}

type DraftResult = {
  readonly ok: true;
  readonly status: 'approved';
  readonly sendMode: 'draft';
  readonly draftId: string;
  readonly events: readonly Record<string, unknown>[];
};

type AnswerWithMail = StageInquiryAnswer & { readonly mail: InquiryMail };

/** With mail attached, finish the draft before returning any approval events to append.
 * Card-only callers can still preview the decision without opening private contact data. */
export function answerStageInquiryCard(card: StageInquiryCard, answer: AnswerWithMail, policy?: StageCardPolicy): Promise<StageInquiryAnswerResult | DraftResult>;
export function answerStageInquiryCard(card: StageInquiryCard, answer: StageInquiryAnswer, policy?: StageCardPolicy): StageInquiryAnswerResult;
export function answerStageInquiryCard(card: StageInquiryCard, answer: StageInquiryAnswer | AnswerWithMail, policy = loadStageCardPolicy()): StageInquiryAnswerResult | Promise<StageInquiryAnswerResult | DraftResult> {
  const plan = planAnswer(card, answer, policy);
  if (!('mail' in answer)) return plan;
  if (!plan.ok || plan.nextAction !== 'create-reply-draft') return Promise.resolve(plan);
  return createReplyDraft(answer.mail, plan.events);
}

async function createReplyDraft(mail: InquiryMail, events: DraftResult['events']): Promise<DraftResult | Extract<StageInquiryAnswerResult, { ok: false }>> {
  const denied = { ok: false, reason: 'mail-permission-required', next: 'connect-mail' } as const;
  if (!mail.accessToken.trim()) return denied;
  if (!mail.approvedBody.trim()) return { ok: false, reason: 'reply-empty', next: 'write-reply' };
  let email: unknown;
  try {
    email = JSON.parse(readFileSync(resolve(mail.inquiryDir, 'contact.private.json'), 'utf8')).email;
  } catch {
    return { ok: false, reason: 'contact-unavailable', next: 'check-contact' };
  }
  if (typeof email !== 'string' || !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+$/iu.test(email)) {
    return { ok: false, reason: 'recipient-invalid', next: 'check-contact' };
  }
  const message = [
    `To: ${email}`, 'Subject: Re: Your inquiry', 'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '',
    Buffer.from(mail.approvedBody).toString('base64').match(/.{1,76}/g)!.join('\r\n'), // RFC 2045 §6.8
  ].join('\r\n');
  const failed = { ok: false, reason: 'draft-not-confirmed', next: 'check-mail-drafts' } as const;
  try {
    const response = await (mail.fetchImpl ?? fetch)('https://gmail.googleapis.com/gmail/v1/users/me/drafts', {
      method: 'POST', redirect: 'error',
      headers: { Authorization: `Bearer ${mail.accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: { raw: Buffer.from(message).toString('base64url') } }),
    });
    if (response.status === 401 || response.status === 403) return denied;
    if (!response.ok) return failed;
    const { id } = await response.json() as { id?: unknown };
    if (typeof id !== 'string' || !id.trim()) return failed;
    return { ok: true, status: 'approved', sendMode: 'draft', draftId: id, events };
  } catch {
    return failed;
  }
}
