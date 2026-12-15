import { foldStage, reduceStage, stageWires } from '../../../work-canvas/elan-stage.js';
import { elanStagePolicy } from '../../../work-canvas/elan-stage-policy.js';
import { workCanvasPolicy } from '../../../work-canvas/work-policy.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-ELAN-STAGE-45B526',
  title: 'Stage checklist, standing question, and unknown event survive the module split',
  async run({ seed, recorder }) {
    const policy = elanStagePolicy(workCanvasPolicy());
    const organ = `stage-${seed}`;
    const question = 'Ready?';
    const before = foldStage([
      { organ, type: 'organ.formed', depts: { captain: { elan: 'cap' }, maker: { elan: 'maker' } } },
      { organ, type: 'checks.declared', checks: [{ id: 'proof', label: 'Proof' }] },
      { organ, type: 'check.result', check: 'proof', label: 'Proof', ok: true },
      { organ, type: 'signal.sent', kind: policy.grammar.interactions.questionKinds[0], from: 'cap', to: 'maker', text: question },
    ], policy);
    const type = 'experiment.unknown';
    const after = reduceStage(before, { organ, type, text: 'Observed' }, policy);
    const { ticker, lastSeq, ...stage } = after;
    const { ticker: previousTicker, lastSeq: previousSeq, ...previousStage } = before;
    const wires = stageWires(after, policy, { recent: true });
    const checksPreserved = after.review.length === 1 && after.review[0]?.id === 'proof' && after.review[0]?.ok === true;
    const wirePreserved = wires.length === 1 && wires[0]?.kind === 'question'
      && wires[0]?.from === 'cap' && wires[0]?.to === 'maker' && wires[0]?.label === question
      && wires[0]?.bubble === true;
    const unknownEventPreserved = JSON.stringify(stage) === JSON.stringify(previousStage)
      && lastSeq === previousSeq + 1
      && JSON.stringify(ticker) === JSON.stringify([
        ...previousTicker, { seq: lastSeq, type, who: null, text: 'Observed' },
      ].slice(-policy.tiles.tickerMax));
    const observed = { checksPreserved, wirePreserved, unknownEventPreserved };
    recorder.event('stage:split-contract', observed);
    return checksPreserved && wirePreserved && unknownEventPreserved
      ? { ok: true }
      : { ok: false, reason: 'stage-split-contract-mismatch', diff: JSON.stringify(observed) };
  },
}];
