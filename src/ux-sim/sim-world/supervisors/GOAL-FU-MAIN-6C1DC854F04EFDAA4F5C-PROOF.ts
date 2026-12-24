import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeHarvest, nodeAutopsy, nodePlace, readLedger, type ConductorPorts, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { batchRow, goal, world } from '../fleet/fleet-place-in-two-minutes.js';
import { contractDocumentBlock, type GoalContract } from '../../../kit/goal-contract/index.js';
import type { SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-6C1DC854F04EFDAA4F5C';
const scene = `GOAL-${id}-PROOF`;
const proof = { kind: 'sim', ref: `supervisors/${scene}`, status: 'new' } as const;
const contract: GoalContract = {
  contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
  core: [{ id: 'C1', claim: 'Reproduce first and close without a PR if green.', security4: 'none', proof }],
  edges: [{ id: 'E1', case: 'Place again after a failed capsule', expect: 'pinned', proof }],
  universe: [{ id: 'U1', universe: 'test', event: 'Harvest a goal with an open PR', proof }],
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: scene,
  title: 'Telegram failure report: focused test, failed placement retry, and open PR harvest',
  async run(ctx) {
    const test = spawnSync('bun', ['test', 'src/telegram-intake-failure.test.ts'], { cwd: process.cwd(), encoding: 'utf8', timeout: 120_000 });
    const output = `${test.stdout ?? ''}\n${test.stderr ?? ''}`;
    ctx.recorder.event('focused-test', { status: test.status, output });
    if (test.error || test.status !== 0 || !/\b1 pass\b/.test(output) || !/\b0 fail\b/.test(output))
      return { ok: false, reason: 'C1: focused test did not pass', diff: output };

    const now = new Date('2026-12-23T12:00:00Z');
    const dir = join(ctx.universeRoot, 'fu-main-harvest');
    mkdirSync(dir, { recursive: true });
    const batch = 'first', pr = 12345, head = 'a'.repeat(40);
    const ledger: Ledger = { goals: { [id]: { id, title: id, version: '0.4.25', kind: 'implement', world: 'supervisors', priority: 'P0', done: 'Open a PR', route: 'goal', why: '', status: 'placed', batch, host: 'worker', attempts: 1, at: now.toISOString(), triedHosts: [] } }, batches: { [batch]: { id: batch, host: 'worker', goals: [id], at: now.toISOString(), state: 'placed', account: null, executionPath: 'mission', missionId: 'mission-one' } }, pregates: {} };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
    const looked: number[] = [];
    const ports = { readMission: () => ({ status: 'done', summary: `CHILD_RESULT ${id} pr=${pr} head=${head}` }), prView: (n: number) => { looked.push(n); return { state: 'OPEN', head, isDraft: false }; } } as unknown as ConductorPorts;
    const d = { dir, now, ports, policy: loadFleetConductorPolicy(undefined, ctx.universeRoot), runId: ctx.scenarioId };
    nodeHarvest(d);
    const observed = readLedger(d);
    if (observed.batches[batch]?.state !== 'harvested' || observed.goals[id]?.pr !== pr || !looked.includes(pr))
      return { ok: false, reason: 'U1: open PR was not harvested', diff: JSON.stringify({ observed, looked }) };

    const w = world(ctx.universeRoot, 'fu-main-replace', { goals: [{ ...goal(id, 'placed', 'old'), version: '0.4.25', done: 'Reproduce the failure and verify the result', goal: `${id}\n\n${contractDocumentBlock(contract)}\n` }], batches: [batchRow('old', [id])], hosts: ['h1', 'h2'] });
    const dep = w.d('replace');
    dep.ports.readBatch = () => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id, state: 'failed', summary: 'ENOSPC: no space left on device' }] });
    nodeHarvest(dep);
    nodeAutopsy(dep);
    const afterFailure = w.goals()[id];
    nodePlace(dep);
    const afterPlace = w.goals()[id];
    if (afterFailure?.status !== 'verified' || afterPlace?.status !== 'placed' || !afterPlace.batch || afterPlace.batch === 'old' || !w.seen.launched.some(x => x.endsWith(':' + id)))
      return { ok: false, reason: 'E1: failed capsule was not placed again', diff: JSON.stringify({ afterFailure, afterPlace, launched: w.seen.launched }) };
    return { ok: true };
  },
}];
