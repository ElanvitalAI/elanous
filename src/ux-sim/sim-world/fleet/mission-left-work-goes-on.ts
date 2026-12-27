// Mission harvest and autopsy against real conductor nodes and real checkpoint git repositories.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { run } from './GOAL-CUT-BODY-GOES-ON-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MISSION-LEFT-WORK-GOES-ON', title: 'Mission work left is named, saved and handed to a child harness',
  async run({ universeRoot }) {
    const cause = (dir: string) => {
      const ledger = JSON.parse(readFileSync(join(dir, 'loop-agents/fleet-conductor/ledger.json'), 'utf8'));
      return Object.values(ledger.batches).flatMap((b: any) => b.outcomes ?? []).map((o: any) => o.cause);
    };
    const proofDir = join(universeRoot, 'proof');
    const proof = await run(proofDir, ['incomplete blocked · gave up with work left: C1: scene fleet/LEFT is missing'], 'mission');
    assert.deepEqual(cause(proofDir), ['missing-proof-evidence']);
    // The next body is no mission again: a child harness that is told how the mission ended.
    const goesOn = (r: Awaited<ReturnType<typeof run>>, end: string) => {
      assert.equal(r.bodies.length, 2);
      assert.equal(r.bodies[1]!.kind, 'child-harness');
      assert.ok(!r.bodies[1]!.mission);
      assert.ok(r.bodies[1]!.text.includes(end));
      assert.equal(r.goal.cuts?.length, 1);
    };
    goesOn(proof, 'scene fleet/LEFT is missing');
    const partialDir = join(universeRoot, 'partial');
    const partial = await run(partialDir, ['incomplete blocked · gave up with work left: only a part was done. REST: TEST — Add the missing test'], 'mission');
    assert.deepEqual(cause(partialDir), ['partial-completion']);
    goesOn(partial, 'REST: TEST');
    const ref = partial.goal.cuts![0]!.head;
    assert.match(ref, /^[0-9a-f]{40}$/);
    assert.equal(execFileSync('git', ['--git-dir', join(partialDir, 'store'), 'show', `${ref}:part-0.ts`], { encoding: 'utf8' }), 'export const part = 0;\n');
    const failed = await run(join(universeRoot, 'failed'), ['incomplete blocked · gave up with work left: only a part was done'], 'mission', 'mission', {}, 1);
    goesOn(failed, 'only a part was done');
    assert.equal(failed.goal.cuts![0]!.head, 'not saved');
    const refused = await run(join(universeRoot, 'refused'), ['incomplete blocked · gave up with work left: blocked on decision: a person decides'], 'mission');
    assert.equal(refused.bodies.length, 1);
    assert.match(refused.goal.summary ?? '', /blocked on decision/);
    return { ok: true };
  },
}];
