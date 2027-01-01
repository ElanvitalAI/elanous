import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAppLifecycleStore } from './app-db.js';
import { createAppLifecycleEvent } from './app-lifecycle-ledger.js';
import { createAppArchiveRoute } from './app-archive.js';
import { loadNexusAppHost } from './app-host.js';
import { withAppPublishRenderEntry } from './app-publish.js';
import { withAppSourceLock } from './app-source-snapshot.js';

test('archive is owner-only, idempotent, durable and blocks the real host after restart', async () => {
  const root = mkdtempSync(join(tmpdir(), 'app-archive-'));
  const source = join(root, 'apps', 'notes');
  mkdirSync(join(source, 'out'), { recursive: true });
  writeFileSync(join(source, 'app.yaml'), 'apiVersion: elanous.app/v0\nslug: notes\ntitle: Notes\nfrontend:\n  kind: static-export\n  out: out\nroles:\n  public:\n    via: public-read\n');
  writeFileSync(join(source, 'out', 'index.html'), '<main>Notes</main>');
  const path = join(root, 'lifecycle.sqlite');
  let lifecycle = createAppLifecycleStore(path);
  lifecycle.ensureCreated(createAppLifecycleEvent({ appId: 'notes', action: 'created', environment: 'simulation', actor: 'system' }));
  let host = loadNexusAppHost(join(root, 'apps')).appHost;
  const bind = () => host.setArchiveResolver(slug => {
    const status = lifecycle.snapshot(slug)?.status;
    return status === 'trashed' || status === 'purged';
  });
  bind();
  const makeRoute = () => createAppArchiveRoute({ lifecycle, hasApp: id => host.slugs.includes(id),
    authorizeOwner: req => req.headers.get('authorization') === 'owner',
    withSourceLock: (id, run) => withAppSourceLock(id, source, run) });
  const request = (owner = true) => new Request('http://nexus.invalid/v1/apps/notes/archive', { method: 'POST', ...(owner ? { headers: { authorization: 'owner' } } : {}) });
  const get = async () => (await host.handle(new Request('http://nexus.invalid/', { headers: { host: 'notes.app.localhost' } })))!.status;
  try {
    expect(await get()).toBe(200);
    expect((await makeRoute()(request(false)))?.status).toBe(401);
    const responses = await Promise.all([makeRoute()(request()), makeRoute()(request())]);
    expect(responses.map(response => response?.status)).toEqual([200, 200]);
    expect(lifecycle.events('notes').filter(event => event.action === 'trashed')).toHaveLength(1);
    expect(await get()).toBe(404);
    const wrapped = withAppPublishRenderEntry(host, { handleShareRequest: () => new Response('public share'), handleApiRequest: async () => undefined });
    const shared = await wrapped.handle(new Request('http://nexus.invalid/share/example', { headers: { host: 'notes.app.localhost' } }));
    expect(shared?.status).toBe(404);
    host.close(); lifecycle.close();
    lifecycle = createAppLifecycleStore(path);
    host = loadNexusAppHost(join(root, 'apps')).appHost;
    bind();
    expect(await get()).toBe(404);
    expect((await makeRoute()(request()))?.status).toBe(200);
    expect(lifecycle.events('notes').filter(event => event.action === 'trashed')).toHaveLength(1);
  } finally { host.close(); lifecycle.close(); rmSync(root, { recursive: true, force: true }); }
});
