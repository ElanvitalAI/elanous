import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInstantAppStore } from '../instant-apps/store.js';
import { instantAppsPolicy } from '../instant-apps/abilities.js';
import { handleMyApps } from './routes.js';
import { herePage } from '../app-places/here.js';
import type { AppCardSources } from './list.js';
import { claimPhoneInvite, makePhoneInvite } from '../auth/phone-keys.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { fingerPhone } from '../ux-sim/sim-world/nexus/finger-phone.js';
import type { FingerAsk } from '../auth/finger-proof.js';

test('a browser without a phone proof cannot publish a preview', async () => {
  const root = mkdtempSync(join(tmpdir(), 'phone-publish-'));
  try {
    const store = createInstantAppStore(join(root, 'instant-apps'), instantAppsPolicy());
    store.save('demo', 'Demo', '<html>old</html>');
    store.preview('demo', '<html>new</html>', 1);
    const sha = store.read('demo')!.versions[1]!.sha;
    const source = { root, host: { slugs: [] }, lifecycles: () => [] } as unknown as AppCardSources;
    const response = await handleMyApps(new Request('http://localhost/v1/my-apps/page%3Ademo/publish', {
      method: 'POST', body: JSON.stringify({ version: 2, base: 1, sha }),
    }), source);
    expect(response.status).toBe(403);
    expect(store.page('demo')).toBe('<html>old</html>');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a registered phone signs the exact preview once', async () => {
  const root = mkdtempSync(join(tmpdir(), 'phone-publish-signed-'));
  setElanousConfigDir(root);
  try {
    const phone = fingerPhone();
    const invite = makePhoneInvite({ dir: root });
    const joined = claimPhoneInvite(invite.code, 'Phone', { dir: root, finger: phone.given.key })!;
    const store = createInstantAppStore(join(root, 'instant-apps'), instantAppsPolicy());
    store.save('demo', 'Demo', '<html>old</html>');
    store.preview('demo', '<html>new</html>', 1);
    const sha = store.read('demo')!.versions[1]!.sha;
    const calls: string[] = [];
    const place = herePage(store, 'demo');
    const source = { root, host: { slugs: [] }, lifecycles: () => [], pagePlace: (slug: string) => {
      expect(slug).toBe('demo');
      return { ...place,
        publish: (...args: Parameters<typeof place.publish>) => { calls.push('publish'); return place.publish(...args); },
        rollback: (...args: Parameters<typeof place.rollback>) => { calls.push('rollback'); return place.rollback(...args); },
      };
    } } as unknown as AppCardSources;
    const post = (body: object) => handleMyApps(new Request('http://localhost/v1/my-apps/page%3Ademo/publish', {
      method: 'POST', headers: { authorization: `Bearer ${joined.key}` }, body: JSON.stringify(body),
    }), source);
    const version = { version: 2, base: 1, sha };
    const first = await post(version);
    expect(first.status).toBe(422);
    const ask = (await first.json() as { ask: FingerAsk }).ask;
    const finger = phone.yes(ask);
    expect((await post({ ...version, finger })).status).toBe(200);
    expect(store.page('demo')).toBe('<html>new</html>');
    expect((await post({ ...version, finger })).status).toBe(422);
    const undo = (body: object, authenticated = true) => handleMyApps(new Request('http://localhost/v1/my-apps/page%3Ademo/rollback', {
      method: 'POST', headers: authenticated ? { authorization: `Bearer ${joined.key}` } : {}, body: JSON.stringify(body),
    }), source);
    expect((await undo({}, false)).status).toBe(403);
    const question = await undo({});
    expect(question.status).toBe(422);
    const undoFinger = phone.yes((await question.json() as { ask: FingerAsk }).ask);
    expect((await undo({ finger: undoFinger })).status).toBe(200);
    expect(store.page('demo')).toBe('<html>old</html>');
    expect(calls).toEqual(['publish', 'rollback']);
    expect((await undo({ finger: undoFinger })).status).toBe(422);
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});
