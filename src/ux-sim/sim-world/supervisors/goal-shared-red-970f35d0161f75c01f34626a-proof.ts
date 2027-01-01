// The release rig uses a real old-graph run and resume, with external commands faked.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { runReleaseSimRigIfFile } from '../../release-sim-rig.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-970F35D0161F75C01F34626A-PROOF',
  title: 'Old graph measured waiver refuses before dispatch',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'n30');
    mkdirSync(root, { recursive: true });
    const unrelated = join(root, 'unrelated-change.txt');
    writeFileSync(unrelated, 'unrelated pull request change\n');
    const previous = getTestStateRoot();
    setTestStateRoot(root);
    try {
      const result = await runReleaseSimRigIfFile('scenarios/ux-sim/n30-old-graph-measured-waiver.yaml');
      assert.ok(result);
      assert.equal(result.pass, true);
      assert.equal(result.cases.length, 1);
      const row = result.cases[0]!;
      assert.equal(row.id, 'old-graph-measured-waiver-stops-before-resume-dispatch');
      assert.equal(row.status, 'resume-refused');
      assert.match(row.refusal ?? '', /measured gate regressions cannot be waived/);
      assert.deepEqual(row.dispatchedNodes, []);
      assert.equal(row.injectedEvidence.oldGraphMissingKnownIssues, true);
      assert.equal(row.injectedEvidence.stateStayedFailedWithoutWaiver, true);
      assert.ok((row.injectedEvidence.initialPath as string[]).includes('gate'));
      assert.ok((row.injectedEvidence.initialPath as string[]).includes('cloud-leave-fail'));
      assert.equal(row.checks.ledgerEvents, true);
      assert.equal(readFileSync(unrelated, 'utf8'), 'unrelated pull request change\n');
      ctx.recorder.event('n30-refusal', { status: row.status, dispatchedNodes: row.dispatchedNodes });
      return { ok: true };
    } finally {
      setTestStateRoot(previous ?? null);
    }
  },
}];
