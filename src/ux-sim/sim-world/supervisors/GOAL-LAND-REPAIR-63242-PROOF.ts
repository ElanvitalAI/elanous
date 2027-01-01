import assert from 'node:assert/strict';
import { join } from 'node:path';
import { appLinkDoor } from '../../../nexus/api/app-link.js';
import { makeDesignLink } from '../../../nexus/api/design-link.js';
import type { SimWorldScenario } from '../types.js';

export async function exerciseAppLink(root: string): Promise<void> {
  const sent: { method: string; role: string | null; body: string }[] = [];
  const door = { trusted: true, dir: root, apps: async (req: Request) => {
    sent.push({ method: req.method, role: req.headers.get('x-elanous-link-role'), body: await req.text() });
    return new Response('ok');
  } };
  async function cookie(look: boolean): Promise<string> {
    const link = makeDesignLink({ folder: '', app: 'listen', look }, root);
    const response = await appLinkDoor(new Request(`https://example.test/app-link/${link.key}`), door);
    assert.equal(response?.status, 303);
    const value = response?.headers.get('set-cookie');
    assert.ok(value);
    return value.split(';')[0]!;
  }
  const address = 'https://example.test/v1/instant-apps/listen/comments';
  const writable = await cookie(false);
  const get = await appLinkDoor(new Request(address, { headers: { cookie: writable } }), door);
  assert.equal(get?.status, 200);
  const post = await appLinkDoor(new Request(address, { method: 'POST', headers: { cookie: writable }, body: '{"text":"hello"}' }), door);
  assert.equal(post?.status, 200);
  const head = await appLinkDoor(new Request(address, { method: 'HEAD', headers: { cookie: writable } }), door);
  assert.equal(head?.status, 403);
  const readonly = await cookie(true);
  const denied = await appLinkDoor(new Request(address, { method: 'POST', headers: { cookie: readonly }, body: '{"text":"no"}' }), door);
  assert.equal(denied?.status, 403);
  assert.deepEqual(sent, [
    { method: 'GET', role: 'invited', body: '' },
    { method: 'POST', role: 'invited', body: '{"text":"hello"}' },
  ]);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-63242-PROOF',
  title: 'An app link forwards permitted comment requests',
  async run(ctx) {
    await exerciseAppLink(join(ctx.universeRoot, 'app-link'));
    return { ok: true };
  },
}];
