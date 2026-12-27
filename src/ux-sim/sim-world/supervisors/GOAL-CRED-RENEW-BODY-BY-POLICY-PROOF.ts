import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import policy from '../../../../graphs/policies/credential-renewal.yaml';
import { createVaultStore } from '../../../nexus/config/secrets/vault/store.js';
import { renewExpiringHandles } from '../../../res-policy/credential-renewal.js';
import { DEFAULT_RES_POLICY } from '../../../res-policy/policy.js';
import { setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes.js';
import type { SimWorldScenario } from '../types.js';

const id = 'site:renew.example:key';
const url = 'https://renew.example/issue';
const now = new Date('2026-12-21T12:00:00Z');
const configured = (policy as { browser: { drivers: { id: string; instance: string }[] } }).browser.drivers;

/** Synthetic expiry enters the real renewal entry; only the browser transport is fake. */
export async function proveRenewalBody(root: string) {
  const cases = [
    { order: configured, available: configured, selected: configured[0]! },
    { order: [...configured].reverse(), available: configured, selected: configured.at(-1)! },
    { order: configured, available: configured.slice(1), selected: configured[1]! },
    { order: configured, available: configured, selected: configured[0]!, denied: true },
    { order: configured, available: [], selected: undefined },
    { order: [], available: configured, selected: undefined },
    { order: configured, available: configured, selected: undefined, missingEntry: true },
  ];
  for (const spec of cases) {
    const dir = mkdtempSync(join(root, 'renew-body-'));
    const calls: { driver: string; action: string }[] = [];
    const cards: string[] = [];
    let replaced = false;
    const vault = createVaultStore({ vaultDir: dir, now: () => now, emit: () => {}, writeAllowed: () => true,
      kek: { get: async () => Buffer.alloc(32), getOrCreate: async () => ({ kek: Buffer.alloc(32), created: false }) } });
    try {
      await vault.upsertMeta({ id, ownerHost: 'sim', provider: 'fake', kind: 'static', expiresAt: new Date(now.getTime() + 2 * 86_400_000).toISOString() });
      writeFileSync(join(dir, 'renewal-recipes.json'), JSON.stringify([{ name: id, url, selector: '#issued' }]));
      setDesktopBrowserDeps({
        home: () => dir, audit: () => {}, paneId: () => undefined,
        readDir: () => spec.available.map(d => d.instance),
        readText: path => {
          const index = configured.findIndex(d => path.endsWith('/' + d.instance));
          return JSON.stringify({ port: 12000 + index, token: replaced ? 'replacement' : 'original' });
        },
        fetchImpl: async (path, init) => {
          const driver = configured[Number(new URL(path).port) - 12000]!.id;
          const action = path.split('/').at(-1)!;
          calls.push({ driver, action });
          // Changing discovery after negotiation cannot move this attempt to a different actor.
          assert.equal((init.headers as Record<string, string>).authorization, 'Bearer original');
          replaced = true;
          if (action === 'state') return Response.json({ ok: true, approved: !spec.denied });
          if (action === 'open') return Response.json({ ok: true, url: new URL(url).origin });
          if (action === 'capture') {
            await vault.putValue(id, 'synthetic-value');
            return Response.json({ ok: true, operation: 'capture', site: new URL(url).origin, secretRef: id });
          }
          throw new Error('Unexpected browser action');
        },
      });
      const post = ({ body }: { body: string }) => { cards.push(body); };
      const raw = { browser: { drivers: spec.order } };
      const warningPolicy = { ...DEFAULT_RES_POLICY, credentials: { ...DEFAULT_RES_POLICY.credentials, expiryWarnHours: 72 } };
      await renewExpiringHandles(dir, 'sim', warningPolicy, now, post, raw, spec.missingEntry ? {} : undefined);
      const firstCalls = [...calls];
      await renewExpiringHandles(dir, 'sim', warningPolicy, now, post, raw, spec.missingEntry ? {} : undefined);
      assert.deepEqual(calls, firstCalls, 'the expiry claim prevents a second attempt');
      const rows = readdirSync(join(dir, 'renewals')).filter(f => f.endsWith('.json'))
        .map(f => JSON.parse(readFileSync(join(dir, 'renewals', f), 'utf8')));
      assert.equal(rows.length, 1);
      if (spec.selected) {
        assert.deepEqual(calls, (spec.denied ? ['state'] : ['state', 'open', 'capture']).map(action => ({ driver: spec.selected!.id, action })));
        assert.deepEqual(rows[0].body, { driver: spec.selected.id, instance: spec.selected.instance });
        assert.equal(rows[0].outcome, spec.denied ? 'handoff' : 'stored');
        assert.equal(cards.length, spec.denied ? 1 : 0);
      } else {
        assert.deepEqual(calls, []);
        assert.equal(rows[0].outcome, 'handoff');
        assert.equal(cards.length, 1);
        if (spec.missingEntry) assert.match(cards[0]!, /graph is missing its entry step/);
      }
      assert.ok(!JSON.stringify(rows).includes('synthetic-value'));
      if (spec.selected && !spec.denied) {
        const file = join(dir, 'renewals', readdirSync(join(dir, 'renewals')).find(f => f.endsWith('.json'))!);
        writeFileSync(file, JSON.stringify({ ...rows[0], outcome: 'pending' }));
        await renewExpiringHandles(dir, 'sim', DEFAULT_RES_POLICY, now, post, raw);
        const recovered = JSON.parse(readFileSync(file, 'utf8'));
        assert.equal(recovered.outcome, 'handoff');
        assert.deepEqual(recovered.body, rows[0].body, 'interrupted attempts preserve body evidence');
        assert.deepEqual(calls, firstCalls);
      }
    } finally {
      setDesktopBrowserDeps(null);
      rmSync(dir, { recursive: true, force: true });
    }
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CRED-RENEW-BODY-BY-POLICY-PROOF',
  title: 'Policy order selects and pins the renewal body from discovery',
  async run(ctx) {
    try { await proveRenewalBody(ctx.universeRoot); return { ok: true }; }
    catch (error) { return { ok: false, diff: String(error) }; }
  },
}];
