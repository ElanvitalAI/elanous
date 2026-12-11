import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { createMemberStore } from '../../../nexus/members/member-store.js';
import { openRouterKeysClient } from '../../../kit/compute-grant/llm-keys.js';
import { loadGrantPolicy } from '../../../kit/compute-grant/policy.js';
import type { SimWorldScenario } from '../types.js';

const cell = 'EVENT-CODE-API-KEY-GRANT';
const missing = 'desktop redemption and provider configuration are unmeasured';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: cell,
  title: 'Member event code issues a limited provider key',
  async run(ctx) {
    const now = () => Date.parse('2026-12-11T12:00:00Z');
    const store = createMemberStore({ path: join(ctx.universeRoot, 'members.sqlite'), now });
    const policy = loadGrantPolicy();
    const spec = policy.llmKeys.openrouter;
    assert.ok(spec);
    let issued = 0;
    const client = openRouterKeysClient('sim-management', { apiBase: spec.apiBase, fetch: async (_url, init) => {
      assert.equal(init.method, 'POST');
      const body = JSON.parse(String(init.body));
      assert.equal(body.expires_at, '2026-12-11T14:59:59.000Z');
      assert.ok(body.limit > 0);
      issued++;
      return Response.json({ key: 'sim-key', data: { hash: 'sim-hash' } });
    } });
    try {
      store.provisionEventCode({ code: 'LECTURE', maxUses: Number.MAX_SAFE_INTEGER, startsAt: '2026-12-11T00:00:00Z', endsAt: '2026-12-12T00:00:00Z', benefitKind: 'api-key-grant' });
      const member = store.register({ sub: 'scene', email: 'scene@example.test', emailVerified: true, name: 'Scene' }, { consents: { privacy: 'v1', terms: 'v1' } });
      const result = await store.redeemEventApiKey({ code: 'LECTURE', memberId: member.id, issuer: client, policy });
      assert.equal(result.ok, true);
      assert.equal(issued, 1);
      assert.deepEqual(await store.redeemEventApiKey({ code: 'LECTURE', memberId: member.id, issuer: client, policy }), { ok: false, reason: 'already-redeemed' });
      ctx.recorder.event('event-code.member-issuance', { issued: true, duplicate: 'already-redeemed' });
      return { ok: false, diff: missing, reason: missing };
    } finally { store.close(); }
  },
}];
