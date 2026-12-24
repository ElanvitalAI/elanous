import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { contractDocumentBlock, type GoalContract } from '../../../kit/goal-contract/index.js';
import { loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, readLedger, type ConductorPorts, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { batchRow, goal, world } from '../fleet/fleet-place-in-two-minutes.js';
import type { SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-3ABFD5EC8F2B6541577A';
const scene = `GOAL-${id}-PROOF`;
const repo = resolve(import.meta.dir, '../../../..');
const file = 'scripts/release-loop/release-gate-independent-export-sim.test.ts';
const name = 'RELEASE-GATE-INDEPENDENT-OF-EXPORT sim: export failure runs the gate, then blocks prepare and publish at the join';
const proof = { kind: 'sim', ref: `supervisors/${scene}`, status: 'new' } as const;
const contract: GoalContract = {
  contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
  core: [{ id: 'C1', claim: 'Reproduce first. If already green, close with test evidence without opening a PR. Otherwise fix or justify deleting an obsolete test.', security4: 'none', proof }],
  edges: [{ id: 'E1', case: `${id} is placed again after its first capsule failed`, expect: 'pinned', proof }],
  universe: [{ id: 'U1', universe: 'test', event: `The fleet conductor harvests ${id} with its PR open`, proof }],
};

function runTest(path: string) {
  const r = spawnSync(process.execPath, ['test', path], { cwd: repo, encoding: 'utf8', timeout: 120_000, env: { ...process.env, FORCE_COLOR: '0' } });
  return { status: r.status, error: r.error?.message ?? null, signal: r.signal, output: `${r.stdout ?? ''}\n${r.stderr ?? ''}` };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: scene, title: 'Recovery test, failed capsule replacement and simulated open PR harvest',
  async run(ctx) {
    const result = runTest(file);
    if (result.status !== 0 || result.error || result.signal || !/^\s*1 pass\s*$/m.test(result.output) || !/^\s*0 fail\s*$/m.test(result.output) || !result.output.includes(`(pass) ${name}`))
      return { ok: false, reason: 'C1: named test did not run and pass', diff: result.output.slice(-5000) };
    ctx.recorder.event('recovery.test', { result: '1 pass / 0 fail', name });

    const w = world(ctx.universeRoot, 'replacement', { goals: [{ ...goal(id, 'placed', 'old'), version: '0.4.25', done: contract.core[0]!.claim, goal: `${contract.core[0]!.claim}\n\n${contractDocumentBlock(contract)}\n` }], batches: [batchRow('old', [id])], hosts: ['h1', 'h2'] });
    const dep = w.d('replacement');
    dep.ports.readBatch = () => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id, state: 'failed', summary: 'ENOSPC: no space left on device' }] });
    nodeHarvest(dep); nodeAutopsy(dep);
    const failed = w.goals()[id];
    nodePlace(dep);
    const replaced = w.goals()[id];
    if (failed?.status !== 'verified' || replaced?.status !== 'placed' || !replaced.batch || replaced.batch === 'old' || !w.seen.launched.some(x => x.endsWith(':' + id)))
      return { ok: false, reason: 'E1: failed capsule was not placed again', diff: JSON.stringify({ failed, replaced, launched: w.seen.launched }) };
    ctx.recorder.event('recovery.replaced', { old: 'old', batch: replaced.batch });

    // PR and mission are simulated external ports, not a claim about a live PR.
    const dir = join(ctx.universeRoot, 'harvest'); mkdirSync(dir, { recursive: true });
    const now = new Date('2026-12-23T12:00:00Z');
    const batch = 'first', pr = 49193, head = 'a'.repeat(40);
    const ledger: Ledger = { goals: { [id]: { id, title: id, version: '0.4.25', kind: 'implement', world: 'supervisors', priority: 'P0', done: 'Open a PR', route: 'goal', why: '', status: 'placed', batch, host: 'worker', attempts: 1, at: now.toISOString(), triedHosts: [] } }, batches: { [batch]: { id: batch, host: 'worker', goals: [id], at: now.toISOString(), state: 'placed', account: null, executionPath: 'mission', missionId: 'mission-one' } }, pregates: {} };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
    const looked: number[] = [];
    const ports = { readMission: () => ({ status: 'done', summary: `CHILD_RESULT ${id} pr=${pr} head=${head}` }), prView: (n: number) => { looked.push(n); return { state: 'OPEN', head, isDraft: false }; } } as unknown as ConductorPorts;
    const d = { dir, now, ports, policy: loadFleetConductorPolicy(undefined, ctx.universeRoot), runId: ctx.scenarioId };
    nodeHarvest(d);
    const observed = readLedger(d);
    if (observed.batches[batch]?.state !== 'harvested' || observed.goals[id]?.pr !== pr || !looked.includes(pr))
      return { ok: false, reason: 'U1: conductor did not harvest simulated open PR', diff: JSON.stringify({ batch: observed.batches[batch], goal: observed.goals[id], looked }) };
    ctx.recorder.event('recovery.harvest', { simulated: true, pr });
    return { ok: true };
  },
}];
