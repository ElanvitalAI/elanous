import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { reconcileStep, verifyStep } from '../../../../graphs/loop-agents/guardian/nodes/host-reconcile.js';
import { loadHostTagSchema } from '../../../kit/resource-facts/host-tags.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { hostRowOf, writeHost } from '../../../resource-ledger/host-registry.js';
import { readResourceLedger, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-49542', title: 'Guardian pool refusal and donor membership',
  async run(ctx) {
    // A capsule's universe and TMPDIR can live under the production state root,
    // where the ledger's test-to-production guard correctly refuses writes.
    const scratch = mkdtempSync('/tmp/guardian-corefix-49542-');
    try {
    const schema = loadHostTagSchema();
    const now = new Date('2026-12-22T03:00:00Z');
    let serial = 0;
    async function tick(remainingLoad: number | null, result: 'applied' | 'refused' | 'proposed') {
      const root = join(scratch, `corefix-49542-${ctx.seed}-${serial++}`);
      const ledgerPath = resourceLedgerPath(root);
      mkdirSync(dirname(ledgerPath), { recursive: true });
      const hosts = [
        { host: 'gate', tags: ['role:gate'], load1: 15 },
        { host: 'healthy', tags: ['role:hand'], load1: 1 },
        { host: 'remaining', tags: ['role:hand'], load1: remainingLoad },
      ];
      for (const h of hosts) writeHost({ op: 'add', host: h.host, by: 'GUARDIAN', reason: 'fixture', addTags: h.tags }, { ledgerPath, schema, now });
      const tags = (host: string) => [...(hostRowOf(foldWorld(readResourceLedger(ledgerPath), now).actors, host)?.tags ?? [])].sort();
      const facts = () => ({ retired: [], active: hosts.map(h => ({ host: h.host, roles: [], health: 'healthy', source: 'ledger', paid: false, paidApproved: false, hq: false, priority: 1, note: null, ncpu: 8, load1: h.load1, tags: tags(h.host), state: 'active', registryHealth: 'ready' } as HostFact)) });
      const reconcile = await reconcileStep(root, { schema, now, facts, census: async () => ({ instances: [], measured: ['aws', 'gcp', 'azure', 'runpod'], unavailable: [] }), escalate: () => true,
        write: w => w.op === 'tag' && result !== 'applied' ? { result, why: 'fixture refuses pool tag', events: [], before: null, after: null } : writeHost(w, { now, ledgerPath, schema }) });
      const pool = JSON.parse(readFileSync(join(root, 'host-registry/reconcile/pools.json'), 'utf8'));
      return { reconcile: reconcile.outcome, verify: verifyStep(root, now.getTime() - 1).outcome, moves: pool.results.map((r: { host: string; result: string }) => `${r.host}:${r.result}`), healthy: tags('healthy'), remaining: tags('remaining') };
    }
    const failures: string[] = [];
    const check = (part: string, label: string, observed: unknown, expected: unknown) => {
      if (JSON.stringify(observed) !== JSON.stringify(expected)) failures.push(`${part} ${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
    };
    for (const part of ['C1', 'E1', 'U1']) {
      for (const result of ['refused', 'proposed'] as const) {
        const r = await tick(2, result);
        check(part, `${result} pool write and verify`, [r.reconcile, r.verify, r.moves, r.healthy], ['fail', 'fail', [`healthy:${result}`], ['role:hand']]);
      }
      for (const load of [15, null, 2]) {
        const r = await tick(load, 'applied');
        check(part, `donor remaining load ${load}`, [r.reconcile, r.verify, r.moves, r.healthy, r.remaining], ['ok', 'ok', ['healthy:applied'], ['role:gate'], ['role:hand']]);
      }
    }
    ctx.recorder.event('corefix-49542', { failures });
    return failures.length ? simWorldFailure(failures.join('\u2028'), failures.join('\u2028')) : { ok: true };
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  },
}];
