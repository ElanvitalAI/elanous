// HOST-POOL-SEPARATION-LEDGER-REPAIR — Guardian pool rebalance moves a host whose legacy route role supplies its old pool tag.
// Real path: world-actor legacy meta.roles → liveRegistryFacts (resourceFacts → effectiveTags) → rebalanceHostPools → writeHost
// → consumer selection (selectFrom / hostsByTag) → next rebalanceHostPools tick.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { rebalanceHostPools } from '../../../guardian/host-pools.js';
import { resetResourceFactsCache, resourceFacts } from '../../../kit/resource-facts/facts.js';
import { loadHostTagSchema, resetHostTagSchemaCache, selectFrom } from '../../../kit/resource-facts/host-tags.js';
import { hostsByTag } from '../../../kit/resource-facts/route.js';
import { recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import type { WorldActorEvent } from '../../../resource-ledger/world-ledger-events.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext, type SimWorldScenarioOutcome } from '../types.js';

type SeedHost = { host: string; roles: string[]; load1: number; ncpu: number };

function withStateDir<T>(stateDir: string, fn: () => T): T {
  const prevDir = process.env.ELANOUS_STATE_DIR;
  const prevSource = process.env.ELANOUS_STATE_DIR_SOURCE;
  const prevPolicy = process.env.RESOURCE_FACTS_POLICY;
  const prevLedger = process.env.RESOURCE_FACTS_LEDGER;
  process.env.ELANOUS_STATE_DIR = stateDir;
  process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
  delete process.env.RESOURCE_FACTS_POLICY;
  delete process.env.RESOURCE_FACTS_LEDGER;
  resetResourceFactsCache();
  resetHostTagSchemaCache();
  try {
    return fn();
  } finally {
    if (prevDir === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = prevDir;
    if (prevSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE;
    else process.env.ELANOUS_STATE_DIR_SOURCE = prevSource;
    if (prevPolicy === undefined) delete process.env.RESOURCE_FACTS_POLICY;
    else process.env.RESOURCE_FACTS_POLICY = prevPolicy;
    if (prevLedger === undefined) delete process.env.RESOURCE_FACTS_LEDGER;
    else process.env.RESOURCE_FACTS_LEDGER = prevLedger;
    resetResourceFactsCache();
    resetHostTagSchemaCache();
  }
}

function seedWorld(stateDir: string, now: Date, hosts: readonly SeedHost[]): void {
  const ledgerPath = resourceLedgerPath(stateDir);
  const policyPath = join(stateDir, 'resource-facts', 'policy.json');
  mkdirSync(dirname(ledgerPath), { recursive: true });
  mkdirSync(dirname(policyPath), { recursive: true });
  writeFileSync(policyPath, JSON.stringify({ hosts: {} }));
  const at = now.toISOString();
  const events: WorldActorEvent[] = hosts.map((h, i) => ({
    event: 'world-actor',
    at,
    by: 'GUARDIAN',
    actor: {
      id: `host:${h.host}`,
      kind: 'host',
      mode: 'owner',
      registered: true,
      owner: 'GUARDIAN',
      host: h.host,
      meta: {
        roles: h.roles,
        health: 'healthy',
        registryState: 'active',
        registryHealth: 'ready',
        priority: i + 1,
        ncpu: h.ncpu,
        load1: h.load1,
        factsAt: at,
      },
    },
  }));
  recordWorldEvents(events, ledgerPath);
}

function runOneSeed(root: string, seed: number): Record<string, unknown> | SimWorldScenarioOutcome {
  const schema = loadHostTagSchema();
  // Two ticks ten seconds apart: the split acts at its first reading here (how long a load must last: A-ROLE-IS-NOT-LOST-BY-ONE-READING).
  const atOnce = { ...schema, hostPools: (schema.hostPools ?? []).map(({ overloadAfterMin: _after, ...p }) => p) };
  const now1 = new Date('2026-12-22T03:00:00Z');
  const now2 = new Date('2026-12-22T03:00:10Z');

  // C1: ledger policy rows define gate and implementation pools.
  const rows = (schema.hostPools ?? []).map((p) => [p.id, p.tag, p.loadMax, p.minHosts]);
  const expectedRows = [['gate', 'role:gate', 1.4, 1], ['implementation', 'role:hand', 1.4, 1]];
  if (!isDeepStrictEqual(rows, expectedRows)) {
    return simWorldFailure(JSON.stringify({ rows, expectedRows }), 'host_pools ledger rows mismatch');
  }

  // U1: gate host overloaded; legacy-role implementation host borrowed via real facts + writeHost path.
  const u1Dir = join(root, `s${seed}-u1`);
  const g1 = `gate-${seed}`;
  const h1 = `hand-${seed}-a`;
  const h2 = `hand-${seed}-b`;
  const u1 = withStateDir(u1Dir, () => {
    seedWorld(u1Dir, now1, [
      { host: g1, roles: ['gate'], load1: 15, ncpu: 8 },
      { host: h1, roles: ['hand'], load1: 1, ncpu: 8 },
      { host: h2, roles: ['hand'], load1: 4, ncpu: 8 },
    ]);
    const tick1 = rebalanceHostPools({ apply: true, now: now1, schema: atOnce });
    resetResourceFactsCache();
    const facts = resourceFacts({ fresh: true, now: now2 });
    const gateSelected = hostsByTag('role:gate', { facts });
    const handSelected = hostsByTag('role:hand', { facts });
    const tick2 = rebalanceHostPools({ apply: true, now: now2, schema: atOnce });
    return {
      tick1Moves: tick1.moves.map((m) => `${m.kind}:${m.host}`),
      tick1Results: tick1.results.map((r) => r.result),
      gateSelected,
      handSelected,
      tick2Moves: tick2.moves.map((m) => `${m.kind}:${m.host}`),
      tick2Pools: tick2.pools,
    };
  });

  const expectedU1 = {
    tick1Moves: [`borrow:${h1}`],
    tick1Results: ['applied'],
    gateSelected: [g1, h1],
    handSelected: [h2],
    tick2Moves: [],
    tick2Pools: { gate: [g1, h1], implementation: [h2] },
  };
  if (!isDeepStrictEqual(u1, expectedU1)) {
    return simWorldFailure(JSON.stringify({ seed, observed: u1, expected: expectedU1 }), `U1 borrow with legacy role failed on seed ${seed}`);
  }

  // E1: overloaded overlap host with legacy roles ['gate', 'hand'] drops one pool and does not re-plan on tick 2;
  // calm overlap host beside it stays in both pools.
  const e1Dir = join(root, `s${seed}-e1`);
  const d1 = `dual-${seed}`;
  const g2 = `gate-calm-${seed}`;
  const d2 = `dual-calm-${seed}`;
  const e1 = withStateDir(e1Dir, () => {
    seedWorld(e1Dir, now1, [
      { host: d1, roles: ['gate', 'hand'], load1: 12, ncpu: 8 },
      { host: g2, roles: ['gate'], load1: 1, ncpu: 8 },
      { host: d2, roles: ['gate', 'hand'], load1: 2, ncpu: 8 },
    ]);
    const tick1 = rebalanceHostPools({ apply: true, now: now1, schema: atOnce });
    resetResourceFactsCache();
    const facts = resourceFacts({ fresh: true, now: now2 });
    const gateSelected = selectFrom(facts.hosts.map((h) => ({ ...h, tags: h.tags ?? [], state: h.state ?? 'active', registryHealth: h.registryHealth ?? 'unmeasured' })), 'role:gate', schema).map((h) => h.host);
    const handSelected = selectFrom(facts.hosts.map((h) => ({ ...h, tags: h.tags ?? [], state: h.state ?? 'active', registryHealth: h.registryHealth ?? 'unmeasured' })), 'role:hand', schema).map((h) => h.host);
    const tick2 = rebalanceHostPools({ apply: true, now: now2, schema: atOnce });
    return {
      tick1Moves: tick1.moves.map((m) => `${m.kind}:${m.host}`),
      tick1Results: tick1.results.map((r) => r.result),
      gateSelected,
      handSelected,
      tick2Moves: tick2.moves.map((m) => `${m.kind}:${m.host}`),
      tick2Pools: tick2.pools,
    };
  });

  const expectedE1 = {
    tick1Moves: [`overlap:${d1}`],
    tick1Results: ['applied'],
    gateSelected: [g2, d2],
    handSelected: [d1, d2],
    tick2Moves: [],
    tick2Pools: { gate: [g2, d2], implementation: [d1, d2] },
  };
  if (!isDeepStrictEqual(e1, expectedE1)) {
    return simWorldFailure(JSON.stringify({ seed, observed: e1, expected: expectedE1 }), `E1 overlap with legacy roles failed on seed ${seed}`);
  }

  return { seed, u1, e1 };
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const rows: Record<string, unknown>[] = [];
  for (let k = 0; k < 5; k++) {
    const seed = ctx.seed + k;
    const res = runOneSeed(ctx.universeRoot, seed);
    if ('ok' in res && res.ok === false) return res as SimWorldScenarioOutcome;
    rows.push(res as Record<string, unknown>);
  }
  ctx.recorder.event('host-pool-separation-ledger-repair', { rows });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HOST-POOL-SEPARATION-LEDGER-REPAIR',
    title: 'Guardian pool rebalance moves effective legacy roles and persists across consumer selection and next tick',
    run,
  },
];
