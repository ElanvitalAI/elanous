// Reuse the pinned fleet scene: its synthetic brain drives the real fleet entry point,
// and its independent literals check that the command ran, stopped, and left no process.
import { simWorldScenarios as fleetScenes } from '../fleet/GOAL-ENDLESS-BODY-STOPS-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-1CD4F2A5BEE0050CB118-PROOF',
  title: 'Stopping a body ends the real command and leaves no process behind',
  async run(ctx) {
    const pinned = fleetScenes.find(scene => scene.id === 'GOAL-ENDLESS-BODY-STOPS-PROOF-REAL-COMMAND');
    if (!pinned) return simWorldFailure('pinned real-command scene missing', 'expected the pinned real-command scene');
    const outcome = await pinned.run(ctx);
    ctx.recorder.event('real-command-stop', { outcome });
    if (outcome.ok !== true) return outcome;
    return { ok: true };
  },
}];
