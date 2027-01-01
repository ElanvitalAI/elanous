// HOST-POOL-SEPARATION-LEDGER: policy rows → shipped Guardian tick → real world-ledger writes.
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { reconcileStep } from '../../../../graphs/loop-agents/guardian/nodes/host-reconcile.js';
import type { HostPoolReport } from '../../../guardian/host-pools.js';
import { loadHostTagSchema, type HostTagSchema } from '../../../kit/resource-facts/host-tags.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { hostRowOf, writeHost } from '../../../resource-ledger/host-registry.js';
import { readResourceLedger, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

type Fake = { host: string; tags: string[]; load1: number; ncpu: number };

// Report the first exact difference compactly; full values remain in the recorder event.
function difference(expected: unknown, observed: unknown, path = '$'): { path: string; expected: unknown; observed: unknown } {
  if (expected !== null && observed !== null && typeof expected === 'object' && typeof observed === 'object'
      && Array.isArray(expected) === Array.isArray(observed)) {
    if (Array.isArray(expected) && Array.isArray(observed) && expected.length !== observed.length)
      return { path: `${path}.length`, expected: expected.length, observed: observed.length };
    const a = expected as Record<string, unknown>, b = observed as Record<string, unknown>;
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (!isDeepStrictEqual(a[key], b[key])) return difference(a[key], b[key], `${path}.${key}`);
    }
  }
  return { path, expected, observed };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOST-POOL-SEPARATION-LEDGER',
  title: 'Guardian rebalances gate and implementation host pools from ledger rows by load',
  async run(ctx) {
    // The runner's universe may be inside the real state directory (including when
    // TMPDIR is inherited from a capsule). Keep synthetic ledger writes outside it.
    const scratch = mkdtempSync('/tmp/host-pool-sim-');
    try {
    const schema = loadHostTagSchema();
    // One tick per case: the split acts at its first reading here. How long a load must last is walked in A-ROLE-IS-NOT-LOST-BY-ONE-READING.
    const atOnce: HostTagSchema = { ...schema, hostPools: (schema.hostPools ?? []).map(({ overloadAfterMin: _after, ...p }) => p) };
    const now = new Date('2026-12-22T03:00:00Z');
    let serial = 0;
    const tick = async (fakes: Fake[], policy: HostTagSchema = atOnce) => {
      const root = join(scratch, `pool-case-${serial++}`);
      const ledgerPath = resourceLedgerPath(root);
      mkdirSync(dirname(ledgerPath), { recursive: true });
      for (const f of fakes) {
        const w = writeHost({ op: 'add', host: f.host, by: policy.guardianWriters[0]!, reason: ctx.scenarioId, addTags: f.tags, health: 'ready' }, { now, ledgerPath, schema: policy });
        if (w.result !== 'applied') throw new Error(`${f.host}: ${w.why}`);
      }
      const tagsOf = (host: string) => [...(hostRowOf(foldWorld(readResourceLedger(ledgerPath), now).actors, host)?.tags ?? [])].sort();
      const facts = (): { active: HostFact[]; retired: HostFact[] } => ({ retired: [], active: fakes.map(f => ({
        host: f.host, roles: [], health: 'healthy', source: 'ledger', paid: false, paidApproved: false, hq: false, priority: 1, note: null,
        ncpu: f.ncpu, load1: f.load1, tags: tagsOf(f.host), state: 'active', registryHealth: 'ready' })) });
      await reconcileStep(root, { schema: policy, now, facts, census: async () => ({ instances: [], measured: [], unavailable: [] }),
        escalate: () => true, write: w => writeHost(w, { now, ledgerPath, schema: policy }) });
      const report = JSON.parse(readFileSync(join(root, 'host-registry', 'reconcile', 'pools.json'), 'utf8')) as HostPoolReport;
      return { pools: report.pools, moves: report.moves.map(m => `${m.kind}:${m.host}`), results: report.results.map(r => r.result),
        ledger: Object.fromEntries(fakes.map(f => [f.host, tagsOf(f.host)])) };
    };
    const overloaded = () => tick([
      { host: 'g1', tags: ['role:gate'], load1: 15, ncpu: 8 },
      { host: 'h1', tags: ['role:hand'], load1: 1, ncpu: 8 },
      { host: 'h2', tags: ['role:hand'], load1: 4, ncpu: 8 },
    ]);
    const overloadedExpected = { pools: { gate: ['g1', 'h1'], implementation: ['h2'] }, moves: ['borrow:h1'], results: ['applied'],
      ledger: { g1: ['role:gate'], h1: ['role:gate'], h2: ['role:hand'] } };
    const empty = () => tick([
      { host: 'lender-a', tags: ['role:hand'], load1: 1, ncpu: 8 },
      { host: 'lender-b', tags: ['role:hand'], load1: 4, ncpu: 8 },
    ]);
    const emptyExpected = { pools: { gate: ['lender-a'], implementation: ['lender-b'] }, moves: ['borrow:lender-a'], results: ['applied'],
      ledger: { 'lender-a': ['role:gate'], 'lender-b': ['role:hand'] } };
    const alternate = () => {
      const policy = { ...atOnce, hostPools: (atOnce.hostPools ?? []).map(p => ({ ...p, tag: p.id === 'gate' ? 'role:review' : 'role:test' })) };
      return tick([
        { host: 'remote-x', tags: ['role:review'], load1: 15, ncpu: 8 },
        { host: 'remote-y', tags: ['role:test'], load1: 1, ncpu: 8 },
        { host: 'remote-z', tags: ['role:test'], load1: 4, ncpu: 8 },
      ], policy);
    };
    const alternateExpected = { pools: { gate: ['remote-x', 'remote-y'], implementation: ['remote-z'] }, moves: ['borrow:remote-y'], results: ['applied'],
      ledger: { 'remote-x': ['role:review'], 'remote-y': ['role:review'], 'remote-z': ['role:test'] } };
    // Each case has its own product event, exact expected result and failure line.
    const cases: { part: string; event: () => unknown; expect: unknown }[] = [
      { part: 'C1.1 gate policy row missing or wrong', event: () => (schema.hostPools ?? []).filter(p => p.id === 'gate'), expect: [{ id: 'gate', tag: 'role:gate', loadMax: 1.4, minHosts: 1, returnLoad: 1, returnAfterMin: 10, returnWaitMaxMin: 20, overloadAfterMin: 20, returnPeakMaxMin: 10, awayMaxMin: 60 }] },
      { part: 'C1.2 implementation policy row missing or wrong', event: () => (schema.hostPools ?? []).filter(p => p.id === 'implementation'), expect: [{ id: 'implementation', tag: 'role:hand', loadMax: 1.4, minHosts: 1, returnLoad: 1, returnAfterMin: 10, returnWaitMaxMin: 20, overloadAfterMin: 20, returnPeakMaxMin: 10, awayMaxMin: 60 }] },
      { part: 'C1.3 load-based host move is wrong', event: overloaded, expect: overloadedExpected },
      { part: 'C1.4 substituted names and tags do not move by role', event: () => Promise.all([overloaded(), alternate()]), expect: [overloadedExpected, alternateExpected] },
      { part: 'E1.1 overloaded overlap was not separated', event: () => tick([
        { host: 'd1', tags: ['role:gate', 'role:hand'], load1: 12, ncpu: 8 },
        { host: 'g2', tags: ['role:gate'], load1: 1, ncpu: 8 },
      ]), expect: { pools: { gate: ['g2'], implementation: ['d1'] }, moves: ['overlap:d1'], results: ['applied'], ledger: { d1: ['role:hand'], g2: ['role:gate'] } } },
      { part: 'E1.2 empty pool did not borrow a host', event: empty, expect: emptyExpected },
      { part: 'U1.1 overloaded gate tick did not rebalance', event: overloaded, expect: overloadedExpected },
      { part: 'E1 calm overlap changed unexpectedly', event: () => tick([{ host: 'd2', tags: ['role:gate', 'role:hand'], load1: 2, ncpu: 8 }]),
        expect: { pools: { gate: ['d2'], implementation: ['d2'] }, moves: [], results: [], ledger: { d2: ['role:gate', 'role:hand'] } } },
      { part: 'C1 policy row list changed unexpectedly', event: () => (schema.hostPools ?? []).map(p => [p.id, p.tag, p.loadMax, p.minHosts]),
        expect: [['gate', 'role:gate', 1.4, 1], ['implementation', 'role:hand', 1.4, 1]] },
    ];
    const failures: string[] = [];
    for (const row of cases) {
      let observed: unknown;
      try { observed = await row.event(); } catch (error) { observed = `error: ${String(error)}`; }
      if (!isDeepStrictEqual(observed, row.expect)) {
        const d = difference(row.expect, observed);
        failures.push(`${row.part} at ${d.path}: expected ${JSON.stringify(d.expected) ?? 'undefined'}, observed ${JSON.stringify(d.observed) ?? 'undefined'}`);
      }
      ctx.recorder.event('host-pools', { part: row.part, observed, expected: row.expect });
    }
    ctx.recorder.event('simkit.metric', { tasks: cases.length, completed: cases.length - failures.length });
    if (failures.length) {
      for (const line of failures) console.error(line);
      // The kernel retains the first LF-delimited line only; Unicode line separators keep every part in the receipt.
      return simWorldFailure(failures.join('\u2028'), failures.join('\u2028'));
    }
    return { ok: true };
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  },
}];
