// INQUIRY-RECEPTOR-WEBHOOK — homepage POST /api/inquiries receptor.
// receiveInquiry stores the inquiry (public + private split by normalizeInquiry), records inquiry.received,
// then fires the HMAC-signed webhook whose failure never fails the receipt.
// acceptRelayedInquiry is the relay side: verify the signature, record inquiry.received.
// listInquiries is the admin GET (pull-on-wake): read-only over recorded public inquiries.
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { normalizeInquiry } from '../../../kit/inquiry/normalize.js';
import {
  INQUIRY_RECEIVED,
  loadInquiryWebhookPolicy,
  notifyInquiryWebhook,
  verifyInquirySignature,
  type InquiryWebhookContext,
  type InquiryWebhookResult,
  type PublicInquiry,
  type ReceivedInquiry,
} from './inquiry-webhook-notify.js';

export interface InquiryReceptorContext extends InquiryWebhookContext {
  /** Config dir of the running universe; inquiries live under `<dir>/inquiries`. */
  dir: string;
  now?: () => number;
}

export type ReceiveInquiryResult =
  | { status: 'received'; id: string; decision: string; event: ReceivedInquiry; webhook: InquiryWebhookResult }
  | { status: 'rejected'; reason: 'invalid-payload'; detail: string };

export type RelayInquiryResult =
  | { status: 'accepted'; event: ReceivedInquiry }
  | { status: 'rejected'; reason: 'no-secret' | 'bad-signature' | 'invalid-body' };

export interface InquiryListItem {
  id: string;
  receivedAt: string;
  decision: string;
  source: 'receptor' | 'relay';
  inquiry: PublicInquiry;
}

const inquiriesDir = (dir: string): string => join(dir, 'inquiries');
const eventsFile = (dir: string): string => join(inquiriesDir(dir), 'events.jsonl');

function recordEvent(dir: string, event: ReceivedInquiry, source: InquiryListItem['source']): void {
  mkdirSync(inquiriesDir(dir), { recursive: true, mode: 0o700 });
  appendFileSync(eventsFile(dir), JSON.stringify({ ...event, source }) + '\n');
}

export async function receiveInquiry(payload: unknown, ctx: InquiryReceptorContext): Promise<ReceiveInquiryResult> {
  const id = `inq-${randomUUID()}`;
  let normalized: ReturnType<typeof normalizeInquiry>;
  try {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('Inquiry input must be a JSON object.');
    normalized = normalizeInquiry(payload, join(inquiriesDir(ctx.dir), id));
  } catch (err) {
    return { status: 'rejected', reason: 'invalid-payload', detail: err instanceof Error ? err.message : String(err) };
  }
  const event: ReceivedInquiry = {
    type: INQUIRY_RECEIVED,
    id,
    receivedAt: new Date((ctx.now ?? Date.now)()).toISOString(),
    decision: normalized.decision,
    inquiry: normalized.inquiry,
  };
  recordEvent(ctx.dir, event, 'receptor');
  const webhook = await notifyInquiryWebhook(event, ctx);
  return { status: 'received', id, decision: event.decision, event, webhook };
}

export function acceptRelayedInquiry(body: string, signature: string, ctx: InquiryReceptorContext): RelayInquiryResult {
  const policy = loadInquiryWebhookPolicy();
  const secret = (ctx.env ?? process.env)[policy.secretEnv];
  if (!secret) return { status: 'rejected', reason: 'no-secret' };
  if (!verifyInquirySignature(body, signature, secret)) {
    (ctx.log ?? ((line: string) => console.warn(line)))('[inquiry-relay] rejected reason=bad-signature next=check shared secret');
    return { status: 'rejected', reason: 'bad-signature' };
  }
  let event: ReceivedInquiry;
  try {
    event = JSON.parse(body) as ReceivedInquiry;
  } catch {
    return { status: 'rejected', reason: 'invalid-body' };
  }
  if (event?.type !== INQUIRY_RECEIVED || typeof event.id !== 'string' || !event.inquiry) return { status: 'rejected', reason: 'invalid-body' };
  recordEvent(ctx.dir, event, 'relay');
  return { status: 'accepted', event };
}

export function listInquiries(ctx: Pick<InquiryReceptorContext, 'dir'>): { items: InquiryListItem[] } {
  const file = eventsFile(ctx.dir);
  if (!existsSync(file)) return { items: [] };
  const seen = new Set<string>();
  const items: InquiryListItem[] = [];
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    const row = JSON.parse(line) as ReceivedInquiry & { source: InquiryListItem['source'] };
    if (row.type !== INQUIRY_RECEIVED || seen.has(row.id)) continue;
    seen.add(row.id);
    items.push({ id: row.id, receivedAt: row.receivedAt, decision: row.decision, source: row.source, inquiry: row.inquiry });
  }
  return { items: items.slice(-loadInquiryWebhookPolicy().adminListLimit) };
}
