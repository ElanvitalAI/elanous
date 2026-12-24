// Exercise the real receipt assessor on green, red and absent required scene runs.
import { assessSimEvidence, type SimSummaryIn } from '../../../kit/requirement-judge/sim-evidence.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const scene = 'SCENE-A', world = 'test-world', head = 'ab'.repeat(20), pr = 17;
const receipt = (verdict: string): SimSummaryIn[] => [1, 2, 3, 4, 5].map(seed => ({
  runId: `${pr}-${head.slice(0, 12)}-s${seed}-${scene}`,
  summary: { scenarios: (['legacy', 'graph'] as const).map(engine => ({ world, scenario: scene, engine, seed,
    expected: verdict === 'xfail' ? 'red' : 'green', actual: verdict === 'pass' ? 'pass' : 'fail', verdict,
    diffFirstLine: null, observedReason: null, dir: 'fixture', wallMs: 1 })) },
})) as SimSummaryIn[];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RED-SCENES-JUDGE-SIGNS-REST-C1', title: 'Required red and missing scene receipts are refused',
  async run(ctx) {
    const assess = (summaries: SimSummaryIn[]) => assessSimEvidence(
      { cellId: 'CELL', criterion: '', e4Line: null, prs: [{ pr, head }], requiredScenes: [`${world}/${scene}`] },
      { summaries, index: new Map([[scene, world]]), sceneModule: () => null, injectedWhy: () => null },
    );
    const green = assess(receipt('pass')), red = assess(receipt('xfail')), missing = assess([]);
    ctx.recorder.event('required-scene-results', { green: green.need, red: red.need, missing: missing.need });
    if (green.need !== 'met' || red.need !== 'missing' || missing.need !== 'missing')
      return simWorldFailure(JSON.stringify({ green, red, missing }), 'required scene receipt gate');
    return { ok: true };
  },
}];
