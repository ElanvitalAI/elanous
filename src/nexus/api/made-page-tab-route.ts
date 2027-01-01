// CHAT-PAGE-OPENS-IN-BROWSER — the page of a chat card at an address of its own, so a browser tab can show it.
//   POST /v1/made-pages  {html, at?}   the owner's app hands over the page as its card shows it → {path}; `at` = the address it had before
//   GET  /made/<32 hex>                the page; no sign-in, because nobody can guess the address and it is gone when the app stops
// A page an AI wrote must never act as the person who opened it. The header puts it in a sandbox: it has no origin, so this app does not
// take it for its own screen (the same-origin pass), it reads no cookie or storage, loads from no address and sends no form.
import { randomBytes } from 'node:crypto';
import { debug } from '../../debug/log.js';
import { isWholePage, MAX_PAGE_BYTES } from '../../works/works.js';

export const MADE_PAGES_PATH = '/v1/made-pages';
export const MADE_PAGE_ADDRESS = /^\/made\/([0-9a-f]{32})$/;
/** Pages are kept in memory, the newest ones; a tab that is still open keeps showing its page after it is let go. */
const KEPT = 12;
/** `allow-forms` lets the page's own script answer «Send»; `form-action` still lets nothing leave. */
export const MADE_PAGE_HEADERS: Readonly<Record<string, string>> = {
  'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex',
  'content-security-policy': "sandbox allow-scripts allow-forms; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; "
    + "connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
};

interface Handed { readonly html?: unknown; readonly at?: unknown }
const pages = new Map<string, string>();
const json = (body: unknown, status = 200): Response => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

export async function handleMadePages(req: Request, authorize: (req: Request) => boolean): Promise<Response> {
  if (!authorize(req)) return json({ error: 'unauthorized' }, 401);
  if (req.method !== 'POST') return json({ error: 'method' }, 405);
  const text = await req.text();
  let body: Handed | null = null;
  try { body = text.length <= MAX_PAGE_BYTES * 2 ? JSON.parse(text) as Handed | null : null; } catch { /* said below */ }
  if (typeof body?.html !== 'string' || !isWholePage(body.html)) return json({ error: 'not-a-whole-page' }, 400);
  const before = typeof body.at === 'string' ? MADE_PAGE_ADDRESS.exec(body.at)?.[1] : undefined;
  const id = before && pages.has(before) ? before : randomBytes(16).toString('hex');
  pages.delete(id);
  pages.set(id, body.html);
  for (const old of pages.keys()) { if (pages.size <= KEPT) break; pages.delete(old); }
  debug.log('made-page.tab', 'opened', { again: id === before, chars: body.html.length });
  return json({ path: `/made/${id}` });
}

/** null: not such an address. */
export function madePageAt(method: string, pathname: string): Response | null {
  const id = MADE_PAGE_ADDRESS.exec(pathname)?.[1];
  if (!id) return null;
  if (method !== 'GET') return json({ error: 'method' }, 405);
  const html = pages.get(id);
  return html === undefined
    ? new Response('<!doctype html><meta charset="utf-8"><title>Elanous</title><p style="font:17px/1.6 system-ui;margin:3rem">이 페이지는 닫혔습니다. 채팅의 카드에서 다시 열어 주세요.<br>This page was closed. Open it again from its card in the chat.</p>', { status: 404, headers: MADE_PAGE_HEADERS })
    : new Response(html, { headers: MADE_PAGE_HEADERS });
}
