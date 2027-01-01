import { decide, type Facts } from '../../../land-graph/land-graph.js';
import { simWorldScenarios as doctorScenes } from './bottleneck-doctor-rx-row-and-probes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-46277-PROOF',
  title: 'The prescription survives replay and the repaired head needs its own green receipt',
  async run(ctx) {
    const replay = doctorScenes.find(scene => scene.id === 'BOTTLENECK-DOCTOR-RX-ROW-AND-PROBES-SUPERVISORS-EVENT');
    if (!replay) return { ok: false, diff: 'Missing prescription replay scene' };
    const result = await replay.run(ctx);
    if (!result.ok) return result;

    const oldHead = 'a93a38f6bb37d71d3062370ff347ff685d56a4b0';
    const head = '1234567890abcdef1234567890abcdef12345678';
    const receipt = {
      dir: ctx.universeRoot, rawDir: ctx.universeRoot, head, host: 'fixture',
      focused: ['src/kit/bottleneck-doctor/live.test.ts'],
    };
    const facts: Facts = {
      pr: { number: 46277, head, title: 'Preserve prescription delivery on replay', base: 'main',
        state: 'OPEN', draft: false, author: 'fixture', files: ['src/kit/bottleneck-doctor/live.ts'] },
      receipt, olderReceiptHead: null, focused: { pass: 1, fail: 0 },
      hold: null, security: [], landedBefore: false,
      terra: { verdict: 'pass', securityFindings: [], mustFix: [] },
    };
    const outcomes = {
      stale: decide({ ...facts, receipt: { ...receipt, head: oldHead }, olderReceiptHead: oldHead }).cls,
      conflict: decide({ ...facts, receipt: { ...receipt, red: { failed: [{ name: 'merge-main', exit: 1 }] } } }).cls,
      red: decide({ ...facts, focused: { pass: 0, fail: 1 } }).cls,
      blockedReview: decide({ ...facts, terra: {
        verdict: 'fail', securityFindings: [], mustFix: ['Replay changes the recorded recipient.'],
      } }).cls,
      green: decide(facts).action,
    };
    ctx.recorder.event('land.repair.admission', outcomes);
    return outcomes.stale === 'stale-head' && outcomes.conflict === 'merge-conflict'
      && outcomes.red === 'baseline-failing-focused' && outcomes.blockedReview === 'review-must-fix'
      && outcomes.green === 'land'
      ? { ok: true }
      : { ok: false, diff: JSON.stringify(outcomes) };
  },
}];
