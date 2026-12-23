// HOST-POOL-SEPARATION-LEDGER — Guardian rebalances gate and implementation host pools from ledger rows by load.
// Real path: graphs/policies/host-registry.yaml host_pools (the ledger rows) → loadHostTagSchema → rebalanceHostPools (GUARDIAN tick)
// → writeHost into a fake world ledger under ctx.universeRoot → the folded registry rows are read back. Expected values are literals.
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { rebalanceHostPools } from '../../../guardian/host-pools.js';
import { loadHostTagSchema } from '../../../kit/resource-facts/host-tags.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { hostRowOf, writeHost } from '../../../resource-ledger/host-registry.js';
import { readResourceLedger, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

type Fake = { host: string; tags: string[]; load1: number; ncpu: number };

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HOST-POOL-SEPARATION-LEDGER',
    title: 'Guardian rebalances gate and implementation host pools from ledger rows by load',
    async run(ctx) {
      const schema = loadHostTagSchema();
      const now = new Date('2026-12-22T03:00:00Z');
      // Done-when 1: the two pools are ledger policy rows.
      const rows = (schema.hostPools ?? []).map(p => [p.id, p.tag, p.loadMax, p.minHosts]);
      const expectedRows = [['gate', 'role:gate', 0.9, 1], ['implementation', 'role:hand', 0.9, 1]];
      if (!isDeepStrictEqual(rows, expectedRows)) return simWorldFailure(JSON.stringify({ rows, expectedRows }), 'host_pools ledger rows missing');

      const tick = (world: string, fakes: Fake[]) => {
        const ledgerPath = resourceLedgerPath(join(ctx.universeRoot, world));
        mkdirSync(dirname(ledgerPath), { recursive: true });
        for (const f of fakes) {
          const w = writeHost({ op: 'add', host: f.host, by: schema.guardianWriters[0]!, reason: ctx.scenarioId, addTags: f.tags }, { now, ledgerPath, schema });
          if (w.result !== 'applied') throw new Error(`${f.host}: ${w.why}`);
        }
        const tagsOf = (host: string) => [...(hostRowOf(foldWorld(readResourceLedger(ledgerPath), now).actors, host)?.tags ?? [])].sort();
        const facts = (): { active: HostFact[]; retired: HostFact[] } => ({ retired: [], active: fakes.map(f => ({
          host: f.host, roles: [], health: 'healthy', source: 'ledger', paid: false, paidApproved: false, hq: false, priority: 1, note: null,
          ncpu: f.ncpu, load1: f.load1, tags: tagsOf(f.host), state: 'active', registryHealth: 'ready' })) });
        const report = rebalanceHostPools({ apply: true, schema, now, facts, write: w => writeHost(w, { now, ledgerPath, schema }) });
        return { pools: report.pools, moves: report.moves.map(m => `${m.kind}:${m.host}`), results: report.results.map(r => r.result),
          ledger: Object.fromEntries(fakes.map(f => [f.host, tagsOf(f.host)])) };
      };

      // U1: one gate host overloaded, one guardian tick → the gate pool borrows the least-loaded implementation host.
      const overloadedGate = tick('u1', [
        { host: 'g1', tags: ['role:gate'], load1: 15, ncpu: 8 },
        { host: 'h1', tags: ['role:hand'], load1: 1, ncpu: 8 },
        { host: 'h2', tags: ['role:hand'], load1: 4, ncpu: 8 },
      ]);
      // E1: a host in both pools passes the load threshold → it leaves one pool · the gate pool keeps min_hosts so nothing is lent back.
      const overlap = tick('e1', [
        { host: 'd1', tags: ['role:gate', 'role:hand'], load1: 12, ncpu: 8 },
        { host: 'g2', tags: ['role:gate'], load1: 1, ncpu: 8 },
      ]);
      // E1 (pinned): a host in both pools under every threshold is left as it is.
      const calm = tick('e1-calm', [
        { host: 'd2', tags: ['role:gate', 'role:hand'], load1: 2, ncpu: 8 },
      ]);
      const observed = { overloadedGate, overlap, calm };
      const expected = {
        overloadedGate: { pools: { gate: ['g1', 'h1'], implementation: ['h2'] }, moves: ['borrow:h1'], results: ['applied'],
          ledger: { g1: ['role:gate'], h1: ['role:gate'], h2: ['role:hand'] } },
        overlap: { pools: { gate: ['g2'], implementation: ['d1'] }, moves: ['overlap:d1'], results: ['applied'],
          ledger: { d1: ['role:hand'], g2: ['role:gate'] } },
        calm: { pools: { gate: ['d2'], implementation: ['d2'] }, moves: [], results: [],
          ledger: { d2: ['role:gate', 'role:hand'] } },
      };
      ctx.recorder.event('host-pools', { observed, expected });
      ctx.recorder.event('simkit.metric', { tasks: 3, completed: [observed.overloadedGate, observed.overlap, observed.calm].filter((o, i) => isDeepStrictEqual(o, Object.values(expected)[i])).length });
      if (!isDeepStrictEqual(observed, expected)) return simWorldFailure(JSON.stringify({ observed, expected }), 'Guardian pool rebalance differs');
      return { ok: true };
    },
  },
];
