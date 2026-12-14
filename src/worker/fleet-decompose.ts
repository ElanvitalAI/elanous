// FLEET-GOAL-AUTO-DECOMPOSE (0.4.5 P0 · 대표 12-04 05:29 «큰 기능 칸은 시작하기 전 알아서 쪼개는 게 좋지 않나요?») — pure core.
//
// S: 12-04 night the codex fleet finished small, crisp goals (13 main-red fixes · 34 sim scenes) but every big feature cell failed
//    2–4 tries (chain-cut refactors 1/8 · «needs design» · tool cap · partial PRs pushed and abandoned).
// C: `eln fleet batch` launched a five-module migration exactly like a one-line fix — nothing measured a goal before a child got it,
//    and a cell with open questions went to a child that could only stop and ask.
// Q: how does every goal get measured, a big one split into sub-cells a child finishes in one session, and an open question go to
//    a person — before any child starts?
// A: graphs/work/goal-decompose.yaml over this core: sizeGoal (radius ⊕ done-when clauses ⊕ open questions ⊕ past failures, bounds
//    in graphs/policies/fleet-decompose.yaml) · verifyPlan (cycles · too-fine · shared files without an order) · planLanes
//    (dependency waves · overlapping radius inside a wave → one serial lane) · runLane (a sub-cell launched ≤ subcell_attempts,
//    then the parent is blocked with an autopsy). Every effect is a port (src/worker/fleet-decompose-graph.ts).
//
// 세 얼굴: 관측 = the size verdict (every measure ⊕ the bound it hit) · the plan verdict's reasons · one row per sub-cell try ·
//          판단 근거 = fleet-decompose.yaml bounds ⊕ the route decision node's rules ⊕ the outcomes ledger ·
//          수복과 인계 = a rejected plan is planned again with the reasons · exhausted → 대표 decision card · a sub-cell that fails
//          twice blocks the parent with the autopsy (who failed · how often · last words), never a silent partial.

export {
  expandHomePath, FLEET_DECOMPOSE_POLICY_PATH, GOAL_DECOMPOSE_GRAPH_PATH,
  loadFleetDecomposePolicy, parseFleetDecomposePolicy, type FleetDecomposePolicy,
} from './fleet-decompose-policy.js';
export {
  cellPart, countDoneWhenClauses, parseCellText, sizeGoal,
  type DecomposeGoal, type ParsedCell, type SizeClass, type SizeVerdict,
} from './fleet-decompose-intake.js';
export {
  childResultPr, countPastFailures, graphEndPr, outcomeState, parseOutcomeRows,
  subCellVerdict, type GoalOutcomeRow,
} from './fleet-decompose-outcomes.js';
export {
  cellWords, decomposePrompt, legacySubcellContract, parsePlanText, scoutCandidates,
  subcellContract, subcellContractFor, subcellGoalText, topoOrder, verifyPlan,
  type DecomposePlan, type PlanVerdict, type SubCell,
} from './fleet-decompose-plan.js';
export {
  newLaneMemo, planLanes, runLane,
  type DecomposeLane, type LaneMemo, type LaneResult, type SubCellTry,
} from './fleet-decompose-lanes.js';
