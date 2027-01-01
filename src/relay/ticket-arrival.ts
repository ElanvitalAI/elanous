// The third arrival (docs: CONTRACT section 13): the sign-in page brings a member to the member's own address with a ticket that is good once.
// The ticket comes in the body of a form, so it stands in no address, no history, no Referer and no log of a web server.
import { checkWebChatTicket, WEBCHAT_TICKET_START } from '../members/webchat-ticket.js';
import { enrollmentPolicy } from './enrollment-policy.js';

export const ARRIVAL_PATH = '/app/chat/handoff';
/** The same page at every name, with other words. */
export const ARRIVAL_OUTDATED = '?update';

/** One answer for every refusal, so that nobody learns from it whether the address belongs to somebody or why it was refused.
 * It is a way on, not a page: the browser keeps no POST that a reload would send again. */
export function arrivalRefused(outdated = false): Response {
  return new Response(null, { status: 303, headers: { location: outdated ? `/${ARRIVAL_OUTDATED}` : '/', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
}

/** At most `most` bytes, and only within the time; otherwise nothing. What the sender says about the length is not believed. */
async function smallBody(req: Request, most: number, withinMs: number): Promise<Uint8Array | undefined> {
  if (!req.body || Number(req.headers.get('content-length') ?? 0) > most) return undefined;
  const reader = req.body.getReader(), pieces: Uint8Array[] = [];
  let size = 0, late = false;
  const timer = setTimeout(() => { late = true; void reader.cancel().catch(() => undefined); }, withinMs); // wait-reason: a sender that never ends its form holds no place here
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (late) return undefined;
      if (done) return Buffer.concat(pieces);
      size += value.byteLength;
      if (size > most) { void reader.cancel().catch(() => undefined); return undefined; }
      pieces.push(value);
    }
  } catch { return undefined; } finally { clearTimeout(timer); }
}

/** The ticket of a form that the member server's own page sent, and of nothing else. */
export async function arrivalTicket(req: Request): Promise<string | undefined> {
  if (req.method !== 'POST' || req.url.includes('?') || req.headers.get('origin') !== enrollmentPolicy.memberOrigin) return undefined;
  if (!/^application\/x-www-form-urlencoded\s*(?:;\s*charset=utf-8\s*)?$/i.test(req.headers.get('content-type') ?? '')) return undefined;
  const body = await smallBody(req, enrollmentPolicy.arrivalBodyBytes, enrollmentPolicy.arrivalBodyMs);
  const fields = body ? [...new URLSearchParams(new TextDecoder().decode(body))] : [];
  const [name, ticket] = fields.length === 1 ? fields[0]! : [];
  return name === 'ticket' && ticket?.startsWith(WEBCHAT_TICKET_START) && /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(ticket) ? ticket : undefined;
}

/** The new kind of ticket is taken from a form only. The computer cannot tell, because it gets both kinds in the same shape. */
export function arrivalInAddress(req: Request): boolean {
  const url = new URL(req.url);
  return url.pathname === ARRIVAL_PATH && url.searchParams.getAll('handoff-token').some((ticket) => ticket.startsWith(WEBCHAT_TICKET_START));
}

/** What the computer gets inside its sealed line. No cookie, no credential and no Origin of the browser goes along: the ticket alone decides. */
export function arrivalForComputer(req: Request, ticket: string): Request {
  const headers = new Headers(req.headers);
  for (const name of ['cookie', 'authorization', 'sec-websocket-protocol', 'origin', 'referer', 'content-type', 'content-length', 'content-encoding', 'transfer-encoding']) headers.delete(name);
  const url = new URL(req.url);
  url.search = new URLSearchParams({ 'handoff-token': ticket }).toString();
  return new Request(url, { method: 'GET', headers, signal: req.signal });
}

/** What a computer says that is too old for this ticket, or older than the key it was signed with. A newer one never says it of a right ticket. */
const TOO_OLD = ['webchat-handoff-unknown', 'webchat-handoff-invalid-signature', 'webchat-handoff-unknown-key'];

/** Only the computer's own «come in» goes to the browser; whatever else it says becomes a refusal.
 * «Update» is said only to somebody whose ticket the member server really signed for this address; a stranger learns nothing. */
export async function arrivalAnswer(answer: Response, ticket: string, handle: string): Promise<Response> {
  if (answer.status === 303 && answer.headers.get('location') === '/app/chat/' && answer.headers.getSetCookie().length) {
    const headers = new Headers(answer.headers);
    headers.set('cache-control', 'no-store'); headers.set('referrer-policy', 'no-referrer');
    return new Response(null, { status: 303, headers });
  }
  const checked = answer.status === 401 ? checkWebChatTicket(ticket, Date.now()) : undefined;
  if (!checked?.ok || checked.ticket.handle !== handle) {
    void answer.body?.cancel().catch(() => undefined);
    return arrivalRefused();
  }
  const said = await answer.json().catch(() => null) as { error?: unknown } | null;
  return arrivalRefused(typeof said?.error === 'string' && TOO_OLD.includes(said.error));
}
