// INQUIRY-RECEPTOR-WEBHOOK — HMAC-signed webhook for a received homepage inquiry.
// Sends the public part only; every network or response failure is swallowed into a result + one log line.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';

const POLICY = resolve(import.meta.dir, '../../../../graphs/policies/inquiry-proposal.yaml');

export const INQUIRY_RECEIVED = 'inquiry.received';

export interface InquiryWebhookPolicy {
  urlEnv: string;
  secretEnv: string;
  signatureHeader: string;
  timeoutMs: number;
  adminListLimit: number;
}

export interface PublicInquiry {
  company: string;
  domain: string;
  task: string;
  interest: string;
  message: string;
  source: string;
}

export interface ReceivedInquiry {
  type: typeof INQUIRY_RECEIVED;
  id: string;
  receivedAt: string;
  decision: string;
  inquiry: PublicInquiry;
}

export interface InquiryWebhookContext {
  env?: Record<string, string | undefined>;
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
  log?: (line: string) => void;
}

export type InquiryWebhookResult =
  | { status: 'sent'; httpStatus: number }
  | { status: 'skipped'; reason: 'no-url' | 'no-secret' }
  | { status: 'failed'; reason: string };

export function loadInquiryWebhookPolicy(): InquiryWebhookPolicy {
  const block: unknown = parse(readFileSync(POLICY, 'utf8'))?.receptor_webhook;
  const b = (block ?? {}) as Record<string, unknown>;
  const text = (key: string): string => {
    if (typeof b[key] !== 'string' || !b[key]) throw new Error(`Inquiry policy receptor_webhook.${key} must be text.`);
    return b[key] as string;
  };
  const count = (key: string): number => {
    if (typeof b[key] !== 'number' || !(b[key] as number > 0)) throw new Error(`Inquiry policy receptor_webhook.${key} must be a positive number.`);
    return b[key] as number;
  };
  return {
    urlEnv: text('url_env'),
    secretEnv: text('secret_env'),
    signatureHeader: text('signature_header'),
    timeoutMs: count('timeout_ms'),
    adminListLimit: count('admin_list_limit'),
  };
}

export function signInquiryBody(body: string, secret: string): string {
  return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
}

export function verifyInquirySignature(body: string, signature: string, secret: string): boolean {
  const expected = Buffer.from(signInquiryBody(body, secret));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

export function inquiryWebhookBody(inquiry: ReceivedInquiry): string {
  const { type, id, receivedAt, decision, inquiry: pub } = inquiry;
  const publicPart: PublicInquiry = {
    company: pub.company,
    domain: pub.domain,
    task: pub.task,
    interest: pub.interest,
    message: pub.message,
    source: pub.source,
  };
  return JSON.stringify({ type, id, receivedAt, decision, inquiry: publicPart });
}

export async function notifyInquiryWebhook(inquiry: ReceivedInquiry, ctx: InquiryWebhookContext = {}): Promise<InquiryWebhookResult> {
  const log = ctx.log ?? ((line: string) => console.warn(line));
  const env = ctx.env ?? process.env;
  const policy = loadInquiryWebhookPolicy();
  const url = env[policy.urlEnv];
  if (!url) return { status: 'skipped', reason: 'no-url' };
  const secret = env[policy.secretEnv];
  if (!secret) {
    log(`[inquiry-webhook] skipped id=${inquiry.id} reason=no-secret next=set ${policy.secretEnv}`);
    return { status: 'skipped', reason: 'no-secret' };
  }
  const body = inquiryWebhookBody(inquiry);
  try {
    const res = await (ctx.fetch ?? fetch)(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', [policy.signatureHeader]: signInquiryBody(body, secret) },
      body,
      signal: AbortSignal.timeout(policy.timeoutMs),
    });
    if (!res.ok) {
      log(`[inquiry-webhook] failed id=${inquiry.id} reason=http-${res.status} next=relay pulls on wake`);
      return { status: 'failed', reason: `http-${res.status}` };
    }
    return { status: 'sent', httpStatus: res.status };
  } catch (err) {
    const reason = err instanceof Error ? err.name : 'error';
    log(`[inquiry-webhook] failed id=${inquiry.id} reason=${reason} next=relay pulls on wake`);
    return { status: 'failed', reason };
  }
}
