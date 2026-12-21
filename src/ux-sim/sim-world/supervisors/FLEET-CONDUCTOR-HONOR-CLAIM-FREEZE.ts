import { isDeepStrictEqual } from 'node:util';
import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import { loadFleetConductorPolicy, readLedger, walkConductorGraph, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { setOpsValue, unsetOpsValue } from '../../../kit/ops-values/live.js';
import { opsLedgerPath } from '../../../kit/ops-values/store.js';
import { FREEZE_KEY } from '../../../kit/work-pull/claim-freeze-live.js';
import { simCellContract } from '../fleet/cell-contract.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-CONDUCTOR-HONOR-CLAIM-FREEZE', title: 'Claim freeze keeps repairs running and releases board goals only when disabled',
  async run(ctx) {
    const policy = loadFleetConductorPolicy();
    const version = '0.4.23';
    const board = ['HAND-LOOP-DETECT', 'GRAPH-KIND-USAGE-KPI'];
    const repair = 'LAND-REPAIR-777';
    const now = new Date();
    for (const mode of ['on', 'off', 'unreadable']) {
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
      const contract = simCellContract(repair);
      const repairRow = {
        id: repair, kind: 'land-repair', version, world: 'ops', priority: 'P0', title: repair, done: 'done',
        route: 'goal', why: 'queued', status: 'verified', attempts: 0, at: now.toISOString(), triedHosts: [],
        goal: repair + '\n\n' + contractDocumentBlock(contract), contract,
      };
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [repair]: repairRow } }));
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
      const { claimFreeze, candidates } = JSON.parse(readFileSync(join(dir, 'candidates.json'), 'utf8'));
      const goals = Object.keys(readLedger({ dir }).goals).sort();
      ctx.recorder.event(mode, { tick, claimFreeze, goals, launched });
      assert.equal(tick.terminal, 'done');
      assert.ok(!tick.outcomes.includes('error'), JSON.stringify(tick));
      if (mode === 'off') {
        assert.equal(claimFreeze, undefined);
        assert.deepEqual(goals, ['GRAPH-KIND-USAGE-KPI', 'HAND-LOOP-DETECT', 'LAND-REPAIR-777']);
        assert.ok(launched.some(id => board.includes(id)), JSON.stringify(launched));
      } else {
        if (!isDeepStrictEqual(goals, ['LAND-REPAIR-777']) || !isDeepStrictEqual(launched, ['LAND-REPAIR-777'])) {
          return {
            ok: false, reason: `Freeze ${mode} should allow only the repair. Goals: ${goals.join(', ')}`,
            diff: JSON.stringify({ goals, launched, claimFreeze }),
          };
        }
        assert.deepEqual(candidates, []);
        assert.equal(claimFreeze, mode === 'on' ? 'claim freeze: board 0' : 'claim freeze: board 0 (unreadable)');
      }
    }
    return { ok: true };
  },
}];
