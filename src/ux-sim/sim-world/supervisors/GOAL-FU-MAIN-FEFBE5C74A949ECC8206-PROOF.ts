import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { contractDocumentBlock, type GoalContract } from '../../../kit/goal-contract/index.js';
import { loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, readLedger, type ConductorPorts, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { batchRow, goal, world } from '../fleet/fleet-place-in-two-minutes.js';
import type { SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-FEFBE5C74A949ECC8206';
const scene = `GOAL-${id}-PROOF`;
const file = 'scripts/release-loop/resume-recut-gate-waive.test.ts';
const repo = resolve(import.meta.dir, '../../../..');
const proof = { kind: 'sim', ref: `supervisors/${scene}`, status: 'new' } as const;
const contract: GoalContract = {
  contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
  core: [{ id: 'C1', claim: 'Reproduce first. If already green, close with test evidence without opening a PR. Otherwise fix or justify deleting an obsolete test.', security4: 'none', proof }],
  edges: [{ id: 'E1', case: `${id} is placed again after its first capsule failed`, expect: 'pinned', proof }],
  universe: [{ id: 'U1', universe: 'test', event: `The fleet conductor harvests ${id} with its PR open`, proof }],
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: scene, title: 'Main recovery test, failed capsule replacement and simulated open PR harvest',
  async run(ctx) {
    // Run the file and each named check separately: a green file with a missing or skipped check is not proof.
    for (const filter of [undefined, 'from this run before an append: the pre-append backup carries the waived sweep of the earlier tip', 'a re-cut run stopped at gate start is waived without re-measuring and reaches traffic-gate-passed']) {
      const args = ['test', file, ...(filter ? ['-t', filter] : [])];
      const result = spawnSync(process.execPath, args, { cwd: repo, encoding: 'utf8', timeout: 120_000, env: { ...process.env, FORCE_COLOR: '0' } });
      const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
      if (result.status !== 0 || result.error || result.signal || !/^\s*[1-9]\d* pass\s*$/m.test(output) || !/^\s*0 fail\s*$/m.test(output) || (filter && !/^\s*1 pass\s*$/m.test(output))) {
        ctx.recorder.event('recovery.test-failed', { filter: filter ?? file, status: result.status, signal: result.signal, error: result.error?.message ?? null, output: output.slice(-10000) });
        return { ok: false, reason: 'C1: focused main test did not pass', diff: `${filter ?? file}: ${result.error?.message ?? result.signal ?? ''}\n${output.slice(-5000)}` };
      }
      ctx.recorder.event('recovery.test', { filter: filter ?? 'whole file', passed: true });
    }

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

    // Exercise the alternate PR path with simulated external ports, not a claim that this green recovery has a live PR.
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
