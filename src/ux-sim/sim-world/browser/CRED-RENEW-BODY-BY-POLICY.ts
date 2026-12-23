import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createVaultStore } from '../../../nexus/config/secrets/vault/store.js';
import { renewExpiringHandles } from '../../../res-policy/credential-renewal.js';
import { DEFAULT_RES_POLICY } from '../../../res-policy/policy.js';
import { setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes.js';
import policy from '../../../../graphs/policies/credential-renewal.yaml';
import { proveRenewalBody } from '../supervisors/GOAL-CRED-RENEW-BODY-BY-POLICY-PROOF.js';
import type { SimWorldScenario } from '../types.js';

async function run(root: string) {
  await proveRenewalBody(root);
  const dir2fa = mkdtempSync(join(root, 'renew-2fa-'));
  const now2fa = new Date('2026-12-21T12:00:00Z');
  const id2fa = 'site:renew.example:key';
  const actions: string[] = [];
  const cards2fa: string[] = [];
  const driver = (policy as { browser: { drivers: { id: string; instance: string }[] } }).browser.drivers[0]!;
  const vault2fa = createVaultStore({ vaultDir: dir2fa, now: () => now2fa, emit: () => {}, writeAllowed: () => true,
    kek: { get: async () => Buffer.alloc(32), getOrCreate: async () => ({ kek: Buffer.alloc(32), created: false }) } });
  try {
    await vault2fa.upsertMeta({ id: id2fa, ownerHost: 'sim', provider: 'fake', kind: 'static', expiresAt: now2fa.toISOString() });
    writeFileSync(join(dir2fa, 'renewal-recipes.json'), JSON.stringify([{ name: id2fa, url: 'https://renew.example/issue', selector: '#issued' }]));
    setDesktopBrowserDeps({ home: () => dir2fa, audit: () => {}, paneId: () => undefined,
      readDir: () => [driver.instance], readText: () => JSON.stringify({ port: 12000, token: 'synthetic' }),
      fetchImpl: async path => {
        const action = path.split('/').at(-1)!;
        actions.push(action);
        if (action === 'state') return Response.json({ ok: true, approved: true });
        if (action === 'open') return Response.json({ ok: true, url: 'https://renew.example', otpCode: true });
        if (action === 'handoff') return Response.json({ ok: true });
        throw new Error('Unexpected browser action');
      } });
    await renewExpiringHandles(dir2fa, 'sim', DEFAULT_RES_POLICY, now2fa, ({ body }) => { cards2fa.push(body); });
    assert.deepEqual(actions, ['state', 'open', 'handoff']);
    assert.equal(cards2fa.length, 1, '2FA requires a human card');
    const row = JSON.parse(readFileSync(join(dir2fa, 'renewals', readdirSync(join(dir2fa, 'renewals')).find(f => f.endsWith('.json'))!), 'utf8'));
    assert.equal(row.outcome, 'handoff');
  } finally { setDesktopBrowserDeps(null); rmSync(dir2fa, { recursive: true, force: true }); }

  for (const recipe of ['{broken', '[]']) {
    const dir = mkdtempSync(join(root, 'broken-recipe-'));
    const now = new Date('2026-12-21T12:00:00Z');
    const id = 'site:synthetic:key';
    const cards: string[] = [];
    const vault = createVaultStore({ vaultDir: dir, now: () => now, emit: () => {}, writeAllowed: () => true,
      kek: { get: async () => Buffer.alloc(32), getOrCreate: async () => ({ kek: Buffer.alloc(32), created: false }) } });
    try {
      await vault.upsertMeta({ id, ownerHost: 'sim', provider: 'fake', kind: 'static', expiresAt: now.toISOString() });
      writeFileSync(join(dir, 'renewal-recipes.json'), recipe);
      await renewExpiringHandles(dir, 'sim', DEFAULT_RES_POLICY, now, ({ body }) => { cards.push(body); });
      const rows = readdirSync(join(dir, 'renewals')).filter(f => f.endsWith('.json')).map(f => JSON.parse(readFileSync(join(dir, 'renewals', f), 'utf8')));
      assert.equal(cards.length, 1, 'broken or missing recipe must hand off');
      assert.ok(rows.some(row => row.outcome === 'repair'), 'broken or missing recipe must produce a repair row');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
}

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'CRED-RENEW-BODY-BY-POLICY',
  title: 'Expiry renewal chooses a policy body and hands off recipe failures',
  async run(ctx) {
    try { await run(ctx.universeRoot); ctx.recorder.event('credential-renewal', { synthetic: true }); return { ok: true }; }
    catch (error) { return { ok: false, diff: String(error) }; }
  },
}];
