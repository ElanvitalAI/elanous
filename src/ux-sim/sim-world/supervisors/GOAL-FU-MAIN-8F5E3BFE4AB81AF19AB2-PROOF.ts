import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { applyGoalWrite } from '../../../kit/fleet-conductor/goal-queue.js';
import { loadFleetConductorPolicy, nodeHarvest, nodePlace, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { Row } from '../../../kit/fleet-conductor/external-goal.js';
import { missionDoorFor } from '../../../kit/fleet-conductor/mission-door.js';
import type { SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-8F5E3BFE4AB81AF19AB2';
const file = 'scripts/ci-typecheck-changed.test.ts';
const now = new Date('2026-12-23T09:00:00Z');
const unexpected = () => { throw new Error('unexpected port'); };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-8F5E3BFE4AB81AF19AB2-PROOF',
  title: 'Main-red reproduction and recovery retry with an open PR',
  async run(ctx) {
    // Run the five named tests, not an authored result. A nonzero exit, timeout or missing count is a failure.
    const repo = resolve(import.meta.dir, '../../../..');
    const test = spawnSync(process.execPath, ['test', file, '--test-name-pattern', '혼합 변경은|JSX .tsx optional|refused baseline slot is unmeasured rather than a confirmed regression|승격은 기준'], { cwd: repo, encoding: 'utf8', timeout: 120_000 });
    const output = `${test.stdout ?? ''}\n${test.stderr ?? ''}`;
    assert.equal(test.status, 0, `named test run failed: ${output}`);
    assert.match(output, /\b5 pass\b/);
    assert.match(output, /\b0 fail\b/);

    // The failed previous capsule is fixture input. All retry, placement and harvest transitions use the real conductor.
    const dir = join(ctx.universeRoot, 'conductor');
    mkdirSync(dir, { recursive: true });
    const goal: Row & { files: string[] } = { id, version: 'sim', kind: 'implement', world: 'supervisors', priority: 'P0', title: id,
      done: 'Reproduce; if already green, close without opening a PR.', route: 'goal', why: 'failure-inbox fixture',
      status: 'failed', attempts: 0, at: now.toISOString(), triedHosts: [], files: [file], goal: 'Reproduce the named main test.' };
    const goals: Record<string, Row & { files?: string[] }> = { [id]: goal };
    const { files: _files, ...retryRow } = { ...goal, status: 'verified' as const };
    const retry = { op: 'launch' as const, id, at: now.toISOString(), row: retryRow, retry: true, retryMax: 3, keepHosts: false };
    applyGoalWrite(goals, retry);
    applyGoalWrite(goals, retry); // replay after a cut must not spend another attempt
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
    const out = nodeHarvest({ ...deps, ports: { ...ports,
      readMission: () => ({ status: 'done', summary: `CHILD_RESULT ${id} pr=123 head=${head}` }),
      prView: () => ({ state: 'OPEN', head, isDraft: false }),
    } });
    assert.deepEqual(out.queued, [123]);
    ctx.recorder.event('main-red-proof', { namedTests: '5 pass 0 fail', previous: 'failed fixture', pr: 'simulated open PR' });
    return { ok: true };
  },
}];
