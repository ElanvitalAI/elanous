/** DESIGN-LINK-BUTTON: the owner makes, lists and ends the phone links of a drawing board in the app. What a link opens is decided in
 *  design-link.ts; here it only ever looks. A member, a link and the AI's tools do not reach this path. */
import { DESIGN_LINK_MOST_DAYS, DESIGN_LINK_PATH, endDesignLink, listDesignLinks, makeDesignLink } from './design-link.js';
import { listDocs, readDoc } from '../../design/docs/doc-files.js';

export interface DesignLinkDesk {
  /** The folder of the boards the page shows, and the boards in it. */
  readonly place: () => Promise<{ readonly folder: string | null; readonly boards: readonly string[] }>;
  /** This computer on the private network, or null. */
  readonly base: () => Promise<string | null>;
  readonly dir?: string;
}
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });

export async function handleDesignLinks(req: Request, desk: DesignLinkDesk): Promise<Response> {
  const { folder, boards } = await desk.place();
  const open = () => listDesignLinks(desk.dir).filter((l) => !l.app && l.folder === folder);
  if (req.method === 'GET') {
    const board = new URL(req.url).searchParams.get('board');
    return json({ ok: true, links: open().filter((l) => !board || (l.docPaths === undefined && (!l.boards || l.boards.includes(board)))).map((l) => ({ id: l.id, look: l.look === true, every: !l.boards && !l.docPaths, ...(l.docs ? { docs: true } : {}), ...(l.docPaths ? { docPaths: l.docPaths } : {}), expiresAt: l.expiresAt })) });
  }
  if (req.method !== 'POST') return json({ ok: false, reason: 'method-not-allowed' }, 405);
  const body = await req.json().catch(() => null) as { action?: unknown; board?: unknown; days?: unknown; id?: unknown; docPaths?: unknown } | null;
  if (body?.action === 'end') return json({ ok: typeof body.id === 'string' && open().some((l) => l.id === body.id) && endDesignLink(body.id, desk.dir) });
  if (body?.action !== 'make' || !folder) return json({ ok: false, reason: 'no-such-board' }, 404);
  const selection = body.docPaths;
  if (selection === undefined) {
    if (typeof body.board !== 'string' || !boards.includes(body.board)) return json({ ok: false, reason: 'no-such-board' }, 404);
  } else {
    if (body.board !== undefined || !Array.isArray(selection) || !selection.length || !selection.every((p) => typeof p === 'string' && p.startsWith('docs/') && !p.includes('\\') && !p.split('/').some((part: string) => !part || part === '.' || part === '..')) || new Set(selection).size !== selection.length) return json({ ok: false, reason: 'invalid-selection' }, 400);
    const listed = await listDocs(folder);
    if (listed.more || selection.some((p) => !listed.files.some((f) => f.path === p))) return json({ ok: false, reason: 'invalid-selection' }, 400);
    for (const path of selection) if (!(await readDoc(folder, path)).ok) return json({ ok: false, reason: 'invalid-selection' }, 400);
  }
  const days = body.days;
  if (typeof days !== 'number' || !Number.isInteger(days) || days < 1 || days > DESIGN_LINK_MOST_DAYS) return json({ ok: false, reason: 'days' }, 400);
  const base = await desk.base();
  if (!base) return json({ ok: false, reason: 'no-private-network' }, 503);
  const made = makeDesignLink({ folder, ...(selection === undefined ? { boards: [body.board as string] } : { docPaths: selection as string[] }), look: true, days }, desk.dir), url = `${base}${DESIGN_LINK_PATH}${made.key}`;
  const { qrPng } = await import('../../kit/compute-grant/qr.js');
  return json({ ok: true, id: made.id, url, qr: `data:image/png;base64,${Buffer.from(qrPng(url)).toString('base64')}`, expiresAt: made.expiresAt });
}
