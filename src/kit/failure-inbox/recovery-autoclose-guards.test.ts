import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../../elanous-config-dir.js';
import { resetEffectiveInstanceRoot } from '../../instance/resolve.js';
import { ledgerPath, readLedger } from '../fleet-conductor/graph-nodes.js';
import { writeJsonAtomic } from '../homeostasis/ledger.js';
import { loadPipelineCheckPolicy } from '../pipeline-check/index.js';
import { listChecklist, setItemIfSnapshot } from '../../release-loop/checklist.js';
import { failures, submitFailure, sweepFailures } from './index.js';

async function withIsolatedRoot(fn: (root: string) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), 'recovery-autoclose-guards-'));
  const oldDir = process.env.ELANOUS_STATE_DIR;
  const oldSource = process.env.ELANOUS_STATE_DIR_SOURCE;
  try {
    process.env.ELANOUS_STATE_DIR = root;
    process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
    setElanousConfigDir(root);
    resetEffectiveInstanceRoot();
    await fn(root);
  } finally {
    resetElanousConfigDir();
    if (oldDir === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = oldDir;
    if (oldSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE;
    else process.env.ELANOUS_STATE_DIR_SOURCE = oldSource;
    resetEffectiveInstanceRoot();
    rmSync(root, { recursive: true, force: true });
  }
}

test('a recovery cell already judged green with the merged PR receipt stays green and closes the failure once', async () => {
  await withIsolatedRoot(async (root) => {
    const { id } = await submitFailure('Worker lost lease on recovery sweep', { kind: 'loop', signature: 'green-keep' }, root);
    const sweep = () => sweepFailures(root, Date.now(), { brain: async () => 'P0 medium STRUCTURAL' });
    await sweep();
    const cell = 'FU-RECOVERY-' + id;
    const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
    const ledger = readLedger({ dir });
    const goal = ledger.goals[cell]!;
    const version = goal.version;

    const item = listChecklist(version).items.find(i => i.id === cell)!;
    setItemIfSnapshot(version, cell, { status: 'green', evidence: 'Judge verified\nPR merged #42' }, 'JUDGE-BUTLER', item);

    Object.assign(goal, { status: 'done', pr: 42 });
    writeJsonAtomic(ledgerPath({ dir }), ledger);
    writeJsonAtomic(join(root, 'loop-agents', 'judge-butler', 'pr-facts.json'), {});
    writeJsonAtomic(join(root, 'land-graph', 'cell-link-state.json'), { done: { 42: true } });

    await sweep();
    await sweep();

    const board = listChecklist(version);
    const after = board.items.find(i => i.id === cell)!;
    expect(after.status).toBe('green');
    expect(after.evidence).toBe('Judge verified\nPR merged #42');
    expect(board.history.filter(h => h.id === cell && h.field === 'status' && h.to === 'done')).toHaveLength(0);
    expect(failures(root).map(({ id: fid, status, proof, error }) => ({ id: fid, status, proof, error }))).toEqual([
      { id, status: 'closed', proof: 'PR merged #42', error: undefined },
    ]);
  });
}, 30_000);

test('a recovery cell already judged green without the merged PR receipt fails closed without downgrading green', async () => {
  await withIsolatedRoot(async (root) => {
    const { id } = await submitFailure('Worker stalled without PR receipt', { kind: 'loop', signature: 'green-no-receipt' }, root);
    const sweep = () => sweepFailures(root, Date.now(), { brain: async () => 'P0 medium STRUCTURAL' });
    await sweep();
    const cell = 'FU-RECOVERY-' + id;
    const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
    const ledger = readLedger({ dir });
    const goal = ledger.goals[cell]!;
    const version = goal.version;

    const item = listChecklist(version).items.find(i => i.id === cell)!;
    setItemIfSnapshot(version, cell, { status: 'green', evidence: 'Judge verified another fix' }, 'JUDGE-BUTLER', item);

    Object.assign(goal, { status: 'done', pr: 42 });
    writeJsonAtomic(ledgerPath({ dir }), ledger);
    writeJsonAtomic(join(root, 'loop-agents', 'judge-butler', 'pr-facts.json'), {});
    writeJsonAtomic(join(root, 'land-graph', 'cell-link-state.json'), { done: { 42: true } });

    await sweep();
    await sweep();

    const board = listChecklist(version);
    const after = board.items.find(i => i.id === cell)!;
    expect(after.status).toBe('green');
    expect(board.history.filter(h => h.id === cell && h.field === 'status' && h.to === 'done')).toHaveLength(0);
    const row = failures(root)[0]!;
    expect(row.closed).toBeUndefined();
    expect(row.error).toContain(`Recovery cell ${cell} is green without receipt PR merged #42; reconcile evidence and retry`);
  });
}, 30_000);

test('mismatched row.goalId fails closed even when the mislinked ledger goal id matches row.cell', async () => {
  await withIsolatedRoot(async (root) => {
    const { id } = await submitFailure('Worker heartbeat lost on mislinked goalId', { kind: 'loop', signature: 'goalid-mismatch' }, root);
    const sweep = () => sweepFailures(root, Date.now(), { brain: async () => 'P0 medium STRUCTURAL' });
    await sweep();
    const cell = 'FU-RECOVERY-' + id;
    const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
    const ledger = readLedger({ dir });
    const goal = ledger.goals[cell]!;
    const version = goal.version;

    const foreignKey = 'FU-RECOVERY-OTHER';
    ledger.goals[foreignKey] = { ...goal, id: cell, status: 'done', pr: 43 };
    writeJsonAtomic(ledgerPath({ dir }), ledger);

    const inboxFile = join(root, 'failure-inbox.jsonl');
    const lines = readFileSync(inboxFile, 'utf8').trim().split('\n').map(l => JSON.parse(l) as Record<string, unknown>);
    const last = { ...lines.at(-1)!, goalId: foreignKey };
    writeFileSync(inboxFile, [...lines, last].map(l => JSON.stringify(l)).join('\n') + '\n');

    writeJsonAtomic(join(root, 'loop-agents', 'judge-butler', 'pr-facts.json'), {});
    writeJsonAtomic(join(root, 'land-graph', 'cell-link-state.json'), { done: { 43: true } });

    await sweep();
    await sweep();

    const after = listChecklist(version).items.find(i => i.id === cell)!;
    expect(after.status).not.toBe('done');
    const row = failures(root)[0]!;
    expect(row.closed).toBeUndefined();
    expect(row.error).toContain(`Recovery goal mismatch for ${id}`);
  });
}, 30_000);
