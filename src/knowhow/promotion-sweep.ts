// Compatibility facade — lesson promotion sweep is absorbed into the v3 `learn-knowhow` node
// (`src/loop-agent/v3/learn-knowhow-node.ts`, KNOWHOW-SWEEP-INTO-LEARN-NODE). Standalone CLI execution is retired.
export {
  promoteRecurringLessons as sweepLessonPromotions,
  type LessonPromotionClause as SweepClause,
  type LessonPromotionSweepResult as SweepResult,
} from '../loop-agent/v3/learn-knowhow-node.js';

export const PROMOTION_SWEEP_ABSORBED_INTO_LEARN_NODE = true;
