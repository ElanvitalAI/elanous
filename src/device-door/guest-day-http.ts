import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { guestsOrUnknown } from './can-do.js';
import { guestOffers } from '../exec-requests/guest-graphs.js';
import type { InstalledGraph } from '../exec-requests/planner.js';
import { guestsOff, guestsOn, setGuestGraphs } from './guest-day.js';

/** Owner-only local control. Check authorization before even looking at the door or files. */
export async function handleGuestDay(req: Request, options: { root: string; authorize: () => boolean; offered: () => Promise<boolean>; /** Of a trial; absent: what is installed here. */ graphs?: () => Promise<readonly InstalledGraph[]> }): Promise<Response> {
  const answer = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
  if (!options.authorize()) return answer({ error: 'unauthorized' }, 401);
  if (!await options.offered()) return answer({ error: 'not-found' }, 404);
  const status = async () => {
    const state = guestsOrUnknown(options.root);
    let occasion = '';
    if (state === 'here') {
      try { occasion = readFileSync(join(options.root, 'occasion.txt'), 'utf8'); } catch { /* no occasion is available */ }
    }
    return { on: state !== 'none', unknown: state === 'unknown', occasion, graphs: await guestOffers(options.root, options.graphs) };
  };
  if (req.method === 'GET') return answer(await status());
  if (req.method !== 'POST') return answer({ error: 'method-not-allowed' }, 405);
  let body: unknown;
  try { body = await req.json(); } catch { return answer({ error: 'bad-request' }, 400); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return answer({ error: 'bad-request' }, 400);
  const m = body as Record<string, unknown>;
  if (m.graphs !== undefined) {
    // The owner chooses among what is shown to him; nothing else gets onto the list this way.
    const known = await guestOffers(options.root, options.graphs), ids = m.graphs;
    if (m.on !== undefined || !Array.isArray(ids) || !ids.every((id) => known.some((graph) => graph.id === id && (graph.fits || graph.on)))) return answer({ error: 'bad-request' }, 400);
    try { setGuestGraphs(options.root, [...new Set(ids as string[])]); return answer(await status()); } catch { return answer({ error: 'save-failed', ...await status() }, 500); }
  }
  if (typeof m.on !== 'boolean' || (m.on && (typeof m.occasion !== 'string' || !m.occasion.trim() || m.occasion.length > 200))) return answer({ error: 'bad-request' }, 400); // not-policy: bound the occasion line
  try {
    if (m.on) guestsOn(options.root, m.occasion as string);
    else if (guestsOrUnknown(options.root) !== 'none') guestsOff(options.root);
    return answer(await status());
  } catch { return answer({ error: 'save-failed', ...await status() }, 500); }
}
