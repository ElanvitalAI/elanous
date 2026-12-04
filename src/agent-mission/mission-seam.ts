// CHAIN-CUT-5 — the late-bound entry to runAgentMission for modules the driver's own graph reaches (review-loop · dev-pipeline).
//
// A literal import (static, dynamic or `typeof import`) of driver.ts puts the 2,200-line driver and its 58 imports into the
// TypeScript program and closes a cycle (driver → self-implement/seams → review-loop → driver). The call resolves through a
// non-literal specifier (the pattern in src/mss/logging/log-store.ts) against the contract types in driver-types.ts;
// mission-seam.test.ts checks it returns the driver's own runAgentMission.
import type { AgentMissionResult, AgentMissionSpec } from './driver-types.js';

export type RunAgentMissionFn = (spec: AgentMissionSpec) => Promise<AgentMissionResult>;

/** driver.ts relative to this file (src/agent-mission/). Exported for the contract test. */
export const AGENT_MISSION_DRIVER_MODULE: string = './driver.js';

/** The driver's runAgentMission, loaded on first call. */
export function runAgentMissionSeam(): RunAgentMissionFn {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return (require(AGENT_MISSION_DRIVER_MODULE) as { runAgentMission: RunAgentMissionFn }).runAgentMission;
}
