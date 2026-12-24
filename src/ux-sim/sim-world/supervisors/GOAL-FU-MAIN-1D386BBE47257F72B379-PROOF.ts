import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { contractDocumentBlock, type GoalContract } from '../../../kit/goal-contract/index.js';
import { loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, readLedger, type ConductorPorts, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { batchRow, goal, world } from '../fleet/fleet-place-in-two-minutes.js';
import type { SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-1D386BBE47257F72B379';
const scene = `GOAL-${id}-PROOF`;
const repo = resolve(import.meta.dir, '../../../..');
const file = 'src/kit/supervisor-index/board-seat-owner.e4.test.ts';
const name = 'BOARD-SEAT-OWNER (BRD) — E4 sim-world & failure paths > E4: non-pool BRD is registered under OP, owns injected ready-drought (L-SUPPLY), and connects to HQ bus as coordinator';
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

// Mirror just the path to the changed test; all other inputs remain the real checkout.
function makeMutant(root: string): string {
  for (const dir of ['', 'src', 'src/kit', 'src/kit/supervisor-index']) {
    const dest = join(root, dir);
    mkdirSync(dest, { recursive: true });
    const next = dir === '' ? 'src' : dir === 'src' ? 'kit' : dir === 'src/kit' ? 'supervisor-index' : 'board-seat-owner.e4.test.ts';
    for (const entry of readdirSync(join(repo, dir))) if (entry !== next) symlinkSync(join(repo, dir, entry), join(dest, entry));
  }
  const fixed = "'lever\\tready-drought\\tL-SUPPLY\\tSUPPLY\\tSUPPLY'";
  const old = "'lever\\tready-drought\\tL-SUPPLY\\tBRD\\tBRD'";
  const source = readFileSync(join(repo, file), 'utf8');
  if (source.split(fixed).length !== 2) throw new Error('corrected literal is missing or ambiguous');
  const mutant = join(root, file);
  writeFileSync(mutant, source.replace(fixed, old));
  return mutant;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: scene, title: 'Recovery test, failed capsule replacement and simulated open PR harvest',
  async run(ctx) {
    const before = runTest(makeMutant(join(ctx.universeRoot, 'mutant')));
    if (before.status !== 1 || before.error || before.signal || !/^\s*2 pass\s*$/m.test(before.output) || !/^\s*1 fail\s*$/m.test(before.output) || !before.output.includes(`(fail) ${name}`))
      return { ok: false, reason: 'C1: original expectation did not produce the named failure', diff: before.output.slice(-5000) };
    const after = runTest(join(repo, file));
    if (after.status !== 0 || after.error || after.signal || !/^\s*3 pass\s*$/m.test(after.output) || !/^\s*0 fail\s*$/m.test(after.output))
      return { ok: false, reason: 'C1: corrected test failed or did not run', diff: after.output.slice(-5000) };
    ctx.recorder.event('recovery.test', { before: '2 pass / 1 fail', after: '3 pass / 0 fail', name });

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
