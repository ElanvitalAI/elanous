import { join } from 'node:path';
import { QuickTextError, QuickTexts, readStamp } from '../../quick/texts.js';
import { QUICK_TEXTS_PATH } from './rest-route-paths.js';

const headers = { 'access-control-allow-origin': '*', 'cache-control': 'no-store' };
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers });

/** Owner-only routing is enforced by http-server before this handler. */
export async function handleQuickTexts(req: Request, root: string, configDir: string): Promise<Response> {
  let store: QuickTexts | undefined;
  try {
    const path = new URL(req.url).pathname;
    store = new QuickTexts(root, join(configDir, 'desktop', 'snippets.json'));
    if (path === QUICK_TEXTS_PATH && req.method === 'GET') return reply({ texts: store.list(), ...(store.migrationWarning ? { warning: store.migrationWarning } : {}) });
    if (req.method !== 'POST' && req.method !== 'DELETE') return reply({ error: 'method-not-allowed' }, 405);
    const body: unknown = await req.json();
    if (!body || typeof body !== 'object' || Array.isArray(body)) return reply({ error: 'invalid' }, 400);
    const data = body as Record<string, unknown>;
    if (path === QUICK_TEXTS_PATH && req.method === 'POST') { store.save(data.word, data.name, data.text); return reply({ saved: true }); }
    if (path === QUICK_TEXTS_PATH && req.method === 'DELETE' && typeof data.word === 'string') { store.delete(data.word); return reply({ deleted: true }); }
    if (path === `${QUICK_TEXTS_PATH}/expand` && req.method === 'POST' && typeof data.word === 'string') {
      const supplied = data.values;
      if (supplied !== undefined && (!supplied || typeof supplied !== 'object' || Array.isArray(supplied) || Object.values(supplied).some(v => typeof v !== 'string'))) return reply({ error: 'invalid' }, 400);
      if (data.clipboard !== undefined && typeof data.clipboard !== 'string') return reply({ error: 'invalid' }, 400);
      const at = data.at === undefined ? undefined : readStamp(data.at);
      if (at === null) return reply({ error: 'invalid' }, 400);
      const result = store.expand(data.word, (supplied ?? {}) as Record<string, string>, (data.clipboard ?? '') as string, at);
      return result ? reply(result) : reply({ error: 'not-found' }, 404);
    }
    return reply({ error: 'not-found' }, 404);
  } catch (error) {
    if (error instanceof QuickTextError) return error.code === 'secret' ? reply({ error: 'secret', message: 'Keep secret values in the vault.', vault: '/credentials' }, 400) : reply({ error: 'invalid' }, 400);
    if (error instanceof SyntaxError) return reply({ error: 'invalid' }, 400);
    return reply({ error: 'unavailable' }, 503);
  } finally { store?.close(); }
}
