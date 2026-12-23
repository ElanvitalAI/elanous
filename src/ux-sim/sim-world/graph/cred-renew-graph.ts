// Synthetic expiry travels through the live patrol, graph, desktop gate and real vault.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createVaultStore } from '../../../nexus/config/secrets/vault/store.js';
import { defaultPatrolRunDeps, runResPatrol } from '../../../res-policy/patrol-run.js';
import { setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes.js';
import type { SimWorldScenario } from '../types.js';

async function exercise(root: string, mode: 'stored' | 'blocked' | 'repair-off') {
  const dir = join(root, 'vault');
  const now = new Date('2026-12-21T12:00:00Z');
  const id = 'site:renew.example:API_KEY';
  const value = 'synthetic-credential';
  const calls: string[] = [], cards: string[] = [];
  const vault = createVaultStore({ vaultDir: dir, now: () => now, emit: () => {}, writeAllowed: () => true,
    kek: { get: async () => Buffer.alloc(32), getOrCreate: async () => ({ kek: Buffer.alloc(32), created: false }) } });
  await vault.upsertMeta({ id, ownerHost: 'sim', provider: 'fake', kind: 'static', expiresAt: '2026-12-21T11:00:00Z' });
  writeFileSync(join(dir, 'renewal-recipes.json'), JSON.stringify([{ name: id, url: 'https://renew.example/issue', selector: '#issued' }]));
  setDesktopBrowserDeps({ home: () => root, readDir: () => ['browser-bridge.json'],
    readText: () => JSON.stringify({ port: 1234, token: 'fake' }),
    fetchImpl: async (path, init) => {
      const action = path.split('/').at(-1)!;
      calls.push(action);
      const args = JSON.parse(String(init.body));
      if (action === 'state') return Response.json({ ok: true, approved: mode !== 'blocked' && args.secretRef === id && args.selector === '#issued' });
      if (action === 'open' && args.url === 'https://renew.example/issue') return Response.json({ ok: true, url: 'https://renew.example' });
      if (action === 'capture' && args.secretRef === id && args.selector === '#issued') {
        await vault.putValue(id, value);
        return Response.json({ ok: true, operation: 'capture', site: 'https://renew.example', secretRef: id });
      }
      return Response.json({ ok: false });
    } });
  try {
    const deps = { ...defaultPatrolRunDeps(root), now: () => now, config: () => ({ mode: 'live' as const }),
      localHost: () => 'sim', processTable: () => [{ pid: 1, ppid: 0, pgid: 1, stat: 'S', tty: '?', rssKb: 1, command: 'init' }],
      ledger: () => [], localMemory: undefined, releaseSchedules: () => [], inflightDir: () => root,
      guardianVms: () => [], cloud: async () => [], credentials: async () => [],
      postCard: ({ body }: { body: string }) => { cards.push(body); } };
    const first = await runResPatrol(deps, { dryRun: mode === 'repair-off' });
    assert.deepEqual(first.unmeasured, []);
    await runResPatrol(deps, { dryRun: mode === 'repair-off' });
    const ledger = join(dir, 'renewals');
    const outcomes = existsSync(ledger) ? readdirSync(ledger).map(f => JSON.parse(readFileSync(join(ledger, f), 'utf8')).outcome) : [];
    const stored = mode === 'stored' ? await vault.getValue(id) === value : vault.list()[0]?.generation !== 0;
    assert.equal(JSON.stringify({ first, cards, outcomes }).includes(value), false);
    return { calls, outcomes, stored, cards: cards.filter(c => c.includes(id)).length };
  } finally { setDesktopBrowserDeps(null); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CRED-RENEW-GRAPH', title: 'Credential expiry triggers automatic renewal',
  async run(ctx) {
    const success = await exercise(join(ctx.universeRoot, 'stored'), 'stored');
    assert.deepEqual(success, { calls: ['state', 'open', 'capture'], outcomes: ['stored'], stored: true, cards: 0 });
    const blocked = await exercise(join(ctx.universeRoot, 'blocked'), 'blocked');
    assert.deepEqual(blocked, { calls: ['state'], outcomes: ['handoff'], stored: false, cards: 1 });
    const disabled = await exercise(join(ctx.universeRoot, 'disabled'), 'repair-off');
    assert.deepEqual(disabled, { calls: [], outcomes: [], stored: false, cards: 0 });
    // The same success criterion must be red when repair is disabled.
    assert.notDeepEqual(disabled, { calls: ['state', 'open', 'capture'], outcomes: ['stored'], stored: true, cards: 0 });
    ctx.recorder.event('credential-renewal', { success, blocked, disabled });
    return { ok: true };
  },
}];
