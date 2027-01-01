// Reuse the existing real mission-run scene, including its cross-process and SIGKILL checks.
import { simWorldScenarios as existing } from './mission-run-one-per-goal-rest-c1.js';
import type { SimWorldScenario } from '../types.js';

const original = existing.find(scene => scene.id === 'MISSION-RUN-ONE-PER-GOAL-REST-C1');
if (!original) throw new Error('Missing one-per-goal mission-run scene');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...original,
  id: 'MISSION-RUN-ONE-PER-GOAL-REST-CROSS-PROCESS-RECOVERY',
  title: 'One goal survives cross-process contention and interruption',
  async run(ctx) {
    // Concurrent CLI refusals in the reused scene can leave their temporary exit code behind.
    const previousExitCode = process.exitCode;
    try {
      return await original.run(ctx);
    } finally {
      process.exitCode = previousExitCode ?? 0;
    }
  },
}];
