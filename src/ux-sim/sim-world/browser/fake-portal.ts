import { readFileSync } from 'node:fs';
import facts from '../../worlds/browser-fleet-facts.yaml';

/** One isolated, in-memory expense portal per SimKit run. */
export function hostExpensePortal() {
  const rows: { name: string; action: string }[] = [];
  const html = readFileSync(new URL('./fake-portal.html', import.meta.url), 'utf8');
  const server = Bun.serve({
    hostname: facts.portal_bind_host,
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      if (request.method === 'GET' && path === '/') {
        return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } });
      }
      if (request.method === 'POST' && path === '/expenses') {
        const form = await request.formData();
        const name = form.get('name'), action = form.get('action');
        if (typeof name !== 'string' || !name.trim() || !['preview', 'next'].includes(String(action))) {
          return Response.json({ error: 'Enter an expense description and choose an action.' }, { status: 400 });
        }
        rows.push({ name, action: String(action) });
        return Response.json({ status: action === 'next' ? 'saved' : 'preview', count: rows.length });
      }
      return new Response('Not found', { status: 404 });
    },
  });
  return { url: server.url.href, rows, stop: () => server.stop(true) };
}
