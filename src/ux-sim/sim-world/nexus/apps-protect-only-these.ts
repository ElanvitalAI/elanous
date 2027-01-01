import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { startNexusHttpServer } from '../../../nexus/api/http-server.js';
import { NexusEventBus } from '../../../nexus/api/event-bus.js';
import { createNexusState } from '../../../nexus/state/state.js';
import { TabRegistry } from '../../../nexus/state/tab-registry.js';
import { loadNexusAppHost } from '../../../nexus/apps/app-host.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPS-PROTECT-ONLY-THESE',
  title: 'Named invitations grant and revoke app access',
  async run(ctx) {
    const apps = join(ctx.universeRoot, 'apps');
    const app = join(apps, 'notes');
    mkdirSync(join(app, 'out'), { recursive: true });
    writeFileSync(join(app, 'app.yaml'), 'apiVersion: elanous.app/v0\nslug: notes\ntitle: Notes\nfrontend:\n  kind: static-export\n  out: out\n');
    writeFileSync(join(app, 'out', 'index.html'), '<main>notes</main>');
    let clock = Date.UTC(2026, 0, 1);
    const loaded = loadNexusAppHost(apps, undefined, { dir: join(ctx.universeRoot, 'auth'), key: randomBytes(32).toString('hex'), now: () => clock });
    const host = loaded.appHost;
    const ownerKey = randomBytes(32).toString('hex');
    const state = createNexusState({ nexusVersion: 'test', phase: 'test' });
    const eventBus = new NexusEventBus();
    state.bus = eventBus;
    const picker = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() });
    const port = picker.port!;
    picker.stop(true);
    const server = startNexusHttpServer({ state, eventBus, registry: new TabRegistry(state), appHost: host,
      hostname: '127.0.0.1', startPort: port, portProbe: () => 'available',
      appCatalogRoot: ctx.universeRoot, appLifecycleSnapshots: () => [], metaApi: { bearerToken: ownerKey, noAuth: false } });
    const door = (method: string, tail = '', body?: unknown, credential: 'owner' | 'none' | 'wrong' = 'owner') => fetch(`${server.url}/v1/my-apps/hosted%3Anotes/people${tail}`, {
      method, headers: { ...(credential === 'none' ? {} : { authorization: `Bearer ${credential === 'owner' ? ownerKey : 'wrong'}` }), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(5000),
    });
    const enter = (link: string) => fetch(`${server.url}${new URL(link).pathname}${new URL(link).search}`, { headers: { host: `notes.app.localhost:${server.port}` }, redirect: 'manual', signal: AbortSignal.timeout(5000) });
    const visit = (cookie: string) => fetch(`${server.url}/`, { headers: { cookie, host: `notes.app.localhost:${server.port}` }, signal: AbortSignal.timeout(5000) });
    try {
      assert.deepEqual(loaded.issues, [], 'expected a mounted app');
      assert.equal((await door('GET', '', undefined, 'none')).status, 401, 'anonymous person must not list invitees');
      assert.equal((await door('POST', '', { name: 'Person C', days: 1 }, 'wrong')).status, 401, 'wrong credential must not issue an invitation');
      const first = await door('POST', '', { name: 'Person A', days: 2 });
      assert.equal(first.status, 201, 'first invitation should be created');
      const a = await first.json() as { id: string; link: string; expiresAt: string };
      assert.equal(a.expiresAt, '2026-01-03T00:00:00.000Z', 'invitation should expire after two days');
      const second = await door('POST', '', { name: 'Person B', days: 1 });
      assert.equal(second.status, 201, 'second invitation should be created');
      const b = await second.json() as { id: string; link: string };
      assert.equal((await door('POST', '', { name: 'Person C', days: 0 })).status, 400, 'zero-day invitations must be refused');
      let list = await (await door('GET')).json() as { people: Array<{ id: string; name: string; status: string; lastVisit: string | null }> };
      assert.deepEqual(list.people.map(p => [p.name, p.status, p.lastVisit]), [['Person A', 'invited', null], ['Person B', 'invited', null]], 'both invitees should be listed');
      const accepted = await enter(a.link);
      assert.equal(accepted.status, 303, 'first device should enter');
      const cookie = accepted.headers.get('set-cookie');
      assert.ok(cookie, 'first device should receive a cookie');
      const reused = await enter(a.link);
      assert.equal(reused.status, 401, 'second device should be refused the used invitation');
      assert.equal(await reused.text(), 'Invitation unavailable. Ask the owner for your own invitation.', 'second device should be asked to get its own invitation');
      clock += 1000;
      assert.equal((await visit(cookie)).status, 200, 'joined device should open the app');
      list = await (await door('GET')).json() as typeof list;
      assert.deepEqual(list.people.map(p => [p.name, p.status, p.lastVisit]), [['Person A', 'joined', '2026-01-01T00:00:01.000Z'], ['Person B', 'invited', null]], 'joined status and last visit should be visible');
      assert.equal((await door('DELETE', `/${a.id}`, undefined, 'none')).status, 401, 'anonymous person must not remove an invitee');
      assert.equal((await visit(cookie)).status, 200, 'refused removal must leave access intact');
      assert.equal((await door('DELETE', `/${a.id}`)).status, 200, 'owner should remove the joined person');
      assert.equal((await visit(cookie)).status, 401, 'removed person should be refused on the next request');
      list = await (await door('GET')).json() as typeof list;
      assert.deepEqual(list.people.map(p => p.id), [b.id], 'only the other invited person should remain');
      assert.equal((await door('DELETE', `/${a.id}`)).status, 404, 'removing twice must not remove another person');
      clock = Date.UTC(2026, 0, 2);
      assert.equal((await enter(b.link)).status, 401, 'invitation must be refused at the expiry instant');
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.message : String(error)); }
    finally { server.stop(); host.close(); }
  },
}];
