import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import { conductorOverflowFleet } from '../../../kit/fleet-conductor/external-goal.js';
import { loadFleetConductorPolicy, readLedger, walkConductorGraph, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simCellContract } from '../fleet/cell-contract.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FLEET-CONDUCTOR-BOARD-EXTERNAL-PROOF', title: 'Board, repair and external goals run through the conductor',
  async run(ctx) {
    const policy = loadFleetConductorPolicy();
    const version = '0.4.20';
    const board = ['HAND-LOOP-DETECT', 'GRAPH-KIND-USAGE-KPI'];
    const repair = 'LAND-REPAIR-777';
    const now = new Date();
    for (const mode of ['external', 'off']) {
      const stateRoot = join(ctx.universeRoot, mode);
      const dir = join(stateRoot, 'loop-agents', 'fleet-conductor');
      mkdirSync(dir, { recursive: true });
      const row = (id: string, kind: string) => ({ id, kind, version, world: 'ops', priority: 'P0', title: id, done: 'done',
        route: 'goal', why: 'queued', status: 'verified', attempts: 0, at: now.toISOString(), triedHosts: [], goal: id + '\n\n' + contractDocumentBlock(simCellContract(id)), contract: simCellContract(id) });
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [repair]: row(repair, 'land-repair'), QUEUED: row('QUEUED', 'implement'),
        WAITING: { ...row('WAITING', 'implement'), status: 'routed', goal: undefined } } }));
      if (mode === 'external') {
        const fleet = conductorOverflowFleet({ dir, staleMin: policy.lock.staleMin, policy: {} as never, world: 'ops', version });
        assert.ok((await fleet.spawn({ target: 'child-harness', owner: 'OP', goal: 'named\nPush the finished branch again' } as never)).ok);
      }
      const launched: string[] = [];
      const ports: ConductorPorts = {
        boards: () => [version], throughput: () => ({ lands: null, target: null }),
        boardList: () => board.map(id => ({ id, title: id, status: 'yellow', priority: 'P0', doneCriterion: 'scene passes', contract: simCellContract(id) })),
        boardSet: () => true, brain: async () => null, hosts: () => ['hand-a', 'hand-b', 'hand-c'],
        accountPin: () => ({ account: null, why: 'sim' }),
        launch: (_host, _batch, goals) => { launched.push(...goals.map(g => g.id)); return { ok: true, detail: 'launched' }; },
        readBatch: () => null, pregateStart: () => ({ ok: false, detail: 'unused' }), pregatePoll: () => null,
        prView: () => ({ state: 'OPEN', isDraft: false, head: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', branch: 'fleet/land-repair-land-repair-777', labels: ['delegates:fleet'], title: '[OP] repair' }), prReady: () => false, mail: () => false,
      };
      const tick = await walkConductorGraph({ dir, now, policy, ports, runId: mode });
      const read = (file: string) => readFileSync(join(dir, file), 'utf8');
      const event = read('events.jsonl').trim().split('\n').map(line => JSON.parse(line)).find(e => e.kind === 'read');
      const last = JSON.parse(read('last-tick.json'));
      const goals = readLedger({ dir }).goals;
      ctx.recorder.event(mode, { tick, launched, event, last });
      assert.equal(tick.terminal, 'done');
      assert.ok(!tick.outcomes.includes('error'), JSON.stringify(tick));
      assert.ok(board.every(id => goals[id]), JSON.stringify(Object.keys(goals)));
      assert.ok(launched.some(id => board.includes(id)), JSON.stringify(launched));
      assert.ok(launched.includes(repair), JSON.stringify(launched));
      if (mode === 'external') assert.ok(launched.includes('ELAN-OP-NAMED'), JSON.stringify(launched));
    }
    return { ok: true };
  },
}];
