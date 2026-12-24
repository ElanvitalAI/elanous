import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { applyGoalWrite } from '../../../kit/fleet-conductor/goal-queue.js';
import { loadFleetConductorPolicy, nodeHarvest, nodePlace, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { Row } from '../../../kit/fleet-conductor/external-goal.js';
import { missionDoorFor } from '../../../kit/fleet-conductor/mission-door.js';
import type { SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-C74D3D806C1E091463EB';
const file = 'scripts/release-loop/version-node.test.ts';
const name = 'source snapshot clone failure leaves the next real CLI scenario able to retry';
const now = new Date('2026-12-24T05:00:00Z');
const unexpected = () => { throw new Error('unexpected port'); };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-C74D3D806C1E091463EB-PROOF',
  title: 'Run the recovery test, replace a failed capsule and harvest an open PR',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const test = spawnSync(process.execPath, ['test', file, '-t', name], {
      cwd: repo, encoding: 'utf8', timeout: 180_000, env: { ...process.env, FORCE_COLOR: '0' },
    });
    const output = `${test.stdout ?? ''}\n${test.stderr ?? ''}`;
    assert.equal(test.status, 0, `named test failed: ${test.error ?? ''}\n${output}`);
    assert.ok(output.includes(`(pass) ${name}`), `named test did not run: ${output}`);
    assert.match(output, /^\s*1 pass\s*$/m);
    assert.match(output, /^\s*0 fail\s*$/m);

    // The previous capsule failure and the open PR are external facts; conductor transitions are real.
    const dir = join(ctx.universeRoot, 'conductor');
    mkdirSync(dir, { recursive: true });
    const goal: Row & { files: string[] } = { id, version: 'sim', kind: 'implement', world: 'supervisors', priority: 'P0', title: id,
      done: 'Reproduce the named main test and repair it if red.', route: 'goal', why: 'recovery fixture',
      status: 'failed', attempts: 0, at: now.toISOString(), triedHosts: [], files: [file], goal: name };
    const goals: Record<string, Row & { files?: string[] }> = { [id]: goal };
    const { files: _files, ...retryRow } = { ...goal, status: 'verified' as const };
    const retry = { op: 'launch' as const, id, at: now.toISOString(), row: retryRow, retry: true, retryMax: 3, keepHosts: false };
    applyGoalWrite(goals, retry);
    applyGoalWrite(goals, retry);
    assert.equal(goals[id]!.attempts, 1);
    assert.deepEqual(goals[id]!.files, [file]);
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {} }));
    writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'mission' }, spot: {} }, limited: {} }));
    const loaded = loadFleetConductorPolicy();
    const policy = { ...loaded, yield: { ...loaded.yield, explorationShare: 0 } };
    let launches = 0;
    const head = 'a'.repeat(40);
    const ports: ConductorPorts = {
      boards: unexpected, throughput: unexpected, boardList: unexpected, boardSet: unexpected, brain: unexpected,
      readBatch: unexpected, pregateStart: unexpected, pregatePoll: unexpected, prView: () => null, prReady: unexpected, mail: unexpected,
      hosts: () => ['fleet-worker'], preemptible: () => false, accountPin: () => ({ account: null, why: 'simulation' }), launch: unexpected,
      missionAvailable: () => missionDoorFor({ nativeLogin: true, relayCli: false, relayEnabled: false, relayUrl: null }),
      readMission: () => ({ status: 'running', id: 'sim-mission' }),
      launchMission: () => { launches++; return { ok: true, id: 'sim-mission' }; },
    };
    const deps = { now, dir, policy, ports, runId: 'sim' };
    assert.equal(nodePlace(deps).outcome, 'placed');
    assert.equal(launches, 1);
    nodePlace(deps);
    assert.equal(launches, 1);
    assert.equal(readLedger(deps).goals[id]!.attempts, 1);
    assert.deepEqual(readLedger(deps).goals[id]!.files, [file]);
    const harvested = nodeHarvest({ ...deps, ports: { ...ports,
      readMission: () => ({ status: 'done', summary: `CHILD_RESULT ${id} pr=123 head=${head}` }),
      prView: () => ({ state: 'OPEN', head, isDraft: false }),
    } });
    assert.deepEqual(harvested.queued, [123]);
    ctx.recorder.event('recovery.conductor', { namedTest: name, previous: 'failed fixture', pr: 'simulated open PR' });
    return { ok: true };
  },
}];
