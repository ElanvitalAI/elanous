import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { setElanousConfigDir } from '../../../elanous-config-dir.js';
import { failures, submitFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { failureNumbers } from '../../../kit/failure-inbox/numbers.js';
import { nodeHarvest, nodePlace, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { admittedWorkers } from '../fleet/admitted-workers.js';
import { addItem, listChecklist } from '../../../release-loop/checklist.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';
import { world } from './goal-fleet-host-multi-batch-proof.js';

/** The steps themselves. They run in a process whose own state folder is the scene's root: a recovery closes only on the board of its own instance. */
export async function dedupeSteps(ctx: SimWorldScenarioContext): Promise<void> {
  setElanousConfigDir(ctx.universeRoot);
  const { universeRoot: root, seed } = ctx;
  const { d, capsules } = world(ctx, 'workers', { goals: 0 });
  const now = +d.now;
  const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
  const ref = 'probe-' + seed;
  // host is a HEAL kind on main (HEAL mail, no recovery cell); signature dedupe also covers other · loop.
  const report = { kind: 'other' as const, ref, signature: 'fleet-canary:probe/timeout' };
  const cells: string[] = [];
  let board = '';
  const sweep = () => sweepFailures(root, now, { register: (version, cell) => { cells.push(cell.id); board = version; addItem(version, cell); } });
  const first = await submitFailure('Probe timeout on build A', report, root, now);
  if (seed % 2) await sweep();
  const second = await submitFailure('Probe timeout on build B', { ...report, evidence: 'run-B' }, root, now);
  await sweep();
  assert.equal(second.id, first.id);
  const cell = 'FU-RECOVERY-' + first.id;
  assert.deepEqual(cells, [cell]);
  assert.deepEqual(Object.keys(readLedger({ dir }).goals), cells);
  assert.equal(failures(root)[0]?.count, 2);
  assert.equal(failures(root)[0]?.evidence, 'run-B');
  assert.equal(failureNumbers(root, now).failure_duplicate_merge_rate, 0.5);

  let deps = { ...d, dir, ports: { ...d.ports, readBatch: () => ({ unreachable: 'silent' }) } };
  nodePlace(deps);
  assert.equal(capsules.length, 1, JSON.stringify(readLedger(deps).goals[cell]));
  for (let i = 0; i < d.policy.placement.unreachableTicks; i++) nodeHarvest(deps);
  // A silent server may still run the body: the goal goes to another one only after the time in which the old body must have stopped.
  assert.equal(readLedger(deps).goals[cell]?.status, 'placed', JSON.stringify(readLedger(deps).goals[cell]));
  deps = { ...deps, now: new Date(now + d.policy.placement.bodyLease.oldBuildMin * 60_000) };
  nodeHarvest(deps);
  assert.equal(readLedger(deps).goals[cell]?.status, 'verified', JSON.stringify(readLedger(deps).goals[cell]));
  const next = ref + '-replacement';
  nodePlace({ ...deps, runId: 'retry', ports: { ...deps.ports, hosts: admittedWorkers([next]) } });
  assert.equal(readLedger(deps).goals[cell]?.host, next, JSON.stringify(readLedger(deps).goals[cell]));
  assert.equal(capsules.length, 2, JSON.stringify(readLedger(deps).goals[cell]));
  const pr = 100 + seed;
  // A repair of a failure that came back counts with the line that says what broke; without it the record stays open.
  const result = { plan: { slots: { slots: 1 } }, envelopes: [{ id: cell, state: 'done',
    summary: `CAUSE: src/probe.ts — the probe waited without a limit\nCHILD_RESULT ${cell} pr=${pr} head=${'a'.repeat(12)} expect=green` }] };
  nodeHarvest({ ...deps, ports: { ...deps.ports, hosts: admittedWorkers([next]), readBatch: () => JSON.stringify(result) } });
  await sweep();
  assert.equal(failures(root)[0]?.status, 'fixing', JSON.stringify(failures(root)));
  writeJsonAtomic(join(root, 'land-graph/cell-link-state.json'), { done: { [pr]: d.now.toISOString() } });
  writeJsonAtomic(join(root, 'loop-agents/judge-butler/pr-facts.json'), {});
  await sweep();
  assert.equal(readLedger(deps).goals[cell]?.status, 'done', JSON.stringify(readLedger(deps).goals[cell]));
  assert.equal(failures(root)[0]?.proof, 'PR merged #' + pr, `still open: ${failures(root)[0]?.error}`);
  const onBoard = listChecklist(board).items.find(i => i.id === cell);
  assert.deepEqual([onBoard?.status, onBoard?.evidence?.includes('PR merged #' + pr)], ['done', true]);
  assert.equal(failureNumbers(root, now).open, 0);
  assert.deepEqual(cells, [cell]);
  const recurrence = await submitFailure(first.line, report, root, now);
  assert.notEqual(recurrence.id, first.id);
  for (const change of [{ ref: next }, { signature: 'different' }, { kind: 'loop' as const }])
    await submitFailure(first.line, { ...report, ...change }, root, now);
  assert.equal(failureNumbers(root, now).open, 4);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'IMMUNE-FAIL-INTAKE-DEDUPE-SIGNATURE',
  title: 'Recurring failure keeps one recovery cell through handoff and landing',
  async run({ universeRoot, seed }) {
    const steps = 'const m = await import(process.argv[1]); await m.dedupeSteps({ universeRoot: process.argv[2], seed: Number(process.argv[3]) });';
    const r = spawnSync(process.execPath, ['-e', steps, import.meta.path, universeRoot, String(seed)], { cwd: resolve(import.meta.dir, '../../../..'),
      encoding: 'utf8', timeout: 90_000, env: { ...process.env, ELANOUS_STATE_DIR: universeRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit' } });
    return r.status === 0 ? { ok: true } : { ok: false, diff: `the steps stopped (${r.status ?? r.signal}): ${r.stderr.slice(-1500)}` };
  },
}];
