import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createVaultStore } from '../../../nexus/config/secrets/vault/store.js';
import { defaultPatrolRunDeps, runResPatrol } from '../../../res-policy/patrol-run.js';
import { setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes.js';

const url = 'https://renew.example/issue';
const id = 'site:renew.example:API_KEY';
const canary = 'synthetic-one-time-value';
const now = new Date('2026-12-21T12:00:00Z');

async function scene(mode: 'stored' | 'oauth' | 'challenge' | 'legacy' | 'future' | 'wrong-receipt') {
  const root = mkdtempSync(join(tmpdir(), 'renew-sim-'));
  const vaultDir = join(root, 'vault');
  const calls: string[] = [], cards: string[] = [];
  const vault = createVaultStore({ vaultDir, now: () => now, emit: () => {}, writeAllowed: () => true,
    kek: { get: async () => Buffer.alloc(32), getOrCreate: async () => ({ kek: Buffer.alloc(32), created: false }) } });
  try {
    await vault.upsertMeta({ id, ownerHost: 'sim', provider: 'fake', kind: mode === 'oauth' ? 'oauth' : 'static',
      expiresAt: mode === 'future' ? '2030-01-01T00:00:00Z' : now.toISOString() });
    writeFileSync(join(vaultDir, 'renewal-recipes.json'), JSON.stringify([
      { name: 'site:other.example:key', url: 'https://other.example/', selector: '#other' },
      { name: id, url, selector: '#issued', fill: { selector: '#login' } },
    ]));
    setDesktopBrowserDeps({
      home: () => root, readDir: () => ['browser-bridge.json'], readText: () => JSON.stringify({ port: 1234, token: 'fake' }),
      fetchImpl: async (path, init) => {
        const action = path.split('/').at(-1)!;
        calls.push(action);
        const args = JSON.parse(String(init.body));
        const reply = (body: object) => Response.json({ ok: true, ...body });
        if (action === 'state') return reply({ approved: mode !== 'legacy' && args.secretRef === id && args.selector === '#issued' });
        if (action === 'open' && args.url === url) return reply({ url: new URL(url).origin, signIn: mode === 'challenge', title: canary });
        if (action === 'fill' && args.secretRef === 'site:renew.example:password' && args.selector === '#login')
          return reply({ operation: 'fill', site: 'https://renew.example', secretRef: args.secretRef });
        if (action === 'capture' && args.secretRef === id && args.selector === '#issued') {
          if (mode === 'wrong-receipt') return reply({ operation: 'capture', secretRef: 'other', error: canary });
          // Fake site/desktop boundary. Store via the real encrypted vault and return only the desktop receipt.
          await vault.putValue(id, canary);
          return reply({ operation: 'capture', site: 'https://renew.example', secretRef: id });
        }
        return reply({ ok: action === 'handoff' });
      },
    });
    const deps = { ...defaultPatrolRunDeps(root), now: () => now, config: () => ({ mode: 'live' as const }),
      localHost: () => 'sim', processTable: () => [{ pid: 1, ppid: 0, pgid: 1, stat: 'S', tty: '?', rssKb: 1, command: 'init' }], ledger: () => [], localMemory: undefined,
      releaseSchedules: () => [], inflightDir: () => root, guardianVms: () => [], cloud: async () => [],
      credentials: async () => [], postCard: ({ body }: { body: string }) => { cards.push(body); } };
    await runResPatrol(deps, { dryRun: true });
    expect(calls).toEqual([]);
    const first = await runResPatrol(deps);
    expect(first.unmeasured).toEqual([]);
    await runResPatrol(deps);
    const ledger = join(vaultDir, 'renewals');
    const rows = !existsSync(ledger) ? [] : readdirSync(ledger).map(f => JSON.parse(readFileSync(join(ledger, f), 'utf8')));
    expect(JSON.stringify({ rows, cards, first }).includes(canary)).toBeFalse();
    if (mode === 'stored') expect((await vault.getValue(id)) === canary).toBeTrue();
    else expect(vault.list()[0]?.generation).toBe(0);
    return { calls, outcomes: rows.map(r => r.outcome), cards: cards.filter(c => c.includes(id)).length };
  } finally {
    setDesktopBrowserDeps(null);
    rmSync(root, { recursive: true, force: true });
  }
}

test('expiry enters the live patrol once and the matching browser recipe stores a secret', async () => {
  expect(await scene('stored')).toEqual({ calls: ['state', 'open', 'fill', 'capture'], outcomes: ['stored'], cards: 0 });
});
test('owner-refreshed OAuth skips the browser, future expiry does nothing', async () => {
  expect(await scene('oauth')).toEqual({ calls: [], outcomes: ['skipped'], cards: 0 });
  expect(await scene('future')).toEqual({ calls: [], outcomes: [], cards: 0 });
});
test('challenge, unsupported desktop and mismatched receipt hand off without exposing page data', async () => {
  expect(await scene('challenge')).toEqual({ calls: ['state', 'open', 'handoff'], outcomes: ['handoff'], cards: 1 });
  expect(await scene('legacy')).toEqual({ calls: ['state'], outcomes: ['handoff'], cards: 1 });
  expect(await scene('wrong-receipt')).toEqual({ calls: ['state', 'open', 'fill', 'capture', 'handoff'], outcomes: ['handoff'], cards: 1 });
});
