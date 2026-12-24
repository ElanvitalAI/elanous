// Synthetic expiry travels through the live patrol, graph, desktop gate and real vault.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createVaultStore } from '../../../nexus/config/secrets/vault/store.js';
import { defaultPatrolRunDeps, runResPatrol } from '../../../res-policy/patrol-run.js';
import { setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes.js';
import type { SimWorldScenario } from '../types.js';

type Observation = { calls: string[]; outcomes: string[]; stored: boolean; cards: number };

function checkObservation(actual: Observation, expected: Observation) {
  const safeCalls = actual.calls.map(call => ['state', 'open', 'capture', 'handoff', 'fill'].includes(call) ? call : 'unknown');
  if (JSON.stringify(actual.calls) !== JSON.stringify(expected.calls)) {
    throw new Error(`expired credential renewal calls: ${JSON.stringify(safeCalls)}`);
  }
  if (actual.stored !== expected.stored) throw new Error(`new value stored: ${actual.stored ? 'yes' : 'no'}`);
  if (JSON.stringify(actual.outcomes) !== JSON.stringify(expected.outcomes)) {
    const safe = actual.outcomes.map(outcome => ['stored', 'handoff', 'repair', 'pending', 'skipped'].includes(outcome) ? outcome : 'unknown');
    throw new Error(`renewal outcome: expected ${JSON.stringify(expected.outcomes)}, observed ${JSON.stringify(safe)}`);
  }
  if (actual.cards !== expected.cards) throw new Error(`renewal cards: expected ${expected.cards}, observed ${actual.cards}`);
}

async function checkValue(read: () => Promise<string>, expected: string) {
  let value: string;
  try { value = await read(); } catch { throw new Error('the renewed credential is not in the vault'); }
  assert.equal(value === expected, true, 'the renewed credential has the wrong value');
}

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
    const stored = vault.list()[0]?.generation !== 0;
    assert.equal(JSON.stringify({ first, cards, outcomes }).includes(value), false);
    const observation = { calls, outcomes, stored, cards: cards.filter(c => c.includes(id)).length };
    const expected = mode === 'stored'
      ? { calls: ['state', 'open', 'capture'], outcomes: ['stored'], stored: true, cards: 0 }
      : mode === 'blocked'
        ? { calls: ['state'], outcomes: ['handoff'], stored: false, cards: 1 }
        : { calls: [], outcomes: [], stored: false, cards: 0 };
    checkObservation(observation, expected);
    if (mode === 'stored') await checkValue(() => vault.getValue(id), value);
    return observation;
  } finally { setDesktopBrowserDeps(null); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CRED-RENEW-GRAPH', title: 'Credential expiry triggers automatic renewal',
  async run(ctx) {
    const expected = { calls: ['state', 'open', 'capture'], outcomes: ['stored'], stored: true, cards: 0 };
    const syntheticValues = ['synthetic-credential', 'synthetic-other-credential'];
    const cases: [Observation, string][] = [
      [{ ...expected, calls: [], stored: false, outcomes: [] }, 'expired credential renewal calls: []'],
      [{ ...expected, stored: false }, 'new value stored: no'],
      [{ ...expected, outcomes: ['handoff'] }, 'renewal outcome: expected ["stored"], observed ["handoff"]'],
      [{ ...expected, cards: 1 }, 'renewal cards: expected 0, observed 1'],
      [{ ...expected, calls: [syntheticValues[0]] }, 'expired credential renewal calls: ["unknown"]'],
      [{ ...expected, outcomes: [syntheticValues[1]] }, 'renewal outcome: expected ["stored"], observed ["unknown"]'],
    ];
    for (const [actual, message] of cases) {
      let error = '';
      try { checkObservation(actual, expected); } catch (e) { error = String(e); }
      assert.equal(error, `Error: ${message}`);
      for (const value of syntheticValues) assert.equal(error.includes(value), false);
    }
    await assert.rejects(() => checkValue(async () => { throw new Error(syntheticValues[1]); }, syntheticValues[0]),
      (error: Error) => error.message === 'the renewed credential is not in the vault' && syntheticValues.every(value => !String(error).includes(value)));
    const success = await exercise(join(ctx.universeRoot, 'stored'), 'stored');
    assert.deepEqual(success, { calls: ['state', 'open', 'capture'], outcomes: ['stored'], stored: true, cards: 0 });
    const blocked = await exercise(join(ctx.universeRoot, 'blocked'), 'blocked');
    assert.deepEqual(blocked, { calls: ['state'], outcomes: ['handoff'], stored: false, cards: 1 });
    const disabled = await exercise(join(ctx.universeRoot, 'disabled'), 'repair-off');
    assert.deepEqual(disabled, { calls: [], outcomes: [], stored: false, cards: 0 });
    // The same success criterion must be red when repair is disabled.
    assert.notDeepEqual(disabled, { calls: ['state', 'open', 'capture'], outcomes: ['stored'], stored: true, cards: 0 });
    const output = { success, blocked, disabled };
    for (const value of syntheticValues) assert.equal(JSON.stringify(output).includes(value), false);
    ctx.recorder.event('credential-renewal', output);
    return { ok: true };
  },
}];
