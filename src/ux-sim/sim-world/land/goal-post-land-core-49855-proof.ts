// Evidence for the review repairs in 02bfb3ae7f (#51915).
import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { discoverTestIdentitiesViaRunner, simWorldScenarios as ops } from '../ops/fu-main-fb1217013e65e4b47c61.js';
import { simWorldScenarios as proof } from '../supervisors/GOAL-FU-MAIN-FB1217013E65E4B47C61-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-49855-PROOF',
  title: 'Review 49855 runner discovery and unresolved identity evidence',
  async run(ctx) {
    // Exercise the shipped ops scene and observe its actual runner and revision events.
    const root = join(ctx.universeRoot, 'review');
    mkdirSync(root, { recursive: true });
    const events: Array<{ kind: string; data: unknown }> = [];
    const previous = [process.env.CLAUDECODE, process.env.AGENT, process.env.REPL_ID];
    delete process.env.CLAUDECODE; delete process.env.AGENT; delete process.env.REPL_ID;
    try {
      const result = await ops[0]!.run({ ...ctx, universeRoot: root, recorder: { ...ctx.recorder, event: (kind, data) => { events.push({ kind, data }); ctx.recorder.event(kind, data); } } });
      assert.deepEqual(result, { ok: false, diff: 'original failure report needed', reason: 'original test identity for failure 92C6BEDAB606CE417CCE-113 cannot be restored; unresolved' });
      const runner = events.find(e => e.kind === 'runner-discovery')?.data as { identities: string[] } | undefined;
      assert.deepEqual(runner?.identities, ['suite) > param alpha', 'suite) > param beta']);
      const revision = events.find(e => e.kind === 'main-revision-check')?.data as { filesChecked: number; prHeadRejected: boolean; readFailureRejected: boolean } | undefined;
      assert.equal(revision?.filesChecked, 1);
      assert.equal(revision?.prHeadRejected, true);
      assert.equal(revision?.readFailureRejected, true);

      // Unrelated ordinary test identities still come from the real runner.
      const ordinary = join(root, 'ordinary.test.ts');
      writeFileSync(ordinary, "import { test, expect } from 'bun:test';\ntest('ordinary', () => expect(2 + 2).toBe(4));\n");
      assert.deepEqual(discoverTestIdentitiesViaRunner(ordinary), ['ordinary']);
      ctx.recorder.event('ordinary-runner-discovery', { identity: 'ordinary' });

      // Existing main proof exercises test-first completion and its real launcher/harvest path.
      const proofRoot = join(ctx.universeRoot, 'existing-proof');
      mkdirSync(proofRoot, { recursive: true });
      assert.deepEqual(await proof[0]!.run({ ...ctx, universeRoot: proofRoot }), { ok: true });
      return { ok: true };
    } finally {
      for (const [i, key] of ['CLAUDECODE', 'AGENT', 'REPL_ID'].entries()) {
        const value = previous[i];
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
    }
  },
}];
