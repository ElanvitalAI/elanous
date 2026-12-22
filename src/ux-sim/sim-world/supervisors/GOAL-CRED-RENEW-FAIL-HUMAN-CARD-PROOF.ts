// Real patrol → renewal graph → default card dispatcher; only browser and outbound I/O are synthetic.
// Process lifecycle edges: n/a (no process lifecycle is changed by this notification route).
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createVaultStore } from '../../../nexus/config/secrets/vault/store.js';
import { defaultPatrolRunDeps, runResPatrol } from '../../../res-policy/patrol-run.js';
import { setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const cases = ['challenge', 'timeout', 'delivery-retry'] as const;
export async function renewalHumanCardScene(parent: string, mode: typeof cases[number]) {
  const root = mkdtempSync(join(parent, 'renew-human-'));
  const vaultDir = join(root, 'vault');
  const now = new Date('2026-12-21T12:00:00Z');
  const id = 'site:synthetic.example:PRIVATE_HANDLE';
  const canary = 'private-page-or-error';
  const cards: string[] = [], calls: string[] = [];
  let attempts = 0;
  const vault = createVaultStore({ vaultDir, now: () => now, emit: () => {}, writeAllowed: () => true,
    kek: { get: async () => Buffer.alloc(32), getOrCreate: async () => ({ kek: Buffer.alloc(32), created: false }) } });
  try {
    await vault.upsertMeta({ id, ownerHost: 'sim', provider: 'synthetic', kind: 'static', expiresAt: now.toISOString() });
    writeFileSync(join(vaultDir, 'renewal-recipes.json'), JSON.stringify([
      { name: id, url: 'https://synthetic.example/issue', selector: '#issued' },
    ]));
    setDesktopBrowserDeps({
      home: () => root, readDir: () => ['browser-bridge.json'], readText: () => JSON.stringify({ port: 1234, token: 'fake' }),
      fetchImpl: async path => {
        const action = path.split('/').at(-1)!;
        calls.push(action);
        if (mode === 'timeout') throw new Error(`Timeout: ${canary}`);
        if (action === 'state') return Response.json({ ok: true, approved: true });
        if (action === 'open') return Response.json({ ok: true, signIn: true, url: 'https://synthetic.example', title: canary });
        return Response.json({ ok: action === 'handoff' });
      },
    });
    const deps = { ...defaultPatrolRunDeps(root, (body, kind) => {
      assert.equal(kind, 'alert');
      attempts++;
      if (mode === 'delivery-retry' && attempts === 1) return false;
      cards.push(body);
      return true;
    }), now: () => now, config: () => ({ mode: 'live' as const }), localHost: () => 'sim',
      processTable: () => [{ pid: 1, ppid: 0, pgid: 1, stat: 'S', tty: '?', rssKb: 1, command: 'init' }],
      ledger: () => [], localMemory: undefined, releaseSchedules: () => [], inflightDir: () => root,
      guardianVms: () => [], cloud: async () => [], credentials: async () => [] };
    await runResPatrol(deps, { dryRun: true });
    assert.equal(attempts, 0);
    const first = await runResPatrol(deps);
    const ledger = join(vaultDir, 'renewals');
    const outcomes = () => readdirSync(ledger).filter(f => f.endsWith('.json'))
      .map(f => JSON.parse(readFileSync(join(ledger, f), 'utf8')).outcome);
    assert.deepEqual(outcomes(), [mode === 'delivery-retry' ? 'pending' : 'handoff']);
    assert.deepEqual(first.unmeasured, mode === 'delivery-retry' ? ['credential renewal unavailable'] : []);
    // Repeated ticks (including overlapping callers) must not recapture or emit another accepted card.
    await Promise.all([runResPatrol(deps), runResPatrol(deps)]);
    assert.equal(attempts, mode === 'delivery-retry' ? 2 : 1);
    assert.deepEqual(outcomes(), ['handoff']);
    assert.deepEqual(calls, mode === 'timeout' ? ['state'] : ['state', 'open', 'handoff']);
    assert.deepEqual(cards, ['Automatic browser credential renewal is blocked.\nNext step: Complete credential renewal in the browser. Never paste secrets into chat.']);
    assert.ok(!cards[0]!.includes(id) && !cards[0]!.includes(canary));
    assert.equal(vault.list()[0]?.generation, 0);
    return { cards: cards.length, attempts, outcome: 'handoff' };
  } finally {
    setDesktopBrowserDeps(null);
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = cases.map((mode, index) => ({
  id: 'GOAL-CRED-RENEW-FAIL-HUMAN-CARD-PROOF' + (index ? `-${mode}` : ''),
  title: `Renewal failure produces one safe human card: ${mode}`,
  async run(ctx) {
    try {
      const result = await renewalHumanCardScene(ctx.universeRoot, mode);
      ctx.recorder.event('credential-renewal.human-card', { mode, ...result });
      return { ok: true };
    } catch (error) { return simWorldFailure('Renewal human card contract failed', String(error)); }
  },
}));
