// WORK-PARTS — the made pages of this computer and what visitors sent to them (src/works/*). Owner only, every one of them: the list
// has names and phone numbers. The published page never talks to this door; it talks to the member server.
//   GET  /v1/works                                   the made pages, newest first, each with the number of new entries
//   POST /v1/works            {html, title?}         the folder of this page (the same page again = the same folder)
//   GET  /v1/works/<id>                              the page's name, theme and parts
//   GET  /v1/works/<id>/page                         index.html as it is in the folder
//   PUT  /v1/works/<id>/part  {kind, …}              puts a part in, or changes the one of that kind → 422 {problems} in plain words
//   POST /v1/works/<id>/back                         the page and parts as before the last change; entries stay
//   POST /v1/works/<id>/close                        takes the page down; entries stay
//   POST /v1/works/<id>/open                         opens the page again
//   GET  /v1/works/<id>/entries[?part=]              the owner's list
//   POST /v1/works/<id>/entries/<entry> {state}      new | confirmed | cancelled
//   POST /v1/works/<id>/parts/<part>/send  {id, content, slots}   the page in the app sends (→ {answer})
//   GET  /v1/works/<id>/parts/<part>/taken           times that are taken → {slots, blocked}
//   POST /v1/works/<id>/parts/<part>/block {slots, on}   the owner closes or opens times by hand
import { debug } from '../../debug/log.js';
import type { EntryState } from '../../works/inbox.js';
import { listWorks, MAX_PAGE_BYTES, putPart, readPage, readWork, setWorkClosed, stepBack, withInbox, WORK_ID, workOfPage, type Work } from '../../works/works.js';

export const WORKS_PATH = '/v1/works';
export interface WorksDeps { readonly authorize: (req: Request) => boolean; readonly root: string }

const json = (body: unknown, status = 200): Response => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
const no = (error: string, status: number): Response => json({ error }, status);
const STATES: readonly EntryState[] = ['new', 'confirmed', 'cancelled'];

async function body(req: Request, max: number): Promise<Record<string, unknown> | null> {
  try {
    const text = await req.text();
    const v = text.length <= max ? JSON.parse(text) as unknown : null;
    return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null;
  } catch { return null; }
}
const view = (root: string, w: Work): Record<string, unknown> => ({ ...w.meta, closed: Boolean(w.meta.closed), parts: w.parts, newEntries: w.parts.length ? withInbox(root, w.meta.id, (i) => i.newCount()) : 0 });
const strings = (v: unknown): string[] | null => Array.isArray(v) && v.length <= 96 && v.every((x) => typeof x === 'string') ? v as string[] : null;
const closedSentence = (req: Request): string => /^ko(?:$|[-_,;])/i.test((req.headers.get('accept-language') ?? '').trim()) ? '지금은 페이지가 닫혀 있습니다.' : 'This page is closed right now.';

export async function handleWorks(req: Request, deps: WorksDeps): Promise<Response> {
  const url = new URL(req.url);
  const [id, what, key, act, ...more] = url.pathname.slice(WORKS_PATH.length).split('/').slice(1);
  if (!deps.authorize(req)) return (id && (what === 'close' || what === 'open') && !key && !more.length) ? no('no-such-work', 404) : no('unauthorized', 401);
  const { root } = deps;
  const m = req.method;
  if (!id) {
    if (m === 'GET') return json({ works: listWorks(root).map((w) => view(root, w)) });
    if (m !== 'POST') return no('method', 405);
    const b = await body(req, MAX_PAGE_BYTES * 2);
    if (typeof b?.html !== 'string') return no('html-needed', 400);
    try { return json(view(root, workOfPage(root, b.html, typeof b.title === 'string' ? b.title : undefined))); } catch (e) {
      debug.log('works.api', 'make-failed', { error: e instanceof Error ? e.message : String(e) });
      return no(e instanceof Error && e.message === 'not-a-whole-page' ? 'not-a-whole-page' : 'not-saved', e instanceof Error && e.message === 'not-a-whole-page' ? 400 : 500);
    }
  }
  const work = WORK_ID.test(id) && !more.length ? readWork(root, id) : null;
  if (!work) return no('no-such-work', 404);
  if (!what) return m === 'GET' ? json(view(root, work)) : no('method', 405);
  if (what === 'page' && !key) return m !== 'GET' ? no('method', 405)
    // opened by its bare address it stays a closed page: no scripts of it run beside the app
    : new Response(readPage(root, id), { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': 'sandbox', 'x-content-type-options': 'nosniff' } });
  if (what === 'part' && !key && m === 'PUT') {
    const b = await body(req, 64_000);
    if (!b) return no('body', 400);
    const r = await putPart(root, id, b);
    return r.ok ? json(view(root, r.work)) : json({ problems: r.problems }, 422);
  }
  if (what === 'back' && !key && m === 'POST') { const w = stepBack(root, id); return w ? json(view(root, w)) : no('nothing-to-take-back', 409); }
  if ((what === 'close' || what === 'open') && !key) {
    if (m !== 'POST') return no('method', 405);
    const updated = setWorkClosed(root, id, what === 'close');
    return updated ? json(view(root, updated)) : no('no-such-work', 404);
  }
  if (what === 'entries' && !key && m === 'GET') return json({ entries: withInbox(root, id, (i) => i.list(url.searchParams.get('part') ?? undefined)) });
  if (what === 'entries' && key && !act && m === 'POST') {
    const state = (await body(req, 1_000))?.state as EntryState;
    if (!STATES.includes(state)) return no('state', 400);
    const r = withInbox(root, id, (i) => i.setState(key, state));
    return r === 'done' ? json({ ok: true }) : no(r, r === 'missing' ? 404 : 409);
  }
  if (what === 'parts' && key) {
    const part = work.parts.find((p) => p.id === key);
    if (!part) return no('no-such-part', 404);
    if (act === 'taken' && m === 'GET') return json(withInbox(root, id, (i) => ({ slots: i.taken(part.id), blocked: i.blocked(part.id) })));
    const b = m === 'POST' ? await body(req, 32_000) : null;
    if ((act === 'send' || act === 'block') && m === 'POST' && !b) return no('body', 400);
    const slots = strings(b?.slots ?? []);
    if (act === 'send' && b) return slots && typeof b.id === 'string' ? json(withInbox(root, id, (i) => {
      const r = i.send(part, { id: b.id as string, content: b.content, slots });
      return r.answer === 'closed' && i.isClosed() ? { ...r, message: closedSentence(req) } : r;
    })) : no('body', 400);
    if (act === 'block' && b) return slots && typeof b.on === 'boolean' && part.kind === 'booking' ? json({ answer: withInbox(root, id, (i) => i.block(part.id, slots, b.on as boolean)) }) : no('body', 400);
  }
  return no('not-found', 404);
}
