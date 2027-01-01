import { parseUnionSpec } from '../../../kit/union-spec/schema.js';
import { runPattern } from '../../../kit/union-spec/run.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const makeSpec = () => {
  const spec = parseUnionSpec(JSON.stringify({
    apiVersion: 'elanous/v1',
    kind: 'Union',
    metadata: { name: 'debate-board' },
    spec: {
      goal: 'explain the failure',
      bodies: { maker: { needs: { verbs: ['make'] } }, checker: { needs: { verbs: ['verify'] } } },
      // source: 내부 문서 `UNION-SPEC`
      topology: { pattern: 'group-chat', members: [{ name: 'a', body: 'maker' }, { name: 'b', body: 'checker' }], chair: 'a', maxTurns: 4, decide: 'evidence' },
    },
  }));
  if (Array.isArray(spec)) throw Error(JSON.stringify(spec));
  return spec;
};

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  let calls = 0;
  const result = await runPattern(makeSpec(), {
    now: () => 0,
    record() {},
    async launch() {
      calls++;
      const decision = calls === 5 ? { choice: 'chair choice', evidence: 'facts 1-4', openDoubt: 'B may still be right' } : undefined;
      return {
        ok: true,
        output: JSON.stringify({ answer: calls === 5 ? 'chair closing' : `position ${calls}`, newFacts: calls <= 4 ? [`fact ${calls}`] : [], ...(decision ? { decision } : {}) }),
      };
    },
  });
  const checks = [
    { name: 'chair closing turn runs', pass: calls === 5 },
    { name: 'chair decision completes the board', pass: result.endReason === 'done' && result.debate?.reason === 'decision' },
    { name: 'decision uses the closing turn', pass: result.debate?.turns === 5 && result.debate.decision?.choice === 'chair choice' },
  ];
  ctx.recorder.event('goal-fu-recovery-45f4c5c2be5227d4acb0-23443', { checks, calls, result });
  const failed = checks.find((check) => !check.pass);
  return failed ? { ok: false, reason: failed.name, diff: JSON.stringify({ checks, calls, result }) } : { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-45F4C5C2BE5227D4ACB0-23443-PROOF',
  title: 'legacy board uses its forced chair closing turn',
  run,
}];
