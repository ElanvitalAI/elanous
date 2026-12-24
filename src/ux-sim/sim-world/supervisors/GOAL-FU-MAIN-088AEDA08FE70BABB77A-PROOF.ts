import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadFleetConductorPolicy, nodeHarvest, nodePlace, readLedger, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simCellContract } from '../fleet/cell-contract.js';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import type { SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-088AEDA08FE70BABB77A';
const head = 'abcdef1234567890abcdef1234567890abcdef12';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: `GOAL-${id}-PROOF`, title: 'Recovery replacement test and repeated capsule harvest',
  async run(ctx) {
    try {
      const root = resolve(import.meta.dir, '../../../..');
      const file = 'scripts/graph-units/verbs-runner-compat.test.ts';
      const source = readFileSync(join(root, file), 'utf8');
      assert.ok(!source.includes("test('verb-decide routes an outcome-less prompt response through its declared failed exit'"));
      assert.ok(source.includes("test('verb-decide routes an off-menu capability choice through its declared failed exit'"));
      const test = Bun.spawnSync(['bun', 'test', file, '-t', 'verb-decide routes an off-menu capability choice through its declared failed exit'], { cwd: root, stdout: 'pipe', stderr: 'pipe' });
      const output = new TextDecoder().decode(test.stdout) + new TextDecoder().decode(test.stderr);
      assert.equal(test.exitCode, 0, output);
      assert.match(output, /\b1 pass\b/);
      assert.match(output, /\b0 fail\b/);
      const dir = join(ctx.universeRoot, 'fleet-conductor'); mkdirSync(dir, { recursive: true });
      const at = '2026-12-23T00:00:00.000Z';
      const goal = { id, title: id, done: 'Open a PR', version: 'sim', kind: 'implement', world: 'fleet', priority: 'P0', route: 'goal', why: '', status: 'verified', at, attempts: 1, triedHosts: [], files: ['scripts/graph-units/verbs-runner-compat.test.ts'], goal: `${id} — recovery\n\n${contractDocumentBlock(simCellContract(id))}\n` } as unknown as GoalRow;
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal }, batches: { old: { id: 'old', host: 'sim-host', goals: [id], at, state: 'harvested', account: null, executionPath: 'capsule' } }, pregates: {} }));
      writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'capsule' }, spot: {} }, limited: {} }));
      let launches = 0;
      const policy = loadFleetConductorPolicy();
      const ports = { hosts: () => ['sim-host'], preemptible: () => false, batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 65536, cpus: 32 }), accountPin: () => ({ account: null, why: 'sim' }), prView: () => ({ state: 'OPEN', isDraft: true, head }), missionAvailable: () => ({ door: 'native', why: 'sim' }),
        launch: () => { launches++; return { ok: true, detail: 'sim' }; }, readBatch: () => JSON.stringify({ envelopes: [{ id, state: 'done', summary: `CHILD_RESULT ${id} pr=321 head=${head}` }] }), mail: () => true, crossStatus: () => new Map(), mainSubjectsRead: () => [], boardList: () => [] } as unknown as ConductorPorts;
      const d: ConductorDeps = { dir, runId: 'sim', now: new Date(at), ports, policy: { ...policy, placement: { ...policy.placement, hostBatchesMax: 100, hostCoresPerBatch: 1 }, yield: { ...policy.yield, explorationShare: 0, subagentShare: 0 } } };
      nodePlace(d); nodePlace(d);
      assert.equal(launches, 1, 'repeated placement launches once');
      assert.equal(readLedger(d).goals[id]?.status, 'placed');
      nodeHarvest(d); nodeHarvest(d);
      const ledger = readLedger(d);
      assert.equal(ledger.goals[id]?.pr, 321);
      const batch = Object.values(ledger.batches).find(b => b.id !== 'old');
      assert.equal(batch?.outcomes?.[0]?.class, 'pr');
      ctx.recorder.event('recovery-proof', { replacementPass: true, launches, pr: ledger.goals[id]?.pr });
      return { ok: true };
    } catch (error) { return { ok: false, diff: error instanceof Error ? error.stack ?? error.message : String(error) }; }
  },
}];
