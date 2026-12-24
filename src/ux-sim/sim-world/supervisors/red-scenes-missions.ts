// Run the two existing real-door scenes in separate parts of this test universe.
import { join } from 'node:path';
import { simWorldScenarios as deliverable } from './MISSION-DELIVERABLE-KIND.js';
import { simWorldScenarios as nextBrain } from './FAILED-GOAL-NEXT-BRAIN.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RED-SCENES-MISSIONS',
  title: 'Mission deliverables and failed goals retain their rules',
  async run(ctx) {
    const mission = await deliverable[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'deliverable') });
    if (!mission.ok) return simWorldFailure(`MISSION-DELIVERABLE-KIND: ${JSON.stringify(mission)}`, 'Mission deliverables distinguish commits');
    const brain = await nextBrain[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'brain') });
    if (!brain.ok) return simWorldFailure(`FAILED-GOAL-NEXT-BRAIN: ${JSON.stringify(brain)}`, 'Failed goals get the next brain');
    return { ok: true };
  },
}];
