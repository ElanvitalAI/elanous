// SAME-RED-TEST-TWICE (12-23): the supervisor outside sees why the graph inside a body went back to work, and counts the same cause.
// Real: the orchestrator's loop, the judge of its end, the conductor's nodes, the brain door and the saved work in git. Synthetic: what
// each gate finds, and the body's edits.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { runSelfImplement } from '../../../self-implement/orchestrator.js';
import { seams } from '../../../self-implement/test-seams.js';
import { judgeGraphRunEnd } from '../../../worker/child-harness-graph.js';
import { childHarnessIncompleteSummary, withImplementAbort } from '../../../worker/fleet-child-harness.js';
import type { SimWorldScenario } from '../types.js';
import { run } from './GOAL-CUT-BODY-GOES-ON-PROOF.js';

/** One body whose gate finds `gates[n]` red after round n · in the fleet, or in a person's folder. The words HQ reads when it ends. */
async function body(gates: readonly (readonly string[])[], fleet = true): Promise<{ rounds: number; summary: string }> {
  const loop = process.env.ELANOUS_LOOP_NAME;
  if (fleet) process.env.ELANOUS_LOOP_NAME = 'fleet-capsule:sim'; else delete process.env.ELANOUS_LOOP_NAME;
  let rounds = 0;
  try {
    const result = await runSelfImplement({ feature: 'Repair the part', completion: 'pr', maxReworkRounds: gates.length - 1, reworkBudgetShadowStop: false, memory: false,
      seams: seams({ preservationHasChanges: () => true, implement: async () => { rounds++; return { ok: true, summary: 'edited' }; },
        gate: async () => {
          const red = gates[Math.min(rounds, gates.length) - 1]!;
          return red.length ? { passed: false, log: red.map(t => `(fail) ${t}`).join('\n'), testStepExecuted: true,
            baselineFailures: red.map(name => ({ name, file: 'src/part.test.ts', attribution: 'introduced' as const, baselinePresence: 'present' as const })),
            reflectGateFacts: { introduced: red.length, preexisting: 0, unknown: 0 } } : { passed: true };
        } }) });
    const end = { stage: result.stage, ok: result.ok, runId: result.runId, prUrl: result.prUrl ?? null, prNumber: result.prNumber ?? null, branch: null, detail: result.detail ?? null, engine: 'graph', graphRunId: null };
    return { rounds, summary: childHarnessIncompleteSummary(withImplementAbort(judgeGraphRunEnd(end, 1, { [result.stage]: result.ok ? 'done' : 'failed' }, null), end.detail, 'CUT-CELL')) };
  } finally { if (loop === undefined) delete process.env.ELANOUS_LOOP_NAME; else process.env.ELANOUS_LOOP_NAME = loop; }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SAME-RED-TEST-TWICE',
  title: 'A body that breaks a test it had repaired hands its work to another brain; two brains with the same test are a repair item',
  async run(ctx) {
    const previous = getTestStateRoot(); setTestStateRoot(join(ctx.universeRoot, 'state'));
    try {
      const A = 'answers: permission denied is a word', B = 'reads the row';
      const back = await body([[A, B], [B], [A], [], []]), stuck = await body([[B], [B], [B], [B], []]), other = await body([[A], [B], ['a third one'], []]), person = await body([[A, B], [B], [A], []], false);
      ctx.recorder.event('inside', { back, stuck, other, person });
      assert.deepEqual([back.rounds, stuck.rounds, other.rounds, person.rounds], [3, 3, 4, 4], 'rounds until the work changed hands');
      assert.ok(back.summary.includes(`red again after a repair: «${A} (src/part.test.ts)»`), back.summary);
      // Outside: the next body has the saved files and another brain. The same test again = no third brain, a repair item that names it.
      const twice = await run(join(ctx.universeRoot, 'twice'), [back.summary, back.summary, back.summary]);
      ctx.recorder.event('outside', { brains: twice.bodies.map(b => b.brain), files: twice.files, why: twice.goal.why });
      assert.notEqual(twice.bodies[1]?.brain, twice.bodies[0]!.brain, 'the same brain got the work back');
      assert.deepEqual([twice.bodies.length, twice.files, twice.goal.status, twice.repairs], [2, ['part-0.ts', 'part-1.ts'], 'carded', 1], twice.goal.why);
      assert.equal(twice.goal.why.split(`red again: ${A}`).length, 3, twice.goal.why);
      // Another test the second time is another cause: a third body goes on.
      const moved = await run(join(ctx.universeRoot, 'moved'), [back.summary, stuck.summary, stuck.summary]);
      assert.equal(moved.bodies.length, 3, moved.goal.why);
      return { ok: true };
    } catch (e) { return { ok: false, reason: 'the same cause was not seen, or the same brain went on', diff: e instanceof Error ? e.message.slice(0, 1500) : String(e) }; }
    finally { setTestStateRoot(previous ?? null); }
  },
}];
