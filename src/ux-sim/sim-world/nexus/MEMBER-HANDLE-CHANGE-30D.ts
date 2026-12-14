import { strict as assert } from 'node:assert';
import { Database } from 'bun:sqlite';
import { join } from 'node:path';
import { createMemberStore } from '../../../nexus/members/member-store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MEMBER-HANDLE-CHANGE-30D',
  title: 'Cooldown and reserved handle history',
  async run(ctx) {
    let clock = Date.parse('2026-01-01T00:00:00Z');
    const path = join(ctx.universeRoot, 'handle-change.sqlite');
    const store = createMemberStore({ path, now: () => clock });
    try {
      const register = (name: string) => store.register({ sub: name, email: `${name}@example.test`, emailVerified: true, name }, { consents: { privacy: 'v1', terms: 'v1' } });
      const owner = register('sceneowner');
      const other = register('sceneother');
      const handles = ['sceneone', 'scenetwo', 'scenethree', 'scenefour', 'scenefive', 'scenesix', 'sceneseven'];
      store.claimHandle(owner.id, handles[0]!);
      assert.throws(() => store.claimHandle(owner.id, handles[1]!), /2026-01-31T00:00:00.000Z/);
      clock += 30 * 24 * 60 * 60 * 1000 - 1;
      assert.throws(() => store.claimHandle(owner.id, handles[1]!), /2026-01-31T00:00:00.000Z/);
      clock -= 30 * 24 * 60 * 60 * 1000 - 1;
      for (const handle of handles.slice(1, -1)) {
        clock += 30 * 24 * 60 * 60 * 1000;
        assert.equal(store.claimHandle(owner.id, handle), handle);
      }
      clock += 30 * 24 * 60 * 60 * 1000;
      assert.equal(store.claimHandle(owner.id, handles.at(-1)!), handles.at(-1));
      for (const handle of handles.slice(0, -1)) assert.equal(store.handleAvailability(handle, other.id).status, 'taken');
      assert.equal(store.handleAvailability('Bad_Name', other.id).status, 'invalid');
      assert.equal(store.handleAvailability('admin', other.id).status, 'reserved');
      assert.deepEqual(store.handleClaims(), [{ memberId: owner.id, handle: handles.at(-1) }]);
      const db = new Database(path);
      try {
        assert.equal((db.query('SELECT count(*) AS n FROM member_public_user_slugs WHERE member_id = ? AND retired = 1').get(owner.id) as { n: number }).n, 6);
        assert.equal((db.query('SELECT status FROM member_file_spaces WHERE handle = ?').get(handles[0]) as { status: string }).status, 'revoked');
      } finally { db.close(); }
      ctx.recorder.event('member-handle.changed', { cooldown: true, retiredReserved: true, currentClaim: true });
      return { ok: true };
    } finally { store.close(); }
  },
}];
