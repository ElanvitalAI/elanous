import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { failures } from '../../../kit/failure-inbox/index.js';
import { loadFleetConductorPolicy, nodeHarvest, readLedger, takeShipTicketsFromLedger, tellUnnamed, writeShipResultToLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { settleOutcomes } from '../../../kit/fleet-conductor/harvest-outcomes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-2C057F2E-13068-1-PROOF',
  title: 'A shipped commit is not a fleet failure',
  async run(ctx) {
    const head = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', start = '2026-12-22T03:00:00.000Z';
    const policy = loadFleetConductorPolicy();
    for (const terminal of [false, true]) {
      const root = join(ctx.universeRoot, terminal ? 'failed' : 'shipped');
      const dir = join(root, 'loop-agents', 'fleet-conductor');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ pregates: {},
        goals: { m: { id: 'm', title: 'm', version: '0.4.24', kind: 'implement', world: 'fleet', priority: 'P0', done: '', route: 'goal', why: '', status: 'placed', attempts: 0, at: start, triedHosts: [], batch: 'b', terms: { commitOnly: true } } },
        batches: { b: { id: 'b', host: 'spot-1', goals: ['m'], at: start, state: 'placed', account: null, executionPath: 'mission', hostClass: 'local' } } }));
      const ports = { hosts: () => ['spot-1'], mail: () => true, readMission: () => ({ status: 'done', summary: `COMMIT_ONLY_BRANCH head=${head} branch=work/m repo=/tmp/repo` }) } as unknown as ConductorPorts;
      const d = { dir, now: new Date('2026-12-22T03:01:00.000Z'), runId: 'r', policy, ports };
      nodeHarvest(d);
      const l = readLedger({ dir });
      if (l.batches.b?.outcomes?.[0]?.class !== 'handed-over') return { ok: false, diff: 'Harvest did not retain the handover' };
      let job = takeShipTicketsFromLedger(d, l)[0]!;
      writeShipResultToLedger(d, l, job, { ok: false, unreached: true, detail: 'offline' }, []);
      settleOutcomes(l.batches, l.goals);
      if (l.batches.b?.outcomes?.[0]?.class !== 'handed-over') return { ok: false, diff: 'Retry was not pending' };
      job = takeShipTicketsFromLedger(d, l)[0]!;
      if (terminal) writeShipResultToLedger(d, l, job, { ok: false, detail: 'synthetic transfer rejected' }, []);
      else writeShipResultToLedger(d, l, job, { ok: true, pr: 0, head }, []);
      settleOutcomes(l.batches, l.goals);
      tellUnnamed(d, l);
      tellUnnamed(d, l);
      const outcome = l.batches.b?.outcomes?.[0];
      const cases = failures(root);
      ctx.recorder.event('shipment', { terminal, outcome: outcome?.class, cases: cases.length });
      if (terminal) {
        if (outcome?.class !== 'agent-fail' || !outcome.inboxCase || cases.length !== 1) return { ok: false, diff: `Terminal shipment failure was hidden: ${outcome?.class}, cases=${cases.length}` };
      } else {
        if (l.goals.m?.commit?.head !== head || l.goals.m?.commit?.ref !== 'refs/heads/work/m' || l.goals.m?.pr) return { ok: false, diff: 'Pinned commit or ref was lost or mislabeled as a PR' };
        if (outcome?.class !== 'commit' || outcome.inboxCase || cases.length !== 0) return { ok: false, diff: `Shipped commit became ${outcome?.class}, cases=${cases.length}` };
      }
    }
    return { ok: true };
  },
}];
