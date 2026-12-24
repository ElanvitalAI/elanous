import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadFleetConductorPolicy, nodeHarvest, nodePlace, readLedger, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import { simCellContract } from '../fleet/cell-contract.js';
import type { SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-438B3B1EBCB0A7254FDF';
const file = 'scripts/release-loop/resume-recut-gate-waive.test.ts';
const name = 'an evidence run of another version is refused before any waiver event is written';
const head = 'abcdef1234567890abcdef1234567890abcdef12'; // synthetic PR head, not the tested main commit

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: `GOAL-${id}-PROOF`,
  title: 'Recovery test, repeated placement and synthetic open-PR harvest',
  async run(ctx) {
    try {
      const root = resolve(import.meta.dir, '../../../..');
      const test = spawnSync(process.execPath, ['test', file, '-t', name], { cwd: root, encoding: 'utf8', timeout: 120_000 });
      const output = `${test.stdout ?? ''}\n${test.stderr ?? ''}`;
      assert.equal(test.error, undefined, String(test.error));
      assert.equal(test.status, 0, output);
      assert.match(output, /\b1 pass\b/);
      assert.match(output, /\b0 fail\b/);
      ctx.recorder.event('reported-test', { file, name, output });

      // Isolated synthetic conductor universe; the real no-PR outcome is not a PR harvest.
      const dir = join(ctx.universeRoot, 'fleet-conductor');
      mkdirSync(dir, { recursive: true });
      const at = '2026-12-23T00:00:00.000Z';
      const goal = { id, title: id, done: 'Open a PR', version: 'sim', kind: 'implement', world: 'fleet', priority: 'P0', route: 'goal', why: '', status: 'verified', at, attempts: 1, triedHosts: [], files: [file], goal: `${id} — recovery\n\n${contractDocumentBlock(simCellContract(id))}\n` } as unknown as GoalRow;
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal }, batches: { old: { id: 'old', host: 'sim-host', goals: [id], at, state: 'harvested', account: null, executionPath: 'capsule' } }, pregates: {} }));
      writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'capsule' }, spot: {} }, limited: {} }));
      let launches = 0;
      const ports = { hosts: () => ['sim-host'], preemptible: () => false, batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 65536, cpus: 32 }), accountPin: () => ({ account: null, why: 'sim' }), prView: () => ({ state: 'OPEN', isDraft: true, head }), missionAvailable: () => ({ door: 'native', why: 'sim' }), launch: () => { launches++; return { ok: true, detail: 'sim' }; }, readBatch: () => JSON.stringify({ envelopes: [{ id, state: 'done', summary: `CHILD_RESULT ${id} pr=321 head=${head}` }] }), mail: () => true, crossStatus: () => new Map(), mainSubjectsRead: () => [], boardList: () => [] } as unknown as ConductorPorts;
      const policy = loadFleetConductorPolicy();
      const deps: ConductorDeps = { dir, runId: 'sim', now: new Date(at), ports, policy: { ...policy, placement: { ...policy.placement, hostBatchesMax: 100, hostCoresPerBatch: 1 }, yield: { ...policy.yield, explorationShare: 0, subagentShare: 0 } } };
      nodePlace(deps); nodePlace(deps);
      assert.equal(launches, 1);
      assert.equal(readLedger(deps).goals[id]?.status, 'placed');
      nodeHarvest(deps); nodeHarvest(deps);
      const ledger = readLedger(deps);
      assert.equal(ledger.goals[id]?.pr, 321);
      assert.equal(Object.values(ledger.batches).find(batch => batch.id !== 'old')?.outcomes?.[0]?.class, 'pr');
      ctx.recorder.event('synthetic-replacement-and-harvest', { launches, pr: ledger.goals[id]?.pr });
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: error instanceof Error ? error.stack ?? error.message : String(error) };
    }
  },
}];
