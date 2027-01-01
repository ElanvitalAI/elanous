// A past decision is not a reason to end a body; the real continue loop sends it on.
import { blockedEvidence, judgeBlockedClaim } from '../../../worker/blocked-claim.js';
import { continueChildHarness } from '../../../worker/child-harness-continue.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PAST-DECISION-IS-NO-OPEN-ONE',
  title: 'A past decision does not stop the work',
  async run(ctx) {
    const cases = [
      ['The owner chose the region yesterday', 'done', 2],
      ['The owner decided the region yesterday', 'done', 2],
      ['The owner must decide the region now', 'blocked', 1],
      ['The owner decision about the region', 'blocked', 1],
    ] as const;
    for (const [goal, state, turns] of cases) {
      const check = blockedEvidence({ goal, artifactsDir: ctx.universeRoot, git: () => '' });
      const messages: string[] = [];
      const result = await continueChildHarness({
        goal, policy: { continueCap: 1, argv: ['body', '{goal}', '{session}'] }, // source: 내부 문서 `SIMKIT`
        judgeBlocked: (said, continued) => judgeBlockedClaim({ said, continued, check }),
        run: async argv => {
          messages.push(argv.join(' '));
          const reply = messages.length === 1 ? `CHILD_HARNESS_END blocked decision: «${goal}»` : 'CHILD_HARNESS_END done work completed';
          return { out: JSON.stringify({ sessionId: 'same-session', reply }), exitCode: 0 };
        },
      });
      if (result.state !== state || result.turns !== turns) return simWorldFailure(`${goal}: got ${result.state}/${result.turns}, expected ${state}/${turns}`);
      if (state === 'done' && (!messages[1]?.includes('same-session') || !messages[1]?.includes('take the next step now with a tool call'))) {
        return simWorldFailure(`${goal}: no same-session instruction to continue`);
      }
    }
    return { ok: true };
  },
}];