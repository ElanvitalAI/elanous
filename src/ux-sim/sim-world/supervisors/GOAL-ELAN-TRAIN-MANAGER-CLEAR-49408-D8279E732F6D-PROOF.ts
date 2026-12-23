// GOAL-ELAN-TRAIN-MANAGER-CLEAR-49408-D8279E732F6D-PROOF — review must for PR #49408:
// Verifies that the dev gate routes `supervisors/GOAL-RAIL-NOLABEL-INSTALL-STALL-PROOF` through
// `runSimKit` (real pack discovery and module loading in an isolated test universe) rather than
// string-checking the pack YAML and calling the scenario directly, and catches pack/module load
// failures deterministically across repeated placements (E1 pinned).
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const TARGET_REF = 'supervisors/GOAL-RAIL-NOLABEL-INSTALL-STALL-PROOF';
const TARGET_SCENE = 'GOAL-RAIL-NOLABEL-INSTALL-STALL-PROOF';

async function runIsolated(parent: string, seed: number, packRoot?: string) {
  mkdirSync(parent, { recursive: true });
  return runSimKit({
    ref: TARGET_REF,
    seeds: [seed],
    isolate: 'inline',
    isolationDeps: { lockParent: parent, portFree: async () => true },
    parent,
    ...(packRoot ? { packRoot } : {}),
    publish: () => null,
    sourceHead: null,
  });
}

function makeBrokenPackRoot(root: string): string {
  const dir = join(root, 'supervisors');
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, `${TARGET_SCENE}.yaml`),
    `schema: 1\nworld: supervisors\nscenarios:\n  - { id: ${TARGET_SCENE}, module: src/ux-sim/sim-world/supervisors/NO-SUCH-MODULE-49408.ts }\n`,
  );
  return root;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-ELAN-TRAIN-MANAGER-CLEAR-49408-D8279E732F6D-PROOF',
  title: 'SimKit pack discovery and module loading run GOAL-RAIL-NOLABEL-INSTALL-STALL-PROOF green and catch broken modules',
  async run(ctx) {
    const intact1 = await runIsolated(join(ctx.universeRoot, 'intact-1'), 1);
    ctx.recorder.event('clear-49408.intact', { seed: 1, graphStatus: intact1.graphStatus, verdict: intact1.receipt.verdict, totals: intact1.receipt.totals });
    if (intact1.graphStatus !== 'done' || intact1.receipt.verdict !== 'green') {
      return simWorldFailure(JSON.stringify(intact1.receipt), 'intact runSimKit did not reach green');
    }
    assert.deepEqual(intact1.receipt.scenes, [TARGET_SCENE]);
    assert.equal(intact1.receipt.totals.runs, 1);
    assert.equal(intact1.receipt.totals.pass, 1);
    assert.equal(intact1.receipt.totals.failures, 0);

    const brokenPack1 = makeBrokenPackRoot(join(ctx.universeRoot, 'broken-pack-1'));
    const broken1 = await runIsolated(join(ctx.universeRoot, 'broken-run-1'), 1, brokenPack1);
    ctx.recorder.event('clear-49408.broken', { seed: 1, graphStatus: broken1.graphStatus, verdict: broken1.receipt.verdict });
    if (broken1.receipt.verdict === 'green') {
      return simWorldFailure('broken pack unexpectedly returned green', 'runSimKit must fail when pack module cannot load');
    }

    // E1 — re-placement after a failed capsule reproduces the exact same pinned outcomes.
    const intact2 = await runIsolated(join(ctx.universeRoot, 'intact-2'), 2);
    const brokenPack2 = makeBrokenPackRoot(join(ctx.universeRoot, 'broken-pack-2'));
    const broken2 = await runIsolated(join(ctx.universeRoot, 'broken-run-2'), 2, brokenPack2);
    assert.equal(intact2.graphStatus, intact1.graphStatus);
    assert.equal(intact2.receipt.verdict, intact1.receipt.verdict);
    assert.deepEqual(intact2.receipt.scenes, intact1.receipt.scenes);
    assert.equal(intact2.receipt.totals.runs, intact1.receipt.totals.runs);
    assert.equal(intact2.receipt.totals.pass, intact1.receipt.totals.pass);
    assert.equal(intact2.receipt.totals.xfail, intact1.receipt.totals.xfail);
    assert.equal(intact2.receipt.totals.failures, intact1.receipt.totals.failures);
    assert.equal(broken2.receipt.verdict, broken1.receipt.verdict);

    return { ok: true };
  },
}];
