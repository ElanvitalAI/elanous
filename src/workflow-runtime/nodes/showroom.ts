// SHOWROOM-AS-TEMPLATE (0.4.9 P2): retired standalone executor.
// Runtime execution flows exclusively through src/workflow-runtime/showroom-template.ts
// (branches(model prompt) -> join -> cap:llm-judge/vote). This module remains only as a
// thin compatibility re-export for legacy unit tests importing from ./nodes/showroom.
export {
  aggregateShowroomVotes as aggregate,
  executeShowroomTemplate as executeShowroomNode,
  type ShowroomConsensus,
  type ShowroomLaneRun,
  type ShowroomNodeOutput,
} from '../showroom-template.js';
