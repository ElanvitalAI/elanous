// A registered world row that never got an explicit registry health (older rows) is separated under load through the real path:
// world-actor row → liveRegistryFacts (resourceFacts) → rebalanceHostPools → writeHost, and its loan is on the row afterwards.
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { rebalanceHostPools } from './host-pools.js';
import { resetResourceFactsCache } from '../kit/resource-facts/facts.js';
import { loadHostTagSchema, resetHostTagSchemaCache } from '../kit/resource-facts/host-tags.js';
import { hostRowOf } from '../resource-ledger/host-registry.js';
import { readResourceLedger, recordWorldEvents, resourceLedgerPath } from '../resource-ledger/resource-ledger.js';
import type { WorldActorEvent } from '../resource-ledger/world-ledger-events.js';
import { foldWorld } from '../resource-ledger/world-registry.js';

test('an overloaded row without explicit registry health loses one pool tag and keeps the loan on its row', () => {
  const dir = mkdtempSync(join(tmpdir(), 'host-pools-no-health-'));
  const keep = { dir: process.env.ELANOUS_STATE_DIR, source: process.env.ELANOUS_STATE_DIR_SOURCE, policy: process.env.RESOURCE_FACTS_POLICY, ledger: process.env.RESOURCE_FACTS_LEDGER };
  const restoreEnv = (k: string, v: string | undefined) => { if (v === undefined) delete process.env[k]; else process.env[k] = v; };
  try {
    process.env.ELANOUS_STATE_DIR = dir; process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
    delete process.env.RESOURCE_FACTS_POLICY; delete process.env.RESOURCE_FACTS_LEDGER;
    resetResourceFactsCache(); resetHostTagSchemaCache();
    const now = new Date('2026-12-27T03:00:00Z'), at = now.toISOString();
    const ledgerPath = resourceLedgerPath(dir);
    mkdirSync(dirname(ledgerPath), { recursive: true });
    mkdirSync(join(dir, 'resource-facts'), { recursive: true });
    writeFileSync(join(dir, 'resource-facts', 'policy.json'), JSON.stringify({ hosts: {} }));
    const actor = (host: string, roles: string[], load1: number, i: number): WorldActorEvent => ({ event: 'world-actor', at, by: 'GUARDIAN',
      // no registryHealth here: the row reads as ready (registryHealthOf), like rows written before the field existed
      actor: { id: `host:${host}`, kind: 'host', mode: 'owner', registered: true, owner: 'GUARDIAN', host, meta: { roles, health: 'healthy', registryState: 'active', priority: i, ncpu: 8, load1, factsAt: at } } } as WorldActorEvent);
    recordWorldEvents([actor('old-dual', ['gate', 'hand'], 15, 1), actor('calm-gate', ['gate'], 1, 2), actor('calm-hand', ['hand'], 1, 3)], ledgerPath);
    // One look is enough here: how long a load must last is walked in A-ROLE-IS-NOT-LOST-BY-ONE-READING.
    const shipped = loadHostTagSchema();
    const schema = { ...shipped, hostPools: (shipped.hostPools ?? []).map(({ overloadAfterMin: _after, ...p }) => p) };
    const tick = rebalanceHostPools({ apply: true, now, schema });
    expect(tick.moves.map(m => `${m.kind}:${m.host}`)).toEqual(['overlap:old-dual']);
    expect(tick.results.map(r => r.result)).toEqual(['applied']);
    const row = hostRowOf(foldWorld(readResourceLedger(ledgerPath), now).actors, 'old-dual')!;
    const roles = row.roles ?? [];
    expect(['gate', 'hand'].filter(r => roles.includes(r)).length).toBe(1);
    const lost = `role:${['gate', 'hand'].find(r => !roles.includes(r))}`;
    expect((row.guardian.poolLoans as Record<string, { removedAt?: string }>)[lost]?.removedAt).toBe(at);
  } finally {
    restoreEnv('ELANOUS_STATE_DIR', keep.dir); restoreEnv('ELANOUS_STATE_DIR_SOURCE', keep.source); restoreEnv('RESOURCE_FACTS_POLICY', keep.policy); restoreEnv('RESOURCE_FACTS_LEDGER', keep.ledger);
    resetResourceFactsCache(); resetHostTagSchemaCache();
    rmSync(dir, { recursive: true, force: true });
  }
});
