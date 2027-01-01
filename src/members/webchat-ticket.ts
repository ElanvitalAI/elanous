import { createPublicKey, verify } from 'node:crypto';
import policy from '../../graphs/policies/webchat-ticket.yaml';
import { HANDLE_PATTERN } from './handle-shape.js';

// The member server signs, the member's computer checks; the relay uses the same check to tell an old computer from a sleeping one.
// The kind and the algorithm are fixed here and never read from the ticket.
/** `wch_` is the older kind, signed with a shared secret. The two never stand in for each other. */
export const WEBCHAT_TICKET_START = 'wch2_';
export const WEBCHAT_TICKET_TTL_MS = 60_000; // not-policy: part of the signed format, CONTRACT section 13
/** How far the clocks of the two computers may be apart. */
export const WEBCHAT_TICKET_CLOCK_MS = 30_000; // not-policy: part of the check, the same at the relay and the computer
const PURPOSE = 'elanous-webchat-handoff/v2';
const LONGEST = 1024; // not-policy: a right ticket has about 350 letters

export interface WebChatTicket {
  readonly kid: string;
  readonly handle: string;
  readonly memberId: string;
  /** Taken once. */
  readonly nonce: string;
  readonly iat: number;
  readonly exp: number;
}
export type WebChatTicketRefusal = 'malformed' | 'unknown-key' | 'signature' | 'not-yet' | 'expired';
export type WebChatTicketKeys = Readonly<Record<string, string>>;

/** The public keys that come with this Elanous. */
export const webChatTicketKeys = (): WebChatTicketKeys => (policy as unknown as { publicKeys: WebChatTicketKeys | null }).publicKeys ?? {};
export const webChatTicketKeyId = (kid: unknown): kid is string => typeof kid === 'string' && /^[a-z0-9-]{1,32}$/.test(kid);

/** What is signed: the purpose first, so that a signature made for anything else is never a ticket. */
export const webChatTicketWords = (body: string): Buffer => Buffer.from(`${PURPOSE}\n${body}`, 'utf8');

function read(body: string): WebChatTicket | undefined {
  let value: unknown;
  try { value = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch { return undefined; }
  if (!value || typeof value !== 'object') return undefined;
  const { kid, handle, memberId, nonce, iat, exp } = value as Record<string, unknown>;
  if (!webChatTicketKeyId(kid) || typeof handle !== 'string' || !HANDLE_PATTERN.test(handle)) return undefined;
  if (typeof memberId !== 'string' || !memberId || typeof nonce !== 'string' || !/^[A-Za-z0-9_-]{22}$/.test(nonce)) return undefined;
  if (!Number.isSafeInteger(iat) || !Number.isSafeInteger(exp)) return undefined;
  const life = (exp as number) - (iat as number);
  return life > 0 && life <= WEBCHAT_TICKET_TTL_MS ? { kid, handle, memberId, nonce, iat: iat as number, exp: exp as number } : undefined;
}

/** Rightly signed and in time. Whether it is for this handle and this member, and whether it was used, is the caller's to check. */
export function checkWebChatTicket(ticket: string, now: number, keys: WebChatTicketKeys = webChatTicketKeys()):
  { readonly ok: true; readonly ticket: WebChatTicket } | { readonly ok: false; readonly reason: WebChatTicketRefusal } {
  const no = (reason: WebChatTicketRefusal) => ({ ok: false, reason }) as const;
  const parts = ticket.length <= LONGEST && ticket.startsWith(WEBCHAT_TICKET_START) ? ticket.slice(WEBCHAT_TICKET_START.length).split('.') : [];
  const [body, signature] = parts;
  if (parts.length !== 2 || !body || !signature || !/^[A-Za-z0-9_-]+$/.test(body) || !/^[A-Za-z0-9_-]{86}$/.test(signature)) return no('malformed');
  const said = read(body);
  if (!said) return no('malformed');
  const x = Object.hasOwn(keys, said.kid) ? keys[said.kid] : undefined;
  if (!x) return no('unknown-key');
  try {
    const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x }, format: 'jwk' });
    if (!verify(null, webChatTicketWords(body), key, Buffer.from(signature, 'base64url'))) return no('signature');
  } catch { return no('signature'); }
  if (said.iat > now + WEBCHAT_TICKET_CLOCK_MS) return no('not-yet');
  if (said.exp + WEBCHAT_TICKET_CLOCK_MS <= now) return no('expired');
  return { ok: true, ticket: said };
}
