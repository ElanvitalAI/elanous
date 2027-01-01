import { COPIED_THINGS_PATH } from './rest-route-paths.js';
import { CopiedThingsService } from '../../quick/copied.js';

const headers = { 'access-control-allow-origin': '*', 'cache-control': 'no-store' };
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers });

/** Owner/phone-key authenticated route for the persistent computer clipboard history. */
export async function handleQuickCopied(req: Request, _root: string, service: CopiedThingsService): Promise<Response> {
  if (new URL(req.url).pathname !== COPIED_THINGS_PATH) return reply({ error: 'not-found' }, 404);
  if (req.method === 'GET') return reply(service.snapshot());
  if (req.method === 'DELETE') {
    const id = new URL(req.url).searchParams.get('id') ?? undefined;
    return reply(service.delete(id));
  }
  if (req.method === 'POST') {
    try {
      const body = await req.json() as Record<string, unknown>;
      if (typeof body.fromPhone === 'string') {
        const result = await service.fromPhone(body.fromPhone);
        return result === 'ok' ? reply({ ok: true }) : reply({ error: result }, result === 'secret' || result === 'invalid' ? 400 : 503);
      }
      if (typeof body.enabled === 'boolean') return reply(service.setEnabled(body.enabled, body.clear === true));
      if (body.noticeRead === true) return reply(service.noticeRead());
      if (typeof body.id === 'string' && typeof body.pinned === 'boolean') return reply(service.pin(body.id, body.pinned));
      return reply({ error: 'invalid' }, 400);
    } catch { return reply({ error: 'invalid' }, 400); }
  }
  return reply({ error: 'method-not-allowed' }, 405);
}

const services = new Map<string, CopiedThingsService>();
export const copiedThingsServiceFor = (root: string): CopiedThingsService => {
  let service = services.get(root);
  if (!service) { service = new CopiedThingsService(root); services.set(root, service); }
  return service;
};
export const stopCopiedThingsServiceFor = (root?: string): void => {
  if (root !== undefined) {
    services.get(root)?.stop();
    services.delete(root);
    return;
  }
  for (const service of services.values()) service.stop();
  services.clear();
};
