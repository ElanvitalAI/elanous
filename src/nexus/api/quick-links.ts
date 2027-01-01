import { QuickLinks, InvalidQuicklink } from '../../quick/links.js';
import { QUICK_LINKS_PATH } from './rest-route-paths.js';

const headers = { 'access-control-allow-origin': '*', 'cache-control': 'no-store' };
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers });

/** Owner authentication is enforced by the Nexus router. */
export async function handleQuickLinks(req: Request, configDir: string): Promise<Response> {
  const store = new QuickLinks(configDir), path = new URL(req.url).pathname;
  try {
    if (path === QUICK_LINKS_PATH && req.method === 'GET') return reply({ links: store.list() });
    if (req.method !== 'POST' && req.method !== 'DELETE') return reply({ error: 'method-not-allowed' }, 405);
    let body: unknown;
    try { body = await req.json(); } catch { return reply({ error: 'invalid' }, 400); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return reply({ error: 'invalid' }, 400);
    const data = body as Record<string, unknown>;
    if (path === QUICK_LINKS_PATH && req.method === 'POST') return reply({ saved: true, ...store.save(data.keyword, data.title, data.url) });
    if (path === QUICK_LINKS_PATH && req.method === 'DELETE' && typeof data.keyword === 'string' && data.keyword) { store.delete(data.keyword); return reply({ deleted: true }); }
    if (path === `${QUICK_LINKS_PATH}/fill` && req.method === 'POST' && typeof data.keyword === 'string' && data.keyword) {
      if (!data.values || typeof data.values !== 'object' || Array.isArray(data.values) || Object.values(data.values).some(v => typeof v !== 'string')) return reply({ error: 'invalid' }, 400);
      const result = store.fill(data.keyword, data.values as Record<string, string>);
      return result ? reply(result) : reply({ error: 'not-found' }, 404);
    }
    return reply({ error: 'invalid' }, 400);
  } catch (error) {
    if (error instanceof InvalidQuicklink) return reply({ error: 'invalid' }, 400);
    return reply({ error: 'quicklinks-unavailable', file: 'quicklinks.json' }, 503);
  }
}
