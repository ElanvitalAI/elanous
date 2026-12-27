import assert from 'node:assert/strict';
import type { SimWorldScenario } from '../types.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { resetEffectiveInstanceRoot } from '../../../instance/resolve.js';
import { failures, submitFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { ledgerPath, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { listChecklist, setItem } from '../../../release-loop/checklist.js';

// Collect each sealed promise before reporting failures, so one red does not hide the rest.
async function measureParts(root: string, seed: number): Promise<string[]> {
  const report = () => submitFailure(`Worker stopped responding in seed ${seed}`, { kind: 'loop', signature: 'worker-stop' }, root);
  const first = await report();
  const second = await report();
  const sweep = () => sweepFailures(root, Date.now(), { brain: async () => 'P0 medium STRUCTURAL' });
  await sweep();
  const cell = 'FU-RECOVERY-' + first.id;
  const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
  const initial = failures(root);
  const goal = readLedger({ dir }).goals[cell];
  const version = goal?.version;
  const intake = { ids: [first.id, second.id], rows: initial.map(r => ({ id: r.id, count: r.count })) };
  const handoff = { row: initial.map(r => ({ id: r.id, cell: r.cell, goalId: r.goalId, verdict: r.verdict })), goal: goal && { id: goal.id, why: goal.why } };
  const retryLedger = readLedger({ dir });
  if (retryLedger.goals[cell]) retryLedger.goals[cell]!.status = 'failed';
  writeJsonAtomic(ledgerPath({ dir }), retryLedger);
  await sweep();
  await sweep();
  const initialBoard = version ? listChecklist(version).items : [];
  // Two different diagnostics with the same explicit signature must still own one cell.
  const signatureRoot = mkdtempSync(join(root, 'signature-'));
  process.env.ELANOUS_STATE_DIR = signatureRoot;
  process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
  setElanousConfigDir(signatureRoot);
  resetEffectiveInstanceRoot();
  const signatureFirst = await submitFailure('Worker stopped responding', { kind: 'loop', signature: 'same-worker' }, signatureRoot);
  await submitFailure('Worker lost heartbeat', { kind: 'loop', signature: 'same-worker' }, signatureRoot);
  await sweepFailures(signatureRoot, Date.now(), { brain: async () => 'P0 medium STRUCTURAL' });
  const signatureDir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', signatureRoot);
  const signatureVersion = readLedger({ dir: signatureDir }).goals['FU-RECOVERY-' + signatureFirst.id]?.version;
  const signatureCells = signatureVersion ? listChecklist(signatureVersion).items.filter(i => i.id.startsWith('FU-RECOVERY-')).map(i => i.id) : [];
  process.env.ELANOUS_STATE_DIR = root;
  process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
  setElanousConfigDir(root);
  resetEffectiveInstanceRoot();
  const other = await submitFailure('Database connection lost permanently', { kind: 'loop', signature: 'database-loss' }, root);
  await sweep();
  const ledger = readLedger({ dir });
  const otherCell = 'FU-RECOVERY-' + other.id;
  if (ledger.goals[cell]) Object.assign(ledger.goals[cell]!, { status: 'done', pr: 42 });
  writeJsonAtomic(ledgerPath({ dir }), ledger);
  writeJsonAtomic(join(root, 'loop-agents', 'judge-butler', 'pr-facts.json'), {});
  writeJsonAtomic(join(root, 'land-graph', 'cell-link-state.json'), { done: { 42: true } });
  await sweep();
  await sweep();
  const board = version ? listChecklist(version).items : [];
  const completed = board.filter(i => i.id === cell).map(i => ({ id: i.id, status: i.status, evidence: i.evidence }));
  const otherCompleted = board.filter(i => i.id === otherCell && i.status === 'done').length;
  // A corrupt conductor fact may name a different, case-distinct goal ID. The
  // proof scene is case-normalized, so its contract alone cannot mask the ID guard.
  const mismatchRoot = mkdtempSync(join(root, 'mismatch-'));
  process.env.ELANOUS_STATE_DIR = mismatchRoot;
  process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
  setElanousConfigDir(mismatchRoot);
  resetEffectiveInstanceRoot();
  const mismatch = await submitFailure('Worker stopped responding', { kind: 'loop', signature: 'mismatch' }, mismatchRoot);
  const mismatchSweep = () => sweepFailures(mismatchRoot, Date.now(), { brain: async () => 'P0 medium STRUCTURAL' });
  await mismatchSweep();
  const mismatchCell = 'FU-RECOVERY-' + mismatch.id;
  const mismatchDir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', mismatchRoot);
  const mismatchLedger = readLedger({ dir: mismatchDir });
  const mismatchGoal = mismatchLedger.goals[mismatchCell];
  const mismatchVersion = mismatchGoal?.version;
  if (mismatchGoal) Object.assign(mismatchGoal, { id: mismatchCell.toLowerCase(), status: 'done', pr: 42 });
  writeJsonAtomic(ledgerPath({ dir: mismatchDir }), mismatchLedger);
  writeJsonAtomic(join(mismatchRoot, 'loop-agents', 'judge-butler', 'pr-facts.json'), {});
  writeJsonAtomic(join(mismatchRoot, 'land-graph', 'cell-link-state.json'), { done: { 42: true } });
  await mismatchSweep();
  await mismatchSweep();
  const mismatchDone = mismatchVersion ? listChecklist(mismatchVersion).items.filter(i => i.id === mismatchCell && i.status === 'done').length : -1;
  // Two real intake IDs: the conductor's landed repair is mislinked to the
  // other failure's goal ID. Neither recovery cell may be completed by it.
  const crossedA = await submitFailure('Disk worker lost heartbeat', { kind: 'loop', signature: 'cross-a' }, mismatchRoot);
  const crossedB = await submitFailure('Network worker lost heartbeat', { kind: 'loop', signature: 'cross-b' }, mismatchRoot);
  await mismatchSweep();
  const crossedCellA = 'FU-RECOVERY-' + crossedA.id;
  const crossedCellB = 'FU-RECOVERY-' + crossedB.id;
  const crossedLedger = readLedger({ dir: mismatchDir });
  const crossedVersion = crossedLedger.goals[crossedCellA]?.version;
  if (crossedLedger.goals[crossedCellA]) Object.assign(crossedLedger.goals[crossedCellA]!, { id: crossedCellB, status: 'done', pr: 43 });
  writeJsonAtomic(ledgerPath({ dir: mismatchDir }), crossedLedger);
  writeJsonAtomic(join(mismatchRoot, 'land-graph', 'cell-link-state.json'), { done: { 42: true, 43: true } });
  await mismatchSweep();
  await mismatchSweep();
  const crossedCells = crossedVersion ? listChecklist(crossedVersion).items.filter(i => i.id === crossedCellA || i.id === crossedCellB) : [];
  const crossedDone = crossedCells.filter(i => i.status === 'done').length;
  process.env.ELANOUS_STATE_DIR = root;
  process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
  setElanousConfigDir(root);
  resetEffectiveInstanceRoot();
  const done = [{ id: cell, status: 'done', evidence: 'PR merged #42' }];
  const cases: { part: string; event: () => unknown; expect: unknown }[] = [
    { part: 'C1.1 repair landing did not complete its cell', event: () => completed, expect: done },
    { part: 'E1.1 repeated signature did not merge into one failure', event: () => intake, expect: { ids: [first.id, first.id], rows: [{ id: first.id, count: 2 }] } },
    { part: 'E1.2 duplicate recovery cells were created', event: () => ({ retry: initialBoard.filter(i => i.id.startsWith('FU-RECOVERY-')).map(i => i.id), signature: signatureCells }), expect: { retry: [cell], signature: ['FU-RECOVERY-' + signatureFirst.id] } },
    { part: 'E1.3 intake classification and handoff do not share an ID', event: () => handoff, expect: { row: [{ id: first.id, cell, goalId: cell, verdict: 'STRUCTURAL' }], goal: { id: cell, why: 'failure-inbox ' + first.id } } },
    { part: 'E1.4 merged failure did not close on repair landing', event: () => completed, expect: done },
    { part: 'U1.1 a mismatched repair closed the wrong cell', event: () => ({ mismatchDone, crossedDone, crossedCount: crossedCells.length, otherCompleted, completed }), expect: { mismatchDone: 0, crossedDone: 0, crossedCount: 2, otherCompleted: 0, completed: done } },
  ];
  const errors: string[] = [];
  for (const c of cases) {
    try {
      const observed = c.event();
      if (!Bun.deepEquals(observed, c.expect)) errors.push(`${c.part}: expected ${JSON.stringify(c.expect)}, observed ${JSON.stringify(observed)}`);
    } catch (error) { errors.push(`${c.part}: expected ${JSON.stringify(c.expect)}, observed ${String(error)}`); }
  }
  return errors;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'IMMUNE-FU-RECOVERY-AUTOCLOSE-ON-LAND',
  title: 'Only the linked repair landing completes the recovery cell',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, `recovery-land-${ctx.seed}-`));
    const old = process.env.ELANOUS_STATE_DIR;
    const oldSource = process.env.ELANOUS_STATE_DIR_SOURCE;
    try {
      const partsRoot = mkdtempSync(join(root, 'parts-'));
      process.env.ELANOUS_STATE_DIR = partsRoot;
      process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
      setElanousConfigDir(partsRoot);
      resetEffectiveInstanceRoot();
      const partErrors = await measureParts(partsRoot, ctx.seed);
      process.env.ELANOUS_STATE_DIR = root;
      process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
      setElanousConfigDir(root);
      if (partErrors.length) assert.fail(partErrors.join('\u2028'));
      resetEffectiveInstanceRoot();
      const report = () => submitFailure(`Worker stopped responding in seed ${ctx.seed}`, { kind: 'loop' }, root);
      const { id } = await report();
      assert.equal((await report()).id, id);
      const cell = 'FU-RECOVERY-' + id;
      const sweep = () => sweepFailures(root, Date.now(), { brain: async () => 'P0 medium STRUCTURAL' });
      await sweep();
      assert.deepEqual(failures(root).map(({ id, count, cell, verdict }) => ({ id, count, cell, verdict })), [{ id, count: 2, cell, verdict: 'STRUCTURAL' }]);
      const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
      const ledger = readLedger({ dir });
      const goal = ledger.goals[cell]!;
      const board = () => listChecklist(goal.version);
      assert.deepEqual(board().items.map(i => i.id), [cell]);
      assert.throws(() => setItem(goal.version, cell, { status: 'done' }, 'RECOVERY'), /judge/);
      setItem(goal.version, cell, { evidence: 'First attempt' }, 'RECOVERY');

      // A silent worker is reported failed by the conductor. The inbox reissues the same goal.
      goal.status = 'failed';
      writeJsonAtomic(ledgerPath({ dir }), ledger);
      await sweep();
      await sweep();
      const retry = readLedger({ dir });
      assert.equal(retry.goals[cell]?.status, 'verified');
      Object.assign(retry.goals[cell]!, { status: 'done', pr: 42 });
      writeJsonAtomic(ledgerPath({ dir }), retry);
      writeJsonAtomic(join(root, 'loop-agents', 'judge-butler', 'pr-facts.json'), {});
      const land = (pr: number) => writeJsonAtomic(join(root, 'land-graph', 'cell-link-state.json'), { done: { [pr]: true } });
      land(41);
      await sweep();
      assert.notEqual(board().items[0]?.status, 'done');
      assert.equal(failures(root)[0]?.closed, undefined);
      land(42);
      await sweep();
      await sweep();
      assert.equal(failures(root)[0]?.error, undefined);
      const landedCells = board().items.filter(i => i.id === cell);
      assert.deepEqual(landedCells.map(i => ({ id: i.id, status: i.status, receipt: i.evidence?.split('\n').includes('PR merged #42') ?? false })),
        [{ id: cell, status: 'done', receipt: true }], 'landed repair must complete exactly its recovery cell with the merged PR receipt');
      assert.deepEqual(board().items.map(({ id, status, evidence }) => ({ id, status, evidence })), [{ id: cell, status: 'done', evidence: 'First attempt\nPR merged #42' }]);
      assert.equal((board().history.filter(h => h.field === 'status' && h.to === 'done')).length, 1);
      assert.deepEqual(failures(root).map(({ id, status, proof }) => ({ id, status, proof })), [{ id, status: 'closed', proof: 'PR merged #42' }]);
    } finally {
      resetElanousConfigDir();
      if (old === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = old;
      if (oldSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE;
      else process.env.ELANOUS_STATE_DIR_SOURCE = oldSource;
      resetEffectiveInstanceRoot();
      rmSync(root, { recursive: true, force: true });
    }
    return { ok: true };
  },
}];
