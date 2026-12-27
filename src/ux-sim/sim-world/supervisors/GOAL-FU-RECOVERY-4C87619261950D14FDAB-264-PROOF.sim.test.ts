import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { resetEffectiveInstanceRoot } from '../../../instance/resolve.js';
import { failures, submitFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { ledgerPath, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';

// FU-RECOVERY-4C87619261950D14FDAB-264: a re-placed recovery goal keeps its pinned target files —
// the DSP supply-refill writes `files` on the first placement and a retry rewrite must not drop them.
test('GOAL-FU-RECOVERY-4C87619261950D14FDAB-264 keeps pinned files across re-placement', async () => {
  const root = mkdtempSync(join(tmpdir(), 'recovery-pin-'));
  const old = process.env.ELANOUS_STATE_DIR;
  try {
    process.env.ELANOUS_STATE_DIR = root;
    setElanousConfigDir(root);
    resetEffectiveInstanceRoot();
    const { id } = await submitFailure('Worker stopped responding', { kind: 'loop' }, root);
    const cell = 'FU-RECOVERY-' + id;
    const sweep = () => sweepFailures(root, Date.now(), { brain: async () => 'P0 medium STRUCTURAL' });
    await sweep();
    const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
    const placed = readLedger({ dir });
    const goal = placed.goals[cell]!;
    expect(goal.status).toBe('verified');

    // The DSP supply-refill pins target files on the placed goal.
    goal.files = ['src/kit/failure-inbox/index.ts', 'src/kit/fleet-conductor/graph-nodes.ts'];
    writeJsonAtomic(ledgerPath({ dir }), placed);

    // A silent worker is reported failed by the conductor. The inbox reissues the same goal.
    goal.status = 'failed';
    writeJsonAtomic(ledgerPath({ dir }), placed);
    await sweep();
    await sweep();
    const retry = readLedger({ dir });
    expect(retry.goals[cell]?.status).toBe('verified');
    // The pin survives the re-placement.
    expect(retry.goals[cell]?.files).toEqual(['src/kit/failure-inbox/index.ts', 'src/kit/fleet-conductor/graph-nodes.ts']);

    // A later placement can update the pin; redelivery must keep the latest selection.
    retry.goals[cell]!.files = ['src/kit/failure-inbox/remedy.ts'];
    retry.goals[cell]!.status = 'failed';
    writeJsonAtomic(ledgerPath({ dir }), retry);
    await sweep();
    await sweep();
    const retry2 = readLedger({ dir });
    expect(retry2.goals[cell]?.status).toBe('verified');
    expect(retry2.goals[cell]?.files).toEqual(['src/kit/failure-inbox/remedy.ts']);
    expect(retry2.goals[cell]?.done).toBe('Investigate the reported failure, repair its cause and verify with a regression test.');
    expect(failures(root)[0]?.error).toBeUndefined();
  } finally {
    resetElanousConfigDir();
    if (old === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = old;
    rmSync(root, { recursive: true, force: true });
  }
});
