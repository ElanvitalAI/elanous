import { strict as assert } from 'node:assert';
import { Database } from 'bun:sqlite';
import { join } from 'node:path';
import { createMemberStore } from '../../../nexus/members/member-store.js';
import { createMembersApi } from '../../../nexus/members/members-api.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MEMBER-HANDLE-CHANGE-30D-2',
  title: 'Handle change revokes file space and requests relay pin',
  async run(ctx) {
    let now = Date.parse('2026-01-01T00:00:00Z');
    const path = join(ctx.universeRoot, 'handle-api.sqlite');
    const store = createMemberStore({ path, now: () => now });
    const pins: string[] = [];
    try {
      const member = store.register({ sub: 'scene-api', email: 'scene-api@example.test', emailVerified: true, name: 'Scene' }, { consents: { privacy: 'v1', terms: 'v1' } });
      const api = createMembersApi({ store, now: () => now, google: { redirectUri: 'https://nexus.example.test/v1/members/oauth/google/callback' } as never, successRedirectUri: 'https://nexus.example.test/', webOrigin: 'https://nexus.example.test', pinPublicHandle: (handle) => { pins.push(handle); } });
      let token = member.session.token;
      const put = (handle: string) => api.handle(new Request('https://nexus.example.test/v1/members/handle', { method: 'PUT', headers: { cookie: `__Host-elanous_member_session=${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ handle }) }));
      assert.equal((await put('sceneorigin'))?.status, 200);
      now += 30 * 24 * 60 * 60 * 1000;
      token = store.createSession(member.id).token;
      assert.equal((await put('scenenew'))?.status, 200);
      assert.deepEqual(pins, ['sceneorigin', 'scenenew']);
      const db = new Database(path);
      try {
        assert.deepEqual(db.query('SELECT status, revoked_reason FROM member_file_spaces WHERE handle = ?').get('sceneorigin'), { status: 'revoked', revoked_reason: 'handle-changed' });
        assert.equal((db.query('SELECT retired FROM member_public_user_slugs WHERE user_slug = ?').get('sceneorigin') as { retired: number }).retired, 1);
      } finally { db.close(); }
      ctx.recorder.event('member-handle.pin-requested', { oldSpaceRevoked: true, newPinRequested: true });
      return { ok: true };
    } finally { store.close(); }
  },
}];
