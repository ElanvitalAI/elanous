// Exercise the real app-card HTTP door with a paired simulated phone and an unpaired browser.
import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { createInstantAppStore } from '../../../instant-apps/store.js';
import { instantAppsPolicy } from '../../../instant-apps/abilities.js';
import { handleMyApps } from '../../../app-card/routes.js';
import type { AppCardSources } from '../../../app-card/list.js';
import { claimPhoneInvite, makePhoneInvite } from '../../../auth/phone-keys.js';
import type { FingerAsk } from '../../../auth/finger-proof.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { fingerPhone } from '../nexus/finger-phone.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPS-PHONE-PUBLISH-UNDO',
  title: 'Publish and undo with phone proof',
  async run(ctx) {
    for (const file of ['src/app-card/routes.ts', 'src/instant-apps/store.ts', 'src/auth/finger-proof.ts']) ctx.readProduct(file);
    const root = join(ctx.universeRoot, `phone-publish-${ctx.seed}`);
    setElanousConfigDir(root);
    try {
      const phone = fingerPhone();
      const invite = makePhoneInvite({ dir: root });
      const joined = claimPhoneInvite(invite.code, 'Phone', { dir: root, finger: phone.given.key });
      assert.ok(joined);
      const store = createInstantAppStore(join(root, 'instant-apps'), instantAppsPolicy());
      for (const word of ['one', 'two', 'three']) assert.equal(store.save('demo', 'Demo', `<html>${word}</html>`).ok, true);
      assert.equal(store.preview('demo', '<html>four</html>', 3).ok, true);
      const sha = store.read('demo')!.versions.find(v => v.n === 4)!.sha;
      const source = { root, host: { slugs: [] }, lifecycles: () => [] } as unknown as AppCardSources;
      const post = (action: string, body: object, authenticated = true) => handleMyApps(new Request(`http://localhost/v1/my-apps/page%3Ademo/${action}`, {
        method: 'POST', headers: authenticated ? { authorization: `Bearer ${joined.key}` } : {}, body: JSON.stringify(body),
      }), source);
      const version = { version: 4, base: 3, sha };
      const ask = async (action: string, body: object): Promise<FingerAsk> => {
        const response = await post(action, body);
        assert.equal(response.status, 422);
        const result = await response.json() as { ask: FingerAsk };
        assert.ok(result.ask);
        return result.ask;
      };
      const question = await ask('publish', version);
      assert.equal(question.text, `Publish page:demo, version 4, based on version 3, content ${sha}.`);
      const proof = phone.yes(question);
      assert.equal((await post('publish', { ...version, finger: proof }, false)).status, 403);
      assert.equal(store.page('demo'), '<html>three</html>');
      assert.equal((await post('publish', { ...version, finger: proof })).status, 200);
      assert.equal(store.page('demo'), '<html>four</html>');
      assert.equal((await post('publish', { ...version, finger: proof })).status, 422);
      const undoQuestion = await ask('rollback', {});
      const undoProof = phone.yes(undoQuestion);
      assert.equal((await post('rollback', { finger: undoProof }, false)).status, 403);
      assert.equal(store.page('demo'), '<html>four</html>');
      assert.equal((await post('rollback', { finger: undoProof })).status, 200);
      assert.equal(store.page('demo'), '<html>three</html>');
      assert.equal((await post('rollback', { finger: undoProof })).status, 422);
      assert.equal(store.page('demo'), '<html>three</html>');
      const expiring = await ask('publish', version);
      const expiredProof = phone.yes(expiring);
      const realNow = Date.now;
      try {
        Date.now = () => Date.parse(expiring.until);
        assert.equal((await post('publish', { ...version, finger: expiredProof })).status, 422);
      } finally { Date.now = realNow; }
      assert.equal(store.page('demo'), '<html>three</html>');
      const fresh = await ask('publish', version);
      assert.equal((await post('publish', { ...version, finger: phone.yes(fresh) })).status, 200);
      assert.equal(store.page('demo'), '<html>four</html>');
      ctx.recorder.event('phone.publish-undo', { version: 4, browser: 'refused', expired: 'refused', fresh: 'published' });
      return { ok: true };
    } finally { resetElanousConfigDir(); }
  },
}];
