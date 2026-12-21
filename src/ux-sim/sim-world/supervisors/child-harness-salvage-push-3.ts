import { salvagePushScene } from '../fleet/child-harness-salvage-push.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CHILD-HARNESS-SALVAGE-PUSH-3-PROOF',
  title: 'Supervisors retain the fleet salvage handoff across registry restart',
  run: salvagePushScene.run,
}, {
  id: 'CHILD-HARNESS-SALVAGE-PUSH-3',
  title: 'Replay missing-artifact and tool-cap exits through the child harness',
  run: salvagePushScene.run,
}];
