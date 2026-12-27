import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setOpsRootsForTesting } from '../../../instance/test-write-guard.js';
import { runSimKit } from '../../simkit/run.js';
import { scenarioId } from './GOAL-LAND-REPAIR-54160-PROOF.js';
import { simWorldScenarios as holdScenes } from '../fleet/hands-off-holds-end-themselves.js';

test('expired maintenance hold releases and the PR progresses on a live tick', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-hold-maintenance-'));
  try {
    expect(await holdScenes[0]!.run({ universeRoot: root, seed: 1, recorder: { event() {} } } as never)).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);

test('SimKit proof works in both engines when the run directory is inside a protected root', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-54160-'));
  try {
    setOpsRootsForTesting([root]);
    const { graphStatus, receipt } = await runSimKit({ ref: `supervisors/${scenarioId}`, seeds: [1], engine: 'both',
      isolate: 'inline', parent: root, publish: () => null, sourceHead: null,
      isolationDeps: { lockParent: root, portFree: async () => true } });
    expect({ graphStatus, verdict: receipt.verdict, diffs: receipt.runs.flatMap(run => run.firstDiff ? [run.firstDiff] : []) })
      .toEqual({ graphStatus: 'done', verdict: 'green', diffs: [] });
    expect(receipt.scenes).toEqual([scenarioId]);
  } finally { setOpsRootsForTesting(null); rmSync(root, { recursive: true, force: true }); }
}, 120_000);
