import { simWorldScenarios as fleet } from '../fleet/pr-triage-fleet-organ.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PR-TRIAGE-FLEET-REPO-PATH',
  title: 'Retry routed Git facts until a readiness checkout recovers and preserve failed state without 24h silence',
  async run(ctx) {
    return fleet.find(scene => scene.id === 'GOAL-PR-TRIAGE-FLEET-REPO-PATH-PROOF')!.run(ctx);
  },
}];
