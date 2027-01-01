import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios as unionScenes } from '../elan-organ/union-real-impl-edge-e2.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-1C67AC462CA811DD17B8-PROOF',
  title: 'Union host loss is re-placed and publishes once',
  async run(ctx) {
    const scene = unionScenes.find(item => item.id === 'M5-UNION-REAL-IMPL-RUN-V3-EDGE-E2');
    assert.ok(scene, 'the real union edge scene is registered');
    // The existing scene enters runUnionImplementation with synthetic remote and git devices,
    // and asserts the lost host is replaced once on a different host and one PR is published.
    const result = await scene.run(ctx);
    assert.equal(result.ok, true, 'union edge scenario succeeds');
    const rows = readFileSync(join(ctx.universeRoot, 'host-lost-mid-run', 'union-receipts.jsonl'), 'utf8')
      .trim().split('\n').map(line => JSON.parse(line));
    const receipt = rows.find(row => row.kind === 'union-impl');
    assert.ok(receipt, 'union implementation receipt exists');
    assert.equal(receipt.memberBodies?.['child-harness'], 5);
    assert.equal(receipt.members?.length, 5);
    assert.equal(receipt.members.every((member: { member?: string }) => member.member === 'child-harness'), true);
    ctx.recorder.event('fu-main.proof', { memberBodies: receipt.memberBodies['child-harness'], members: receipt.members.length });
    return { ok: true };
  },
}];
