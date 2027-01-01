// ONE-PAGE-RESULT-WITHOUT-GOAL-CARD — One-page results start without a goal card while multi-step work keeps the card
// Scaffolded by `eln sim new` (내부 문서 `SIMKIT` §4). Fill in run(): drive the real code under test against fake
// devices in ctx.universeRoot, record what it did (ctx.recorder.event / step) and `simkit.metric` numbers for A/B,
// and compare against literals (never values read back from the product). Then flip the expect row to green.
import { draftDoneWhen, noFolderWorld } from '../../../copilot/entry-draft.js';
import { loadCopilotPolicy } from '../../../copilot/goal.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'OPS-ONE-PAGE-RESULT-WITHOUT-GOAL-CARD',
    title: "One-page results start without a goal card while multi-step work keeps the card",
    async run(ctx) {
      const policy = loadCopilotPolicy();
      const llmAnswer = JSON.stringify({
        deliverable: 'the requested result',
        doneWhen: [{ kind: 'file', path: 'result.txt', contains: 'result' }],
        questions: [],
      });
      const draft = async (line: string) => {
        let calls = 0;
        const result = await draftDoneWhen(line, {
          policy,
          world: noFolderWorld(),
          llm: async () => { calls += 1; return llmAnswer; },
        });
        return { result, calls };
      };
      const onePage = await draft('Create a poster for a cafe');
      const multiStep = await draft('Create a poster and then publish it');
      const checks = [
        // Done-when: a one-page result starts without the goal card.
        ['one-page result starts immediately', onePage.result.kind === 'chat' && onePage.calls === 0],
        // Done-when: multi-step work still displays the goal card.
        ['multi-step work keeps the goal card', multiStep.result.kind === 'goal' && multiStep.calls === 1],
      ] as const;
      for (const [name, passed] of checks) ctx.recorder.event('copilot.check', { name, passed, expected: true });
      const failed = checks.find(([, passed]) => !passed);
      return failed
        ? simWorldFailure(`${failed[0]}: expected true, got false`, 'one-page goal-card routing mismatch')
        : { ok: true };
    },
  },
];
