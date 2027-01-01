// Parent CASE prerequisite proof: identify the delivered file and compare its real observation before/after C1.
import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { compareDeliverableObservations, observeDeliverables } from '../../../harness/deliverable-observation.js';
import { run as applyC1 } from '../fleet/GOAL-CUT-BODY-GOES-ON-PROOF.js';
import { makeWorld } from '../fleet/spot-work-checkpoint.js';
import type { SimWorldScenario } from '../types.js';

const ID = 'CASE-REPAIR-8F82DC19-5343-1-REST-C1-REST-PARENT-DELIVERABLE';
const PREREQUISITE = 'seed/README.md';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: ID,
  title: 'Parent CASE prerequisites remain unchanged after C1',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'parent-case');
    const baselineWorld = makeWorld(root);
    const deliveredPath = join(baselineWorld.universe, 'seed', 'README.md');
    const observeFile = async (target: string) => {
      readFileSync(target, 'utf8');
      return { ok: true, url: `file://${target}`, findings: [] };
    };
    const observePrerequisite = (fingerprint = readFileSync(deliveredPath, 'utf8')) => observeDeliverables([{
      taskId: PREREQUISITE,
      target: deliveredPath,
      fingerprint,
    }], { verify: observeFile });

    // Read the real prerequisite from the synthetic repository immediately before C1.
    const beforeBytes = readFileSync(deliveredPath, 'utf8');
    const before = await observePrerequisite(beforeBytes);
    rmSync(root, { recursive: true, force: true });
    const c1 = await applyC1(root, ['agent exited with code 1: max turns', 'continue cap 3 spent', 'wallclock-cap']);
    // Read the real prerequisite again after C1, rather than reusing the baseline text.
    const afterBytes = readFileSync(join(root, 'seed', 'README.md'), 'utf8');
    const after = await observePrerequisite(afterBytes);
    const preservation = compareDeliverableObservations(before, after);

    // C1: the parent prerequisite is explicitly identified and measured on both sides.
    assert.deepEqual(preservation.prerequisiteDeliverables, [PREREQUISITE]);
    assert.equal(preservation.preserved, true, 'parent prerequisite was not proven unchanged');
    // E1: the already-delivered C1 prerequisite stays byte-identical after C1 runs.
    assert.deepEqual(preservation.unchanged, [PREREQUISITE]);
    assert.deepEqual(preservation.changed, []);
    assert.deepEqual(preservation.unmeasured, []);
    assert.equal(beforeBytes, 'base\n');
    assert.equal(beforeBytes.length > 0, true, 'the synthetic prerequisite was not read before C1');
    assert.equal(afterBytes, beforeBytes, 'the real prerequisite changed after C1');
    assert.equal(afterBytes, 'base\n', 'the already-delivered prerequisite was rewritten');
    // A changed fingerprint is a negative control: failure must not become preserved.
    const changed = compareDeliverableObservations(before, await observePrerequisite(`${afterBytes}changed`));
    assert.equal(changed.preserved, false);
    assert.deepEqual(changed.changed, [PREREQUISITE]);
    // U1: synthetic input enters the real C1 runner and produces its real repair result.
    assert.equal(c1.repairs, 1);

    ctx.recorder.event('parent-deliverables-preserved', {
      prerequisiteDeliverables: preservation.prerequisiteDeliverables,
      unchanged: preservation.unchanged,
      c1Repairs: c1.repairs,
    });
    return { ok: true };
  },
}];
