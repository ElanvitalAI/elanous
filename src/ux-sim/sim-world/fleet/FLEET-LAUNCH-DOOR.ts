// FLEET-LAUNCH-DOOR — a body that cannot work here is stopped at the launch door and is not a failure. Real: the batch command, the batch run, git
// and the conductor's harvest. Synthetic: the bodies, the lease desk and the host's answer.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeHarvest, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { repairAttemptOf } from '../../../land-graph/repair-attempt.js';
import { loadFleetBatchPolicy, runFleetBatch, type RunFleetBatchInput } from '../../../worker/fleet-batch.js';
import { acquireLease, fileLeaseStore } from '../../../nexus/cell-writer-lease.js';
import { buildHas } from '../../../worker/launch-door.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'FLEET-LAUNCH-DOOR', START = '2026-12-23T00:00:00.000Z';
const proof = { kind: 'sim', ref: `fleet/${CELL}`, status: 'new', driver: 'real' };
const contract = { contract: 'goal-contract@1', sim: { device: 'fleet', status: 'exists' }, core: [{ id: 'C1', claim: 'The door answers', security4: 'none', proof }],
  edges: [{ id: 'E1', case: 'An old build', expect: 'pinned', proof }], universe: [{ id: 'U1', universe: 'test', event: 'A launch', proof }] };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL, title: 'No input, a cell already worked, an old build and no room stop at the launch door and count as no failure',
  async run(ctx) {
    const root = ctx.universeRoot;
    // 1. The batch command: a goal without a contract and one whose build this host does not know never reach a body.
    const goals = join(root, 'goals.json');
    writeFileSync(goals, JSON.stringify([{ id: 'ok', goal: 'Work', contract }, { id: 'bare', goal: 'Work' }, { id: 'ahead', goal: 'Work', contract, build: 'f'.repeat(40) }]));
    const preload = join(root, 'host.ts'), tree = join(import.meta.dir, '../../../..');
    writeFileSync(preload, `import { spyOn } from 'bun:test';
      import * as batch from ${JSON.stringify(join(tree, 'src/worker/fleet-batch.ts'))}; import * as hq from ${JSON.stringify(join(tree, 'src/worker/fleet-hq.ts'))}; import * as brain from ${JSON.stringify(join(tree, 'src/kit/brain-supply/index.ts'))};
      spyOn(hq, 'liveFleetIdentity').mockReturnValue({ hqIdentity: process.env.SIM_ROLE, hqHost: 'hq', remote: () => false });
      spyOn(batch, 'liveBatchHost').mockReturnValue({ hostname: 'pad-1', cpus: 16, load1: 0, totalRamMb: 65536, freeRamMb: 60000 });
      spyOn(brain, 'brainReceiptFor').mockImplementation(async () => { console.error('BRAIN ASKED'); return { ok: false, refused: 'synthetic', attempts: [] }; });`);
    const command = async (file: string, role: string, ...more: string[]) => {
      const cli = await simCli(['fleet', 'batch', '--goals-file', file, '--json', ...more], { mode: 'spawn', allowPaths: [['fleet', 'batch']], stateRoot: root, configRoot: join(root, 'config'), env: { BUN_OPTIONS: `--preload ${preload}`, SIM_ROLE: role } });
      const said = (JSON.parse(cli.stdout) as { envelopes: { id: string; state: string; refusal?: string }[] }).envelopes;
      return { said: said.map(e => [e.id, e.state, e.refusal ?? null]), brain: cli.stderr.includes('BRAIN ASKED') };
    };
    assert.deepEqual((await command(goals, 'other', '--dry-run')).said, [['bare', 'refused', 'no-input'], ['ahead', 'refused', 'old-build'], ['ok', 'planned', null]]);
    // HQ sends the body on: its own build says nothing about the host that will run it. That host asks again.
    assert.deepEqual((await command(goals, 'hq', '--dry-run')).said.filter(x => x[2]), [['bare', 'refused', 'no-input']]);
    // A cell somebody holds is answered before any brain is asked; a free one goes on to the brain.
    const lease = (cell: string) => { const file = join(root, `${cell}.json`); writeFileSync(file, JSON.stringify([{ id: cell, goal: 'Work', contract, cell, files: ['a.test.ts'] }])); return file; };
    const got = acquireLease(fileLeaseStore(join(root, 'config', 'nexus', 'cell-writer-leases.jsonl')), { version: 'fleet', cell: 'CELL-HELD', seat: 'another-seat', worktree: '', head: 'unknown', nowMs: Date.now() }, 45);
    assert.equal(got.ok, true);
    assert.deepEqual(await command(lease('CELL-HELD'), 'other'), { said: [['CELL-HELD', 'refused', 'already-running']], brain: false });
    assert.equal((await command(lease('CELL-FREE'), 'other')).brain, true);

    // 2. Real git: the build has an older commit, does not have a newer one, and «unknown» is not «yes».
    const repo = join(root, 'repo'); mkdirSync(repo);
    const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd: repo, encoding: 'utf8' }).trim();
    git('init', '-q'); git('commit', '-q', '--allow-empty', '-m', 'old'); const old = git('rev-parse', 'HEAD');
    git('commit', '-q', '--allow-empty', '-m', 'new'); const newer = git('rev-parse', 'HEAD');
    const run = (a: readonly string[]) => spawnSync('git', [...a], { cwd: repo, stdio: 'ignore' });
    assert.deepEqual([buildHas(old, newer, run), buildHas(newer, old, run), buildHas('e'.repeat(40), newer, run), buildHas(old, '', run), buildHas('--all', newer, run)], [true, false, null, null, null]);

    // 3. The batch run: a cell somebody works, and a host without room. No body starts.
    let bodies = 0;
    const fleet = { spawn: async () => { bodies += 1; return { ok: false, refused: 'captured', selection: null }; }, collect: async () => ({ refused: 'captured' }), stop: async () => ({ ok: false, refused: 'captured' }) } as unknown as RunFleetBatchInput['fleet'];
    const { slotWait: _wait, ...policy } = loadFleetBatchPolicy();
    const batch = (load1: number) => runFleetBatch({ goals: [{ id: 'g', goal: 'Work', cellId: 'CELL-A' }], kind: 'child-harness', fleet, policy, hqHost: null,
      host: { hostname: 'pad-1', totalRamMb: 65536, freeRamMb: 60000, cpus: 16, load1 },
      cellDoor: { claim: () => ({ ok: false, detail: 'held by batch-7' }), bind: () => {}, release: () => {} } as unknown as RunFleetBatchInput['cellDoor'] });
    const taken = (await batch(0)).envelopes[0]!, full = (await batch(64)).envelopes[0]!;
    assert.deepEqual([taken.state, taken.refusal, taken.summary, full.state, full.refusal, bodies], ['refused', 'already-running', 'cell CELL-A not claimed: held by batch-7', 'refused', 'no-slot', 0]);

    // 4. The conductor: a host with free slots and an old build gives the goal back untouched. A repair is offered to another host as well.
    const dir = join(root, 'conductor'); mkdirSync(dir);
    const goal = (id: string, batchId: string) => ({ id, title: id, version: '0.0.0', kind: 'implement', world: 'fleet', priority: 'P0', done: '', route: 'goal', why: '', status: 'placed', attempts: 1, at: START, triedHosts: ['pad-1'], goal: 'Work', batch: batchId });
    const row = (id: string, g: string) => ({ id, host: 'pad-1', goals: [g], at: START, state: 'placed', account: null, executionPath: 'capsule', hostClass: 'local' });
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ pregates: {}, goals: { a: goal('a', 'b1'), c: goal('c', 'b2'), d: goal('d', 'b3'), e: goal('e', 'b3') },
      batches: { b1: row('b1', 'a'), b2: row('b2', 'c'), b3: { ...row('b3', 'd'), goals: ['d', 'e'] } } }));
    const reply = (id: string, state: string, more: object) => JSON.stringify({ plan: { slots: { slots: 4 } }, envelopes: [{ id, state, summary: 'the installed build does not have 0123456789ab', ...more }] });
    const replies: Record<string, string> = { b1: reply('a', 'refused', { refusal: 'old-build' }), b2: reply('c', 'failed', {}),
      b3: reply('d', 'refused', { refusal: 'old-build' }) };   // e has no answer: it may be running
    await nodeHarvest({ dir, now: new Date('2026-12-23T00:10:00.000Z'), runId: 'sim', policy: loadFleetConductorPolicy(), ports: { mail: () => true, readBatch: (_h: string, id: string) => replies[id]! } as unknown as ConductorPorts });
    const l = readLedger({ dir });
    assert.deepEqual([l.goals.a!.status, l.goals.a!.why, l.batches.b1!.state, l.batches.b2!.state], ['verified', 'infra on pad-1: old build — placed again (attempt not counted)', 'refused', 'harvested']);
    assert.notEqual(l.goals.c!.why, l.goals.a!.why);
    assert.ok(!l.goals.e!.why.includes('placed again'), l.goals.e!.why);
    assert.equal(l.batches.b3!.state, 'harvested');
    const attempt = (refusal: string) => repairAttemptOf('fc-202612230900-1', reply('r', 'refused', { refusal })).roomRefused ?? false;
    assert.deepEqual([attempt('old-build'), attempt('no-slot'), attempt('no-input'), attempt('already-running')], [true, true, false, false]);
    return { ok: true };
  },
}];
