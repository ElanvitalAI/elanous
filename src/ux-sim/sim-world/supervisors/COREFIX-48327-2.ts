import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import { loadFleetConductorPolicy, readLedger, walkConductorGraph, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simCellContract } from '../fleet/cell-contract.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-48327-2', title: 'Legacy external retry is placed',
  async run(ctx) {
    const stateRoot = ctx.universeRoot, dir = join(stateRoot, 'loop-agents', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const now = new Date(), id = 'ELAN-ELAN-RETRY-WORK', contract = simCellContract(id);
    const row = { id, version: 'elan', kind: 'implement', world: 'ops', priority: 'P0', title: id, done: 'done', route: 'goal',
      why: 'infra on host: transient — placed again (attempt not counted)', status: 'verified', attempts: 0, reauthors: 0, at: now.toISOString(), triedHosts: [], goal: id + '\n\n' + contractDocumentBlock(contract) };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: row } }));
    const launched: string[] = [];
    const ports: ConductorPorts = {
      boards: () => ['board-version'], throughput: () => ({ lands: null, target: null }),
      boardList: () => [],
      boardSet: () => true, brain: async () => null, hosts: () => ['hand-a', 'hand-b', 'hand-c'],
      accountPin: () => ({ account: null, why: 'sim' }),
      launch: (_host, _batch, goals) => { launched.push(...goals.map(g => g.id)); return { ok: true, detail: 'launched' }; },
      readBatch: () => null, pregateStart: () => ({ ok: false, detail: 'unused' }), pregatePoll: () => null, prView: () => null, prReady: () => false, mail: () => false,
    };
    const tick = await walkConductorGraph({ dir, now, policy: loadFleetConductorPolicy(), ports, runId: 'scene' });
    assert.equal(tick.terminal, 'done');
    assert.ok(!tick.outcomes.includes('error'), JSON.stringify(tick));
    assert.ok(launched.includes(id), `legacy external retry not launched: ${JSON.stringify({ launched, row: readLedger({ dir }).goals[id] })}`);
    return { ok: true };
  },
}];
