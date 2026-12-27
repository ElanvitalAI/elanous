import { readGraphFile } from '../../../graph-v2/graph-document.js';
import { deepStrictEqual, equal } from 'node:assert/strict';
import { join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { liveDeps, runSpotNode } from '../../../res-graphs/spot-workers.js';
import { readResourceLedger, recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-GUARDIAN-ONDEMAND-JUSTIFY-PROOF',
  title: 'Always-on compute receives a daily review and service VMs are exempt',
  async run(ctx) {
    const stateRoot = ctx.universeRoot;
    const path = resourceLedgerPath(stateRoot);
    const now = new Date('2026-12-11T15:04:00Z');
    const evidence = { workKind: 'landing', spotUnfitReason: 'Measured restart recovery exceeded the landing deadline in three interruptions' };
    const rows = {
      'compute-keep': { justification: { ...evidence, reviewDate: '2026-12-13' } },
      'compute-missing': { paid: true },
      'compute-expired': { justification: { ...evidence, reviewDate: '2026-12-11' } },
      'service-one': { kind: 'service' },
      'service-two': { kind: 'service' },
      'spot-worker': { preemptible: true },
      'burst-compute': { alwaysOn: false },
    };
    recordWorldEvents(Object.entries(rows).map(([host, meta]) => ({
      event: 'world-actor', at: now.toISOString(), by: 'RES',
      actor: host === 'compute-missing'
        ? { id: `host:${host}`, host, kind: 'host', mode: 'owner', registered: true, meta }
        : { id: `vm:${host}`, host, kind: 'vm', mode: 'owner', registered: true, wake: 'always', meta },
    })), path);

    const graph = readGraphFile('graphs/triggers/guardian-spot-workers.yaml');
    const recipe: string = graph.nodes.find((node: { node_id: string }) => node.node_id === graph.entry_node).recipe;
    const deps = liveDeps({ input: { vars: { stateRoot, seatState: join(stateRoot, 'seats') } } });
    const unexpected = (): never => { throw new Error('A daily review called an actuator'); };
    Object.assign(deps, {
      now, spot: unexpected, res: unexpected, spotAsync: unexpected, resAsync: unexpected,
      reserveHost: unexpected, stopOnDemand: unexpected, meter: unexpected,
      stageSlots: () => null, deskRows: () => [], deskRunning: () => ({}),
      runRateUsd: () => null, hqPaid: () => null, worldHosts: () => [],
      placedBatches: () => ({}), leases: () => [], rosterSampleMin: () => 5,
    });
    const rosterDir = join(deps.root, 'vm-roster');
    mkdirSync(rosterDir, { recursive: true });
    const tick = async () => {
      writeFileSync(join(rosterDir, 'snapshot.json'), JSON.stringify({
        ts: deps.now.toISOString(),
        vms: [{ host: 'compute-missing', status: 'running', inMap: true, protect: false }],
      }));
      equal((await runSpotNode(recipe.replace(/^cmd:res-spot-/, ''), deps)).outcome, 'ok');
    };
    const reviews = () => readResourceLedger(path).map(row => row as { event: string; host?: string; decision?: string })
      .filter(row => row.event === 'world-on-demand-review').map(({ host, decision }) => [host, decision]).sort();
    const expected = [
      ['compute-expired', 'drain-proposal'],
      ['compute-keep', 'keep'],
      ['compute-missing', 'drain-proposal'],
    ];
    await tick();
    ctx.recorder.event('on-demand-first-review', { rows: reviews() });
    deepStrictEqual(reviews(), expected);
    await tick();
    deepStrictEqual(reviews(), expected);
    deps.now = new Date('2026-12-12T15:04:00Z');
    await tick();
    deepStrictEqual(reviews(), [...expected,
      ['compute-expired', 'drain-proposal'],
      ['compute-keep', 'drain-proposal'],
      ['compute-missing', 'drain-proposal'],
    ].sort());
    return { ok: true };
  },
}];
