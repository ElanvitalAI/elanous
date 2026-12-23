import { runFleetAssignment } from './spot-fleet.js';
import { spotRuntimePath } from './spot-heal.js';
import type { SpotSubagentPort } from './spot-subagent.js';

/** Runtime dependencies only; placement and retries remain in the existing pull queue. */
export interface SpotSubagentRuntime {
  available(): boolean;
  execute: typeof runFleetAssignment;
}
const liveRuntime: SpotSubagentRuntime = {
  // Bun health is checked by the heartbeat heal probe; git is needed for source and harvest.
  available: () => !!Bun.which('git', { PATH: spotRuntimePath() }),
  execute: runFleetAssignment,
};
export function createSpotSubagentPort(runtime: SpotSubagentRuntime = liveRuntime): SpotSubagentPort {
  return {
    ready: () => runtime.available(),
    async run(job, signal, hooks) {
      signal.throwIfAborted();
      if (job.capsule !== 'subagent' || job.kind !== 'fleet-goal' || job.risk || !runtime.available())
        throw Error('Spot subagent dependencies unavailable');
      // Reuse source verification, checkpoint, brain relay, artifact upload and cleanup.
      return runtime.execute(job, signal, hooks);
    },
  };
}
