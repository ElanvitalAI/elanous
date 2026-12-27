// A page a member published is served by the member server, so it opens while the member's computer is off (MEMBER-WEB-PUBLISH).
// The relay only carries it: it says who is asking with the token it already shares with the member server, and never passes a cookie or a sign-in on.
import { debug } from '../debug/log.js';

export interface PublishedSitesOptions {
  readonly memberUrl: string;
  readonly token: string;
  readonly fetchImpl?: (url: string, init: RequestInit) => Promise<Response>;
  /** How long a page may take to start answering. */
  readonly timeoutMs: number;
}
const ASK = ['accept-language', 'content-type', 'if-none-match', 'range', 'user-agent'];
const ANSWER = ['accept-ranges', 'access-control-allow-origin', 'cache-control', 'content-length', 'content-range', 'content-security-policy', 'content-type', 'etag', 'location',
  'permissions-policy', 'referrer-policy', 'x-content-type-options', 'x-robots-tag'];

const away = () => new Response('<!doctype html><html lang="ko"><meta charset="utf-8"><title>잠시 뒤 다시 열어 주세요</title><p style="font:16px/1.6 system-ui;margin:15vh auto;max-width:32em;padding:0 20px">잠시 뒤 다시 열어 주세요.</p></html>',
  { status: 503, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'retry-after': '30' } });

export function createPublishedSites(options: PublishedSitesOptions): (req: Request, site: { user: string; app: string }, visitor: string) => Promise<Response> {
  const base = options.memberUrl.replace(/\/+$/, ''), ask = options.fetchImpl ?? fetch;
  return async (req, site, visitor) => {
    if (!['GET', 'HEAD', 'POST'].includes(req.method)) return new Response(null, { status: 405, headers: { allow: 'GET, HEAD, POST' } });
    const { pathname, search } = new URL(req.url);
    const headers = new Headers({ 'x-elanous-relay-key': options.token, 'x-elanous-visitor': visitor });
    for (const name of ASK) { const value = req.headers.get(name); if (value) headers.set(name, value); }
    // The wait ends when the answer starts; a long video may take longer than that.
    const stop = new AbortController(), timer = setTimeout(() => stop.abort(), options.timeoutMs);
    try {
      const answer = await ask(`${base}/v1/sites/${site.user}/${site.app}${pathname}${search}`, { method: req.method, headers, redirect: 'manual', signal: stop.signal,
        ...(req.method === 'POST' && req.body ? { body: req.body, duplex: 'half' } as RequestInit : {}) });
      const kept = new Headers();
      for (const name of ANSWER) { const value = answer.headers.get(name); if (value) kept.set(name, value); }
      return new Response(answer.body, { status: answer.status, headers: kept });
    } catch (error) {
      debug.log('relay.sites', 'member-server-silent', { reason: error instanceof Error ? error.name : 'unknown' });
      return away();
    } finally { clearTimeout(timer); }
  };
}

/** The address the edge proxy saw. It adds its own line last; anything before that was written by the visitor. */
export const visitorAddress = (req: Request, socket: string | undefined): string =>
  (socket && !/^(?:127\.|::1$|::ffff:127\.)/.test(socket) ? socket : req.headers.get('x-forwarded-for')?.split(',').at(-1)?.trim()) ?? '';
