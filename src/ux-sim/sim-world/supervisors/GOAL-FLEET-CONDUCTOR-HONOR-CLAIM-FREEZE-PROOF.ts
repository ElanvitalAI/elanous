import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import { conductorOverflowFleet } from '../../../kit/fleet-conductor/external-goal.js';
import { loadFleetConductorPolicy, readLedger, walkConductorGraph, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { setOpsValue, unsetOpsValue } from '../../../kit/ops-values/live.js';
import { opsLedgerPath } from '../../../kit/ops-values/store.js';
import { FREEZE_KEY } from '../../../kit/work-pull/claim-freeze-live.js';
import { simCellContract } from '../fleet/cell-contract.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FLEET-CONDUCTOR-HONOR-CLAIM-FREEZE-PROOF', title: 'Claim freeze holds board work while repair and external goals still launch',
  async run(ctx) {
    const policy = loadFleetConductorPolicy();
    const version = '0.4.20';
    const board = ['HAND-LOOP-DETECT', 'GRAPH-KIND-USAGE-KPI'];
    const repair = 'LAND-REPAIR-777';
    const now = new Date();
    for (const mode of ['on', 'external', 'off', 'unreadable']) {
      const stateRoot = join(ctx.universeRoot, mode);
      const dir = join(stateRoot, 'loop-agents', 'fleet-conductor');
      mkdirSync(dir, { recursive: true });
      if (mode === 'unreadable') {
        const db = opsLedgerPath(stateRoot);
        mkdirSync(dirname(db), { recursive: true });
        writeFileSync(db, 'broken ledger');
      } else {
        const key = FREEZE_KEY.enabled;
        assert.ok((await setOpsValue({ key, value: 'true', by: 'OP', why: 'freeze scene' }, { stateRoot })).ok);
        if (mode === 'off') assert.ok((await unsetOpsValue(key, 'OP', 'resume board', { stateRoot })).ok);
      }
      const row = (id: string, kind: string) => ({ id, kind, version, world: 'ops', priority: 'P0', title: id, done: 'done',
        route: 'goal', why: 'queued', status: 'verified', attempts: 0, at: now.toISOString(), triedHosts: [], goal: id + '\n\n' + contractDocumentBlock(simCellContract(id)), contract: simCellContract(id) });
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [repair]: row(repair, 'land-repair'), QUEUED: row('QUEUED', 'implement'),
        WAITING: { ...row('WAITING', 'implement'), status: 'routed', goal: undefined } } }));
      if (mode === 'external') {
        const fleet = conductorOverflowFleet({ dir, staleMin: policy.lock.staleMin, policy: {} as never, world: 'ops', version });
        assert.ok((await fleet.spawn({ target: 'child-harness', owner: 'OP', goal: 'named' } as never)).ok);
      }
      const launched: string[] = [];
      const ports: ConductorPorts = {
        boards: () => [version], throughput: () => ({ lands: null, target: null }),
        boardList: () => board.map(id => ({ id, title: id, status: 'yellow', priority: 'P0', doneCriterion: 'scene passes', contract: simCellContract(id) })),
        boardSet: () => true, brain: async () => null, hosts: () => ['hand-a', 'hand-b', 'hand-c'],
        accountPin: () => ({ account: null, why: 'sim' }),
        launch: (_host, _batch, goals) => { launched.push(...goals.map(g => g.id)); return { ok: true, detail: 'launched' }; },
        readBatch: () => null, pregateStart: () => ({ ok: false, detail: 'unused' }), pregatePoll: () => null,
        // 출처: #48252 동결 중에도 수리 가능한 열린 PR을 제공한다.
        prView: () => ({ state: 'OPEN', isDraft: false, head: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', branch: 'fleet/land-repair-land-repair-777', labels: ['delegates:fleet'], title: '[OP] repair' }), prReady: () => false, mail: () => false,
      };
      const tick = await walkConductorGraph({ dir, now, policy, ports, runId: mode });
      const read = (file: string) => readFileSync(join(dir, file), 'utf8');
      const event = read('events.jsonl').trim().split('\n').map(line => JSON.parse(line)).find(e => e.kind === 'read');
      const last = JSON.parse(read('last-tick.json'));
      const goals = readLedger({ dir }).goals;
      ctx.recorder.event(mode, { tick, launched, event, claimFreeze: last.claimFreeze });
      assert.equal(tick.terminal, 'done');
      assert.ok(!tick.outcomes.includes('error'), JSON.stringify(tick));
      const message = mode === 'off' ? undefined : mode === 'unreadable' ? 'claim freeze: board 0 (unreadable)' : 'claim freeze: board 0';
      assert.equal(event.claimFreeze, message);
      assert.equal(last.claimFreeze, message);
      if (mode === 'off') {
        assert.ok(board.every(id => goals[id]), JSON.stringify(Object.keys(goals)));
        assert.ok(launched.some(id => board.includes(id)), JSON.stringify(launched));
      } else {
        assert.deepEqual(JSON.parse(read('candidates.json')).candidates, []);
        assert.ok(board.every(id => !goals[id]));
        assert.equal(goals.WAITING?.status, 'routed');
        assert.equal(goals.QUEUED?.status, 'verified');
        assert.deepEqual(launched.sort(), mode === 'external' ? ['ELAN-OP-NAMED', repair] : [repair]);
      }
    }
    return { ok: true };
  },
}];
