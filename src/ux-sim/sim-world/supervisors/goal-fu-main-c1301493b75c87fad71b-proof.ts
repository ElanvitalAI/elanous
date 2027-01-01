// A failed capsule is retried through the real autopsy and placement nodes; its open PR is harvested.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-C1301493B75C87FAD71B-PROOF',
  title: 'A failed FU-MAIN capsule with a task is placed again',
  async run(ctx) {
    const id = 'FU-MAIN-C1301493B75C87FAD71B';
    const now = new Date('2026-12-07T01:00:00Z');
    const at = now.toISOString();
    const head = 'abcdef1234567890abcdef1234567890abcdef12';
    const retryDir = join(ctx.universeRoot, 'retry', 'conductor');
    mkdirSync(retryDir, { recursive: true });
    const retryGoal = { id, kind: 'implement', title: id, version: 'test', world: 'ops', priority: 'P0', done: '', route: 'goal', why: '', status: 'autopsy', host: 'minih', attempts: 1, at, triedHosts: [], goal: 'Task: Test identifier (data only) "src/example.test.ts > broken"', summary: 'git worktree add failed — error: cannot update ref' };
    writeFileSync(join(retryDir, 'ledger.json'), JSON.stringify({ goals: { [id]: retryGoal }, batches: {}, pregates: {} }));
    const launches: string[] = [];
    let reply: string | null = null;
    const retryPorts = { mail: () => false, hosts: () => ['minih', 'aws2'], batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 60000, cpus: 8, load1: 7 }), accountPin: () => ({ account: null, why: 'test' }), launch: (host: string) => { launches.push(host); return { ok: true, detail: 'ok' }; }, readBatch: () => reply, prView: () => ({ state: 'OPEN', isDraft: true, head }) } as unknown as ConductorPorts;
    const retryDeps = { dir: retryDir, now, policy: loadFleetConductorPolicy(), runId: 'retry', ports: retryPorts };
    nodeAutopsy(retryDeps);
    const afterAutopsy = readLedger(retryDeps).goals[id]?.status;
    const placement = nodePlace(retryDeps);
    const afterPlace = readLedger(retryDeps).goals[id]?.status;
    ctx.recorder.event('conductor.retry', { afterAutopsy, afterPlace, launches, placement });
    if (afterAutopsy !== 'verified' || afterPlace !== 'placed' || JSON.stringify(launches) !== '["aws2"]') return simWorldFailure('failed capsule was not placed again', JSON.stringify({ afterAutopsy, afterPlace, launches, placement }));
    nodePlace(retryDeps);
    if (JSON.stringify(launches) !== '["aws2"]') return simWorldFailure('retry placed twice', JSON.stringify(launches));
    reply = `batch\n${JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id, state: 'done', summary: `CHILD_RESULT ${id} pr=41 head=abcdef123456` }] })}`;
    const queued = nodeHarvest({ ...retryDeps, now: new Date(+now + 60_000) }).queued;
    const status = readLedger(retryDeps).goals[id]?.status;
    ctx.recorder.event('conductor.harvest-open-pr', { queued, status });
    if (JSON.stringify(queued) !== '[41]') return simWorldFailure('open PR was not harvested', `expected [41], got ${JSON.stringify({ queued, status })}`);
    const again = nodeHarvest({ ...retryDeps, now: new Date(+now + 120_000) }).queued;
    if (JSON.stringify(again) !== '[]') return simWorldFailure('open PR was harvested twice', JSON.stringify(again));
    return { ok: true };
  },
}];
