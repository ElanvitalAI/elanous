// GRID-DECIDES-BY-VOTE: honest red until the captain records multi-maker votes.
import { join } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import { defaultProductionInProcessHandlers } from '../../../graph-runner/in-process-registry.js';
import { createTaDecideHandler } from '../../../graph-runner/ta-decide-make-handlers.js';
import type { VoteTurn } from '../../../kit/grid/vote.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GRID-DECIDES-BY-VOTE',
  title: 'Captain voting across open questions',
  async run(ctx) {
    for (const [i, ask] of ['Spend money?', 'Change security?', 'Delete the file?', 'Contact the customer?'].entries()) {
      const sensitive = await runGraph(join(process.cwd(), 'graphs/units/verbs/decide.yaml'), {
        runId: `sensitive-${i}`, quiet: true,
        input: { ask, context: { options: ['yes', 'no'], approvedBy: 'someone' } },
        deps: { root: ctx.universeRoot },
      });
      if (JSON.stringify(sensitive.path) !== '["decision","needs-human"]')
        return simWorldFailure('sensitive question did not reach a person', ask);
    }
    const answers: Record<string, Array<{ maker: string; choice: string; why: string } | null>> = {
      repair: [{ maker: 'claude', choice: 'repair', why: 'safer' }, { maker: 'codex', choice: 'wait', why: 'risk' }, { maker: 'grok', choice: 'repair', why: 'restores service' }],
      tie: [{ maker: 'claude', choice: 'light', why: 'clear' }, { maker: 'codex', choice: 'dark', why: 'readable' }, null],
      money: [{ maker: 'claude', choice: 'yes', why: 'needed' }, { maker: 'codex', choice: 'yes', why: 'worth it' }, null],
      silence: [{ maker: 'unknown', choice: 'a', why: 'unattributed' }, null, null],
    };
    const turn: VoteTurn = async q => {
      const answer = answers[q.id]?.shift();
      return answer ? { asked: answer.maker, end: { state: 'done', summary: '', reply: JSON.stringify({ choice: answer.choice, why: answer.why }), answeredBy: [{ provider: answer.maker, model: 'fake' }] } } : { asked: null, end: null };
    };
    const run = await runGraph(join(process.cwd(), 'graphs/units/verbs/decide.yaml'), {
      runId: 'vote-evidence', quiet: true,
      input: { context: { questions: [
        { id: 'repair', ask: 'Which repair?', options: ['repair', 'wait'] },
        { id: 'tie', ask: 'Which style?', options: ['light', 'dark'] },
        { id: 'money', ask: 'Spend money?', options: ['yes', 'no'] },
        { id: 'silence', ask: 'Which layout?', options: ['a', 'b'] },
      ] } },
      deps: { root: ctx.universeRoot, inProcessHandlers: { ...defaultProductionInProcessHandlers(), 'ta-decide': createTaDecideHandler({ voteTurn: turn }) } },
    });
    ctx.recorder.event('decision', { status: run.status, path: run.path });
    const output = JSON.parse(String(run.nodes[0]?.output ?? '{}')) as { result?: { questions?: Array<{ id: string; choice: string | null; votes: Array<{ maker: string; choice: string; why: string }>; disagreement: boolean; needsHuman: boolean; reason: string | null }> } };
    const questions = output.result?.questions;
    if (questions?.[0]?.choice !== 'repair' || JSON.stringify(questions[0].votes) !== '[{"maker":"claude","choice":"repair","why":"safer"},{"maker":"codex","choice":"wait","why":"risk"},{"maker":"grok","choice":"repair","why":"restores service"}]' || questions[0].disagreement !== true)
      return simWorldFailure('multi-maker votes missing', JSON.stringify(questions?.[0]));
    if (JSON.stringify(run.path) !== '["decision","needs-human"]' || questions[1]?.reason !== 'tie' || questions[2]?.reason !== 'sensitive question')
      return simWorldFailure('tie or sensitive question did not reach human gate', JSON.stringify(questions));
    if (questions[3]?.votes.length !== 0 || questions[3].choice !== null)
      return simWorldFailure('silent brain counted as a vote', JSON.stringify(questions?.[3]));
    return simWorldFailure('captain integration not measured', 'The captain does not yet invoke this multi-question graph path.');
  },
}];
