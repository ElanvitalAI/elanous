import { getSecretAsync } from '../nexus/config/secrets/index.js';

/** A read-only mailbox connection. A message body is requested only after its headers match. */
export interface MailHeader { readonly id: string; readonly sender: string; readonly subject: string; /** When the mailbox got it, in milliseconds. */ readonly at: number; /** Google itself confirmed that it is from the sender's domain. Anybody can write any sender. */ readonly proven: boolean }
export interface MailPort {
  /** The heads of what this sender wrote since that moment, and of nothing else in the mailbox. */
  from(connection: string, sender: string, since: number): Promise<readonly MailHeader[]>;
  /** Its words, line by line; '' when it has none, null when it is gone. */
  body(connection: string, id: string): Promise<string | null>;
  /** The address of the mailbox, to tell two apart. */
  name(connection: string): Promise<string>;
}

interface GmailPart { mimeType?: string; body?: { data?: string }; parts?: GmailPart[]; headers?: { name?: string; value?: string }[] }
interface GmailMessage { id?: string; internalDate?: string; payload?: GmailPart }
const ME = 'https://gmail.googleapis.com/gmail/v1/users/me', API = `${ME}/messages`;
const ID = /^[A-Za-z0-9_-]+$/;
const TIMEOUT_MS = 15_000; // not-policy: a stalled external mailbox must not hold the poll forever
const TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';

const SIGNS: Readonly<Record<string, string>> = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
/** The words a person sees on the page of a mail, a line for each block. Only named beginnings of lines are looked for in it; it is shown nowhere. */
export function linesOfPage(page: string): string {
  return page.replace(/<(style|script|head)\b[\s\S]*?<\/\1\s*>/giu, '').replace(/<!--[\s\S]*?-->/gu, '').replace(/[\r\n]+/gu, ' ')
    .replace(/<(?:br|\/p|\/div|\/tr|\/li|\/h[1-6]|\/table)\b[^>]*>/giu, '\n').replace(/<[^>]*>/gu, ' ')
    .replace(/&(?:#(\d{1,7})|(\w{2,4}));/gu, (whole, code: string | undefined, name: string | undefined) => code ? (Number(code) <= 0x10ffff ? String.fromCodePoint(Number(code)) : '') : SIGNS[name!] ?? whole)
    .split('\n').map((row) => row.replace(/\s+/gu, ' ').trim()).filter(Boolean).join('\n');
}

/** What Google's own receiving server wrote on top of the mail: dmarc passed for this domain, or a signature of this very domain is good. Everything that a
 *  sender could have put into it stands in quotes or brackets and counts for nothing; what does not read cleanly is no proof. */
export function provenBy(result: string, sender: string): boolean {
  const domain = sender.slice(sender.lastIndexOf('@') + 1).toLowerCase();
  let plain = result.replace(/\\./gu, '').replace(/"[^"]*"/gu, ' ');
  for (let last = ''; last !== plain;) { last = plain; plain = plain.replace(/\([^()]*\)/gu, ' '); }
  if (!domain || /["()]/u.test(plain)) return false;
  const [server, ...checks] = plain.toLowerCase().split(';').map((one) => one.trim().split(/\s+/u));
  if (server?.[0] !== 'mx.google.com') return false;
  const dmarc = checks.filter(([what]) => what?.startsWith('dmarc='));
  if (dmarc.length) return dmarc.length === 1 && dmarc[0]![0] === 'dmarc=pass' && dmarc[0]!.includes(`header.from=${domain}`);
  return checks.some(([what, ...of]) => what === 'dkim=pass' && of.some((one) => one === `header.d=${domain}` || /^header\.i=[^@]*@/u.test(one) && one.slice(one.indexOf('@') + 1) === domain));
}

/** Gmail read-only API. The connection is a vault secret ID containing an OAuth access token with gmail.readonly scope.
 * Calls use a fixed Google endpoint, never change mail, and never include tokens or responses in errors. */
export function createGmailMailPort(deps: { secret?: (id: string) => Promise<string | undefined>; fetch?: (input: string, init?: RequestInit) => Promise<Response> } = {}): MailPort {
  const secret = deps.secret ?? getSecretAsync, request = deps.fetch ?? fetch;
  const refreshes = new Map<string, Promise<string>>();
  const cache = new Map<string, { raw: string; token: string; until: number }>();
  async function accessToken(connection: string): Promise<string> {
    const raw = await secret(connection);
    if (!raw || /[\r\n]/.test(raw)) throw new Error('mailbox unavailable');
    if (!raw.startsWith('{')) return raw;
    const cached = cache.get(connection);
    if (cached?.raw === raw && cached.until > Date.now()) return cached.token;
    cache.delete(connection);
    let data: unknown;
    try { data = JSON.parse(raw); } catch { throw new Error('mailbox unavailable'); }
    if (!data || typeof data !== 'object') throw new Error('mailbox unavailable');
    const credentials = data as Record<string, unknown>;
    if (credentials.type !== 'gmail-oauth-refresh' || typeof credentials.client_id !== 'string' || !credentials.client_id || typeof credentials.client_secret !== 'string' || !credentials.client_secret || typeof credentials.refresh_token !== 'string' || !credentials.refresh_token) throw new Error('mailbox unavailable');
    const previous = refreshes.get(connection);
    if (previous) return previous;
    const pending = (async () => {
      const response = await request(TOKEN_ENDPOINT, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'refresh_token', client_id: credentials.client_id as string, client_secret: credentials.client_secret as string, refresh_token: credentials.refresh_token as string }), signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!response.ok) throw new Error('mailbox unavailable');
      const result: unknown = await response.json();
      if (!result || typeof result !== 'object' || typeof (result as { access_token?: unknown }).access_token !== 'string' || !(result as { access_token: string }).access_token || /[\r\n]/.test((result as { access_token: string }).access_token)) throw new Error('mailbox unavailable');
      const token = (result as { access_token: string }).access_token, expires = (result as { expires_in?: unknown }).expires_in;
      if (typeof expires === 'number' && Number.isFinite(expires) && expires > 60) cache.set(connection, { raw, token, until: Date.now() + (expires - 60) * 1000 }); // not-policy: refresh one minute before the provider's expiry
      return token;
    })();
    refreshes.set(connection, pending);
    try { return await pending; } finally { if (refreshes.get(connection) === pending) refreshes.delete(connection); }
  }
  /** undefined: what was asked for is not there (any more). */
  async function get(connection: string, address: string): Promise<unknown> {
    const token = await accessToken(connection);
    const response = await request(address, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (response.status === 404) return undefined;
    if (!response.ok) throw new Error('mailbox unavailable');
    return response.json();
  }
  const message = async (connection: string, id: string, format: 'metadata' | 'full'): Promise<GmailMessage | null> => {
    if (!ID.test(id)) throw new Error('mailbox unavailable');
    const extra = format === 'metadata' ? '&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Authentication-Results' : '';
    const data = await get(connection, `${API}/${id}?format=${format}${extra}`);
    if (data === undefined) return null;
    if (!data || typeof data !== 'object' || (data as GmailMessage).id !== id || !(data as GmailMessage).payload) throw new Error('mailbox unavailable');
    return data as GmailMessage;
  };
  return {
    async from(connection, sender, since) {
      const result: MailHeader[] = [], pages = new Set<string>(), ids = new Set<string>();
      let page = '';
      do {
        if (pages.has(page)) throw new Error('mailbox unavailable');
        pages.add(page);
        const data = await get(connection, `${API}?maxResults=100&q=${encodeURIComponent(`from:${sender} after:${Math.floor(since / 1000)}`)}${page ? `&pageToken=${encodeURIComponent(page)}` : ''}`);
        if (!data || typeof data !== 'object') throw new Error('mailbox unavailable');
        const list = data as { messages?: { id?: unknown }[]; nextPageToken?: unknown };
        if ((list.messages !== undefined && !Array.isArray(list.messages)) || (list.nextPageToken !== undefined && (typeof list.nextPageToken !== 'string' || !list.nextPageToken))) throw new Error('mailbox unavailable');
        for (const item of list.messages ?? []) {
          if (!item || typeof item.id !== 'string' || !ID.test(item.id)) throw new Error('mailbox unavailable');
          if (ids.has(item.id)) continue;
          ids.add(item.id);
          const read = await message(connection, item.id, 'metadata');
          if (!read) continue; // deleted since the list
          const headers = read.payload?.headers, at = Number(read.internalDate);
          if (!Array.isArray(headers) || !Number.isFinite(at)) throw new Error('mailbox unavailable');
          const find = (name: string): string => headers.find((h) => h.name?.toLowerCase() === name)?.value ?? '';
          const from = find('from').trim(), bracket = from.match(/<([^<>]+)>\s*$/);
          const sentBy = bracket ? bracket[1]!.trim() : from;
          result.push({ id: item.id, sender: sentBy, subject: find('subject'), at, proven: provenBy(find('authentication-results'), sentBy) });
        }
        page = (list.nextPageToken as string | undefined) ?? '';
      } while (page);
      return result;
    },
    async body(connection, id) {
      const read = await message(connection, id, 'full');
      if (!read) return null;
      const part = (one: GmailPart, type: string): string | undefined => {
        if (one.mimeType === type && typeof one.body?.data === 'string') return Buffer.from(one.body.data, 'base64url').toString('utf8');
        for (const child of one.parts ?? []) { const found = part(child, type); if (found !== undefined) return found; }
        return undefined;
      };
      const page = () => { const found = part(read.payload!, 'text/html'); return found === undefined ? '' : linesOfPage(found); };
      return part(read.payload!, 'text/plain')?.trim() || page(); // many shops send only a page, or an empty text beside it
    },
    async name(connection) {
      const read = await get(connection, `${ME}/profile`), name = read && typeof read === 'object' ? (read as { emailAddress?: unknown }).emailAddress : undefined;
      if (typeof name !== 'string' || !name) throw new Error('mailbox unavailable');
      return name;
    },
  };
}

export const gmailMailPort = createGmailMailPort();
