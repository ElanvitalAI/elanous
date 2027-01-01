import { runUnionDocument } from '../../../kit/union-spec/document.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-E19D875607',
  title: 'Debate stop reasons remain visible',
  async run(ctx) {
    // source: 내부 문서 `UNION-SPEC` — enough turns for both members and a chair.
    const document = JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'debate' }, spec: {
      goal: 'Explain', bodies: { maker: { needs: { verbs: ['make'] } }, checker: { needs: { verbs: ['verify'] } } },
      topology: { pattern: 'group-chat', members: [{ name: 'a', body: 'maker' }, { name: 'b', body: 'checker' }], chair: 'a', maxTurns: 3, decide: 'evidence' },
    } });
    const play = async (fresh: boolean) => {
      let n = 0;
      return runUnionDocument(document, { now: () => 0, record() {}, async launch({ task }) {
        if (task.taskId === 'one-answer-synthesis') return { ok: true, output: 'synthesis' };
        return { ok: true, output: JSON.stringify({ answer: 'argument', newFacts: fresh ? [`fact ${++n}`] : [] }) };
      } });
    };
    const capped = await play(true);
    const quiet = await play(false);
    ctx.recorder.event('debate-results', { capped: capped.final?.open, quiet: quiet.final?.open });
    if (!capped.final?.open.includes('The run is not finished: max-turns (turn budget exhausted without a decision)')) return { ok: false, diff: `max-turns and detail missing: ${JSON.stringify(capped.final?.open)}` };
    if (!quiet.final?.open.includes('The run is not finished: nothing-new (nothing new after the chair took its turn)')) return { ok: false, diff: `nothing-new and detail missing: ${JSON.stringify(quiet.final?.open)}` };
    return { ok: true };
  },
}];
