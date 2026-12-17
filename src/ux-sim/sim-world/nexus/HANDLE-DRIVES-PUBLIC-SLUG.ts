import { strict as assert } from 'node:assert';
import { Database } from 'bun:sqlite';
import { join } from 'node:path';
import { createMemberStore } from '../../../nexus/members/member-store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HANDLE-DRIVES-PUBLIC-SLUG',
  title: 'A slot uses its owner’s handle after a single legacy migration',
  async run(ctx) {
    const path = join(ctx.universeRoot, 'members.sqlite');
    const store = createMemberStore({ path });
    const db = new Database(path, { readonly: true });
    try {
      const register = (name: string) => store.register({
        sub: name, email: name + '@example.test', emailVerified: true, name,
      }, { consents: { privacy: 'v1', terms: 'v1' } });
      const owner = register('scene-owner');
      const other = register('scene-other');
      const newcomer = register('scene-newcomer');
      const slot = store.ensureNativeAppSlotForMember(owner.id);
      assert.ok(slot);
      const ledger = db.query('SELECT user_slug, member_id, retired FROM member_public_user_slugs ORDER BY user_slug');

      store.claimHandle(other.id, 'sceneother');
      const before = ledger.all();
      assert.equal(store.publicUserSlugForApp(slot.appSlug), null);
      assert.throws(() => store.claimHandle(owner.id, 'sceneother', 'scenelegacy'), /already taken/);
      assert.deepEqual(ledger.all(), before);
      assert.equal(store.handleForMember(owner.id), null);

      store.claimHandle(owner.id, 'sceneowner', 'scenelegacy');
      const after = ledger.all();
      assert.equal(store.publicUserSlugForApp(slot.appSlug), 'sceneowner');
      assert.equal(store.memberForPublicUserSlug('scenelegacy'), null);
      assert.throws(() => store.claimHandle(newcomer.id, 'scenelegacy'), /already taken/);
      store.claimHandle(owner.id, 'sceneowner', 'secondfixture');
      assert.deepEqual(ledger.all(), after);
      assert.equal(store.handleAvailability('secondfixture', other.id).status, 'ok');
      ctx.recorder.event('member-handle.public-slot', { appSlug: slot.appSlug, before, after });
      return { ok: true };
    } finally {
      db.close();
      store.close();
    }
  },
}];
