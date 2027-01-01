import { supervisorGoalDigest, splitGoalSections } from '../../../self-implement/goal-digest.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-DD8B36CD7E19C78A3734-PROOF',
  title: 'Long contracts retain priority without erasing prose',
  async run(ctx) {
    const input = ['## WHAT TO BUILD', 'c'.repeat(5000), '', '## 배경', 'p'.repeat(5000)].join('\n');
    const result = supervisorGoalDigest(input, 3000);
    const sections = splitGoalSections(result.text);
    const contract = sections.find(s => s.title === 'WHAT TO BUILD')?.body.match(/^c+/)?.[0].length ?? 0;
    const prose = sections.find(s => s.title === '배경')?.body.match(/^p+/)?.[0].length ?? 0;
    const seen = { contract, prose, length: result.text.length, truncated: result.truncatedSections, dropped: result.droppedSections };
    ctx.recorder.event('goal-digest.synthetic', seen);
    if (contract <= 2300 || prose <= 0 || result.text.length > 3000 ||
        JSON.stringify(result.truncatedSections) !== JSON.stringify(['WHAT TO BUILD', '배경']) || result.droppedSections.length !== 0) {
      return simWorldFailure(`Expected contract > 2300, prose > 0, length <= 3000, both sections truncated and none dropped; observed ${JSON.stringify(seen)}`);
    }
    return { ok: true };
  },
}];
