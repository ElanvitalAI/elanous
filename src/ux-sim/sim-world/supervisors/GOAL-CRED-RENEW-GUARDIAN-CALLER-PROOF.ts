import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { createVaultStore } from '../../../nexus/config/secrets/vault/store.js';
import { flushCards, kitPorts, runDutyPlaybook } from '../../../kit/homeostasis/live.js';
import { setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes.js';
import type { SimWorldScenario } from '../types.js';

// Real guardian duty -> shipped playbook -> live renewal port -> renewal graph -> fake browser boundary.
// No processes are spawned: setsid/double-fork/sync-busy/reaper/windows/inherited-fd are not applicable.
export async function guardianRenewalProof(root: string, mutation = false, denyApproval = false) {
  const now = new Date('2026-12-21T12:00:00Z');
  const expiresAt = new Date(now.getTime() + 7 * 24 * 3600_000).toISOString();
  const vaultDir = join(root, 'vault');
  const ownerHost = hostname().split('.')[0]!;
  const id = 'site:renew.example:API_KEY', url = 'https://renew.example/issue';
  const calls: string[] = [], cards: string[] = [];
  const vault = createVaultStore({ vaultDir, now: () => now, emit: () => {}, writeAllowed: () => true,
    kek: { get: async () => Buffer.alloc(32), getOrCreate: async () => ({ kek: Buffer.alloc(32), created: false }) } });
  await vault.upsertMeta({ id, ownerHost, provider: 'fake', kind: 'static', expiresAt });
  await vault.upsertMeta({ id: 'site:future.example:key', ownerHost, provider: 'fake', kind: 'static',
    expiresAt: new Date(Date.parse(expiresAt) + 1).toISOString() });
  await vault.upsertMeta({ id: 'site:foreign.example:key', ownerHost: 'synthetic-foreign', provider: 'fake', kind: 'static', expiresAt });
  await vault.upsertMeta({ id: 'site:oauth.example:key', ownerHost, provider: 'fake', kind: 'oauth', expiresAt });
  await vault.upsertMeta({ id: 'site:manual.example:key', ownerHost, provider: 'fake', kind: 'static', expiresAt });
  writeFileSync(join(vaultDir, 'renewal-recipes.json'), JSON.stringify([{ name: id, url, selector: '#issued' }]));
  setDesktopBrowserDeps({ home: () => root, readDir: () => ['browser-bridge.json'],
    readText: () => JSON.stringify({ port: 1234, token: 'synthetic' }),
    fetchImpl: async (path, init) => {
      const action = path.split('/').at(-1)!;
      calls.push(action);
      const args = JSON.parse(String(init.body));
      if (action === 'state') return Response.json({ ok: true, approved: !denyApproval && args.secretRef === id });
      if (action === 'open') return Response.json({ ok: true, url: new URL(url).origin });
      if (action === 'capture' && args.secretRef === id) {
        await vault.putValue(id, 'synthetic-renewed-value');
        return Response.json({ ok: true, operation: 'capture', site: new URL(url).origin, secretRef: id });
      }
      return Response.json({ ok: false });
    } });
  try {
    const ports = kitPorts(root);
    ports.now = () => now;
    ports.creds = () => []; // Owner-managed OAuth homes are outside this isolated vault fixture.
    ports.card = (_key, body) => { cards.push(body); };
    const read = ports.readText;
    if (mutation) ports.readText = path => read(path)?.replace("map: { '*': renew }", "map: { '*': done }") ?? null;
    // Repeat before draining too: the graph's lock and expiry ledger must prevent double capture.
    for (let n = 0; n < 2; n++) runDutyPlaybook('guardian', 'credential-expiry', 'GUARDIAN', false, root, ports);
    await flushCards();
    runDutyPlaybook('guardian', 'credential-expiry', 'GUARDIAN', false, root, ports);
    await flushCards();
    const dir = join(vaultDir, 'renewals');
    const rows = existsSync(dir) ? readdirSync(dir).filter(f => f.endsWith('.json'))
      .map(f => JSON.parse(readFileSync(join(dir, f), 'utf8'))) : [];
    const seen = { calls, outcomes: rows.map(r => `${r.id}:${r.outcome}`).sort(),
      renewed: vault.list().find(item => item.id === id)!.generation > 0
        && (await vault.getValue(id)) === 'synthetic-renewed-value',
      handoffs: cards.filter(c => c.includes('site:manual.example:key')).length,
      leaked: JSON.stringify({ rows, cards }).includes('synthetic-renewed-value') };
    const want = { calls: ['state', 'open', 'capture'], outcomes: [
      'site:manual.example:key:repair', 'site:oauth.example:key:skipped', 'site:renew.example:API_KEY:stored',
    ], renewed: true, handoffs: 1, leaked: false };
    return { seen, want, ok: JSON.stringify(seen) === JSON.stringify(want) };
  } finally { await flushCards(); setDesktopBrowserDeps(null); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CRED-RENEW-GUARDIAN-CALLER-PROOF',
  title: 'Guardian automatically runs credential renewal seven days before expiry',
  async run(ctx) {
    const result = await guardianRenewalProof(join(ctx.universeRoot, 'guardian-renewal'));
    ctx.recorder.event('guardian-credential-renewal', result.seen);
    return result.ok ? { ok: true } : { ok: false, reason: 'Guardian renewal mismatch', diff: JSON.stringify(result) };
  },
}];
