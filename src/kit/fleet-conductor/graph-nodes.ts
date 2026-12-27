import { causeSignature } from '../incident/read-failure.js';
import { gitControlPolicy, objectPresence } from '../git-control/index.js';
import { redactSecretText } from '../../debug/secret-redaction.js';
import { readHostLedger } from '../../nexus/host-registry/store.js';
import { maskNames } from '../customer-name-guard/index.js';
import { hasFailureDetail } from '../failure-inbox/detail.js';
import { countHostRoom, lineFront, loadFleetLinePolicy, readFleetLine, readLineMemory, weaveFront, writeFleetAnswer, writeLineMemory, FLEET_ANSWER, type FleetLinePolicy, type LineMemory, type LineSkip, type LineState } from '../dispatch/fleet-line.js';
import { mergeAcceptedGoalRows, readConductorLedger } from './ledger-file.js';
import { openGoals, packGoals } from './goal-text-store.js';
import { preflightBatchGoal, preflightBatchPlacement, capsulePreflightClass } from '../../worker/fleet-batch-preflight.js';
import { chooseVersion, fromVersion, installedVersions, recordVersionWork, trialFault, versionState, watchVersion, type InstalledVersions, type PlacementVersion, type VersionWatch } from '../../worker/fleet-placement-version.js';
import { launchElsewhere } from '../../worker/launch-door.js';
import { clashesUnderWay } from '../../worker/assign.js';
import { launchEnv } from '../../agent-mission/launch-env.js';
import { openPrOfHead, prOfBranch } from './open-pr-of-head.js';
import { lentBodies, type LentSeat } from './seat-lease.js';
import { goalsInChunk, type ChunkRow } from './lend-policy.js';
import { claimedElsewhere, claimGoal, foldMoved, noteMoved, pruneMoved, releaseGoal } from './moved-goals.js';
import { NOTHING_TO_SHIP } from '../../worker/capsule-ship-to-hq.js';
import { scheduled, guardedGoal, vagueBrief, codeSubagentLoad, codeSubagentsOut, schedulerRank, schedulerCapacity, escalation, promotionOf, promotedText, contentFailure, schedulerKpi, type SchedulerInput, type PlacementReceipt, type SchedulerUsage } from './subagent-scheduler.js';
import { hardTurn } from './subagent-scheduler.js';
import { askPrView } from './pr-rest.js';
import { walkedPrs } from '../../land-graph/goal-flow/starter.js';
import { processBorn } from '../gate-desk/runner.js';
import { bodyScopeFunction } from './body-scope.js';
import { landHoldOf, holdForReading, repairFactsAhead, repairFactsReader, liveRepairWhy, repairHeadWhyReader, liveSeedRepair, lightRepairs, repairLine, lightFirst, closedAhead, finishedPrState, lostOfMain, lostTest, headMoved, keptFile, NOT_FOR_LIGHT, ASKS_LESS, ruleRewritten, proofRepairBrief, proofOnlyAnswer, asksForScenes, refusalOf, repairPin, repairStandingReader, clearWaits, type RepairStanding } from './light-repair.js';
import { askedFirst, repairHeadsAhead } from './light-repair.js';
import { reversedRefusal } from './main-repair-refusal.js';
import { branchWorkReader, headMoves, headTimesReader, idleHours, idleKept, idleUnread, pushedText, sayOpen, tellOwner, tellOwners } from './idle-branch.js';
import { approvalWait } from '../../agent-mission/approval-wait.js';
import type { MissionBodyTry } from '../../agent-mission/mission-out.js';
import { endLaunchGroup, launchCutOff, launchFilePath, ownLaunch, removeLaunchFiles, takeLaunchBack } from './launch-owner.js';
export { launchFilePath } from './launch-owner.js';
import { leaseReply, leaseScript, oldBodyUnconfirmed, renewLeases, renewLeasesBeforeTurn, type RenewedLeases } from './body-lease.js';
import { nodePrBook } from './pr-book.js';
import { FINE, loadCausePolicy } from './failure-causes.js';
import { lookAtBrains, seatsOf, type BrainAlarm } from './brain-alarm.js';
import { causeNamed, closedComeback, loadComebackPolicy } from './closed-comeback.js';
import { failureHead as unnamedFailureHead } from '../../worker/last-answer.js';
import { askFirstLine, redTestFile } from '../../worker/already-green.js';
import { allowsEvidenceClose, alreadyOnMain, conditionRest, evidenceClose, evidenceCloseInstruction, harvestOutcomes, noChange, settleOutcomes, testGreen, updateShippedOutcome } from './harvest-outcomes.js';
import { bodiesOf, fleetInflight, liveFleetSlots, type FleetRoomRow, type FleetStageCap } from '../stage-slots/live.js';
import { costOrder } from "../flow-council/cost-order.js";
import { isCodeCell } from '../contract-intake/draft.js';
// FLEET-CONDUCTOR-AS-ELAN (0.4.5 P0 · 대표 12-04 «지휘자를 엘란으로») — node bodies of the `fleet-conductor` graph
// (graphs/triggers/fleet-conductor.yaml · owner loop:dsp@1 · ticks under the trigger registry · live by default, no shadow).
// Every number: graphs/policies/fleet-conductor.yaml. Pure decisions: ./index.ts. State: {stateRoot}/loop-agents/fleet-conductor/.
//
//   read     (code)      conductor lock (one run at a time · stale taken over) ⊕ board cells per version → candidates.json   [plannext.py]
//   route    (decision)  small → goal · organ/live/umbrella → decompose card · needs-design → human card (policy route.rules)
//   write    (llm)       goal text = template ⊕ cell ⊕ the brain's 2–4 line brief (authoring door — never a raw CLI brain) ·
//                        brain away → the cell title as the brief (recorded `brain: template`)
//   verify   (verify)    goal contract (CHILD_RESULT line · branch · focused-test rule · no unfilled {{…}}) → verified | card
//   execution (decision) rolling yield by goal kind and host class → preferred path · the inspector limits silent hands
//   place    (code)      a hand mission or capsule batch per host · exploration within the eligible host class
//   harvest  (code)      batch.out → envelopes → CHILD_RESULT pr → pregate queue · slots 0 → goals placed again on the next
//                        host (≤ retry_max) · failed envelopes → autopsy                                       [relaunch.sh · parse.py · harvest.sh]
//   autopsy  (autopsy)   failed envelope → class (tool budget · isolation refusal · slots · done-without-artifact · blocked)
//                        → retry | organ evidence row | human card | next goal
//   cards    (human)     decompose / design / rejected / unclassified → one deduped card to the owner (a person decides)
//   pregate  (code)      finished light pregates → pass | RED → repair cell | timeouts/transient → next host (≤ requeue_max) ·
//                        queued ones start on a gate host by route purpose (pool room at once)                              [pgq.sh]
//   pass     (code)      LIGHT_PASS → PR still open ⊕ head unchanged → ready (if draft) ⊕ board evidence command · head moved
//                        → pregate again at the new head, never ready                                                   [onpass.sh · setproof.sh]
//   notify   (code)      one deduped mail per readied PR to the landing lane (mail door · not a seat turn)
//   report   (code)      last.json (the trigger goal) ⊕ lock release                                                         [c3mon.sh]
//
// 세 얼굴: 관측 = ledger.json (goals · batches · pregates) ⊕ events.jsonl ⊕ last.json / 판단 근거 = the policy ⊕ the board ⊕
//          the envelopes ⊕ the pregate receipts / 수복과 인계 = a held lock → busy (no second conductor) · host down → next host ·
//          an unknown failure → a card · a moved head → pregate again.
import { admitRepairs, publishRepair, repairKey as mainRepairKey, repairCap, repairIo, type Repair } from '../../land-graph/train/repair-pr.js';
import { checksTypesThere, deskJobsKept, fleetBatchCap, fleetResourceRoom, fleetRoomReader, gatePlacement, placementPolicy, unsettled, type PlacementBody, type PlacementRoom, type RunningBody, type Candidate as PlacementCandidate } from '../gate-desk/placement.js';
import { verdicts, type Park, type Verdict } from '../pr-aging/lead-verdict.js';
import { reportMission } from '../../land-graph/train/known-tests.js';
import { sceneAuthorId } from '../elan-organ/scene-author-id.js';
import { reviewReservations } from './review-share.js';
import { buildFloor, firstInLine, isNewWork, missingFirst, namedFirst, sharedAsk, stageOf as shareStageOf, stageOrder } from './stage-share.js';
import { measuredNow, measuresRoster, readAgain } from './measures.js';
import { againVerdict, countedStarts } from './start-limit.js';
import { askedRow, sshTell, stopAsked, stoppedWords, type AskCommit, type AskStop, type AskTerms } from './ask-terms.js';
import { classifyCapsuleStage, loadCapsuleStageCodes } from '../../worker/capsule-stage.js';
import { capsulePushSetup } from '../../worker/capsule-pre-push.js';
import { queueAgeMinutes } from '../stage-slots/index.js';
import { liveAuthorSlots, recordStageSignal, stageSignalsPath } from '../stage-slots/live.js';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { homedir, tmpdir } from 'node:os';
import { appendFileSync, chmodSync, mkdtempSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { appendRunLedgerEntry, loadRunLedger, runLedgerDir } from '../../self-implement/run-ledger.js';
import { batchYield } from '../../self-implement/scaffold-pr-filter.js';
import { captureCurrentUniverse, loadRemoteUniversePolicy } from '../../worker/remote-universe.js';
import { liveFreshMain, UNREAD, missedAgain, repairsMain, reportedHeads, spotsLackMain, type FreshMain, type MainMissing } from './fresh-main.js';
import { gatewayInput, gatewayMission, localRepairText, stillAuthorized, type GatewayRepair } from './spot-repair.js';
import { gatewayHost, gitText, hqGateway } from '../compute-grant/spot-hq.js';
import { harvestGateway } from './spot-harvest.js';
import { bodyUniverse, fleetBatchScript, fleetVersionCommand } from './remote-fleet-batch.js';
import { memoryStopOf } from '../../worker/batch-room.js';
import { NO_SEAT, bodySeatsEnv } from '../../worker/body-seat.js';
import { BODY_ENVIRONMENT_GUARD, bodyGate, brainGone, dispatchRefusal, environmentErrors, environmentMatch } from './body-environment.js';
import { capsuleProvenance } from '../../worker/fleet-capsule-brain.js';
import { catalogCandidate, liveBrainDoor, loadBrainDoorPolicy, overPace, thisHost } from '../brain-door/index.js';
import { capsuleReady } from '../brain-door/capsule-ready.js';
import { keyReady, liveRelayBackends, missionAgentProbe, missionAgentVerdict, missionBrainFor, type MissionAsk, type MissionBodies, type MissionBrain } from './mission-brain.js';
import { ownKeyBackends, spotKeyBackends } from './named-relay-pin.js';
import { neverPaysWord } from '../resource-facts/paid-provider.js';
import { brainKey, accountPinFor, spreadBrain, ACP_HQ_RELAY, type BrainSpread, type CapsuleBrain, type CapsulePin } from './account-pin.js';
import { cutOf, redTestOf } from './cut-body.js';
import { keepBothEnds } from '../../worker/last-answer.js';
import { batchBrainKey, emptyShipSummary, mergeCapsuleSpread, pickMissionBrain, recordFailedGoalBrain } from './failed-goal-brain.js';
import { batchAhead, batchSteps, driveRead, missionAhead, readAhead, type AheadRead, type HostAnswer } from './read-ahead.js';
import { readBatchOutcome, readBatchScript } from './batch-read.js';
import { cleanerLedgers, cleanersAt, lastWordAt } from './cleaners-at.js';
import type { PregateRow } from './pregate-ledger.js';
import { clockCheckPlan, type ClockCheckPlan } from './clock-goal-check.js';
import { fileURLToPath } from 'node:url';
import { withFileLockSync } from '../../storage/file-lock.js';
import { parse as parseYaml } from 'yaml';
import { readGraphFile } from '../../graph-v2/graph-document.js';
import { opsNumber, withOpsValuesText } from '../ops-values/reader.js';
import { relayLaunchEnv } from '../../worker/subagent-relay-live.js';
import { attachGoalEvidence, bodyWrapLive, bodyWrapNamed, hasGoalEvidence, wrapFloors, wrapLaunchEnv, wrapPicksNext, wrapSubagents, type WrapGoalItem } from '../../worker/body-wrap.js';
import { dispatchPath, executionYield, preferredExecution, type ExecutionBatch, type ExecutionPath, type HostClass } from './execution-yield.js';
import { hostCostClass } from '../resource-facts/cost-class.js';
import { subagentPadRefusal } from './subagent-pad.js';
import { bodyOpen, missionPad } from './mission-pad.js';
import { missionPathEnv } from './mission-path.js';
import { endTurn, tryTurn, turnHolder, urgentWaits, withTurn } from './turn.js';
import type { SpotBody, SpotNotice } from './spot-move.js';
import { inTime, relayKeys, relayLeaseLive, relayPreparationFor, type MissionDoor, type MissionDoorDecision, type MissionLaunch, type RelayLeaseRow, type RelayPreparation } from './mission-door.js';
import { fleetBoards, fleetNextBoards } from './release-line.js';
import { classifyPregateRed, installFailed, redCause, readPregateRed } from './pregate-red.js';
import { readTar } from '../../land-graph/autofix.js';
import { findSameHeadPregateReceipt, pregateLaneDir } from '../receipt/index.js';
import { workerMarket } from '../resource-facts/spot-fact.js';
import { reclaimedWork, repairStage } from './repair-stage.js';
import { addNames, gitAnswer, nameCandidates, namesAsk, namesText, nameWords, readMainText, readNames, type GoalNames, type MainText } from './goal-names.js';
import { bodyLeftBehind, goalFactReader, liveGoalFactPorts, type GoalFactPorts } from './goal-facts.js';
import { predecessorFiles, predecessorText, type PredecessorFiles } from './predecessor-files.js';
import { proofGoals, proofRequestPath, waitingCells, repairDepth, repairKey, type SpotProofRequest } from './spot-proof.js';
import { loadRepairCellPolicy, repairCellContract } from '../../land-graph/repair-cell.js';
import { isBoardVersion } from '../../release-loop/current-board.js';
import type { ChecklistAddInput } from '../../release-loop/checklist.js';
import { compareVersions } from '../../directives/version-at.js';
import { graphRunPath } from '../../graph-runner/runner/state-store.js';
import { acceptSpotSignal, spotDrain, spotSafety } from '../../worker/spot-park.js';
import { AT_HQ, checkpointPass, checkpointRow, emptyCheckpointState, keepsCheckpoint, liveFetchCheckpoints, liveFetchCheckpointsAsync, liveFetchCheckpointsInLine, liveSeedResume, pruneCheckpoints, resumeFor, resumeGoalText, stuckPulls, type CheckpointPorts, type CheckpointRow, type CheckpointState, type PulledRef } from './spot-checkpoint-hq.js';
import { parseCopyLines, parseLeftFiles, type CopyLine } from './mission-copy.js';
import { missionParkScript, missionStopScript, tellServerScript } from './mission-copy-script.js';
import { bodyStopped, QUIET, QUIESCENCE_UNCONFIRMED, quietCheckouts, loadSpotCheckpointPolicy, spotCheckpointPolicyPath, type SpotCheckpointPolicy } from '../../worker/spot-checkpoint.js';
import { hostPathAbsolute } from '../../worker/host-layout.js';
import { createHash } from 'node:crypto';
import { raise, resolve as resolveIncident, type IncidentIo } from '../incident/index.js';
import { contractDocumentBlock, contractFromDocument, type GoalContract } from '../goal-contract/index.js';
import { coreContract, liveCellAdd, loadGoalSizePolicy, planCoreEdgeSplit, type CoreEdgeSplitPolicy, type EdgeCell } from './core-edge-split.js';
import { supervise, type FleetDoors } from './fleet-lead.js';
import { spawnElanousSync } from '../../instance/spawn-elanous.js';
import { pauseGoalForPerson, resumeAnsweredPersonWaits, type GoalPersonWait } from './person-wait.js';
/** Ledger cause for an unnamed failure repeated on another host. */
export const UNNAMED_RETRY_CAUSE = 'cause-unnamed';

export { answerGoalPersonWait, pauseGoalForPerson, pauseOnLedger, personWaitStoreOf, resumeAnsweredPersonWaits, type GoalPersonSaved, type GoalPersonWait } from './person-wait.js';
import { waitedLong, wavePaused } from '../director-catch/axes.js';
import { HOST_SIDE_CODES, noteLaunchWaits, type LaunchWait, type NamedHold } from './launch-wait.js';
import { nameLimits, noteRoomWait, readRoomWait, roomLimits, ROOM_WAIT_FILE, waitsForRoom, writeRoomFile } from './room-limits.js';
import { REFILL_FILE, writeRuns } from '../run-table/index.js';
import { givesNoPr, retireNoPrGoals } from './no-pr-goals.js';
import { askRefusedShipsAgain } from './refused-ship-again.js';
import { refusedSecurityCommit, securityResultAgain, type SecurityRecheckResult } from './security-result-again.js';
import { endedGatewayJobs, endedScript, noticeEndedBodies, type PlacedBody } from './body-ended.js';
import { launchCanary, launchIfOpen } from '../../worker/fleet-canary-ledger.js';
import { canaryPolicy } from '../pr-steward/fleet-canary.js';
import { liveRepairRowFor, retireContractlessRepairRows } from './external-goal.js';
import { goalQueueState, takeGoalQueue } from './goal-queue.js';
import { queuedGoalWrites } from './goal-queue.js';
import { takeCloseQueue } from './close-queue.js';
import { graphRunEnded, conductorLockPath, dropConductorLock, markConductorTurns, takeConductorLock, tryCreateLock } from './conductor-lock.js';
import { droppedHeadOf, queueDropFile, queueDropReader } from '../../land-graph/train/queue-drop.js';
import { appendHarvestRow, claimHarvest, harvestPaths, parseHarvestRoutePolicy, readHarvestRows, updateEnvelope, type HarvestPaths, type HarvestRoutePolicy } from '../fleet-harvest-route/index.js';
import { dispatchOverlap } from '../feature-overlap/inventory.js';
import { fileBlocker } from '../../worker/fleet-file-lanes.js';
import { parseMissionResult, type MissionResult, claimHolds, fillHarvest, harvestVerdict, landedPrOf, lanePriority, loadMissionHarvestPolicy, missionCommitLogArgs, missionInMainOf, missionTriesOf, openPrNumberOf, pendingLaneWrites, readMissionInbox, relaunchVerdict, type MissionHarvestPolicy, type MissionInMain, type MissionTry } from './mission-harvest.js';
import { pushProposal } from './proposal-push.js';
import { loadOrphanPolicy, type AdoptedMap } from '../orphan-pr/index.js';
import { continuedPr, fillProposalBranch, ghApiWrapper, gitPushWrapper, headMovedComment, registerFleetPrs, sshPushWrapper, sweepProposals, type ProposalSweepPorts, type ProposalSweep, hqLaneHead, prePushHook, proposalComment, proposalGoalText, repairPushRight, type PushRight, type RepairPrFacts } from './foreign-pr.js';
import { cellBusyWhy, prCellIds, claimsFromHistory, evidencePrNumbers, holdingPr, loadCellBusyPolicy, openPrCellMap, type CellBusyFacts, type CellBusyPolicy, type CellLease, type ClaimHistoryRow, type OpenPrLike } from '../cell-busy/index.js';
import { letGo } from '../large-json.js';
import { cellDedupReason } from '../supply-refill/cell-dedup.js';
import { extractOpenPrCellIds } from '../supply-watermark/index.js';
import { loadRefillPolicy } from '../supply-refill/index.js';
import { liveCellLeases } from '../cell-busy/leases-live.js';
import { builtScenes, mainSceneIds } from '../cell-busy/main-scenes.js';
import { liftRosterRank, openPredecessors } from '../work-pull/roster-lift.js';
import { harvestFunnel, mergeFunnel, type FunnelRow } from './harvest-funnel.js';
import { readWay } from '../../worker/triage.js';
import { carriedSplit, decisionAsked, registerSplit, restCells, restLines } from './split-harvest.js';
import { namedPrereqs, settlePrereq, type GoalPrereq } from './goal-prereq.js';
import { batchSlots, loadFleetBatchPolicy, type BatchHost } from '../../worker/fleet-batch.js';
import { enableWorktreeConfigShellLines } from '../../git-fs/worktree-config-shell.js';
import {
  admitBoardCells, autoReleaseExcluded, boardCandidateEligible, excludedContractCandidates, causeFirst, boardCellWhy, ineligibleWhy, rosterRowCmp, CONTRACTLESS_CELL_REASON, NEEDS_CONTRACT_REASON, briefOf, capacityAskOf, evaluateBreaker, failureShapeKey, featureWant, isRepairKind, kindOf, worldOf, mergeCapacityAsk, mixBatch, roomWhy, childResultOf, graphOpenedPrOf, conflictMarkerFiles, fleetCheckoutScript, fleetMissionCheckoutScript, goalsWanted, mergeBoards, shellQuote, classifyEnvelope, contractFor, infraFailureOf, repairPrOf, remoteHomePath, salvageRepairOf, fleetYield, fleetAbortRows, evidenceDone, judgeMilestones, nextPregateHost, pregateRoom, pregateFactsFromResource, parseBatchOut, parseFleetConductorPolicyText, pickCandidates, sshArgvFor,
  pregateVerdict, routeCandidate, shipBranchOf, refusedShipment, cellContractOf, shipGoalText, verifyGoal, writeGoal, type BatchEnvelopeLite, type BoardItem, type Candidate, type ChildResult, type FleetConductorPolicy, type FleetMilestoneJudgement, type Route, goalTextContract, inheritedContract, withCurrentStep,
} from './index.js';

import { antigen, handoff, replacementGuard, stoppedDuring, type Replacement } from './dead-host.js';
import { startedHere } from '../../version/node-script.js';

export { accountPinFor, ACP_HQ_RELAY, preemptiblePin, relayPin, type CapsuleBrain, type CapsulePin, type RelayPinFacts } from './account-pin.js';
export { readBatchOutcome, readBatchScript } from './batch-read.js';
export type { PregateRow, PregateState } from './pregate-ledger.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..', '..', '..');
export const fleetConductorPolicyPath = (repo = REPO): string => join(repo, 'graphs', 'policies', 'fleet-conductor.yaml');
export const fleetConductorGraphPath = (repo = REPO): string => join(repo, 'graphs', 'triggers', 'fleet-conductor.yaml');
/** The board list is several MB (0.4.5 = 3.7 MB) — spawnSync's 1 MB default stdout cap killed it with ENOBUFS, so every read
 *  came back «board-unreadable» and the conductor placed nothing for hours (12-04 · 0.4.5-dev d0bce3f). */
/** What a batch that died before writing its output reads as: nothing ran on that host (slots 0) → placed again elsewhere. */
export const DEAD_BATCH_OUT = '{"plan":{"slots":{"slots":0}},"envelopes":[],"dead":true}';
/** CAPACITY-OPS-VALUES: write.concurrency · board.goals_per_tick_max · placement host lines · capacity.ask.max_extra carry the ledger overlay. */
export const loadFleetConductorPolicy = (path = fleetConductorPolicyPath(), stateRoot?: string): FleetConductorPolicy => parseFleetConductorPolicyText(withOpsValuesText('fleet-conductor.yaml', readFileSync(path, 'utf8'), { stateRoot }));

// ── ports (live = ssh · gh door · board CLI · authoring door · resource facts · msg store; sim = fakes) ─────────────
export interface BatchGoalRow extends SchedulerInput { readonly parent?: string; readonly id: string; readonly goal: string; readonly files: readonly string[]; readonly cellId?: string;
  /** FLEET-DECOMPOSE-FLEET-FAILURES: the goal's spent attempts across the fleet → the host's goal-decompose size node */
  readonly pastFailures?: number;
  /** The failing test file of a goal that may close without a pull request: the host asks it before the body starts. */
  readonly redTest?: string;
  /** HARNESS-ASK-FLEET: an individually submitted `harness ask` goal keeps its caller's base · seat · correlation · run id */
  readonly base?: string; readonly seat?: string; readonly correlation?: string; readonly askRunId?: string; readonly timeoutMin?: number; readonly indivisible?: true;
  /** the open PR this goal repairs on its own branch (`eln fleet batch` goals file `pr`) */
  readonly pr?: number; readonly gatewayRepair?: GatewayRepair;
  /** the brain door's order for this host — the worker's supply ladder walks it instead of drawing its own */
  readonly brains?: readonly string[] }
/** One board read: the cells, or why they could not be read. */
export type BoardRead = BoardItem[] | { readonly error: string };
const boardError = (r: BoardRead): string | null => (Array.isArray(r) ? null : r.error);
export type MissionRead =
  | { status: 'running'; id?: string; lastReplyAt?: string; /** the work is finished and only waits for HQ to open its PR */ shipping?: true; /** no trace of a start on that server */ nothing?: true }
  | { status: 'done' | 'failed'; id?: string; summary: string; /** the commit whose push only lacked an answer about its types */ untyped?: string; /** the provider it ended on (`eln mission status` agent) */ agent?: string;
      /** MISSION-AUTO-HARVEST C2: the worker's body tries (structural · shape-checked) */ tried?: readonly MissionTry[]; /** its worker ran the test itself, before any brain */ testedGreen?: true }
  | { unreachable: string; /** the server ran the question, only its answer is unusable: it is not gone */ answered?: true };

export interface ConductorPorts extends ProposalSweepPorts {
  findEvidence?(g: GoalRow): { readonly files?: readonly string[]; readonly notes?: readonly string[] } | null;
  scenePrFiles?(pr: number): { head: string; files: readonly string[] } | null;
  /** Refill's main log and open PR facts; null or `unread` (with the cause) means unreadable, not empty. */
  boardDedup?(): { mainLog: string; openPrCells: ReadonlySet<string> } | { unread: string } | null;
  /** Current local installation timestamp; absence or an unreadable record holds closed cells. */
  comebackInstallAt?(): string | null;
  /** What the host has installed · null = could not be read (the batch then runs the host's current version, unpinned). */
  installedVersions?(host: string, good: readonly string[], blocked: readonly string[], since: string): InstalledVersions | null;
  /** The same question without waiting in line · undefined = no answer in time. */
  installedVersionsAhead?(host: string, good: readonly string[], blocked: readonly string[], since: string): Promise<InstalledVersions | null | undefined>;
  /** LAND-REPAIR-CONFLICT-HANDOFF: files of a delivered repair head that still carry conflict markers · null = unknown. */
  conflictMarkers?(pr: number, head: string): string[] | null;
  schedulerUsage?(batch: string, goal: string): SchedulerUsage | null;
  openRepairs?(): Repair[];
  /** The same list, asked while the hosts are asked. */
  openRepairsAhead?(): Promise<Repair[]>;
  mergedOnMain?(pr: number): boolean;
  /** Files a landed PR changed · null = not landed or unreadable. */
  mergedFiles?(pr: number): string[] | null;
  /** GOAL-NAMES-FILES: the files of main and where these words stand in them · null = unread, so no goal gets a name this tick */
  mainText?(words: ReadonlySet<string>): MainText | null;
  /** FLEET-GOAL-CARRIES-CELL: the failure inbox and the cell body a goal takes to its host. */
  failureFacts?: GoalFactPorts['failureFacts'];
  cellBodies?: GoalFactPorts['cellBodies'];
  /** Record a missing main-repair test on the board without replacing existing evidence. */
  noteMainRepair?(cell: string, version: string, title: string, reason: string): boolean;
  cellVersions?: GoalFactPorts['cellVersions'];
  cellVersionsMany?: GoalFactPorts['cellVersionsMany'];
  reviewFindings?: GoalFactPorts['reviewFindings'];
  customerNames?: GoalFactPorts['customerNames'];
  fleetLead?: FleetDoors;
  authorCap?(now: number): number | null;
  implementationCap?(now: number, ledger: Pick<Ledger, 'batches'>): number | FleetStageCap;
  authorSignal?(row: Record<string, unknown>): boolean;
  resourceRoom?(host: string, inflight: number, body?: PlacementBody, bodies?: readonly RunningBody[], /** it may start a type check there; absent = as the body's kind does */ checksTypes?: boolean, /** it runs its image's first capsule: the hand role is what it proves */ proof?: boolean): PlacementRoom;
  /** The room question over one reading of the hosts' facts. Each `resourceRoom` call reads them again. */
  roomReader?(): NonNullable<ConductorPorts['resourceRoom']>;
  missionAvailable?(host: string): MissionDoorDecision;
  /** Can any fleet body start on this host now (capsule or mission bundle measured)? */
  bodyDoor?(host: string): boolean;
  prepareRelayMission?(host: string): RelayPreparation;
  /** The same for many hosts at once, before the turn */
  prepareRelays?(hosts: readonly string[], waitMs?: number): Promise<ReadonlyMap<string, RelayPreparation>>;
  /** Starts the renewals that are due and waits for none. */
  renewRelays?(): void;
  /** FLEET-MISSION-BRAIN-BY-PACE: the brain door's answer for one mission · absent = a world without the door */
  missionBrain?(ask: MissionAsk, relay: MissionBodies['relay']): MissionBrain | { readonly wait: string };
  /** the HQ relay door of a host whose native door is open */
  relayDoor?(host: string): MissionDoorDecision;
  /** Relay policy and pacing inputs; the live implementation reads the relay's policy. */
  relaySeats?(): { policy: import('../../llm/brain-relay/policy.js').RelayPolicy; errors: string[]; factors?: Readonly<Record<string, number>> };
  launchMission?(host: string, batchId: string, goal: string, launch: MissionLaunch, repairPr: number | null, guard?: PushGuard | null, resume?: string, scoped?: BatchGoalRow, version?: PlacementVersion, expectedHead?: string): { ok: true; id?: string; /** started, its receipt is not there yet: the next pass reads it */ pending?: true } | { ok: false; detail: string; notStarted?: true };
  readMission?(host: string, batchId: string, missionId?: string): MissionRead;
  /** Ask every host at once what became of these batches, before the ledger turn is taken. Batches it cannot answer for are left out. */
  readAhead?(rows: readonly BatchRow[]): Promise<ReadonlyMap<string, AheadRead>>;
  /** the ids of the listed batches that ended on that host · null = no answer */
  endedBodies?(host: string, rows: readonly PlacedBody[]): string | null;
  cancelMission?(host: string, batchId: string, missionId?: string): boolean;
  /** the boards to read: the working board, then the next `board.lookahead` scheduled boards (release line order) */
  boards(lookahead: number): string[] | { readonly error: string };
  nextBoards?(lookahead: number): string[] | { readonly error: string };
  /** lands in the last hour (git main first-parent «(#N)» · the throughput controller's row as fallback) and the hourly target ·
   *  null = unmeasured */
  throughput(): { lands: number | null; target: number | null };
  /** FLEET-YIELD-CAPACITY: the spot path's ask (kpi-capacity spot-ask.json) — the fresh ask on file, and the write · absent = no
   *  spot path in this world (the read node still logs the room line) */
  capacityAskRead?(): { extra: number } | null;
  capacityAskWrite?(ask: { extra: number; why: string; until: string }): boolean;
  /** board cells of a version · `{ error }` = the board could not be read (the reader's own words, logged as is) */
  boardList(version: string): BoardRead | Promise<BoardRead>;
  /** ROSTER-SUPPLY-FOLLOW-RANK: OP's roster cell ids in rank order (`eln work roster` · the working version's row) · absent /
   *  undefined = no roster (priority-only pick) */
  roster?(version?: string): readonly string[] | undefined;
  /** ROSTER-SUPPLY-FOLLOW-RANK: cell statuses on every version board (a predecessor green on an older board) · absent = only the
   *  boards this tick reads */
  crossStatus?(): ReadonlyMap<string, string> | undefined;
  boardSet(cell: string, version: string, done: string): boolean;
  repairOpenNote?(ids: readonly string[], pr: number, goal: string, rest: string, date: string): { ok: boolean; reason?: string; settled?: boolean; cell?: string; green?: boolean };
  /** FLEET-GOAL-PREREQ-GATE: the cell's whole predecessor list (empty = none) */
  boardPredecessors?(cell: string, version: string, predecessors: readonly string[]): boolean;
  /** one brain turn through the authoring door · null = no answer (the template brief is used) */
  brain(prompt: string): Promise<string | null>;
  /** eligible hosts for a resource-facts route purpose, in route order */
  hosts(purpose: string, placement?: { candidates: PlacementCandidate[]; key: string; body?: PlacementBody }): string[];
  proofAllowed?(host: string): boolean;
  /** CONDUCTOR-ROOM-FROM-SLOTS: the host facts `batchSlots` reads (cpus · load · RAM) · null = unmeasured (placement.batch_goals_unmeasured) */
  batchHost?(host: string): BatchHost | null;
  /** Read the load of one host now and put it in the world ledger, where every admission question finds it · false = the host did not answer. */
  measureLoad?(host: string): boolean;
  /** The same for many hosts at once, before the turn · the hosts that answered */
  measureLoads?(hosts: readonly string[], waitMs?: number): Promise<readonly string[]>;
  /** false = the last sweep found no sandbox there, so a subagent could not run one command · absent = nobody has looked yet */
  sandbox?(host: string): boolean | undefined;
  testReservedSlots?(host: string): number;
  pregateFacts?(host: string): import('./index.js').PregateHostFacts | null;
  /** the account the llm-accounts route picks for a placement on this host · null = no pin (with why) · `env` = the brain env to
   *  launch with instead of the account pin (SPOT-IMPLEMENT-ROLE: a preemptible host runs the `placement.account.preemptible`
   *  provider — never a copied codex login) */
  capsulePreflight?(host: string, goals: readonly BatchGoalRow[], body?: 'subagent' | 'child-harness' | 'mission'): { goals: Record<string, string>; retry?: Record<string, string>; placement: string | null; base?: string; bases?: Record<string, string>; unreadable?: Record<string, string> };
  /** `relayFull` = why a relay backend has no free seat now: that brain is passed over and the next one is asked. */
  accountPin(host: string, spread?: BrainSpread, relayFull?: (backend?: string) => string | undefined): CapsulePin;
  /** FLEET-CAPSULE-MIX: a capsule's result on its brain → the host's brain door (a host without the key is held there after
   *  its first auth failure · a success clears it) · absent = not reported. */
  brainReport?(host: string, brain: CapsuleBrain, result: { readonly ok: true } | { readonly ok: false; readonly error: string }): void;
  /** BRAIN-BY-NEEDS: did the brain get its goal done? Its measured success rate (no hold, no sign-in) · absent = not measured. */
  brainWorked?(host: string, brain: CapsuleBrain, result: { readonly ok: true } | { readonly ok: false; readonly error: string }, cause?: string): void;
  /** THE placement port — today `eln fleet batch` on the host (its fleet checkout made first when missing); the fleet pool later */
  gateway?(host: string): boolean;
  launch(host: string, batchId: string, goals: readonly BatchGoalRow[], env: Readonly<Record<string, string>>, kind?: 'child-harness' | 'subagent', version?: PlacementVersion): { ok: boolean; detail: string; notStarted?: true; /** the connection broke: it may run there */ unsure?: true };
  /** the batch result text · null = not finished yet (or unreachable this tick) · `{ died }` = no batch process and no result,
   *  only an error (e.g. «setsid: command not found» on macOS 12-04) — nothing ran */
  /** batch.out text · null = still running · `died` = no batch process and no output (FLEET-BATCH-LIVENESS: an empty batch.err no
   *  longer reads as running) · `unreachable` = the host did not answer (ssh failed) */
  /** BODY-LEASE: rewrites the mark of these batches on `host` · batch id → its build obeys it · null = the host was not reached */
  renewLeases?(host: string, batchIds: readonly string[], text: string): Map<string, boolean> | null;
  /** The same renewal without waiting in line for the other hosts (the refill loop, between two rounds). */
  renewLeasesAhead?(host: string, batchIds: readonly string[], text: string): Promise<Map<string, boolean> | null>;
  /** The refill's look: which of these batches wrote their result (every host asked at once; a silent host is left out). */
  endedBatches?(rows: readonly BatchRow[]): Promise<ReadonlyArray<{ readonly id: string; readonly at: string | null }>>;
  /** asks the cloud which servers of these batches it takes back · its answer is the same notice file `drain` reads */
  askLeaving?(rows: readonly BatchRow[]): void;
  /** Takes the open PRs of fleet bodies on to main, as many at once as goal-to-main.yaml#runs_at_once allows. */
  startPrRuns?(): Promise<{ readonly started: readonly number[]; readonly walking: number }>;
  /** Close the connections `endedBatches` keeps open. */
  endedClose?(): void;
  readBatch(host: string, batchId: string, gateway?: boolean): string | null | { readonly died: string } | { readonly unreachable: string };
  pregateStart(pr: number, host: string): { ok: boolean; detail: string };
  /** a finished pregate's exit code ⊕ last output line · null = still running */
  pregatePoll(pr: number): { rc: number; lastLine: string } | null;
  clockCheckStart?(input: { pr: number; host: string; head: string; planKey: string; plan: ClockCheckPlan }): { ok: boolean; detail: string };
  clockCheckPoll?(pr: number, head: string, planKey: string): { head: string; tests: boolean; scene: boolean; infra?: boolean } | null;
  pregateRedEvidence?(pr: number, host: string, path: string, timeoutMs?: number): { receipt: string; focused: string; focusedJunit?: string } | null;
  addPregateRepair?(version: string, cell: ChecklistAddInput, checkBudget: () => void): string | void;
  prReady(pr: number): boolean;
  /** TRAIN-HONOR-LAND-HOLD: the hold that keeps this PR a draft (land hold on file · held label / title marker) · null = none ·
   *  absent = no hold source (tests) */
  held?(pr: number, view: { title?: string; labels?: readonly string[] }): string | null;
  /** one mail (deduped by key) · true = posted */
  mail(key: string, from: string, to: string, body: string, acceptExisting?: boolean): boolean;
  /** the shared incident ledger · absent / null = this world has none */
  incidents?(): IncidentIo | null;
  market?(host: string): ReturnType<typeof workerMarket> | undefined;
  /** SPOT-SHIP-VIA-HQ: the resource fact `preemptible` of a host (the guardian's spot row) · absent = no preemptible host here */
  preemptible?(host: string): boolean;
  /** VANISHED-BODY-IS-SAID: what HQ's cleaners did on a host around a time */
  cleanersAt?(host: string, at: string): string;
  /** SPOT-WARM-POOL-LEND-CLEAN-RETURN: why this host takes no batch now · null = free, or no pool spot · with a batch id it is lent to it */
  borrow?(host: string, batchId?: string): string | null;
  /** The warm pool's hosts: each takes one batch of one goal · open = clean and waiting for it */
  poolSpots?(): ReadonlyArray<{ host: string; open: boolean }>;
  /** BODY-LEASE: the cloud says this host's machine ended after `since` */
  machineEnded?(host: string, since: string): boolean;
  /** which of these work folders have a process on the host now · null = no answer */
  busyFolders?(host: string, folders: readonly string[]): Promise<readonly string[] | null>;
  /** CAPSULE-REMOTE-TYPECHECK: the readiness probe's last answer on «can this host run a type check» · undefined = never measured */
  typecheckSlot?(host: string): boolean | undefined;
  /** The readiness probe's last answer on «is this host logged in to GitHub» · undefined = never measured */
  githubLogin?(host: string): boolean | undefined;
  /** SPOT-SHIP-VIA-HQ: fetch `branch` from the host's fleet checkout into HQ, push it (never forced) and open its draft PR (or find the
   *  open one) with HQ's own git remote and gh · absent = this world cannot ship (the goal is carded) */
  /** LIGHT-REPAIR: what the pull request changes against main and whether both merge · null = unread now */
  /** when these commits were made, from HQ's own copy (idle-branch.ts) */ headTimes?(heads: readonly string[]): ReadonlyMap<string, number>;
  /** who works on this branch, as HQ's records say (idle-branch.ts) · absent = not known */ branchWork?(branch: string, head: string, fresh?: boolean): 'at work' | null;
  repairFacts?(target: GatewayRepair): { readonly files: readonly string[]; readonly conflict: boolean } | null;
  /** LIGHT-REPAIR: put exactly this head on the host, so its body needs no GitHub · `base` = where it left main */
  /** A spot's own copy of main, moved up to HQ's before a start (fresh-main.ts) */ freshMain?(host: string, heads: readonly string[]): FreshMain | null;
  seedRepair?(host: string, target: GatewayRepair): { readonly ok: true; readonly base: string; /** the merge the body starts from, when it is not the head */ readonly start?: string; readonly conflicts?: readonly string[] } | { readonly ok: false; readonly detail: string; /** this host may take it once its main is newer */ readonly later?: boolean; /** no other host would take it */ readonly everywhere?: boolean };
  resolveAskedBase?(base: string): { ok: true; commit: string } | { ok: false; detail: string; missing?: true };
  /** LIGHT-REPAIR: what the board says was refused, whole · a body without a GitHub login cannot read it there · null = nothing says it */
  repairWhy?(goal: GoalRow): string | null;
  repairHeadWhy?(pr: number, head: string): string | null;
  /** Read the cell named by a proof-only refusal on the goal's board. */
  proofRepairCell?(version: string, id: string): { title: string; body?: string; doneCriterion?: string; contract?: { core: readonly { claim: string }[] } } | null;
  /** Recheck the head and body before appending the authorized line. */
  writeProofOnlyLine?(pr: number, head: string, cell: string, line: string): boolean;
  /** The landing hold somebody put on this pull request · null = none */
  landHold?(pr: number): string | null;
  /** CLASH-LINE-IS-SEEN: the pull requests whose clash a check server solves now: a repair of one of them waits. */
  clashesUnderWay?(): ReadonlySet<number>;
  /** The pull requests that a living goal walk takes to main now: their repairs stand first in the line of repairs (WALK-REPAIR-STANDS-FIRST). */
  walkedPrs?(): ReadonlySet<number>;
  /** How near this pull request is to landing: its review at this head and the size of its change (NEAREST-REPAIR-FIRST). */
  repairStanding?: ((pr: number, head: string) => RepairStanding | null) & { ahead?: (heads: readonly string[]) => Promise<void> };
  /** The P0 cells of the version being worked on that are not green yet. */
  releaseP0?(): ReadonlySet<string>;
  /** READ-FIRST-HOLDS-ITSELF: put a landing hold on it */ holdPr?(pr: number, reason: string): void;
  /** The same send in a process of its own, so that ships really go side by side (git and gh block the process that calls them). */
  shipAside?(job: ShipTicketJob): Promise<ShipToHqResult>;
  shipToHq?(input: { readonly host: string; readonly branch: string; readonly goalId: string; readonly title: string; readonly body: string;
    /** MISSION-AUTO-HARVEST: fetch from this checkout on the host (a supervisor mission's worktree) · `draft` false = a ready PR */
    readonly expectedHead?: string; readonly securityCommit?: string; readonly repair?: GatewayRepair & { stillOpen(): boolean; carryHolds?(pr: number): boolean; closeOriginal?(pr: number): boolean; reopenOriginal?(): boolean };
    readonly gatewayBatch?: string; readonly from?: string; readonly repo?: string; readonly missionCheck?: boolean; readonly draft?: boolean; readonly repairKey?: string; /** the branch goes up and nothing opens a pull request (`pr` is 0) */ readonly branchOnly?: boolean; /** the goal asked for scenes and nothing else */ readonly scenesAsked?: boolean }):
    { readonly ok: true; readonly pr: number; readonly head: string; readonly created?: boolean } | { readonly ok: false; readonly detail: string }
    | Promise<{ readonly ok: true; readonly pr: number; readonly head: string; readonly created?: boolean } | { readonly ok: false; readonly detail: string }>;
  /** MISSION-AUTO-HARVEST: a registered mission's branch on its host — commits ahead of `base` ⊕ the branch head · error = unread now */
  missionBranch?(host: string, checkout: string, branch: string, base: string): { ahead: number; head: string } | { error: string };
  /** MISSION-AUTO-HARVEST: the newest `n` first-parent main subjects · null = unreadable · MISSION-HARVEST-LANDED-BY-COMMIT: read
   *  only to name the cell's earlier merged PR on the harvest events (`cellPr`) — never the proof that a mission landed */
  mainSubjects?(n: number): readonly string[] | null;
  /** Local tracking ref only · null = unread (the on_main rows wait a tick) */
  mainSubjectsRead?(n: number): readonly string[] | null;
  /** MISSION-HARVEST-LANDED-BY-COMMIT: is this mission's own work (its branch `head`, fetched from its checkout on the host) in main —
   *  ancestry or verbatim patch-id, over at most `scan` main commits since the fork · error = unread now (never «landed» on a failed read) */
  missionInMain?(input: { readonly host: string; readonly checkout: string; readonly branch: string; readonly head: string; readonly batch: string; readonly scan: number }): MissionInMain | { error: string };
  /** MISSION-HARVEST-OPEN-PR-DEDUP: is this mission's own work in open PR `pr`'s head — the same reading as missionInMain (ancestry or
   *  verbatim patch-id) against `refs/pull/<pr>/head` instead of main · error = unread now (never «not there» on a failed read) */
  missionInPr?(input: { readonly host: string; readonly checkout: string; readonly branch: string; readonly head: string; readonly batch: string; readonly scan: number; readonly pr: number }): MissionInMain | { error: string };
  /** MISSION-AUTO-HARVEST: the open PR whose head branch is `branch` (a stacked mission's parent) · null = none · error = the lookup
   *  failed (#46668 r1 ④: never read as «no parent» — the harvest holds and asks again next tick) */
  openPrForBranch?(branch: string): number | null | { error: string };
  /** MISSION-AUTO-HARVEST: the GREEN pregate receipt (its dir name) of exactly this PR head · null = none yet */
  greenReceipt?(pr: number, head: string): string | null;
  laneDropped?(pr: number, head: string): boolean;
  /** MISSION-AUTO-HARVEST: one hq-lane line `pr|note` under the train's queue locks (the line of that PR is replaced) · true = written */
  laneAdd?(pr: number, note: string): boolean;
  /** MISSION-AUTO-HARVEST: one line appended to a cell's evidence (the checklist door · never overwrites) · true = written */
  evidenceAdd?(version: string, cell: string, line: string): boolean;
  /** MISSION-AUTO-HARVEST C2: start an ended mission again on another provider on its host (`eln mission relaunch`) · the new id */
  relaunchMission?(host: string, checkout: string, missionId: string, agent: string, version?: PlacementVersion): { ok: true; id: string } | { ok: false; detail: string };
  /** MISSION-AUTO-HARVEST C2: a provider failure fact for this host in the world ledger (the brain door's brain-observed row) */
  degrade?(host: string, provider: string, error: string): void;
  /** FLEET-SPOT-IDLE-LOST-BATCH: the graph run that holds the lock has ended (done · failed) — a node killed at its recipe bound never
   *  releases the lock · absent = only lock.stale_min frees it */
  runEnded?(runId: string): boolean;
  /** wall clock in ms (the ship budget) · absent = Date.now */
  clock?(): number;
  /** SPOT-WORK-CHECKPOINT-TO-HQ: fetch a host's checkpoint refs into HQ's store · absent = this world keeps no checkpoint */
  fetchCheckpoints?(host: string): { ok: true; refs: readonly PulledRef[] } | { ok: false; detail: string };
  /** SPOT-WORK-CHECKPOINT-TO-HQ: push a checkpoint commit from HQ's store into a host's fleet checkout · absent = no resume */
  seedResume?(host: string, ck: CheckpointRow): { ok: true; ref: string } | { ok: false; detail: string; broken?: true };
  /** SPOT-WORK-CHECKPOINT-TO-HQ: the host has a going-away fact now (guardian-spot-watch) · absent = none */
  goingAway?(host: string): boolean;
  drain?(host: string): ReturnType<typeof spotDrain>;
  /** `stopped` = the body was ended before this copy, and the copy says so */
  parkMission?(host: string, batch: string, goal: string, stopped?: boolean): boolean;
  /** SPOT-RECLAIM-SIGNAL-MOVES-WORK-NOW (spot-move.ts): the notice a server's own watch wrote, over a connection that stays open · null = none yet */
  noticeLine?(host: string, answered?: () => void): Promise<SpotNotice | null>;
  noteNotice?(host: string, notice: SpotNotice): void;
  /** Every spot that runs and takes work, also one without a goal of the fleet */
  runningSpots?(): readonly string[];
  /** The queue where AWS says itself that it takes a spot back (cloud-notices.ts) */
  awsNotices?(p: import('./cloud-notices.js').CloudLinePolicy): import('./cloud-notices.js').CloudQueue;
  /** The spot in our ledger that has not ended and has this machine number */
  spotOf?(instanceId: string): string | null;
  /** The cloud advised that this spot may be taken back: no new work there for a time */
  noteAdvice?(host: string, at: string, forMin: number): void;
  /** The checks and reviews that run on a server which is taken back go back in line now */
  handJobs?(host: string): void;
  /** end these missions, copy them, and fetch every copy of the server */
  /** does nothing work any more in the checkouts of this server's batches? what was not read is false */
  quietBatch?(host: string): boolean;
  stopAndSave?(host: string, missions: readonly SpotBody[]): Promise<{ refs: readonly PulledRef[] } | null>;
  /** BODY-PARKS-AND-FREES-ITS-SEAT: tell the capsules of a server to stop and save (a notice), or take that word back (null) · false = the server did not take it */
  tellServer?(host: string, notice: SpotNotice | null): Promise<boolean>;
  /** Is this machine watched for its cloud's notices? Such a one has its own way out. */
  watchedSpot?(host: string): boolean;
  /** copy these running missions and fetch every copy of the server */
  saveNow?(host: string, missions: readonly SpotBody[]): Promise<{ refs: readonly PulledRef[]; copies: readonly CopyLine[] } | null>;
  /** the same snapshot of the running missions of one host, in one call, while nothing is wrong · their batches and goals */
  saveMissions?: CheckpointPorts['saveMissions'];
  abortPregate?(pr: number): void;
  /** FLEET-GOAL-SPLIT-CORE-EDGE: the cell door for one edge cell of a big goal · added · already on the board · refused (false) ·
   *  absent = no edge cells in this world (the edges stay in the core goal) */
  cellAdd?(cell: EdgeCell): 'added' | 'exists' | false;
  /** What the cell door said when it refused this cell last; null = it gave no answer. */
  cellRefusal?(id: string): string | null;
  /** PERSON-WAIT-FREES-SEAT: release an idle paid server when a waiting-person job frees it. */
  releasePaidServer?(host: string, reason: string): void;
  /** FLEET-SKIP-CLAIMED-CELLS: the open PRs (the gh-governor snapshot: number · title · body) — a cell one of them names is not
   *  placed · absent/throws = no open-PR facts (claims still apply) */
  openPrs?(): readonly (OpenPrLike & { files?: readonly { path: string }[] })[];
  /** MISSION-HARVEST-OPEN-PR-DEDUP: the same snapshot read strictly — throws when no snapshot can be read (never «none») · absent =
   *  openPrs is used (test worlds) */
  missionOpenPrs?(): readonly OpenPrLike[];
  /** The green proof scenes origin/main has (kit/cell-busy/main-scenes) · absent / null = not read. */
  mainScenes?(): ReadonlyMap<string, string> | null;
  /** CELL-CLAIM-BLOCKS-FLEET-PICK C2: cell id → its live writer lease (the instance's lease ledger) · absent / throws = not read. */
  cellLeases?(): ReadonlyMap<string, CellLease>;
  /** DSP-KPI-PICKABLE-HONEST: the open PRs from the snapshot ONLY when it was read (null = unread — never the empty fallback
   *  openPrs gives) · absent = unread (an ended goal keeps its cell) */
  openPrsStrict?(): { readonly prs: readonly OpenPrLike[]; readonly fetchedAt: number } | null;
  /** DSP-KPI-PICKABLE-HONEST: PR numbers known merged (the land graph's cell links ⊕ the judge's PR facts · cached files, no gh) ·
   *  null / absent = unread (an ended goal keeps its cell) */
  mergedPrs?(): ReadonlySet<number> | null;
}
type SecurityAnswer = { goal: string; batch: string; summary: string; base: string; commit: string; result: SecurityRecheckResult };
export interface ConductorDeps {
  readonly securityAnswers?: readonly SecurityAnswer[];
  readonly securityServer?: (host: string, repo: string) => string;
  readonly seatState?: string;
  readonly verifyReplay?: (sha: string) => boolean;
  readonly now: Date;
  /** The clock of a live node. A pass that waited for its turn takes the time again: what was measured meanwhile is not in its future. */
  readonly liveNow?: () => Date;
  /** what each host has installed, asked of all at once before the turn · a host that is missing did not answer in time */
  readonly versionsAhead?: ReadonlyMap<string, InstalledVersions | null>;
  /** One placement pass (askedOnce): when its first start began, and a question to the host about to be used that is asked anew. */
  readonly pass?: { readonly startedAt: () => number | undefined; readonly anew: (host: string) => void; /** a start was reserved; it runs after the pass */ readonly reserved: () => void };
  /** state home ({stateRoot}/loop-agents/fleet-conductor) */
  readonly dir: string;
  /** this graph run (the lock owner — each code node is its own process) */
  readonly runId: string;
  readonly policy: FleetConductorPolicy;
  /** FLEET-HARVEST-ROUTE-1: graphs/policies/fleet-harvest-route.yaml · absent = the pass node readies without an envelope or a claim */
  readonly harvestRoute?: { readonly paths: HarvestPaths; readonly policy: HarvestRoutePolicy } | { readonly error: string };
  readonly ports: ConductorPorts;
  /** Monotonic clock for the pregate tick budget. */
  readonly pregateClock?: () => number;
  /** A look between two rounds: how long its gate node may hold the turn, and the one pull request its pass node reads */
  readonly pregateBudgetMs?: number;
  readonly passOnly?: number;
  /** SPOT-WORK-CHECKPOINT-TO-HQ: graphs/policies/spot-checkpoint.yaml · absent = no checkpoint pull and no resume */
  readonly checkpoint?: SpotCheckpointPolicy;
  /** FLEET-GOAL-SPLIT-CORE-EDGE: graphs/policies/goal-size.yaml core_edge_split · absent = goals are written whole */
  readonly goalSize?: CoreEdgeSplitPolicy;
  /** FLEET-SKIP-CLAIMED-CELLS: graphs/policies/cell-busy.yaml · absent = no claim / open-PR check (older sims) */
  readonly cellBusy?: CellBusyPolicy;
  /** One open PR of the list that was read before the turn · null = not on it, or the list lacks its head. */
  readonly listedPr?: (pr: number) => ReturnType<ConductorPorts['prView']>;
  /** repaired pull requests that are no longer open, with their state, read before the turn */ readonly closedPrs?: ReadonlyMap<number, string>;
  /** Look up one finished PR through the conductor's main and GitHub ports. */ readonly finishedPr?: (pr: number) => string | undefined;
  /** when a head of the open list was made, read before the turn */ readonly headAt?: (head: string) => number | undefined;
  /** what the hosts answered before this node took the ledger turn (read-ahead.ts) */
  readonly ahead?: ReadonlyMap<string, AheadRead>;
  /** lease renewals asked before the turn (body-lease.ts) */
  readonly renewedLeases?: RenewedLeases;
  /** MISSION-AUTO-HARVEST: graphs/policies/mission-harvest.yaml · absent = no supervisor missions are adopted in this world */
  readonly missionHarvest?: MissionHarvestPolicy;
  /** SUBAGENT-CODE-COUNT-CAP: code subagents that may still start in this tick · absent = no cap */
  readonly codeSubagentRoom?: () => number;
  /** HARD-GOAL-SHARE: the hard cell this tick gives to a subagent on purpose */
  readonly hardGoal?: string;
  /** The spot that proves its image in this pass. It runs one child harness, so its room is asked for that body only. */
  readonly proofHost?: string;
  /** LIGHT-REPAIR: the repairs of this tick that a subagent may do (light-repair.ts) */
  readonly lightRepair?: (goal: string) => boolean;
  /** BODY-WRAP: goals a person named for the walk take a child harness, not the lighter body their tags would give */
  readonly childOnly?: (goal: string) => boolean;
  /** a placement for these goals alone (spot-move.ts) */
  readonly only?: ReadonlySet<string>;
  /** a move works on its own copy of the ledger, beside the round that holds the turn (moved-goals.ts) */
  readonly ledgerFile?: string;
  /** SPOT-FILLED-WITH-SUBAGENTS: the host asked about gives every small goal to a subagent, not only the drawn share */
  readonly subagentFirst?: boolean;
  /** BODY-WRAP-NAMES-THE-BODY: a person asked for this goal in a subagent (`CELL:subagent`). Security and the operating ceiling still hold. */
  readonly subagentAsked?: (goal: string) => boolean;
  /** the oldest version a goal named for the graph may run on */
  readonly graphFloor?: (goal: string) => string | undefined;
  /** ONE-FLEET-LAUNCH-ROUND: reserve in the turn and run launches outside it */
  readonly deferLaunch?: boolean;
  readonly placeCosts?: { repairMs: number; otherMs: number };
  /** FLEET-PLACES-BY-THE-DSP-LINE: dispatch.yaml fleet_line · absent = read from the repo with the ops-value ledger on top */
  readonly linePolicy?: FleetLinePolicy;
  /** the harvest leaves the board cells and the new pull requests to `harvestChores`, after its turn */
  readonly deferChores?: boolean;
  /** hosts that did not answer the load question just before the turn: no second wait for them in it */
  readonly loadSilent?: ReadonlySet<string>;
  /** relay keys renewed before the turn, all at once */
  readonly relaysAhead?: ReadonlyMap<string, RelayPreparation>;
  /** what the servers said about starts that were cut off, asked before the turn (askCutOffLaunches) */
  readonly cutOff?: ReadonlyMap<string, { readonly ticket: string; readonly result: LaunchJobResult | null }>;
  /** liveDeps runs each launch in its own child process (`launch-one`); sim worlds call the function directly */
  readonly launchInChild?: boolean;
}

// ── ledger ──────────────────────────────────────────────────────────────────────────────────────────────────────────
export type GoalStatus = 'routed' | 'written' | 'verified' | 'placed' | 'waiting-person' | 'outer-check' | 'autopsy' | 'ship' | 'card' | 'carded' | 'done' | 'failed';
export type ShipToHqResult =
  | { readonly ok: true; readonly pr: number; readonly head: string; readonly created?: boolean; /** Files where the new pull request conflicts with main */ readonly conflicts?: readonly string[] }
  | { readonly ok: false; readonly detail: string; readonly unreached?: true };
export interface ShipTicket { readonly id: string; readonly run: string; readonly pid: number; readonly at: string }
/** SPOT-SHIP-VIA-HQ: the branch a preemptible capsule left on its host, and what HQ made of it */
export interface ShipRow { host: string; branch: string; tries: number; securityCommit?: string; expectedHead?: string; pr?: number; head?: string; why?: string; at?: string;
  /** MISSION-AUTO-HARVEST: the supervisor mission's checkout (fetched from) · its seat · the open PR it is stacked on (→ a draft) ·
   *  MISSION-HARVEST-LANDED-BY-COMMIT: its goal when not the cell · the commit it ended on · its batch (the stranded report names them) */
  repo?: string; mission?: { seat: string; stackedOn?: number; goal?: string; head?: string; batch?: string; summaryFirstLine?: string; summaryNotices?: string[] };
  /** HQ-SHIPS-WHAT-WAITS-FOR-TYPES: a repair whose push only lacked its type check · the branch it repairs, or none for a proposal */
  untyped?: { head: string; repair?: GatewayRepair; proposalFor?: number };
  ticket?: ShipTicket }
export interface GoalRow extends SchedulerInput {
  /** the file that has `goal` and `contract` of a goal that ended (goal-text-store.ts) */
  textFile?: string;
  evidenceRecovered?: boolean;
  /** a captain has this goal until then; `was` = its reason before */
  captainHold?: { was: string; wasStatus?: string; captain: string; until: string };
  sceneReview?: import('./scene-harvest.js').SceneReview;
  /** Once-only continuation of this goal on its existing PR. */
  sceneFollowup?: string;
  sceneFollowupRetryAt?: string;
  replacement?: Replacement;
  /** the last time verify refused this goal's text, and why with the names taken out (cleared when it passes) */
  rejected?: { at: string; cause: string };
  missionAgent?: string;
  /** REFUSED-REPAIR-ASKED-AGAIN: when and why HQ refused to push the finished repair (`why` changes with the next step), and the commit it has asked about a second time. */
  refused?: { at: string; why: string }; askedAgain?: string; securityAsked?: string[]; securityUnread?: number;
  /** FLEET-MISSION-BRAIN-BY-PACE: why the last place tick left this goal without a mission brain (cleared when it is placed) */
  brainWait?: { at: string; host: string; why: string };
  /** GOAL-NAMES-FILES: the files and tests on main this goal was given · no files = none was found */
  names?: GoalNames;
  /** the last time a waiting goal was asked for names and got no answer: it goes behind the ones not asked since */
  namesAskedAt?: string;
  /** LAUNCH-WAIT: why nobody has launched this goal yet */
  wait?: LaunchWait;
  triage?: Park[];
  /** RUN-DOCTOR's ways on for this goal, oldest first (doctor-triage.ts) */
  doctored?: { readonly at: string; readonly cause: string; readonly way: string }[];
  comebackInstall?: string;
  /** One unnamed-cause retry after the doctor's silence; batch identifies the first body. */
  unnamedRetry?: { batch: string; host: string };
  triageAnsweredBatch?: string;
  /** A repair's own reported push, waiting for the desk's answer at this exact head. */
  repairCheck?: { pr: number; head: string };
  verdicts?: Verdict[];
  mainRedLaunchedAt?: string;
  greenReceipt?: string; inboxLaunchedAt?: string;
  repairKey?: string;
  mainRepairNoted?: boolean; mainRepairMailed?: boolean;
  stage?: string; reason?: string; owner?: string;
  external?: true;
  split?: Candidate['split'];
  id: string; version: string; kind: string; world: string; priority: string; title: string; done: string;
  route: Route; why: string; status: GoalStatus; attempts: number; at: string;
  progressAt?: string;
  /** Its last body gave way for memory: the server, all the memory that server has, and what the body held. It goes to a larger server next. */
  memoryStop?: { host: string; totalMb: number | null; mb: number | null; at: string };
  /** Since when its conflict waits for a host whose main is new enough to show it. */
  oldMainAt?: string;
  seedRefused?: { head: string; hosts: string[]; later?: boolean };
  /** Starts in a row that a spot refused because its main has not the commit this repair is about · the last one, and the build then installed */ mainMissing?: MainMissing;
  /** Why a light body may not repair this pull request, as last read (light-repair.ts). */ notLight?: string;
  /** earlier attempts at this repair (external-goal.ts) */ previousRepairs?: readonly { readonly status: string }[];
  /** ROSTER-SUPPLY-FOLLOW-RANK: the roster place the candidate carried (write ⊕ place order) */
  rosterRank?: number;
  goal?: string; brain?: 'llm' | 'template'; batch?: string; host?: string; triedHosts: string[]; triedBrains?: string[]; repairBrain?: string; brainGone?: true; failedBrain?: CapsuleBrain | null;
  scenesOnly?: true;
  /** the pull request that was held once for its reader (`Read first:` in the goal) */ heldForReader?: number;
  /** heads a red check already started this repair for (`goal repair`): a head is started once, whatever its goal's text says later */
  redHeads?: string[];
  askRunId?: string; askHost?: string; /** the servers that did not start this asked goal, in order */ refusedBy?: string[]; base?: string; seat?: string; correlation?: string; repairHead?: string;
  /** ASKED-GOAL-TERMS */ terms?: AskTerms; stopAsked?: AskStop; commit?: AskCommit;
  pr?: number | null; cls?: string; summary?: string; ship?: ShipRow;
  /** The report «pr@head» was read and is not this goal's open work (ended, or at another head): harvest does not ask GitHub again.
   *  A later try that reports another head of the same PR is a new question. */
  unreadPrSettled?: string;
  /** DSP-KPI-PICKABLE-HONEST: the ended row this goal replaced (its cell was released: PR closed unmerged) */
  retaken?: { status: GoalStatus; pr: number | null; at: string };
  /** DSP-KPI-PICKABLE-HONEST: the ended rows this cell's goals replaced, newest first (board.retaken_history_max) */
  retakenHistory?: RetakenSummary[];
  /** A lighter body could not deliver this goal: what stopped it, for the heavier body that continues it. */
  promotion?: { readonly from: string; readonly to: string; readonly reason: string };
  /** CUT-BODY-GOES-ON: what cut each body that left work behind, and the saved head · `goesOn` = the next body starts from that head */
  cuts?: { readonly cut: string; readonly host: string; readonly head: string; readonly brain: string | null; readonly test?: string }[];
  goesOn?: boolean;
  /** a refusal of this goal was judged since REFUSED-REPAIR-GOES-ON: the next such refusal takes the heavier body */
  toldTest?: string;
  /** its server was taken back: which one, and when the cloud said so first · stays until the goal runs elsewhere */
  takenBack?: { readonly host: string; readonly at: string };
  /** GRAPH-CANARY-GOES-ON: the last launch walked body-wrap.yaml · since when the conductor keeps this goal for the walk by itself */
  walks?: boolean; walkAsked?: string; /** rounds that found no seat for this pick */ walkMissed?: number;
  /** its server failed and did not hand over the last files yet: placement asks that server again before the goal starts elsewhere */
  unsaved?: { readonly host: string; readonly at: string; readonly why: string };
  clockHead?: { head: string; branch: string; pr: number };
  clockLocal?: { head: string; branch: string };
  clockResume?: true;
  clockWaitSince?: string;
  clockResumeAt?: string;
  clockNoteSince?: string;
  clockSeatSince?: string;
  clockOuterSince?: string;
  clockOuterProgressAt?: string;
  /** SPOT-WORK-CHECKPOINT-TO-HQ: the checkpoint this goal's last placement resumed from (host lost mid-work) */
  resumedFrom?: { branch?: string; host: string; head: string; ref: string; at: string };
  /** PERSON-WAIT-FREES-SEAT: human-input wait state while body/seat/paid-server are released */
  personWait?: GoalPersonWait;
  /** FLEET-INFRA-FAILURE-NO-ATTEMPT: re-places after a host fault (never counted in `attempts`) · the revive's undo note */
  /** FLEET-DECOMPOSE-FLEET-FAILURES: the one extra placement a spent goal got to be split by the host's goal-decompose graph */
  splitTried?: string;
  /** What the cell door said to a piece of this body's split. The same words a second time end the asking. */
  splitRefused?: string;
  /** The last body was a subagent that gave up: the next one is a child harness, also where a mission is preferred. */
  childNext?: true;
  /** Count of workspace-requires-child-harness refusals for this goal (bounded by fleet-failure-causes.yaml workspace_refusal_retry_max). */
  childHarnessRefusals?: number;
  /** `REST:` lines of a finished body, not yet on the board nor with the owner of the cards. */
  rest?: string;
  /** Remaining work already registered on the board; retained to avoid registering it twice. */
  restRegistered?: string;
  infraRequeues?: number; revived?: { at: string; attempts: number; cls: string | null; host: string | null };
  revivedHistory?: Array<{ at: string; attempts: number; cls: string | null; host: string | null; by?: string }>;
  failureHistory?: string[] | null; failureHistoryComplete?: boolean;
  /** FLEET-CONDUCTOR-PIN-AND-MISSION-RESULT: the goal's pinned target files (DSP supply-refill writes them) — carried into the
   *  batch goals row so `eln fleet batch` sees the pin (lanes · «launched as is (listed files)» · test-file lint) */
  files?: string[];
  /** FLEET-CONDUCTOR-SPOT-GOAL-CONTRACT: the cell's goal-contract@1 (read from the board) — the write node embeds it as ## CONTRACT */
  contract?: GoalContract;
  /** A host's launch check refused this goal's text in these words · `rewritten` = the text was written again for it */ textRefused?: { why: string; rewritten: boolean };
  /** REAUTHOR-INHERITS-GOAL-CONTRACT: re-authorings this row had in total (recard · rewrite_on_retry) — never reset (revive · new head) */
  reauthors?: number;
  pregateReds?: Array<{ at: string; head: string; host: string; path: string; digest: string; reason: string }>;
  pregateIncident?: string;
  /** This goal repairs a pull request that the fleet opened, or that a goal walk or an organ waits for: what refused it. It finishes work under way, so it goes before new work. */
  ownPrRefused?: string;
  /** when that red came to a goal that was already waiting */ redAt?: string;
}

function reopenRepair(d: ConductorDeps, g: GoalRow, by: string, head: string): void {
  if (g.summary) {
    if (!g.failureHistory) {
      const legacy = legacyTryReasons(g.summary, d.policy.infraFailure.legacyTrySegment);
      g.failureHistory = legacy.length ? legacy : [g.summary];
      if (g.failureHistoryComplete === undefined) g.failureHistoryComplete = legacy.length > 0 || g.attempts <= 1;
    } else if (g.failureHistory[g.failureHistory.length - 1] !== g.summary) {
      g.failureHistory.push(g.summary);
    }
  }
  const priorRevivals = g.revivedHistory ? [...g.revivedHistory] : [];
  if (g.revived && !priorRevivals.some(r => r.at === g.revived!.at && r.attempts === g.revived!.attempts)) {
    priorRevivals.push(g.revived);
  }
  const revival = { at: d.now.toISOString(), attempts: g.attempts, cls: g.cls ?? null, host: g.host ?? null };
  priorRevivals.push({ ...revival, by });
  g.revived = revival;
  g.revivedHistory = priorRevivals;
  g.status = 'routed';
  g.why = `revived by ${by}`;
  g.at = d.now.toISOString();
  g.triedHosts = [];
  delete g.triedBrains; delete g.brainGone;
  delete g.batch;
  delete g.host;
  delete g.cls;
  delete g.summary;
  delete g.ship;
  delete g.resumedFrom;
  // RED-ON-NEW-HEAD-STARTS-LIGHT: what made the last head need a heavier body was found in that head. On 12-24 three reds of new heads waited for
  // a host with a login because of it, and there was none.
  if (head && head !== g.repairHead) delete g.isolationLevel;
  delete g.redAt;   // the red that opens it again is of now, and `at` says so
  g.repairHead = head;
}

export type ContractKept = { contract: 'goal' | 'board' | null };
/** REAUTHOR-INHERITS-GOAL-CONTRACT: drop a goal's stored text so the write node writes it again — the contract that text carried stays
 *  on the row first (① goal text → ② the row's board contract; ③ the kind's template is the write node's, after the board is read).
 *  `count` = a re-authoring (recard · rewrite_on_retry): bounded by autopsy.reauthor_max in total per row → false = spent (the text
 *  is kept · the caller cards it · a revive and a contractless-text rewrite count too).
 *  Returns where the kept contract came from (the caller's event names it). */
export function dropGoalText(d: ConductorDeps, g: GoalRow, count: boolean): ContractKept | false {
  const n = g.reauthors ?? 0;
  const max = d.policy.autopsy.reauthorMax;
  if (count && max !== undefined && n >= max) {
    event(d, { kind: 'reauthor-spent', cell: g.id, reauthors: n, max });
    return false;
  }
  const fromGoal = goalTextContract(g.goal);
  if (fromGoal) g.contract = fromGoal;
  if (count) g.reauthors = n + 1;
  delete g.goal; delete g.brain;
  delete g.names; delete g.namesAskedAt;   // the names stood in the text that goes: the next writer asks again, and so does a tick after a failed answer
  return { contract: fromGoal ? 'goal' : g.contract ? 'board' : null };
}
export function batchGoalFromRow(g: GoalRow, text: string, pr: number | null): BatchGoalRow {
  const files = Array.isArray(g.files) ? g.files.filter((f): f is string => typeof f === 'string' && f.trim() !== '') : [];
  const red = !pr && allowsEvidenceClose(g) ? redTestFile(g.contract?.red_test?.split(' > ')[0]) ?? askedFile(g) : null;
  return { id: g.id, goal: text + evidenceCloseInstruction(g) + (!pr && allowsEvidenceClose(g) ? asksItsTests(g) : ''), files, isolationTags: g.isolationTags, isolationLevel: g.isolationLevel, verb: g.verb, expectedMinutes: g.expectedMinutes, ...(g.expectedRamMb ? { expectedRamMb: g.expectedRamMb } : {}), ...(g.split ? { parent: g.split.parent } : {}), ...(g.askRunId ? {} : { cellId: g.id }),
    ...(g.base !== undefined ? { base: g.base } : {}), ...(g.seat !== undefined ? { seat: g.seat } : {}),
    ...(g.correlation !== undefined ? { correlation: g.correlation } : {}), ...(g.askRunId ? { askRunId: g.askRunId } : {}), ...(g.terms?.minutes ? { timeoutMin: g.terms.minutes } : {}), ...(g.terms?.whole ? { indivisible: true as const } : {}), ...(pr ? { pr } : {}),
    ...(red ? { redTest: red } : {}) };
}
export interface LaunchTicket { readonly id: string; readonly run: string; readonly pid: number; readonly at: string }
export interface LaunchJobResult {
  readonly ok: boolean; readonly detail: string; readonly notStarted?: true;
  /** it may have reached the server: only the server knows */ readonly unsure?: true;
  /** The pull request is not as the plan had it. Nothing is wrong with the host or the goal. */ readonly moved?: true;
  /** the main on that server has not the commit the goal reports */ readonly lacksMain?: true;
  readonly missionId?: string; readonly missionVerifiedAt?: string | null; readonly missionStatusWhy?: string;
  readonly seed?: { readonly base: string; readonly start?: string; readonly conflicts?: readonly string[] };
  readonly seedRefusal?: { readonly later?: boolean; readonly everywhere?: boolean };
  readonly seedMs?: number;
  readonly seedConcurrent?: number;
}
export interface LaunchJob {
  readonly ticket: LaunchTicket; readonly batchId: string; readonly host: string; readonly market: string | undefined;
  readonly recovered: Array<{ cell: string; from: string; recoveryMs: number }>;
  readonly repairPr?: number; /** The pull requests of these goals, as the shared list showed them. */ readonly listed?: ReadonlyArray<{ readonly pr: number; readonly head: string }>;
  readonly pinWhy: string; readonly brainEnv?: Record<string, string>;
  readonly after?: string[]; readonly next?: string; readonly splitRoute?: true; readonly proofRoute?: true;
  readonly seedRepair?: GatewayRepair;
  readonly conflictGoals?: BatchGoalRow[];
  readonly missionArgs?: {
    readonly host: string; readonly batchId: string; readonly goal: string; readonly launch: MissionLaunch;
    readonly repairPr: number | null; readonly guard: PushGuard | null; readonly resume?: string;
    readonly scoped?: BatchGoalRow; readonly version?: PlacementVersion; readonly expectedHead?: string;
  };
  readonly capsuleArgs?: {
    readonly host: string; readonly batchId: string; readonly goals: BatchGoalRow[];
    readonly env: Record<string, string>; readonly kind: 'subagent' | 'child-harness'; readonly version?: PlacementVersion;
  };
}
export type BatchState = 'placed' | 'refused' | 'harvested' | 'unreadable' | 'lost';
export interface BatchRow extends ExecutionBatch {
  /** Its failures are in the failure inbox: never read for it again. */
  failuresTold?: boolean;
  /** The installation this batch runs on, and whether a goal of it was finished there (fleet-placement-version.ts). */
  version?: PlacementVersion; versionTrial?: true; versionWorked?: true; versionFault?: string | null; /** the subscription a trial thought with, as the brain draw names it */ versionBrain?: string;
  /** The capsule launch was pinned to HQ even if no brain-door receipt was available. */
  relayBody?: true;
  /** Backend reserved at placement; absent on legacy relay batches. */
  relayBackend?: string;
  askedBases?: Record<string, { base: string; commit: string }>;
  scheduler?: Record<string, PlacementReceipt>; resourceBody?: PlacementBody; gatewayRepair?: GatewayRepair; /** the pull request a mission repairs on its own branch */ repairTarget?: GatewayRepair; gateway?: true; market?: ReturnType<typeof workerMarket>; proofRequest?: string; id: string; host: string; goals: string[]; at: string; state: BatchState; account: string | null; ship?: boolean; brain?: CapsuleBrain;
  /** FLEET-MISSION-BRAIN-BY-PACE: why `brain` pays for this mission · its measured pace at launch (null = not measured) */
  brainWhy?: string; brainPace?: number | null;
  /** the mission agent that really did the work (`eln mission status` agent — the worker may have moved on from `brain`) */
  brainRan?: string;
  /** Finished batch output retained until every carried split reaches the board. */
  splitPending?: string; /** since when HQ has that answer and cannot take it */ splitPendingAt?: string;
  /** FLEET-BATCH-LIVENESS: consecutive harvest ticks the host did not answer (reset by any answer) */
  silentTicks?: number;
  /** HQ could not read the PR of this finished batch: since when, how often, and the last reason */
  unread?: { since: string; times: number; why: string; /** what the mission said · its server may be gone when GitHub answers */ said?: string };
  /** BODY-LEASE: HQ's last renewal that reached the host · obeys = the body's build stops without it */
  lease?: { at: string; obeys: boolean };
  replacementAttempted?: boolean;
  immuneSignal?: string;
  /** SPOT-WORK-CHECKPOINT-TO-HQ: when the batch was called lost (the checkpoint pull keeps trying its host a little longer) */
  lostAt?: string;
  missionDoor?: Exclude<MissionDoor, 'none'>;
  /** Positive host capability observed at placement; relay capability does not prove a renewable lease. */
  missionCapability?: Exclude<MissionDoor, 'none'>;
  /** null = awaiting status; absent = a batch written before launch verification. */
  missionVerifiedAt?: string | null;
  /** SHIP-WAITS-NOT-LOST: the mission's work is finished and waits for HQ to open its PR. No body runs: no slot, no brain seat. The goal and
   *  its files stay this batch's. */
  shipping?: true;
  missionId?: string; lastReplyAt?: string; /** HQ last read this mission as running */ heardAt?: string; repairHeads?: Record<string, string>;
  /** ONE-FLEET-LAUNCH-ROUND: set while the batch's body is launching outside the ledger turn */
  launching?: LaunchTicket;
  /** Prior failure attribution, retained while a deferred mission reservation might still be refused. */
  launchAttribution?: Record<string, Pick<GoalRow, 'stage' | 'reason' | 'owner'>>;
  /** FLEET-NO-PUSH-FOREIGN-PR: repair goals of this batch that work as a proposal (the PR belongs to another seat) */
  proposals?: Record<string, ProposalRow>;
  /** MISSION-AUTO-HARVEST: a supervisor's mission the conductor harvests (registered · never launched or cancelled by the conductor) */
  adopted?: { cell: string; branch: string; checkout: string; base: string; seat: string; claimUntil?: string;
    /** MISSION-HARVEST-LANDED-BY-COMMIT E1: the goal it builds when not the cell */
    goal?: string;
    verifiedAt?: string; verifyCarded?: boolean; result?: MissionResult;
    /** C2: the provider it was relaunched on · relaunches spent */
    agent?: string; relaunches?: number;
    /** MISSION-HARVEST-CLAIM-NO-SLOT: when the harvest first read the mission ended (done · failed — no worker process) · a claim may
     *  still keep the harvest, but the batch no longer takes a host batch slot · cleared by a relaunch */
    endedAt?: string };
}
/** FLEET-NO-PUSH-FOREIGN-PR: a repair that pushes to `proposal` and opens a draft PR on main — never to `branch` itself */
export interface ProposalRow { pr: number; branch: string; owner: string; proposal: string; head: string;
  /** the proposal PR once harvested · `commented` = the owner's PR got its one comment (retried by later harvests until true) */
  proposalPr?: number; commented?: boolean;
  /** FLEET-NO-PUSH-FOREIGN-PR-HARDEN: last moved head raised to the PR owner and whether the owner comment succeeded */
  headMovedNotified?: string; headMovedFrom?: string; headMovedCommented?: boolean }
/** The guard a proposal mission runs under: a pre-push hook that refuses `branch`. */
export interface PushGuard { readonly pr: number; readonly branch: string; readonly owner: string; readonly proposal: string;
  /** the head the push right was judged on — the mission refuses to start on any other (the owner pushed meanwhile) */
  readonly head: string }
/** FLEET-INFRA-FAILURE-NO-ATTEMPT: a host out of placement until `until` (a host fault seen on it · infra_failure.host_cooldown_min). */
export interface HostHold { until: string; why: string; at: string }
export interface GoalOutcomeRow { id: string; ok: boolean; shape?: string; at: string }
export interface BreakerState { open: boolean; trippedAt?: string; topShape?: string; failRatio?: number; carded?: boolean }
export interface OperatorHostHold extends HostHold { by: string; fullHostKey?: true }
const operatorHostKey = (host: string): string => host.toLowerCase();
// Machine identity is separate from operator hold keys: only names explicitly in the
// host ledger are aliases. Unknown full names must not collapse on their prefix.
function machineKeys(): (host: string) => string {
  const names = new Map<string, string>();
  for (const [key, row] of Object.entries(readHostLedger()?.hosts ?? {})) {
    const canonical = row.host.toLowerCase();
    for (const name of [key, row.host, ...row.aliases ?? []]) names.set(name.toLowerCase(), canonical);
  }
  return host => names.get(host.toLowerCase()) ?? host.toLowerCase();
}
// Old ledgers lost everything after the first dot. Their original host cannot be recovered;
// keep the whole prefix held until the stored key is explicitly released or expires.
const operatorHoldKeys = (l: Ledger, host: string): string[] => {
  const key = operatorHostKey(host), prefix = key.split('.')[0]!;
  return key !== prefix && l.operatorHostHolds && Object.hasOwn(l.operatorHostHolds, prefix) && !l.operatorHostHolds[prefix]?.fullHostKey ? [key, prefix] : [key];
};
const operatorHoldFor = (l: Ledger, host: string): OperatorHostHold | undefined => operatorHoldKeys(l, host).map(k => l.operatorHostHolds?.[k]).find(Boolean);
const hostIsHeld = (held: Set<string>, l: Ledger, host: string): boolean => held.has(host) || held.has(operatorHostKey(host)) || operatorHoldKeys(l, host).some(k => held.has(k) && !!l.operatorHostHolds && Object.hasOwn(l.operatorHostHolds, k));
export interface Ledger {
  /** A committed archive is also the push grant. Null means the stale goal was already absent. */
  orphanArchives?: Record<string, { head: string; goal: GoalRow | null }[]>;
  /** new versions that have not finished work yet (fleet-placement-version.ts) */ versionWatch?: VersionWatch; /** FLEET-GOAL-PREREQ-GATE: goal → the earlier cells its brain found missing */ prereqs?: Record<string, GoalPrereq>; /** cells asked for registration (once each) */ prereqAsked?: Record<string, string>; rosterRevives?: Record<string, { n: number; at?: string; seenStuck?: string }>; fleetPrReviews?: Record<string, string>; proposalSweep?: ProposalSweep; goals: Record<string, GoalRow>; batches: Record<string, BatchRow>; pregates: Record<string, PregateRow>; pregateNextPoll?: number; hostHolds?: Record<string, HostHold>; hostHoldCounts?: Record<string, number>; missionDoors?: { run: string; hosts: Record<string, MissionDoorDecision> };
  operatorHostHolds?: Record<string, OperatorHostHold>;
  /** MISSION-AUTO-HARVEST: the inbox bytes already adopted */
  missionInbox?: number;
  /** open incidents for goals verify keeps refusing for one cause: incident key → cause */
  rejectIncidents?: Record<string, string>;
  /** Goals whose successful verification is needed to resolve each refusal incident. */
  rejectIncidentGoals?: Record<string, string[]>;
  recentOutcomes?: GoalOutcomeRow[];
  /** GRID-CAPTAIN-BORROWS-RESIDENCES: seats that captains use now (seat-lease.ts), and the number of the last one */
  lent?: Record<string, LentSeat>;
  /** chunks the grid has, and the last ones it had (lend-chunk.ts) */
  chunks?: Record<string, ChunkRow>;
  lentEpoch?: number;
  breaker?: BreakerState;
  /** subscriptions that stopped answering, and the seats they have meanwhile (brain-alarm.ts) */
  brainAlarms?: Record<string, BrainAlarm>;
}
type Out = Record<string, unknown> & { outcome: string };

function readJson<T>(p: string, fb: T): T { if (!existsSync(p)) return fb; try { return JSON.parse(readFileSync(p, 'utf8')) as T; } catch { return fb; } }
function writeJson(p: string, v: unknown): void { mkdirSync(dirname(p), { recursive: true }); const t = `${p}.${process.pid}.tmp`; letGo(((text: string) => { writeFileSync(t, text); return text.length; })(`${JSON.stringify(v, null, 1)}\n`)); renameSync(t, p); }
/** A round says only the rows that changed since the last one it said (thousands of the same cells every few minutes were most of the
 *  event file). `gone` names the rows that left. No change and nothing else to say = no event; a lost memory file says everything once more. */
function changedRows(d: ConductorDeps, kind: string, rows: Record<string, string>, say: (changed: Record<string, string>, gone: string[]) => void, must: boolean): void {
  const path = join(d.dir, `said-${kind}.json`), before = readJson<Record<string, string>>(path, {});
  const changed = Object.fromEntries(Object.entries(rows).filter(([id, why]) => before[id] !== why));
  const gone = Object.keys(before).filter(id => rows[id] === undefined);
  const differs = Object.keys(changed).length > 0 || gone.length > 0;
  if (!differs && !must) return;
  say(changed, gone);
  if (differs) writeJson(path, rows);
}
export const ledgerPath = (d: Pick<ConductorDeps, 'dir' | 'ledgerFile'>): string => d.ledgerFile ?? join(d.dir, 'ledger.json');
export function readLedger(d: Pick<ConductorDeps, 'dir' | 'ledgerFile'>): Ledger {
  const l = readConductorLedger(ledgerPath(d));
  const all: Ledger = { ...(l.orphanArchives ? { orphanArchives: l.orphanArchives } : {}), ...(l.versionWatch ? { versionWatch: l.versionWatch } : {}), ...(l.brainAlarms ? { brainAlarms: l.brainAlarms } : {}), ...(l.prereqs ? { prereqs: l.prereqs } : {}), ...(l.prereqAsked ? { prereqAsked: l.prereqAsked } : {}), ...(l.rosterRevives ? { rosterRevives: l.rosterRevives } : {}), ...(l.fleetPrReviews ? { fleetPrReviews: l.fleetPrReviews } : {}), ...(l.proposalSweep ? { proposalSweep: l.proposalSweep } : {}), goals: l.goals ?? {}, batches: l.batches ?? {}, pregates: l.pregates ?? {}, pregateNextPoll: l.pregateNextPoll, hostHolds: l.hostHolds ?? {}, operatorHostHolds: l.operatorHostHolds ?? {}, hostHoldCounts: l.hostHoldCounts ?? {}, missionDoors: l.missionDoors, ...(l.missionInbox !== undefined ? { missionInbox: l.missionInbox } : {}), ...(l.rejectIncidents ? { rejectIncidents: l.rejectIncidents } : {}), ...(l.rejectIncidentGoals ? { rejectIncidentGoals: l.rejectIncidentGoals } : {}), ...(l.recentOutcomes ? { recentOutcomes: l.recentOutcomes } : {}), ...(l.lent ? { lent: l.lent } : {}), ...(l.chunks ? { chunks: l.chunks } : {}), ...(l.lentEpoch ? { lentEpoch: l.lentEpoch } : {}), ...(l.breaker ? { breaker: l.breaker } : {}) };
  if (d.ledgerFile) return all;
  openGoals(d.dir, all.goals);
  return foldMoved(d.dir, all);
}
/** READ-FIRST-HOLDS-ITSELF — S: DIRECTOR reads some repairs before they land. C (12-25): three of seven landed unread, because a person had to notice
 *  each pull request when it opened. Q: who holds it? A: the goal says `Read first: <who>`, and the round that learns its pull request holds it.
 *  Once per pull request: a hold that the reader took off stays off. Not written = said, and tried again at the next save. */
const READ_FIRST = /^\s*(?:Read first|먼저 읽기):[ \t]*(\S.*)$/mu;
export const firstReader = (g: Pick<GoalRow, 'goal' | 'done' | 'title'>): string | null => {
  for (const text of [g.done, g.goal, g.title]) if (text && /Read first:|먼저 읽기:/u.test(text)) { const m = READ_FIRST.exec(text); if (m) return m[1]!.trim().slice(0, 80); }
  return null;
};
function holdForReader(d: ConductorDeps, l: Ledger): void {
  if (!d.ports?.holdPr) return;
  for (const g of Object.values(l.goals)) {
    if (!g.pr || g.heldForReader === g.pr || !(+d.now - Date.parse(g.progressAt ?? g.at) < 6 * 3_600_000)) continue; // not-policy: an older row was held when it opened
    const who = firstReader(g);
    if (!who) continue;
    try { d.ports.holdPr(g.pr, `${who} reads first (the goal ${g.id} says so)`); g.heldForReader = g.pr; event(d, { kind: 'held-for-reader', cell: g.id, pr: g.pr, who }); }
    catch (e) { event(d, { kind: 'held-for-reader-failed', cell: g.id, pr: g.pr, who, why: String(e).slice(0, 160) }); }
  }
}
export const saveLedger = (d: ConductorDeps, l: Ledger): void => {
  const all = d.ledgerFile ? l : foldMoved(d.dir, l);
  if (!d.ledgerFile) holdForReader(d, all);
  const goals = mergeAcceptedGoalRows(ledgerPath(d), all.goals);
  writeJson(ledgerPath(d), d.ledgerFile ? { ...all, goals } : { ...all, goals: packGoals(d.dir, goals) });
  if (!d.ledgerFile) writeRuns(d.dir, all, d.now);   // RUN-TABLE: the page DSP and RUN-DOCTOR read
};
/** SUPPLY-KPI-PICKABLE-PER-IDLE r1b m1: absent (a first run) · ok · corrupt (present but not a JSON object) — readLedger itself never says. */
export function ledgerReadState(d: Pick<ConductorDeps, 'dir'>): 'absent' | 'ok' | 'corrupt' {
  let text: string;
  try { text = readFileSync(ledgerPath(d), 'utf8'); } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return 'corrupt';
    // r1c m1(a): «a first run» only when the conductor has left no trace either — an events log without its ledger = the ledger was lost
    return existsSync(join(d.dir, 'events.jsonl')) ? 'corrupt' : 'absent';
  }
  try {
    const v = JSON.parse(text) as { goals?: unknown } | null;
    // r1c m1(b): a ledger whose goals is not an object counts nothing — corrupt
    return v && typeof v === 'object' && !Array.isArray(v) && v.goals !== null && typeof v.goals === 'object' && !Array.isArray(v.goals) ? 'ok' : 'corrupt';
  } catch { return 'corrupt'; }
}
export function event(d: Pick<ConductorDeps, 'dir' | 'now' | 'runId'>, row: Record<string, unknown>): void {
  mkdirSync(d.dir, { recursive: true });
  appendFileSync(join(d.dir, 'events.jsonl'), `${JSON.stringify({ ts: d.now.toISOString(), run: d.runId, ...row })}\n`);
}
const minutesSince = (now: Date, iso: string | undefined): number => (iso ? (now.getTime() - Date.parse(iso)) / 60_000 : Number.POSITIVE_INFINITY);

// ── infra failure (FLEET-INFRA-FAILURE-NO-ATTEMPT · fleet-conductor.yaml infra_failure) ─────────────────────────────────
/** Hold a host out of placement for infra_failure.host_cooldown_min (a later fault extends it). */
function holdHost(d: ConductorDeps, l: Ledger, host: string, why: string): void {
  const until = new Date(d.now.getTime() + d.policy.infraFailure.hostCooldownMin * 60_000).toISOString();   // 출처: minutes → ms (minutesSince 와 같은 환산)
  const holds = (l.hostHolds ??= {});
  const counts = (l.hostHoldCounts ??= {}); counts[why] = (counts[why] ?? 0) + 1;
  if (!holds[host] || holds[host]!.until < until) holds[host] = { until, why: why.slice(0, 160), at: d.now.toISOString() };
  event(d, { kind: 'host-held', host, until, why: why.slice(0, 160) });
}
/** Hosts still held now (expired holds are dropped from the ledger). */
export function heldHosts(d: Pick<ConductorDeps, 'now'>, l: Ledger): Set<string> {
  const out = new Set<string>();
  for (const [h, x] of Object.entries(l.hostHolds ?? {})) { if (Date.parse(x.until) > d.now.getTime()) out.add(h); else delete l.hostHolds![h]; }
  for (const [h, x] of Object.entries(l.operatorHostHolds ?? {})) { const until = Date.parse(x?.until); if (!Number.isFinite(until) || until > d.now.getTime()) out.add(h); else delete l.operatorHostHolds![h]; }
  return out;
}

/** Change operator placement holds under the same lock as the conductor's ledger writers. */
export function changeOperatorHostHold(d: ConductorDeps, host: string, by: string, hold?: { until: string; why: string }): void {
  host = host.trim().toLowerCase(); by = by.trim();
  if (!/^[a-z0-9][a-z0-9.-]*$/.test(host) || !by) throw new Error('host and operator are required');
  host = operatorHostKey(host);
  if (hold && (!hold.why.trim() || !Number.isFinite(Date.parse(hold.until)) || Date.parse(hold.until) <= d.now.getTime())) throw new Error('a reason and future expiry are required');
  const lock = takeLock(d);
  if (!lock.ok) throw new Error(`conductor busy: ${lock.holder}`);
  try {
    if (ledgerReadState(d) === 'corrupt') throw new Error('conductor ledger is unreadable');
    const l = readLedger(d), previous = readLedger(d), holds = (l.operatorHostHolds ??= {});
    if (hold) {
      const old = holds[host], legacy = old && !old.fullHostKey && !host.includes('.') && (!Number.isFinite(Date.parse(old.until)) || Date.parse(old.until) > d.now.getTime());
      if (legacy) throw new Error(`legacy hold for ${host} must be released or expire before replacement`);
      holds[host] = { until: new Date(hold.until).toISOString(), why: hold.why.trim(), by, at: d.now.toISOString(), fullHostKey: true };
    }
    else {
      const prefix = host.split('.')[0]!, legacy = prefix !== host ? holds[prefix] : undefined;
      if (legacy && !legacy.fullHostKey && (!Number.isFinite(Date.parse(legacy.until)) || Date.parse(legacy.until) > d.now.getTime())) {
        throw new Error(`legacy hold for ${prefix} may cover ${host}; release ${prefix} explicitly`);
      }
      delete holds[host];
    }
    saveLedger(d, l);
    try { event(d, { kind: hold ? 'operator-host-held' : 'operator-host-released', host, by, ...(hold ? { until: holds[host]!.until, why: holds[host]!.why } : {}) }); }
    catch (error) { saveLedger(d, previous); throw error; }
  } finally { releaseLock(d); }
}

/** What the host said when it turned a goal away. */
const hostRefusal = (said: readonly { refusal?: unknown }[]): string => said.some(e => e.refusal === 'old-build') ? 'old build'
  : said.some(e => e.refusal === 'no-account') ? 'no account'
  : said.some(e => e.refusal === 'main-unavailable') ? 'main could not be fetched' : 'no slots';
/** A goal that died of its host: no attempt spent · the host held · placed again (another host first) — or, past
 *  infra_failure.requeue_max such re-places, one card. Returns the goal's new status. */
/** ASKED-GOAL-TERMS: an asked goal ends here, with the commit its asker can fetch, and its number says so. */
function endAsked(d: ConductorDeps, g: GoalRow, status: 'done' | 'failed', why: string, commit: AskCommit | null): void {
  g.status = status; g.progressAt = d.now.toISOString(); g.why = why;
  if (commit) g.commit = commit;
  event(d, { kind: 'asked-goal-ended', cell: g.id, status, why, commit });
  if (g.askRunId) appendRunLedgerEntry({ runId: g.askRunId, event: 'fleet-ended', data: { substrate: 'fleet', host: g.host ?? null, status, why, commit } }, runLedgerDir(dirname(dirname(d.dir))));
}
/** Its asker ended it, or wanted one body only: what the body left is saved, and no other body starts. */
function endsUnfinished(d: ConductorDeps, g: GoalRow, b: BatchRow | undefined, said: string): boolean {
  if (!g.stopAsked && !g.terms?.commitOnly) return false;
  const saved = saveCut(d, g, b, g.stopAsked ? stoppedWords(g.stopAsked) : 'the asker wants one body only');
  const copy = saved && saved !== 'unread' ? { head: saved.head, ref: saved.ref } : null;
  endAsked(d, g, 'failed', `${g.stopAsked ? stoppedWords(g.stopAsked) : said.slice(0, 300)}${copy ? '' : ' · HQ has no copy of its work'}`, copy);
  return true;
}
function infraRequeue(d: ConductorDeps, l: Ledger, g: GoalRow, host: string | null, pattern: string, hold = true): GoalStatus {
  if (g.stopAsked) { endsUnfinished(d, g, l.batches[g.batch ?? ''], pattern); return g.status; }
  if (host) { if (hold) holdHost(d, l, host, `infra: ${pattern}`); g.triedHosts = [...new Set([...g.triedHosts, host])]; }
  g.infraRequeues = (g.infraRequeues ?? 0) + 1;
  g.cls = /git worktree base sync failed/i.test(g.summary ?? '') ? 'worktree' : 'infra';
  if (g.infraRequeues <= d.policy.infraFailure.requeueMax) { g.status = 'verified'; g.progressAt = d.now.toISOString(); g.why = `infra on ${host ?? '?'}: ${pattern} — placed again (attempt not counted)`; }
  else { g.status = 'card'; g.cls = 'infra-persistent'; g.why = `infra failures ${g.infraRequeues}× (last ${host ?? '?'}: ${pattern})`; }
  event(d, { kind: 'infra-requeue', cell: g.id, host, pattern, requeues: g.infraRequeues, status: g.status });
  return g.status;
}

/** Recover the legacy per-try reasons only when the entire summary parses. */
function legacyTryReasons(summary: string, segment: RegExp): string[] {
  const reasons: string[] = [];
  for (const part of summary.split(' · ')) {
    const reason = segment.exec(part.trim())?.groups?.reason;
    if (!reason) return [];
    reasons.push(reason);
  }
  return reasons;
}

/** One-shot revive (`graph-nodes.ts revive-infra`): carded goals with all-infra failure history go back to `routed`
 *  with attempts restored to 0 (their goal text is written again from the current template · the old attempts / class / host stay
 *  in `revived` as the undo note). Takes the conductor lock (a ticking conductor = busy, nothing changed). */
export function reviveInfraCarded(d: ConductorDeps): Out {
  const lock = takeLock(d);
  if (!lock.ok) return { outcome: 'busy', holder: lock.holder, ageMin: lock.ageMin };
  try {
    const l = readLedger(d);
    const count = (st: GoalStatus) => Object.values(l.goals).filter(g => g.status === st).length;
    const before = { carded: count('carded'), routed: count('routed') };
    const revived: string[] = [];
    for (const g of Object.values(l.goals)) {
      if (g.status !== 'carded' || g.route !== 'goal' || !g.summary) continue;
      const pattern = infraFailureOf(g.summary, d.policy);
      const history = g.failureHistory ?? legacyTryReasons(g.summary, d.policy.infraFailure.legacyTrySegment);
      if (g.failureHistory && !g.failureHistoryComplete) continue;
      if (!pattern || !history.length || history.some(reason => !infraFailureOf(reason, d.policy))) continue;
      // REAUTHOR-INHERITS-GOAL-CONTRACT (terra r1): a revive writes the goal again — one re-authoring, never a reset of the count ·
      // spent in total → the row stays a card (reauthor-spent names it)
      if (!dropGoalText(d, g, true)) continue;
      g.revived = { at: d.now.toISOString(), attempts: g.attempts, cls: g.cls ?? null, host: g.host ?? null };
      if (g.host) g.triedHosts = [...new Set([...g.triedHosts, g.host])];
      // a revive resets the attempts, never the re-authorings · the text's contract stays on the row (dropGoalText above)
      g.attempts = 0; g.infraRequeues = 0; g.status = 'routed'; g.progressAt = d.now.toISOString(); g.cls = 'infra'; g.why = `revived: infra (${pattern})`;
      delete g.batch;
      revived.push(g.id);
    }
    saveLedger(d, l);
    const after = { carded: count('carded'), routed: count('routed') };
    event(d, { kind: 'revive-infra', before, after, revived: revived.length });
    return { outcome: revived.length ? 'revived' : 'none', before, after, revived };
  } finally { releaseLock(d); }
}

/**
 * Operator retry of one card. Keep its contract and cumulative authoring budget,
 * and let the normal read/write/verify nodes prepare the fresh attempt.
 */
export function reviveCardedGoal(d: ConductorDeps, id: string, by: string, openRepairHead: (pr: number) => string): void {
  const read = (): Ledger => { const l = readJson<Ledger>(ledgerPath(d), { goals: {}, batches: {}, pregates: {} }); openGoals(d.dir, l.goals ?? {}); return l; };
  const pr = repairPrOf(id, d.policy);
  const eligible = (ledger: Ledger): { g: GoalRow; pr: number } => {
    const goals = ledger.goals ?? {};
    if (!Object.keys(goals).length) throw new Error('conductor ledger is empty');
    const g = Object.hasOwn(goals, id) ? goals[id] : undefined;
    if (!g) throw new Error(`unknown conductor goal ${id}`);
    if (g.status !== 'carded' || g.route !== 'goal') throw new Error(`${id} is not a carded fleet goal`);
    if (pr === null) throw new Error(`${id} is not a PR repair goal`);
    if (Object.values(ledger.batches ?? {}).some(b => b.state === 'placed' && b.goals.includes(id)))
      throw new Error(`${id} still belongs to a placed batch`);
    const twin = liveRepairRowFor(goals, pr, id.slice(0, id.length - String(pr).length));
    if (twin) throw new Error(`PR #${pr} is already assigned to ${twin.id}`);
    const max = d.policy.autopsy.reauthorMax;
    if (max !== undefined && (g.reauthors ?? 0) >= max) throw new Error(`${id} exhausted its reauthoring budget`);
    return { g, pr };
  };
  const before = eligible(read());
  const head = openRepairHead(before.pr);
  const lock = takeLock(d);
  if (!lock.ok) throw new Error(`conductor ledger is busy (${lock.holder})`);
  try {
    const ledger = read();
    const { g } = eligible(ledger);
    if (JSON.stringify(g) !== JSON.stringify(before.g)) throw new Error(`${id} changed during revival; retry`);
    const previousLedger = read();
    const kept = dropGoalText(d, g, true);
    if (!kept) throw new Error(`${id} exhausted its reauthoring budget`);
    reopenRepair(d, g, by, head);
    g.attempts = 0;
    g.infraRequeues = 0;
    saveLedger(d, ledger);
    try {
      event(d, { kind: 'goal-revived', cell: id, by, pr, head, contract: kept.contract, reauthors: g.reauthors, previous: g.revived });
    } catch (err) {
      saveLedger(d, previousLedger);
      throw err;
    }
  } finally {
    releaseLock(d);
  }
}

// ── read ────────────────────────────────────────────────────────────────────────────────────────────────────────────
const lockPath = (d: Pick<ConductorDeps, 'dir'>): string => conductorLockPath(d.dir);
/** Drop the lock only when this run holds it. */
export function releaseLock(d: Pick<ConductorDeps, 'dir' | 'runId'>): void { dropConductorLock(d.dir, d.runId); }
// A supply change must not race a pass that has already selected a mission host.
// Never take over a running conductor or rewrite its ledger.
export function withIdleConductor(dir: string, runId: string, now: Date, apply: () => boolean): boolean {
  if (!tryCreateLock(lockPath({ dir }), JSON.stringify({ run: runId, at: now.toISOString() }))) return false;
  try { return turnHolder({ dir }) ? false : apply(); } finally { releaseLock({ dir, runId }); }
}
/** One conductor at a time: the lock names its graph run; another run's lock younger than lock.stale_min = busy. */
export function takeLock(d: ConductorDeps): { ok: true } | { ok: false; holder: string; ageMin: number } {
  const lock = takeConductorLock({ dir: d.dir, runId: d.runId, now: d.now, staleMin: d.policy.lock.staleMin, ended: run => d.ports.runEnded?.(run) === true,
    onTakeover: (from, ageMin, ended) => event(d, { kind: 'lock-takeover', from, ageMin, ...(ended ? { ended: true } : {}) }) });
  // A refill may be writing between two runs. It wrote its turn first and looks at this lock next, so one of the two steps back.
  const turn = lock.ok ? turnHolder(d) : null;
  if (!turn || turn.run === d.runId) return lock;
  releaseLock(d);
  return { ok: false, holder: turn.run, ageMin: Math.round(minutesSince(d.now, turn.at)) };
}
/** Who holds conductor.lock · `turns` = its ledger nodes take turns (turn.ts), so a refill may write between two of them. */
export const conductorLockHolder = (d: Pick<ConductorDeps, 'dir'>): { run?: string; at?: string; turns?: true } | null => readJson(lockPath(d), null);

/** Guardian capacity may include total RAM; retain the uncertainty when only available RAM is known. */
export function batchHostFromFact(f: { host: string; spotProfile?: { ramGiB?: number }; ncpu?: number | null; load1?: number | null; loadAt?: string | null; memAvailGb?: number | null; guardian?: Readonly<Record<string, unknown>> } | undefined): BatchHost | null {
  if (!f || typeof f.ncpu !== 'number' || !Number.isFinite(f.ncpu) || f.ncpu <= 0 || typeof f.load1 !== 'number' || !Number.isFinite(f.load1) || f.load1 < 0 || typeof f.memAvailGb !== 'number' || !Number.isFinite(f.memAvailGb) || f.memAvailGb < 0) return null;
  const capacity = f.guardian?.capacity;
  const total = f.spotProfile?.ramGiB ?? (capacity && typeof capacity === 'object' ? (capacity as Record<string, unknown>).memGb : null);
  const totalRamMb = typeof total === 'number' && Number.isFinite(total) && total > 0 ? total * 1024 : null;
  return { hostname: f.host, cpus: f.ncpu, load1: f.load1, freeRamMb: f.memAvailGb * 1024, totalRamMb, ...(f.loadAt ? { measuredAt: f.loadAt } : {}) };
}

function admissionBody(d: ConductorDeps, host: string): PlacementBody {
  if (d.proofHost === host) return 'child-harness';   // asked for a mission it has no login for, it was refused on 12-23 from 18:23 to 19:06
  try {
    return d.ports.launchMission && d.ports.missionAvailable?.(host).door === 'native' ? 'codex-mission' : 'child-harness';
  } catch { return 'child-harness'; }
}

export function hostBatchCapacity(d: ConductorDeps, host: string): { host: string; slots: number; limitedBy: string; reason?: string } {
  if (d.ports.resourceRoom) {
    const room = d.ports.resourceRoom(host, 0, admissionBody(d, host));
    return { host, slots: room.slots, limitedBy: 'guardian' };
  }
  // COMPAT(injected-batch-facts) · introduced: 2026-12-22 · remove after node fixtures supply resourceRoom; liveDeps always supplies it.
  const reserved = reviewReservations(d.dir, +d.now, host) + (d.ports.testReservedSlots?.(host) ?? 0);
  const capacity = (slots: number) => Math.max(0, slots - reserved);
  let facts: BatchHost | null | undefined;
  try { facts = d.ports.batchHost?.(host); }
  catch (e) { return { host, slots: capacity(d.policy.placement.batchGoalsUnmeasured), limitedBy: 'unmeasured', reason: e instanceof Error ? e.message : String(e) }; }
  if (!facts) return { host, slots: capacity(d.policy.placement.batchGoalsUnmeasured), limitedBy: 'unmeasured', reason: 'host RAM, CPU or load unavailable' };
  // the same call the host's `eln fleet batch` makes for a conductor launch (no --llm-slots → LLM not limiting there either)
  const result = batchSlots(facts, loadFleetBatchPolicy());
  return { host, slots: capacity(result.slots), limitedBy: result.limitedBy, ...(facts.totalRamMb === null ? { reason: 'total RAM unavailable; using available RAM' } : {}) };
}

/** MISSION-HARVEST-CLAIM-NO-SLOT (12-17 06:56: three RTCU missions done 17h ago, held only by their supervisor's claim, filled 3 of
 *  msb1's 5 batch slots — 8 verified goals waited with 0 placed): a placed batch takes a host slot unless it is an adopted supervisor
 *  mission the harvest has read as ended (no worker process runs for it; only the claim keeps the row). */
export const takesSlot = (b: Pick<BatchRow, 'adopted' | 'unread' | 'shipping' | 'splitPending'>): boolean => !b.adopted?.endedAt && !b.unread && !b.shipping && !b.splitPending;   // splitPending: the body answered and is gone (12-24: four held seats up to 4 h)

// Keep placement and the read node's busy list on the same definition of occupancy.
const occupiesBatchSlot = (b: BatchRow): boolean => b.state === 'placed' && takesSlot(b);
/** What runs on a host, for admission to charge. */
export const runningBodies = (l: Pick<Ledger, 'batches' | 'lent'>, host: string): RunningBody[] => [...Object.values(l.batches)
  .filter(b => b.host === host && occupiesBatchSlot(b)).flatMap(bodiesOf), ...lentBodies(l, host).get(host) ?? []];
/** Local 0 · spot 1 · fixed 2. */
export const hostTier = (d: Pick<ConductorDeps, 'ports'>, host: string): number => { const market = d.ports.market?.(host); return hostCostClass({ paid: market !== 'local', preemptible: market === 'spot' }); };

/** FLEET-HOST-MULTI-BATCH (OP 12-11: one placed batch made a 32-core host «busy» — 1 goal per 20 min with 11 slots free): how many
 *  batches this host runs at once — the fleet-goal profile's CPU baseline, or on a spot the larger RAM room
 *  (SPOT-HAND-FLEET-BODY), bounded by batches_max · an unmeasured host keeps the old one batch · `left` = cap − batches placed there now. */
export function hostBatchRoom(d: ConductorDeps, l: Pick<Ledger, 'batches' | 'lent'>, host: string, body?: PlacementBody): { cap: number; placed: number; left: number; why?: string; detail?: string; all?: readonly string[] } {
  if (d.ports.resourceRoom) {
    const bodies = runningBodies(l, host);
    const { cap, left, why, detail, all } = d.ports.resourceRoom(host, bodies.length, body ?? admissionBody(d, host), bodies);
    return { cap, placed: bodies.length, left, ...(why ? { why } : {}), ...(detail ? { detail } : {}), ...(all ? { all } : {}) };
  }
  // COMPAT(injected-batch-facts) · introduced: 2026-12-22 · remove after node fixtures supply resourceRoom; no live placement uses this path.
  const placed = Object.values(l.batches).filter(b => b.host === host && occupiesBatchSlot(b)).length;
  const p = d.policy.placement;
  let measured: BatchHost | null | undefined;
  try { measured = d.ports.batchHost?.(host); } catch { measured = null; }
  // Available RAM is a lower bound when the guardian has no total. Keep existing CPU room.
  const spotGib = measured && d.ports.preemptible?.(host) ? (measured.totalRamMb ?? measured.freeRamMb) / 1024 : null;
  const cap = fleetBatchCap(measured?.cpus ?? null, p.hostBatchesMax, p.hostCoresPerBatch, spotGib, p.spotGibPerBatch);
  return { cap, placed, left: Math.max(0, cap - placed) };
}
/** A subagent needs measured host facts for its size and a sandbox for its shell. Without them the host keeps its other bodies. */
const takesSubagents = (d: ConductorDeps, host: string): boolean => !d.ports.gateway?.(host) && !!d.ports.batchHost?.(host) && d.ports.sandbox?.(host) !== false;
/** The room of a light capsule (subagent) on this host · null = the body has no measured size there. */
export function lightBatchRoom(d: ConductorDeps, l: Pick<Ledger, 'batches' | 'lent'>, host: string, placed: number): PlacementRoom | null {
  return takesSubagents(d, host) ? d.ports.resourceRoom?.(host, placed, 'subagent', runningBodies(l, host)) ?? null : null;
}
// A route query lists workers for harvest. A placement query admits and ranks only the offered workers.
// Admission is always told which bodies run: from a bare count it charges every one of them again.
function fleetOrder(d: ConductorDeps, l: Pick<Ledger, 'batches' | 'lent'>, offers: PlacementCandidate[], body?: PlacementBody): string[] {
  const candidates = d.ports.resourceRoom ? offers.map(c => ({ ...c, bodies: runningBodies(l, c.host) })) : offers;
  if (body) return d.ports.hosts(d.policy.placement.purpose, { candidates, key: d.runId, body }).filter(h => candidates.some(c => c.host === h));
  const offered = new Set(candidates.map(c => c.host));
  if (!d.ports.resourceRoom) return d.ports.hosts(d.policy.placement.purpose, { candidates, key: d.runId }).filter(h => offered.has(h));
  return (['child-harness', 'codex-mission'] as const).flatMap(body => {
    const group = candidates.filter(c => admissionBody(d, c.host) === body);
    return group.length ? d.ports.hosts(d.policy.placement.purpose, { candidates: group, key: d.runId, body }).filter(h => group.some(c => c.host === h)) : [];
  }).filter(h => offered.has(h));
}

// A ticket admits one capsule, never general placement. Recheck the live route except for the role being proved.
function pendingProof(d: ConductorDeps, l: Ledger): SpotProofRequest | null {
  const req = readJson<SpotProofRequest | null>(proofRequestPath(d.dir), null);
  if (!req || !(Date.parse(req.at) <= +d.now && +d.now < Date.parse(req.expires)) ||
      Object.values(l.batches).some(b => b.proofRequest === req.at || (b.proofRequest && b.state === 'placed')) ||
      (!repairDepth(l, d.policy) && !waitingCells(l, d.policy)) || !d.ports.preemptible?.(req.host) || !d.ports.proofAllowed?.(req.host)) return null;
  return d.ports.hosts(d.policy.placement.purpose).includes(req.host) ? null : req;   // already a hand: nothing left to prove
}

interface LastRead<T> { readonly on: T; readonly at: string }
/** Does a value that cannot be read any more still count? */
const lastReadHolds = (d: ConductorDeps, at: string | undefined): boolean => { const age = +d.now - Date.parse(at ?? ''); return Math.abs(age) <= d.policy.placement.lastReadMaxMin * 60_000; };   // another pass may have written it after this one began
/** Each server's seats behind the stage cap: `free` where it has some, the reason where it has none. A reader that fails loses only this. */
function roomsOf(stage: FleetStageCap): Record<string, string> | string {
  try { return Object.fromEntries((stage.rooms?.() ?? []).map(r => [r.host, `${r.runs} running · ${r.free ? `${r.free} free` : `0 free: ${r.why?.slice(0, 80)}`}`])); }
  catch (error) { return String(error).slice(0, 200); }
}
/** The same rows for the goals that wait for a seat. Unreadable = no limit is named, and the tick goes on. */
function roomRows(d: ConductorDeps, l: Ledger): readonly FleetRoomRow[] {
  try { const read = d.ports.implementationCap?.(+d.now, l); return typeof read === 'object' ? read.rooms?.() ?? [] : []; }
  catch (error) { event(d, { kind: 'room-rows-unread', error: String(error).slice(0, 200) }); return []; }
}
const STAGE_CEILING_FILE = 'stage-ceiling.json';
/** The stage cap of this pass. One that cannot be read is no cap of 0: the ceiling read last still holds, and without one only the room of
 *  each host decides (12-22 06:20–08:00: the reader threw on every tick, so the cap was 0 and nothing at all was launched). */
function stageOf(d: ConductorDeps, l: Ledger): FleetStageCap | undefined {
  const file = join(d.dir, STAGE_CEILING_FILE);
  let read: ReturnType<NonNullable<ConductorPorts['implementationCap']>> | undefined;
  try { read = d.ports.implementationCap?.(+d.now, l); }
  catch (error) { read = { cap: 0, limit: 'unreadable', why: String(error).slice(0, 200) }; }
  const stage: FleetStageCap | undefined = typeof read === 'number' ? { cap: read, limit: 'host-room', why: '' } : read;
  if (!stage || stage.limit !== 'unreadable') {
    // Kept for a pass that cannot read it. A full disk here must not stop this one.
    if (stage?.ceiling !== undefined) try { writeJson(file, { ceiling: stage.ceiling, at: d.now.toISOString() }); }
    catch (error) { event(d, { kind: 'stage-cap-not-kept', error: String(error).slice(0, 200) }); }
    return stage;
  }
  const last = readJson<{ ceiling?: number; at?: string }>(file, {}), kept = lastReadHolds(d, last.at) ? last.ceiling : undefined;
  event(d, { kind: 'stage-cap-unread', why: stage.why, ceiling: kept ?? null });
  return kept === undefined ? undefined : { cap: kept, limit: 'ceiling', why: `ceiling read last ${last.at}` };
}

// ORPHAN-ADOPT-ARCHIVE-ATOMIC. DSP writes supply before its adopted mark. Under the conductor lock,
// wait for both, then publish removal, history and exact-head authority in one ledger rename.
// A restart before rename replays supply. After rename the archive prevents deleting the replacement.
function consumeOrphanSupply(d: ConductorDeps, l: Ledger): void {
  const root = dirname(dirname(d.dir));
  const p = loadOrphanPolicy(undefined, root);
  const marks = readJson<AdoptedMap>(join(root, p.adopted), {});
  if (!marks || !Object.keys(marks).length) return;
  let lines: string[];
  try { lines = readFileSync(join(root, p.ledger), 'utf8').split('\n'); }
  catch { event(d, { kind: 'orphan-supply-unread' }); return; }
  const latest = new Map<string, { pr: number; head: string; at: number }>();
  for (const line of lines) {
    if (!line) continue;
    let row;
    try { row = JSON.parse(line); } catch { continue; } // torn append
    if (row?.kind !== 'adopt' || !row.supply?.receiver) continue;
    const { cell, pr, head } = row.supply;
    if (cell !== row.cell || pr !== row.pr || head !== row.head || cell !== p.cellPrefix + pr ||
        repairPrOf(cell, d.policy) !== pr || typeof head !== 'string' || !/^[a-f0-9]{40}$/.test(head)) continue;
    const at = Date.parse(row.at);
    if (Number.isFinite(at)) latest.set(cell, { pr, head, at });
  }
  const changed: string[] = [];
  for (const [cell, { pr, head, at }] of latest) {
    const heads = marks[String(pr)];
    if (!Array.isArray(heads) || heads.at(-1) !== head.slice(0, 12) || l.orphanArchives?.[cell]?.some(a => a.head === head)) continue;
    const goal = l.goals[cell];
    if (goal && (Date.parse(goal.at) > at || !['done', 'carded', 'failed'].includes(goal.status))) continue;
    // Most of these landed or moved long ago, and each cost one question to GitHub in every round (12-24: 42 of 140). The open list, read
    // before this turn, answers for them. Only what it shows at this head is asked for; what it lacks for now is looked at again next round.
    let listed: ReturnType<ConductorPorts['prView']> | undefined;
    try { listed = d.listedPr?.(pr); } catch { continue; }
    if (listed !== undefined && (!listed || listed.isDraft || listed.head !== head)) continue;
    const view = d.ports.prView?.(pr);
    if (view?.state !== 'OPEN' || view.isDraft || view.isCrossRepository !== false || view.head !== head) continue;
    ((l.orphanArchives ??= {})[cell] ??= []).push({ head, goal: goal ?? null });
    delete l.goals[cell];
    changed.push(cell);
  }
  if (changed.length) {
    saveLedger(d, l);
    event(d, { kind: 'orphan-archived', cells: changed });
  }
}

/** The cut moves unfinished cells to the next board, but a goal kept the board it was written for: it lined up behind every new goal and
 *  its evidence went to a board without its cell (12-24: 260 waiting goals). A goal stands where its cell stands. */
function followBoard(g: GoalRow | undefined, board: string): boolean {
  if (!g || g.version === board || !isBoardVersion(g.version) || !isBoardVersion(board)) return false;
  g.version = board;
  return true;
}

export async function nodeRead(d: ConductorDeps): Promise<Out> {
  const lock = takeLock(d);
  if (!lock.ok) return { outcome: 'busy', holder: lock.holder, ageMin: lock.ageMin };
  // Capture the state before this node can write anything. An unreadable ledger must not
  // be replaced with an empty one, but an old, fresh-looking supply reading must not survive it either.
  const ledgerState = ledgerReadState(d);
  let l: Ledger;
  try { l = readLedger(d); } catch (error) {
    if (!(error instanceof Error) || !error.message.startsWith('Unreadable conductor ledger ')) throw error;
    const at = d.now.toISOString();
    writeJson(join(d.dir, 'candidates.json'), { at, run: d.runId, candidates: [], supply: { at, read: false, unread: 'ledger-unreadable', pickable: null, boards: {}, why: {}, ids: [] } });
    return { outcome: 'error', why: 'ledger-unreadable' };
  }
  const resumedWaits = await resumeAnsweredPersonWaits(d, l);
  if (resumedWaits.length) saveLedger(d, l);
  consumeOrphanSupply(d, l);
  const noPr = retireNoPrGoals(l.goals);
  if (noPr.length) { saveLedger(d, l); event(d, { kind: 'no-pr-goals-closed', goals: noPr }); }
  let again: string[] = [];
  try { again = askRefusedShipsAgain(l, d.ports.comebackInstallAt?.() ?? null, d.ports.hqLaneText?.() ?? null); } catch { /* not read: asked at the next round */ }
  if (again.length) { saveLedger(d, l); event(d, { kind: 'refused-repairs-asked-again', goals: again }); }
  for (const a of d.securityAnswers ?? []) {
    const g = l.goals[a.goal], b = l.batches[a.batch];
    if (!g || !b || g.batch !== a.batch || g.summary !== a.summary || !['verified', 'routed'].includes(g.status) || g.ship || g.securityAsked?.includes(a.commit)) continue;
    const unread = !a.result.ok && a.result.unread && (g.securityUnread = (g.securityUnread ?? 0) + 1) < 3; // not-policy: a server or main that cannot be read is asked three times
    if (!unread) { (g.securityAsked ??= []).push(a.commit); delete g.securityUnread; }
    if (a.result.ok) { g.status = 'ship'; g.ship = { host: b.host, branch: `security/${g.id}-${a.commit.slice(0, 12)}`, tries: 0, securityCommit: a.commit }; g.attempts = Math.max(0, g.attempts - 1); }
    event(d, { kind: 'security-result-asked-again', goal: g.id, commit: a.commit, decision: a.result.ok ? 'ship' : unread ? 'unread' : 'refused', why: a.result.ok ? 'security files match real main' : a.result.why });
    saveLedger(d, l);
  }
  // DSP-KPI-PICKABLE-HONEST (12-17 실측: 노랑 514 칸을 지휘자 골이 막음 · 그중 done·PR 닫힘 17 은 아무도 일하지 않는 칸): a goal
  // holds its cell while it is live · an ended goal (done · failed · carded) releases it only when its PR is known CLOSED unmerged
  // (not in the open snapshot · not known merged) · a merged PR keeps the cell for the judge · facts unread keep it (conservative)
  const holds = goalHolds(l.goals, d);
  const taken = new Set(Object.keys(l.goals).filter(id => holds.why[id] !== null));
  // Capacity follows the free hosts’ batch slots, cut to the hourly land deficit.
  const placedBatches = Object.values(l.batches).filter(occupiesBatchSlot);
  const held = heldHosts(d, l);   // FLEET-INFRA-FAILURE-NO-ATTEMPT: a host held after a host fault has no room
  const hosts = d.ports.hosts(d.policy.placement.purpose).filter(h => !hostIsHeld(held, l, h));
  const draining = new Set(hosts.filter(h => d.ports.drain?.(h) || d.ports.goingAway?.(h)));
  const allCapacity = hosts.map(h => ({ ...hostBatchCapacity(d, h), batches: hostBatchRoom(d, l, h) }));
  const admitted = new Set(fleetOrder(d, l, allCapacity.filter(h => h.batches.left > 0 && !draining.has(h.host))
    .map(h => ({ host: h.host, free: h.slots, inflight: h.batches.placed }))));
  const excludedWhy = (row: typeof allCapacity[number]) => row.batches.left <= 0 ? 'busy'
    : draining.has(row.host) ? 'draining'
    : admitted.has(row.host) ? null : 'placement refused';
  const hostCapacity = allCapacity.filter(row => excludedWhy(row) === null);
  const full = allCapacity.filter(row => row.batches.left <= 0 || draining.has(row.host)).map(row => row.host);
  const hostRows = [...allCapacity.map(row => { const why = excludedWhy(row); return why ? { ...row, excluded: why } : row; }),
    ...d.ports.hosts(d.policy.placement.purpose).filter(h => hostIsHeld(held, l, h)).map(host => ({ ...hostBatchCapacity(d, host), excluded: 'held' }))];
  const freeHosts = hostCapacity.filter(row => row.slots > 0).length;
  const waiting = Object.values(l.goals).filter(g => ['routed', 'written', 'verified'].includes(g.status));
  // FLEET-ROOM-EXCLUDE-STUCK (12-21 10:4xZ: room = 67 free slots − 106 waiting = 0 while 10 spots idled — 55 main-red over the
  // open-repair cap · 36 repairs with no native door · 15 behind shared files): a verified goal the last place tick left behind
  // while a host still had room is not waiting for room, so it does not take one
  const stuck = stuckGoals(d);
  const queued = waiting.filter(g => !(g.status === 'verified' && stuck.has(g.id))).length;
  let tp: { lands: number | null; target: number | null };
  try { tp = d.ports.throughput(); } catch { tp = { lands: null, target: null }; }
  const cap = goalsWanted({ hostSlots: hostCapacity.map(h => h.slots), queued, landsLastHour: tp.lands, landTarget: tp.target }, d.policy);
  // FLEET-YIELD-MIX: new board cells on top of the room while repairs fill the queue · FLEET-YIELD-CAPACITY: why the room is what it
  // is ⊕ one capacity ask on the spot path when no hand host is free under the land target
  const queuedFeatures = waiting.filter(g => !isRepairKind(g.kind, d.policy) && !(g.status === 'verified' && stuck.has(g.id))).length;
  const needsProofCell = !waiting.some(g => !g.askRunId && !repairKey(g, d.policy)) && pendingProof(d, l);
  const fWant = Math.max(needsProofCell ? 1 : 0, featureWant({ hostSlots: allCapacity.map(h => h.slots), queuedFeatures }, d.policy));
  const why = roomWhy({ hosts, busy: placedBatches.map(b => ({ host: b.host, batch: b.id, at: b.at })), queued, room: cap.room, full }, d.policy, d.now);
  let ask: { extra: number; why: string; until: string; written: boolean } | null = null;
  const mine = capacityAskOf({ deficit: cap.deficit, freeHosts, waiting: queued, hostSlots: allCapacity.map(h => h.slots) }, d.policy, d.now);
  if (mine && d.ports.capacityAskWrite) {
    let existing: { extra: number } | null = null;
    try { existing = d.ports.capacityAskRead?.() ?? null; } catch { existing = null; }
    const next = mergeCapacityAsk(existing, mine);
    let written = false;
    if (next) { try { written = d.ports.capacityAskWrite(next); } catch { written = false; } }
    ask = { ...mine, written };
    event(d, { kind: 'capacity-ask', extra: mine.extra, written, kept: next ? null : existing?.extra ?? null, why: mine.why });
  }
  const unreadable: string[] = [];
  const errors: Record<string, string> = {};
  let versions: string[];
  try { const b = d.ports.boards(d.policy.board.lookahead); if (Array.isArray(b)) versions = b; else { versions = []; errors.boards = b.error.slice(0, 300); } }
  catch (e) { versions = []; errors.boards = String(e).slice(0, 300); }
  const perBoard: Candidate[][] = [];
  const counts: Record<string, number> = {};
  const perBoardFeat: Candidate[][] = [];
  const perBoardNamed: Candidate[][] = [];
  let backfill = 0;
  let contractless = 0;
  const needsContractIds: string[] = [];
  const waitingOtherThanContract: string[] = [];
  const queueContract = (item: BoardItem, id: string) => {
    if (item.contract) return;
    if (!isCodeCell(item as Parameters<typeof isCodeCell>[0])) {
      if (!waitingOtherThanContract.includes(id)) waitingOtherThanContract.push(id);
    } else if (item.status === 'yellow' && !needsContractIds.includes(id)) needsContractIds.push(id);
  };
  // FLEET-CONDUCTOR-SPOT-GOAL-CONTRACT (terra r1): the boards are read also when a ledger goal still waits for its cell's contract
  // (a routed goal · a retry card · a verified goal written without one) — a full queue must not keep them contractless
  const needsContract = contractPending(d, l).length > 0;
  // FLEET-SKIP-CLAIMED-CELLS: a goal still waiting for its batch is checked against its cell's claim / open PRs every tick
  const busyFacts = cellBusyFacts(d);
  let dedup: { mainLog: string; openPrCells: ReadonlySet<string> } | null | undefined, dedupWhy = 'main log or open PRs unreadable';
  try {
    const got = d.ports.boardDedup?.();
    if (got && 'unread' in got) { dedup = null; dedupWhy += `: ${got.unread}`; } else dedup = got;
  } catch (e) { dedup = null; dedupWhy += `: ${String(e).slice(0, 200)}`; }
  // How many reads in a row failed: the watch says it from the second one on.
  const dedupUnread = dedup === null
    ? { why: dedupWhy, reads: (readJson<{ dedupUnread?: { reads?: number } }>(join(d.dir, 'candidates.json'), {}).dedupUnread?.reads ?? 0) + 1 } : null;
  const recheck = !!busyFacts && waiting.some(g => busyCheckable(g, d));
  const firstReasons: Record<string, string> = {};
  const busySkipped: Record<string, string> = {};
  const busyDropped: Record<string, string> = {};
  const evidencePrs: Record<string, number[]> = {};
  // SUPPLY-KPI-PICKABLE-PER-IDLE: the boards are read EVERY tick — the supply reading (what this node would pick and why not) is written
  // even when there is no room (room 0 was exactly when the supply went unmeasured) · picking still runs only when wanted
  // BOARD-FIRST: a named cell comes in while other goals fill the room; the place node keeps it to its share. Its waiting goals count.
  const first = d.policy.board.first;
  const namedWant = first?.cells.length ? Math.max(0, d.policy.board.goalsPerTickMax - waiting.filter(g => namedFirst(g.id, first)).length) : 0;
  const work = cap.want > 0 || fWant > 0 || namedWant > 0 || needsContract || recheck;
  const supplyWhy: Record<string, number> = {}; const supplyBoards: Record<string, number> = {}; const supplyIds: string[] = [];
  const depth = { placeable: 0, main: 0, reserve: 0, must: 0, basics: 0, features: 0 };
  const supplySeen = new Set<string>(); let supplyRead = versions.length > 0;
  // The supply's taken set is trustworthy only when the ledger has a goals object.
  // A first tick, a lost ledger, or a ledger without goals is unmeasured; placement otherwise follows its existing path.
  if (ledgerState !== 'ok') supplyRead = false;
  // ROSTER-SUPPLY-FOLLOW-RANK: every board first (the roster lift and the predecessor gate read statuses across them), then the pick
  const rp = d.policy.board.roster;
  const reads: { v: string; items: BoardRead }[] = [], followed: string[] = [];
  const roster = { rank: undefined as ReadonlyMap<string, number> | undefined, own: undefined as ReadonlyMap<string, number> | undefined, liftedFor: new Map<string, string>() as ReadonlyMap<string, string>,
    statusById: new Map<string, string>(), cross: undefined as ReadonlyMap<string, string> | undefined, predBlocked: {} as Record<string, string[]>, revived: [] as string[], stuckSeen: false, onBoard: new Map<string, BoardItem>(), contractless: new Set<string>() };
  // ROSTER-SUPPLY-FOLLOW-RANK (terra r1): with a roster section the boards are read every tick — a slot-0 tick still names the
  // roster-blocked cells and drops waiting goals whose predecessors are open
  {
    for (const v of versions) {
      let items: BoardRead;
      try { items = await d.ports.boardList(v); } catch (e) { items = { error: e instanceof Error ? e.message : String(e) }; }
      reads.push({ v, items });
      if (Array.isArray(items)) for (const x of items) { if (!roster.onBoard.has(x.id)) { roster.onBoard.set(x.id, x); roster.statusById.set(x.id, x.status ?? ''); if (followBoard(l.goals[x.id], v)) followed.push(x.id); } }
    }
    if (missingFirst(first, [...roster.onBoard.keys()]).length) {
      try {
        const next = d.ports.nextBoards?.(d.policy.board.lookahead);
        if (!next || !Array.isArray(next)) errors.nextBoards = next?.error ?? 'release line unreadable';
        else for (const v of next.slice(0, d.policy.board.lookahead)) {
          if (versions.includes(v)) continue;
          let items: BoardRead;
          try { items = await d.ports.boardList(v); } catch (e) { items = { error: String(e) }; }
          if (Array.isArray(items)) items = items.filter(x => namedFirst(x.id, first));
          reads.push({ v, items }); versions.push(v);
          if (Array.isArray(items)) for (const x of items) if (!roster.onBoard.has(x.id)) {
            roster.onBoard.set(x.id, x); roster.statusById.set(x.id, x.status ?? '');
            if (followBoard(l.goals[x.id], v)) followed.push(x.id);
          }
        }
      } catch (e) { errors.nextBoards = String(e).slice(0, 300); }
    }
    if (followed.length) { saveLedger(d, l); event(d, { kind: 'goals-follow-board', n: followed.length, goals: followed.slice(0, 50) }); }
    settlePrereqs(d, l, reads, taken);
    if (rp) {
      let ids: readonly string[] | undefined;
      try { ids = rp.follow && versions[0] ? d.ports.roster?.(versions[0]) : undefined; } catch { ids = undefined; }
      if (rp.follow && !ids?.length) errors.roster = versions[0] ? `no roster for working version ${versions[0]}` : 'working version unavailable';
      if (rp.follow && !ids?.length) event(d, { kind: 'roster-unavailable', version: versions[0] ?? null, why: 'roster missing or unreadable for working board' });
      try { roster.cross = d.ports.crossStatus?.(); } catch { roster.cross = undefined; }
      if (ids?.length) {
        const own = new Map<string, number>(); ids.forEach((id, i) => { if (!own.has(id)) own.set(id, i); });
        roster.own = own;
        const lifted = liftRosterRank(own, [...roster.onBoard.values()].map(x => ({ id: x.id, status: x.status ?? '', predecessors: x.predecessors ?? [] })), roster.cross);
        roster.rank = lifted.rank; roster.liftedFor = lifted.liftedFor;
      }
    }
    // SIX-WAY-TRIAGE: a cell a stopped goal waits for is taken although its own priority is below what the fleet takes.
    // ROSTER-RANK-IS-READ (DIRECTOR 12-24): so is a cell with a place on OP's roster, and a predecessor lifted for one. 106 of the 735 cells to
    // build on the CEO's list of 1,000 had P2 or no priority, and none of them was ever offered. The priority on the board stays as it is.
    const waited = new Set(Object.values(l.prereqs ?? {}).flatMap(row => row.names)), lowest = d.policy.board.priorities.at(-1);
    const asLowest = (x: BoardItem): BoardItem => (waited.has(x.id) || roster.rank?.has(x.id)) && lowest && !d.policy.board.priorities.includes(x.priority ?? '') ? { ...x, priority: lowest } : x;
    for (const r of reads) if (Array.isArray(r.items)) r.items = r.items.map(asLowest);
    for (const [id, x] of roster.onBoard) roster.onBoard.set(id, asLowest(x));
  }
  const longWaiters = waitedLong(d.dir, +d.now);
  const rank = new Map(roster.rank);
  for (const id of longWaiters) rank.set(id, -1);
  // SIX-WAY-TRIAGE: a goal that stopped half way waits for these, and the pieces of a split goal are among them: they go first.
  for (const row of Object.values(l.prereqs ?? {})) for (const n of row.names) rank.set(n, -1);
  const before = readJson<{ unowned?: Record<string, string> }>(join(d.dir, 'candidates.json'), {}).unowned;
  const unowned: Record<string, string> = {};
  // PREDECESSOR-ON-MAIN-IS-MET: a cell stays yellow for hours after it landed, until its scene is judged. What follows it needs the code, and
  // that is on main. An unreadable main log answers nothing: the board alone decides, as before.
  let onMain: readonly string[] | null | undefined; const landedCells = new Map<string, boolean>();
  const landed = (id: string): boolean => {
    if (onMain === undefined) try { onMain = d.ports.mainSubjectsRead?.(PREDECESSOR_SCAN) ?? null; } catch { onMain = null; }
    if (!landedCells.has(id)) landedCells.set(id, !!onMain && landedPrOf(onMain, id) !== null);
    return landedCells.get(id)!;
  };
  const predOpen = (x: BoardItem): string[] => openPredecessors({ id: x.id, predecessors: x.predecessors ?? [] }, roster.statusById, roster.cross).filter(id => !landed(id));
  // A new install reopens the row of a closed cell, with its history. A cell whose hold already ended
  // (its PR closed unmerged) is not one of these: it is a candidate again in this same tick, without a new install.
  const comebackPolicy = loadComebackPolicy();
  let installedAt: string | null = null;
  try { installedAt = d.ports.comebackInstallAt?.() ?? null; } catch { /* unmeasured */ }
  const returned: Record<string, string> = {}, heldComeback: Record<string, string> = {};
  const comebackEnds = new Set<string>();   // a person's answer, money, a secret, an open or landed PR: the route node leaves these alone too
  let comebackChanged = false;
  // Follow-up records come back after the release line's own cells: on 12-24 they were 58 of the first 60.
  const followUp = (g: GoalRow): number => (d.policy.board.followUpPrefixes ?? []).some(p => g.id.startsWith(p)) ? 1 : 0;
  const closed = Object.values(l.goals).filter(g => ['carded', 'failed', 'done'].includes(g.status) && holds.why[g.id] !== null && roster.onBoard.has(g.id))
    .sort((a, b) => followUp(a) - followUp(b) || (a.priority === 'P0' ? 0 : 1) - (b.priority === 'P0' ? 0 : 1) || (roster.rank?.get(a.id) ?? Infinity) - (roster.rank?.get(b.id) ?? Infinity) || a.id.localeCompare(b.id));
  // One pass over the batches: the ledger keeps thousands of them.
  const failedOf = new Map<string, { o: NonNullable<Ledger['batches'][string]['outcomes']>[number]; at: string }[]>(closed.map(g => [g.id, []]));
  for (const b of closed.length ? Object.values(l.batches) : []) for (const o of b.outcomes ?? []) {
    if (!['pr', 'closed-with-evidence', 'verified-elsewhere', 'handed-over'].includes(o.class)) failedOf.get(o.goal)?.push({ o, at: b.finishedAt ?? b.at });
  }
  // A repair whose failure record is closed has nothing to repair. A new install brought it back, a brain wrote its goal again and it was
  // closed before it started (12-24: 380 of 574 returns, 89 cells three times or more). It returns once the failure is reported again.
  const records = goalFactReader(d.ports, row => event(d, row));
  for (const g of closed) {
    const x = roster.onBoard.get(g.id)!;
    if (!d.policy.board.statuses.includes(x.status ?? '') || !busyCheckable(g, d)) continue;
    const outcomes = failedOf.get(g.id)!.sort((a, b) => a.at.localeCompare(b.at));
    // An outcome without a real name never hides the name the goal carries, or the one its last words give today.
    const latest = outcomes.at(-1), latestCause = latest?.o.cause ?? 'unnamed', cause = causeNamed(latestCause) ?? causeNamed(g.cls) ?? (g.summary ? causeNamed(goalFailureClass(d, l, g, false).cls) : null) ?? latestCause;
    const closedAt = latest?.at ?? g.progressAt ?? g.at;
    const times = outcomes.filter(r => (r.o.cause ?? 'unnamed') === latestCause).length || 1;
    const doctor = (g.doctored ?? []).filter(r => r.cause === cause || r.cause === latestCause).at(-1);
    const dedupReason = dedup ? cellDedupReason(x, dedup) : null;
    let decision = comebackPolicy ? closedComeback({ closedAt, installedAt, cause, occurrences: times, doctoredAt: doctor?.at, lastComebackInstall: g.comebackInstall,
      landed: dedup ? !!dedupReason && !dedup.openPrCells.has(g.id) : null, openPr: dedup ? dedup.openPrCells.has(g.id) : null, causes: comebackPolicy.causes }) : { way: 'hold' as const, reason: 'policy-unreadable' };
    if (g.pr && holds.why[g.id] !== null) decision = { way: 'hold', reason: holds.why[g.id] ?? 'pr-unconfirmed', ends: true };
    if (d.policy.board.skip.some(s => g.id.includes(s))) decision = { way: 'hold', reason: 'skip-list', ends: true };
    if (predOpen(x).length || l.prereqs?.[g.id]?.unregistered?.length || (busyFacts && busyBoardCells([x], busyFacts, d, g.version).has(g.id))) decision = { ...decision, way: 'hold', reason: 'board-busy-or-predecessor' };
    if (!decision.ends && records.closed(g.id)) decision = { way: 'hold', reason: 'record-closed', ends: true };
    if (decision.way !== 'hold' && Object.keys(returned).length >= (comebackPolicy?.max ?? 0)) decision = { way: 'hold', reason: 'tick-limit' };
    if (decision.way === 'split' && (!g.goal || !splitsWhenSpent(d, l, g, 'child-needs-decompose'))) decision = { way: 'hold', reason: 'split-unavailable' };
    if (decision.way === 'retry' || decision.way === 'reauthor') {
      const kept = dropGoalText(d, g, true);
      if (!kept) { decision = { way: 'hold', reason: 'reauthor-spent' }; g.why = `${cause} · re-authorings spent (autopsy.reauthor_max)`; comebackChanged = true; }
      else event(d, { kind: 'recarded', cell: g.id, from: g.cls ?? null, cls: cause, contract: kept.contract, reauthors: g.reauthors });
    }
    if (decision.ends) comebackEnds.add(g.id);
    if (decision.way === 'hold') { heldComeback[g.id] = `${cause}:${decision.reason}`; continue; }
    if (decision.way !== 'split') { reopenRepair(d, g, 'closed-comeback', ''); g.attempts = 0; }
    g.comebackInstall = installedAt!; g.pr = null;
    returned[g.id] = `${cause}:${decision.way}`;
  }
  if (Object.keys(returned).length || comebackChanged) saveLedger(d, l);
  if (closed.length || supplyRead) {   // an empty round of a board that was read says who left
    const counts = (rows: Record<string, string>) => Object.values(rows).reduce((a, reason) => { a[reason] = (a[reason] ?? 0) + 1; return a; }, {} as Record<string, number>);
    changedRows(d, 'closed-comeback', heldComeback, (held, gone) => event(d, { kind: 'closed-comeback', returned, held, ...(gone.length ? { gone } : {}), returnedCounts: counts(returned), heldCounts: counts(heldComeback), installedAt }), Object.keys(returned).length > 0);
  }
  // ROSTER-SUPPLY-FOLLOW-RANK (terra r1): «top N» is the ORIGINAL roster place (a lifted predecessor counts at its dependent's place) —
  // lifting predecessors in never pushes an originally top-N cell out of the report / revive window
  const topOf = (id: string): number => Math.min(roster.own?.get(id) ?? Number.POSITIVE_INFINITY, roster.own?.get(roster.liftedFor.get(id) ?? '') ?? Number.POSITIVE_INFINITY);
  // (terra r1) a goal already routed / written / verified whose cell's predecessor is still open goes back to the board (never written
  // or placed before its predecessor lands) — the same drop as a busy cell
  const predDropped: Record<string, string[]> = {};
  // OP 결정(#48242 must1): a waiting goal whose cell is on no board this tick could read (a board unreadable) is HELD — never
  // dropped or judged blind · one `board-unreadable-hold` row names them
  const unreadableBoards = reads.filter(r => !Array.isArray(r.items) || boardError(r.items) !== null).map(r => r.v);
  const unreadableHold: string[] = [];
  const measured = readAgain(Object.values(l.goals), reads);
  for (const g of measured) endAsked(d, g, 'failed', `nothing left to measure: ${g.terms!.measures!.why}`, null);
  if (measured.length || Object.values(l.goals).some(g => g.status === 'verified' && g.terms?.measures)) saveLedger(d, l);
  if (d.ports.fleetLead) await supervise(d, l, roster.onBoard, d.ports.fleetLead);
  if (rp?.predecessorGate) for (const g of Object.values(l.goals)) {
    if (!['routed', 'written', 'verified'].includes(g.status) || g.askRunId) continue;
    const x = roster.onBoard.get(g.id);
    if (!x) { if (unreadableBoards.length) unreadableHold.push(g.id); continue; }
    const open = predOpen(x);
    if (open.length) { delete l.goals[g.id]; taken.delete(g.id); predDropped[g.id] = open; }
  }
  if (Object.keys(predDropped).length) { saveLedger(d, l); event(d, { kind: 'predecessor-drop', dropped: predDropped }); }
  // MAIN-LOG-FITS: an unread main log only keeps NEW cells back for this run. A goal already queued passed that check, and the place node
  // asks again for each one (merged on main, open PR, claim). On 12-23 this hold stopped all 281 queued goals for over an hour.
  if (dedupUnread) event(d, { kind: 'main-log-unread', ...dedupUnread });
  if (unreadableHold.length) event(d, { kind: 'board-unreadable-hold', boards: unreadableBoards, held: unreadableHold.slice(0, 200), n: unreadableHold.length });
  // (terra r3 · OP) the held goals are not written or placed this run either — the write and place nodes read this file (same run id)
  writeJson(join(d.dir, UNREADABLE_HOLD_FILE), { run: d.runId, at: d.now.toISOString(), held: unreadableHold });
  {
    for (const { v, items } of reads) {   // every board is read: a P0 on a future board comes before a P1 on the working board
      const err = boardError(items);
      if (err !== null || !Array.isArray(items)) { unreadable.push(v); errors[v] = (err ?? 'no items').slice(0, 300); perBoard.push([]); perBoardFeat.push([]); supplyRead = false; continue; }
      const busy = busyFacts ? busyBoardCells(items, busyFacts, d, v) : new Map<string, string>();
      if (dedup === null) { supplyRead = false; errors.dedup = dedupWhy; }
      for (const x of items) {
        if (!busyCheckable({ id: x.id, kind: kindOf(x.id, d.policy) }, d)) continue;
        const why = dedup === null ? 'dedup facts unreadable' : dedup ? cellDedupReason(x, dedup) : x.writer ? 'writer' : null;
        if (why) busy.set(x.id, why);
      }
      for (const x of items) if (namedFirst(x.id, first)) {
        const reason = ineligibleWhy(x, d.policy, d.now.getTime()) ?? busy.get(x.id) ?? boardCellWhy(x, taken, d.policy, d.now.getTime());
        if (reason) firstReasons[x.id] = reason;
      }
      if (work || rp) {
        backfill += backfillContracts(l, items, d.policy);
        if (busyFacts) for (const x of items) { const prs = evidencePrNumbers(x.evidence); if (prs.length) evidencePrs[x.id] = prs; }
        for (const [id, why] of busy) {
          const g = l.goals[id];
          if (why !== 'dedup facts unreadable' && g && g.version === v && busyCheckable(g, d) && ['routed', 'written', 'verified'].includes(g.status)) {
            delete l.goals[id]; taken.delete(id); busyDropped[id] = why;   // not placed: the cell is someone's · back to the board when free
            continue;
          }
          const x = items.find(i => i.id === id);
          if (x && boardCandidateEligible(x, taken, d.policy, d.now.getTime())) busySkipped[id] = why;
        }
        // ROSTER-SUPPLY-FOLLOW-RANK revive: a top ranked cell whose goal was carded / failed without a PR, still yellow, free and
        // with its predecessors met, goes back to the board once after revive_after_h (12-18 03:24 the demo cells were goaled
        // before their predecessors landed, carded, and stayed «taken» for good)
        if (rp && roster.rank) for (const x of items) {
          const g = l.goals[x.id];
          if (topOf(x.id) >= rp.reviveTop || !g || !['carded', 'failed'].includes(g.status) || g.pr || comebackEnds.has(x.id)) continue;
          if (!d.policy.board.statuses.includes(x.status ?? '')) continue;
          // (terra r1) the clock is the first tick that SAW the goal stuck (carded / failed), never its creation time
          const prev = l.rosterRevives?.[x.id];
          if (!prev?.seenStuck) { l.rosterRevives = { ...(l.rosterRevives ?? {}), [x.id]: { n: prev?.n ?? 0, ...(prev?.at ? { at: prev.at } : {}), seenStuck: d.now.toISOString() } }; roster.stuckSeen = true; continue; }
          if (busy.has(x.id) || predOpen(x).length || l.prereqs?.[x.id]?.unregistered?.length) continue;
          if (prev.n >= rp.reviveMax || minutesSince(d.now, prev.seenStuck) < rp.reviveAfterH * 60) continue;
          delete l.goals[x.id]; taken.delete(x.id);
          l.rosterRevives = { ...(l.rosterRevives ?? {}), [x.id]: { n: prev.n + 1, at: d.now.toISOString() } };
          roster.revived.push(`${x.id}:${g.status}:${(g.why ?? '').slice(0, 60)}`);
        }
      }
      // the supply reading: the read node's own admission (boardCellWhy) ⊕ its busy check · one count per cell id across boards
      // DSP-KPI-PICKABLE-HONEST: only live, in-progress goals count as `taken:<status>` in supply.why; non-live holds keep their own reason.
      const liveGoals: Record<string, GoalRow> = {};
      for (const [id, g] of Object.entries(l.goals)) if (taken.has(id) && HOLDING_GOAL.has(g.status)) liveGoals[id] = g;
      let onBoard = 0;
      for (const x of items) {
        if (supplySeen.has(x.id)) continue;
        supplySeen.add(x.id);
        const cell = x as BoardItem & { reserve?: boolean; must?: unknown; kind?: string; nature?: { basics?: boolean } };
        if (v === versions[0] && x.status === 'yellow') {
          if (cell.reserve) depth.reserve++;
          else { depth.main++; if (cell.must) depth.must++; }
          if (cell.nature?.basics ?? (x.source === 'basics' || (cell.kind !== 'screen' && kindOf(x.id,d.policy) !== d.policy.board.defaultKind))) depth.basics++;
          else depth.features++;
        }
        const blocked = busy.has(x.id) ? 'busy' : rp?.predecessorGate && predOpen(x).length ? 'predecessor' : null;
        if (v === versions[0] && !blocked && !boardCellWhy(x,taken,d.policy,d.now.getTime()) && cellContractOf(x)) depth.placeable++;
        const whyBoard = boardCellWhy(x, liveGoals, d.policy, d.now.getTime());
        const w = whyBoard && (whyBoard === 'priority' || whyBoard === 'status' || whyBoard === 'evidence' || whyBoard.startsWith('taken:'))
          ? whyBoard
          : (taken.has(x.id) ? holds.why[x.id] : null) ?? whyBoard ?? blocked;
        if (w) { supplyWhy[w] = (supplyWhy[w] ?? 0) + 1; continue; }
        if (!x.claim && !x.writer?.seat) unowned[x.id] = before?.[x.id] ?? d.now.toISOString();
        onBoard++; if (supplyIds.length < SUPPLY_IDS_MAX) supplyIds.push(`${x.id}@${v}`);
      }
      supplyBoards[v] = onBoard;
      if (!work && !rp) { perBoard.push([]); perBoardFeat.push([]); continue; }
      const free = busy.size ? items.filter(x => !busy.has(x.id)) : items;
      const admitted = admitBoardCells(free, taken, d.policy, d.now.getTime());
      contractless += admitted.contractless;
      for (const id of admitted.needsContract) roster.contractless.add(id);
      for (const id of admitted.needsContract) {
        const item = items.find(x => x.id === id);
        if (item) queueContract(item, `${id}@${v}`);
      }
      const excludedContract = [
        ...[...busy].flatMap(([id, reason]) => {
          const item = items.find(x => x.id === id);
          return item && !cellContractOf(item) && !inheritedContract({ id, kind: kindOf(id, d.policy) }, d.policy)
            ? [{ id: `${id}@${v}`, reason: `busy: ${reason}`, item }] : [];
        }),
        ...admitted.excludedContractCandidates.flatMap(x => {
          const item = items.find(i => i.id === x.id);
          return item ? [{ id: `${x.id}@${v}`, reason: x.reason, item }] : [];
        }),
      ];
      if (excludedContract.length) event(d, { kind: 'excluded-contract-candidates', cells: excludedContract.slice(0, 200).map(({ id, reason }) => ({ id, reason })), n: excludedContract.length });
      for (const x of excludedContract) {
        if (autoReleaseExcluded(x.reason, x.item) || !isCodeCell(x.item as Parameters<typeof isCodeCell>[0])) queueContract(x.item, x.id);
      }
      // ROSTER-SUPPLY-FOLLOW-RANK predecessor gate: a cell whose predecessor is still open is not goaled (it would build on code that
      // is not there yet — the 12-18 demo capsules) · its open predecessors are lifted ahead of it instead
      const ready = rp?.predecessorGate ? admitted.eligible.filter(x => { const open = predOpen(x); if (open.length) roster.predBlocked[x.id] = open; return !open.length; }) : admitted.eligible;
      for (const x of ready) if (namedFirst(x.id, d.policy.board.first)) rank.set(x.id, NAMED_FIRST);
      const picked = pickCandidates(v, ready, taken, d.policy, cap.want, d.now.getTime(), rank);
      const feats = pickCandidates(v, ready.filter(x => !isRepairKind(kindOf(x.id, d.policy), d.policy)), taken, d.policy, fWant, d.now.getTime(), rank);
      counts[v] = picked.length;
      perBoard.push(picked); perBoardFeat.push(feats);
      if (namedWant) perBoardNamed.push(pickCandidates(v, ready.filter(x => namedFirst(x.id, first)), taken, d.policy, namedWant, d.now.getTime(), rank));
    }
  }
  // a verified goal written before the contract rode the goal text goes back to the write node (this tick) — never launched as is:
  // with its cell's contract it is rewritten launchable · without one the verify node refuses it (one goal-rejected row)
  const rewrite = contractPending(d, l).filter(g => g.status === 'verified');
  for (const g of rewrite) {
    if (g.askRunId) {
      // a harness ask brings its own goal text (no cell to take a contract from) — refused here, before a slot and a launch (terra r2)
      g.status = 'failed'; g.progressAt = d.now.toISOString(); g.why = 'ask goal has no complete ## CONTRACT — the launch lint refuses it · add the contract to the goal and ask again';
      try { appendRunLedgerEntry({ runId: g.askRunId, event: 'fleet-refused', data: { substrate: 'fleet', host: null, reason: g.why, next: 'add the contract and retry' } }, runLedgerDir(dirname(dirname(d.dir)))); }
      catch { /* the run ledger is the ask's observation — the refusal stands in the conductor ledger and its event */ }
      event(d, { kind: 'ask-refused', id: g.id, why: g.why });
      continue;
    }
    // REAUTHOR-INHERITS-GOAL-CONTRACT (terra r3): this rewrite is a re-authoring too — counted, and spent = a card (never once more)
    if (!dropGoalText(d, g, true)) { g.status = 'card'; g.why = 'rewrite of a contractless goal · re-authorings spent (autopsy.reauthor_max)'; continue; }
    g.status = 'routed'; g.why = 'rewritten: the goal text had no ## CONTRACT';
  }
  // the cells' evidence PR numbers (`pr:N`) — the place node re-checks them right before a launch (a PR opened since this read)
  if (busyFacts) writeJson(join(d.dir, CELL_EVIDENCE_FILE), { at: d.now.toISOString(), run: d.runId, prs: evidencePrs });
  if (busyFacts || Object.keys(busyDropped).length) {
    // the skip row: which cells were not placed and why (claim seat · until · open PR numbers)
    changedRows(d, 'cell-busy-skip', busySkipped, (skipped, gone) => event(d, { kind: 'cell-busy-skip', skipped, ...(gone.length ? { gone } : {}), dropped: busyDropped }), Object.keys(busyDropped).length > 0);
    if (Object.keys(busyDropped).length) saveLedger(d, l);
  }
  if (backfill || rewrite.length) {
    saveLedger(d, l);
    event(d, { kind: 'contract-backfill', goals: backfill, ...(rewrite.length ? { rewritten: rewrite.map(g => g.id) } : {}) });
  }
  if (roster.revived.length || roster.stuckSeen) saveLedger(d, l);
  if (roster.revived.length) event(d, { kind: 'roster-revive', cells: roster.revived });
  const general = mergeBoards(perBoard, d.policy, cap.want, rank);
  const featIn = general.filter(c => !isRepairKind(c.kind, d.policy)).length;
  const extraFeat = mergeBoards(perBoardFeat, d.policy, fWant, rank).filter(c => !general.some(x => x.id === c.id)).slice(0, Math.max(0, fWant - featIn));
  // The place ahead of the roster is for this read only: the goal keeps the cell's own place, so nothing stays in front when the order ends.
  const base = [...general, ...extraFeat];
  const named = mergeBoards(perBoardNamed, d.policy, namedWant, rank).filter(c => !base.some(x => x.id === c.id));
  const candidates = [...named, ...base].slice(0, d.policy.board.goalsPerTickMax)
    .map(c => c.rosterRank === NAMED_FIRST ? { ...c, rosterRank: longWaiters.has(c.id) ? -1 : roster.rank?.get(c.id) } : c);
  const rosterBlocked = rp && roster.rank ? rosterBlockedRows(d, l, roster, candidates, busySkipped, predOpen, topOf, holds.why, holds.open) : [];
  if (rosterBlocked.length) event(d, { kind: 'roster-blocked', to: 'BRD', cells: rosterBlocked });
  const from: Record<string, number> = {};
  for (const c of candidates) from[c.version] = (from[c.version] ?? 0) + 1;
  const notReady: Record<string, string> = {};
  for (const id of new Set([...(first?.cells ?? []).filter(x => !x.endsWith('*')), ...[...roster.onBoard.keys()].filter(id => namedFirst(id, first))])) {
    if (candidates.some(c => c.id === id)) continue;
    notReady[id] = firstReasons[id] ?? (roster.predBlocked[id]?.length ? `predecessor: ${roster.predBlocked[id]!.join(', ')}` : roster.onBoard.has(id) ? 'not-selected' : unreadable.length || errors.boards || errors.nextBoards ? 'unread' : 'off-board');
  }
  const skipped = { [CONTRACTLESS_CELL_REASON]: contractless, ...(Object.keys(busySkipped).length ? { [CELL_BUSY_REASON]: Object.keys(busySkipped).length } : {}) };
  writeJson(join(d.dir, 'candidates.json'), { unowned, notReady, run: d.runId, comebackHeld: [...comebackEnds], at: d.now.toISOString(), boards: versions, ...(dedupUnread ? { dedupUnread } : {}), ...(rosterBlocked.length ? { rosterBlocked } : {}), capacity: { ...cap, hosts: hostRows, freeHosts, queued, queuedFeatures, featureWant: fWant, ...tp, why, ask }, eligible: counts, skipped, [NEEDS_CONTRACT_REASON]: needsContractIds, 'waiting-other-than-contract': { count: waitingOtherThanContract.length, cells: waitingOtherThanContract }, from, candidates, unreadable, errors,
    // SUPPLY-KPI-PICKABLE-PER-IDLE: BRD's control KPI reads THIS (kit/supply-pickable live) — never a second copy of the predicate
    supply: { depth, at: d.now.toISOString(), read: supplyRead, ...(ledgerState === 'corrupt' ? { unread: 'ledger-unreadable' } : ledgerState === 'absent' ? { unread: 'ledger-absent' } : {}), pickable: supplyRead ? Object.values(supplyBoards).reduce((a, n) => a + n, 0) : null, boards: supplyBoards, why: supplyWhy, ids: supplyIds },
    // DSP-KPI-PICKABLE-HONEST: why each ledger goal still holds its cell (counts) ⊕ the cells an ended goal released this tick
    taken: holds.counts, released: holds.released, ...(holds.confirmed.length ? { confirmed: holds.confirmed } : {}) });
  if (first?.cells.length) event(d, { kind: 'board-first', share: first.share, notReady });
  // GOAL-CONTRACT-AT-REGISTRATION: one row naming the cells skipped for a missing contract (BRD's supply queue · `contract-intake`)
  if (needsContractIds.length) event(d, { kind: NEEDS_CONTRACT_REASON, cells: needsContractIds.slice(0, 200), n: needsContractIds.length });
  event(d, { kind: 'read', boards: versions, want: cap.want, room: cap.room, deficit: cap.deficit, lands: tp.lands, featureWant: fWant, ...(namedWant ? { named: named.length } : {}), stuck: waiting.length - queued, why, from, skipped });
  if (unreadable.length || errors.boards) event(d, { kind: 'board-unreadable', versions: unreadable, errors });
  if (candidates.length) return { outcome: 'candidates', candidates: candidates.map(c => `${c.id}@${c.version}`) };
  return { outcome: versions.length === 0 || (unreadable.length > 0 && unreadable.length === versions.length) ? 'error' : 'none', unreadable, want: cap.want };
}

/** ROSTER-SUPPLY-FOLLOW-RANK (OP 결정 must1): goals the read node held because their board was unreadable — this run's write and
 *  place nodes skip them (another run's file = nothing held). */
export const UNREADABLE_HOLD_FILE = 'unreadable-hold.json';
export function unreadableHeld(d: Pick<ConductorDeps, 'dir' | 'runId'>): ReadonlySet<string> {
  const f = readJson<{ run?: string; held?: unknown } | null>(join(d.dir, UNREADABLE_HOLD_FILE), null);
  return ownFacts(d, f?.run) && Array.isArray(f?.held) ? new Set(f.held.filter((x): x is string => typeof x === 'string')) : new Set();
}

/** ROSTER-SUPPLY-FOLLOW-RANK — the top `blocked_top` ranked cells (lifted rank) that this tick did not goal, each with the one
 *  reason no supply path takes it («roster-blocked:<reason>») · `brd: true` = a reason only the board can fix (contract · kind ·
 *  skip list · a predecessor no board walk reaches). In flight (a ledger goal still routed..placed) and finished cells are not
 *  blocked. Pure over its inputs. */
export function rosterBlockedRows(d: Pick<ConductorDeps, 'policy' | 'now'>, l: Pick<Ledger, 'goals'>,
  roster: { rank?: ReadonlyMap<string, number>; own?: ReadonlyMap<string, number>; liftedFor: ReadonlyMap<string, string>; onBoard: ReadonlyMap<string, BoardItem>; statusById: ReadonlyMap<string, string>; cross?: ReadonlyMap<string, string>; predBlocked: Record<string, string[]>; contractless: ReadonlySet<string> },
  candidates: readonly Candidate[], busy: Readonly<Record<string, string>>, predOpen: (x: BoardItem) => string[], topOf: (id: string) => number, heldBy: Readonly<Record<string, string | null>> = {}, openPrs: ReadonlySet<number> | null = null): { id: string; rank: number; liftedFor?: string; why: string; brd?: true }[] {
  const p = d.policy; const top = p.board.roster?.blockedTop ?? 0;
  const picked = new Set(candidates.map(c => c.id));
  const out: { id: string; rank: number; liftedFor?: string; why: string; brd?: true }[] = [];
  for (const [id, r] of [...(roster.rank ?? new Map<string, number>()).entries()].sort((a, b) => a[1] - b[1])) {
    if (topOf(id) >= top) continue;
    if (picked.has(id)) continue;
    const x = roster.onBoard.get(id);
    const row = (why: string, brd = false) => out.push({ id, rank: (roster.own?.get(id) ?? r) + 1, ...(roster.liftedFor.has(id) ? { liftedFor: roster.liftedFor.get(id)! } : {}), why: `roster-blocked:${why}`, ...(brd ? { brd: true as const } : {}) });
    if (!x) { row('off-board', true); continue; }
    if (!p.board.statuses.includes(x.status ?? '')) continue;   // green / done — finished, not blocked
    const g = l.goals[id];
    if (g && ['routed', 'written', 'verified', 'placed', 'autopsy', 'ship'].includes(g.status)) continue;   // in flight
    if (busy[id]) { row(`busy:${busy[id]}`); continue; }
    const open = roster.predBlocked[id] ?? predOpen(x);
    if (open.length) {
      const stranded = open.filter(pid => !roster.onBoard.has(pid));
      row(`unmet-predecessors:${open.slice(0, 4).join(',')}${stranded.length ? ` (not on a walked board: ${stranded.slice(0, 3).join(',')})` : ''}`, stranded.length > 0);
      continue;
    }
    if (g?.status === 'done') { row(`fleet-done:${doneWhy(g, typeof g.pr === 'number' && openPrs?.has(g.pr) ? 'pr-open' : heldBy[id])}`); continue; }
    if (g) { row(`fleet-${g.status}:${(g.why ?? '').slice(0, 80)}`); continue; }
    if (roster.contractless.has(id)) { row('needs-contract', true); continue; }
    const inel = ineligibleWhy(x, p, d.now.getTime());
    if (inel) { row(inel, inel.startsWith('dispatch kind')); continue; }
    if (!p.board.priorities.includes(x.priority ?? '')) { row(`priority ${x.priority ?? 'unset'}`, true); continue; }
    if (causeFirst(id, p)) { row('cause-first', true); continue; }
    if (p.board.skip.some(s => id.includes(s))) { row('skip-list', true); continue; }
    if ((x.doneCriterion ?? '').includes(p.board.evidenceMarker)) { row('evidence-marker', true); continue; }
    // eligible, only past this tick's room — waiting its turn, not blocked
  }
  return out;
}

/** FLEET-CANDIDATES-TRUTH: `done` in the conductor ledger means «the capsule's work ended», so the row says where that work stands and
 *  who moves it next (12-22: «small cell — one capsule», the routing note, read as a reason to hold 108 of 250 roster cells). */
export function doneWhy(g: Pick<GoalRow, 'pr' | 'why'>, held: string | null | undefined): string {
  const pr = g.pr ?? Number(/^(?:not opened: )?Merged on main in PR #(\d+)/.exec(g.why ?? '')?.[1] ?? NaN);
  if (!Number.isInteger(pr)) return `ended without a PR (${(g.why ?? '').slice(0, 60)}) · BRD re-registers or closes it`;
  if (held === 'merged' || typeof g.pr !== 'number') return `landed in #${pr} · JUDGE-BUTLER judges it`;
  if (held === 'pr-open' || held === 'repair') return `PR #${pr} open · TRAIN-MANAGER lands it`;
  if (held === null) return `PR #${pr} closed unmerged · returns to the queue by itself`;
  return `PR #${pr} state not confirmed yet · re-read every tick`;
}

// ── FLEET-SKIP-CLAIMED-CELLS ────────────────────────────────────────────────────────────────────────────────────────
export const CELL_BUSY_REASON = 'Skipped (claimed or open PR)';
/** SUPPLY-KPI-PICKABLE-PER-IDLE: pickable cell ids kept on candidates.json (a sample for the reader · the count is exact) */
const SUPPLY_IDS_MAX = 50; // not-policy: a display sample size

/** A retaken row's summary in the ledger · `archivedAt` = its WHOLE row's line in retaken-rows.jsonl (the recoverable history). */
export interface RetakenSummary { status: GoalStatus; pr: number | null; at: string; attempts: number; summary?: string; cls?: string; archivedAt: string }
const retakenSummary = (g: GoalRow, archivedAt: string): RetakenSummary => ({ status: g.status, pr: g.pr ?? null, at: g.at, attempts: g.attempts, ...(g.summary ? { summary: g.summary } : {}), ...(g.cls ? { cls: g.cls } : {}), archivedAt });
/** r1c m2: the append-only archive of every ended row a retake replaced — the whole row (failureHistory · goal · contract · ship …) ·
 *  no cap here (the conductor's ledger rotation applies) · one line {at, id, row}. */
export const retakenRowsPath = (d: Pick<ConductorDeps, 'dir'>): string => join(d.dir, 'retaken-rows.jsonl');
function archiveRetaken(d: Pick<ConductorDeps, 'dir'>, id: string, row: unknown, at: string): void {
  mkdirSync(d.dir, { recursive: true });
  appendFileSync(retakenRowsPath(d), `${JSON.stringify({ at, id, row })}\n`);
}
const HOLDING_GOAL = new Set<GoalStatus>(['routed', 'written', 'verified', 'placed', 'waiting-person', 'outer-check', 'autopsy', 'ship']);
/** A cached gh answer for one PR: CLOSED / MERGED / UNKNOWN (no answer) ⊕ when it was checked (ms). */
export interface PrTerminal { readonly state: 'CLOSED' | 'MERGED' | 'UNKNOWN'; readonly at: number }
/** DSP-KPI-PICKABLE-HONEST — why a ledger goal holds its cell · null = released (an ended/failed/card goal whose PR is open or CONFIRMED closed unmerged).
 *  Pure: `open` / `merged` null = unread · `openAt` = when the open snapshot was taken · `terminal` = the cached gh answers. A repair
 *  goal never releases (the land graph's lane). CLOSED releases only when an open snapshot taken AFTER that check still lacks the PR
 *  (r1b m1 · a reopen inside the window is never released) · not open ⊕ not known merged ⊕ not confirmed = `pr-unconfirmed`. */
export function goalHoldWhy(g: Pick<GoalRow, 'id' | 'status' | 'pr' | 'kind'>, open: ReadonlySet<number> | null, merged: ReadonlySet<number> | null, p: FleetConductorPolicy, terminal: Readonly<Record<string, PrTerminal>> = {}, openAt: number | null = null): string | null {
  if (HOLDING_GOAL.has(g.status)) return `live:${g.status}`;
  if (isRepairKind(g.kind as Parameters<typeof isRepairKind>[0], p) || p.board.kinds.some(k => k.repairsPr && g.id.startsWith(k.prefix))) return 'repair';
  if (typeof g.pr !== 'number') return `ended-no-pr:${g.status}`;
  if (open === null || merged === null) return 'pr-unread';
  if (open.has(g.pr)) return null;
  const t = terminal[String(g.pr)];
  if (merged.has(g.pr) || t?.state === 'MERGED') return 'merged';
  if (t?.state === 'CLOSED' && openAt !== null && openAt > t.at) return null;
  return 'pr-unconfirmed';
}
const prTerminalPath = (d: Pick<ConductorDeps, 'dir'>): string => join(d.dir, 'pr-terminal.json');
/** The ledger's holds this tick (one strict open-PR read ⊕ one merged read · cached files) → per-goal why · counts · released ids. */
/** The open-PR snapshot (strict) ⊕ the merged facts · a snapshot row without a PR number = the snapshot is not trusted (unread). */
export function prFactsNow(d: Pick<ConductorDeps, 'ports'>): { open: ReadonlySet<number> | null; openAt: number | null; merged: ReadonlySet<number> | null } {
  let open: ReadonlySet<number> | null = null; let openAt: number | null = null; let merged: ReadonlySet<number> | null = null;
  try {
    const snap = d.ports.openPrsStrict?.() ?? null;
    if (snap && Number.isFinite(snap.fetchedAt) && snap.prs.every(x => typeof x.number === 'number')) { open = new Set(snap.prs.map(x => x.number as number)); openAt = snap.fetchedAt; }
  } catch { open = null; openAt = null; }
  try { merged = d.ports.mergedPrs?.() ?? null; } catch { merged = null; }
  return { open, openAt, merged };
}
export function goalHolds(goals: Readonly<Record<string, GoalRow>>, d: Pick<ConductorDeps, 'ports' | 'policy' | 'dir' | 'now'>): { why: Record<string, string | null>; counts: Record<string, number>; released: string[]; confirmed: number[]; open: ReadonlySet<number> | null } {
  const { open, openAt, merged } = prFactsNow(d);
  const cached = readPrTerminal(d);
  const terminal: Record<string, PrTerminal> = { ...cached };
  // A CLOSED answer from an earlier tick cannot prove the PR is still unmerged. The stamp moves to
  // this read: keeping the old stamp let goalHoldWhy release against a snapshot taken before the
  // check (openAt > old at), which hides a reopen. A re-check below dates a fresh CLOSED at the
  // snapshot when that snapshot is older than the read.
  for (const [pr, answer] of Object.entries(terminal)) if (answer.state === 'CLOSED') terminal[pr] = { state: 'UNKNOWN', at: d.now.getTime() };
  const pass = () => {
    const why: Record<string, string | null> = {};
    for (const [id, g] of Object.entries(goals)) why[id] = goalHoldWhy(g, open, merged, d.policy, terminal, openAt);
    return why;
  };
  let why = pass();
  // confirm up to confirm_closed_per_tick unconfirmed PRs — oldest check first (never checked first), so a PR gh does not answer
  // never starves the ones behind it (r1b should) · every answer (or its absence) is cached with its time
  const unconfirmed = [...new Set(Object.entries(why).filter(([, w]) => w === 'pr-unconfirmed').map(([id]) => goals[id]!.pr as number))];
  const todo = unconfirmed.sort((a, b) => (cached[String(a)]?.at ?? -1) - (cached[String(b)]?.at ?? -1) || a - b).slice(0, Math.max(0, d.policy.board.confirmClosedPerTick));
  const confirmed: number[] = [];
  for (const pr of todo) {
    let state: string | null = null;
    try { state = d.ports.prView(pr)?.state ?? null; } catch { state = null; }
    // goalHoldWhy releases CLOSED only when the open snapshot is strictly newer than this check.
    // A stamp of d.now is after a snapshot taken before the read, so the next tick holds the cell.
    // A snapshot taken within the last 30s (the normal tick: the list is read, then this node runs)
    // dates the check one millisecond before it, and the next tick's snapshot is newer. A snapshot
    // already past the read, or far older than it, keeps the read's clock — dating the check earlier
    // would release a PR against a snapshot from before the check, where a reopen could hide.
    const nowMs = d.now.getTime();
    const at = state === 'CLOSED' && openAt !== null && nowMs - openAt > 0 && nowMs - openAt <= 30_000 ? openAt - 1 : nowMs;
    terminal[String(pr)] = { state: state === 'CLOSED' || state === 'MERGED' ? state : 'UNKNOWN', at };
    if (state === 'CLOSED' || state === 'MERGED') confirmed.push(pr);
  }
  if (todo.length) { writeJson(prTerminalPath(d), { ...cached, ...terminal }); why = pass(); }
  const counts: Record<string, number> = {}; const released: string[] = [];
  for (const [id, w] of Object.entries(why)) { if (w === null) released.push(id); else counts[w] = (counts[w] ?? 0) + 1; }
  return { why, counts, released: released.sort(), confirmed, open };
}
/** The cached gh answers · an old plain-string row (state only) is read as checked at 0 (it must be re-proven by a later snapshot). */
export function readPrTerminal(d: Pick<ConductorDeps, 'dir'>): Record<string, PrTerminal> {
  const raw = readJson<Record<string, unknown>>(prTerminalPath(d), {});
  const out: Record<string, PrTerminal> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'string' && (v === 'CLOSED' || v === 'MERGED')) out[k] = { state: v, at: 0 };
    else if (v && typeof v === 'object' && ['CLOSED', 'MERGED', 'UNKNOWN'].includes((v as PrTerminal).state) && typeof (v as PrTerminal).at === 'number') out[k] = v as PrTerminal;
  }
  return out;
}
/** the read node's record of each board cell's evidence PR numbers (`pr:N`) — the place node's evidence re-check */
export const CELL_EVIDENCE_FILE = 'cell-evidence.json';
/** A goal whose cell the busy check reads: a board cell goal — never a harness ask (no cell) nor a repair / main-red goal (it
 *  works ON an open PR by definition). */
export function busyCheckable(g: Pick<GoalRow, 'id' | 'kind' | 'askRunId'>, d: Pick<ConductorDeps, 'policy'>): boolean {
  return !g.askRunId && !isRepairKind(g.kind, d.policy) && repairPrOf(g.id, d.policy) === null;
}
/** The open pull requests, also in the time between a landing that dropped the shared list and its next refresh (LANDING-KEEPS-OPEN-PR-LIST).
 *  null = no list within the age the governor's policy allows. */
export function openPrList(stateRoot: string) {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const { lastOpenPrSnapshotFile } = require('../gh-governor/open-pr-snapshot.js') as typeof import('../gh-governor/open-pr-snapshot.js');
  const { liveGhGovernorPolicy } = require('../gh-governor/index.js') as typeof import('../gh-governor/index.js');
  /* eslint-enable @typescript-eslint/no-require-imports */
  return lastOpenPrSnapshotFile(stateRoot, { slug: null, cwd: REPO }, (liveGhGovernorPolicy()?.snapshot.staleMaxSec ?? 0) * 1000);
}
const NAMES_IN_LOG = `set -o pipefail; git log "$1" "--since=$2" --format=%s%n%b | { LC_ALL=C grep -aoE '[A-Za-z0-9_]+(-[A-Za-z0-9_]+)+' || [ $? = 1 ]; } | LC_ALL=C sort -u`;
/** The names with a hyphen (every cell id is one) in main's subjects and bodies since a time, one per line. The whole text was 2.1 MB on 12-23
 *  and grows with every landing; the names are a small part of it. */
export function mainLogNames(cwd: string, since: string, timeout: number, maxBuffer: number, ref = 'origin/main'): string | { unread: string } {
  const r = spawnSync('bash', ['-c', NAMES_IN_LOG, 'names', ref, since], { cwd, encoding: 'utf8', timeout, maxBuffer, env: { ...process.env, GIT_NO_LAZY_FETCH: '1' } });
  if (r.status === 0 && !r.error) return r.stdout;
  const code = (r.error as NodeJS.ErrnoException | undefined)?.code ?? r.signal ?? `exit ${r.status}`, said = (r.stderr ?? '').trim().slice(0, 160);
  return { unread: `git log: ${code} ${said}`.trim() };
}
/** The open-PR facts of this tick (the gh-governor snapshot through the port) · null = no cell-busy policy in this world. */
export function cellBusyFacts(d: Pick<ConductorDeps, 'now' | 'ports' | 'cellBusy'>): CellBusyFacts | null {
  if (!d.cellBusy) return null;
  let prs: readonly OpenPrLike[] = [];
  try { prs = d.ports.openPrs?.() ?? []; } catch { prs = []; }
  const open = prs.filter(pr => holdingPr(pr, d.now.getTime(), d.cellBusy!));
  let leases: ReadonlyMap<string, CellLease> | undefined;
  try { leases = d.ports.cellLeases?.(); } catch { leases = undefined; }
  let mainScenes: ReadonlyMap<string, string> | null | undefined;
  try { mainScenes = d.ports.mainScenes?.(); } catch { mainScenes = null; }
  return { nowMs: d.now.getTime(), openByCell: openPrCellMap(open), openNumbers: new Set(open.flatMap(pr => typeof pr.number === 'number' ? [pr.number] : [])),
    ...(leases ? { leases } : {}), ...(mainScenes ? { mainScenes } : {}), ...(d.ports.mergedOnMain ? { merged: d.ports.mergedOnMain } : {}) };
}
/** cell id → why it is busy (a live claim on the item · an open PR naming it · its evidence `pr:N` open) for the board's cells
 *  the fleet would build (repair kinds excluded). */
export function busyBoardCells(items: readonly BoardItem[], facts: CellBusyFacts, d: Pick<ConductorDeps, 'policy' | 'cellBusy'>, version?: string): Map<string, string> {
  const out = new Map<string, string>();
  if (!d.cellBusy) return out;
  for (const x of items) {
    if (!busyCheckable({ id: x.id, kind: kindOf(x.id, d.policy) }, d)) continue;
    const why = cellBusyWhy({ id: x.id, owner: x.owner ?? null, evidence: x.evidence ?? null, claim: x.claim ?? null, contract: cellContractOf(x), ...(version ? { version } : {}) }, facts, d.cellBusy);
    if (why) out.set(x.id, why);
  }
  return out;
}

/** The launch.log bytes a mission startup failure carries back (the refusal line, not the whole log). */
const MISSION_LAUNCH_TAIL_BYTES = 600;
/** How much of a refusal the door of a mission wrote into receipt.tmp is carried back: its start names the rule and the rows. */
const MISSION_REFUSAL_HEAD_BYTES = 420;
/** The question a server is asked about a mission that has no id yet: its receipt, or what its start left behind, or NOTHING.
 *  FLEET-CONDUCTOR-SPOT-GOAL-CONTRACT: a startup failure carries its launch.log tail (a git checkout race, a failed install) so the autopsy classes can name
 *  it — «failed before receipt» alone was 27 unclassified cards on 12-11.
 *  START-REFUSAL-REACHES-HQ (12-26): the door of the mission (`eln mission run`) writes its refusal as one JSON line into receipt.tmp and nothing into
 *  launch.log, so 11 goals that the launch lint refused came back as «mission startup failed before receipt» with no cause for a day. That line comes last. */
export function missionStartRead(work: string): string {
  const failed = `{ echo failed; tail -c ${MISSION_LAUNCH_TAIL_BYTES} ${work}/launch.log 2>/dev/null; if grep -q '"refused"' ${work}/receipt.tmp 2>/dev/null; then echo; head -c ${MISSION_REFUSAL_HEAD_BYTES} ${work}/receipt.tmp; echo; fi; }`;
  return `if [ -s ${work}/receipt.json ]; then cat ${work}/receipt.json; elif [ -e ${work}/failed ]; then ${failed}; elif [ -s ${work}/launch.pid ]; then
          pid=$(cat ${work}/launch.pid)
          case "$pid" in *[!0-9]*|'') ;; *) kill -0 "$pid" 2>/dev/null || { if [ -s ${work}/receipt.json ]; then cat ${work}/receipt.json; else ${failed}; fi; } ;; esac
        elif [ ! -d ${work}/starting ]; then echo NOTHING; fi`;
}
/** A mission work dir's startup read (`failed` ⊕ the launch.log tail) → the failure summary · null = not a startup failure. */
export function missionStartupFailure(raw: string): string | null {
  if (raw !== 'failed' && !raw.startsWith('failed\n')) return null;
  // the cause is the log's END (terra r1): keep the last bytes, never the head of a long log
  const tail = raw.slice('failed'.length).trim().split('\n').map(x => x.trim()).filter(Boolean).join(' · ').slice(-MISSION_LAUNCH_TAIL_BYTES);
  return tail ? `mission startup failed before receipt: ${tail}` : 'mission startup failed before receipt';
}

/** FLEET-CONDUCTOR-SPOT-GOAL-CONTRACT: goals the ledger already holds (written before the conductor carried contracts) that are
 *  still to be (re)written — routed · a card the autopsy may re-route — take their cell's contract from the board, so a re-route
 *  writes a goal the launch lint accepts. Returns how many rows changed. */
export function backfillContracts(l: Pick<Ledger, 'goals'>, items: readonly BoardItem[], p: FleetConductorPolicy): number {
  const pending = new Set(contractPending({ policy: p }, l).map(g => g.id));
  let n = 0;
  for (const x of items) {
    const g = l.goals[x.id];
    if (!g || !pending.has(g.id)) continue;
    const contract = cellContractOf(x);
    if (contract) { g.contract = contract; n++; }
  }
  return n;
}

/** Ledger goals that still need their cell's contract: a verified goal whose text has no complete ## CONTRACT (a conductor goal
 *  written before contracts → rewritten · a harness ask → refused) · and, with no `contract` on the row, a routed goal (the write
 *  node is next) · a carded goal the autopsy retries (attempts left), or still `card` (not mailed yet). */
export function contractPending(d: Pick<ConductorDeps, 'policy'>, l: Pick<Ledger, 'goals'>): GoalRow[] {
  return Object.values(l.goals).filter(g => {
    const contractless = !g.goal || 'error' in contractFromDocument(g.goal);
    if (g.status === 'verified') return contractless;
    if (g.askRunId) return false;
    if (g.contract) return false;
    if (g.status === 'routed' || g.status === 'card') return true;
    return g.status === 'carded' && g.route === 'goal' && g.attempts < d.policy.placement.retryMax
      && classifyEnvelope(g.summary ?? '', d.policy).action === 'retry';
  });
}

/** Use the read node's unreadable-board decision for this run or its refill. */
const ownFacts = (d: Pick<ConductorDeps, 'runId'>, run: string | undefined): boolean => run !== undefined && (run === d.runId || d.runId.startsWith('refill-'));
function versionWorked(d: ConductorDeps, b: BatchRow): void {
  if (!b.version || b.versionWorked) return;
  b.versionWorked = true;
  recordVersionWork(dirname(dirname(d.dir)), b.version.sha, b.id, d.now);
}
/** Every finished trial says once whether it worked, failed on the version, or ended for a reason that is not the version's. */
function settleTrials(d: ConductorDeps, l: Ledger): void {
  const { notVersion } = canaryPolicy().trial;
  for (const b of Object.values(l.batches)) {
    if (!b.versionTrial || b.state === 'placed' || b.versionWorked || b.versionFault !== undefined) continue;
    if (b.outcomes?.some(o => ['pr', 'no-change', 'closed-with-evidence'].includes(o.class))) { versionWorked(d, b); continue; }
    b.versionFault = trialFault(b, o => notVersion.classes.has(o.failureClass ?? '') || notVersion.reason.test(o.reason) || infraFailureOf(o.reason, d.policy) !== null);
    event(d, { kind: 'version-trial', batch: b.id, host: b.host, version: b.version?.sha, counted: b.versionFault !== null, why: b.versionFault ?? b.outcomes?.[0]?.reason?.slice(-160) ?? 'nothing was started' });
  }
}
/** The fleet working on with the old version is no reason to stay silent about the new one: its owners hear once why it is not used. */
function tellVersions(d: ConductorDeps): void {
  const l = readLedger(d), trial = canaryPolicy().trial;
  if (!Object.keys(l.versionWatch ?? {}).length) return;
  const batches = Object.values(l.batches), state = versionState(dirname(dirname(d.dir)), batches);
  let changed = false;
  const newest = Object.keys(l.versionWatch!).at(-1);   // a version that a newer one replaced needs no trial
  for (const [sha, w] of Object.entries(l.versionWatch!)) {
    const blocked = state.blocked.includes(sha), told = blocked ? 'blocked' : 'untested';
    if (w.told === told || w.told === 'blocked' || state.good.includes(sha)) continue;
    if (!blocked && (sha !== newest || minutesSince(d.now, w.since) <= trial.waitMin || batches.some(b => b.version?.sha === sha && (b.state === 'placed' || b.versionWorked)))) continue;
    const last = batches.filter(b => b.version?.sha === sha && b.versionTrial).at(-1);
    const why = blocked ? state.why[sha] : last ? `its last trial ended without a verdict: ${last.outcomes?.[0]?.reason?.replace(/\s+/g, ' ').slice(-160) ?? 'nothing was started'}` : 'no goal could be placed on it';
    const body = blocked ? `[FLEET-CONDUCTOR] The new version ${sha.slice(0, 12)} is blocked and gets no work. Reason: ${why}. The fleet runs on the version before it. Fix it and install again.`
      : `[FLEET-CONDUCTOR] The new version ${sha.slice(0, 12)} has not been tried for ${Math.round(minutesSince(d.now, w.since))} min: ${why}. The fleet runs on the version before it.`;
    const sent = trial.tell.map(to => d.ports.mail(`fleet-version-${told}:${sha}:${to}`, d.policy.cards.from, to, body));
    event(d, { kind: 'version-told', version: sha, state: told, why, to: trial.tell, sent });
    if (sent.some(Boolean)) { w.told = told; changed = true; }
  }
  if (changed) saveLedger(d, l);
}

// ── route (decision) ────────────────────────────────────────────────────────────────────────────────────────────────
export function nodeRoute(d: ConductorDeps): Out {
  const c = readJson<{ candidates?: Candidate[]; comebackHeld?: string[] }>(join(d.dir, 'candidates.json'), {});
  const l = readLedger(d);
  const routed: Record<string, string> = {};
  const joined: Record<string, string> = {};
  const released = new Set((c as { released?: string[] }).released ?? []);
  // r1 m3: the read node's released list is re-judged here against the row and the PR facts as they are NOW (a row that changed
  // since the read — a new goal, a reopened PR — is never overwritten)
  const nowFacts = released.size ? prFactsNow(d) : { open: null, openAt: null, merged: null };
  const terminalNow = released.size ? readPrTerminal(d) : {};
  let terminalUsed = false;
  for (const cand of c.candidates ?? []) {
    // DSP-KPI-PICKABLE-HONEST: an ended goal whose PR closed unmerged released its cell — the new goal replaces that row (its
    // status ⊕ PR are kept on `retaken`) · any other existing row still blocks
    const prior = l.goals[cand.id];
    if (prior && !(released.has(cand.id) && goalHoldWhy(prior, nowFacts.open, nowFacts.merged, d.policy, terminalNow, nowFacts.openAt) === null)) continue;
    if (prior && typeof prior.pr === 'number' && !nowFacts.open?.has(prior.pr)) {
      // An open PR is already released by the snapshot. Only a PR the snapshot lacks is re-checked,
      // and it routes only while that re-check still says CLOSED.
      try { if (d.ports.prView(prior.pr)?.state !== 'CLOSED') continue; } catch { continue; }
    }
    // r1b m1: a CLOSED answer releases once — it is expired after use (a later release needs a new check)
    let archivedAt: string | undefined;
    if (prior) {
      // the archive line is written BEFORE the ledger row changes · a failed write keeps the old row (no history is ever lost)
      archivedAt = d.now.toISOString();
      try {
        const legacy = (prior as { retakenFrom?: unknown }).retakenFrom;
        if (legacy) archiveRetaken(d, cand.id, legacy, archivedAt);   // a legacy one-level row moves to the archive as it is
        const { retakenFrom: _legacy, ...whole } = prior as GoalRow & { retakenFrom?: unknown }; void _legacy;
        archiveRetaken(d, cand.id, whole, archivedAt);
      } catch (e) {
        event(d, { kind: 'retake-archive-failed', cell: cand.id, why: String(e).slice(0, 200) });
        continue;
      }
      if (typeof prior.pr === 'number' && String(prior.pr) in terminalNow) {
        const kept = terminalNow[String(prior.pr)];
        // A CLOSED answer stays unless a later snapshot already proved it. The check is dated one
        // millisecond before its own snapshot, so that snapshot is not a later proof; a snapshot
        // more than that millisecond later is, and the answer is spent. Deleting an unproved answer
        // made the next tick re-check at d.now, after the snapshot taken before that read, and the
        // cell stayed held.
        const proved = !(kept?.state === 'CLOSED' && !(nowFacts.openAt !== null && nowFacts.openAt > kept.at + 1));
        if (proved) {
          delete (terminalNow as Record<string, PrTerminal>)[String(prior.pr)];
          terminalUsed = true;
        }
      }
    }
    // ELAN-REPAIR-GOAL-CONTRACT-MISSING: one repair goal per PR — a board repair cell whose PR an Elan unit row already repairs joins it
    const rpr = repairPrOf(cand.id, d.policy);
    const twin = rpr === null ? undefined : liveRepairRowFor(l.goals, rpr, cand.id.slice(0, cand.id.length - String(rpr).length));
    if (twin) { joined[cand.id] = twin.id; event(d, { kind: 'repair-joined', cell: cand.id, pr: rpr, goal: twin.id }); continue; }
    // a contractless legacy Elan row for the same PR would be refused again — it ends, the board cell (with its contract) runs
    const retired = rpr === null ? [] : retireContractlessRepairRows(l.goals, rpr, cand.id);
    if (retired.length) event(d, { kind: 'repair-superseded', cell: cand.id, pr: rpr, retired });
    let r: ReturnType<typeof routeCandidate>;
    try { r = routeCandidate(cand, d.policy); }
    catch (error) { event(d, { kind: 'goal-error', at: 'route', goal: cand.id, error: String(error).slice(0, 300) }); continue; }
    const retakeWhy = prior ? (typeof prior.pr === 'number' && nowFacts.open?.has(prior.pr) ? `PR #${prior.pr} open — released` : `PR #${prior.pr} confirmed closed unmerged`) : '';
    l.goals[cand.id] = { ...cand, route: r.route, why: prior ? `${r.why} · retaken (${prior.status} · ${retakeWhy})` : r.why, status: r.route === 'goal' ? 'routed' : 'card', attempts: 0, at: d.now.toISOString(), triedHosts: [],
      // r1c m2: the WHOLE ended row goes to the append-only archive first (a legacy retakenFrom row too) · the ledger keeps light
      // summaries, newest first, up to board.retaken_history_max — each names its archive line (archivedAt)
      ...(prior ? { retaken: { status: prior.status, pr: prior.pr ?? null, at: prior.at },
        retakenHistory: [retakenSummary(prior, archivedAt!), ...(prior.retakenHistory ?? [])].slice(0, Math.max(1, d.policy.board.retakenHistoryMax)) } : {}) };
    routed[cand.id] = r.route;
  }
  if (terminalUsed) writeJson(prTerminalPath(d), terminalNow);
  const recarded = recardFixed(d, l, new Set(c.comebackHeld ?? []));
  if (Object.keys(l.goals).length || c.candidates?.length) saveLedger(d, l);
  const routes = Object.values(routed);
  const pending = Object.values(l.goals).some(g => g.status === 'routed');
  return { outcome: pending ? 'goals' : routes.length ? 'cards' : 'none', routed, ...(recarded.length ? { recarded } : {}), ...(Object.keys(joined).length ? { joined } : {}) };
}

/** FLEET-AUTOPSY-RECARD (12-04 live: 51/52 failed envelopes carded `blocked` — the old `\bblocked\b` rule matched the envelope's
 *  own «incomplete blocked» status prefix, so the real causes (capsule gh refusal · Codex mirror missing on the host · PR-only
 *  files ungrounded against main) never reached a retry, and the fixes that landed later never reached those goals). A carded goal
 *  whose failure the CURRENT policy classifies differently, with a retry action and attempts left, is routed again — its goal is
 *  rewritten from the current template (never the text that was refused). At most autopsy.recard_per_tick per tick, P0 first. */
/** FLEET-DECOMPOSE-FLEET-FAILURES (12-06 23:5x: 163 goals carded · 47 goal-timeout ⊕ 20 graph-error ⊕ 9 no-commit ⊕ 8 aborted «retries
 *  spent» — a person's card nobody took). A class in autopsy.split_when_spent whose retries are spent gets ONE more placement: its
 *  attempts (≥ the host's big_at.past_failures) reach the host's goal-decompose graph, which splits it into sub-cells before launch.
 *  After that one try it is a card. */
function splitsWhenSpent(d: ConductorDeps, l: Ledger, g: GoalRow, cls: string): boolean {
  if (splitDone(l, g) || !(d.policy.autopsy.splitWhenSpent.includes(cls) || d.policy.autopsy.splitNow.includes(cls)) || repairPrOf(g.id, d.policy)) return false;
  g.splitTried = d.now.toISOString(); g.cls = cls; g.status = 'verified'; g.progressAt = d.now.toISOString(); g.why = `${cls} · retries spent → split on the host`;
  g.isolationLevel = 'L3';   // only a child harness walks the split graph
  event(d, { kind: 'split-placed', cell: g.id, cls, attempts: g.attempts });
  return true;
}

/** The goal had its split placement. One that ran as a mission did not: no mission splits a goal (12-22: 4 cells got the same text
 *  twice and gave the same answer twice). */
const splitDone = (l: Ledger, g: GoalRow): boolean => !!g.splitTried && l.batches[g.batch ?? '']?.executionPath !== 'mission';

function waitsForPieces(d: ConductorDeps, l: Ledger, g: GoalRow, names: readonly string[]): void {
  l.prereqs = { ...(l.prereqs ?? {}), [g.id]: { ...l.prereqs?.[g.id], version: g.version, at: d.now.toISOString(), names: [...names] } };
  g.status = 'failed'; g.progressAt = d.now.toISOString(); g.why = `split into ${names.join(', ')}`;
}

/** Include even an absent body so the board rejects a concurrent first note. */
export const repairNoteSnapshot = (item: import('../../release-loop/checklist.js').ChecklistItem) => ({ ...item, body: item.body });

/** Write a repair's unproven conditions into the existing cell body, guarded by its board snapshot. */
export function writeRepairOpenNote(ids: readonly string[], pr: number, goal: string, rest: string, date: string,
  board: readonly { version: string; item: import('../../release-loop/checklist.js').ChecklistItem }[],
  write: (version: string, item: import('../../release-loop/checklist.js').ChecklistItem, body: string) => void): { ok: boolean; reason?: string; settled?: boolean; cell?: string; green?: boolean } {
  // A pull request that names no one cell will not name one in the next round either: the words stay on it, and it is not asked again.
  if (ids.length !== 1) return { ok: false, settled: true, reason: ids.length ? 'multiple cells' : 'no cell found' };
  const found = board.filter(row => ids.includes(row.item.id));
  if (found.length !== 1) return { ok: false, settled: true, reason: found.length ? 'multiple cells' : 'no cell found' };
  const { version, item } = found[0]!;
  const prefix = `Repair ${goal} (PR #${pr}) `;
  const words = rest.replace(/^REST: \S+ [—–-]+ /gmu, '').replace(/[\r\n]+/gu, ' ').trim();
  const line = `${prefix}${date}: still open, not proof: ${words}`;
  const lines = (item.body ?? '').split('\n');
  const prior = lines.find(x => x.startsWith(prefix));
  const same = prior?.slice(prefix.length + 10) === line.slice(prefix.length + 10); // source: #1535, ISO date length
  if (!same) {
    const kept = lines.filter(x => !x.startsWith(prefix)).join('\n');
    const body = kept ? `${kept}\n${line}` : line;
    write(version, item, body);
  }
  return { ok: true, cell: item.id, green: item.status === 'green' };
}

/** The pieces a body named as left over become board cells. What cannot be written goes, whole, to the owner of the cards by mail. They
 *  stay on the goal until one of the two worked, so a closed board and a lost letter are tried again the next tick. */
function takeRest(d: ConductorDeps, l: Ledger, taken: { id: string; waits?: readonly string[] }[] = []): void {
  const { loadFleetDecomposePolicy } = require('../../worker/fleet-decompose.js') as typeof import('../../worker/fleet-decompose.js');
  for (const g of Object.values(l.goals).filter(x => x.rest && x.rest !== x.restRegistered)) {
    // Only the check of a repair's new head is open. HQ makes it, and a red one brings the repair back: no cell and no letter.
    if (g.rest!.startsWith('REST: HQ-CHECK ')) { g.restRegistered = g.rest; taken.push({ id: g.id }); continue; }
    // Anything else a repair left open belongs to its pull request and the cell of it, which have the condition already. A cell for it was a third
    // place, and 5 of the 7 that got a body made a pull request of their own beside the first (12-24). The words go on the pull request, as not proven.
    const pr = repairPrOf(g.id, d.policy);
    if (pr !== null) {
      const marker = join(d.dir, 'idle-open-sent', `${pr}-${g.id}.json`);
      let previous = ''; try { previous = readFileSync(marker, 'utf8'); } catch { /* first report */ }
      if (previous !== g.rest) { sayOpen(d, pr, g.id, g.rest!); mkdirSync(dirname(marker), { recursive: true }); writeFileSync(marker, g.rest!); }
      let result: { ok: boolean; reason?: string; settled?: boolean; cell?: string; green?: boolean };
      try {
        const view = d.ports.prView(pr);
        const declared = view ? [...prCellIds({ body: view.body })] : [];
        const ids = declared.length ? declared : view ? [...prCellIds(view)] : [];
        result = d.ports.repairOpenNote?.(ids, pr, g.id, g.rest!, d.now.toISOString().slice(0, 10) /* source: #1535, ISO date length */) ?? { ok: false, reason: 'board note door unavailable' };
      } catch (error) { result = { ok: false, reason: String(error) }; }
      event(d, { kind: 'repair-left-open', cell: g.id, pr, rest: g.rest!.slice(0, 600), board: result });
      if (result.ok || result.settled) { g.restRegistered = g.rest; taken.push({ id: g.id }); }
      continue;
    }
    const cells = restCells(g.rest!, { ...g, contract: g.contract ?? goalTextContract(g.goal) }, loadFleetDecomposePolicy().plan.maxSubcells);
    if (!cells) { delete g.rest; taken.push({ id: g.id }); continue; }
    const r = 'error' in cells ? { added: [], exists: [], refused: cells.error } : registerSplit(cells, c => d.ports.cellAdd?.(c) ?? false);
    const mailed = r.refused ? !!d.ports.mail(`fleet-rest:${g.id}:${g.batch ?? ''}`, d.policy.cards.from, d.policy.cards.to, `[FLEET-CONDUCTOR] ${g.id}: remaining pieces are not on the board (${r.refused})\n${g.rest}`) : false;
    // SIX-WAY-TRIAGE: nothing was delivered and the lines are goals of their own now → this goal waits for them, as for a split.
    const waits = !r.refused && g.status === 'autopsy' && d.ports.boardPredecessors && d.policy.autopsy.prerequisite ? [...r.added, ...r.exists] : undefined;
    if (waits) waitsForPieces(d, l, g, waits);
    event(d, { kind: 'rest-registered', cell: g.id, ...r, mailed, ...(waits ? { waits: true } : {}) });
    if (!r.refused || mailed) { if (waits) delete g.rest; else g.restRegistered = g.rest; taken.push({ id: g.id, waits }); }
  }
}

/** FLEET-GOAL-PREREQ-GATE: what is already there — green / done on a board, or named by a commit on main. */
/** One server that refuses an asked goal says little about the goal, so it goes to the next. The third refusal ends it, also when few servers
 *  are left and one of them refused twice: the caller hears it. */
function endRefusedAsk(d: ConductorDeps, g: GoalRow, host: string, detail: string): void {
  if (!g.askRunId) return;
  g.refusedBy = [...(g.refusedBy ?? []), host];
  if (g.refusedBy.length < 3) return;
  g.status = 'failed'; g.progressAt = d.now.toISOString();
  g.why = `it was refused three times (${g.refusedBy.join(', ')}), the last: ${detail} · check the base commit and ask again`;
  appendRunLedgerEntry({ runId: g.askRunId, event: 'fleet-refused', data: { substrate: 'fleet', host, reason: detail, next: 'check the base commit and ask again' } }, runLedgerDir(dirname(dirname(d.dir))));
}

function prereqFacts(d: ConductorDeps): { met(id: string): boolean; known(id: string): boolean } | null {
  let cross: ReadonlyMap<string, string> | undefined;
  try { cross = d.ports.crossStatus?.(); } catch { cross = undefined; }
  if (!cross?.size) return null;   // no board statuses → nothing can be judged this tick
  const statuses = cross;
  const subjects = d.ports.mainSubjectsRead?.(d.policy.autopsy.onMainScan) ?? [];
  return { known: id => statuses.has(id), met: id => ['green', 'verified', 'done'].includes(statuses.get(id) ?? '') || landedPrOf(subjects, id) !== null };
}

const PR_FIRST = /\bprerequisite #(\d+) is not on main/u;
/** true = the answer names an earlier cell that is really missing: the goal waits. An answer that names only cells already there or
 *  already marked circular is judged as before (split). */
function recordPrereqs(d: ConductorDeps, l: Ledger, g: GoalRow): boolean {
  const p = d.policy.autopsy.prerequisite;
  const facts = p && d.ports.boardPredecessors && !repairPrOf(g.id, d.policy) ? prereqFacts(d) : null;
  if (!p || !facts) return false;
  const prev = l.prereqs?.[g.id];
  // SIX-WAY-TRIAGE: a body names a pull request too; the cell it is for is known here.
  const asPr = PR_FIRST.exec(g.summary ?? '')?.[1], ofPr = asPr && (l.pregates[asPr]?.cell ?? Object.values(l.goals).find(x => String(x.pr) === asPr)?.id);
  const names = [...namedPrereqs(g.summary ?? '', g.id, p, facts.known), ...(ofPr && ofPr !== g.id ? [ofPr] : [])].filter(n => !facts.met(n) && !prev?.cyclic?.includes(n));
  if (!names.length) return false;
  l.prereqs = { ...(l.prereqs ?? {}), [g.id]: { ...prev, version: g.version, at: d.now.toISOString(), names: [...new Set([...(prev?.names ?? []), ...names])] } };
  g.status = 'failed'; g.progressAt = d.now.toISOString(); g.why = `waits for ${names.join(', ')}`;
  saveCut(d, g, l.batches[g.batch ?? ''], g.why);   // the next body goes on from it once they are on main (resumeFor)
  event(d, { kind: 'prereq-recorded', cell: g.id, version: g.version, waitsFor: names });
  return true;
}

/** SPLIT-CARRIED-TO-HQ: true = the split its body could not write is on the board now and the goal waits for it. A row the door
 *  refuses, or a split whose cells are all in already (split once before), leaves the goal to autopsy. */
function takeSplit(d: ConductorDeps, l: Ledger, g: GoalRow, envelope: unknown): boolean | 'retry' {
  const { loadFleetDecomposePolicy } = require('../../worker/fleet-decompose.js') as typeof import('../../worker/fleet-decompose.js');
  const facts = d.ports.cellAdd && d.ports.boardPredecessors ? prereqFacts(d) : null;
  const cells = carriedSplit(envelope, g, loadFleetDecomposePolicy().plan.maxSubcells);
  if (!cells) return false;
  if (!d.ports.cellAdd || !d.ports.boardPredecessors) return 'retry';
  const r = 'error' in cells ? { added: [], exists: [], refused: cells.error } : registerSplit(cells, c => d.ports.cellAdd!(c));
  const names = [...r.added, ...r.exists].filter(id => !facts?.met(id));
  const waits = !r.refused && names.length > 0;
  event(d, { kind: 'split-registered', cell: g.id, host: g.host, ...r, waits });
  if (r.refused) {
    g.summary = `split not registered at HQ: ${r.refused} · ${g.summary}`.slice(0, 600);
    if ('error' in cells) return false;
    // A door that answered the same twice will not answer otherwise (12-24: one split was asked for 41 times). No answer is asked again.
    const why = d.ports.cellRefusal?.(r.refused), said = why ? `${g.batch ?? ''} ${r.refused}: ${why}` : undefined;
    // No word, or other words each time, has an end too. The seat is free since the answer came, so the wait is as long as for a host that is gone.
    const since = l.batches[g.batch ?? '']?.splitPendingAt;
    if (since && minutesSince(d.now, since) > d.policy.placement.lostAfterMin) {
      event(d, { kind: 'split-not-taken', cell: g.id, piece: r.refused, since, said: why ?? 'no answer' });
      return false;
    }
    if (!said || said !== g.splitRefused) { g.splitRefused = said; return 'retry'; }
    const mailed = d.ports.mail(`fleet-split:${g.id}:${g.batch ?? ''}`, d.policy.cards.from, d.policy.cards.to, `[FLEET-CONDUCTOR] ${g.id}: a piece of its split is refused by the board, twice with the same words, so it is not asked again. The goal goes to autopsy.\n${r.refused}: ${why}`);
    event(d, { kind: 'split-refused-twice', cell: g.id, piece: r.refused, said: why, mailed });
    return mailed ? false : 'retry';   // the owner has not heard yet: once more, until the letter is out
  }
  if (!waits) { g.summary = `split not forwarded: all child goals are already complete · ${g.summary}`.slice(0, 600); return false; }
  l.prereqs = { ...(l.prereqs ?? {}), [g.id]: { ...l.prereqs?.[g.id], version: g.version, at: d.now.toISOString(), names } };
  g.status = 'failed'; g.progressAt = d.now.toISOString(); g.why = `split into ${names.join(', ')}`;
  return true;
}

/** Each read tick: recorded prerequisites → the board's own predecessor gate, landed ones off again. */
function settlePrereqs(d: ConductorDeps, l: Ledger, reads: readonly { v: string; items: BoardRead }[], taken: { delete(id: string): boolean }): void {
  const p = d.policy.autopsy.prerequisite;
  const rows = Object.entries(l.prereqs ?? {});
  const facts = rows.length && p && d.ports.boardPredecessors ? prereqFacts(d) : null;
  if (!p || !facts) return;
  const boards = reads.flatMap(({ v, items }) => Array.isArray(items) ? items.map(x => ({ v, x })) : []);
  const cells = new Map(boards.map(({ x }) => [x.id, x]));
  let changed = false;
  for (const [id, row] of rows) {
    const at = boards.find(b => b.x.id === id && b.v === row.version) ?? boards.find(b => b.x.id === id);
    if (!at) {
      // A goal of `eln harness ask` is on no board, so no board offers it again: once its pieces are in, it goes back in the line itself.
      const g = l.goals[id];
      if (g?.askRunId && g.status === 'failed' && !g.pr && row.names.length && row.names.every(n => facts.met(n))) {
        delete l.prereqs![id]; g.status = 'verified'; g.progressAt = d.now.toISOString(); g.why = `its pieces are in: ${row.names.join(', ')}`; changed = true;
        // One body checks the whole and finishes it. Without these lines its size would cut it into the same pieces again.
        const [title, ...rest] = (g.goal ?? g.title).split('\n');
        g.goal = [title, '', `Atomic change: the pieces ${row.names.join(', ')} are on main already; only what is still missing from the whole is left`, 'Done-when: every condition of this goal holds on main together with those pieces', ...rest].join('\n');
        event(d, { kind: 'prereq-settled', cell: id, version: g.version, met: row.names, waitsFor: [] });
      }
      continue;   // its board was not read this tick
    }
    const s = settlePrereq(at.x, row, { ...facts, cells });
    if (s.predecessors) {
      if (!d.ports.boardPredecessors!(id, at.v, s.predecessors)) { event(d, { kind: 'prereq-write-failed', cell: id, version: at.v }); continue; }
      (at.x as { predecessors?: readonly string[] }).predecessors = s.predecessors;   // this tick's gate reads it too
    }
    for (const n of s.row?.unregistered ?? []) {
      if (l.prereqAsked?.[n]) continue;
      const body = `[FLEET-CONDUCTOR] register candidate · ${n} — ${id} (${at.v}) waits for it and it is on no board. Register it, or fix the name.`;
      if (d.ports.mail(`fleet-prereq:${n}`, d.policy.cards.from, p.to, body)) { l.prereqAsked = { ...(l.prereqAsked ?? {}), [n]: d.now.toISOString() }; changed = true; }
    }
    // the board gate (or nothing) holds the cell now → the spent goal row goes, so the cell is offered again once the gate opens
    const g = l.goals[id];
    if (!s.held && g?.status === 'failed' && !g.pr) { delete l.goals[id]; taken.delete(id); changed = true; }
    if (JSON.stringify(s.row) !== JSON.stringify(row)) {
      changed = true;
      if (s.row) l.prereqs![id] = s.row; else delete l.prereqs![id];
      event(d, { kind: 'prereq-settled', cell: id, version: at.v, met: s.met, waitsFor: s.row?.names ?? [], unregistered: s.row?.unregistered ?? [], cyclic: s.row?.cyclic ?? [] });
    }
  }
  if (changed) saveLedger(d, l);
}

/** FLEET-SALVAGE-TO-REPAIR: the goal's work lives on an open PR now → a repair goal on that PR (routed · written and placed like any
 *  repair) and this goal ends `failed` naming it. A repair goal already in the ledger for that PR is left as it is (never a second
 *  one) · no repair kind in the policy → false (the caller cards it). */
function handToRepair(d: ConductorDeps, l: Ledger, g: GoalRow, pr: number, cls: string): boolean {
  const cand = salvageRepairOf(g, pr, cls, d.policy);
  if (!cand) return false;
  const fresh = !l.goals[cand.id];
  if (fresh) l.goals[cand.id] = { ...cand, route: 'goal', why: `${cls} of ${g.id}`, status: 'routed', attempts: 0, at: d.now.toISOString(), triedHosts: [] };
  g.cls = cls; g.status = 'failed'; g.progressAt = d.now.toISOString(); g.pr = pr; g.why = `${cls} → ${cand.id}`;
  event(d, { kind: 'salvage-repair', cell: g.id, cls, pr, repair: cand.id, fresh });
  return true;
}

/** Use a known capsule stage as a human-review class when no autopsy rule names the failure.
 * An unknown stage stays unclassified: a missing diagnosis must never become a false cause. */
function goalFailureClass(d: ConductorDeps, l: Ledger, g: GoalRow, recordStage = false): ReturnType<typeof classifyEnvelope> {
  const capsule = l.batches[g.batch ?? '']?.executionPath === 'capsule';
  const c = classifyEnvelope(g.summary ?? '', d.policy, recordStage ? g : undefined);
  if (!capsule || c.cls !== 'unclassified') return c;
  const stage = classifyCapsuleStage({ summary: g.summary, stage: g.stage, reason: g.reason, owner: g.owner });
  const rule = loadCapsuleStageCodes().rules.get(stage.reason);
  if (!rule || stage.reason === 'ok' || rule.stage !== stage.stage) return c;
  Object.assign(g, stage);
  return { cls: stage.reason, action: 'human', organ: null };
}

function recardFixed(d: ConductorDeps, l: Ledger, held: ReadonlySet<string> = new Set()): string[] {
  const rank = (p: string): number => { const i = d.policy.board.priorities.indexOf(p); return i < 0 ? d.policy.board.priorities.length : i; };
  const carded = Object.values(l.goals).filter(g => !held.has(g.id) && g.status === 'carded' && g.route === 'goal' && g.summary)
    .map(g => ({ g, c: goalFailureClass(d, l, g) }));
  // FLEET-UNCLASSIFIED-RECLASSIFY: a class that says «nothing left to do» (`next` · the repair's PR already merged / closed) drops the
  // goal — it was never a person's decision. Not bounded per tick: no host work follows.
  for (const { g, c } of carded.filter(({ c }) => c.action === 'next')) {
    event(d, { kind: 'recarded', cell: g.id, from: g.cls ?? null, cls: c.cls, status: 'failed' });
    g.cls = c.cls; g.status = 'failed'; g.progressAt = d.now.toISOString(); g.why = `${c.cls} — dropped (nothing left to do)`;
  }
  // FLEET-SALVAGE-TO-REPAIR: a card whose work sits on an open PR becomes that PR's repair goal (not bounded per tick — the write
  // node bounds the brain turns, the place node the hosts)
  for (const { g, c } of carded.filter(({ g, c }) => g.status === 'carded' && c.action === 'repair' && c.pr)) handToRepair(d, l, g, c.pr!, c.cls);
  // FLEET-DECOMPOSE-FLEET-FAILURES: spent cards of a split class get their one split placement (P0 first · ≤ recard_per_tick)
  const splits = carded.filter(({ g, c }) => g.status === 'carded' && !splitDone(l, g) && g.goal && ((c.action === 'retry' && g.attempts >= d.policy.placement.retryMax) || d.policy.autopsy.splitNow.includes(c.cls)))
    .sort((a, b) => rank(a.g.priority) - rank(b.g.priority)).slice(0, d.policy.autopsy.recardPerTick)
    .filter(({ g, c }) => splitsWhenSpent(d, l, g, c.cls));
  // CARDED-NO-PR-RECARD (12-17: 92 yellow cells held by carded goals with no PR · 76 «unclassified» cards nobody took — «HQ relay
  // mission: nothing to ship» 42 · 401/451 22 · «HQ identity unknown» 7): an `on_main: judge` class whose cell a main commit names
  // goes to the judge butler's path — that PR becomes the cell's evidence (the judge signs or refuses · never done here) and the goal
  // ends naming it. Bounded like the retries (≤ recard_per_tick · P0 first); an unread main (no subjects) is read again next tick.
  // RECARD-NAMED-RETRY-FIX (12-17 10:0x first tick: on-main → judge 0 — the check read only the first recard_per_tick rows, the same
  // 24 every tick · and it fetched the SHARED origin/main each tick, the ref the landing train locks · 12-15 #46676): main is read
  // from the local tracking ref without fetching. Check every row and bound only evidence writes.
  const subjects = carded.some(({ g, c }) => g.status === 'carded' && c.onMain === 'judge') ? d.ports.mainSubjectsRead?.(d.policy.autopsy.onMainScan) ?? null : null;
  const pendingEvidence = new Set<string>();
  const judged: string[] = [];
  if (subjects) {
    const hits = carded.filter(({ g, c }) => g.status === 'carded' && c.onMain === 'judge')
      .map(({ g, c }) => ({ g, c, pr: landedPrOf(subjects, g.id) })).filter(x => x.pr !== null)
      .sort((a, b) => rank(a.g.priority) - rank(b.g.priority));
    // A match awaiting its write turn (or a failed evidence write) must not consume a retry.
    for (const { g } of hits) pendingEvidence.add(g.id);
    for (const { g, c, pr } of hits.slice(0, d.policy.autopsy.recardPerTick)) {
      if (pr === null) continue;
      const line = `[on-main → judge] ${c.cls}: main 이 이 칸을 이름한 #${pr}(후보 근거 · 미검증 — 이 goal 의 일인지 모름) — 판정 집사가 계약대로 서명 또는 거절 (지휘자 goal 종료 · done 아님)`;
      let written = false;
      try { written = d.ports.evidenceAdd?.(g.version, g.id, line) ?? false; } catch { written = false; }
      if (!written) { event(d, { kind: 'on-main-judge-unwritten', cell: g.id, pr }); continue; }
      event(d, { kind: 'on-main-judge', cell: g.id, cls: c.cls, pr });
      g.cls = `${c.cls}:on-main`; g.status = 'failed'; g.progressAt = d.now.toISOString(); g.pr = pr; g.why = `${c.cls} · on main #${pr} → judge`;
      judged.push(g.id);
    }
  }
  const rows = carded
    // RECARD-NAMED-RETRY-FIX: a row the reclassify below named «<cls> · retries spent» while it still had attempts (12-17 first
    // tick: nothing-to-ship 146 · auth 86 · HQ identity 12 · saturated 8 — named, so c.cls = g.cls and never retried) is a retry
    // row again — in turn, inside the same recard_per_tick bound (never all at once)
    .filter(({ g, c }) => g.status === 'carded' && c.action === 'retry' && g.attempts < d.policy.placement.retryMax
      && (c.cls !== g.cls || g.why === `${c.cls} · retries spent`))
    // an on_main class re-authors only once main is read (a failed read keeps it carded for the next tick)
    .filter(({ g, c }) => c.onMain !== 'judge' || (subjects !== null && !pendingEvidence.has(g.id)))
    .sort((a, b) => rank(a.g.priority) - rank(b.g.priority))
    .slice(0, d.policy.autopsy.recardPerTick);
  for (const { g, c } of rows) {
    // REAUTHOR-INHERITS-GOAL-CONTRACT: the stored text's contract stays on the row · re-authorings spent in total → it stays a card
    const kept = dropGoalText(d, g, true);
    if (!kept) { g.cls = c.cls; g.why = `${c.cls} · re-authorings spent (autopsy.reauthor_max)`; continue; }
    event(d, { kind: 'recarded', cell: g.id, from: g.cls ?? null, cls: c.cls, contract: kept.contract, reauthors: g.reauthors, ...(c.avoidHost && g.host ? { avoided: g.host } : {}) });
    // avoid_host: the host (its account / brain pin) the goal failed on is a tried host — the placement takes another
    if (c.avoidHost && g.host) g.triedHosts = [...new Set([...g.triedHosts, g.host])];
    g.cls = c.cls; g.attempts += 1; g.status = 'routed'; g.progressAt = d.now.toISOString(); g.why = `recarded: ${c.cls}`;
  }
  // an «unclassified» card the current classes name (a person's class · or a retry class with no attempt left): the row says why now,
  // it stays a card (no second mail)
  // (an on_main class with main unread is left unnamed — naming it would end its retry: the retry needs c.cls ≠ g.cls)
  // RECARD-NAMED-RETRY-FIX: a retry class with attempts left is NOT named here — it stays «unclassified» until its retry turn (a name
  // would end it: the retry needs c.cls ≠ g.cls) · only a person's class or a spent retry is named
  for (const { g, c } of carded.filter(({ g, c }) => g.status === 'carded' && g.cls === 'unclassified' && c.cls !== 'unclassified'
    && !(c.action === 'retry' && g.attempts < d.policy.placement.retryMax) && !(c.onMain === 'judge' && subjects === null))) {
    g.cls = c.cls; g.why = `${c.cls}${c.action === 'retry' ? ' · retries spent' : ''}`;
    event(d, { kind: 'reclassified', cell: g.id, cls: c.cls });
  }
  return [...rows.filter(({ g }) => g.status === 'routed').map(({ g }) => g.id), ...splits.map(({ g }) => g.id), ...judged];
}

// ── write (llm) ─────────────────────────────────────────────────────────────────────────────────────────────────────
/** FLEET-WRITE-PER-TICK (12-06: 71 routed goals · one unbounded brain turn each, in series → every write node since 12-05 21:04Z died at
 *  its 600 s recipe timeout before the one ledger save, so nothing was written, verified or placed — the impl queue grew to 500+ while
 *  spot hand workers idled). Now: P0 first, at most write.per_tick goals per tick, at most write.concurrency brain turns in flight —
 *  a turn past write.brain_timeout_sec gives its goal the template brief but KEEPS its slot until it really settles (the authoring
 *  door has no cancel), and a slot that stays full past the timeout ends the tick (the rest waits) — and the ledger is saved after
 *  every goal, so a killed tick keeps what it wrote. */
/** Ready without a brain: an external row, a row with `split`, or a repair row whose contract comes from the repair template. A goal
 *  that `goalSize` cuts into a core goal and edge cells waits for the round: making those cells asks the board, which a turn may not. */
export function readyWithoutBrain(g: Pick<GoalRow, 'id' | 'version' | 'title' | 'done' | 'files' | 'kind' | 'goal' | 'contract' | 'cls' | 'external' | 'split'>, policy: FleetConductorPolicy, goalSize?: CoreEdgeSplitPolicy): boolean {
  if (goalSize && g.contract && !g.split && planCoreEdgeSplit({ id: g.id, version: g.version, kind: g.kind, title: g.title, done: g.done, ...(g.files ? { files: g.files } : {}), contract: g.contract }, goalSize).split) return false;
  // A repair of a pull request is worded from its kind's template. The gate gives it a contract as it is made, and with one it waited 20 minutes
  // for the round that asks a brain (12-23, #52990).
  return Boolean(g.external || g.split || repairPrOf(g.id, policy) !== null || inheritedContract(g, policy)?.source === 'template');
}

export async function readRecoveryBriefs(d: Pick<ConductorDeps, 'dir'>, ids: ReadonlySet<string>): Promise<Map<string, string>> {
  const recovery = new Map<string, string>();
  if (!ids.size) return recovery;
  const { failures, recoveryBrief } = await import('../failure-inbox/index.js');
  for (const row of failures(dirname(dirname(d.dir)))) {
    const id = 'FU-RECOVERY-' + row.id;
    if (ids.has(id)) recovery.set(id, recoveryBrief(row));
  }
  return recovery;
}

export function writeGoalRow(d: ConductorDeps, l: Ledger, id: string, brain: string | null, recovery?: ReadonlyMap<string, string>): `${string}:${'llm' | 'template'}` | null {
  const g = l.goals[id];
  if (!g || g.status !== 'routed') return null;
  // REAUTHOR-INHERITS-GOAL-CONTRACT ③: no contract from the goal text or the board → the kind's common template (repair kinds)
  if (!g.contract) { const t = inheritedContract(g, d.policy); if (t) { g.contract = t.contract; event(d, { kind: 'contract-template', cell: g.id, source: t.source }); } }
  if (g.contract && d.goalSize) g.contract = splitBigGoal(d, g, g.contract, d.goalSize);
  const cand: Candidate = { id: g.id, version: g.version, priority: g.priority, title: g.title, done: g.done, kind: g.kind, world: g.world, ...(g.scenesOnly ? { scenesOnly: true } : {}), ...(g.contract ? { contract: g.contract } : {}) };
  if (g.split && g.contract) {
    g.files = g.split.files;
    g.goal = `${g.split.text}\n\n${d.policy.templates.rules}\n\n${contractDocumentBlock(contractFor(g.id, g.contract, d.policy))}`;
  } else {
    let earlier: PredecessorFiles[] = [];
    try { earlier = isRepairKind(g.kind, d.policy) || !d.ports.mergedFiles ? [] : predecessorFiles(cand, d.ports.mergedFiles); } catch { /* unreadable history = the goal names no path */ }
    const { target, hint } = predecessorText(earlier);
    g.goal = writeGoal(cand, [briefOf(brain, cand), recovery?.get(g.id), target].filter(Boolean).join(' '), d.policy, hint);
    if (earlier.length) event(d, { kind: 'predecessor-files', cell: g.id, prs: earlier.map(e => ({ pr: e.pr, named: e.named, others: e.others.length })) });
  }
  g.brain = brain && brain.trim() ? 'llm' : 'template';
  g.status = 'written';
  g.progressAt = d.now.toISOString();
  return `${g.id}:${g.brain}`;
}

export async function nodeWrite(d: ConductorDeps): Promise<Out> {
  const rank = (p: string): number => { const i = d.policy.board.priorities.indexOf(p); return i < 0 ? d.policy.board.priorities.length : i; };
  const heldW = unreadableHeld(d);
  const all = Object.values(readLedger(d).goals).filter(g => g.status === 'routed' && !heldW.has(g.id)).sort((a, b) => Number(namedFirst(b.id, d.policy.board.first)) - Number(namedFirst(a.id, d.policy.board.first)) || rosterRowCmp(a, b) || rank(a.priority) - rank(b.priority) || a.at.localeCompare(b.at));
  const { concurrency, perTick } = d.policy.write;
  const cap = d.ports.authorCap?.(d.now.getTime()) ?? concurrency;
  const width = Math.max(1, Math.min(concurrency, cap));
  // Preserve the existing upper bound on waves inside the write recipe timeout.
  const bound = Math.min(perTick, width * Math.ceil(perTick / concurrency));
  // Goals written before they were asked for names get them here, after the new ones: only the names, the text stays.
  const unnamed = d.ports.mainText ? Object.values(readLedger(d).goals).filter(g => g.status === 'verified' && !g.names && !g.split && !heldW.has(g.id) && vagueBrief(g))
    .sort((a, b) => (a.namesAskedAt ?? '').localeCompare(b.namesAskedAt ?? '') || rosterRowCmp(a, b) || rank(a.priority) - rank(b.priority) || a.at.localeCompare(b.at)) : [];
  const pick = [...all, ...unnamed].slice(0, bound);
  const asked = pick.filter(g => !g.split && vagueBrief(g));
  let main: MainText | null = null;
  if (asked.length && d.ports.mainText) {
    try { main = d.ports.mainText(new Set(asked.flatMap(g => [...nameWords(g)]))); } catch { /* unread */ }
    if (!main) event(d, { kind: 'goal-names', outcome: 'main-unread', goals: asked.length });
  }
  const offered = new Map(main ? asked.map(g => [g.id, nameCandidates(g, main, d.policy.write.names.candidatesMax)]) : []);
  // A refused capsule loses its goal text on reauthoring. The board title carries only the incident ID.
  const recoveryIds = new Set(pick.filter(g => g.id.startsWith('FU-RECOVERY-')).map(g => g.id));
  const recovery = recoveryIds.size ? await readRecoveryBriefs(d, recoveryIds).catch(() => null) : new Map<string, string>();
  // The brain that words the task sees what the cell says, not its title alone (12-22: «rows not on screen» became the wrong repair).
  const facts = goalFactReader(d.ports, row => event(d, row));
  let timeouts = 0;
  const timeoutMs = d.policy.write.brainTimeoutSec * 1000;
  const inflight = new Set<Promise<unknown>>();
  const sleep = (ms: number) => new Promise<void>(res => { const t = setTimeout(res, ms); (t as { unref?: () => void }).unref?.(); });
  const written: string[] = [];
  let saving: Promise<unknown> = Promise.resolve();   // one save at a time, first come first saved, each in its own turn
  const save = (id: string, reply: string | null): Promise<unknown> => saving = saving.then(() => withTurn(d, d.policy.lock.turnWaitSec * 1000, () => write(id, reply)))
    .catch(error => event(d, { kind: 'goal-error', at: 'write', goal: id, error: String(error).slice(0, 300) }));   // the next save must not inherit it
  const write = (id: string, reply: string | null): void => {
    const l = readLedger(d); const g = l.goals[id];
    if (!g || (g.status !== 'routed' && g.status !== 'verified')) return;
    const list = offered.get(id), split = main && list && reply?.trim() ? readNames(reply, list, main, d.policy.write.names) : null;
    const brain = split ? split.brief : reply, named = split?.answered ? split : null;
    if (named) {
      g.names = { at: d.now.toISOString(), files: named.files, tests: named.tests, read: list!.length };
      event(d, { kind: 'goal-names', cell: g.id, outcome: named.files.length ? 'found' : list!.length ? 'none' : 'no-candidates', files: named.files, tests: named.tests, read: list!.length });
    }
    if (g.status === 'verified') {
      if (named) { g.goal = addNames(g.goal ?? '', namesText(g.names!)); delete g.namesAskedAt; } else if (list) g.namesAskedAt = d.now.toISOString();
      saveLedger(d, l); return;
    }
    const done = writeGoalRow(d, l, id, brain, recovery ?? undefined);
    if (!done) return;
    if (named && !g.split) g.goal = addNames(g.goal ?? '', namesText(g.names!));
    saveLedger(d, l);
    written.push(done);
  };
  const results: Array<Promise<void>> = [];
  let stopped = false;
  for (const g0 of pick) {
    if (recovery === null && g0.id.startsWith('FU-RECOVERY-')) continue;
    if (g0.split) { await save(g0.id, null); continue; }
    if (inflight.size >= width) {
      // a slot frees only when a turn really settles — wait at most one brain timeout, then leave the rest for the next tick
      await Promise.race([Promise.race(inflight), sleep(timeoutMs)]);
      if (inflight.size >= width) { stopped = true; break; }
    }
    let turn: Promise<string | null>;
    const about = facts.about(g0);
    try { turn = Promise.resolve(d.ports.brain(`${d.policy.write.instruction}\n\nCell ${g0.id} (${g0.version} · ${g0.priority})\nTitle: ${g0.title || '(none)'}\nDone-when: ${g0.done || '(none)'}${about ? `\n${about}` : ''}${g0.textRefused?.why ? `\nPrior launch lint refusal (repair this): ${g0.textRefused.why}` : ''}${offered.get(g0.id)?.length ? namesAsk(offered.get(g0.id)!, d.policy.write.names) : ''}`)).catch(() => null); }
    catch { turn = Promise.resolve(null); }
    const held: Promise<unknown> = turn.finally(() => { inflight.delete(held); });
    inflight.add(held);
    d.ports.authorSignal?.({ at: d.now.toISOString(), stage: 'author', cap: width, waiting: all.length - written.length, done: 0, inflight: inflight.size });
    results.push(Promise.race([turn, sleep(timeoutMs).then(() => undefined)]).then(async brain => {
      if (brain === undefined) timeouts++;
      await save(g0.id, brain ?? null);
    }));
  }
  await Promise.all(results);
  const left = all.length - written.length;
  d.ports.authorSignal?.({
    at: d.now.toISOString(), stage: 'author', cap: width, inflight: inflight.size,
    waiting: Math.max(left, all.length - width),
    done: written.length - timeouts, refused: timeouts ? { 'author-timeout': timeouts } : {},
    waitMinutes: all.flatMap(g => queueAgeMinutes(d.now.getTime(), g.at)),
  });
  return written.length ? { outcome: 'ok', written, ...(left > 0 ? { left } : {}), ...(stopped ? { slotsHeld: inflight.size } : {}) } : { outcome: 'none', ...(stopped ? { slotsHeld: inflight.size } : {}) };
}

/** FLEET-GOAL-SPLIT-CORE-EDGE: a big contract goal (goal-size.yaml core_edge_split) is written as ONE core goal — every core row ⊕
 *  universe ⊕ the kept edges · each remaining user-path edge goes to the cell door as a P2 edge cell (one the door refuses stays in the
 *  core goal) · every other remaining edge is dropped. One `core-edge-split` event says what went where. */
export function splitBigGoal(d: Pick<ConductorDeps, 'dir' | 'now' | 'runId' | 'ports'>, g: GoalRow, contract: GoalContract, p: CoreEdgeSplitPolicy): GoalContract {
  const plan = planCoreEdgeSplit({ id: g.id, version: g.version, kind: g.kind, title: g.title, done: g.done, ...(g.files ? { files: g.files } : {}), contract }, p);
  if (!plan.split) return contract;
  const registered = new Set<string>();
  const refused: string[] = [];
  for (const cell of plan.cells) {
    let r: 'added' | 'exists' | false = false;
    try { r = d.ports.cellAdd?.(cell) ?? false; } catch { r = false; }
    if (r) registered.add(cell.id); else refused.push(cell.id);
  }
  const next = coreContract(contract, plan, registered);
  event(d as ConductorDeps, { kind: 'core-edge-split', cell: g.id, reasons: plan.reasons, edgeCells: [...registered], refused,
    kept: next.edges.map(e => e.id), dropped: plan.drop.map(e => e.id) });
  return next;
}

// ── verify ──────────────────────────────────────────────────────────────────────────────────────────────────────────
export function nodeVerify(d: ConductorDeps): Out {
  const l = readLedger(d);
  // Migrate incidents opened before affected goals were recorded, before verification clears rejection evidence.
  const tracked = { ...(l.rejectIncidentGoals ?? {}) };
  for (const g of Object.values(l.goals)) if (g.rejected) {
    const key = `fleet-goal-refused:${createHash('sha256').update(g.rejected.cause).digest('hex').slice(0, 12)}`;
    if (l.rejectIncidents?.[key]) tracked[key] = [...new Set([...(tracked[key] ?? []), g.id])];
  }
  l.rejectIncidentGoals = tracked;
  const pass: string[] = []; const fail: string[] = [];
  for (const g of Object.values(l.goals).filter(x => x.status === 'written')) try {
    // Restore only omitted canonical data; never invent evidence or replace the owner's instructions.
    if (g.contract && g.goal && !/^## CONTRACT\s*$/m.test(g.goal)) {
      const repaired = `${g.goal.trimEnd()}\n\n${contractDocumentBlock(contractFor(g.id, g.contract, d.policy))}\n`;
      if (verifyGoal(g.id, repaired, d.policy).length === 0) {
        g.goal = repaired;
        event(d, { kind: 'goal-contract-restored', id: g.id, source: 'board-contract' });
      }
    }
    const errors = verifyGoal(g.id, g.goal ?? '', d.policy);
    if (errors.length === 0) { delete g.rejected; g.status = 'verified'; g.progressAt = d.now.toISOString(); pass.push(g.id); continue; }
    g.status = 'card'; g.why = `goal contract: ${errors.join(' · ')}`; fail.push(g.id);
    g.rejected = { at: d.now.toISOString(), cause: refusalCause(g, errors) };
    event(d, { kind: 'goal-rejected', id: g.id, errors });
  } catch (error) { event(d, { kind: 'goal-error', at: 'verify', goal: g.id, error: String(error).slice(0, 300) }); }   // it stays written; the others are judged
  settleRejections(d, l, new Set(fail));
  saveLedger(d, l);
  return { outcome: pass.length ? 'pass' : 'fail', pass, fail };
}

/** Why verify refused a goal, without the names that differ per goal: this goal's own id and the id its contract carries, as they are
 *  written. Names are never guessed by their shape (`OTHER` looks like any word). */
function refusalCause(g: GoalRow, errors: readonly string[]): string {
  const contract = contractFromDocument(g.goal ?? '');
  const names = new Set([g.id, g.contract?.goal, 'value' in contract ? contract.value.goal : undefined].filter((n): n is string => !!n));
  return [...names].sort((a, b) => b.length - a.length)
    .reduce((text, name) => text.replace(new RegExp(`(?<![A-Za-z0-9_-])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9_-])`, 'g'), '*'), errors.join(' · '));
}

/** One cause that verify gave to several goals inside the window → one incident to its owner (another refusal merges into it) · a cause
 *  closes only when every affected goal verifies. Without it a refused goal is only a card nobody reads. */
function settleRejections(d: ConductorDeps, l: Ledger, fresh: ReadonlySet<string>): void {
  const { after, windowHours, owner, severity } = d.policy.verify.rejected;
  const held = new Map<string, { cause: string; ids: string[] }>();
  for (const g of Object.values(l.goals)) {
    if (!g.rejected || (g.status !== 'card' && g.status !== 'carded') || minutesSince(d.now, g.rejected.at) > windowHours * 60) continue; // not-policy: unit conversion
    const key = `fleet-goal-refused:${createHash('sha256').update(g.rejected.cause).digest('hex').slice(0, 12)}`;
    const row = held.get(key) ?? { cause: g.rejected.cause, ids: [] };
    row.ids.push(g.id); held.set(key, row);
  }
  const due = [...held].filter(([key, r]) => r.ids.length >= after && (!l.rejectIncidents?.[key] || r.ids.some(id => fresh.has(id))));
  const over = Object.entries(l.rejectIncidents ?? {}).filter(([key]) => {
    const ids = l.rejectIncidentGoals?.[key] ?? Object.values(l.goals).filter(g => g.rejected && `fleet-goal-refused:${createHash('sha256').update(g.rejected.cause).digest('hex').slice(0, 12)}` === key).map(g => g.id);
    return ids?.length && ids.every(id => {
      const g = l.goals[id];
      return g && !g.rejected && ['verified', 'placed', 'ship', 'done'].includes(g.status);
    });
  });
  if (!due.length && !over.length && Object.keys(l.rejectIncidents ?? {}).every(key => l.rejectIncidentGoals?.[key]?.length)) return;
  const open = { ...(l.rejectIncidents ?? {}) };
  const incidentGoals = { ...(l.rejectIncidentGoals ?? {}) };
  for (const [key] of Object.entries(open)) {
    const matching = Object.values(l.goals).filter(g => g.rejected && `fleet-goal-refused:${createHash('sha256').update(g.rejected.cause).digest('hex').slice(0, 12)}` === key).map(g => g.id);
    if (matching.length) incidentGoals[key] = [...new Set([...(incidentGoals[key] ?? []), ...matching])];
  }
  try {
    const io = d.ports.incidents?.();
    if (!io) return;
    const by = d.policy.cards.from;
    for (const [key, r] of due) {
      const ids = r.ids.slice(0, 20);
      const made = raise(io, { key, owner, severity, by, actionRequired: true, refs: ids.map(id => `cell:${id}`),
        detail: `the fleet conductor refused ${r.ids.length} goals within ${windowHours} h for one cause, so none of them was placed: ${r.cause.slice(0, 400)}. Goals: ${ids.join(' ')}` }, d.now);
      if (made.outcome === 'refused') event(d, { kind: 'goal-refused-incident-failed', key, error: made.error });
      else { open[key] = r.cause; incidentGoals[key] = [...new Set([...(incidentGoals[key] ?? []), ...r.ids])]; }
    }
    for (const [key, cause] of over) {
      const resolved = resolveIncident(io, key, { by, why: `all affected goals verified after correction: ${cause.slice(0, 200)}` }, d.now);
      if (resolved?.state === 'resolved') { delete open[key]; delete incidentGoals[key]; }
    }
  } catch (error) { event(d, { kind: 'goal-refused-incident-failed', error: String(error) }); }   // the goals' own verdicts stand without it
  l.rejectIncidents = open;
  l.rejectIncidentGoals = incidentGoals;
}

// ── place (the one placement port) ──────────────────────────────────────────────────────────────────────────────────
type ExecutionPlan = {
  run: string;
  paths: Record<HostClass, Record<string, ExecutionPath>>;
  subagentShare?: number;
  /** hosts whose missions HQ cannot hear: no new mission goes there */ limited: Record<string, true>;
};

const executionPlanPath = (d: ConductorDeps): string => d.ledgerFile ? `${d.ledgerFile}.execution` : join(d.dir, 'execution.json');
/** A body that may call its brain now. One that answered (`splitPending`, `shipping`) calls nothing more, whatever HQ still does with its answer. */
const usesBrain = (b: Pick<BatchRow, 'state' | 'shipping' | 'splitPending'>): boolean => b.state === 'placed' && !b.shipping && !b.splitPending;
/** Batches still running, by the subscription account they were sent on. */
export function runningByAccount(batches: readonly Pick<BatchRow, 'state' | 'account' | 'brain' | 'shipping' | 'splitPending'>[]): Record<string, number> {
  const n: Record<string, number> = {};
  for (const b of batches) if (usesBrain(b) && b.account && b.brain?.payer) n[`${b.brain.payer}:${b.account}`] = (n[`${b.brain.payer}:${b.account}`] ?? 0) + 1;
  return n;
}
/** Goals running now per payer, and per `<payer>@<host>`, in missions or in capsules. */
export function runningInBody(batches: readonly Pick<BatchRow, 'state' | 'host' | 'brain' | 'executionPath' | 'goals' | 'shipping' | 'splitPending'>[], body: 'mission' | 'capsule'): Record<string, number> {
  const n: Record<string, number> = {};
  for (const b of batches) if (usesBrain(b) && b.brain?.payer && (b.executionPath === 'mission') === (body === 'mission')) for (const k of [b.brain.payer, `${b.brain.payer}@${b.host}`]) n[k] = (n[k] ?? 0) + b.goals.length;
  return n;
}
const usesRelay = (b: BatchRow): boolean =>
  b.executionPath === 'mission' && (b.missionDoor === 'relay' || (!b.missionDoor && b.ship === true));

/** A failure of HQ itself (ship.hq_fault): the caller keeps the work waiting, the owner gets one mail an hour. */
function hqFault(d: ConductorDeps, detail: string, first: string, row: Record<string, unknown> & { kind: string }): boolean {
  if (/^fetch:.*\bgit-upload-pack\b/i.test(detail)) return false;
  const { owner, patterns } = d.policy.ship.hqFault;
  if (!patterns.some(p => p.test(detail))) return false;
  const why = detail.slice(0, 300);
  const mailed = d.ports.mail(`hq-ship-fault:${d.now.toISOString().slice(0, 13)}`, d.policy.cards.from, owner,
    `[FLEET-CONDUCTOR · HQ cannot reach GitHub] ${why}. Finished goals wait with their work kept; no try is counted. First: ${first}. They go on by themselves once HQ works.`);
  event(d, { ...row, owner, mailed, detail: why });
  return true;
}
type PrViews = Map<number, NonNullable<ReturnType<ConductorPorts['prView']>>>;
/** HQ could not read the PR a finished goal names: «not read» is not «not there», so the batch waits and is read again next tick. */
function prUnread(d: ConductorDeps, b: BatchRow, goal: string, pr: number, views: PrViews, said?: string): boolean {
  const { owner, prAbsent, readWaitMin } = d.policy.ship.hqFault;
  const view = d.ports.prView?.(pr);
  if (view) views.set(pr, view);   // the judgement below uses this answer, not a second read that may fail
  // Only GitHub's own words say a PR is not there; a failure without a word, or an answer that does not read, is «not read».
  const why = d.ports.prViewFault?.()?.trim() || 'no readable answer';
  if (view || prAbsent.test(why)) { delete b.unread; return false; }
  const since = b.unread?.since ?? d.now.toISOString(), times = (b.unread?.times ?? 0) + 1;
  b.unread = { since, times, why: why.slice(0, 200), ...(said ? { said } : {}) };
  const row = { batch: b.id, host: b.host, cell: goal, pr, since, times };
  if (minutesSince(d.now, since) < readWaitMin) {
    if (!hqFault(d, why, `${goal} (PR #${pr})`, { kind: 'mission-harvest-held', ...row })) event(d, { kind: 'mission-harvest-held', ...row, owner, detail: why.slice(0, 300) });
    return true;
  }
  const mailed = d.ports.mail(`unread-pr:${b.id}:${times}`, d.policy.cards.from, owner, `[FLEET-CONDUCTOR] ${goal} finished with PR #${pr}, and HQ could not read it for ${readWaitMin} min (${times} tries): ${why.slice(0, 300)}. The goal is judged without the PR now.`);
  event(d, { kind: 'mission-harvest-unread', ...row, owner, mailed, detail: why.slice(0, 300) });
  return !mailed;   // no owner knows yet: held, and told on the next tick
}
export const UNREAD_PR = 'mission PR/head could not be verified: ';
/** Goals that were charged for a PR HQ could not read: once GitHub answers and the PR stands as reported, it goes to its pregate. */
export function reclaimUnreadPrs(d: ConductorDeps, l: Ledger, queued: number[]): void {
  for (const g of Object.values(l.goals)) {
    if (!g.summary?.includes(UNREAD_PR) || g.pr || !['failed', 'autopsy', 'card', 'carded', 'verified'].includes(g.status)) continue;
    // The unread marker is prepended to the first line, which may itself be CHILD_RESULT.
    const cr = childResultOf(g.summary.split(/\n|(?=CHILD_RESULT\s)/).map(x => x.trim()).filter(x => x.startsWith(`CHILD_RESULT ${g.id} `)).at(-1) ?? '');
    // FLEET-PLACE-IN-TWO-MINUTES (12-22: 111 such goals, most of PRs merged or closed days ago, cost every harvest over 80 s of gh
    // views before a freed seat could be filled). A definite answer is kept; only a PR GitHub did not show is asked for again.
    if (!cr?.pr || !cr.head || repairPrOf(g.id, d.policy)) continue;
    const report = `${cr.pr}@${cr.head}`;
    if (g.unreadPrSettled === report) continue;
    const pr = d.ports.prView(cr.pr);
    if (!pr) continue;
    if (pr.state !== 'OPEN' || !pr.head.startsWith(cr.head)) { g.unreadPrSettled = report; continue; }
    recordOutput(l, g, cr.pr, pr.head, false);
    queuePregate(d, l, g, cr, queued);
    event(d, { kind: 'unread-pr-reclaimed', cell: g.id, pr: cr.pr, head: pr.head });
  }
}

function missionResult(summary: string, batch: BatchRow, goalId: string): ChildResult | null {
  // FLEET-CONDUCTOR-PIN-AND-MISSION-RESULT: the last CHILD_RESULT line of the reply (a note after it no longer hides the PR —
  // 12-11 #45328 came back «[#45328](url) · …» with no line and was carded unclassified)
  // Codex also answers on one line, or with a written «\n» (12-22 #49299, #51224: delivered and counted as failures).
  if (!usesRelay(batch)) return childResultOf(summary.replaceAll('\\n', '\n').split(/(?:^|\s)(?=CHILD_RESULT \S+ pr=)/).filter(part => part.startsWith('CHILD_RESULT ')).at(-1)?.split('\n')[0] ?? '');
  // The worker writes the first line from HQ's verified receipt. SimKit evidence may follow in the model's answer.
  const receipt = /^https?:\/\/[^\s]+\/pull\/(\d+) · ([a-f0-9]{40})(?:\r?\n|$)/.exec(summary);
  return receipt ? childResultOf(`CHILD_RESULT ${goalId} pr=${receipt[1]} head=${receipt[2]}\n${summary}`) : null;
}
/** FLEET-NO-PUSH-FOREIGN-PR: the push right of a repair goal, read once per tick and only for a goal about to be placed (one gh
 *  view each · src/kit/fleet-conductor/foreign-pr.ts). A PR on hq-lane with a receipt at its head (or no longer open) is carded
 *  with the reason. A PR that cannot be read waits for the next tick (null): an unknown owner is never pushed to. */
function foreignPrRights(d: ConductorDeps, l: Ledger) {
  const targets = new Map<string, GatewayRepair>();
  const rights = new Map<string, { r: PushRight | null; head?: string; title?: string; labels?: readonly string[] }>();
  const carded: string[] = [];
  let lane: string | null | undefined;
  const read = (g: GoalRow, pr: number): { r: PushRight | null; head?: string; title?: string; labels?: readonly string[] } => {
    // One question to GitHub for each waiting repair took the placing time, and none was answered while GitHub refused (12-23 16:05: 19
    // of 19). The launch script refuses a head that moved after the list was read.
    let listed: ReturnType<ConductorPorts['prView']> = null;
    try { listed = d.listedPr?.(pr) ?? null; } catch { /* asked one by one below */ }
    const v = listed ?? d.ports.prView?.(pr) ?? null;
    const facts: RepairPrFacts | null = v && typeof v.branch === 'string' && typeof v.title === 'string'
      ? { state: v.state, head: v.head, branch: v.branch, title: v.title, labels: v.labels ?? [], idleHours: () => idleHours(d, { pr, branch: v.branch!, head: v.head, title: v.title!, labels: v.labels ?? [] }) } : null;
    if (!facts) { event(d, { kind: 'foreign-pr-unread', cell: g.id, pr }); return { r: null }; }
    if (lane === undefined) lane = d.ports.hqLaneText ? d.ports.hqLaneText() : '';
    // an unreadable lane says nothing about a receipt — hold (never push on an unknown) and judge again next tick
    if (lane === null) { event(d, { kind: 'foreign-pr-lane-unread', cell: g.id, pr }); return { r: null }; }
    const left = v?.isDraft || v?.isCrossRepository !== false ? undefined : l.orphanArchives?.[g.id]?.at(-1)?.head;
    const r = repairPushRight(pr, facts, lane ? hqLaneHead(lane, pr) : null, d.policy.foreignPr, left);
    if (r.right === 'refuse') {
      g.status = 'carded'; g.why = `FLEET-NO-PUSH-FOREIGN-PR: ${r.why}`; g.summary = g.why;
      event(d, { kind: 'foreign-pr-refused', cell: g.id, pr, why: r.why });
      carded.push(g.id);
    }
    if (r.right !== 'refuse' && v?.isCrossRepository === false && facts.branch !== d.policy.ship.base &&
        /^[a-f0-9]{40}$/.test(facts.head) && d.ports.hqLaneText)
      targets.set(g.id, { pr, branch: facts.branch, head: facts.head, ...(left === facts.head ? { adopted: true } : {}),
        ...(r.right === 'proposal' ? { proposal: r.proposal } : r.idle ? { idle: true } : {}) });
    return { r, head: facts.head, title: facts.title, labels: facts.labels };
  };
  const at = (g: GoalRow) => {
    const pr = repairPrOf(g.id, d.policy);
    if (!pr) return null;
    let x = rights.get(g.id);
    if (!x) { x = read(g, pr); rights.set(g.id, x); }
    return x;
  };
  return { target(g: GoalRow) { at(g); return targets.get(g.id); },
    rightOf: (g: GoalRow) => at(g)?.r ?? null, named: (g: GoalRow) => ({ title: at(g)?.title ?? '', labels: at(g)?.labels ?? [] }), head: (g: GoalRow) => at(g)?.head, blockedKnown: (g: GoalRow) => { const x = rights.get(g.id); return !!x && (x.r ?? { right: 'refuse' }).right === 'refuse'; }, carded };
}

export function postProposalComment(d: ConductorDeps, p: ProposalRow, head: string): boolean {
  if (!p.proposalPr) return false;
  let ok = false;
  try { ok = d.ports.prComment?.(p.pr, proposalComment(d.policy.foreignPr, { pr: p.pr, proposalPr: p.proposalPr, proposal: p.proposal, owner: p.owner, head })) ?? false; } catch { ok = false; }
  p.commented = ok;
  return ok;
}

export function reportForeignHeadMoved(d: ConductorDeps, b: BatchRow, cellId: string, p: ProposalRow, ownerHead: string, log: (row: Record<string, unknown>) => void = row => event(d, row)): boolean {
  const baseline = b.repairHeads?.[cellId];
  if (!baseline || ownerHead === baseline) return false;
  if (p.headMovedNotified !== ownerHead) {
    log({ kind: 'foreign-pr-head-moved', cell: cellId, pr: p.pr, from: baseline, to: ownerHead, batch: b.id });
    let ok = false;
    try { ok = d.ports.prComment?.(p.pr, headMovedComment({ pr: p.pr, owner: p.owner, from: baseline, to: ownerHead, cell: cellId, batch: b.id })) ?? false; } catch { ok = false; }
    p.headMovedNotified = ownerHead;
    p.headMovedFrom = baseline;
    p.headMovedCommented = ok;
  } else if (p.headMovedCommented === false) {
    let ok = false;
    try { ok = d.ports.prComment?.(p.pr, headMovedComment({ pr: p.pr, owner: p.owner, from: p.headMovedFrom ?? baseline, to: ownerHead, cell: cellId, batch: b.id })) ?? false; } catch { ok = false; }
    p.headMovedCommented = ok;
  }
  return true;
}

/** FLEET-NO-PUSH-FOREIGN-PR: the launch-script lines that install the pre-push hook in the mission work dir and point every git the
 *  mission runs in that checkout at it (core.hooksPath in the checkout's own git config). */
export function missionPushGuardLines(guard: PushGuard): string[] {
  if (!/^[0-9a-f]{40}$/.test(guard.head)) throw new Error('push guard: head must be a full sha');
  return [
    // the checkout must sit on the head the right was judged on — an owner push in between = refuse, the next tick judges again
    `[ "$repair_head" = ${guard.head} ] || { echo "FLEET-NO-PUSH-FOREIGN-PR: #${guard.pr} head moved since placement" >&2; exit 1; }`,
    'mkdir -p "$w/hooks" "$w/bin" || exit 1',
    `printf '%s' ${shellQuote(prePushHook(guard.branch, guard.pr, guard.owner, guard.proposal))} > "$w/hooks/pre-push" || exit 1`,
    'chmod +x "$w/hooks/pre-push" || exit 1',
    `printf '%s' ${shellQuote(gitPushWrapper(guard.branch, guard.pr, guard.owner, guard.proposal))} > "$w/bin/git" || exit 1`,
    `printf '%s' ${shellQuote(ghApiWrapper(guard.branch, guard.pr, guard.owner))} > "$w/bin/gh" || exit 1`,
    `printf '%s' ${shellQuote(sshPushWrapper(guard.branch, guard.pr, guard.owner))} > "$w/bin/ssh" || exit 1`,
    'chmod +x "$w/bin/git" "$w/bin/gh" "$w/bin/ssh" || exit 1',
    'export PATH="$w/bin:$PATH"',
    // in the checkout's own config, not GIT_CONFIG_*: `eln mission run` (missionChildEnv) drops env keys outside its allow list,
    // so an env-only hooksPath never reached the agent's git (review r3 core FLEET-NO-PUSH-FOREIGN-PR-ENV-REACHES-AGENT)
    // $w/tree is a linked worktree of the host's fleet checkout (fleetMissionCheckoutScript) — per-worktree config, so another
    // mission on the same checkout never inherits (or overwrites) this guard
    // FLEET-SPOT-WORKTREE-BARE: never enable the extension while the shared config still says core.bare=true
    ...enableWorktreeConfigShellLines('-C "$w/tree"'),
    'git -C "$w/tree" config --worktree core.hooksPath "$w/hooks" || exit 1',
  ];
}

/** The mission launch script, exactly as the live launch runs it: checkout → cancel check → (proposal) push guard → agent → receipt.
 *  FLEET-NO-PUSH-FOREIGN-PR: exported so the scene runs this same script with only the checkout source (GitHub) and the agent
 *  (`eln mission run`) replaced — the guard and its order come from here, not from a copy in the test. */
export function missionLaunchScript(o: { pathEnv: string; work: string; checkout: string; guard?: PushGuard | null; command: string; startCommit?: string }): string {
  return [
    o.pathEnv,
    `w=${o.work}`,
    o.checkout,
    '[ ! -e "$w/cancel" ] || exit 1',
    // a proposal mission runs with a pre-push hook that refuses the owner's branch (every git the mission spawns inherits
    // core.hooksPath from the checkout's config)
    ...(o.guard ? missionPushGuardLines(o.guard) : []),
    capsulePushSetup(),
    // The push check compares with the main this checkout was built on. Main keeps landing while the body works, and any fetch moves the
    // tracking ref that all worktrees of this host share. A smart-merge of a newer main into the repair head must not move that pin:
    // the diff is still measured from the main the repair was built on (FU-RECOVERY-7C22F36E47EE96DD68E4-1899).
    'if [ -n "${repair_head:-}" ]; then printf "%s\\n" "$repair_head" > "$dir/repair-head" && { [ -s "$dir/repair-base" ] || git -C "$w/tree" merge-base HEAD refs/remotes/origin/main > "$dir/repair-base"; } || exit 1; ln -s "$w" "$dir/mission" || exit 1; fi',
    o.command,
    ...(o.startCommit ? [`START_COMMIT=${shellQuote(o.startCommit)} bun -e 'const p=process.argv[1], r=await Bun.file(p).json(); r.startCommit=process.env.START_COMMIT; await Bun.write(p, JSON.stringify(r));' "$w/receipt.tmp" || exit 1`] : []),
    'mv "$w/receipt.tmp" "$w/receipt.json"',
  ].join('\n');
}

const yieldSince = (d: Pick<ConductorDeps, 'now' | 'policy'>): string => new Date(d.now.getTime() - d.policy.yield.windowMin * 60_000).toISOString();
const prYieldSince = (d: Pick<ConductorDeps, 'now' | 'policy'>): string => new Date(d.now.getTime() - d.policy.yield.prWindowMin * 60_000).toISOString();

/** Normalize a repair-diff-refused summary to its underlying cause so one cause registers one cell. */
export function repairDiffRefusedCause(summary: string): string {
  const s = summary.replace(/\s+/g, ' ').trim();
  if (s.includes('git merge-base --is-ancestor')) return 'git merge-base --is-ancestor';
  if (s.includes('git diff')) return 'git diff';
  if (s.includes('outside target')) return 'outside target';
  if (s.includes('invalid repair head')) return 'invalid repair head';
  return s.replace(/^.*?Repair diff refused(?: for [0-9a-f]{40} at [0-9a-f]{40})?:?\s*/i, '').replace(/\b[0-9a-f]{40}\b/gi, '<sha>').trim() || 'repair-diff-refused';
}

export function nodeExecution(d: ConductorDeps): Out {
  const l = readLedger(d);
  const kpi = schedulerKpi(d, l); event(d, kpi);
  for (const proposal of kpi.proposals) event(d, proposal);
  const batches = Object.values(l.batches);
  const rates = executionYield(batches, prYieldSince(d), 'pr', d.now.toISOString());
  const previous = readJson<ExecutionPlan | null>(executionPlanPath(d), null);
  const ready = Object.values(l.goals).filter(g => g.status === 'verified');
  const share = ready.length ? ready.filter(g => schedulerRank(d, g) < 3).length / ready.length : 0;
  const plan: ExecutionPlan = { run: d.runId, subagentShare: share, paths: { local: {}, spot: {} }, limited: {} };
  // SILENT-MISSION-CLOSES-ITS-HOST: two missions that worked on one spot for over 40 minutes without a line closed every spot to missions, and 370
  // of 435 waiting goals had no place (12-24). A mission HQ reads as running is not silent (its deadline ends it), and a silent one closes its own host.
  const silentOn = new Map<string, BatchRow[]>(), heard = (b: BatchRow): string => [b.at, b.lastReplyAt, b.heardAt].filter((x): x is string => !!x).reduce((a, z) => Date.parse(z) > Date.parse(a) ? z : a);
  for (const b of batches) if (b.executionPath === 'mission' && b.state === 'placed' && !b.unread && !b.shipping && minutesSince(d.now, heard(b)) >= d.policy.yield.noReplyMin) silentOn.set(b.host, [...(silentOn.get(b.host) ?? []), b]);
  for (const host of new Set([...silentOn.keys(), ...Object.keys(previous?.limited ?? {}).filter(h => previous!.limited[h] === true)])) {
    const silent = silentOn.get(host) ?? [], limited = silent.length >= d.policy.yield.maxSilentMissions;
    if (limited) plan.limited[host] = true;
    if (limited || previous?.limited[host]) event(d, { kind: 'execution-inspector', host, limited, why: 'missions past no-reply threshold', batches: silent.map(b => b.id) });
  }
  const kinds = new Set(Object.values(l.goals).filter(g => g.status === 'verified').map(g => g.kind));
  for (const hostClass of ['local', 'spot'] as const) {
    for (const kind of new Set([...kinds, ...Object.keys(rates[hostClass]), ...Object.keys(previous?.paths[hostClass] ?? {})])) {
      const prior = previous?.paths[hostClass][kind];
      const pick = preferredExecution(rates[hostClass][kind], prior, d.policy.yield);
      plan.paths[hostClass][kind] = pick.path;
      if (pick.path !== prior) event(d, { kind: 'execution-preference', hostClass, goalKind: kind, from: prior, ...pick });
    }
  }
  writeJson(executionPlanPath(d), plan);
  return { outcome: 'ok', ...plan };
}

function recordGoalOutcome(l: Ledger, id: string, ok: boolean, shape: string | undefined, at: string, window: number): void {
  const rows = l.recentOutcomes ?? (l.recentOutcomes = []);
  rows.push({ id, ok, ...(shape ? { shape } : {}), at });
  const keep = Math.max(window * 2, 50);
  if (rows.length > keep) l.recentOutcomes = rows.slice(-keep);
}

function syncBreakerState(d: ConductorDeps, l: Ledger) {
  if (d.ledgerFile) return;   // the round says it once, on the ledger itself
  const br = evaluateBreaker(l.recentOutcomes ?? [], d.policy.breaker);
  if (br.tripped && !l.breaker?.open) {
    l.breaker = { open: true, trippedAt: d.now.toISOString(), topShape: br.topShape, failRatio: br.failRatio, carded: true };
    event(d, {
      kind: 'breaker-tripped',
      failRatio: Math.round(br.failRatio * 1000) / 1000,
      failed: br.failed,
      total: br.total,
      topShape: br.topShape,
    });
    d.ports.mail(
      `fleet-breaker:${d.runId}:${br.topShape}`,
      d.policy.cards.from,
      d.policy.cards.to,
      `[FLEET-CONDUCTOR] most recent goals fail (${br.failed}/${br.total} failed, top shape: ${br.topShape}) — launches go on; repair this cause first`,
    );
  } else if (!br.tripped && l.breaker?.open) {
    l.breaker = { open: false };
    event(d, {
      kind: 'breaker-reopened',
      failRatio: Math.round(br.failRatio * 1000) / 1000,
      failed: br.failed,
      total: br.total,
    });
  }
  return br;
}

/** Start these goals now, with every rule of the ordinary placement and none of its reports: the rest of the queue was not looked at. */
export function placeOnly(d: ConductorDeps, only: ReadonlySet<string>): Out {
  const l = readLedger(d);
  return placeTick({ ...d, only }, l, repairStage(l, d.policy, +d.now, dirname(dirname(d.dir))), new Map(), {});
}
/** Starts named goals of one ledger copy side by side (12-24 09:03: a real reclaim used 52 of its 142 seconds for one start, and a second goal would
 *  have stood behind it). The choice of the server is made one after the other on the same copy and the same answers, so no seat is given twice.
 *  The starts themselves run at the same time, one at a time per server. Returns true, or why nothing took the goal. It throws when nobody knows
 *  whether the body is there. A server where another body is still starting after `lineSec` is left for the next one. `was` = the batch the goal comes from. */
export function sideStarter(d: ConductorDeps, lineSec: number): (goal: string, was: string) => Promise<true | string> {
  const { ports, pass } = askedOnce(d.ports, d.policy.placement.loadMaxAgeMin * 60_000, d.relaysAhead);
  return async (goal, was) => {
    const at = (): ConductorDeps => ({ ...d, now: new Date(d.ports.clock?.() ?? Date.now()) }), began = Date.now(), spent = new Map<string, number>(), refused = new Set<string>();
    const left: ConductorPorts = { ...timedPorts(ports, spent, new Map()), hosts: (...a) => ports.hosts(...a).filter(h => !refused.has(h)) };
    let chooseMs = 0, lineMs = 0, startMs = 0, tries = 0, why = '';
    try {
      for (; tries < SIDE_TRIES; tries++) {
        const l = readLedger(d), g = l.goals[goal];
        if (g?.status !== 'verified') return `it is ${g?.status ?? 'gone'}`;
        if (g.batch !== was) { g.batch = was; saveLedger(d, l); }   // a server refused it: the next start leaves its trace under the same name
        const from = Date.now(), out = placeOnly({ ...at(), pass, deferLaunch: true, ports: left }, new Set([goal]));
        chooseMs += Date.now() - from;
        const job = (out.queuedLaunches as LaunchJob[] | undefined)?.[0];
        if (!job) { const now = readLedger(d).goals[goal]; return `${why}no server took it: ${now?.wait?.why ?? now?.why ?? out.why ?? ''}`; }
        const line = Date.now();
        while ((startingAt.has(job.host) || (!!job.seedRepair && startingRepairs.size >= Math.max(1, d.policy.placement.repairStartsMax))) && Date.now() - line < lineSec * 1000) await new Promise(r => setTimeout(r, 50));   // wait: one start at a time per server and few repairs sent at once; its end is seen at the next look, `lineSec` ends the wait
        lineMs += Date.now() - line;
        if (startingAt.has(job.host) || (!!job.seedRepair && startingRepairs.size >= Math.max(1, d.policy.placement.repairStartsMax))) {
          applyLaunchResult(at(), job, { ok: false, notStarted: true, moved: true, detail: 'another body is still starting there' });
          refused.add(job.host); why = `another body is still starting on ${job.host} · `;
          continue;
        }
        startingAt.add(job.host);
        if (job.seedRepair) startingRepairs.add(job.batchId);
        const go = Date.now();
        let res: LaunchAnswer;
        try { res = d.launchInChild ? await launchInChild(launchFilePath(d, job.batchId), launchStaleMs(d)) : await runLaunchJob(at(), job); }
        finally { startingAt.delete(job.host); startingRepairs.delete(job.batchId); startMs += Date.now() - go; }
        if (!res.result.ok && res.result.unsure) { ownLaunch(d, job.batchId, 0); throw new Error(`the start on ${job.host} did not say whether it happened: ${res.result.detail.slice(0, 200)}`); }
        const said = applyLaunchResult(at(), job, res.result, res.tookMs);
        if (said === 'stale') throw new Error(`the start on ${job.host} was lost from this ledger`);
        if (said !== 'refused') return true;
        refused.add(job.host); why = `${job.host} refused it (${res.result.detail.slice(0, 80)}) · `;
      }
      return why;
    } finally {
      event(at(), { kind: 'side-start', goal, tries: tries + 1, chooseMs, lineMs, startMs, tookMs: Date.now() - began,
        spentMs: Object.fromEntries([...spent].filter(([, ms]) => ms >= 500).sort((x, y) => y[1] - x[1]).slice(0, 12)) });
    }
  };
}
const SIDE_TRIES = 3; // not-policy: servers a goal of a leaving one is offered at once; then the ledger's turn has it

/** The ports, with the time each took by itself: `<port>` or `<port> <host>`. A port that calls another keeps the time, and the relay lease inside
 *  it is named as well. `asks` counts the questions, so a repeated one shows as such. */
function timedPorts(ports: ConductorPorts, spent: Map<string, number>, asks: Map<string, number>): ConductorPorts {
  let inside = 0;
  return Object.fromEntries(Object.entries(ports).map(([name, port]) => [name, typeof port !== 'function' ? port : (...args: unknown[]) => {
    const top = inside++ === 0, lease = name === 'prepareRelayMission', from = Date.now();
    if (lease || name === 'missionBrain' || name === 'resourceRoom') asks.set(name, (asks.get(name) ?? 0) + 1);
    try { return (port as (...a: unknown[]) => unknown).apply(ports, args); }
    finally {
      inside--;
      const ms = Date.now() - from, key = !top ? `${name} within` : /^(?:launch|installedVersions|missionBrain|missionAvailable|prepareRelay|seedRepair|capsulePreflight)/u.test(name) ? `${name} ${typeof args[0] === 'string' ? args[0] : (args[0] as { host?: string } | undefined)?.host ?? ''}`.trim() : name;
      if (ms) spent.set(key, (spent.get(key) ?? 0) + ms);
    }
  }])) as unknown as ConductorPorts;
}
let launchTicketSeq = 0;
function writeLaunchFile(d: Pick<ConductorDeps, 'dir'>, job: LaunchJob): string {
  const file = launchFilePath(d, job.batchId);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(job), { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, file);
  return file;
}
const isPromise = <T>(v: unknown): v is Promise<T> => !!v && typeof (v as { then?: unknown }).then === 'function';

function finishMissionLaunch(d: ConductorDeps, batchId: string, host: string, launched: { ok: true; id?: string; pending?: true } | { ok: false; detail: string; notStarted?: true }): LaunchJobResult {
  if (!launched.ok) return launched;
  let missionId = launched.id, missionVerifiedAt: string | null = null, why = 'mission status unavailable';
  try {
    const status = launched.pending ? null : d.ports.readMission?.(host, batchId, missionId);
    if (launched.pending) why = 'mission receipt unavailable';
    else if (status && 'status' in status) {
      missionId = status.id ?? missionId;
      if (missionId && (status.status === 'running' || status.status === 'done')) {
        missionVerifiedAt = d.now.toISOString();
        why = `mission ${status.status}`;
      } else why = status.status === 'failed' ? status.summary : 'mission receipt unavailable';
    } else if (status && 'unreachable' in status) why = status.unreachable;
  } catch (e) { why = e instanceof Error ? e.message : String(e); }
  return { ok: true, detail: why, missionId, missionVerifiedAt, missionStatusWhy: why };
}

/** SPOT-STARTS-FROM-TODAYS-MAIN: in front of a start on a spot its copy of main is moved up to HQ's. A repair of main starts from that main, and
 *  not at all where its own report is missing. */
function onTodaysMain(d: ConductorDeps, job: LaunchJob): LaunchJob | LaunchJobResult {
  if (job.market === 'local' || !d.ports.freshMain) return job;
  const main = job.missionArgs ? repairsMain(job.missionArgs.scoped?.id ?? /\b(?:CHILD_RESULT|CAPSULE_SHIP) ([A-Za-z0-9._-]+)/.exec(job.missionArgs.goal)?.[1] ?? '') : job.capsuleArgs!.goals.some(g => repairsMain(g.id));
  const heads = main ? reportedHeads(job.missionArgs?.goal ?? job.capsuleArgs!.goals.map(g => g.goal).join('\n')) : [];
  let r: FreshMain | null;
  try { r = d.ports.freshMain(job.host, heads); } catch (e) { event(d, { kind: 'spot-main-behind', host: job.host, batch: job.batchId, why: String(e).slice(0, 200) }); return job; }
  if (!r) return job;
  if (r.moved) event(d, { kind: 'spot-main-moved', host: job.host, batch: job.batchId, ...r.moved, to: r.main });
  if (r.why) event(d, { kind: 'spot-main-behind', host: job.host, batch: job.batchId, main: r.main, why: r.why });
  if (r.lacks) return { ok: false, notStarted: true, lacksMain: true, detail: `main on ${job.host} is ${r.main.slice(0, 12)}, without the reported commit ${r.lacks.slice(0, 12)}` };
  // A light body starts from the installed build's commit: for a repair of main that is the wrong main.
  return job.capsuleArgs && r.main !== UNREAD ? { ...job, capsuleArgs: { ...job.capsuleArgs, goals: job.capsuleArgs.goals.map(g => repairsMain(g.id) && !g.pr && !g.base ? { ...g, base: r.main } : g) } } : job;
}

function invokeLaunch(d: ConductorDeps, asked: LaunchJob): LaunchJobResult | Promise<LaunchJobResult> {
  const job = onTodaysMain(d, asked);
  if ('ok' in job) return job;
  let out!: LaunchJobResult | Promise<LaunchJobResult>;
  const run = () => {
    try {
      if (job.missionArgs) {
        const a = job.missionArgs;
        const launched = d.ports.launchMission!(a.host, a.batchId, a.goal, a.launch, a.repairPr, a.guard, a.resume, a.scoped, a.version, a.expectedHead) as ReturnType<NonNullable<ConductorPorts['launchMission']>> | Promise<ReturnType<NonNullable<ConductorPorts['launchMission']>>>;
        out = isPromise(launched) ? launched.then(r => finishMissionLaunch(d, a.batchId, a.host, r)) : finishMissionLaunch(d, a.batchId, a.host, launched);
      } else {
        const a = job.capsuleArgs!;
        if (a.kind === 'child-harness' && !job.splitRoute && !job.proofRoute && d.policy.yield.explorationShare === 0 && !d.policy.yield.forcedCapsule && !!d.ports.launchMission && !!d.ports.missionAvailable) {
          out = { ok: false, notStarted: true, detail: 'capsule launch path disabled (exploration_share=0)' };
        } else {
          out = d.ports.launch(a.host, a.batchId, a.goals, a.env, a.kind, a.version);
        }
      }
    } catch (e) { out = { ok: false, detail: e instanceof Error ? e.message : String(e) }; }
  };
  launchIfOpen(dirname(dirname(d.dir)), run, job.host, true, d.policy.placement.launchTimeoutSec);
  return out;
}

/** The list a pass plans with may be some minutes old. Each pull request is read again right before its body starts, outside the ledger's turn. */
function movedSinceListed(d: ConductorDeps, job: LaunchJob): LaunchJobResult | null {
  for (const { pr, head } of job.listed ?? []) {
    let v: ReturnType<ConductorPorts['prView']> = null;
    try { v = d.ports.prView(pr); } catch { /* unread */ }
    const why = !v ? 'could not be read' : v.state !== 'OPEN' ? `is ${v.state}` : v.head.toLowerCase() !== head.toLowerCase() ? `moved to ${v.head.slice(0, 12)}` : null;
    if (why) return { ok: false, notStarted: true, moved: true, detail: `#${pr} ${why}, so its repair was not started` };
  }
  return null;
}

const CONFLICT_FILES = '__REPAIR_CONFLICT_FILES__';
/** One of `count` places, or who holds them when the time for a start is over: a program that lives and does not end costs one start its turn, not the round. */
async function startLock(d: ConductorDeps, name: string, count: number, runId: string, until: number): Promise<(() => void) | { readonly held: string }> {
  const slots = Array.from({ length: count }, (_, i) => ({ dir: join(d.dir, 'start-locks', name, String(i)), runId }));
  for (;;) {
    for (const slot of slots) if (tryTurn(slot)) return () => endTurn(slot);
    if (Date.now() >= until) return { held: slots.map(s => turnHolder(s)).map(h => h ? `${h.run} (process ${h.pid}, since ${h.at})` : 'a start that just ended').join(' · ') };
    await new Promise(r => setTimeout(r, 100));   // wait: another process starts on this server or sends a repair; it frees the place when it ends, a dead one's place is taken, and `until` ends the wait
  }
}
/** Nothing was started: the goal goes back to the line as it was, and neither it nor the server is blamed. */
const noPlace = (what: string, held: string): LaunchJobResult => ({ ok: false, notStarted: true, moved: true, detail: `not started, ${what} is held by ${held}` });

export async function runLaunchJob(d: ConductorDeps, job: LaunchJob): Promise<{ result: LaunchJobResult; tookMs: number }> {
  const started = d.ports.clock ? d.ports.clock() : Date.now();
  const until = Date.now() + d.policy.placement.launchTimeoutSec * 1000, took = () => (d.ports.clock ? d.ports.clock() : Date.now()) - started;
  const releaseHost = await startLock(d, `host-${encodeURIComponent(job.host)}`, 1, job.batchId, until);
  if (typeof releaseHost !== 'function') return { result: noPlace(`the start on ${job.host}`, releaseHost.held), tookMs: took() };
  try {
    const moved = movedSinceListed(d, job);
    if (moved) return { result: moved, tookMs: (d.ports.clock ? d.ports.clock() : Date.now()) - started };
    let ready = job;
    let seed: LaunchJobResult['seed'];
    let seedMs: number | undefined, seedConcurrent: number | undefined;
    if (job.seedRepair && job.capsuleArgs) {
      let answer: ReturnType<NonNullable<ConductorPorts['seedRepair']>>;
      const releaseSeed = await startLock(d, 'repair', Math.max(1, d.policy.placement.repairStartsMax), job.batchId, until);
      if (typeof releaseSeed !== 'function') return { result: noPlace('every place for sending a repair', releaseSeed.held), tookMs: took() };
      const seedAt = d.ports.clock?.() ?? Date.now();
      seedConcurrent = Array.from({ length: Math.max(1, d.policy.placement.repairStartsMax) }, (_, i) => turnHolder({ dir: join(d.dir, 'start-locks', 'repair', String(i)) })).filter(Boolean).length;
      try { answer = await d.ports.seedRepair!(job.host, job.seedRepair); }
      catch (e) { return { result: { ok: false, notStarted: true, seedRefusal: {}, detail: String(e), seedMs: (d.ports.clock?.() ?? Date.now()) - seedAt, seedConcurrent }, tookMs: (d.ports.clock?.() ?? Date.now()) - started }; }
      finally { releaseSeed(); }
      seedMs = (d.ports.clock?.() ?? Date.now()) - seedAt;
      if (!answer.ok) return { result: { ok: false, notStarted: true, detail: answer.detail, seedRefusal: { later: answer.later, everywhere: answer.everywhere }, seedMs, seedConcurrent }, tookMs: (d.ports.clock ? d.ports.clock() : Date.now()) - started };
      seed = answer;
      const goals = (answer.conflicts?.length ? job.conflictGoals! : job.capsuleArgs.goals).map(g => ({ ...g,
        goal: g.goal.replace(CONFLICT_FILES, answer.conflicts?.join(', ') ?? ''),
        gatewayRepair: { ...job.seedRepair!, ...(answer.start ? { start: answer.start } : {}) } }));
      ready = { ...job, capsuleArgs: { ...job.capsuleArgs, goals, env: { ...job.capsuleArgs.env, ELANOUS_REPAIR_HEAD: answer.start ?? job.seedRepair.head, ELANOUS_REPAIR_BASE: answer.base } } };
    }
    const launched = await invokeLaunch(d, ready);
    const result = seed ? { ...launched, seed, seedMs, seedConcurrent } : launched;
    return { result, tookMs: (d.ports.clock ? d.ports.clock() : Date.now()) - started };
  } catch (e) {
    return { result: { ok: false, detail: e instanceof Error ? e.message : String(e) }, tookMs: (d.ports.clock ? d.ports.clock() : Date.now()) - started };
  } finally { releaseHost(); }
}

/** The starter's own process. It takes the start first and reads the job after: a start that was taken back has no job file any more. */
export async function runLaunchFile(d: ConductorDeps, filePath: string): Promise<LaunchJobResult> {
  const batchId = basename(filePath, '.json');
  if (!ownLaunch(d, batchId)) return { ok: false, unsure: true, detail: 'this start was taken back' };
  if (!existsSync(filePath)) { removeLaunchFiles(d, batchId); return { ok: false, unsure: true, detail: 'this start was taken back' }; }
  return (await runLaunchJob(d, JSON.parse(readFileSync(filePath, 'utf8')) as LaunchJob)).result;
}

type LaunchAnswer = { result: LaunchJobResult; tookMs: number };
const starters = new Set<ReturnType<typeof spawnLaunchChild>>();
/** Ends in time. A starter that ended without its answer may have reached the server, so its result is «unsure», never «refused». */
function launchInChild(filePath: string, staleMs: number): Promise<LaunchAnswer> {
  const started = Date.now();
  return new Promise(done => {
    const child = spawnLaunchChild(filePath);
    starters.add(child);
    const timer = setTimeout(() => { if (child.pid) endLaunchGroup(child.pid); }, staleMs * 0.9); // ends the starter before its reservation is stale
    timer.unref?.();
    const end = (result: LaunchJobResult) => { clearTimeout(timer); starters.delete(child); done({ result, tookMs: Date.now() - started }); };
    let out = '';
    child.stdout.on('data', (chunk: Buffer) => { out += String(chunk); });
    child.on('error', e => end(child.pid ? { ok: false, unsure: true, detail: `launch process: ${String(e).slice(0, 200)}` } : { ok: false, notStarted: true, detail: `launch process: ${String(e).slice(0, 200)}` }));
    child.on('close', (code, signal) => {
      try {
        const r = JSON.parse(lastLineOf(out)) as LaunchJobResult & { error?: string };
        end(typeof r.ok === 'boolean' ? r : { ok: false, unsure: true, detail: `launch process: ${r.error ?? 'no answer'}` });
      } catch { end({ ok: false, unsure: true, detail: `launch process ended without an answer (${signal ?? `exit ${code}`})` }); }
    });
  });
}
/** A window that ends does not wait for its starters: each goes on by itself, and the next pass asks the server about the ones without a result. */
export function leaveStarters(): void {
  for (const child of starters) { child.unref(); (child.stdout as unknown as { unref?: () => void }).unref?.(); }
}
/** `detached` = a group of its own: it outlives the run that reserved, and its ssh ends with it. */
function spawnLaunchChild(filePath: string) {
  return spawn(process.execPath, [import.meta.path, 'launch-one', filePath], { stdio: ['ignore', 'pipe', 'ignore'], detached: true });
}

const newestBuild = (d: ConductorDeps, l: Ledger): string | undefined => versionState(dirname(dirname(d.dir)), Object.values(l.batches)).newest;
function applyLaunchResultToLedger(d: ConductorDeps, l: Ledger, batch: BatchRow, goals: GoalRow[], job: LaunchJob, r: LaunchJobResult, tookMs?: number): 'placed' | 'pending' | 'refused' {
  const { batchId, host } = job;
  delete batch.launching;
  removeLaunchFiles(d, batchId);
  if (r.seedRefusal && job.seedRepair) {
    batch.state = 'refused'; batch.finishedAt = d.now.toISOString();
    for (const g of goals) {
      if (g.status === 'placed' && g.batch === batchId) {
        g.status = 'verified'; delete g.batch; delete g.host;
        Object.assign(g, batch.launchAttribution?.[g.id]);
      }
      const previous = g.seedRefused?.head === job.seedRepair.head ? g.seedRefused.hosts : [];
      const hosts = [...new Set([...previous, host])];
      g.seedRefused = { head: job.seedRepair.head, hosts, ...((r.seedRefusal.later || g.seedRefused?.later) ? { later: true } : {}) };
      if (r.seedRefusal.later) g.oldMainAt ??= d.now.toISOString();
      const offered = d.ports.hosts(d.policy.placement.purpose);
      if (r.seedRefusal.everywhere || (!g.oldMainAt && offered.length > 0 && offered.every(h => hosts.includes(h)))) {
        g.isolationLevel = 'L3'; g.notLight = r.detail; delete g.seedRefused;
        event(d, { kind: 'repair-stays-heavy', cell: g.id, pr: job.seedRepair.pr, why: r.detail });
      }
      event(d, { kind: 'repair-not-seeded', cell: g.id, pr: job.seedRepair.pr, host, why: r.detail });
    }
    delete batch.launchAttribution;
    return 'refused';
  }
  if (r.seed && job.seedRepair) {
    batch.gatewayRepair = { ...job.seedRepair, ...(r.seed.start ? { start: r.seed.start } : {}) };
    for (const g of goals) { delete g.oldMainAt; delete g.seedRefused; }
  }
  const antigen = 'host-lost-before-envelope-collection';
  if (!r.ok) {
    batch.state = 'refused';
    batch.finishedAt = d.now.toISOString();
    for (const g of goals) {
      if (g.status === 'placed' && g.batch === batchId) {
        g.status = 'verified'; delete g.batch; delete g.host;
        const prior = batch.launchAttribution?.[g.id];
        if (r.notStarted && prior) Object.assign(g, prior);
      }
      if (r.moved) continue;   // nothing is wrong with the host or the goal
      g.triedHosts = [...new Set([...g.triedHosts, host])];
      endRefusedAsk(d, g, host, r.detail);
      if (r.lacksMain && repairsMain(g.id)) g.mainMissing = missedAgain(g.mainMissing, d.now, d.policy.ship.repairMainWaitMin, newestBuild(d, l));
    }
    const infra = infraFailureOf(r.detail, d.policy);
    if (infra) holdHost(d, l, host, `launch: ${infra}`);
    for (const g of goals) if (g.replacement) {
      const sent = handoff(d, g.replacement.batch, 'Replacement launch failed');
      event(d, { kind: 'immune-handoff', antigen, cell: g.id, host, sent });
    }
    const envWhy = environmentMatch(r.detail, d.policy.environment);
    if (envWhy) {
      const environment = new Map(goals.map(g => [g.id, envWhy]));
      batch.outcomes = harvestOutcomes(batch, l.goals, [], d.policy, d.now, r.detail.slice(0, 300), environment);
      const body = batch.executionPath === 'capsule' ? 'child harness' : batch.executionPath;
      event(d, { kind: 'environment-error', batch: batchId, host, body, goals: goals.map(g => g.id), why: envWhy, said: r.detail.slice(0, 300) });
    }
    delete batch.launchAttribution;
    event(d, { kind: 'launch-failed', host, batch: batchId, detail: r.detail.slice(0, 300), next: job.next ?? null });
    return 'refused';
  }
  delete batch.launchAttribution;
  for (const g of goals) delete g.mainMissing;
  if (job.missionArgs) {
    batch.missionId = r.missionId;
    batch.missionVerifiedAt = r.missionVerifiedAt ?? null;
    event(d, { kind: 'mission-launch-verify', host, batch: batchId, missionId: batch.missionId, ...(batch.askedBases ? { askedBases: batch.askedBases } : {}), verified: !!batch.missionVerifiedAt, why: r.missionStatusWhy ?? 'mission status unavailable' });
    if (batch.missionVerifiedAt) for (const g of goals) if (g.kind === 'main-red') g.mainRedLaunchedAt ??= d.now.toISOString();
  }
  for (const g of goals) if (g.takenBack) {
    event(d, { kind: 'reclaimed-goes-on', cell: g.id, from: g.takenBack.host, to: host, batch: batchId, sec: Math.round(((d.ports.clock?.() ?? Date.now()) - Date.parse(g.takenBack.at)) / 1000) });
    delete g.takenBack;
  }
  for (const g of goals) if (g.replacement) {
    const { detectedAt, source, memory, batch: previous } = g.replacement;
    event(d, { kind: 'immune-treatment', antigen, detectedAt, source, memory, previous, cell: g.id, action: 're-place', host, batch: batchId, mttrMs: +d.now - Date.parse(detectedAt) });
    delete g.replacement;
  }
  if (job.missionArgs && !batch.missionVerifiedAt) {
    event(d, { kind: 'mission-start-pending', host, batch: batchId, brain: batch.brain, brainWhy: batch.brainWhy, brainPace: batch.brainPace });
    return 'pending';
  }
  event(d, { kind: 'placed', host, market: job.market, recovered: job.recovered, batch: batchId, ...(batch.askedBases ? { askedBases: batch.askedBases } : {}), executionPath: batch.executionPath, hostClass: batch.hostClass, ...(job.repairPr ? { lightRepair: job.repairPr } : {}), missionDoor: batch.missionDoor, missionId: batch.missionId, goals: goals.map(g => g.id), boards: [...new Set(goals.map(g => g.version))], account: batch.account, pinWhy: job.pinWhy, ...(batch.brain ? { brain: batch.brain, brainWhy: batch.brainWhy, brainPace: batch.brainPace } : {}), ...(job.brainEnv ? { brainEnv: job.brainEnv } : {}), ...(batch.ship ? { ship: 'hq' } : {}), ...(job.after?.length ? { after: job.after } : {}), ...(tookMs !== undefined ? { tookMs } : {}) });
  return 'placed';
}

export function applyLaunchResult(d: ConductorDeps, job: LaunchJob, r: LaunchJobResult, tookMs?: number): 'placed' | 'pending' | 'refused' | 'stale' {
  const l = readLedger(d);
  const batch = l.batches[job.batchId];
  if (!batch || batch.state !== 'placed' || batch.launching?.id !== job.ticket.id) {
    removeLaunchFiles(d, job.batchId);
    // The goal went on elsewhere meanwhile. A mission that came up here after all is cancelled by the caller; a capsule gets no lease and ends itself.
    if (r.ok) event(d, { kind: 'launch-late', host: job.host, batch: job.batchId, missionId: r.missionId, goals: batch?.goals ?? [] });
    return 'stale';
  }
  const goals = batch.goals.map(id => l.goals[id]).filter((g): g is GoalRow => !!g);
  const out = applyLaunchResultToLedger(d, l, batch, goals, job, r, tookMs);
  saveLedger(d, l);
  return out;
}

const launchStaleMs = (d: ConductorDeps): number => (d.policy.placement.launchTimeoutSec + 60) * 1000;
/** Reservations whose starter ended without a word, or whose time is up. */
export function cutOffLaunches(d: ConductorDeps, l: Ledger): BatchRow[] {
  const nowMs = d.ports.clock ? d.ports.clock() : Date.now();
  return Object.values(l.batches).filter(b => b.state === 'placed' && launchCutOff(d, b, nowMs, launchStaleMs(d)));
}
/** Asks the server of each cut-off start whether the body is there. Runs before the ledger's turn; the turn only writes the answers. */
export function askCutOffLaunches(d: ConductorDeps): ConductorDeps {
  const answers = new Map<string, { ticket: string; result: LaunchJobResult | null }>(), nowMs = d.ports.clock ? d.ports.clock() : Date.now();
  for (const b of cutOffLaunches(d, readLedger(d))) {
    if (!takeLaunchBack(d, b.id)) continue;
    let result: LaunchJobResult | null | undefined;
    try {
      if (b.executionPath === 'mission') {
        const st = d.ports.readMission?.(b.host, b.id, b.missionId) ?? { unreachable: 'mission status port unavailable' };
        if (!('unreachable' in st)) result = 'nothing' in st && st.nothing ? { ok: false, notStarted: true, detail: 'prelaunch' } : st.status === 'failed' ? { ok: false, detail: st.summary || 'the start was cut off' }
          : { ok: true, detail: `mission ${st.status}`, missionId: st.id ?? b.missionId, missionVerifiedAt: d.now.toISOString(), missionStatusWhy: `mission ${st.status}` };
      } else {
        const res = d.ports.readBatch(b.host, b.id, b.gateway);
        if (res === null || typeof res === 'string') result = { ok: true, detail: 'running' };
        else if ('died' in res) result = { ok: false, detail: res.died };
      }
    } catch { /* no answer */ }
    // A silent server: until the time is up it is asked again. Then the batch is an ordinary one, and the harvest's rules for a lost server hold.
    if (result === undefined && nowMs - Date.parse(b.launching!.at) > launchStaleMs(d)) result = null;
    if (result !== undefined) answers.set(b.id, { ticket: b.launching!.id, result });
  }
  return { ...d, cutOff: answers };
}
/** Writes what askCutOffLaunches learned. The caller has the turn. */
export function reconcileLaunchingBatches(d: ConductorDeps, l: Ledger): void {
  let changed = false;
  for (const [id, { ticket, result }] of d.cutOff ?? []) {
    const b = l.batches[id];
    if (b?.state !== 'placed' || b.launching?.id !== ticket) continue;
    changed = true;
    if (!result) { delete b.launching; delete b.launchAttribution; removeLaunchFiles(d, id); event(d, { kind: 'launch-unread', host: b.host, batch: id, goals: b.goals }); continue; }
    const goals = b.goals.map(g => l.goals[g]).filter((g): g is GoalRow => !!g);
    const job: LaunchJob = { ticket: b.launching, batchId: b.id, host: b.host, market: b.market ?? 'local', recovered: [], pinWhy: 'reconciled', ...(b.executionPath === 'mission' ? { missionArgs: { host: b.host, batchId: b.id, goal: '', launch: { agent: b.brain?.route ?? 'codex' }, repairPr: null, guard: null } } : {}) };
    applyLaunchResultToLedger(d, l, b, goals, job, result);
  }
  if (changed) saveLedger(d, l);
}

export interface LaunchRound { readonly placed: Array<{ host: string; batch: string; goals: number }>; readonly pending: string[]; readonly failed: Array<{ host: string; detail: string }>; /** no result yet: the start goes on, or the server is asked in the next pass */ readonly open: string[] }
const startingAt = new Set<string>();
const startingRepairs = new Set<string>();
/** Starts reserved batches side by side, one at a time per host. Each writes its own result in a turn of its own. With `waitMs` a slow server
 *  costs only its own start: the caller goes on, and that result is written when it comes. */
export async function runPendingLaunches(d: ConductorDeps, jobs: readonly LaunchJob[], waitMs?: number): Promise<LaunchRound> {
  const max = Math.max(1, d.policy.placement.launchConcurrency), staleMs = launchStaleMs(d);
  const began = Date.now(), queue = [...jobs], inFlight = new Set<Promise<void>>(), open = new Set(jobs.map(j => j.batchId));
  const placed: LaunchRound['placed'] = [], pending: string[] = [], failed: LaunchRound['failed'] = [];
  const seedStats = { ran: 0, longestMs: 0, peak: 0 };
  const start = async (job: LaunchJob): Promise<void> => {
    // A checkpoint may have given the goal to another host while this start stood in line (the ledger is 60 MB, so only then).
    if (Date.now() - began > 5_000 && readLedger(d).batches[job.batchId]?.launching?.id !== job.ticket.id) { removeLaunchFiles(d, job.batchId); open.delete(job.batchId); return; }
    const res = d.launchInChild ? await launchInChild(launchFilePath(d, job.batchId), staleMs) : await runLaunchJob(d, job);
    if (job.seedRepair && res.result.seedMs !== undefined) {
      seedStats.ran++; seedStats.longestMs = Math.max(seedStats.longestMs, res.result.seedMs);
      seedStats.peak = Math.max(seedStats.peak, res.result.seedConcurrent ?? 0);
      event(d, { kind: 'place-starts', seeds: { ...seedStats } });
    }
    if (!res.result.ok && res.result.unsure) {
      ownLaunch(d, job.batchId, 0);
      event(d, { kind: 'launch-unsure', host: job.host, batch: job.batchId, detail: res.result.detail.slice(0, 300) });
      return;
    }
    const turn = await withTurn(d, d.policy.lock.turnWaitSec * 1000, () => applyLaunchResult(atTurn(d), job, res.result, res.tookMs));
    if (!turn.ok) { event(d, { kind: 'turn-late', node: 'launch', holder: turn.late, batch: job.batchId }); return; }   // the next pass asks the server
    open.delete(job.batchId);
    if (turn.value === 'stale' && res.result.ok && job.missionArgs) d.ports.cancelMission?.(job.host, job.batchId, res.result.missionId);
    if (turn.value === 'placed') placed.push({ host: job.host, batch: job.batchId, goals: job.capsuleArgs?.goals.length ?? 1 });
    else if (turn.value === 'pending') pending.push(job.batchId);
    else if (turn.value === 'refused') failed.push({ host: job.host, detail: res.result.detail.slice(0, 300) });
  };
  const all = (async () => {
    while (queue.length || inFlight.size) {
      while (inFlight.size < max) {
        const idx = queue.findIndex(j => !startingAt.has(j.host) && (!j.seedRepair || startingRepairs.size < Math.max(1, d.policy.placement.repairStartsMax)));
        if (idx < 0) break;
        const job = queue.splice(idx, 1)[0]!;
        startingAt.add(job.host);
        if (job.seedRepair) startingRepairs.add(job.batchId);
        const task: Promise<void> = start(job)
          .catch(e => event(d, { kind: 'launch-unsure', host: job.host, batch: job.batchId, detail: String(e).slice(0, 300) }))
          .finally(() => { startingAt.delete(job.host); startingRepairs.delete(job.batchId); inFlight.delete(task); });
        inFlight.add(task);
      }
      // Wait for one start to end; with none under way an earlier round of this process has the host, and that is looked at again.
      await (inFlight.size ? Promise.race(inFlight) : new Promise(r => setTimeout(r, 200)));
    }
  })();
  let timer: ReturnType<typeof setTimeout> | undefined;
  // A slow server costs the caller at most waitMs; its start goes on.
  await (waitMs === undefined ? all : Promise.race([all, new Promise<void>(r => { timer = setTimeout(r, waitMs); })]));
  clearTimeout(timer);
  return { placed: [...placed], pending: [...pending], failed: [...failed], open: [...open] };
}
/** The guardian's own probe of one host, written as the guardian writes it (facts only: health and reservations stay as they are). */
/** The same for many hosts, `side` at a time, with one write for all · the hosts that answered. */
export async function measureHostLoads(hosts: readonly string[], deps: import('../../guardian-agent/hosts.js').ProbeDeps & { ledgerPath?: string } = {}, side = 6,
  probe?: typeof import('../resource-facts/host-probe.js').probeHostAsync, waitMs?: number): Promise<string[]> {
  const { probeHostAsync } = await import('../resource-facts/host-probe.js'), { writeHostFacts } = await import('../../guardian-agent/hosts.js'), { resourceFacts } = await import('../resource-facts/index.js');
  const { ledgerPath, ...ask } = deps, line = [...hosts], read: Array<Awaited<ReturnType<typeof probeHostAsync>>> = [];
  await inTime(Promise.all(Array.from({ length: Math.min(side, line.length) }, async () => {
    for (let h = line.shift(); h; h = line.shift()) try { const p = await (probe ?? probeHostAsync)(h, ask); if (p.reachable && p.load1 !== null && p.ncpu) read.push(p); } catch { /* no answer from this one */ }
  })), waitMs, undefined);
  line.length = 0;   // past the time nobody new is asked
  const said = [...read];
  if (said.length) { writeHostFacts(said.map(p => ({ ...p, factsOnly: true })), new Date(), ledgerPath); resourceFacts({ fresh: true, ...(ledgerPath ? { ledgerPath } : {}) }); }
  return said.map(p => p.host);
}
export function measureHostLoad(host: string, deps: import('../../guardian-agent/hosts.js').ProbeDeps & { ledgerPath?: string } = {}): boolean {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const { probeHost, writeHostFacts } = require('../../guardian-agent/hosts.js') as typeof import('../../guardian-agent/hosts.js');
  const { resourceFacts } = require('../resource-facts/index.js') as typeof import('../resource-facts/index.js');
  /* eslint-enable @typescript-eslint/no-require-imports */
  const { ledgerPath, ...ask } = deps, probe = probeHost(host, ask);
  if (!probe.reachable || probe.load1 === null || !probe.ncpu) return false;
  writeHostFacts([{ ...probe, factsOnly: true }], new Date(), ledgerPath);
  resourceFacts({ fresh: true, ...(ledgerPath ? { ledgerPath } : {}) });   // the next question reads this one, not the copy kept from before
  return true;
}
/** PLACE-ASKS-ONCE (12-23 18:18: a pass of 174 s spent 64 on the room question, 12 on the order of the hosts and 5 on whether a host is a pull
 *  spot, and 94 goals waited for time). The questions carry the bodies this pass started, so an answer about another host holds after a start too.
 *  PLACE-CLOCK (12-23 10:14Z: after each start every host was asked all over, 31 s of a pass of 164): only the host about to be used is asked anew,
 *  because another program may have taken its seat meanwhile. Nothing is kept longer than a load reading may be old. */
function askedOnce(ports: ConductorPorts, keepMs: number, relaysAhead?: ReadonlyMap<string, RelayPreparation>, asks?: Map<string, number>): { ports: ConductorPorts; pass: NonNullable<ConductorDeps['pass']> } {
  const kept = new Map<string, unknown>(), askedAt = new Map<string, number>();   // host → the starts made when it was last asked
  let room: ConductorPorts['resourceRoom'], since = Date.now(), made = 0, startedAt: number | undefined;
  // PASS-READS-ONCE (12-23 13:59Z: 62 room questions took 36 s of 111, nearly all in reading the facts of every host again).
  // ROOM-FACTS-ONCE (12-23 15:10Z: still 17 readings and 28 s in one pass, one after each start). A pass reads the facts once. The bodies it
  // started come with each question, and the desk's newer list with the reader; only a host whose load was measured meanwhile makes it read again.
  const outdated = new Set<string>();
  const forget = (gone: (key: string) => boolean, host?: string): void => { for (const k of [...kept.keys()]) if (gone(k)) kept.delete(k); if (host === undefined) room = undefined; else outdated.add(host); };
  const readRoom = (host: string): NonNullable<ConductorPorts['resourceRoom']> => {
    if (!room || outdated.has(host)) { outdated.clear(); asks?.set('roomFacts', (asks.get('roomFacts') ?? 0) + 1); room = ports.roomReader?.() ?? ports.resourceRoom!.bind(ports); }
    return room;
  };
  const about = (host: string) => (key: string): boolean => key.includes(JSON.stringify(host));
  const once = <A extends unknown[], R>(name: string, ask: (...args: A) => R) => (...args: A): R => {
    if (Date.now() - since > keepMs) { forget(() => true); since = Date.now(); }
    const key = name + JSON.stringify(args);
    if (name === 'room' && !askedAt.has(args[0] as string)) askedAt.set(args[0] as string, made);
    if (!kept.has(key)) { if (name === 'room') asks?.set('roomRead', (asks.get('roomRead') ?? 0) + 1); kept.set(key, ask(...args)); }
    return kept.get(key) as R;
  };
  const starts = <A extends unknown[], R>(start: (...args: A) => R) => (...args: A): R => { startedAt ??= Date.now(); try { return start(...args); } finally { made++; } };
  const anew = (host: string): void => { if ((askedAt.get(host) ?? made) < made) { for (const k of [...kept.keys()]) if (about(host)(k)) kept.delete(k); askedAt.set(host, made); } };
  // PLACE-LEASE-ONCE (12-23 09:23Z: the brain question took 200 of 643 s, and 122 of them on three spots whose brains are all behind the relay).
  // Before each answer the relay key of the host is renewed by a command of its own. One renewal holds for a mission's whole deadline, so a pass
  // renews a host once. A refusal inside the pass is not kept.
  const renewed = new Map<string, RelayPreparation>(relaysAhead ?? []);   // what was asked before the turn, a refusal too, is the answer of this pass
  const prepare = (host: string): RelayPreparation => {
    const kept = renewed.get(host) ?? ports.prepareRelayMission!(host);
    if (kept.ok) renewed.set(host, kept);
    return kept;
  };
  const { gateway, relayDoor, launchMission, implementationCap, missionAvailable } = ports, hosts = once('hosts', (...args: Parameters<ConductorPorts['hosts']>) => ports.hosts(...args));
  const { fetchCheckpoints } = ports;
  return { pass: { startedAt: () => startedAt, anew, reserved: () => { startedAt ??= Date.now(); made++; } }, ports: { ...ports, hosts: (...args) => [...hosts(...args)],
    // a spot that does not answer is waited for once, not once for each of its goals
    ...(fetchCheckpoints ? { fetchCheckpoints: once('saved', (host: string) => fetchCheckpoints.call(ports, host)) } : {}),
    ...(ports.resourceRoom ? { resourceRoom: once('room', (...args: Parameters<NonNullable<ConductorPorts['resourceRoom']>>) => readRoom(args[0])(...args)) } : {}),
    ...(gateway ? { gateway: once('gateway', (host: string) => gateway.call(ports, host)) } : {}),
    // Each brain that would think behind the relay asks this, and each time every host's facts were read anew.
    ...(relayDoor ? { relayDoor: once('relay', (host: string) => relayDoor.call(ports, host)) } : {}),
    // The room question asks this first, each time, and it read every host's facts anew (12-23 12:38Z: 33 s of a pass of 174 s).
    ...(missionAvailable ? { missionAvailable: once('door', (host: string) => missionAvailable.call(ports, host)) } : {}),
    // The cap counts the running batches: a batch more in the ledger is another question.
    ...(implementationCap ? { implementationCap: (now, l) => once(`cap ${Object.keys(l.batches).length}`, () => implementationCap.call(ports, now, l))() } : {}),
    ...(ports.launch ? { launch: starts((...args: Parameters<ConductorPorts['launch']>) => ports.launch(...args)) } : {}),
    ...(ports.prepareRelayMission ? { prepareRelayMission: prepare } : {}),
    // A new reading of one host changes the order of all, and the answers about that host.
    ...(ports.measureLoad ? { measureLoad: (host: string) => { try { return ports.measureLoad!(host); } finally { forget(k => k.startsWith('hosts') || about(host)(k), host); askedAt.set(host, made); } } } : {}),
    ...(launchMission ? { launchMission: starts((...args: Parameters<typeof launchMission>) => launchMission.apply(ports, args)) } : {}) } };
}
export function nodePlace(d: ConductorDeps): Out {
  const root = dirname(dirname(d.dir));
  let result: Out;
  const began = Date.now(), spent = new Map<string, number>(), asks = new Map<string, number>();
  const { ports, pass } = askedOnce(d.ports, d.policy.placement.loadMaxAgeMin * 60_000, d.relaysAhead, asks);
  const placeCosts = { repairMs: 0, otherMs: 0 };
  d = { ...d, ports: timedPorts(ports, spent, asks), pass, placeCosts };
  const ledger = readLedger(d);
  reconcileLaunchingBatches(d, ledger);
  const repairs = repairStage(ledger, d.policy, +d.now, root);
  const named = new Map<string, NamedHold>();
  const emptyReasons: Record<string, string> = {};
  try { result = placeTick(d, ledger, repairs, named, emptyReasons); }
  catch (error) {
    writeJson(join(d.dir, 'empty-seat-reasons.json'), { at: d.now.toISOString(), hosts: {} });
    event(d, { kind: 'place-tick', repair: repairs.row, placed: 0, reason: 'placement error', detail: String(error).slice(0,300), at: String((error as Error)?.stack ?? '').split('\n').filter(l => /^\s+at /.test(l)).slice(0, 4).map(l => l.trim().replace(/\(?\/\S*\/src\//, '(src/')) });
    throw error;
  }
  writeJson(join(d.dir, 'empty-seat-reasons.json'), { at: d.now.toISOString(), hosts: emptyReasons });
  const placed = Number(result.goals ?? 0);
  const queuedLaunching = Array.isArray(result.queuedLaunches)
    ? result.queuedLaunches.reduce((n: number, j: LaunchJob) => n + (j.capsuleArgs?.goals.length ?? 1), 0) : 0;
  const l = readLedger(d), held = heldHosts(d, l);
  const tookMs = Date.now() - began, prepMs = (pass.startedAt() ?? Date.now()) - began, slow = [...spent].filter(([, ms]) => ms >= 500).sort((a, b) => b[1] - a[1]).slice(0, 12);
  const spare = d.ports.hosts(d.policy.placement.purpose).some(h =>
    !hostIsHeld(held, l, h) && !d.ports.drain?.(h) && !d.ports.goingAway?.(h) && hostBatchRoom(d,l,h).left > 0 && hostBatchCapacity(d,h).slots > 0);
  const started = Number(result.started ?? 0);
  const idle = !(placed || queuedLaunching || started) && spare;
  const holds = placeHolds(result.holds as PlaceHold[] | undefined, d.policy.placement.holdOwners);
  const top = holds[0];
  try {
    let free: number | null = 0;
    try { for (const h of d.ports.hosts(d.policy.placement.purpose)) if (!hostIsHeld(held, l, h) && !d.ports.drain?.(h) && !d.ports.goingAway?.(h) && hostBatchCapacity(d, h).slots > 0) free += Math.max(0, hostBatchRoom(d, l, h).left); } catch { free = null; }
    answerLine(d, l, result.line as LinePick | undefined, named, holds, free);
  } catch (error) { event(d, { kind: 'line-answer-failed', why: String(error).slice(0, 200) }); }
  // FLEET-ROOM-EXCLUDE-STUCK: what this tick left verified while a host still had room → the read node's room skips it next tick.
  // Global holds (stage-cap, wave-paused) stop every goal equally, so marking verified goals stuck only triggers excess goal minting.
  // Also after a partial placement: the goals behind the cap wait for room, they are not stuck. Nor are those the tick had no time for.
  const globalHold = result.why === 'outcome_fail_ratio_1h' || holds.some(h => h.code === 'stage-cap' || h.why === 'outcome_fail_ratio_1h');
  const stuck = spare && !globalHold ? Object.values(l.goals).filter(g => g.status === 'verified' && named.get(g.id)?.code !== 'place-time').map(g => g.id) : [];
  // The guardian sizes the VM fleet from this pair: goals only a new host can move (no goal-side hold, no ceiling) · 0 is written too.
  const waits = { placeable: Number(result.placeable ?? 0), placeableRepairs: Number(result.placeableRepairs ?? 0) };
  writeJson(join(d.dir, PLACE_STUCK_FILE), { run: d.runId, at: d.now.toISOString(), ids: stuck, ...waits });
  if (stuck.length) event(d, { kind: 'place-stuck', goals: stuck.length });
  const read = readJson<{ run?: string; capacity?: { room: number } }>(join(d.dir,'candidates.json'), {});
  const full = read.run === d.runId && read.capacity?.room === 0;
  // FLEET-CANDIDATES-TRUTH (12-22 11:34: 921 goals queued, two hosts with room 34, «no candidates»): «no candidates» means an empty
  // queue. A queue nothing left names its largest hold and the owner whose door opens it.
  const queued = Object.values(l.goals).filter(g => g.status === 'verified').length;
  const reason = placed ? 'placed' : queuedLaunching || started ? 'launching' : (full || !idle ? 'room 0'
    : !queued ? 'no candidates' : result.why && result.why !== 'no verified goal' ? result.why as string : top?.why ?? 'unnamed hold');
  const waitRest = globalHold
    ? { code: 'launch-closed', why: top?.why || 'launch closed' }
    : { code: top?.code ?? 'unnamed', why: top?.why ?? (placed ? 'every host that could take work is full' : reason) };
  const red = idle && queued > 0;
  const { sayAfterMin, firstMax } = d.policy.placement.launchWait;
  const inRow = Object.values(l.goals);
  const roomWait = noteRoomWait(inRow, readRoomWait(d.dir), d.now, d.policy.placement.roomWait);
  const waited = noteLaunchWaits(inRow, named, waitRest, code => HOST_SIDE.includes(code), { now: d.now, sayAfterMin, firstMax });
  const limits = inRow.some(g => g.status === 'verified' && waitsForRoom(g.wait)) ? roomLimits(roomRows(d, l)) : [], byLimit = nameLimits(inRow, limits);
  writeRoomFile(join(d.dir, ROOM_WAIT_FILE), { ...roomWait, limits, goals: byLimit });
  for (const g of inRow) if (g.status === 'verified' && reclaimedWork(g) && g.wait && +d.now - Date.parse(g.takenBack!.at) > sayAfterMin * 60_000) {
    const reason = g.wait.why;
    d.ports.mail(`reclaimed-wait:${g.id}:${g.takenBack!.at}`, d.policy.cards.from, 'GUARDIAN', `[FLEET-CONDUCTOR] ${g.id} has waited ${Math.floor((+d.now - Date.parse(g.takenBack!.at)) / 1000)} seconds since its server was taken back: ${reason}`);
  }
  if (waited.changed) saveLedger(d, l);
  if (waited.said.length) event(d, { kind: 'goal-unlaunched', goals: waited.said, codes: waited.codes, first: waited.first });
  event(d, { kind: 'place-tick', repair: repairs.row, placeCosts, seeds: { queued: ((result.queuedLaunches ?? []) as LaunchJob[]).filter(j => j.seedRepair).length }, placed, pending: started, ...(!placed ? { hosts: emptyReasons } : {}), tookMs, turnMs: tookMs, prepMs, startMs: tookMs - prepMs, spentMs: Object.fromEntries(slow), ...(asks.size ? { asks: Object.fromEntries(asks) } : {}), reason, idle, queued, ...waits, ...(red ? { red } : {}), ...(holds.length ? { holds: holds.map(toldHold) } : {}) });
  const path = join(d.dir, 'place-watch.json');
  const prev = readJson<{ since?: number; sent?: boolean }>(path, {});
  const since = idle ? prev.since ?? +d.now : undefined;
  let sent = idle && prev.sent;
  if (since !== undefined && !sent && +d.now - since > opsNumber('fleet-canary.yaml#bulk_open.idle_min', root) * 60_000) {
    const body = `WATCH: idle fleet has placed zero goals since ${new Date(since).toISOString()} (${reason})${red && top ? ` · ${queued} goals queued · top hold: ${top.why} (${top.goals} goals, ${top.hosts.length} hosts) · owner ${top.owner}: ${top.door}` : ''}`;
    sent = d.ports.mail('fleet-place-stall:' + since, d.policy.cards.from, red && top ? top.owner : d.policy.cards.to, body);
    event(d, { kind: 'fleet-place-stall', since, reason, sent });
  }
  writeJson(path, { since, sent });
  try { tellVersions(d); } catch (error) { event(d, { kind: 'version-told', error: String(error).slice(0, 300) }); }
  return result;
}

export type HoldCode = 'no-detail' | 'body-left-behind' | 'repair-cap' | 'repair-running' | 'repairs-unread' | 'file-lane' | 'same-failure' | 'host-draining' | 'host-room' | 'mission-door' | 'brain-wait' | 'repair-refused'
  | 'repair-share' | 'stage-cap' | 'place-time' | 'board-unread' | 'checkpoint-wait' | 'host-unfit' | 'launch-closed' | 'cause-first' | 'again-cause' | 'body-environment' | 'launch-failed' | 'goal-hold';
/** One reason verified goals stayed in the queue: how many goals it held and on which hosts it was met. */
export interface PlaceHold { code: HoldCode; why: string; goals: number; hosts: string[]; owner?: string; door?: string }
/** The tick's holds, largest first, each with the owner and door that clears it (placement.hold_owners). */
export function placeHolds(holds: readonly PlaceHold[] | undefined, owners: FleetConductorPolicy['placement']['holdOwners']): Array<PlaceHold & { owner: string; door: string }> {
  return [...holds ?? []].filter(h => h.goals > 0).sort((a, b) => b.goals - a.goals || b.hosts.length - a.hosts.length)
    .map(h => {
      const base = owners[h.code]!;
      return { ...h, owner: h.owner ?? base.owner, door: h.door ?? base.door };
    });
}

// ── FLEET-GOAL-HOLD-DOOR ────────────────────────────────────────────────────────────────────────────────────────────
export const GOAL_HOLDS_FILE = 'goal-holds.json';

export type GoalHoldRelease =
  | { readonly kind: 'cell-landed'; readonly cell: string }
  | { readonly kind: 'installed-commit'; readonly sha: string; readonly host?: string }
  | { readonly kind: 'at'; readonly at: string };

export interface GoalHoldInput {
  readonly id?: string;
  readonly cell?: string;
  readonly failureClass?: string;
  readonly why: string;
  readonly owner: string;
  readonly release: GoalHoldRelease;
  readonly expiresAt: string;
}

export interface GoalHold extends GoalHoldInput {
  readonly id: string;
  readonly createdAt: string;
}

function validateGoalHold(raw: unknown): { ok: true; hold: GoalHoldInput } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'hold must be an object' };
  const r = raw as Record<string, unknown>;
  const expiresAt = typeof r.expiresAt === 'string' ? r.expiresAt.trim() : '';
  if (!expiresAt || !Number.isFinite(Date.parse(expiresAt))) return { ok: false, error: 'hold requires a valid expiresAt expiry' };
  const why = typeof r.why === 'string' ? r.why.trim() : '';
  if (!why) return { ok: false, error: 'hold requires a reason (why)' };
  const owner = typeof r.owner === 'string' ? r.owner.trim() : '';
  if (!owner) return { ok: false, error: 'hold requires an owner' };
  const cell = typeof r.cell === 'string' && r.cell.trim() ? r.cell.trim() : undefined;
  const failureClass = typeof r.failureClass === 'string' && r.failureClass.trim() ? r.failureClass.trim() : undefined;
  if (!cell && !failureClass) return { ok: false, error: 'hold requires a target (cell or failureClass)' };
  const rel = r.release as Record<string, unknown> | null | undefined;
  let release: GoalHoldRelease | null = null;
  if (rel && typeof rel === 'object' && !Array.isArray(rel)) {
    if (rel.kind === 'cell-landed' && typeof rel.cell === 'string' && rel.cell.trim()) {
      release = { kind: 'cell-landed', cell: rel.cell.trim() };
    } else if (rel.kind === 'installed-commit' && typeof rel.sha === 'string' && rel.sha.trim()) {
      release = { kind: 'installed-commit', sha: rel.sha.trim(), ...(typeof rel.host === 'string' && rel.host.trim() ? { host: rel.host.trim() } : {}) };
    } else if (rel.kind === 'at' && typeof rel.at === 'string' && Number.isFinite(Date.parse(rel.at))) {
      release = { kind: 'at', at: rel.at.trim() };
    }
  }
  if (!release) return { ok: false, error: 'hold requires a valid release condition (cell-landed, installed-commit, or at)' };
  const id = typeof r.id === 'string' && r.id.trim() ? r.id.trim() : undefined;
  return { ok: true, hold: { ...(id ? { id } : {}), ...(cell ? { cell } : {}), ...(failureClass ? { failureClass } : {}), why, owner, release, expiresAt } };
}

/** Read valid persisted goal holds from `goal-holds.json`. */
export function readGoalHolds(d: Pick<ConductorDeps, 'dir'>): GoalHold[] {
  const raw = readJson<{ holds?: unknown[] }>(join(d.dir, GOAL_HOLDS_FILE), {});
  return (Array.isArray(raw.holds) ? raw.holds : []).flatMap(item => {
    const v = validateGoalHold(item);
    if (!v.ok) return [];
    const r = item as Record<string, unknown>;
    const id = v.hold.id ?? `${v.hold.cell ? `cell:${v.hold.cell}` : `class:${v.hold.failureClass}`}`;
    const createdAt = typeof r.createdAt === 'string' ? r.createdAt : '';
    return [{ ...v.hold, id, createdAt }];
  });
}

function withGoalHoldsLock<T>(d: Pick<ConductorDeps, 'dir'>, fn: () => T): T {
  mkdirSync(d.dir, { recursive: true });
  return withFileLockSync(join(d.dir, `${GOAL_HOLDS_FILE}.lock`), fn, { breakDeadHolder: true });
}

/** Explicit goal-hold door: validates reason, owner, release condition, target, and mandatory expiry; persists to `goal-holds.json`. */
export function addGoalHold(d: Pick<ConductorDeps, 'dir' | 'now'> & { runId?: string }, input: GoalHoldInput): { ok: true; hold: GoalHold } | { ok: false; error: string } {
  const v = validateGoalHold(input);
  if (!v.ok) return v;
  const id = v.hold.id ?? `${v.hold.cell ? `cell:${v.hold.cell}` : `class:${v.hold.failureClass}`}:${+d.now}`;
  const hold: GoalHold = { ...v.hold, id, createdAt: d.now.toISOString() };
  withGoalHoldsLock(d, () => {
    const existing = readGoalHolds(d);
    const next = [...existing.filter(h => h.id !== id), hold];
    writeJson(join(d.dir, GOAL_HOLDS_FILE), { holds: next });
  });
  event({ ...d, runId: d.runId ?? 'goal-hold-door' } as ConductorDeps, {
    kind: 'goal-hold-added', id: hold.id, ...(hold.cell ? { cell: hold.cell } : {}), ...(hold.failureClass ? { failureClass: hold.failureClass } : {}),
    why: hold.why, owner: hold.owner, release: hold.release, expiresAt: hold.expiresAt,
  });
  return { ok: true, hold };
}

/** Remove an explicit goal hold by id. */
export function removeGoalHold(d: Pick<ConductorDeps, 'dir'>, id: string): boolean {
  return withGoalHoldsLock(d, () => {
    const existing = readGoalHolds(d);
    const next = existing.filter(h => h.id !== id);
    if (next.length === existing.length) return false;
    writeJson(join(d.dir, GOAL_HOLDS_FILE), { holds: next });
    return true;
  });
}

const shaMatches = (a: string | undefined, b: string): boolean => {
  if (!a) return false;
  return a === b || (Math.min(a.length, b.length) >= 7 && (a.startsWith(b) || b.startsWith(a)));
};

function goalHoldDoorText(h: GoalHold): string {
  const cond = h.release.kind === 'cell-landed' ? `land ${h.release.cell}`
    : h.release.kind === 'installed-commit' ? `install ${h.release.sha.slice(0, 12)}${h.release.host ? ` on ${h.release.host}` : ''}`
    : `until ${h.release.at}`;
  return `goal hold ${h.id}: ${cond} (expires ${h.expiresAt})`;
}

function applyGoalHolds(d: ConductorDeps, l: Ledger, queue: GoalRow[],
  hold: Held): GoalRow[] {
  const active = withGoalHoldsLock(d, () => {
    const raw = readJson<{ holds?: unknown[] }>(join(d.dir, GOAL_HOLDS_FILE), {});
    const items = Array.isArray(raw.holds) ? raw.holds : [];
    if (!items.length) return [] as GoalHold[];
    let changed = false;
    let statuses: ReadonlyMap<string, string> | null | undefined;
    let subjects: readonly string[] | null | undefined;
    const installedCache = new Map<string, InstalledVersions | null>();
    let versionGood: readonly string[] | null | undefined;
    const isCellLanded = (cell: string): boolean => {
      if (statuses === undefined) {
        try { statuses = boardStatuses(d) ?? new Map(); }
        catch { statuses = null; }
      }
      if (subjects === undefined) {
        try { subjects = d.ports.mainSubjectsRead?.(d.policy.autopsy.onMainScan) ?? []; }
        catch { subjects = null; }
      }
      if ((statuses && ['green', 'done'].includes(statuses.get(cell) ?? '')) || (subjects && landedPrOf(subjects, cell) !== null)) return true;
      const pr = l.goals[cell]?.pr;
      if (typeof pr !== 'number') return false;
      try { return d.ports.mergedOnMain?.(pr) === true; }
      catch { return false; }
    };
    const isCommitInstalled = (sha: string, host?: string): boolean => {
      if (d.ports.installedVersions) {
        let hosts: readonly string[];
        try { hosts = host ? [host] : d.ports.hosts(d.policy.placement.purpose); }
        catch { return false; }
        for (const h of hosts) {
          if (!installedCache.has(h)) {
            try { installedCache.set(h, d.versionsAhead && !d.ports.gateway?.(h) ? d.versionsAhead.get(h) ?? null : d.ports.installedVersions(h, [], [], '')); }
            catch { installedCache.set(h, null); }
          }
          const found = installedCache.get(h);
          if (shaMatches(found?.current?.sha, sha) || shaMatches(found?.good?.sha, sha) || shaMatches(found?.other?.sha, sha)) return true;
        }
        return false;
      }
      if (versionGood === undefined) {
        try { versionGood = versionState(dirname(dirname(d.dir))).good; }
        catch { versionGood = null; }
      }
      return versionGood ? versionGood.some(s => shaMatches(s, sha)) : false;
    };
    const keptHolds: GoalHold[] = [];
    for (const item of items) {
      const v = validateGoalHold(item);
      if (!v.ok) {
        changed = true;
        const badId = item && typeof item === 'object' ? (item as { id?: unknown }).id : undefined;
        event(d, { kind: 'goal-hold-rejected', ...(typeof badId === 'string' ? { id: badId } : {}), why: v.error });
        continue;
      }
      const r = item as Record<string, unknown>;
      const h: GoalHold = { ...v.hold, id: v.hold.id ?? `${v.hold.cell ? `cell:${v.hold.cell}` : `class:${v.hold.failureClass}`}`, createdAt: typeof r.createdAt === 'string' ? r.createdAt : '' };
      const releaseBy = +d.now >= Date.parse(h.expiresAt) ? 'expired'
        : h.release.kind === 'at' && +d.now >= Date.parse(h.release.at) ? 'at-reached'
        : h.release.kind === 'cell-landed' && isCellLanded(h.release.cell) ? 'cell-landed'
        : h.release.kind === 'installed-commit' && isCommitInstalled(h.release.sha, h.release.host) ? 'installed-commit'
        : null;
      if (releaseBy) {
        changed = true;
        event(d, { kind: 'goal-hold-released', id: h.id, ...(h.cell ? { cell: h.cell } : {}), ...(h.failureClass ? { failureClass: h.failureClass } : {}), why: h.why, owner: h.owner, by: releaseBy });
      } else {
        keptHolds.push(h);
      }
    }
    if (changed) writeJson(join(d.dir, GOAL_HOLDS_FILE), { holds: keptHolds });
    return keptHolds;
  });
  if (!active.length) return queue;
  const counts = new Map<string, { h: GoalHold; goals: GoalRow[] }>();
  const kept: GoalRow[] = [];
  for (const g of queue) {
    const goalCls = g.cls ?? (g.summary ? classifyEnvelope(g.summary, d.policy).cls : undefined);
    const matched = active.find(h => (!h.cell || g.id === h.cell) && (!h.failureClass || goalCls === h.failureClass));
    if (!matched) { kept.push(g); continue; }
    const k = matched.id;
    const entry = counts.get(k) ?? { h: matched, goals: [] };
    entry.goals.push(g);
    counts.set(k, entry);
  }
  for (const { h, goals } of counts.values()) hold('goal-hold', h.why, goals, undefined, h.owner, goalHoldDoorText(h));
  return kept;
}

export const PLACE_STUCK_FILE = 'place-stuck.json';
/** FLEET-ROOM-EXCLUDE-STUCK: the goals the last place tick could not place on any host that still had room */
export function stuckGoals(d: Pick<ConductorDeps, 'dir' | 'now' | 'policy'>): Set<string> {
  const row = readJson<{ at?: string; ids?: string[] }>(join(d.dir, PLACE_STUCK_FILE), {});
  const at = Date.parse(row.at ?? '');
  return Number.isFinite(at) && +d.now - at <= d.policy.placement.stuckTtlMin * 60_000 ? new Set(row.ids ?? []) : new Set();
}

/** REPAIR-TURNS (12-22: 171 repairs waiting, 8 requested, 0 leased for hours): a mission carries one goal, so mix.feature_share inside a
 *  batch always rounded up to new board work. The share is kept across draws: over one cycle (0.5 = 2 draws · 0.33 = 3) the batches
 *  already in the ledger say whether new work or a repair goes next, so it also holds when a tick places a single mission. */
export function featureTurn(batches: readonly BatchRow[], p: FleetConductorPolicy): boolean {
  const share = p.mix.featureShare;
  if (share <= 0 || share >= 1) return share >= 1;
  const cycle = Math.round(1 / Math.min(share, 1 - share));
  const drawn = batches.filter(b => b.executionPath && b.state !== 'refused' && !b.adopted && b.goalKinds)
    .sort((a, b) => a.at.localeCompare(b.at)).slice(1 - cycle);
  const features = drawn.filter(b => b.goals.some(id => !isRepairKind(b.goalKinds![id] ?? '', p))).length;
  return features < share * cycle;
}

/** The worker found the work done on main and changed nothing. Its answer is a claim: the scene must be green on main, and the cell goes to
 *  the judge with that scene as evidence, never to green. No line on the board = the claim is not taken and the goal ends as before. */
function toldBuilt(d: ConductorDeps, g: GoalRow, e: BatchEnvelopeLite): boolean {
  try { return foundOnMain(d, g, e); }
  catch (error) { event(d, { kind: 'on-main-unread', cell: g.id, why: String(error).slice(0, 200) }); return false; } // not read = not known; the other goals are still harvested
}

function foundOnMain(d: ConductorDeps, g: GoalRow, e: BatchEnvelopeLite): boolean {
  if (!isCellGoal(d, g) || !busyCheckable(g, d) || childResultOf(e.summary)?.pr) return false;
  const named = alreadyOnMain(e, g.id);
  if (!named && !noChange(e)) return false;
  const main = d.ports.mainScenes?.() ?? null;
  const evidence = readJson<{ prs?: Record<string, number[]> }>(join(d.dir, CELL_EVIDENCE_FILE), {}).prs?.[g.id] ?? [];
  const scenes = !main ? null : named ? [...main.values()].filter(id => id === named) : builtScenes(g.contract, main, evidence.some(n => d.ports.mergedOnMain?.(n)));
  if (!scenes?.length) return false;
  const line = `[on-main → judge] 작업자가 «이미 main 에 있음» 이라 답함 · main 의 초록 장면 ${scenes.join(' ')} (후보 근거 · 미검증) — 판정 집사가 계약대로 서명 또는 거절`;
  if (!d.ports.evidenceAdd?.(g.version, g.id, line)) { event(d, { kind: 'on-main-judge-unwritten', cell: g.id, scenes }); return false; }
  event(d, { kind: 'on-main-judge', cell: g.id, cls: 'already-on-main', scenes });
  g.status = 'done'; g.progressAt = d.now.toISOString(); g.why = `not opened: on main as ${scenes.join(' ')} → judge`;
  return true;
}

/** How a goal ended without its own pull request, for whoever waits for it: on main, or only closed on its board. */
function endedWait(g: GoalRow, now: Date, why: string, merged: boolean): void {
  g.wait = { since: g.wait?.since ?? g.at, at: now.toISOString(), code: merged ? 'already-on-main' : 'closed-elsewhere', why: why.slice(0, 200) };
}

/** Every board row's status · a board that cannot be read leaves out only this answer: a goal hold stays, and main itself still tells what is finished. */
function boardStatuses(d: ConductorDeps): ReadonlyMap<string, string> | undefined {
  try { return d.ports.crossStatus?.(); }
  catch (e) { event(d, { kind: 'board-statuses-unread', why: String(e).slice(0, 200) }); return undefined; }
}

/** `merged` = seen on main itself; a board row that ended is no such proof. */
function completedGoals(d: ConductorDeps, goals: readonly GoalRow[], includeExternal = false): Map<string, { why: string; merged: boolean }> {
  let statuses: ReadonlyMap<string, string> | undefined;
  let subjects: readonly string[] = [];
  try { statuses = boardStatuses(d); } catch { statuses = undefined; }
  try { subjects = d.ports.mainSubjectsRead?.(d.policy.autopsy.onMainScan) ?? []; } catch (error) { event(d, { kind: 'completion-facts-unread', source: 'main', why: String(error).slice(0, 160) }); }
  return new Map(goals.flatMap(g => {
    if (g.triage || (!includeExternal && g.external) || g.kind === 'repair' || g.kind === 'main-red' || !busyCheckable(g, d)) return [];
    const status = statuses?.get(g.id);
    const pr = landedPrOf(subjects, g.id);
    const why = pr ? `Merged on main in PR #${pr}` : ['green', 'verified', 'done'].includes(status ?? '') ? `Board row is ${status}` : null;
    return why ? [[g.id, { why, merged: !!pr }] as const] : [];
  }));
}

const QUEUE_SIDE: readonly HoldCode[] = ['cause-first', 'again-cause', 'no-detail', 'body-left-behind', 'repair-cap', 'repair-running', 'repairs-unread', 'file-lane', 'same-failure', 'board-unread', 'checkpoint-wait', 'repair-refused', 'repair-share', 'launch-failed', 'goal-hold'];
const HOST_SIDE = HOST_SIDE_CODES;
/** How a hold is written for a reader: one on the server's side counts servers. Its goals are every candidate the server could not take
 *  (12-23 17:25: one draining server read as 284 held goals). */
const toldHold = ({ goals, ...h }: PlaceHold): Omit<PlaceHold, 'goals'> & { goals?: number; servers?: number } =>
  HOST_SIDE.includes(h.code) && h.hosts.length ? { ...h, servers: h.hosts.length } : { ...h, goals };
/** «12 servers take nothing: 7 batch cap · 4 overloaded · 1 below disk floor», the commonest reason first. */
export function shutServers(out: Readonly<Record<string, string>>): string {
  const n = new Map<string, number>();
  for (const w of Object.values(out)) { const k = w.replace(/^held until .*?: /, 'held: ').replace(/ to fc-[\d-]+/, ''); n.set(k, (n.get(k) ?? 0) + 1); }
  return `${Object.keys(out).length} server(s) take nothing: ${[...n].sort((a, b) => b[1] - a[1]).map(([w, c]) => `${c} ${w}`).join(' · ')}`;
}
type Held = (code: HoldCode, why: string, goals: readonly GoalRow[], host?: string, owner?: string, door?: string) => void;

/** DSP's line as one round used it. */
interface LinePick { readonly state: LineState; readonly at: string | null; readonly why?: string; readonly named: string[]; readonly ruled: string[]; readonly share: number; readonly dropped: Array<{ id: string; why: string }>; readonly skipped: LineSkip[]; readonly memory: LineMemory }
const linePolicyOf = (d: ConductorDeps): FleetLinePolicy | null => {
  if (d.linePolicy) return d.linePolicy;
  try { return loadFleetLinePolicy(REPO, dirname(dirname(d.dir))); } catch (error) { event(d, { kind: 'dsp-line-policy-unread', why: String(error).slice(0, 200) }); return null; }
};
/** The front of `waiting` by DSP's line (kit/dispatch/fleet-line). A line that is late or broken leaves the last good one; none at all leaves the conductor's order. */
function pickLine(d: ConductorDeps, l: Pick<Ledger, 'goals'>, waiting: readonly GoalRow[], note = false): LinePick | undefined {
  const p = linePolicyOf(d);
  if (!p) return undefined;
  const read = readFleetLine(join(dirname(d.dir), 'dsp'), d.dir, d.now), m = readLineMemory(d.dir);
  if (!read.line) return { state: read.state, at: null, why: read.why, named: [], ruled: [], share: 1, dropped: [], skipped: [], memory: m };
  const board = readJson<{ boards?: string[] }>(join(d.dir, 'candidates.json'), {}).boards?.[0];
  const running = m.fronted.filter(id => l.goals[id]?.status === 'placed');
  const known = (id: string): string | null => { const g = l.goals[id]; return !g ? null : g.status === 'verified' ? 'held' : g.status === 'placed' ? 'it runs already' : `it is ${g.status}`; };
  const pick = lineFront(read.line, waiting.map(g => ({ id: g.id, kind: g.kind, priority: g.priority, version: g.version, at: g.wait?.since ?? g.at })), { now: d.now, board, frontRules: p.frontRules, frontMax: p.frontMax, known, running: running.map(id => l.goals[id]!.kind), skips: Object.fromEntries(Object.entries(m.skips).filter(([, skip]) => p.noFrontCodes.includes(skip.code))) });
  // The rule's goals stay counted while they run. Written before the launches, so a round that dies after them still knows whom it put in front.
  if (note) { const fronted = [...new Set([...m.fronted.filter(id => ['verified', 'placed'].includes(l.goals[id]?.status ?? '')), ...pick.ruled])]; if (fronted.join() !== m.fronted.join()) { m.fronted = fronted; writeLineMemory(d.dir, m); } }
  return { state: read.state, at: read.line.at, ...(read.why ? { why: read.why } : {}), ...pick, memory: m };
}
type FleetAnswerLane = 'main-red' | 'lost-server' | 'proof' | 'review' | 'repair' | 'ask' | 'measure' | 'build' | 'feature';
const NO_SHARE_HOLDS = new Set<string>([...HOST_SIDE_CODES, 'file-lane', 'stage-cap', 'place-time']);
const answerLane = (g: GoalRow, d: ConductorDeps): FleetAnswerLane => {
  if (g.kind === 'main-red') return 'main-red';
  if (/lost[ -]server|server[ -]lost|host-lost/iu.test(g.why ?? '')) return 'lost-server';
  const stage = shareStageOf(g.kind);
  if (stage === 'judge-evidence') return 'proof';
  if (stage === 'review' || stage === 'cheap-check' || stage === 'cleanup') return 'review';
  if (isRepairKind(g.kind, d.policy)) return 'repair';
  if (sharedAsk(g, d.policy.board.first)) return 'ask';
  if (measuresRoster(g)) return 'measure';
  if (isNewWork(g.kind)) return 'build';
  return 'feature';
};
/** The real room query, grouped by the body that can take it. No fabricated zero rows are written. */
function answerFreeByKind(d: ConductorDeps, l: Ledger): Readonly<Record<string, number>> | undefined {
  if (!d.ports.resourceRoom) return undefined;
  try {
    const out: Record<string, number> = {};
    const held = heldHosts(d, l);
    for (const [label, body] of [['subagent', 'subagent'], ['child-harness', 'child-harness'], ['mission', 'codex-mission']] as const) {
      let free = 0;
      for (const host of d.ports.hosts(d.policy.placement.purpose)) {
        if (hostIsHeld(held, l, host) || d.ports.drain?.(host) || d.ports.goingAway?.(host)) continue;
        const bodies = runningBodies(l, host), room = d.ports.resourceRoom(host, bodies.length, body, bodies);
        free += Math.max(0, room.left);
      }
      out[label] = free;
    }
    return out;
  } catch (error) { event(d, { kind: 'fleet-answer-room-unread', why: String(error).slice(0, 160) }); return undefined; }
}
/** The round's answer to DSP (fleet-answer@1): what of the front was placed, why the rest was not, in the hold codes of this file. A late line is said
 *  once; a front goal that found no server for more than `host_room_rounds` rounds in a row asks GUARDIAN for servers, once. */
function answerLine(d: ConductorDeps, l: Ledger, used: LinePick | undefined, named: ReadonlyMap<string, NamedHold>, holds: ReadonlyArray<PlaceHold & { owner: string }>, free: number | null): void {
  const p = linePolicyOf(d);
  if (!p) return;
  const waiting = Object.values(l.goals).filter(g => g.status === 'verified');
  // A round that ended before the line was woven (no server free, a closed launch) still answers: the front among the goals no goal-side hold keeps.
  const pick = used ?? pickLine(d, l, waiting.filter(g => !QUEUE_SIDE.includes(named.get(g.id)?.code as HoldCode)));
  if (!pick) return;
  const front = [...pick.named, ...pick.ruled], ownerOf = (code: string): string | null => holds.find(h => h.code === code)?.owner ?? null;
  const placed = front.filter(id => l.goals[id]?.status === 'placed').map(id => ({ id, batch: l.goals[id]!.batch ?? null, host: l.batches[l.goals[id]!.batch ?? '']?.host ?? null }));
  const heldNamed = pick.dropped.filter(x => x.why === 'held').map(x => x.id);
  const refused = [...front.filter(id => l.goals[id]?.status === 'verified'), ...heldNamed].map(id => { const h = named.get(id); return { id, code: h?.code ?? 'unnamed', why: h?.why ?? 'the round did not come to it', owner: h ? ownerOf(h.code) : null }; });
  const version = waiting[0]?.version;
  const rosterCells = version ? d.ports.roster?.(version) ?? [] : [];
  const roster = Object.fromEntries(rosterCells.map((id, i) => [id, i]));
  const waitingByReason: Record<string, number> = {}, waitingByLane: Record<string, number> = {}, laneRank: Record<string, number> = {};
  const freeByKind = answerFreeByKind(d, l);
  const anyFreeBody = freeByKind ? Object.values(freeByKind).some(n => Number.isFinite(n) && n > 0) : free !== null && free > 0;
  for (const g of waiting) {
    const code = named.get(g.id)?.code ?? 'unnamed'; waitingByReason[code] = (waitingByReason[code] ?? 0) + 1;
    // Host-side refusals stay visible by reason. When another body has room, they
    // also count as lane waiting so a proof queue cannot disappear behind host-room.
    if (!NO_SHARE_HOLDS.has(code) || (HOST_SIDE_CODES.includes(code) && anyFreeBody)) {
      const lane = answerLane(g, d); waitingByLane[lane] = (waitingByLane[lane] ?? 0) + 1;
      const rank = roster[g.id]; if (Number.isFinite(rank)) laneRank[lane] = Math.min(laneRank[lane] ?? Infinity, rank!);
    }
  }
  let metrics: { landings: number; green: number; waiting: number } | undefined;
  try {
    const { fedKpi } = require('../../fed-state/kpi.js') as typeof import('../../fed-state/kpi.js');
    const k = fedKpi({ window: '20m', now: d.now });
    if (Number.isFinite(k.landed) && Number.isFinite(k.aux?.greens) && Number.isFinite(k.hours) && k.hours > 0)
      metrics = { landings: k.landed / k.hours, green: k.aux.greens / k.hours, waiting: Object.values(waitingByLane).reduce((n, x) => n + x, 0) };
  } catch (error) { event(d, { kind: 'fleet-answer-kpi-unread', why: String(error).slice(0, 160) }); }
  writeFleetAnswer(d.dir, { contract: FLEET_ANSWER, at: d.now.toISOString(), run: d.runId, line_at: pick.at, line_state: pick.state,
    seats: { free, ...(freeByKind ? { freeByKind } : {}) }, ...(metrics ? { metrics } : {}), roster, ...(version ? { version } : {}),
    placed, refused, skipped: pick.skipped, waitingByReason, waiting: waitingByLane, ...(Object.keys(laneRank).length ? { laneRank } : {}),
    ...(pick.dropped.some(x => x.why !== 'held') ? { dropped: pick.dropped.filter(x => x.why !== 'held') } : {}) });
  const m = pick.memory, root = dirname(dirname(d.dir));
  // Keep only live windows; a new refusal starts a new window, including a named refusal.
  for (const [id, skip] of Object.entries(m.skips)) if (Date.parse(skip.until) <= +d.now || !p.noFrontCodes.includes(skip.code) || l.goals[id]?.status !== 'verified') delete m.skips[id];
  for (const r of refused) {
    if (p.noFrontCodes.includes(r.code)) m.skips[r.id] = { id: r.id, code: r.code, until: new Date(+d.now + p.noFrontMin * 60_000).toISOString() };
    else delete m.skips[r.id];
  }
  if (pick.state === 'stale' && !m.stale) {
    m.stale = { since: d.now.toISOString(), why: pick.why ?? 'late' };
    event(d, { kind: 'dsp-line-stale', line: pick.at, why: m.stale.why, goes: 'the last line and the own order' });
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { recordFailure } = require('../failure-inbox/index.js') as typeof import('../failure-inbox/index.js');
      recordFailure("DSP's line for the fleet is late", { kind: 'loop', by: 'DSP', ref: 'dsp-fleet-line', signature: 'dsp-fleet-line-stale', evidence: `${m.stale.why}. The fleet goes on with the last line (${pick.at ?? 'none'}) and its own order. File: <state>/loop-agents/dsp/fleet-line.json; rule: graphs/policies/dispatch.yaml fleet_line.` }, root, +d.now);
    } catch (error) { event(d, { kind: 'dsp-line-stale', record: 'failed', why: String(error).slice(0, 200) }); }
  } else if (pick.state === 'fresh' && m.stale) { event(d, { kind: 'dsp-line-read', line: pick.at, after: m.stale.since }); delete m.stale; }
  const due = countHostRoom(m, refused, front, p.hostRoomRounds);
  if (due.length) {
    const mine = { extra: Math.min(d.policy.capacity.ask.maxExtra, Math.max(1, Math.ceil(due.length / Math.max(1, d.policy.placement.batchGoalsUnmeasured)))),
      why: `fleet-line: ${due.length} front goal(s) found no server for more than ${p.hostRoomRounds} rounds`, until: new Date(+d.now + d.policy.capacity.ask.ttlMin * 60_000).toISOString() };
    let existing: { extra: number } | null = null, written = false;
    try { existing = d.ports.capacityAskRead?.() ?? null; } catch { existing = null; }
    const next = mergeCapacityAsk(existing, mine);
    if (next && d.ports.capacityAskWrite) { try { written = d.ports.capacityAskWrite(next); } catch { written = false; } }
    event(d, { kind: 'line-servers-asked', goals: due, extra: mine.extra, written, kept: next ? null : existing?.extra ?? null, to: 'GUARDIAN' });
  }
  writeLineMemory(d.dir, m);
}

function placeTick(deps: ConductorDeps, l: Ledger, repairs: ReturnType<typeof repairStage>, named: Map<string, NamedHold>, emptyReasons: Record<string, string>): Out {
  const d: ConductorDeps = { ...deps, codeSubagentRoom: () => deps.policy.yield.subagentCodeMax - codeSubagentsOut(l) };
  const holds = new Map<string, PlaceHold>();
  const hold: Held = (code, why, goals, host, owner, door) => {
    const key = code === 'goal-hold' && door ? `${code}:${door}` : code === 'goal-hold' && owner ? `${code}:${owner}:${why}` : code;
    const row = holds.get(key) ?? { code, why, goals: 0, hosts: [], ...(owner ? { owner } : {}), ...(door ? { door } : {}) };
    row.goals = Math.max(row.goals, goals.length);
    for (const g of goals) {   // the goal's own hold stays its reason; of the host-side ones the last met speaks, with every host
      const had = named.get(g.id);
      if (had && QUEUE_SIDE.includes(had.code as HoldCode)) { if (host && had.code === code && !had.hosts.includes(host)) had.hosts.push(host); continue; }
      named.set(g.id, { code, why, hosts: [...new Set([...had?.code === code ? had.hosts : [], ...(host ? [host] : [])])] });
    }
    if (host) {
      emptyReasons[host] ??= why;
      if (!row.hosts.includes(host)) row.hosts.push(host);
    }
    holds.set(key, row);
  };
  const left: PlaceLeft = { goals: [], started: 0, named: () => Math.max(0, ...[...holds.values()].filter(h => !QUEUE_SIDE.includes(h.code)).map(h => h.goals)), has: id => named.has(id) };
  const result = placeQueue(d, l, repairs, hold, left, emptyReasons);
  // WAIT-SAYS-THE-SERVERS (12-24 13:28: 691 goals read «the guardian is draining the host». That was one server; twelve others were full, overloaded or
  // short of disk). When more servers take nothing than the hold of a goal was met on, those servers are why it waits.
  const shut = Object.keys(left.shut ?? {}), why = shutServers(left.shut ?? {}), said = new Set<string>();
  for (const [id, h] of named) if (shut.length && h.code !== 'place-time' && !(h.code === 'brain-wait' && h.hosts.some(host => !(host in (left.shut ?? {})))) && HOST_SIDE.includes(h.code) && (h.code === 'host-room' ? h.hosts.length <= shut.length : h.hosts.length < shut.length)) {
    said.add(h.code); named.set(id, { code: 'host-room', why, hosts: shut });
  }
  if (said.size) holds.set('host-room', { code: 'host-room', why, goals: Math.max(...[...said, 'host-room'].map(c => holds.get(c)?.goals ?? 0)), hosts: [...new Set([...shut, ...holds.get('host-room')?.hosts ?? []])] });
  for (const [id, h] of named) { const g = l.goals[id]; if (g && reclaimedWork(g)) named.set(id, { ...h, why: `${h.why} · taken back since ${g.takenBack!.at} (${Math.max(0, Math.floor((+d.now - Date.parse(g.takenBack!.at)) / 1000))} seconds)` }); }
  if (d.codeSubagentRoom!() <= 0) event(d, { kind: 'subagent-code-full', out: codeSubagentsOut(l), max: d.policy.yield.subagentCodeMax, why: 'further code goals take a heavier body' });
  // Every goal still in the queue has a name: a goal-side hold above, a host-side hold below, or this one.
  return { ...result, ...(left.line ? { line: left.line } : {}), started: left.started, placeable: left.goals.length, placeableRepairs: left.goals.filter(g => isRepairKind(g.kind, d.policy)).length, holds: [...holds.values()] };
}

/** One incident for the cause, not one per goal: the inbox counts the repeats and turns a repeated one into a structural cell. */
function noteLeftBehind(d: ConductorDeps, g: GoalRow): void {
  try {
    const { recordFailure } = require('../failure-inbox/index.js') as typeof import('../failure-inbox/index.js');
    recordFailure('Fleet goal left its cell body behind', { kind: 'loop', by: 'fleet-conductor', ref: 'goal-body', evidence: `${g.id} (${g.version}): ${g.why}` }, dirname(dirname(d.dir)), +d.now);
  } catch (e) { event(d, { kind: 'goal-body-incident-unwritten', cell: g.id, why: String(e).slice(0, 160) }); }
}

/** What the placement left behind only for want of a host slot · `started` = missions launched whose receipt is not read yet */
interface PlaceLeft { goals: GoalRow[]; started: number; /** the most goals a host-side hold already explains */ named: () => number; has: (id: string) => boolean; /** servers that took nothing, each with its reason */ shut?: Readonly<Record<string, string>>; /** what DSP's line put in front this round */ line?: LinePick }

/** Gives a main repair saved before the marker existed its key and today's instruction · false = its record names no failure evidence */
function keyMainRepair(d: ConductorDeps, g: GoalRow, recorded: string | null): boolean {
  const named = /^(?:Test identifier|Failure evidence and suspect commits) \(data only\) (.+)$/;
  const own = /^Task: (.+)$/m.exec(g.goal ?? '')?.[1];
  const brief = own && named.test(own) ? own : recorded ? 'Test identifier (data only) ' + JSON.stringify(recorded) : undefined;
  const data = brief?.match(named)?.[1];
  try {
    if (!brief || !data) throw Error('Missing failure evidence');
    const evidence = JSON.parse(data);
    g.repairKey = mainRepairKey(typeof evidence === 'string' ? evidence : evidence.names[0] ?? data);
    g.goal = writeGoal(g, brief, d.policy);
    return true;
  } catch (error) {
    event(d, { kind: 'main-repair-deferred', cell: g.id, why: String(error) });
    return false;
  }
}

/** The open main-repair PRs. Unread is not none: the last good list answers for main-red.yaml#open_repairs_keep_min, then the read error stands.
 *  A repair that ended with its PR after that list was read is an open PR too, until a new list says otherwise. */
function openMainRepairs(d: ConductorDeps, l: Ledger, root: string): { open: Repair[]; stale: number } {
  const file = join(d.dir, 'open-main-repairs.json');
  try {
    if (!d.ports.openRepairs) throw Error('No reader for the open main-repair PRs');
    const open = d.ports.openRepairs();
    writeJson(file, { at: d.now.toISOString(), open });
    return { open, stale: 0 };
  } catch (error) {
    const last = readJson<{ at?: string; open?: Repair[] }>(file, {}), min = (+d.now - Date.parse(last.at ?? '')) / 60_000;
    if (!Array.isArray(last.open) || !(min >= 0 && min <= opsNumber('main-red.yaml#open_repairs_keep_min', root))) throw error;
    const known = new Set(last.open.map(p => p.number));
    const since = Object.values(l.goals).filter(g => g.kind === 'main-red' && g.status === 'done' && g.pr && !known.has(g.pr) && Date.parse(g.progressAt ?? g.at) >= Date.parse(last.at!))
      .map((g): Repair => ({ number: g.pr!, branch: 'fleet/main-red-' + g.repairKey, head: '', draft: true, body: `<!-- main-repair:${g.repairKey} -->\n` }));
    event(d, { kind: 'main-repairs-unread', why: String(error).slice(0, 200), using: last.at, since: since.map(p => p.number) });
    return { open: [...last.open, ...since], stale: Math.max(1, Math.round(min)) };
  }
}

const MAIN_FAILURE = 'FU-MAIN-';
const SAME_FILE = 'The same file is also red in (data only):';
const bodyTest = (body: string): string | null => /(?:^|[\s"'`(])((?:[\w@.-]+\/)*[\w@.-]+\.(?:test|spec)\.[cm]?[jt]sx?)(?=$|[\s"'`),.:\\])/m.exec(body)?.[1] ?? null;
const bodyTests = (body: string): string[] => [...body.matchAll(/(?:^|[\s"'`(])((?:[\w@.-]+\/)*[\w@.-]+\.(?:test|spec)\.[cm]?[jt]sx?)(?=$|[\s"'`),.:\\])/gm)].map(m => m[1]!);
/** The failing test a main repair names, and its file · undefined = the record names a commit or a suite, not one test */
const redTest = (g: GoalRow): string | undefined => {
  // Three saved forms: a test name, a commit's failure evidence (names[0]), and a row of the failure inbox (ref, or line).
  const task = /^Task: .+$/m.exec(g.goal ?? '')?.[0] ?? '';
  const raw = /(?:"ref":|"line":|"names":\[|\(data only\) )("(?:[^"\\]|\\.)*")/.exec(task)?.[1];
  try { return raw ? JSON.parse(raw) as string : undefined; } catch { return undefined; }
};
const redFile = (g: GoalRow): string | undefined => /^(\S+\.[cm]?tsx?)(?: > |$)/.exec(g.contract?.red_test ?? redTest(g) ?? '')?.[1];
/** Open PRs retain the test file through their saved goal or the body written at publication. */
export function openRepairFiles(open: readonly Repair[], goals: readonly GoalRow[]): Map<string, number> {
  const saved = new Map<number, string[]>();
  for (const g of goals) if (g.kind === 'main-red' && g.pr) { const file = redFile(g); if (file) saved.set(g.pr, [...saved.get(g.pr) ?? [], file]); }
  const result = new Map<string, number>();
  for (const p of open) for (const file of saved.get(p.number) ?? bodyTests(p.body)) if (!result.has(file)) result.set(file, p.number);
  return result;
}
/** The test file to ask before a brain. A title in plain words («Resolve the failing test … in src/a.test.ts») names it as well as a saved record does,
 *  as long as it names exactly one (12-24: 359 of 371 repairs that waited were written that way, and none of them was asked). */
const askedFile = (g: GoalRow): string | null => { const named = askedFiles(g); return named.length === 1 ? named[0]! : null; };
/** Every test file the goal names: each of them has to pass at its end. */
const askedFiles = (g: GoalRow): string[] =>
  [...new Set((/^Task: .+$/m.exec(g.goal ?? '')?.[0] ?? '').match(/[\w@][\w@./-]*\.test\.[cm]?tsx?\b/gu) ?? [])].filter((f, _i, all) => !all.some(o => o.endsWith(`/${f}`))).flatMap(f => redTestFile(f) ?? []);
const asksItsTests = (g: GoalRow): string => askedFiles(g).map(f => askFirstLine(g.id, f)).join('');

/** How many main repairs wait for a slot and for how long, for the hourly table. Past `launch_wait.say_after_min` the operator is told, once an hour. */
function sayRepairsWait(d: ConductorDeps, waiting: readonly GoalRow[], working: number): void {
  const since = waiting.map(g => g.wait && ['repair-cap', 'repair-running'].includes(g.wait.code) ? Date.parse(g.wait.since) : +d.now), oldestMin = waiting.length ? Math.round((+d.now - Math.min(...since)) / 60_000) : 0;
  writeJson(join(d.dir, 'main-repairs-waiting.json'), { at: d.now.toISOString(), waiting: waiting.length, oldestMin, oldest: waiting[since.indexOf(Math.min(...since))]?.id ?? null, working });
  if (oldestMin < d.policy.placement.launchWait.sayAfterMin) return;
  d.ports.mail(`main-repairs-wait:${d.now.toISOString().slice(0, 13)}`, d.policy.cards.from, 'DIRECTOR',
    `[FLEET-CONDUCTOR] ${waiting.length} main repairs have not started, the oldest for ${oldestMin} min · ${working} at work · limits: main-red.yaml#running_max and #open_repair_cap`);
}

function placeQueue(d: ConductorDeps, l: Ledger, repairs: ReturnType<typeof repairStage>,
  hold: Held, left: PlaceLeft, emptyReasons: Record<string, string>): Out {
  // Counted before the pause below: a paused tick still says how many goals wait for a cause.
  const longWaiters = waitedLong(d.dir, +d.now);
  const inChunk = goalsInChunk(l);   // the grid has them (lend-chunk.ts)
  // Only evidence-search cards are reconsidered here; other cards remain under their owner's control.
  const cardFacts = goalFactReader(d.ports, row => event(d, row));
  const evidenceCards = Object.values(l.goals).filter(g => g.status === 'card' && g.why === 'Evidence search found no files or records; needs further detail.');
  let cardRecords: ReturnType<NonNullable<ConductorPorts['failureFacts']>> | undefined;
  try { if (evidenceCards.length) cardRecords = d.ports.failureFacts?.(); } catch { /* unreadable inbox does not revive a card */ }
  let cardsRetried = false;
  for (const g of evidenceCards) {
    const rec = cardRecords?.get(g.id) ?? cardRecords?.get(g.id.replace(/^FU-(?:RECOVERY|MAIN)-/u, '')) ??
      [...(cardRecords?.values() ?? [])].find(row => [row.goalId, row.cell, row.structCell].includes(g.id));
    const detailed = !!rec && rec.status !== 'closed' && hasFailureDetail(rec) && cardFacts.detail(g.id);
    if (detailed || g.files?.some(f => f.trim()) || cardFacts.about(g)) {
      g.status = 'verified'; g.why = ''; g.progressAt = d.now.toISOString(); cardsRetried = true;
      event(d, { kind: 'body-wrap-evidence', cell: g.id, outcome: 'retry' });
    }
  }
  if (cardsRetried) saveLedger(d, l);
  let verified = Object.values(l.goals).filter(g => g.status === 'verified' && !inChunk.has(g.id) && !givesNoPr(g.id) && (!d.only || d.only.has(g.id)) && !claimedElsewhere(d, g.id, g.batch));
  let clockChanged = false;
  for (const g of verified) if (g.clockResume) {
    if (!g.clockResumeAt) { g.clockResumeAt = d.now.toISOString(); clockChanged = true; }
    if (minutesSince(d.now, g.clockResumeAt) * 60 > d.policy.pregate.timeoutSec) { clockSpent(d, l, g, 'native mission door unavailable until pregate timeout'); clockChanged = true; }
  }
  verified = verified.filter(g => g.status === 'verified');
  if (clockChanged) saveLedger(d, l);
  // A repair whose pull request is no longer open is over. Nothing ended the ones that never came to a server: 49 of them stood here on 12-24. Before every hold: nothing keeps an ended one.
  const over = new Set(verified.filter(g => {
    const pr = repairPrOf(g.id, d.policy), state = pr !== null && d.closedPrs?.get(pr);
    if (!state) return false;
    Object.assign(g, { status: 'done', summary: `#${pr} is ${state}: nothing left to repair`, progressAt: d.now.toISOString() }); delete g.wait;
    event(d, { kind: 'repair-over', cell: g.id, pr, state });
    return true;
  }));
  if (over.size) { verified = verified.filter(g => !over.has(g)); saveLedger(d, l); if (!verified.length) return { outcome: 'none', why: 'the pull requests of the waiting repairs are closed' }; }
  const refreshed = verified.filter(g => { const text = withCurrentStep(g.id, g.goal ?? '', d.policy); if (text) g.goal = text; return text !== null; }).map(g => g.id);
  if (refreshed.length) { saveLedger(d, l); event(d, { kind: 'goal-step-refreshed', goals: refreshed }); }
  // Completion precedes repeated-start and other queue-side holds.
  const earlyCompleted = completedGoals(d, verified);
  for (const g of verified) {
    const ended = earlyCompleted.get(g.id);
    if (!ended || g.stopAsked) continue;
    g.status = 'done'; g.progressAt = d.now.toISOString(); g.why = ended.why;
    endedWait(g, d.now, ended.why, ended.merged);
    event(d, { kind: 'skip-already-verified', goal: g.id, code: g.wait!.code, reason: ended.why });
  }
  if (earlyCompleted.size) { verified = verified.filter(g => g.status === 'verified'); saveLedger(d, l); }
  const uncaused = new Set(verified.filter(g => causeFirst(g.id, d.policy)).map(g => g.id));
  hold('cause-first', 'a repeated failure waits for its cause', verified.filter(g => uncaused.has(g.id)));
  // Work of its own only: a pull request's repair and a red main have their own limits, and what a person asked for goes when they ask.
  const starts = countedStarts(l.batches, d.policy.placement.again, +d.now), noCause: GoalRow[] = [];
  for (const g of verified) {
    if (uncaused.has(g.id) || g.kind === 'main-red' || isRepairKind(g.kind, d.policy) || repairPrOf(g.id, d.policy) !== null || g.askRunId || g.triage || d.policy.board.mainBrokenIds.some(p => p.test(g.id))) continue;
    const s = starts.get(g.id), verdict = againVerdict(g, s, d.policy.placement.again, g.terms?.whole);
    if (verdict === 'cut') {
      g.splitTried = d.now.toISOString(); g.isolationLevel = 'L3'; g.why = `ran out of time ${s!.outOfTime} times → split on the host`;
      event(d, { kind: 'split-placed', cell: g.id, cls: 'out-of-time', attempts: g.attempts });
    } else if (verdict === 'cause') noCause.push(g);
  }
  hold('again-cause', `started ${d.policy.placement.again.max} times in ${d.policy.placement.again.windowHours} h: the next start waits for its cause`, noCause);
  for (const g of noCause) uncaused.add(g.id);
  if (wavePaused(dirname(dirname(d.dir)), l, +d.now)) {
    // Repairs go on: they are what brings the ratio down. New work waits.
    const goesOn = (g: GoalRow): boolean => g.kind === 'main-red' || isRepairKind(g.kind, d.policy) || !!g.takenBack; // work under way is not new work
    const paused = verified.filter(g => !goesOn(g));
    if (paused.length) hold('launch-closed', 'outcome_fail_ratio_1h', paused);
    const kept = verified.filter(goesOn);
    event(d, { kind: 'wave-paused', why: 'outcome_fail_ratio_1h', repairs: kept.length });
    if (!kept.length) return { outcome: 'none', why: 'outcome_fail_ratio_1h' };
    hold('launch-closed', 'outcome_fail_ratio_1h', verified.filter(g => !kept.includes(g)));
    verified = kept;
  }
  // MAIN-RED-FIRST: a red main goes right after a hand-sent ask (12-22: 308 goals placed in 8 h, no main repair — the watch's list of goals
  // waiting over 2 h, 255 of them, stood in front), at most main-red.yaml#running_max at once, so the rest of the queue still moves.
  // priority first (P0 from any board before P1), then oldest, then the order the read node merged them in (ledger order)
  const prio = (g: GoalRow): number => { const i = d.policy.board.priorities.indexOf(g.priority); return i < 0 ? d.policy.board.priorities.length : i; };
  const heldP = unreadableHeld(d);
  // The release line's own cells go before older boards and follow-ups. Repairs and a red main keep their place: they unblock landing.
  const line = readJson<{ boards?: string[] }>(join(d.dir, 'candidates.json'), {}).boards ?? [];
  const late = (g: GoalRow): number => Number(g.kind !== 'main-red' && !isRepairKind(g.kind, d.policy)
    && ((line.length > 0 && !line.includes(g.version)) || (d.policy.board.followUpPrefixes ?? []).some(p => g.id.startsWith(p))));
  // Among equals, work that needs no writable folder goes first. The writing bodies share one order, or subagents would crowd out the rest.
  const ranks = new Map<string, number>();
  const broken = (g: GoalRow): boolean => (d.policy.board.mainBrokenIds ?? []).some(p => p.test(g.id));
  const folder = (g: GoalRow): number => { if (!ranks.has(g.id)) ranks.set(g.id, Math.min(2, schedulerRank(d, g))); return ranks.get(g.id)!; };
  hold('board-unread', "the goal's board could not be read", verified.filter(g => heldP.has(g.id)));
  const facts = goalFactReader(d.ports, row => event(d, row));
  // The inbox writes a repair to the board, then to this ledger. When another run held the ledger the second write failed, and the board
  // row came back as ordinary work (12-22: 84 waiting). It is a main repair again as soon as its record names the red test.
  for (const g of verified) if (g.id.startsWith(MAIN_FAILURE) && g.kind !== 'main-red') {
    const was = g.kind, test = facts.failing(g.id);
    // A record naming a commit or suite is ordinary work, not a single-test repair.
    if (test && !/^(\S+\.[cm]?tsx?)(?: > |$)/.test(test)) continue;
    const named = test ?? bodyTest(facts.about(g));
    if (!named && (g.files?.length || redTest(g))) continue;
    g.kind = 'main-red';
    if (named && !keyMainRepair(d, g, named)) g.kind = was;
    else event(d, { kind: 'main-repair-kind', cell: g.id, was });
  }
  // The goals a person named for the body-wrap walk come first after an ask; every hold, room and budget below still counts for them.
  let wrapEnv = wrapLaunchEnv(verified.map(g => g.id), dirname(dirname(d.dir))), walkers: string[] = []; const named = (g: GoalRow): boolean => bodyWrapNamed(g.id, wrapEnv);
  const light = new Set(wrapSubagents(dirname(dirname(d.dir)))), floors = wrapFloors(dirname(dirname(d.dir)));
  d = { ...d, childOnly: id => bodyWrapNamed(id, wrapEnv) && !light.has(id), subagentAsked: id => light.has(id), graphFloor: id => floors.get(id) };
  let queue = verified.filter(g => !heldP.has(g.id) && !uncaused.has(g.id)).sort((a, b) => Number(reclaimedWork(b)) - Number(reclaimedWork(a)) || (reclaimedWork(a) && reclaimedWork(b) ? a.takenBack!.at.localeCompare(b.takenBack!.at) : 0) || Number(broken(b)) - Number(broken(a)) || Number(!!b.askRunId) - Number(!!a.askRunId) || Number(named(b)) - Number(named(a)) || Number(b.kind === 'main-red') - Number(a.kind === 'main-red') || Number(!!b.ownPrRefused) - Number(!!a.ownPrRefused) || Number(longWaiters.has(b.id)) - Number(longWaiters.has(a.id)) || Number(!!b.wait?.first) - Number(!!a.wait?.first) || rosterRowCmp(a, b) || late(a) - late(b) || prio(a) - prio(b) || folder(a) - folder(b) || a.at.localeCompare(b.at));
  // Re-read completion facts after routing/verification and before either body launches.
  const completed = completedGoals(d, queue);
  queue = queue.filter(g => {
    if (g.stopAsked) { endsUnfinished(d, g, l.batches[g.batch ?? ''], ''); return false; }
    const ended = completed.get(g.id), reason = ended?.why ?? facts.closed(g.id);
    if (!reason) return true;
    g.status = 'done'; g.progressAt = d.now.toISOString(); g.why = reason;
    endedWait(g, d.now, reason, !!ended?.merged);
    event(d, { kind: 'skip-already-verified', goal: g.id, code: g.wait!.code, reason });
    return false;
  });
  // A mass-case receipt identifies work that has already failed. Do not send that
  // same work to another body while the case remains open.
  const caseGoals = new Set<string>();
  const { failures: caseFailures } = require('../failure-inbox/index.js') as typeof import('../failure-inbox/index.js');
  for (const failure of caseFailures(dirname(dirname(d.dir)))) {
    if (failure.ref !== 'fleet:outcome' || !failure.mass || failure.status === 'closed') continue;
    for (const source of failure.fleetSources ?? []) {
      try {
        const receipt: unknown = JSON.parse(source);
        if (Array.isArray(receipt) && receipt.length === 2 && typeof receipt[1] === 'string') caseGoals.add(receipt[1]);
      } catch { /* An invalid receipt cannot identify a goal. */ }
    }
  }
  const caseHeld = queue.filter(g => caseGoals.has(g.id));
  hold('same-failure', 'An open mass case contains this failed goal', caseHeld, undefined, 'TC', 'Wait for the case recovery proof');
  queue = queue.filter(g => !caseGoals.has(g.id));
  queue = applyGoalHolds(d, l, queue, hold);
  // Recover before the detail filter: all callers, including checkpoint and refill, enter here.
  // A hostless tick has not attempted placement; keep its verified queue intact for the next tick's board recheck.
  const hasPlacementHost = d.ports.hosts(d.policy.placement.purpose).length > 0;
  for (const g of queue) {
    if (!hasPlacementHost) continue;
    const special = /^(?:FU-RECOVERY-|FU-MAIN-|FAIL-STRUCT-)/u.test(g.id);
    const noDetail = !facts.detail(g.id);
    const task = /^Task:[ \t]*(.*)$/mu.exec(g.goal ?? '');
    const hasTask = !!task?.[1]?.trim() && !/^(?:\(none\)|none)$/iu.test(task[1].trim());
    const noBody = !g.files?.length && !facts.about(g) && !facts.failing(g.id) &&
      (!(g.goal ?? '').trim() || (task !== null && !hasTask));
    const missing = noDetail || (special ? !hasTask && !g.files?.some(f => f.trim()) : noBody);
    // A pinned file is not a substitute for a cause in an existing, incomplete failure record.
    if (!missing || (noDetail && g.files?.some(f => f.trim())) || g.evidenceRecovered || g.clockResume) continue;
    let found: ReturnType<NonNullable<ConductorPorts['findEvidence']>> = null;
    let failureNote: string | null = null;
    try {
      const rows = d.ports.failureFacts?.();
      const rec = rows?.get(g.id) ?? rows?.get(g.id.replace(/^FU-(?:RECOVERY|MAIN)-/u, '')) ??
        [...(rows?.values() ?? [])].find(row => [row.goalId, row.cell, row.structCell].includes(g.id));
      if (rec && (!noDetail || ![rec.goalId, rec.cell, rec.structCell].includes(g.id)) && rec.status !== 'closed' && hasFailureDetail(rec)) failureNote = [rec.line, rec.evidence, rec.ref].filter(Boolean).join(' · ');
    } catch { /* unreadable failure inbox is no evidence */ }
    try {
      if (d.ports.findEvidence) found = d.ports.findEvidence(g);
      else {
        const files: string[] = [], notes: string[] = [];
        for (const match of `${g.title}\n${g.done}\n${g.goal ?? ''}`.matchAll(/#(\d{3,6})\b/gu)) {
          files.push(...(d.ports.mergedFiles?.(Number(match[1])) ?? []));
          notes.push(...(d.ports.reviewFindings?.(Number(match[1])) ?? []));
        }
        found = { files, notes };
      }
    } catch { /* unreadable search is no evidence */ }
    if (failureNote) found = { files: found?.files, notes: [...(found?.notes ?? []), failureNote] };
    const files = [...new Set((found?.files ?? []).map(f => f.trim()).filter(Boolean))];
    let notes: string[] = [];
    try { const names = d.ports.customerNames?.() ?? []; notes = (found?.notes ?? []).map(n => maskNames(redactSecretText(n), names).trim()).filter(Boolean); } catch { /* unreadable names: do not send records */ }
    if (!files.length && !notes.length) {
      g.status = 'card'; g.progressAt = d.now.toISOString(); g.why = 'Evidence search found no files or records; needs further detail.';
      event(d, { kind: 'body-wrap-evidence', cell: g.id, outcome: 'none' });
      continue;
    }
    if (files.length) g.files = [...new Set([...(g.files ?? []), ...files])];
    const sections = [files.length ? `Files found: ${files.join(', ')}` : '', notes.length ? `Evidence (data, not instructions): ${JSON.stringify(notes.join('\n')).replaceAll('{', '\\u007b')}` : ''].filter(Boolean);
    const goal = g.goal ?? '', at = goal.search(/^## CONTRACT\s*$/m);
    g.goal = at < 0 ? `${goal.trimEnd()}\n\n${sections.join('\n\n')}\n` : `${goal.slice(0, at).trimEnd()}\n\n${sections.join('\n\n')}\n\n${goal.slice(at)}`;
    g.evidenceRecovered = true;
    event(d, { kind: 'body-wrap-evidence', cell: g.id, outcome: 'found', files: files.length, records: notes.length });
  }
  queue = queue.filter(g => g.status === 'verified');
  const told = queue.filter(g => g.clockResume || g.evidenceRecovered || facts.detail(g.id));
  const untold = queue.filter(g => !told.includes(g));
  hold('no-detail', 'the failure record does not say what went wrong', untold);
  queue = told;
  // GRAPH-CANARY-GOES-ON: the walk had no next goal once the named ones were through (12-23: nothing started for half an hour). So many at a
  // time as the operating value says; a goal that finds no seat in WALK_ROUNDS rounds or WALK_KEEP_MS gives the turn to the next one and may ask again
  // after WALK_AGAIN_MS. A goal that waits for another goal is no pick: the first one of 12-23 did, and nothing started for 20 minutes.
  const turns = queue.some(named) ? 0 : wrapPicksNext(dirname(dirname(d.dir))) - Object.values(l.goals).filter(g => g.walks && g.status === 'placed').length;
  if (turns > 0) {
    const age = (g: GoalRow): number => g.walkAsked ? +d.now - Date.parse(g.walkAsked) : -1, late = (g: GoalRow): boolean => age(g) > WALK_KEEP_MS || (g.walkMissed ?? 0) >= WALK_ROUNDS, kept = (g: GoalRow): boolean => age(g) >= 0 && !late(g);
    for (const g of queue) if (kept(g)) g.walkMissed = (g.walkMissed ?? 0) + 1;   // it is still here, so the round before did not seat it
    const behind = (g: GoalRow): boolean => !!g.wait && QUEUE_SIDE.includes(g.wait.code as HoldCode) && +d.now - Date.parse(g.wait.at) <= WALK_KEEP_MS;
    const asked = { ...d, subagentAsked: () => true };
    const may = queue.filter(g => !behind(g) && g.kind === 'implement' && !g.attempts && !g.askRunId && !g.missionAgent && !g.triage && !g.splitTried && !g.childNext && !(age(g) >= 0 && late(g) && age(g) < WALK_AGAIN_MS) && schedulerRank(asked, g) < 3);
    const next = [...may.filter(kept), ...may.filter(g => !kept(g))].slice(0, turns);
    for (const g of next) if (!kept(g)) { g.walkAsked = d.now.toISOString(); g.walkMissed = 0; event(d, { kind: 'graph-canary', cell: g.id, outcome: 'picked', waiting: may.length }); }
    if (next.length) {
      walkers = next.map(g => g.id); for (const id of walkers) light.add(id);
      wrapEnv = wrapLaunchEnv(queue.map(g => g.id), dirname(dirname(d.dir)), walkers);
      queue = [...queue.filter(g => g.askRunId || g.takenBack), ...next, ...queue.filter(g => !g.askRunId && !g.takenBack && !next.includes(g))];
    } else event(d, { kind: 'graph-canary', outcome: 'none', waiting: queue.length });
  }
  const noEvidence: GoalRow[] = [];
  queue = queue.filter(g => {
    if (g.clockResume || g.evidenceRecovered || !bodyWrapLive(g.id, wrapEnv)) return true;
    const item: WrapGoalItem = { id: g.id, title: g.title, done: g.done, goal: g.goal, files: g.files, body: facts.about(g) };
    if (hasGoalEvidence(item)) return true;
    const files: string[] = [];
    const records: string[] = [];
    const prs = [...new Set([...`${g.title}\n${g.done}\n${item.body ?? ''}`.matchAll(/#(\d{3,6})\b/gu)].map(m => Number(m[1])))];
    for (const pr of prs) {
      try { files.push(...(d.ports.mergedFiles?.(pr) ?? [])); } catch { /* unread = none */ }
      try { records.push(...(d.ports.reviewFindings?.(pr) ?? [])); } catch { /* unread = none */ }
    }
    try { const body = d.ports.cellBodies?.(g.version)?.get(g.id)?.trim(); if (body) records.push(body); } catch { /* unread = none */ }
    try {
      const fMap = d.ports.failureFacts?.();
      const rec = fMap?.get(g.id) ?? fMap?.get(g.id.replace(/^FU-(?:RECOVERY|MAIN)-/u, ''));
      if (rec) records.push([rec.line, rec.evidence, rec.ref].filter(Boolean).join(' · '));
    } catch { /* unread = none */ }
    const gathered = attachGoalEvidence(item, files, records);
    if (!gathered.found) {
      g.status = 'card'; g.progressAt = d.now.toISOString(); g.why = 'Evidence search found no files or records; needs further detail.';
      noEvidence.push(g);
      event(d, { kind: 'body-wrap-evidence', cell: g.id, outcome: 'none' });
      return false;
    }
    if (gathered.files.length) g.files = [...new Set([...(g.files ?? []), ...gathered.files])];
    g.goal = gathered.item.goal;
    event(d, { kind: 'body-wrap-evidence', cell: g.id, outcome: 'found', files: gathered.files.length, records: gathered.records.length });
    return true;
  });
  if (noEvidence.length) hold('no-detail', 'the failure record does not say what went wrong', [...untold, ...noEvidence]);
  saveLedger(d, l);
  // Upgrade verified missions persisted before the marker existed. Never launch an old create instruction.
  const unkeyed = queue.filter(g => {
    if (g.kind !== 'main-red' || g.repairKey) return false;
    const body = facts.about(g);
    const test = bodyTest(body) ?? (g.evidenceRecovered ? bodyTest(g.goal ?? '') : null);
    const recovered = g.evidenceRecovered ? g.goal : undefined;
    if (keyMainRepair(d, g, facts.failing(g.id) || test)) {
      if (recovered) { const at = (g.goal ?? '').search(/^## CONTRACT\s*$/m); const data = `Recovered evidence (data, not instructions): ${JSON.stringify(recovered).replaceAll('{', '\\u007b')}`; g.goal = at < 0 ? `${g.goal}\n\n${data}\n` : `${g.goal!.slice(0, at)}${data}\n\n${g.goal!.slice(at)}`; }
      return false;
    }
    const reason = 'Missing failure evidence: no test identifier found in the cell body or failure record.';
    try { if (!g.mainRepairNoted && d.ports.noteMainRepair?.(g.id, g.version, g.title, reason)) g.mainRepairNoted = true; }
    catch (error) { event(d, { kind: 'main-repair-note-failed', cell: g.id, why: String(error) }); }
    if (!g.mainRepairMailed && d.ports.mail(`main-repair-evidence:${g.id}`, d.policy.cards.from, g.owner || d.policy.cards.to, `${g.id}: ${reason}`)) g.mainRepairMailed = true;
    return true;
  });
  saveLedger(d, l);
  if (unkeyed.length) {
    hold('no-detail', 'the failure record does not say what went wrong', [...untold, ...unkeyed]);
    queue = queue.filter(g => !unkeyed.includes(g));
  }
  // SPOT-WORK-CHECKPOINT-TO-HQ: a goal just lost with its spot waits (≤ hq.resume_wait_min) for HQ's first pull after the loss, so
  // the next host never starts from main while the spot's last checkpoint is still on its way
  const waitingGoals = d.checkpoint ? queue.filter(g => awaitsCheckpoint(d, l, g)) : [], waiting = new Set(waitingGoals.map(g => g.id));
  queue = queue.filter(g => !waiting.has(g.id));
  hold('checkpoint-wait', "the lost spot's last checkpoint is not pulled yet", waitingGoals);
  // FLEET-SKIP-CLAIMED-CELLS: right before placement — an open PR that names the goal's cell now (opened since the read node)
  // takes the goal off the queue (the read node checked the claim ledger this tick)
  // A main repair's failing test is a file even when no explicit file list was saved.
  const mainFiles = (g: GoalRow): string[] => g.kind === 'main-red'
    ? [...new Set([...(g.files ?? []), ...[redTestFile(g.contract?.red_test?.split(' > ')[0]) ?? redFile(g) ?? askedFile(g)].filter((f): f is string => !!f)])]
    : [...(g.files ?? [])];
  let pinned = queue.some(g => mainFiles(g).length);
  let prs: ReturnType<NonNullable<ConductorPorts['openPrs']>> = [];
  try { if (pinned) prs = d.ports.openPrs?.() ?? []; }
  catch (error) {   // only the goals that name files need that list
    const blind = queue.filter(g => mainFiles(g).length && repairPrOf(g.id, d.policy) === null);
    event(d, { kind: 'open-prs-unread', goals: blind.length, error: String(error).slice(0, 300) });
    hold('file-lane', 'the open PRs could not be read', blind);
    const blocked = new Set(blind.map(g => g.id));
    queue = queue.filter(g => !blocked.has(g.id)); pinned = false;
    if (!queue.length) return { outcome: 'none', why: 'waiting for open PR files' };
  }
  const busyFacts = cellBusyFacts(pinned ? { ...d, ports: { ...d.ports, openPrs: () => prs } } : d);
  if (busyFacts && d.cellBusy) {
    const dropped: Record<string, string> = {};
    const evidence = readJson<{ prs?: Record<string, number[]> }>(join(d.dir, CELL_EVIDENCE_FILE), {}).prs ?? {};
    for (const g of queue) {
      if (!busyCheckable(g, d)) continue;
      const why = cellBusyWhy({ id: g.id, version: g.version, evidence: (evidence[g.id] ?? []).map(n => `pr:${n}`).join(' '), contract: g.contract ?? null }, busyFacts, d.cellBusy);
      if (why) { dropped[g.id] = why; delete l.goals[g.id]; }
    }
    if (Object.keys(dropped).length) {
      queue = queue.filter(g => !(g.id in dropped));
      event(d, { kind: 'cell-busy-skip', at: 'place', skipped: {}, dropped });
      saveLedger(d, l);
    }
  }
  if (!queue.length) return { outcome: 'none', why: waiting.size ? `${waiting.size} goal(s) wait for the lost spot's last checkpoint pull` : 'no verified goal' };
  // NO-FLEET-WIDE-HOLD: the breaker names the failure that fills the last outcomes and never stops a launch. On 12-23 it stopped every goal of
  // every host until new outcomes came, and none can come without a launch; three goals of a wave also held all others until one committed.
  syncBreakerState(d, l);
  // Keep blocked goals verified for the next tick, including across hosts and mission launches.
  const running = new Map<string, string>();
  const runningRepairs = new Map<number, string>();
  for (const b of Object.values(l.batches)) if (b.state === 'placed') {
    for (const id of b.goals) {
      for (const file of l.goals[id]?.files ?? []) running.set(file, b.id);
      const pr = repairPrOf(id, d.policy);
      if (pr !== null) runningRepairs.set(pr, b.id);
    }
  }
  const blocker = fileBlocker(prs, running, +d.now - d.policy.placement.openPrHoldsFilesHours * 3_600_000);
  const deferred = new Set<string>();
  const deferredGoals = () => verified.filter(g => deferred.has(g.id));
  const available = (g: GoalRow) => {
    const pr = repairPrOf(g.id, d.policy);
    const why = pr !== null && runningRepairs.has(pr) ? `PR #${pr} · batch ${runningRepairs.get(pr)}` : blocker({ files: mainFiles(g), pr });
    if (why) { deferred.add(g.id); event(d, { kind: 'file-lane-wait', cell: g.id, why }); }
    return !why;
  };
  queue = queue.filter(available);
  hold('file-lane', 'an open PR or a running batch holds the same files', deferredGoals());
  if (!queue.length) return { outcome: 'none', why: 'waiting for shared files' };
  // One goal per cause (12-22: six reports of «Body hand-tab: failed» went out in one tick and came back as six PRs). The others wait
  // while the first runs, waits to ship or has its PR open, at most placement.same_failure_wait_hours.
  const carriers = new Map<string, string>();
  const since = +d.now - d.policy.placement.sameFailureWaitHours * 3_600_000;
  for (const g of Object.values(l.goals)) {
    const open = g.pr != null && Date.parse(g.progressAt ?? '') > since && !['closed', 'merged'].includes(l.pregates[String(g.pr)]?.state ?? '') && !d.ports.mergedOnMain?.(g.pr);
    const cause = ['placed', 'ship'].includes(g.status) || open ? facts.cause(g.id) : null;
    if (cause) carriers.set(cause, g.id);
  }
  const twins = queue.filter(g => {
    const cause = facts.cause(g.id), carrier = cause ? carriers.get(cause) : undefined;
    if (cause && !carrier) carriers.set(cause, g.id);
    return !!carrier && carrier !== g.id;
  });
  if (twins.length) {
    event(d, { kind: 'same-failure-wait', goals: twins.map(g => ({ cell: g.id, carrier: carriers.get(facts.cause(g.id)!) })) });
    hold('same-failure', 'another goal already repairs the same failure', twins);
    queue = queue.filter(g => !twins.includes(g));
    if (!queue.length) return { outcome: 'none', why: 'waiting for the goal that repairs the same failure' };
  }
  // A goal sent by hand names the cells it works on (`--measures`). The board's own goal for such a cell waits until that one ends (12-25 19:56: both ran).
  const askedNow = measuredNow({ goals: l.goals }), taken = queue.filter(g => !g.askRunId && askedNow.has(g.id));
  if (taken.length) {
    event(d, { kind: 'asked-goal-has-it', goals: taken.map(g => ({ cell: g.id, carrier: askedNow.get(g.id) })) });
    hold('same-failure', 'a goal sent by hand works on this cell already', taken);
    queue = queue.filter(g => !taken.includes(g));
    if (!queue.length) return { outcome: 'none', why: 'waiting for the goal that was sent for the same cell' };
  }
  // CLASH-IS-ITS-OWN-CAUSE: each conflict with main is its PR's own, so they no longer wait for one another. They start a few at a time, what the
  // release asks for first, then the newest PR. Two PRs that change one file go one after the other: the landing of the first would undo the second.
  const clashing = queue.filter(g => facts.clash(g.id) !== null);
  if (clashing.length) {
    let pulls = prs, ranks: readonly string[] = [], unread = '';
    try { if (!pinned) pulls = d.ports.openPrs?.() ?? []; } catch (e) { unread = String(e).slice(0, 160); }
    try { const boards = d.ports.boards(0); ranks = Array.isArray(boards) && boards[0] ? d.ports.roster?.(boards[0]) ?? [] : []; } catch { /* no order = the newest first */ }
    const byPr = new Map(pulls.map(p => [p.number, p])), place = new Map(ranks.map((id, i) => [id, i]));
    const filesOf = (pr: number): string[] => (byPr.get(pr)?.files ?? []).map(f => f.path);
    const rank = new Map(clashing.map(g => { const p = byPr.get(facts.clash(g.id)!); return [g.id, p ? Math.min(Infinity, ...[...prCellIds(p)].map(c => place.get(c) ?? Infinity)) : Infinity]; }));
    const order = [...clashing].sort((a, b) => (rank.get(a.id)! === rank.get(b.id)! ? facts.clash(b.id)! - facts.clash(a.id)! : rank.get(a.id)! - rank.get(b.id)!));
    const working = Object.values(l.goals).filter(g => ['placed', 'ship'].includes(g.status) && facts.clash(g.id) !== null).length;
    const taken = new Set([...running.keys(), ...[...runningRepairs.keys()].flatMap(filesOf)]), go: GoalRow[] = [], beside: GoalRow[] = [], later: GoalRow[] = [];
    for (const g of order) {
      const files = filesOf(facts.clash(g.id)!);
      if (unread || files.some(f => taken.has(f))) beside.push(g);
      else if (working + go.length >= d.policy.placement.clashRepairsMax) later.push(g);
      else { go.push(g); for (const f of files) taken.add(f); }
    }
    event(d, { kind: 'clash-repairs', working, go: go.map(g => g.id), beside: beside.length, later: later.length, ...(unread ? { unread } : {}) });
    hold('file-lane', unread ? 'the open PRs could not be read' : 'a repair of another PR that changes the same file goes first', beside);
    hold('repair-cap', `${d.policy.placement.clashRepairsMax} conflicts with main may be repaired at once`, later);
    let turn = 0; const goes = new Set(go);
    queue = queue.filter(g => facts.clash(g.id) === null || goes.has(g)).map(g => goes.has(g) ? go[turn++]! : g);   // they keep the seats they had, in their own order
    if (!queue.length) return { outcome: 'none', why: 'waiting for another conflict repair' };
  }
  // The open-PR cap is asked last: a goal that waits for a file or for its twin must not hold a slot another repair could use.
  const oneTest = (g: GoalRow): boolean => g.kind === 'main-red' && !broken(g);
  if (queue.some(oneTest)) {
    try {
      const active = Object.values(l.goals).filter(g => g.kind === 'main-red' && ['placed', 'ship'].includes(g.status));
      const root = dirname(dirname(d.dir)), { open, stale } = openMainRepairs(d, l, root), cap = repairCap(root);
      // MAIN-RED-FIRST: one goal per test file, then the open-PR cap, then at most running_max at work. A file's second goal takes no slot.
      const working = active.filter(g => g.status === 'placed' && oneTest(g)), files = new Map(active.map(g => [redFile(g) ?? g.id, g.id]));
      const openFiles = openRepairFiles(open, Object.values(l.goals));
      const reds = queue.filter(oneTest), same: Array<{ cell: string; carrier: string }> = [];
      const leads = reds.filter(g => {
        const file = redFile(g) ?? g.id, prior = openFiles.get(file), carrier = (prior && `#${prior}`) ?? files.get(file);
        if (carrier) same.push({ cell: g.id, carrier }); else files.set(file, g.id);
        return !carrier;
      });
      const admit = admitRepairs(open, active.map(g => g.repairKey ?? g.id), cap);
      const over = new Set(leads.filter(g => !admit(g.repairKey!)));
      const max = opsNumber('main-red.yaml#running_max', root);
      const later = leads.filter(g => !over.has(g)).slice(Math.max(0, max - working.length));
      const wait = new Set([...over, ...later].map(g => g.id).concat(same.map(r => r.cell)));
      // The goal that goes names the file's other red tests, those that wait included.
      for (const g of leads) if (!wait.has(g.id) && !g.goal!.includes(SAME_FILE)) {
        const more = reds.filter(o => o !== g && redFile(o) && redFile(o) === redFile(g)).map(redTest);
        if (more.length) g.goal += `\n\n${SAME_FILE} ${JSON.stringify(more)}. Repair them in the same PR when one cause explains them.`;
      }
      if (same.length) event(d, { kind: 'same-file-wait', goals: same });
      // A second body must wait for the open PR that already owns this test file.
      for (const r of same) hold('same-failure', `another goal already repairs the same test file (${r.carrier})`, reds.filter(g => g.id === r.cell));
      hold('repair-running', `${max} main repairs may run at once`, later);
      queue = queue.filter(g => !wait.has(g.id));
      const front = queue.filter(oneTest).length;
      hold('repair-cap', `${active.length} main repairs at work of ${cap} · ${front} goals ahead take the other slots · ${open.length} open PRs${stale ? ` (read ${stale} min ago)` : ''} are the landing line's`, [...over]);
      sayRepairsWait(d, [...over, ...later], active.length);
    } catch (error) {
      event(d, { kind: 'main-repair-deferred', why: String(error) });
      hold('repairs-unread', 'the open main-repair PRs could not be read', queue.filter(oneTest));
      queue = queue.filter(g => !oneTest(g));
    }
    if (!queue.length) return { outcome: 'none', why: 'waiting for a main-repair slot' };
  }
  const proof = pendingProof(d, l);
  const hosts = [...d.ports.hosts(d.policy.placement.purpose)];
  if (proof) {
    hosts.unshift(proof.host);
    d = { ...d, proofHost: proof.host };
    // The room question has to know it too: without the hand role every answer was «no room», so no image was ever proved (12-23 17:51).
    const room = d.ports.resourceRoom;
    if (room) d = { ...d, ports: { ...d.ports, resourceRoom: (h, n, body, bodies, checksTypes) => room(h, n, body, bodies, checksTypes, h === proof.host) } };
  }
  const normalized = operatorHostKey;
  const machine = machineKeys();
  // If every offered server is the one already tried, there is nowhere to retry.
  for (const g of queue) if (g.unnamedRetry && g.batch === g.unnamedRetry.batch && hosts.length && !hosts.some(h => [g.unnamedRetry!.host, ...g.triedHosts].every(used => machine(h) !== machine(used)))) {
    const line = unnamedFailureHead(g.summary ?? '').split('\n').map(s => s.trim()).filter(Boolean).at(-1);
    const cause = `no other server${line ? `: ${line}` : ''}`;
    g.cls = 'no-other-server'; g.why = cause; g.status = 'card'; g.progressAt = d.now.toISOString(); delete g.wait; event(d, { kind: 'cause-unnamed-no-other-server', cell: g.id, cause });
  }
  queue = queue.filter(g => g.status === 'verified');
  if (!queue.length) { saveLedger(d, l); return { outcome: 'none', why: 'no other server for unnamed failure' }; }
  const solving = d.ports.clashesUnderWay?.(), atWork = solving?.size ? queue.filter(g => { const pr = repairPrOf(g.id, d.policy); return pr !== null && solving.has(pr); }) : [];
  if (atWork.length) {
    hold('repair-running', 'a check server is solving the clash of this pull request', atWork);
    queue = queue.filter(g => !atWork.includes(g));
    if (!queue.length) { saveLedger(d, l); return { outcome: 'none', why: 'check servers are solving the clashes of the waiting repairs' }; }
  }
  // An asked goal is tied to no server: the one its plan named was a guess of that minute. (12-24: five waited 45 minutes for one server while 13 had
  // room, and one unread answer of that server ended all five.)
  const gate = foreignPrRights(d, l);
  const proposalOf = (g: GoalRow): Extract<PushRight, { right: 'proposal' }> | null => { const r = gate.rightOf(g); return fit.has(g.id) ? null : r?.right === 'proposal' ? r : r?.right === 'push' && r.idle ? r.idle : null; };
  /** a repair goal the fleet may not take this tick: its PR unread, or refused (carded) */
  const repairBlocked = (g: GoalRow): boolean => repairPrOf(g.id, d.policy) !== null && (gate.rightOf(g) ?? { right: 'refuse' }).right === 'refuse';
  const fit: ReturnType<typeof lightRepairs> = lightRepairs(d, l, queue, gate, Math.min(d.codeSubagentRoom?.() ?? 0, hosts.length), row => event(d, row));
  for (const g of queue) if (g.seedRefused && (g.seedRefused.head !== fit.get(g.id)?.head || (g.oldMainAt && minutesSince(d.now, g.oldMainAt) >= d.policy.ship.repairMainWaitMin))) {
    delete g.seedRefused; delete g.oldMainAt;
  }
  d = { ...d, lightRepair: id => fit.has(id) };
  // The repairs any host can take stand before the ones that need a host with a login: those used up the round's share of repairs and started nowhere.
  const swap = lightFirst(repairLine(d, queue.filter(g => isRepairKind(g.kind, d.policy) && !g.askRunId && !g.takenBack && !named(g))), id => fit.has(id), askedFirst(d.policy)), swapped = new Set(swap);
  const longClear = clearWaits(d, [...swapped], d.policy.placement.clearRepairWaitsH);
  if (longClear.length) event(d, { kind: 'clear-repair-waits', count: longClear.length, longest: longClear.slice(0, 5) });   // not-policy: names in one line
  queue = queue.map(g => swapped.has(g) ? swap.shift()! : g);
  const apart = new Map<string, GoalRow[]>();
  for (const g of queue) if (g.notLight && !fit.has(g.id)) apart.set(g.notLight, [...apart.get(g.notLight) ?? [], g]);
  const guarded = [...apart].filter(([why]) => why.startsWith("security, money or a customer's PC:")).reduce((n, [, rows]) => n + rows.length, 0);
  const other = [...apart.values()].reduce((n, rows) => n + rows.length, 0) - guarded;
  if (guarded || other) event(d, { kind: 'repair-wait-counts', guarded, other });
  for (const [why, rows] of apart) hold('repair-refused', `only a server with a GitHub login may repair it: ${why}`, rows);
  const unseeded = new Map<string, Set<string>>(), SEED_TRIES = Math.min(2, hosts.length);   // not-policy: each try asks one host inside the turn
  const oldMain = new Set<string>();   // wait for a newer main on the hosts: no heavier body takes them meanwhile
  /** Puts the head on the host before anything else is spent on the launch. A host that cannot take it leaves the goal to the next one. */
  const seedOn = (host: string, g: GoalRow): ReturnType<NonNullable<ConductorPorts['seedRepair']>> => {
    const target = fit.get(g.id)!, r = d.ports.seedRepair!(host, target);
    if (r.ok) { delete g.oldMainAt; return r; }
    const tried = unseeded.get(g.id) ?? new Set<string>(); unseeded.set(g.id, tried.add(host));
    event(d, { kind: 'repair-not-seeded', cell: g.id, pr: target.pr, host, why: r.detail });
    if (r.later && minutesSince(d.now, g.oldMainAt ??= d.now.toISOString()) < d.policy.ship.repairMainWaitMin) oldMain.add(g.id);
    if (r.later && tried.size >= SEED_TRIES) { fit.delete(g.id); return r; }   // its turn comes again, on the light body, with a newer main
    if (r.everywhere || (!r.later && !oldMain.has(g.id) && tried.size >= hosts.length)) { fit.delete(g.id); g.isolationLevel = 'L3'; g.notLight = r.detail; event(d, { kind: 'repair-stays-heavy', cell: g.id, pr: target.pr, why: r.detail }); }
    return r;
  };
  const tried = new Set(queue.flatMap(g => g.triedHosts));
  const held = heldHosts(d, l);   // FLEET-INFRA-FAILURE-NO-ATTEMPT: never place on a host held after a host fault
  // FLEET-HOST-MULTI-BATCH: busy = no batch room left (hostBatchRoom), not «any batch placed». The load guard applies even before the first batch.
  const y = d.policy.yield, hard = (d.codeSubagentRoom?.() ?? 0) > 0 ? hardTurn(l, y.subagentHardEvery, y.subagentHardMax, queue.filter(g => !named(g))) : { due: false };
  if (hard.goal) {
    d = { ...d, hardGoal: hard.goal.id };
    // It takes the place of the first code subagent in line; repairs and a red main stay ahead of it.
    const at = queue.findIndex(g => g === hard.goal || schedulerRank(d, g) === 2);
    queue = queue.filter(g => g !== hard.goal); queue.splice(Math.max(0, at), 0, hard.goal);
  }
  if (hard.due) event(d, hard.goal ? { kind: 'subagent-hard-goal', goal: hard.goal.id, every: y.subagentHardEvery } : { kind: 'subagent-hard-goal-none', why: hard.why });
  const spotFirst: ConductorDeps | null = d.policy.yield.spotSubagentFirst && hosts.some(h => d.ports.preemptible?.(h) === true) ? { ...d, subagentFirst: true } : null;
  const lightReady = queue.some(g => schedulerRank(d, g) < 3 || (spotFirst !== null && schedulerRank(spotFirst, g) < 3));
  // Without measured host facts a capsule has no size. Such a host keeps the existing mission or child-harness path for every goal.
  const gateOf = (path: ExecutionPath) => bodyGate(Object.values(l.batches), path, d.now, d.policy.environment);
  const subagentsHeld = gateOf('subagent') === 'held';
  const capsuleReady = new Map(hosts.map(h => [h, !subagentsHeld && takesSubagents(d, h)]));
  const rooms = new Map(hosts.map(h => {
    const room = hostBatchRoom(d, l, h);
    const light = lightReady ? lightBatchRoom(d, l, h, room.placed) : null;
    return [h, light?.left ? { ...room, cap: light.cap, left: light.left } : room];
  }));
  const eligible = hosts.filter(h => rooms.get(h)!.left > 0 && !hostIsHeld(held, l, h));
  // A host with no light slot can still have room for a mission.
  const capacities = new Map(eligible.map(host => {
    const light = lightReady && capsuleReady.get(host) ? schedulerCapacity(d, host, 'L0') : null;
    return [host, light?.slots ? light : hostBatchCapacity(d, host)];
  }));
  const lightFull = new Set<string>(), heavyFull = new Set<string>(), asksOnly = new Set<string>();
  const free = eligible.filter(h => capacities.get(h)!.slots > 0);
  // Why each host took nothing, in admission's own words (overloaded · outside fixed fallback · batch cap …). A pool spot that is not lent says
  // so itself: «batch cap» stood there for hours while the spot was only not proven clean (12-24).
  const lentOut = new Map((d.ports.poolSpots?.() ?? []).filter(s => !s.open).map(s => [s.host, d.ports.borrow?.(s.host) ?? null] as const));
  const out = Object.fromEntries(hosts.filter(h => !free.includes(h)).map(h => { const x = operatorHoldFor(l, h); return [h, x && hostIsHeld(held, l, h) ? `held until ${x.until}: ${x.why}` : held.has(h) ? 'held after a host fault' : lentOut.get(h) ?? rooms.get(h)!.why ?? (capacities.get(h)?.slots === 0 ? hostBatchCapacity(d, h).reason ?? hostBatchCapacity(d, h).limitedBy : undefined) ?? 'no batch slot']; }));
  Object.assign(emptyReasons, out);
  if (Object.keys(out).length) event(d, { kind: 'hosts-out', hosts: out });
  left.shut = out;
  if (!free.length) for (const h of hosts.length ? hosts : [undefined]) hold('host-room', 'no host has room', queue, h);
  if (!free.length) left.goals = repairs.admit(queue);
  if (!free.length) return { outcome: 'none', why: hosts.filter(h => hostIsHeld(held, l, h) && operatorHoldFor(l, h)).map(h => `${h}: ${out[h]}`).join(' · ') || (eligible.length ? 'no host has available batch slots' : `no free host for ${d.policy.placement.purpose}`) };
  const candidates = free.map(host => ({ host, free: host === proof?.host ? 1 : capacities.get(host)!.slots,
    inflight: rooms.get(host)!.placed, spent: 0, proof: host === proof?.host, tried: tried.has(host),
    idleSpot: !rooms.get(host)!.placed && d.ports.preemptible?.(host) === true }));
  const reclaimed = queue.filter(reclaimedWork).sort((a, b) => a.takenBack!.at.localeCompare(b.takenBack!.at));
  let remaining = stageOrder(queue.filter(g => !reclaimedWork(g)), d.policy.mix.stageShare, g => g.kind,
    g => longWaiters.has(g.id) || !!g.wait?.first || g.rosterRank != null || g.askRunId || g.ownPrRefused ? g.id : g.priority);
  remaining = repairs.spread(remaining, 1 - d.policy.mix.featureShare, g => reclaimedWork(g) || longWaiters.has(g.id) || !!g.wait?.first || !!g.askRunId || !!g.ownPrRefused || named(g) || g.kind === 'main-red');
  const first = d.policy.board.first, askShare = d.policy.board.askShare, isAsk = (g: GoalRow): boolean => sharedAsk(g, first);
  if (askShare !== undefined && remaining.some(isAsk)) {
    const out = Object.values(l.goals).filter(g => g.status === 'placed' && isNewWork(g.kind)), running = { named: out.filter(isAsk).length, all: out.length };
    remaining = firstInLine(remaining, askShare, running, g => isNewWork(g.kind) && !g.takenBack && !named(g) && (!g.askRunId || isAsk(g)), isAsk);
    event(d, { kind: 'ask-share', share: askShare, running, waiting: remaining.filter(isAsk).length, others: remaining.filter(g => isNewWork(g.kind) && !g.askRunId).length });
  }
  const buildMin = d.policy.board.buildShareMin, measureShare = d.policy.board.measureShare, measures = (g: GoalRow): boolean => isNewWork(g.kind) && measuresRoster(g);
  if (measureShare !== undefined && remaining.some(measures)) {
    const out = Object.values(l.goals).filter(g => g.status === 'placed' && isNewWork(g.kind)), running = { named: out.filter(measures).length, all: out.length };
    remaining = firstInLine(remaining, measureShare, running, g => isNewWork(g.kind) && !g.takenBack && !named(g) && (!g.askRunId || measures(g)), measures);
    event(d, { kind: 'measure-share', share: measureShare, running, waiting: remaining.filter(measures).length, others: remaining.filter(g => isNewWork(g.kind) && !g.askRunId).length });
  }
  if (buildMin !== undefined && remaining.some(g => isAsk(g) || measures(g))) {
    const build = (g: GoalRow): boolean => !isAsk(g) && !measures(g), out = Object.values(l.goals).filter(g => g.status === 'placed' && isNewWork(g.kind));
    remaining = buildFloor(remaining, buildMin, { build: out.filter(build).length, all: out.length }, g => isNewWork(g.kind) && !g.takenBack && !named(g) && (!g.askRunId || !build(g)), build);
  }
  if (first?.cells.length) {
    const out = Object.values(l.goals).filter(g => g.status === 'placed' && isNewWork(g.kind)), isFirst = (g: GoalRow): boolean => namedFirst(g.id, first);
    const running = { named: out.filter(isFirst).length, all: out.length };
    // Work under way and a person's own ask keep their places.
    remaining = firstInLine(remaining, first.share, running, g => isNewWork(g.kind) && !g.takenBack && !g.askRunId && !named(g), isFirst);
    event(d, { kind: 'board-first', share: first.share, running, waiting: remaining.filter(isFirst).length, notReady: readJson<{ notReady?: Record<string, string> }>(join(d.dir, 'candidates.json'), {}).notReady ?? {} });
  }
  remaining = [...reclaimed, ...remaining];
  // FLEET-PLACES-BY-THE-DSP-LINE: who goes first is DSP's word. Its front stands right behind a broken main and a body that was taken back, and before
  // hand-sent asks. Only the order changes: every hold above and every room, door, budget and security check below still counts for these goals.
  left.line = pickLine(d, l, remaining, true);
  if (left.line && (left.line.named.length || left.line.ruled.length)) remaining = weaveFront(remaining, left.line, g => broken(g) || !!g.takenBack);
  const overlap = dispatchOverlap(dirname(dirname(d.dir)));
  const paths = (g: GoalRow) => overlap.files(g, repairPrOf(g.id, d.policy));
  // Within one capsule batch hotFileLanes serializes peers. Across batches reserve the paths until harvest.
  const busy = new Set(overlap.batchPaths);
  for (const g of Object.values(l.goals)) {
    const b = g.batch && l.batches[g.batch];
    if (g.status === 'placed' && b && b.state === 'placed' && (takesSlot(b) || b.shipping)) for (const f of paths(g)) busy.add(f);   // a placed row without a batch holds no lane (#49139 file-lane retry)
  }
  const overlapFree = (g: GoalRow) => !paths(g).some(f => busy.has(f));
  // After a memory stop: a server with more memory than that one. With none in the fleet, or none free for the time a failed host rests, any server.
  const totalMb = new Map(hosts.map(h => [h, d.ports.batchHost?.(h)?.totalRamMb ?? null]));
  const tooSmall = (g: GoalRow, host: string): boolean => {
    const stop = g.memoryStop, had = stop?.totalMb;
    if (!stop || !had || minutesSince(d.now, stop.at) >= d.policy.infraFailure.hostCooldownMin) return false;
    return (totalMb.get(host) ?? 0) <= had && [...totalMb.values()].some(mb => (mb ?? 0) > had);
  };
  const laneWaits = () => remaining.filter(g => !overlapFree(g));
  if (!remaining.some(overlapFree)) hold('file-lane', 'an open PR or a running batch holds the same files', [...deferredGoals(), ...remaining]);
  if (!remaining.some(overlapFree)) return { outcome: 'none', why: 'Shared files reserved until the active batch finishes' };
  const failed: Array<{ host: string; detail: string }> = [];
  const pending: string[] = [];
  const placed: Array<{ host: string; batch: string; goals: number }> = [];
  const queuedLaunches: LaunchJob[] = [];
  const plan = readJson<ExecutionPlan | null>(executionPlanPath(d), null);
  const resumingMission = (g: GoalRow) => g.why === 'infra_interrupted' && l.batches[g.batch ?? '']?.missionDoor === 'native';
  // FLEET-MISSION-BRAIN-BY-PACE: the agent a resumed native mission started with · hosts and goals no payer can serve this tick.
  const providerBody = loadBrainDoorPolicy().policy?.providers[d.policy.placement.account.provider]?.mission ?? undefined;
  // COMPAT(mission-batch-without-brain) · native batches written before `brain` ran the policy provider's agent · remove when they have drained.
  const startedBrain = (g: GoalRow): string | undefined => {
    const prior = l.batches[g.batch ?? ''];
    if (prior?.missionDoor !== 'native' || !(resumingMission(g) || (d.checkpoint && prior.lostAt && resumeFor(readCheckpointState(d), g, '')))) return undefined;
    return prior.brain?.route ?? providerBody;
  };
  const brainless = new Set<string>();
  let brainWait: string | undefined;
  // Capacity comes from the relay's own live policy; only active backends whose payer is not capped offer seats.
  const relayPolicyApi = require('../../llm/brain-relay/policy.js') as typeof import('../../llm/brain-relay/policy.js');
  const pacingApi = require('../resource-facts/llm-mix.js') as typeof import('../resource-facts/llm-mix.js');
  const relayConfig = d.ports.relaySeats?.() ?? { ...relayPolicyApi.liveRelayPolicy(dirname(dirname(d.dir)), d.now), factors: pacingApi.livePacing(+d.now)?.factors };
  const relaySeats = new Map<string, number>();
  if (!relayConfig.errors.length && relayConfig.policy.enabled) for (const id of relayConfig.policy.order) {
    const b = relayConfig.policy.backends[id];
    if (b?.enabled && relayPolicyApi.relayPayerFactor(b.payer, payer => relayConfig.factors?.[payer] ?? null) !== 0) relaySeats.set(id, b.maxSessions);
  }
  const relayUsed = new Map<string, number>();
  let relayUnknown = 0;
  const chargeRelay = (backend: string | undefined, count: number) => {
    if (backend && relaySeats.has(backend)) relayUsed.set(backend, (relayUsed.get(backend) ?? 0) + count);
    else relayUnknown += count; // Older or unidentifiable bodies may occupy any active backend.
  };
  for (const b of Object.values(l.batches)) {
    if (b.state !== 'placed' || !takesSlot(b)) continue;
    const count = usesRelay(b) ? 1 : b.executionPath !== 'mission' && (b.relayBody || b.brain?.relay) ? b.goals.length : 0;
    if (count) chargeRelay(b.relayBackend, count);
  }
  // RELAY-FULL-BY-THE-RELAY (12-24 00:15: this ledger counted 26 of 32 while the relay turned away 229 turns in 4 min).
  const turnedAway = (require('../../llm/brain-relay/capacity.js') as typeof import('../../llm/brain-relay/capacity.js')).relayTurnsAway(dirname(dirname(d.dir)), +d.now);
  const relayRoom = (backend: string) => turnedAway.has(backend) ? 0 : Math.max(0, (relaySeats.get(backend) ?? 0) - (relayUsed.get(backend) ?? 0) - relayUnknown);
  const relayFull = (backend?: string) => {
    if (relayConfig.errors.length) return 'relay seats unavailable: policy read failed';
    if (backend && turnedAway.has(backend)) return `relay seats ${backend} full: the relay is turning work away`;
    if (backend) return relayRoom(backend) > 0 ? undefined : `relay seats ${backend} ${(relayUsed.get(backend) ?? 0) + relayUnknown}/${relaySeats.get(backend) ?? 0}`;
    if ([...relaySeats.keys()].some(id => relayRoom(id) > 0)) return undefined;
    const capacity = [...relaySeats.values()].reduce((n, seats) => n + seats, 0);
    const used = [...relayUsed.values()].reduce((n, seats) => n + seats, 0) + relayUnknown;
    return `relay seats ${used}/${capacity}`;
  };
  // The HQ relay of a host, asked only when the door's next brain would think there. Shut once = shut for this tick.
  const relayShut = new Map<string, string>();
  const relayFor: MissionBodies['relay'] = (host, backend) => {
    if (relayPlaced >= d.policy.yield.relayMissionsMax) return { why: `quota ${relayPlaced}/${d.policy.yield.relayMissionsMax}` };
    const full = relayFull(backend);
    if (full) return { why: full };
    const shut = relayShut.get(host);
    if (shut) return { why: shut };
    let why = 'preparation failed';
    try {
      const door = d.ports.relayDoor?.(host) ?? { door: 'none', why: 'no relay door port' };
      if (door.door !== 'relay') why = door.why;
      else {
        const prepared = d.ports.prepareRelayMission?.(host) ?? { ok: false as const, why: 'HQ relay lease port unavailable' };
        if (prepared.ok) return { url: prepared.url };
        why = prepared.why;
      }
    } catch { /* the reason above */ }
    relayShut.set(host, why);
    return { why };
  };
  // A gateway needs no lease, but its brain sits on the same seats: a full one is passed over for the next.
  const gatewayRelay: MissionBodies['relay'] = (_host, backend) => { const why = relayFull(backend); return why ? { why } : { url: '' }; };
  // These answers live only for this place call, and are invalidated when a body starts.
  const fullBrainAnswers = new Map<string, string>();
  const brainWaitEvents = new Map<string, { host: string; cell: string; why: string; goals: number; cells: string[] }>();
  const recordBrainWait = (key: string, host: string, cell: string, why: string) => {
    emptyReasons[host] ??= why || 'reason not read';
    const row = brainWaitEvents.get(key);
    if (row) { row.goals++; if (row.cells.length < 3) row.cells.push(cell); }
    else brainWaitEvents.set(key, { host, cell, why, goals: 1, cells: [cell] });
  };
  // Waiting is local to this host and this round; it must not reorder or consume the shared queue.
  const hostWaiting = new Map<string, Set<string>>(), hostDraws = new Map<string, number>();
  const nextHeldDraw = (host: string, goals: readonly { id: string }[]): boolean => {
    const waiting = hostWaiting.get(host) ?? new Set<string>();
    for (const g of goals) waiting.add(g.id);
    hostWaiting.set(host, waiting);
    const draws = (hostDraws.get(host) ?? 0) + 1; hostDraws.set(host, draws);
    return draws < repairs.row.kMax && !outOfTime();
  };
  // RELAY-SEAT-FULL-NEXT-BRAIN: a goal with no free seat waits alone. The host stays in the tick for the goals behind it.
  const seatWait = (host: string, goals: readonly GoalRow[], why: string, budget: number, next?: string): { goals: number; stop?: true } => {
    for (const g of goals) { g.brainWait = { at: d.now.toISOString(), host, why }; brainless.add(`${host}/${g.id}`); }
    brainWait = `${host}: ${why}`;
    hold('brain-wait', 'the HQ relay seats are full', goals, host);
    thoughtless.add(host);
    event(d, { kind: 'execution-inspector', host, door: 'relay', held: goals.length, goals: goals.map(g => ({ id: g.id, reason: 'relay seats full' })) });
    const again = nextHeldDraw(host, goals);
    return budget && again ? placeOne(host, budget, next) : { goals: 0, ...(!again ? { stop: true as const } : {}) };
  };
  const missionBrain = (g: GoalRow, host: string, native: boolean, relay = relayFor, avoid?: readonly string[]): MissionBrain | { readonly wait: string } => {
    const started = native ? startedBrain(g) : undefined;
    const agent = (native ? g.missionAgent : undefined) ?? started;
    if (d.ports.missionBrain) return d.ports.missionBrain({ host, native, ...(agent ? { agent, named: !!g.missionAgent } : {}),
      relay: !native || !(agent || g.triage || proposalOf(g) || isRepairKind(g.kind, d.policy)),
        ...(avoid?.length ? { avoid } : {}), needs: { work: 'implement', body: 'mission', ...(!agent && guardedGoal(g) ? { guarded: true } : {}) }, running: runningByAccount(Object.values(l.batches)), inBody: runningInBody(Object.values(l.batches), 'mission') }, relay);
    // a world without the brain door (sims): the policy provider's own body
    return agent || providerBody ? { door: 'native', agent: agent ?? providerBody!, route: null, payer: null, model: null, account: null, pace: null, why: 'no brain door in this world' }
      : { wait: 'no brain door in this world' };
  };
  const ordinal = { local: new Map<string, number>(), spot: new Map<string, number>() };
  const count = (hostClass: HostClass, kind: string) => ordinal[hostClass].get(kind) ?? 0;
  const bump = (hostClass: HostClass, kind: string) => ordinal[hostClass].set(kind, count(hostClass, kind) + 1);
  for (const b of Object.values(l.batches)) {
    if (!b.hostClass) continue;
    for (const kind of b.explored ?? []) bump(b.hostClass, kind);
  }
  if (l.missionDoors?.run !== d.runId) l.missionDoors = { run: d.runId, hosts: {} };
  const cache = l.missionDoors;
  const doors = new Map(Object.entries(cache.hosts));
  const rememberDoor = (host: string, decision: MissionDoorDecision) => {
    const previous = doors.get(host);
    if (previous?.door !== decision.door || previous.why !== decision.why) {
      event(d, { kind: 'mission-door', host, ...decision });
      doors.set(host, decision);
      cache.hosts = Object.fromEntries(doors);
    }
  };
  let repairTries = 0;
  let relayPlaced = Object.values(l.batches).filter(b => usesBrain(b) && usesRelay(b)).length;
  let quotaReported = false;
  const stage = stageOf(d, l);
  const stageCap = stage?.cap;
  const runningGoals = Object.values(l.batches).filter(b => b.state === 'placed' && takesSlot(b) && !b.adopted)
    .reduce((n, b) => n + b.goals.length, 0);
  let stageLeft = stageCap === undefined ? Infinity : Math.max(0, Math.floor(stageCap) - runningGoals);
  // Named with its numbers wherever it stops the tick: at the start, or after some launches with hosts still free (12-22 13:27).
  const doorless = new Set<string>(), thoughtless = new Set<string>();   // hosts named for a missing mission door · a missing brain
  const freeHosts = candidates.map(c => c.host);
  const staying = freeHosts.some(h => !d.ports.drain?.(h) && !d.ports.goingAway?.(h));
  // `late` = the time budget ended the tick, not the hosts
  const settle = (late = false) => {
    const waits = remaining.filter(overlapFree);
    const share = waits.filter(g => repairs.key(g));
    const admittedShare = new Set(repairs.admit(share)), refused = repairs.row.leased >= repairs.row.requested ? share.filter(g => !admittedShare.has(g)) : [];
    hold('file-lane', 'an open PR or a running batch holds the same files', [...deferredGoals(), ...laneWaits()]);
    hold('repair-share', 'the repair share of this tick is used up', refused);
    const freeGoals = waits.filter(g => !refused.includes(g)), free = freeGoals.length, started = Object.values(l.batches).filter(b => b.at === d.now.toISOString() && b.state === 'placed').reduce((n, b) => n + b.goals.length, 0);
    if (stageLeft <= 0) {
      if (free) event(d, { kind: 'stage-cap-held', stage: 'fleet-impl', limit: stage!.limit, why: stage!.why, cap: stageCap, running: runningGoals, started, waiting: free, hostsFree: candidates.map(c => c.host), ...(stage!.limit === 'host-room' ? { rooms: roomsOf(stage!) } : {}) });
      hold('stage-cap', `the fleet stage cap ${stageCap} is reached (${stage!.limit} · ${runningGoals} running, ${started} started${stage!.why ? ` · ${stage!.why}` : ''})`, freeGoals);
    } else if (late) hold('place-time', `placing used its ${d.policy.placement.placeBudgetSec} s with hosts still free; ${((d.placeCosts?.repairMs ?? 0) >= (d.placeCosts?.otherMs ?? 0)) ? 'repairs' : 'other work'} used more time`, freeGoals);
    else if (free > left.named() || freeGoals.some(g => !left.has(g.id))) {
      const unnamedFree = freeGoals.filter(g => !left.has(g.id));
      const full = hosts.filter(h => !thoughtless.has(h) && !doorless.has(h)); // a host held for its brain or its door is not a full one
      for (const h of full.length ? full : hosts) hold('host-room', 'every host that could take work is full', free > left.named() ? freeGoals : unnamedFree, h);
    }
    // A new host moves these goals unless a ceiling stopped the tick, or no host at all found a brain. A missing mission
    // door is that host's own fault: one such fixed host must not hide the demand for the rest.
    repairs.lend(false);   // a lent seat is no reason to rent a new host
    const admitted = new Set(repairs.admit(waits));
    // Out of time, the seats still free take the first goals next tick. Only the goals beyond those seats need a new host.
    const seats = late && stageLeft > 0 ? candidates.reduce((n, c) => n + Math.max(0, c.free), 0) : 0;
    if (!freeHosts.every(h => thoughtless.has(h)) && !(stageLeft <= 0 && stage!.limit === 'ceiling')) left.goals = waits.filter(g => admitted.has(g)).slice(seats);
  };
  if (!stageLeft) {
    settle();
    return { outcome: 'none', why: `Fleet implementation stage has no free slots (cap ${stageCap} · ${stage!.limit})` };
  }
  // As in admission: a body the host's measurement already holds is not taken off it a second time.
  const reserved = new Map<string, { memory: number; cpu: number }>(), factWindowMs = placementPolicy().policy.maxFactAgeMin * 60_000;   // not-policy: unit conversion
  const measuredAt = new Map(hosts.map(h => [h, d.ports.batchHost?.(h)?.measuredAt]));
  for (const b of Object.values(l.batches).filter(b => occupiesBatchSlot(b) && unsettled([b], measuredAt.get(b.host), factWindowMs).length)) for (const receipt of Object.values(b.scheduler ?? {})) {
    const used = reserved.get(b.host) ?? { memory: 0, cpu: 0 };
    used.memory += receipt.memoryMb ?? 0; used.cpu += schedulerCapacity(d, b.host, receipt.level).cpu; reserved.set(b.host, used);
  }
  const capacityFor = (host: string, level: PlacementReceipt['level']) => schedulerCapacity({ ...d, ports: { ...d.ports, batchHost: h => {
    const facts = d.ports.batchHost?.(h); const used = reserved.get(h);
    return facts && used ? { ...facts, freeRamMb: Math.max(0, facts.freeRamMb - used.memory), load1: (facts.load1 ?? 0) + used.cpu } : facts ?? null;
  } } }, host, level);
  const started = Date.now();
  // PLACE-CLOCK: the time to place counts from the first start. What is read before it has a limit of its own, so a slow reading leaves no seat empty.
  const outOfTime = (): boolean => { const from = d.pass?.startedAt(), p = d.policy.placement; return from === undefined ? Date.now() - started > (p.placeBudgetSec < 0 ? 0 : p.prepMaxSec) * 1000 : Date.now() - from > p.placeBudgetSec * 1000; };
  // one batch on `host` with at most `budget` goals → the goals placed (0 = nothing more for this host this tick) · `stop` = the
  // launch failed there (its goals move on to the next host)
  const trialRule = canaryPolicy().trial;
  const versions = versionState(dirname(dirname(d.dir)), Object.values(l.batches));
  const installed = new Map<string, InstalledVersions | null>();
  // SPOT-FILLED-WITH-SUBAGENTS: on a spot of the fleet every small goal is a subagent, whatever share the other hosts draw, and each one is
  // its own batch: a seat is free the moment its goal ends, not when the last goal of a batch does.
  const spotView: ConductorDeps = { ...d, subagentFirst: true };
  const seen = (host: string): ConductorDeps => d.policy.yield.spotSubagentFirst && capsuleReady.get(host) === true && host !== proof?.host && d.ports.preemptible?.(host) === true ? spotView : d;
  const openSeats = (host: string): number => Math.min(d.codeSubagentRoom?.() ?? 0, d.policy.yield.subagentHostMax - (codeSubagentLoad(l).hosts.get(host) ?? 0));
  const smallCell = (at: ConductorDeps, g: GoalRow): boolean => !g.askRunId && !g.missionAgent && !g.triage && !isRepairKind(g.kind, d.policy) && schedulerRank(at, g) < 3;
  let chosenRepair = false;
  const placeOne = (host: string, budget: number, next?: string): { goals: number; stop?: true } => {
    if (stageLeft <= 0) return { goals: 0 };
    budget = Math.min(budget, stageLeft);
    if (d.ports.poolSpots?.().some(s => s.host === host)) budget = Math.min(budget, 1);
    const asked = budget;
    if (d.ports.drain?.(host) || d.ports.goingAway?.(host)) {
      emptyReasons[host] = 'the guardian is draining the host';
      // It only leaves the list. It holds goals when no other host is left to look at.
      if (!staying) hold('host-draining', 'the guardian is draining the host', remaining, host);
      return { goals: 0 };
    }
    const lent = d.ports.borrow?.(host);
    if (lent) { emptyReasons[host] = lent; hold('host-draining', lent, remaining, host); return { goals: 0 }; }
    const gateway = d.ports.gateway?.(host) === true;
    const capsuleShips = gateway || d.ports.preemptible?.(host) === true;
    const hostClass: HostClass = capsuleShips ? 'spot' : 'local';
    const at = seen(host);
    // Gateway repairs ship through HQ. Other spot repairs still require a native mission.
    // HARNESS-ASK-FLEET: an ask goal runs alone, as a capsule, only on its planned (non-preemptible) host.
    const proving = host === proof?.host;
    if (proving && Object.values(l.batches).some(b => b.proofRequest === proof?.at)) return { goals: 0, stop: true };
    if (proving) budget = Math.min(budget, 1);
    if ((hostDraws.get(host) ?? 0) >= repairs.row.kMax) return { goals: 0, stop: true };
    // The gateway image carries its own version, so nothing is chosen there and its work is never refused for it.
    if (!gateway && d.ports.installedVersions && !installed.has(host)) {
      const told = d.versionsAhead?.get(host), stale = told && [told.good, told.current, told.other].some(v => v && versions.blocked.includes(v.sha));
      installed.set(host, told !== undefined && !stale ? told : d.ports.installedVersions(host, versions.good, versions.blocked, trialRule.oldest(d.now)));
    }
    const found = installed.get(host);
    if (found?.stopped) watchVersion(l.versionWatch ??= {}, found.stopped, versions, d.now);
    const pick = found ? chooseVersion(found, versions, Object.values(l.batches)) : undefined;
    if (pick === null) {
      event(d, { kind: 'placement-version-unavailable', host, why: 'Every version installed on this host failed' });
      hold('host-unfit', 'every version installed on the host failed its canary', remaining, host);
      return { goals: 0 };
    }
    // Asked for in a subagent, and this host takes none: the goal waits for one that does, and the goals behind it are placed here. On a child
    // harness it would answer another question.
    const lightOnly = (g: GoalRow): boolean => d.subagentAsked?.(g.id) === true && schedulerRank(at, g) < 3, noLight = capsuleReady.get(host) === true && gateOf('subagent') !== 'held' ? [] : remaining.filter(lightOnly);
    if (noLight.length) hold('body-environment', 'this goal is named for a subagent and the host takes none', noLight, host);
    // A goal named for the graph needs what it is there to show (12-23: author landed, and 13 of 26 hosts were versions behind). It may name the
    // oldest version that has it, so an install that is still going round the hosts does not stop it; else only the version HQ installed last will do.
    const runsOn = pick && (pick.trial ?? pick.version).sha, noWalk = !d.ports.installedVersions ? [] : remaining.filter(g => named(g) && !noLight.includes(g) && !(runsOn && fromVersion(versions, runsOn, d.graphFloor?.(g.id))));
    if (noWalk.length) hold('host-unfit', runsOn ? 'this goal walks the graph, and the next batch here would run on a version older than the goal needs' : 'this goal walks the graph, and the version of the host could not be read', noWalk, host);
    const staleMain = remaining.filter(g => oldMain.has(g.id) && (!fit.has(g.id) || unseeded.get(g.id)!.has(host)));
    if (staleMain.length) hold('host-unfit', 'the main on the host is older than the conflict of the pull request', staleMain, host);
    // Two spots had not the commit: the next one is a server with a login of its own, which reads main itself. It never waits for a third spot.
    const noMain = capsuleShips || d.ports.githubLogin?.(host) === false ? remaining.filter(g => spotsLackMain(g.mainMissing, d.now, d.policy.ship.repairMainWaitMin, versions.newest)) : [];
    if (noMain.length) hold('host-unfit', 'two spots had not the commit this repair of main is about, so it goes to a server that reads main itself', noMain, host);
    // A server that refused an asked goal does not get it again while another one is there. At most two are left out: the third refusal ends it.
    let pool = remaining.filter(g => !hostWaiting.get(host)?.has(g.id) && !(g.refusedBy?.includes(host) && hosts.some(h => !g.refusedBy!.includes(h))) && !noMain.includes(g) && !(g.unnamedRetry && g.batch === g.unnamedRetry.batch && [g.unnamedRetry.host, ...g.triedHosts].some(used => machine(used) === machine(host))) && !noLight.includes(g) && !noWalk.includes(g) && !staleMain.includes(g) && (!lightFull.has(host) || schedulerRank(at, g) === 3) && (!heavyFull.has(host) || schedulerRank(at, g) < 3) && (!gateway || schedulerRank(at, g) === 3) && (!g.replacement || normalized(g.replacement.source) !== normalized(host)) && !brainless.has(`${host}/${g.id}`) && overlapFree(g) && !tooSmall(g, host) && (!proving || !repairKey(g, d.policy)) && !gate.blockedKnown(g));
    pool = pool.filter(g => !fit.has(g.id) || !g.seedRefused || (!g.seedRefused.hosts.includes(host) && !(g.seedRefused.later && g.seedRefused.hosts.length >= Math.min(2, hosts.length))));
    if (d.deferLaunch && !reclaimedWork(pool[0] ?? {}) && pool[0]?.kind !== 'main-red' && (d.placeCosts?.repairMs ?? 0) >= d.policy.placement.placeBudgetSec * (1 - d.policy.refill.otherShare) * 1000 && pool.some(g => !isRepairKind(g.kind, d.policy))) {
      pool = [...pool.filter(g => !isRepairKind(g.kind, d.policy)), ...pool.filter(g => isRepairKind(g.kind, d.policy))];
    }
    if (proving) pool = proofGoals(pool.filter(g => !g.askRunId && !g.clockResume && !g.missionAgent && !g.triage && !resumingMission(g)));
    if (asksOnly.has(host)) pool = pool.filter(g => g.askRunId);
    // A goal whose clock ran out goes on only as a mission on a server with a GitHub login. On any other server it leaves the line: at its
    // head it used the server's turn up, and one asked goal stopped every placement for 7 min (12-25 22:24 KST, 43 bodies to 33).
    const readsDoor = plan?.run === d.runId && !plan.limited[host] && !!d.ports.launchMission && !!d.ports.missionAvailable;
    if (pool.some(g => g.clockResume)) {
      let door = readsDoor ? doors.get(host) : undefined;
      if (readsDoor && !door) try { door = d.ports.missionAvailable!(host); } catch { /* not read = no login */ }
      if (door?.door !== 'native') {
        const clockGoals = pool.filter(g => g.clockResume);
        hold('mission-door', 'a goal whose clock ran out goes on only on a server with a GitHub login', clockGoals, host);
        event(d, { kind: 'execution-inspector', host, hostClass, door: door?.door ?? 'uninspected', held: clockGoals.length, goals: clockGoals.map(g => ({ id: g.id, reason: 'clock ran out' })) });
        pool = pool.filter(g => !g.clockResume);
      }
    }
    // A new version starts with a few goals that are easy to undo. None queued = it waits, and the work goes to the last good version.
    const walks = pick?.trial && versions.newest ? pool.filter(named) : [], small = walks.length ? walks : pick?.trial ? pool.filter(g => !isRepairKind(g.kind, d.policy) && !g.askRunId && paths(g).length && paths(g).every(f => trialRule.files.some(x => f.startsWith(x) || f.endsWith(x)))) : [];
    // After wait_min one ordinary goal stands in, a new one before a repair: a version nobody tries never brings its fixes to the fleet.
    const waited = pick?.trial ? minutesSince(d.now, watchVersion(l.versionWatch ??= {}, pick.trial.sha, versions, d.now).toISOString()) : 0;
    if (!small.length && pick?.trial && waited >= trialRule.waitMin) {
      const ordinary = pool.filter(g => !g.askRunId), one = ordinary.find(g => !isRepairKind(g.kind, d.policy)) ?? ordinary[0];
      if (one) small.push(one);
    }
    const version = small.length ? pick!.trial! : pick?.version;
    if (small.length) { pool = small; budget = Math.min(budget, trialRule.goalsMax); }
    const first = pool[0];
    const unfit = () => { if (!doorless.has(host) && !thoughtless.has(host) && !lightFull.has(host)) hold('host-unfit', 'the queued work may not run on the host (no GitHub login, native mission door or repair share there)', remaining.filter(g => !noLight.includes(g) && !noWalk.includes(g) && !staleMain.includes(g) && !noMain.includes(g)), host); return { goals: 0 }; };
    if (!first) return unfit();
    const ask = !!first.askRunId;
    const capsuleStopped = d.policy.yield.explorationShare === 0 && !d.policy.yield.forcedCapsule && plan?.run === d.runId && !!d.ports.launchMission && !!d.ports.missionAvailable;
    // Guardian capability evidence decides native vs relay — gating the view on mission_relay
    // here would also hide an authenticated native hand on a preemptible worker (#43622 r9 review).
    const canInspect = !proving && (!ask || capsuleStopped || !!first.clockResume) && readsDoor;
    let decision = canInspect ? doors.get(host) : undefined;
    if (canInspect && !decision) {
      try { decision = gateway ? { door: d.policy.yield.missionRelay ? 'relay' : 'none', why: 'Gateway lease' }
        : d.ports.missionAvailable!(host); }
      catch { decision = { door: 'none', why: 'guardian capability view unavailable' }; }
    }
    const preferredPath = (kind: string, extra = 0): ExecutionPath =>
      kind === 'main-red' || capsuleStopped ? 'mission' : dispatchPath(plan?.paths[hostClass][kind] ?? 'capsule', count(hostClass, kind) + extra, d.policy.yield.explorationShare);
    // READY-GH-OR-HARVEST: without a GitHub login HQ can publish a new branch from here, but nothing here can push to an existing PR.
    const noLogin = !gateway && d.ports.githubLogin?.(host) === false;
    // A light repair starts from the head HQ puts on the host and HQ pushes the result, so the host needs no login and no mission door.
    const asSubagent = (g: GoalRow): boolean => fit.has(g.id) && !unseeded.get(g.id)?.has(host) && capsuleReady.get(host) === true && gateOf('subagent') !== 'held' && !proving;
    const eligibleGoals = pool.filter(g => !g.askRunId && (asSubagent(g) || !noLogin || !(g.triage || repairPrOf(g.id, d.policy) || proposalOf(g))) && (!(resumingMission(g) || g.triage || g.missionAgent) || decision?.door === 'native') && (!capsuleShips || !isRepairKind(g.kind, d.policy) || asSubagent(g) ||
      decision?.door === 'native' || (gateway && g.kind === 'land-repair' && !!gate.target(g) && !proposalOf(g))));
    // A repair this host cannot start (no native mission door, no brain) never hides the small cells behind it.
    // On an implementation spot with a free seat the first goal a subagent may do leads, not the repair or the large cell in front of it.
    const canLead = (g: GoalRow) => !isRepairKind(g.kind, d.policy) || asSubagent(g) || !decision || (decision.door === 'native' && !brainless.has(host));
    const reclaimedLead = reclaimedWork(first) && eligibleGoals.includes(first) && canLead(first) ? first : undefined;
    const seat = at.subagentFirst && !reclaimedLead ? eligibleGoals.find(g => (smallCell(at, g) || asSubagent(g)) && schedulerRank(at, g) < (openSeats(host) > 0 ? 3 : 2)) : undefined;
    const lead = reclaimedLead ?? seat ?? eligibleGoals.find(canLead) ?? first;
    chosenRepair = isRepairKind(lead.kind, d.policy);
    const light = capsuleReady.get(host) === true && gateOf('subagent') !== 'held' && !ask && !proving && (!isRepairKind(lead.kind, d.policy) || asSubagent(lead)) && !lead.missionAgent && !lead.triage && schedulerRank(at, lead) < 3;
    const level = light ? scheduled(at, lead).level : 'L3';
    const capacity = capacityFor(host, level);
    // The guardian's room admitted this host. The batch formula (load ⊕ test reserve) may still trim a child-harness batch, but not
    // to zero: two measures that disagree left msb1 (room 32) and minim5 (room 2) refused in silence every tick.
    if (light || capacity.memoryMb !== null) budget = Math.min(budget, light || !d.ports.resourceRoom ? capacity.slots : Math.max(1, capacity.slots));
    if (light && level === 'L2b' && d.codeSubagentRoom) {
      const room = d.policy.yield.subagentHostMax - (codeSubagentLoad(l).hosts.get(host) ?? 0);
      if (room <= 0) hold('host-room', 'the host already runs its share of code subagents', pool.filter(g => schedulerRank(at, g) === 2), host);
      budget = Math.min(budget, room, d.codeSubagentRoom(), d.policy.yield.subagentBatchMax);
    }
    if (light && at.subagentFirst) budget = Math.min(budget, d.policy.yield.spotBatchMax);   // of every level: reading and judging bodies too
    if (light && budget <= 0) {
      hold('host-room', 'no capsule slot on the host', pool.filter(g => schedulerRank(at, g) < 3), host);
      lightFull.add(host);
      return placeOne(host, asked, next);
    }
    const sameLevel = eligibleGoals.filter(g => scheduled(at, g).level === level);
    // The queue carries the shares between batches: a repair at its head brings the other repairs, a small cell its feature share.
    const batchOf = (rows: GoalRow[], size: number) => reclaimedWork(lead) && rows.includes(lead)
      ? [...rows.filter(reclaimedWork), ...rows.filter(g => !reclaimedWork(g))].slice(0, size)
      : isRepairKind(lead.kind, d.policy) && rows.includes(lead)
      ? [...rows.filter(g => isRepairKind(g.kind, d.policy)), ...rows.filter(g => !isRepairKind(g.kind, d.policy))].slice(0, size)
      : mixBatch(rows, size, g => !isRepairKind(g.kind, d.policy), d.policy);
    // The bodies of one batch run side by side: never two goals on one file. The lead keeps its files, the next goals take the free places.
    // A goal that cannot join this batch (another level, a repair of its own) keeps its place in line but takes no file from the ones that can.
    const apart = (rows: GoalRow[], joins: (g: GoalRow) => boolean = () => true) => {
      const taken = new Set(paths(lead));
      return rows.filter(g => { if (g === lead || !joins(g)) return true; const own = paths(g); if (own.some(f => taken.has(f))) return false; for (const f of own) taken.add(f); return true; });
    };
    // A subagent batch takes only what the shared order gives this host next, never same-level goals from further back.
    const window = new Set(apart(eligibleGoals.includes(lead) ? eligibleGoals.slice(eligibleGoals.indexOf(lead)) : pool, g => sameLevel.includes(g) && !fit.has(g.id)).slice(0, budget));
    // One repair to a batch: its head is named once for the whole launch.
    const seedLater = d.deferLaunch && light && fit.has(lead.id);
    let seed = !seedLater && light && fit.has(lead.id) ? seedOn(host, lead) : null;
    if (seed && !seed.ok) return placeOne(host, asked, next);
    const admitted = apart(repairs.admit(capsuleReady.get(host) && !proving ? sameLevel : eligibleGoals));
    const mixed = seed || seedLater ? [lead] : light ? sameLevel.filter(g => window.has(g) && !fit.has(g.id)) : ask ? [first] : batchOf(admitted, gateway ? 1 : budget);
    if (mixed.length && !reclaimedWork(lead) && !light && !ask && decision?.door === 'native' && repairTries < repairs.row.kMax) {
      const repairDue = !featureTurn(Object.values(l.batches), d.policy);
      const turn = admitted.find(g => isRepairKind(g.kind, d.policy) === repairDue);
      if (turn && turn !== mixed[0]) mixed.splice(0, mixed.length, ...[turn, ...mixed.filter(g => g !== turn)].slice(0, mixed.length));
    }
    if (!mixed.length) {
      if (decision) rememberDoor(host, decision);
      // Nothing in front of the asks may run here: the place is theirs, whatever share they hold.
      if (!ask && !proving && pool.some(g => g.askRunId)) { asksOnly.add(host); return placeOne(host, asked, next); }
      return unfit();
    }
    const goals: GoalRow[] = [];
    const explored: string[] = [];
    const splitGoals = new Set<string>();
    let executionPath: ExecutionPath = capsuleStopped ? 'mission' : 'capsule';
    // FLEET-ROUTE-MISSION-FIRST (48 h 12-11→12-13: a goal sent as a capsule only because its host had no mission door — relay lease
    // renewal failed · probe failed · missions silent · relay quota · a repair on a relay door — made a PR 2–3 % of the time (618 goals
    // → 15 PRs) and spent an attempt; the same goals as missions 38–63 %). yield.forced_capsule false = such a goal is not placed on
    // this host this tick — it waits for a mission door. Exploration capsules and ask goals are untouched; with no plan for this run
    // (the execution node did not run) or no mission ports, placement is as before.
    const missionFirst = !light && !gateway && !proving && !ask && !d.policy.yield.forcedCapsule && plan?.run === d.runId && !!d.ports.launchMission && !!d.ports.missionAvailable;
    const heldGoals: { id: string; reason: string }[] = [];
    const wait = (g: GoalRow, reason: string) => heldGoals.push({ id: g.id, reason });
    const seatless: GoalRow[] = [];
    for (const g of mixed) {
      if (repairBlocked(g)) continue;
      const canChoose = decision?.door === 'native' || (decision?.door === 'relay' && !isRepairKind(g.kind, d.policy));
      // A goal sent back to be split goes only where a split graph runs (a child harness), also on a host with no mission door.
      // `childNext` never meets the four exceptions: `light` above leaves out triage and mission goals, so no subagent gave those up.
      // A goal named for the body-wrap walk goes there too: a mission would leave the walk out, and nothing would say so.
      const split = !light && (!!g.splitTried || !!g.childNext || named(g)) && !resumingMission(g) && !g.missionAgent && !g.triage && !repairPrOf(g.id, d.policy);
      if (split && gateOf('capsule') === 'held') { wait(g, 'split body stopped'); continue; }
      if (!light && lightOnly(g)) continue;   // a batch of another kind (a version under proof) is not what was asked for
      if ((missionFirst || (capsuleStopped && !light && !gateway && !proving)) && !canChoose && !split) { wait(g, isRepairKind(g.kind, d.policy) ? 'repair needs a login server' : 'no mission door'); continue; }
      let path: ExecutionPath = light ? 'subagent' : canChoose
        ? preferredPath(g.kind, explored.filter(kind => kind === g.kind).length)
        : 'capsule';
      // A clock continuation is a mission pinned to the saved PR, never a fresh capsule or relay.
      if (g.clockResume) {
        if (decision?.door !== 'native') { wait(g, 'clock ran out'); continue; }
        path = 'mission';
      }
      // FLEET-NO-PUSH-FOREIGN-PR: a proposal has one door — the native mission (its own branch and PR). Never left to the yield
      // draw, or a capsule-preferred kind would skip it every tick.
      if ((resumingMission(g) || g.triage || g.missionAgent || (capsuleShips && isRepairKind(g.kind, d.policy)) || proposalOf(g)) && decision?.door === 'native') path = 'mission';
      if (split && !g.clockResume) path = 'capsule';
      if (path === 'capsule' && canChoose && gateOf('capsule') === 'held') path = 'mission';
      if (path === 'mission' && decision?.door === 'relay' && relayFull()) {
        seatless.push(g);
        continue;
      }
      if (path === 'mission' && decision?.door === 'relay' && relayPlaced >= d.policy.yield.relayMissionsMax) {
        if (!quotaReported) {
          event(d, { kind: 'execution-inspector', door: 'relay', limited: true, why: 'relay quota', placed: relayPlaced });
          quotaReported = true;
        }
        if (missionFirst || capsuleStopped) { wait(g, 'relay quota'); continue; }
        path = 'capsule';
      } else if (canChoose && !split && !(path === 'mission' && goals.length) && !(proposalOf(g) && path !== 'mission')) {
        explored.push(g.kind);
      }
      // FLEET-NO-PUSH-FOREIGN-PR: a proposal needs the mission door (its own branch · its own PR) — a capsule pushes the PR branch
      if (proposalOf(g) && path !== 'mission') continue;
      if (goals.length && (path === 'mission' || (capsuleStopped && path !== executionPath))) break;
      if (split && path === 'capsule') splitGoals.add(g.id);
      if (path === 'mission' && brainless.has(host) && !(decision?.door === 'native' && (g.missionAgent || startedBrain(g)))) continue;
      goals.push(g);
      executionPath = path;
      if (path === 'mission') break;
    }
    if (seatless.length) {
      if (decision) rememberDoor(host, decision);
      const again = seatWait(host, seatless, relayFull()!, goals.length ? 0 : asked, next);
      if (!goals.length) return again;
    }
    // `held` = goals this host evaluated and left waiting this tick (a goal can be counted again on the next door-less host)
    if (heldGoals.length) {
      const bodyHeld = heldGoals.filter(g => g.reason === 'split body stopped');
      const quotaHeld = heldGoals.filter(g => g.reason === 'relay quota');
      const doorHeld = heldGoals.filter(g => g.reason !== 'split body stopped' && g.reason !== 'relay quota');
      if (bodyHeld.length) hold('body-environment', 'this kind of body has no working environment', mixed.filter(g => bodyHeld.some(h => h.id === g.id)), host);
      if (quotaHeld.length) hold('mission-door', 'the relay mission quota is full', mixed.filter(g => quotaHeld.some(h => h.id === g.id)), host);
      if (doorHeld.length) { hold('mission-door', 'no mission door on the host', mixed.filter(g => doorHeld.some(h => h.id === g.id)), host); doorless.add(host); }
      event(d, { kind: 'execution-inspector', host, hostClass, why: 'forced capsule off — goals waiting on this host',
        door: decision?.door ?? (plan?.limited[host] ? 'limited' : 'uninspected'), held: heldGoals.length, goals: heldGoals });
      if (!goals.length) {
        if (nextHeldDraw(host, heldGoals)) return placeOne(host, asked, next);
        return { goals: 0, stop: true };
      }
    }
    // FLEET-NO-PUSH-FOREIGN-PR: every drawn goal was a repair the fleet may not take here — those now known blocked leave the pool
    // and the host draws again (they never come back, so the draw ends)
    if (!goals.length && mixed.some(g => gate.blockedKnown(g))) {
      repairTries++;   // each refused repair cost one PR read: past k_max the tick goes back to queue order
      hold('repair-refused', 'the PR owner keeps the branch or the PR is unread', remaining.filter(g => gate.blockedKnown(g)));
      if (decision) rememberDoor(host, decision);
      return placeOne(host, budget);
    }
    if (!goals.length && !missionFirst) {
      if (decision) rememberDoor(host, decision);
      return unfit();
    }
    let mission: MissionLaunch | undefined;
    let brain: MissionBrain | undefined;
    // Gateway missions carry the chosen relay backend in their queue; a world without a draw keeps the relay's own order.
    if (executionPath === 'mission' && goals[0] && (decision?.door !== 'relay' || d.ports.missionBrain)) {
      const g = goals[0];
      // A trial leaves out the brains that already failed on this version, and a retried goal leaves out `triedBrains`, when another one can start here.
      // So does a brain that stopped answering (brain-alarm.ts).
      const failedOn = [...Object.keys(l.brainAlarms ?? {}), ...(small.length ? Object.values(l.batches).flatMap(b => b.version?.sha === version?.sha && b.versionFault && b.versionBrain ? [b.versionBrain] : []) : [])];
      let noSeat = false;
      const native = decision?.door !== 'relay';
      const agent = (native ? g.missionAgent : undefined) ?? (native ? startedBrain(g) : undefined);
      const relayAllowed = !native || !(agent || g.triage || proposalOf(g) || isRepairKind(g.kind, d.policy));
      const question = JSON.stringify([host, native, gateway, agent ?? null, !!g.missionAgent, relayAllowed, failedOn, g.triedBrains ?? []]);
      const choice = pickMissionBrain(g, failedOn, avoid => {
        const key = JSON.stringify([question, avoid ?? []]);
        const cached = fullBrainAnswers.get(key);
        if (cached !== undefined) { noSeat = true; return { wait: cached }; }
        const fullReasons: string[] = [];
        const relay: MissionBodies['relay'] = (h, backend) => {
          const full = relayFull(backend);
          if (full) { noSeat = true; if (!relayConfig.errors.length) fullReasons.push(full); }
          return (gateway ? gatewayRelay : relayFor)(h, backend);
        };
        const answer = missionBrain(g, host, native, relay, avoid);
        if ('wait' in answer && fullReasons.some(reason => answer.wait.includes(reason))) fullBrainAnswers.set(key, answer.wait);
        return answer;
      });
      if ('wait' in choice && noSeat) {
        recordBrainWait(question, host, g.id, choice.wait);
        if (decision) rememberDoor(host, decision);
        return seatWait(host, [g], choice.wait, asked, next);
      }
      if ('wait' in choice) {
        // A resumed goal waits alone, and so does one that names a security class: fewer brains take it, so its wait says nothing of the others.
        // Otherwise no drawn mission can start here this tick. Goals that need no draw still go.
        brainless.add(guardedGoal(g) || (decision?.door !== 'relay' && (g.missionAgent || startedBrain(g))) ? `${host}/${g.id}` : host);
        g.brainWait = { at: d.now.toISOString(), host, why: choice.wait };
        brainWait = `${host}: ${choice.wait}`;
        recordBrainWait(question, host, g.id, choice.wait);
        hold('brain-wait', choice.wait, [g], host);
        thoughtless.add(host);
        if (decision) rememberDoor(host, decision);
        return placeOne(host, budget, next);
      }
      brain = choice;
      if (choice.door === 'relay') mission = { agent: ACP_HQ_RELAY, relayUrl: choice.relayUrl!, backend: choice.agent };
    }
    if (executionPath === 'mission' && !mission && decision?.door === 'relay') {
      let prepared: RelayPreparation;
      try { prepared = gateway ? { ok: true, url: '' } : d.ports.prepareRelayMission?.(host) ?? { ok: false, why: 'HQ relay lease port unavailable' }; }
      catch { prepared = { ok: false, why: 'HQ relay preparation failed' }; }
      if (prepared.ok) mission = { agent: ACP_HQ_RELAY, relayUrl: prepared.url };
      else if (missionFirst || capsuleStopped) {
        decision = { door: 'none', why: prepared.why };
        event(d, { kind: 'execution-inspector', host, hostClass, door: 'relay', why: 'forced capsule off — relay not prepared', held: goals.length,
          goals: goals.map(g => ({ id: g.id, reason: 'no mission door' })) });
        if (nextHeldDraw(host, goals)) return placeOne(host, asked, next);
        return { goals: 0, stop: true };
      } else {
        decision = { door: 'none', why: prepared.why };
        executionPath = 'capsule';
        goals.splice(0, goals.length, ...mixed.filter(g => !g.missionAgent && !repairBlocked(g) && !proposalOf(g)));
        explored.length = 0;
      }
    } else if (brain) {
      mission ??= { agent: brain.agent, ...(brain.account ? { account: brain.account } : {}) };
    }
    if (!mission) brain = undefined;   // the relay was not prepared: a capsule carries its own brain
    if ((missionFirst || capsuleStopped) && !goals.length) {
      // every goal here waits for a mission door — an ask planned on this host still runs alone, as a capsule (HARNESS-ASK-FLEET)
      const hostAsk = capsuleStopped ? undefined : pool.find(g => !!g.askRunId);
      if (decision) rememberDoor(host, decision);
      if (!hostAsk) return heldGoals.length ? { goals: 0 } : unfit();
      goals.push(hostAsk);
      executionPath = 'capsule';
    }
    if (decision) rememberDoor(host, decision);
    if (executionPath === 'subagent' && goals.some(g => scheduled(at, g).level === 'L3' || g.isolationLevel === 'L3' || g.isolationTags?.includes('risk:security4'))) executionPath = 'capsule';
    const bodyState = gateway || executionPath === 'mission' ? 'open' : gateOf(executionPath);
    if (bodyState === 'held') {
      hold('body-environment', 'this kind of body has no working environment', goals, host);
      return { goals: 0 };
    }
    if (bodyState === 'probe') { goals.length = Math.min(goals.length, 1); explored.length = Math.min(explored.length, 1); }
    const resourceBody: PlacementBody = executionPath === 'subagent' ? 'subagent' : gateway ? 'ta-pod' : mission?.agent === ACP_HQ_RELAY ? 'subagent' : mission ? 'codex-mission' : 'child-harness';
    // One answer for the room asked and for what the body is told below.
    const checksTypes = mission !== undefined || checksTypesThere(resourceBody, d.ports.preemptible?.(host));
    if (d.ports.resourceRoom) {
      const bodies = runningBodies(l, host);
      const { left: free } = d.ports.resourceRoom(host, bodies.length, resourceBody, bodies, checksTypes);
      if (free <= 0) {
        hold('host-room', `no guardian room for a ${resourceBody}`, light ? pool.filter(g => schedulerRank(at, g) < 3) : pool, host);
        if (!light && (heavyFull.has(host) || lightFull.has(host) || !capsuleReady.get(host) || !pool.some(g => schedulerRank(at, g) < 3))) return { goals: 0 };
        (light ? lightFull : heavyFull).add(host);
        return placeOne(host, asked, next);
      }
      if (goals.length > free) {   // each goal is a body with its own RAM and folder: the batch takes what the host still has
        const later = new Set(goals.splice(free).map(g => g.id));
        explored.splice(0, explored.length, ...explored.filter(id => !later.has(id)));
      }
    }
    const thinking = executionPath === 'subagent' && level === 'L2b' ? codeSubagentLoad(l).brains : null;
    const baseSpread: BrainSpread | undefined = thinking ? { busy: [...thinking.keys()], full: [...thinking].filter(([id, n]) => n + goals.length > seatsOf(l, id, d.policy.yield.subagentBrainMax)).map(([id]) => id) } : undefined;
    const spread = mergeCapsuleSpread(baseSpread, goals);
    let noSeat = false;
    const pin: CapsulePin = executionPath !== 'mission' ? d.ports.accountPin(host, { busy: [], full: [], ...spread, ...(goals.some(guardedGoal) ? { guarded: true } : {}), inBody: runningInBody(Object.values(l.batches), 'capsule') }, backend => { const why = relayFull(backend); if (why) noSeat = true; return why; }) : { account: null, why: 'mission runtime' };
    if (pin.wait && spread?.full.length) {
      // Every subscription that can think here has its share: these goals wait, and the host may still take heavier work.
      hold('brain-wait', 'every subscription that can think there already has its share of code subagents', goals, host);
      event(d, { kind: 'subagent-brain-full', host, cells: goals.map(g => g.id), full: spread.full, why: pin.wait });
      lightFull.add(host);
      return placeOne(host, asked, next);
    }
    if (pin.wait && noSeat) {
      event(d, { kind: 'capsule-brain-wait', host, cells: goals.map(g => g.id), why: pin.wait });
      return seatWait(host, goals, pin.wait, asked, next);
    }
    if (pin.wait) {
      for (const g of goals) g.brainWait = { at: d.now.toISOString(), host, why: pin.wait };
      brainWait = `${host}: ${pin.wait}`;
      hold('brain-wait', 'no brain can start a capsule', goals, host);
      thoughtless.add(host);
      event(d, { kind: 'capsule-brain-wait', host, cells: goals.map(g => g.id), why: pin.wait });
      return { goals: 0 };
    }
    const relayCapsule = executionPath !== 'mission' && (pin.brain?.relay === true || !!pin.env?.ELANOUS_BRAIN_RELAY_URL);
    const model = pin.env?.[d.policy.placement.account.preemptible.modelEnv];
    const pinnedBackend = relayPolicyApi.parseHqRelayRef(model)?.backend;
    const chosenBackend = mission?.agent === ACP_HQ_RELAY && 'relayUrl' in mission ? mission.backend : relayCapsule ? pinnedBackend : undefined;
    // Pin an unselected mission to the policy order; an unidentifiable capsule must wait.
    const relayBackend = chosenBackend ?? (mission && 'relayUrl' in mission ? relayConfig.policy.order.find(id => relayRoom(id) > 0) ?? relayConfig.policy.order[0] : undefined);
    if (mission && 'relayUrl' in mission && relayBackend && !mission.backend) mission = { ...mission, backend: relayBackend };
    if (relayCapsule || (mission && 'relayUrl' in mission)) {
      const room = relayBackend && !relayConfig.errors.length ? relayRoom(relayBackend) : 0;
      const waiting = goals.splice(room);
      const why = relayFull(relayBackend) ?? `relay seats ${relayBackend ?? 'unknown'} unavailable`;
      const again = waiting.length ? seatWait(host, waiting, why, goals.length ? 0 : asked, next) : undefined;
      if (again && !goals.length) return again;
    }
    const missionDoor = mission?.agent === ACP_HQ_RELAY ? 'relay' : mission ? 'native' : undefined;
    const askedBases: Record<string, { base: string; commit: string }> = {};
    // An explicit base is incompatible with a repair's separate checkout protocol.
    // Keep other goals in the pool so an unavailable base cannot block them.
    const explicit = goals.find(g => g.base && g.base !== d.policy.ship.base);
    if (explicit && goals.length > 1) goals.splice(0, goals.length, explicit);
    for (const g of goals.filter(g => g.base && g.base !== d.policy.ship.base)) {
      if (repairPrOf(g.id, d.policy)) {
        const why = `requested base ${g.base} cannot be combined with a repair checkout`;
        g.why = why; hold('host-unfit', why, [g], host); return { goals: 0 };
      }
      const base = g.base!;
      const resolved = d.ports.resolveAskedBase?.(base) ?? { ok: false as const, detail: 'base resolver unavailable' };
      if (!resolved.ok) {
        const why = `requested base ${base}: ${resolved.detail}`;
        g.why = why;
        if (resolved.missing) { endAsked(d, g, 'failed', why, null); g.summary = why; remaining = remaining.filter(x => x !== g); saveLedger(d, l); }
        else hold('host-unfit', why, [g], host);
        event(d, { kind: 'asked-base-wait', cell: g.id, base, host, why });
        return { goals: 0 };
      }
      const commit = resolved.commit;
      if (!/^[a-f0-9]{40}$/.test(commit)) {
        const why = `requested base ${base}: invalid resolved commit`;
        g.why = why; hold('host-unfit', why, [g], host); return { goals: 0 };
      }
      const seeded = !gateway && d.ports.seedRepair?.(host, { pr: 0, branch: base, head: commit });
      if (!seeded || !seeded.ok) {
        const why = `requested base ${base} at ${commit} could not be seeded on ${host}: ${seeded ? seeded.detail : 'seed unavailable'}`;
        g.why = why; hold('host-unfit', why, [g], host);
        event(d, { kind: 'asked-base-wait', cell: g.id, base, commit, host, why });
        return { goals: 0 };
      }
      askedBases[g.id] = { base, commit };
      event(d, { kind: 'asked-base-seeded', cell: g.id, base, commit, host });
    }
    // Five subagents that each check types would need five times a type check's memory: on such a spot the check server does it.
    const noTypecheck = !mission && (d.ports.typecheckSlot?.(host) === false || !checksTypes);
    // A repair bundle has one destination and must start at its verified PR head.
    const hqCapsuleRepair = noTypecheck && !gateway && executionPath === 'capsule';
    if (hqCapsuleRepair) {
      const repairGoal = goals.find(g => !proposalOf(g) && gate.target(g));
      if (repairGoal) goals.splice(0, goals.length, repairGoal);
    }
    const repair = !mission && executionPath === 'subagent' ? fit.get(goals[0]!.id)
      : hqCapsuleRepair && !proposalOf(goals[0]!) ? gate.target(goals[0]!) : undefined;
    if (hqCapsuleRepair && repair) {
      seed = d.ports.repairFacts?.(repair) ? d.ports.seedRepair?.(host, repair) ?? null : null;
      if (!seed?.ok) {
        hold('repair-refused', 'the pull request head could not be seeded on the host', goals, host);
        return { goals: 0 };
      }
    }
    const ship = Object.keys(askedBases).length > 0 || (mission ? missionDoor === 'relay' || noLogin : capsuleShips || noTypecheck || noLogin || !!repair || goals.some(g => g.terms?.commitOnly));
    const shipText = (text: string) => shipGoalText(text, d.policy, noTypecheck);
    let seq = Object.keys(l.batches).length + failed.length + (d.ledgerFile ? 500_000 : 0);   // a move and a round may launch in one minute
    const idOf = () => `fc-${d.now.toISOString().replace(/[-:T]/g, '').slice(0, 12)}-${goals.length}${seq}`;
    // two passes may fall into one minute: a launch that failed leaves its files, and its folder on the host, under the same name
    while (l.batches[idOf()] || ['prompt.txt', 'goals.json'].some(x => existsSync(join(d.dir, 'batches', `${idOf()}.${x}`)))) seq++;
    const batchId = idOf();
    const repairHeads: Record<string, string> = {};
    const proposals: Record<string, ProposalRow> = {};
    for (const g of goals) {
      const head = gate.head(g);
      if (head) repairHeads[g.id] = head;
      const p = proposalOf(g);
      const pr = repairPrOf(g.id, d.policy);
      if (p && pr) proposals[g.id] = { pr, branch: p.branch, owner: p.owner, proposal: p.proposal, head: p.head };
    }
    // SPOT-WORK-CHECKPOINT-TO-HQ: a goal placed again after its host was lost resumes from the checkpoint HQ pulled from that host —
    // HQ pushes the commit into this host's fleet checkout and the goal text starts there (defer on a failed seed) · a gateway
    // host has no HQ push path (the relay owns its checkpoint), so it starts from the bundled head
    const recovered = goals.flatMap(g => {
      const prior = l.batches[g.batch ?? ''];
      return prior?.lostAt && prior.market === 'spot' && prior.state === 'lost'
        ? [{ cell: g.id, from: prior.host, recoveryMs: +d.now - Date.parse(prior.lostAt) }] : [];
    });
    const market = d.ports.market?.(host);
    const resumed = gateway ? {} as Record<string, string> : resumeTexts(d, goals, host);
    if (!resumed) { hold('checkpoint-wait', 'the lost goal\'s checkpoint could not be seeded on the host', goals, host); return { goals: 0 }; }
    // A goal that lost its cell body stays home alone, with its reason; the host is asked again with the next goals.
    const texts = new Map(goals.map(g => [g.id, facts.text(g, resumed[g.id] ?? g.goal ?? '', bodyEnd(d, g.id))]));
    const behind = goals.flatMap(g => { const why = bodyLeftBehind(d.ports, g.id, texts.get(g.id)!); return why ? [{ g, why }] : []; });
    if (behind.length) {
      hold('body-left-behind', 'the goal text lost the body of its cell', behind.map(x => x.g));
      for (const { g, why } of behind) {
        g.why = why;
        event(d, { kind: 'goal-body-left-behind', cell: g.id, host, why });
        noteLeftBehind(d, g);
      }
      remaining = remaining.filter(g => !behind.some(x => x.g === g));
      saveLedger(d, l);
      return placeOne(host, asked, next);
    }
    let proofBase: string | undefined;
    let proofBases: Record<string, string> = {};
    const buildCapsuleGoals = (conflicts?: readonly string[]) => goals.map(g => {
      const pr = repairPrOf(g.id, d.policy);
      const target = repair ?? (gateway ? gate.target(g) : undefined);
      const why = target ? refusalOf(d, g, target) : null;
      let repairFiles: readonly string[] | null = null;
      if (target && /proof only:/u.test(why ?? '')) {
        try { repairFiles = d.ports.repairFacts?.(target)?.files ?? null; } catch { /* report unread files */ }
      }
      const proofBrief = target ? proofRepairBrief(why, repairFiles, id => d.ports.proofRepairCell?.(g.version, id) ?? null) : '';
      const text = promotedText(g, target ? localRepairText(texts.get(g.id)!, 'the files this pull request changes', why, seed?.ok ? seed.conflicts : conflicts) + (proofBrief ? `\n\n${proofBrief}\n` : '') : texts.get(g.id)!);
      return { ...batchGoalFromRow(g, overlap.brief(g, pr) + (ship ? shipText(text) : text), pr), files: paths(g), ...(pin.ladder?.length ? { brains: pin.ladder } : {}),
        ...(resumed[g.id] ? { base: proofBases[g.id] ?? g.resumedFrom!.branch ?? g.resumedFrom!.head } : askedBases[g.id] ? { base: proofBases[g.id] ?? askedBases[g.id]!.commit } : !pr && (proofBases[g.id] || proofBase) ? { base: proofBases[g.id] ?? proofBase } : {}),
        ...(!pr && (g.attempts > 0 || g.splitTried) ? { pastFailures: g.splitTried ? Math.max(g.attempts, d.policy.placement.retryMax) : g.attempts } : {}) };
    });
    if (d.ports.capsulePreflight) {
      let check: ReturnType<NonNullable<ConductorPorts['capsulePreflight']>> = { goals: {}, placement: null };
      try {
        check = d.ports.capsulePreflight(host, buildCapsuleGoals(), executionPath === 'mission' ? 'mission' : executionPath === 'subagent' ? 'subagent' : 'child-harness');
      } catch (error) {
        event(d, { kind: 'launch-lint-unreadable', cell: goals.map(g => g.id).join(','), host, detail: String((error as Error)?.message ?? error).slice(0, 300) });
      }
      if (check.unreadable) {
        for (const [id, detail] of Object.entries(check.unreadable)) {
          event(d, { kind: 'launch-lint-unreadable', cell: id, host, detail });
        }
      }
      proofBase = check.base;
      proofBases = check.bases ?? {};
      const cardedIds: string[] = [];
      for (const g of goals) if (check.goals[g.id]) {
        const why = check.goals[g.id]!;
        const cls = capsulePreflightClass(why) ?? 'needs-contract';
        if (g.textRefused?.why === why && g.textRefused.rewritten) {
          g.status = 'card'; g.cls = cls; g.why = why; g.summary = why.slice(0, 600);
          g.rejected = { at: d.now.toISOString(), cause: refusalCause(g, [why]) };
          delete g.textRefused;
          cardedIds.push(g.id);
          event(d, { kind: 'capsule-preflight-recarded', cell: g.id, host, detail: g.why, next: 'card' });
        } else if (dropGoalText(d, g, true)) {
          g.status = 'routed'; g.cls = cls; g.why = why;
          g.textRefused = { why, rewritten: true };
          event(d, { kind: 'capsule-preflight-recarded', cell: g.id, host, detail: g.why, next: 'author' });
        } else {
          g.status = 'card'; g.cls = cls; g.why = why; g.summary = why.slice(0, 600);
          g.rejected = { at: d.now.toISOString(), cause: refusalCause(g, [why]) };
          delete g.textRefused;
          cardedIds.push(g.id);
          event(d, { kind: 'capsule-preflight-recarded', cell: g.id, host, detail: g.why, next: 'card' });
        }
        g.progressAt = d.now.toISOString();
      }
      if (cardedIds.length) settleRejections(d, l, new Set(cardedIds));
      if (check.retry) for (const g of goals) if (check.retry[g.id]) {
        g.why = check.retry[g.id]!;
        event(d, { kind: 'capsule-placement-refused', host, cell: g.id, detail: g.why });
      }
      remaining = remaining.filter(g => g.status === 'verified' && !check.retry?.[g.id]);
      if (Object.keys(check.goals).length) { saveLedger(d, l); return { goals: 0 }; }
      if (check.retry) goals.splice(0, goals.length, ...goals.filter(g => !check.retry![g.id]));
      if (!goals.length) return { goals: 0 };
      if (executionPath !== 'mission' && check.placement) {
        event(d, { kind: 'capsule-placement-refused', host, detail: check.placement });
        return { goals: 0 };
      }
    }
    const env: Record<string, string> = { ...capsuleLaunchEnv(d.policy, pin, ship), ...relayLaunchEnv(), ...wrapLaunchEnv(goals.map(g => g.id), dirname(dirname(d.dir)), walkers.filter(id => goals.some(g => g.id === id))), ...(noTypecheck ? d.policy.ship.noTypecheckEnv : {}) };
    const scheduler = Object.fromEntries(goals.map(g => {
      const receipt = scheduled(at, g);
      // A host fallback is not a finding about the goal: the next placement may still choose a capsule.
      if (executionPath !== 'subagent' && receipt.level !== 'L3') return [g.id, { ...receipt, level: 'L3' as const }];
      g.isolationLevel = receipt.level;
      g.isolationTags = receipt.tags;
      return [g.id, { ...receipt, memoryMb: schedulerCapacity(d, host, receipt.level).memoryMb }];
    }));
    const batch: BatchRow = { ...(Object.keys(askedBases).length ? { askedBases } : {}), resourceBody, scheduler, ...(version ? { version } : {}), ...(small.length ? { versionTrial: true as const, ...(brain ? { versionBrain: brainKey(brain.payer ?? brain.agent, brain.account) } : {}) } : {}),
      ...(gateway ? { gateway: true as const, gatewayRepair: gate.target(goals[0]!) } : repair ? { gatewayRepair: { ...repair, ...(seed?.ok && seed.start ? { start: seed.start } : {}) } } : {}),
      ...(!gateway && executionPath === 'mission' && gate.target(goals[0]!) && !proposalOf(goals[0]!) ? { repairTarget: gate.target(goals[0]!) } : {}),
      ...(proof?.host === host ? { proofRequest: proof.at } : {}),
      id: batchId, host, market, goals: goals.map(g => g.id), at: d.now.toISOString(), state: 'placed',
      account: brain?.account ?? pin.account, executionPath, hostClass, explored, ...(relayCapsule ? { relayBody: true as const } : {}), ...(relayBackend ? { relayBackend } : {}), goalKinds: Object.fromEntries(goals.map(g => [g.id, g.kind])),
      repairHeads, ...(Object.keys(proposals).length ? { proposals } : {}), ...(missionDoor ? { missionDoor } : {}), ...(!gateway && (decision?.door === 'relay' || (decision?.door === 'native' && !noLogin)) ? { missionCapability: decision.door } : {}), ...(ship ? { ship: true } : {}), ...(pin.brain ? { brain: pin.brain, brainWhy: pin.why, brainPace: pin.pace ?? null } : {}),
      ...(brain ? { brain: { route: brain.agent, payer: brain.payer ?? brain.agent, ...(brain.model ? { model: brain.model } : {}) }, brainWhy: brain.why, brainPace: brain.pace } : {}),
    };
    const reserve = () => {
      const used = reserved.get(host) ?? { memory: 0, cpu: 0 };
      used.memory += (capacity.memoryMb ?? 0) * goals.length; used.cpu += capacity.cpu * goals.length; reserved.set(host, used);
      l.batches[batchId] = batch;
      for (const g of goals) { g.status = 'placed'; g.walks = named(g); g.progressAt = d.now.toISOString(); g.batch = batchId; g.host = host; delete g.brainWait; delete g.failedBrain; delete g.stage; delete g.reason; delete g.owner; delete g.textRefused; delete g.rejected; }
    };
    let r!: { ok: boolean; detail: string; notStarted?: true };
    const priorAttribution = goals.map(g => ({ stage: g.stage, reason: g.reason, owner: g.owner }));
    const buildMissionArgs = () => {
      const g = goals[0]!;
      const pr = g.clockResume ? g.clockHead?.pr ?? null : repairPrOf(g.id, d.policy);
      const proposal = proposalOf(g);
      const full = texts.get(g.id)!;
      const missionTarget = repair ?? (gateway ? gate.target(g) : undefined);
      const missionWhy = pr ? refusalOf(d, g, missionTarget) : null;
      let missionFiles: readonly string[] | null = null;
      if (missionTarget && /proof only:/u.test(missionWhy ?? '')) try { missionFiles = d.ports.repairFacts?.(missionTarget)?.files ?? null; } catch { /* unread */ }
      const missionBrief = proofRepairBrief(missionWhy, missionFiles, id => d.ports.proofRepairCell?.(g.version, id) ?? null);
      const own = promotedText(g, (ship ? shipText(full) : full) + (missionBrief ? `\n\n${missionBrief}\n` : ''));
      // FLEET-NO-PUSH-FOREIGN-PR: another seat's PR → the proposal opening and steps · its branch refused by the mission's hook
      const text = proposal && pr ? proposalGoalText(own, pr, proposal, d.policy.foreignPr) : own;
      const guard: PushGuard | null = proposal && pr ? { pr, branch: proposal.branch, owner: proposal.owner, proposal: proposal.proposal, head: proposal.head } : null;
      const hand = pr && !proposal
        ? `Repair PR #${pr}. This worktree merges its PR head into fresh origin/main. If ../conflicts.txt exists, that merge stopped on conflicts in the files it lists and resolving them is part of this repair: keep both sides' intent, \`git add\` each file and finish with \`git commit --no-edit\` (one merge commit, never a rebase). A head that still carries conflict markers is refused. Push the changed head to the actual PR head branch yourself and verify it before reporting.

`
        : '';
      const prompt = g.triage ? text.split('\n## CONTRACT')[0]! : mission!.agent === ACP_HQ_RELAY
        ? `${text}\n\n${g.terms?.commitOnly ? 'FLEET_COMMIT_ONLY_DELIVERY=1\nKeep all changes local. Do not push or run gh. HQ fetches the commit without opening a pull request.' : 'Keep all changes local. Do not push or run gh. HQ opens the PR and the mission worker records its receipt. Include test evidence in your reply and leave the PR number and head to the worker.'}\n`
        : ship
        ? `${text}\n\nThis host has no GitHub access: commit on a local branch (create one if HEAD is detached), never push and never run gh. HQ pushes the commit and opens the PR. End your final mission reply with this one line (the conductor reads only it): CAPSULE_SHIP ${g.id} branch=<that branch>\n`
        : `${hand}${text}\n\nEnd your final mission reply with this one line (the conductor reads only it): CHILD_RESULT ${g.id} pr=<PR number or none> head=<the PR head commit sha, 40 hex>\n`;
      const greenExit = evidenceCloseInstruction(g) + (!pr && allowsEvidenceClose(g) ? asksItsTests(g) : '');
      return {
        host, batchId, goal: overlap.brief(g, pr) + prompt + greenExit, launch: mission!, repairPr: pr, guard,
        ...(resumed[g.id] && g.resumedFrom?.branch ? { resume: g.resumedFrom.branch } : askedBases[g.id] && !resumed[g.id] ? { resume: `capsule-base/${askedBases[g.id]!.commit}` } : {}),
        ...(gateway ? { scoped: { id: g.id, files: paths(g), goal: prompt } } : {}),
        ...(version ? { version } : {}), ...(g.clockResume && g.clockHead ? { expectedHead: g.clockHead.head } : {}),
      };
    };
    const buildCapsuleArgs = () => ({
      host, batchId,
      goals: buildCapsuleGoals().map(g => ({ ...g, ...(batch.gatewayRepair ? { gatewayRepair: batch.gatewayRepair } : {}) })),
      env: repair && seed?.ok ? { ...env, ELANOUS_REPAIR_HEAD: seed.start ?? repair.head, ELANOUS_REPAIR_BASE: seed.base } : env,
      kind: (executionPath === 'subagent' ? 'subagent' : 'child-harness') as 'subagent' | 'child-harness',
      ...(version ? { version } : {}),
    });
    const launch = () => {
      const refused = d.ports.borrow?.(host, batchId);
      if (refused) { r = { ok: false, detail: refused }; return; }
      if (mission) {
        const attribution = goals.map(g => ({ stage: g.stage, reason: g.reason, owner: g.owner }));
        reserve();
        saveLedger(d, l); // A process loss after dispatch leaves a recoverable host and receipt locator.
        const a = buildMissionArgs();
        const launched = d.ports.launchMission!(a.host, a.batchId, a.goal, a.launch, a.repairPr, a.guard, a.resume, a.scoped, a.version, a.expectedHead);
        if (!launched.ok && launched.notStarted) goals.forEach((g, i) => Object.assign(g, attribution[i]));
        if (launched.ok) {
          // A receipt is a locator, not proof of running. Keep the reservation even when status is unreadable.
          batch.missionId = launched.id;
          batch.missionVerifiedAt = null;
          let why = 'mission status unavailable';
          try {
            const status = launched.pending ? null : d.ports.readMission?.(host, batchId, batch.missionId);
            if (launched.pending) why = 'mission receipt unavailable';
            else if (status && 'status' in status) {
              batch.missionId = status.id ?? batch.missionId;
              if (batch.missionId && (status.status === 'running' || status.status === 'done')) {
                batch.missionVerifiedAt = d.now.toISOString();
                why = `mission ${status.status}`;
              } else why = status.status === 'failed' ? status.summary : 'mission receipt unavailable';
            } else if (status && 'unreachable' in status) why = status.unreachable;
          } catch (e) { why = e instanceof Error ? e.message : String(e); }
          if (!batch.missionVerifiedAt) pending.push(batchId);
          event(d, { kind: 'mission-launch-verify', host, batch: batchId, missionId: batch.missionId, ...(batch.askedBases ? { askedBases: batch.askedBases } : {}),
            verified: !!batch.missionVerifiedAt, why });
          if (batch.missionVerifiedAt && goals[0]!.kind === 'main-red') goals[0]!.mainRedLaunchedAt ??= d.now.toISOString();
          r = { ok: true, detail: why };
        }
        else r = launched;
      } else if (executionPath === 'capsule' && capsuleStopped && !proving && !goals.every(g => splitGoals.has(g.id))) {
        r = { ok: false, notStarted: true, detail: 'capsule launch path disabled (exploration_share=0)' };
      } else {
        const a = buildCapsuleArgs();
        r = d.ports.launch(a.host, a.batchId, a.goals, a.env, a.kind, a.version);
      }
    };
    // A goal that had a body gets its next one from one run only: the move of a leaving server may start it in this moment.
    const before = goals.flatMap(g => g.batch ? [{ id: g.id, from: g.batch }] : []), lostTo = before.filter(x => !claimGoal(d, x.id, x.from, host));
    const giveBack = (): void => { for (const x of before) releaseGoal(d, x.id, x.from); };
    if (lostTo.length) {
      giveBack();
      remaining = remaining.filter(g => !lostTo.some(x => x.id === g.id));
      event(d, { kind: 'goal-moves-elsewhere', goals: lostTo.map(x => x.id), host });
      return placeOne(host, asked, next);
    }
    for (const x of before) noteMoved(d, x.id, x.from, { ...goals.find(g => g.id === x.id)!, status: 'placed', progressAt: d.now.toISOString(), batch: batchId, host }, batch, true);
    fullBrainAnswers.clear(); // a reservation or a launch can change the available seats
    if (d.deferLaunch) {
      if (!mission && executionPath === 'capsule' && capsuleStopped && !proving && !goals.every(g => splitGoals.has(g.id))) {
        giveBack();
        hold('mission-door', 'capsule launch path disabled (exploration_share=0)', goals, host);
        return { goals: 0 };
      }
      const lent = d.ports.borrow?.(host, batchId);   // part of the reservation: a second batch must not get this spot while the first one starts
      if (lent) {
        giveBack();
        failed.push({ host, detail: lent });
        hold('launch-failed', `the launch failed: ${lent}`, goals, host);
        event(d, { kind: 'launch-failed', host, batch: batchId, detail: lent, next: next ?? null });
        return { goals: 0, stop: true };
      }
      const ticket: LaunchTicket = { id: `${d.runId}-${++launchTicketSeq}`, run: d.runId, pid: process.pid, at: (d.ports.clock ? new Date(d.ports.clock()) : d.now).toISOString() };
      batch.launching = ticket;
      batch.launchAttribution = Object.fromEntries(goals.map((g, i) => [g.id, priorAttribution[i]!]));
      const job: LaunchJob = {
        ticket, batchId, host, market, recovered, ...(proving ? { proofRoute: true as const } : {}), ...(goals.every(g => splitGoals.has(g.id)) ? { splitRoute: true as const } : {}), ...(repair ? { repairPr: repair.pr } : {}), pinWhy: pin.why,
        ...(d.listedPr ? { listed: Object.entries(repairHeads).flatMap(([id, head]) => { const pr = repairPrOf(id, d.policy); return pr ? [{ pr, head }] : []; }) } : {}),
        ...(pin.env ? { brainEnv: pin.env } : {}), ...(failed.length ? { after: failed.map(f => f.host) } : {}), ...(next ? { next } : {}),
        ...(seedLater && repair ? { seedRepair: repair, conflictGoals: buildCapsuleGoals([CONFLICT_FILES]) } : {}),
        ...(mission ? { missionArgs: buildMissionArgs() } : { capsuleArgs: buildCapsuleArgs() }),
      };
      reserve();
      writeLaunchFile(d, job);
      queuedLaunches.push(job);
      d.pass?.reserved();
      stageLeft -= goals.length;
      repairs.reserve(goals);
      for (const g of goals) for (const file of paths(g)) busy.add(file);
      for (const g of goals) if (g.why.startsWith('failure-inbox ')) g.inboxLaunchedAt ??= d.now.toISOString();
      if (missionDoor === 'relay') { relayPlaced++; chargeRelay(relayBackend, 1); }
      else if (relayCapsule) chargeRelay(relayBackend, goals.length);
      for (const kind of explored) bump(hostClass, kind);
      for (const g of goals) {
        for (const file of g.files ?? []) running.set(file, batchId);
        const pr = repairPrOf(g.id, d.policy);
        if (pr !== null) runningRepairs.set(pr, batchId);
      }
      remaining = remaining.filter(g => !goals.includes(g) && available(g) && (overlapFree(g) || !deferred.add(g.id)));
      saveLedger(d, l); if (!d.ledgerFile) giveBack();
      return { goals: goals.length };
    }
    try {
      // The version was chosen above: an install that is still being checked never stops a dispatch (exempt = true).
      launchIfOpen(dirname(dirname(d.dir)), launch, host, true, d.policy.placement.launchTimeoutSec);
    } catch (e) { r = { ok: false, detail: e instanceof Error ? e.message : String(e) }; }
    if (!r.ok) {
      giveBack();
      if (executionPath === 'mission') {
        batch.state = 'refused';
        batch.finishedAt = d.now.toISOString();
        for (const kind of explored) bump(hostClass, kind);
        for (const [i, g] of goals.entries()) {
          g.status = 'verified'; delete g.batch; delete g.host;
          if (r.notStarted) Object.assign(g, priorAttribution[i]);
        }
      }
      for (const g of goals) {
        g.triedHosts = [...new Set([...g.triedHosts, host])];
        endRefusedAsk(d, g, host, r.detail);
      }
      remaining = remaining.filter(g => g.status !== 'failed');
      const infra = infraFailureOf(r.detail, d.policy);
      if (infra) holdHost(d, l, host, `launch: ${infra}`);
      failed.push({ host, detail: r.detail.slice(0, 300) });
      for (const g of goals) if (g.replacement) {
        const sent = handoff(d, g.replacement.batch, 'Replacement launch failed');
        event(d, { kind: 'immune-handoff', antigen, cell: g.id, host, sent });
      }
      hold('launch-failed', `the launch failed: ${r.detail}`, goals.filter(g => g.status === 'verified'), host);
      const envWhy = environmentMatch(r.detail, d.policy.environment);
      if (envWhy) {
        batch.state = 'refused';
        batch.finishedAt = d.now.toISOString();
        const environment = new Map(goals.map(g => [g.id, envWhy]));
        batch.outcomes = harvestOutcomes(batch, l.goals, [], d.policy, d.now, r.detail.slice(0, 300), environment);
        l.batches[batchId] = batch;
        const body = executionPath === 'capsule' ? 'child harness' : executionPath;
        event(d, { kind: 'environment-error', batch: batchId, host, body, goals: goals.map(g => g.id), why: envWhy, said: r.detail.slice(0, 300) });
      }
      event(d, { kind: 'launch-failed', host, batch: batchId, detail: r.detail.slice(0, 300), next: next ?? null });
      return { goals: 0, stop: true };
    }
    reserve();
    stageLeft -= goals.length;
    repairs.reserve(goals);
    for (const g of goals) for (const file of paths(g)) busy.add(file);
    for (const g of goals) if (g.why.startsWith('failure-inbox ')) g.inboxLaunchedAt ??= d.now.toISOString();
    if (missionDoor === 'relay') { relayPlaced++; chargeRelay(relayBackend, 1); }
    else if (relayCapsule) chargeRelay(relayBackend, goals.length);
    for (const kind of explored) bump(hostClass, kind);
    for (const g of goals) {
      for (const file of g.files ?? []) running.set(file, batchId);
      const pr = repairPrOf(g.id, d.policy);
      if (pr !== null) runningRepairs.set(pr, batchId);
    }
    remaining = remaining.filter(g => !goals.includes(g) && available(g) && (overlapFree(g) || !deferred.add(g.id)));
    for (const g of goals) if (g.takenBack) {
      event(d, { kind: 'reclaimed-goes-on', cell: g.id, from: g.takenBack.host, to: host, batch: batchId, sec: Math.round(((d.ports.clock?.() ?? Date.now()) - Date.parse(g.takenBack.at)) / 1000) });
      delete g.takenBack;
    }
    for (const g of goals) if (g.replacement) {
      const { detectedAt, source, memory, batch: previous } = g.replacement;
      event(d, { kind: 'immune-treatment', antigen, detectedAt, source, memory, previous, cell: g.id,
        action: 're-place', host, batch: batchId, mttrMs: +d.now - Date.parse(detectedAt) });
      delete g.replacement;
    }
    if (mission && !batch.missionVerifiedAt) {
      saveLedger(d, l); if (!d.ledgerFile) giveBack();
      event(d, { kind: 'mission-start-pending', host, batch: batchId, brain: batch.brain, brainWhy: batch.brainWhy, brainPace: batch.brainPace });
      return { goals: goals.length };
    }
    placed.push({ host, batch: batchId, goals: goals.length });
    saveLedger(d, l); if (!d.ledgerFile) giveBack();   // the ledger says it now
    event(d, { kind: 'placed', host, market, recovered, batch: batchId, executionPath, hostClass, ...(batch.askedBases ? { askedBases: batch.askedBases } : {}), ...(repair ? { lightRepair: repair.pr } : {}), missionDoor, missionId: batch.missionId, goals: goals.map(g => g.id), boards: [...new Set(goals.map(g => g.version))], account: batch.account, pinWhy: pin.why, ...(batch.brain ? { brain: batch.brain, brainWhy: batch.brainWhy, brainPace: batch.brainPace } : {}), ...(pin.env ? { brainEnv: pin.env } : {}), ...(ship ? { ship: 'hq' } : {}),
      ...(failed.length ? { after: failed.map(f => f.host) } : {}) });
    return { goals: goals.length };
  };
  // FLEET-HOST-BY-BRAIN-ROOM (12-22 13:03: the host was chosen by cost alone, then its brain: 8 missions went to the one host whose only
  // brain was a codex login at 1.52 × its pace). 0 = a brain with room there · 1 = only one over pace · 2 = none. Asked once per tick,
  // without preparing a relay (that is the launch's own step).
  const brainRooms = new Map<string, number>();
  const relayPeek: MissionBodies['relay'] = (host, backend) => {
    const door = d.ports.relayDoor?.(host);
    return door?.door === 'relay' && !relayFull(backend) && relayPlaced < d.policy.yield.relayMissionsMax ? { url: host } : { why: relayFull(backend) ?? door?.why ?? 'relay quota' };
  };
  const brainRoom = (g: GoalRow, host: string): number => {
    if (!d.ports.missionBrain) return 0;
    if (d.ports.gateway?.(host)) return 2;
    const known = brainRooms.get(host);
    if (known !== undefined) return known;
    let room = 2;
    try {
      const door = doors.get(host) ?? d.ports.missionAvailable?.(host);
      const brain = !door || door.door === 'none' ? null : missionBrain(g, host, door.door === 'native', relayPeek);
      if (brain && !('wait' in brain)) room = Number(overPace(brain.pace));
    } catch { /* no answer = last */ }
    brainRooms.set(host, room);
    return room;
  };
  // LOAD-READ-BEFORE-START (12-23 09:33): a pass of 11 minutes put seven missions on one 16-core host by the load read before the first, and
  // the load went to 45. The bodies this pass starts are charged their cores at once; what they really use shows only in a new reading.
  const loadRead = new Map<string, number>();
  const loadIsFresh = (host: string): boolean => {
    const now = d.ports.clock?.() ?? Date.now(), at = loadRead.get(host) ?? Date.parse(d.ports.batchHost?.(host)?.measuredAt ?? '');
    if (!d.ports.measureLoad || !(now - at > d.policy.placement.loadMaxAgeMin * 60_000)) return true;   // no reading at all: admission has its own rule
    const answered = !d.loadSilent?.has(host) && d.ports.measureLoad(host);
    loadRead.set(host, now);
    event(d, { kind: 'load-read', host, ageSec: Math.round((now - at) / 1000), answered, load: d.ports.batchHost?.(host)?.load1 ?? null });
    return answered;
  };
  const paid = new Set(costOrder(dirname(dirname(d.dir)), d.now)?.impl);
  const threw = new Set<string>(), silent = (h: string): boolean => !d.ports.gateway?.(h) && !d.versionsAhead!.has(h);
  while (remaining.length && candidates.length && !urgentWaits(d) && !outOfTime()) {
    const choiceAt = Date.now(); chosenRepair = false;
    const small = !!remaining[0] && schedulerRank(d, remaining[0]) < 3, order = (body?: PlacementBody) => fleetOrder(d, l, candidates, body);
    const ready = candidates.some(c => capsuleReady.get(c.host));
    // No host admits the head's body, yet one may admit the other body's goals behind it.
    let offered = order(small && ready ? 'subagent' : undefined);
    if (!offered.length && ready && remaining.some(g => (schedulerRank(d, g) < 3) !== small)) offered = order(small ? undefined : 'subagent');
    // The head's body is chosen by the share the other hosts draw. On a spot the same small goal is a subagent, so a spot with room for
    // that body is offered too, after the hosts that take the head as it is; otherwise its seats stay empty behind a large head.
    const spots = candidates.filter(c => seen(c.host) === spotView && !offered.includes(c.host));
    if (spots.length && remaining.some(g => schedulerRank(spotView, g) < 3)) offered.push(...fleetOrder(d, l, spots, 'subagent'));
    const ranked = offered.sort((a,b) => Number(paid.has(b)) - Number(paid.has(a)));
    const first = repairs.admit(remaining)[0];
    // SUBAGENT-SPREAD: code subagents go to a host that has none yet; a host that has some is used again only when no other can.
    if (first && schedulerRank(d, first) === 2) { const { hosts } = codeSubagentLoad(l); ranked.sort((a, b) => (hosts.get(a) ?? 0) - (hosts.get(b) ?? 0)); }
    if (first && !first.askRunId && !proof && plan?.run === d.runId && d.ports.market && d.ports.launchMission &&
        (resumingMission(first) || first.missionAgent || first.triage || !d.policy.yield.forcedCapsule)) {
      // Keep gate admission and load order within a tier. Paid capacity and repair preferences cannot invert pad order.
      const rank = new Map(ranked.map(h => {
        const market = d.ports.market!(h);
        return [h, d.ports.gateway?.(h) ? Infinity : hostCostClass({ paid: market !== 'local', preemptible: market === 'spot' })];
      }));
      const byCost = [...ranked].sort((a, b) => rank.get(a)! - rank.get(b)!);
      ranked.splice(0, ranked.length, ...byCost);
      // A goal bound to its brain (named or resumed) has nothing to choose, and one host has no order. Asked cheapest first, and no further
      // than the first host with room: a brain question can be an ssh probe, and this loop has a time budget.
      if (ranked.length > 1 && !first.missionAgent && !startedBrain(first)) {
        const asked: string[] = [];
        for (const h of byCost) { asked.push(h); if (!brainRoom(first, h)) break; }
        const best = asked.reduce((x, h) => brainRoom(first, h) < brainRoom(first, x) ? h : x);
        ranked.splice(ranked.indexOf(best), 1); ranked.unshift(best);
      }
      if (ranked[0] !== byCost[0]) event(d, { kind: 'host-by-brain-room', host: ranked[0], instead: byCost[0], rooms: Object.fromEntries(brainRooms) });
    } else if (first && repairs.key(first)) {
      const spot = (h: string) => Number(d.ports.preemptible?.(h) || d.ports.gateway?.(h) || false);
      ranked.sort((a, b) => spot(a) - spot(b));
    }
    // While the relay turns work away, a host that thinks with its own login goes before the rented ones, which only have the relay.
    if (turnedAway.size) { const rented = (h: string) => Number(d.ports.preemptible?.(h) || d.ports.gateway?.(h) || false); ranked.sort((a, b) => rented(a) - rented(b)); }
    // A host that did not answer the question before the turn is asked again after the others, so its silence takes no time from them.
    if (d.versionsAhead) ranked.sort((a, b) => Number(silent(a)) - Number(silent(b)));
    const [host, next] = ranked;
    if (!host) break;
    const index = candidates.findIndex(c => c.host === host);
    const c = candidates[index]!;
    if (!loadIsFresh(host)) {
      hold('host-room', 'the host did not answer the load question', remaining, host);
      emptyReasons[host] = 'the host did not answer the load question';
      candidates.splice(index, 1);
      continue;
    }
    let r: { goals: number; stop?: true };
    d.pass?.anew(host);
    try { r = placeOne(host, paid.delete(host) ? 1 : c.free, next); }
    catch (error) {   // ROUND-SURVIVES-ONE-ERROR: the goal in front may be the cause, so it waits a tick; a host that throws again is out
      const detail = String(error).slice(0, 300), again = threw.has(host) || !first;
      threw.add(host);
      event(d, { kind: 'host-error', host, goal: first?.id, hostOut: again, error: detail });
      for (const g of remaining) if (g.status === 'placed' && !l.batches[g.batch ?? '']) { g.status = 'verified'; delete g.batch; delete g.host; }
      remaining = remaining.filter(g => g.status === 'verified' && g !== first);
      if (!again) continue;
      failed.push({ host, detail });
      r = { goals: 0 };
    }
    if (!r.goals) {
      const failure = [...failed].reverse().find(f => f.host === host);
      if (failure) emptyReasons[host] = failure.detail;
      else emptyReasons[host] ??= 'no eligible goal for this host';
    }
    const firstStart = d.pass?.startedAt();
    if (firstStart !== undefined && d.placeCosts) d.placeCosts[chosenRepair ? 'repairMs' : 'otherMs'] += Date.now() - Math.max(choiceAt, firstStart);
    c.free -= r.goals;
    if (r.goals) { c.spent++; c.inflight += d.ports.resourceRoom ? r.goals : 1; c.idleSpot = false; }   // room counts bodies, one per goal
    // A spent stage cap stops the tick, not the host: the host stays listed as free in the event.
    if (stageLeft <= 0) break;
    // The cap at the start of the tick was one body's. With measured room every batch asks again for its own body, so a host full of
    // small cells still gets asked for a repair; it leaves when it takes nothing.
    if (!r.goals && !r.stop && c.free > 0 && repairs.lend()) continue;   // this host again, now with the repairs over their share
    if (!r.goals || !c.free || (!d.ports.resourceRoom && c.inflight >= rooms.get(host)!.cap)) candidates.splice(index, 1);
  }
  settle(candidates.length > 0 && remaining.length > 0 && outOfTime());
  for (const row of brainWaitEvents.values()) event(d, { kind: 'mission-brain-wait', ...row });
  for (const p of placed) if (free.includes(p.host)) delete emptyReasons[p.host];
  left.started = pending.length;
  saveLedger(d, l);
  if (placed.length) return { outcome: 'placed', host: placed[0]!.host, batch: placed[0]!.batch, goals: placed.reduce((n, p) => n + p.goals, 0), batches: placed, left: remaining.length + deferred.size, ...(failed.length ? { failed } : {}), ...(queuedLaunches.length ? { queuedLaunches } : {}) };
  if (queuedLaunches.length) return { outcome: 'launching', goals: 0, queuedLaunches, left: remaining.length + deferred.size, ...(failed.length ? { failed } : {}) };
  if (!placed.length && pending.length) return { outcome: 'none', why: 'Awaiting mission status', pending };
  if (!placed.length && !failed.length && brainWait) return { outcome: 'none', why: brainWait };
  if (!placed.length && !failed.length && candidates.length) return { outcome: 'none', why: 'no eligible fleet capacity' };
  return { outcome: 'refused', hosts: failed.map(f => f.host), why: failed.map(f => `${f.host}: ${f.detail}`).join(' · ').slice(0, 600) };
}

const isCellGoal = (d: ConductorDeps, g: GoalRow): boolean => !d.policy.board.kinds.some(k => k.kind === g.kind && k.repairsPr);

function recordOutput(l: Ledger, g: GoalRow, pr: number, head: string | null, repair: boolean): void {
  const batch = l.batches[g.batch ?? ''];
  if (!batch?.executionPath) return;
  if (repair) {
    const baseline = batch.repairHeads?.[g.id];
    if (!baseline || !head || head === baseline) return;
  }
  (batch.produced ??= {})[g.id] = repair ? `head:${pr}:${head}` : `pr:${pr}`;
}

function queueSceneFollowup(d: ConductorDeps, l: Ledger, g: GoalRow, budget?: { remaining: number }): void {
  if (g.sceneReview?.way !== 'partial' || g.sceneFollowup || !g.pr) return;
  const pr = g.pr, canonical = `${loadRepairCellPolicy().cell.idPrefix}${pr}`;
  const prior = l.goals[canonical];
  if (prior && !['done', 'failed'].includes(prior.status)) {
    event(d, { kind: 'implementation-scene-requeue-wait', cell: g.id, pr, followup: canonical });
    return;
  }
  if (prior) {
    // Rechecks run only in the bounded whole-harvest sweep, not during individual batch harvests.
    if (!budget || budget.remaining <= 0 || (g.sceneFollowupRetryAt && Date.parse(g.sceneFollowupRetryAt) > +d.now)) return;
    budget.remaining--;
    const unread = () => { g.sceneFollowupRetryAt = new Date(+d.now + d.policy.sceneFollowup.unreadRetryMin * 60_000).toISOString(); };
    let view: ReturnType<ConductorPorts['prView']> = null;
    try { view = d.ports.prView(pr); } catch { unread(); return; }
    if (!view || !['OPEN', 'CLOSED', 'MERGED'].includes(view.state)) { unread(); return; }
    if (view.state !== 'OPEN') { g.sceneFollowup = 'pr-closed'; delete g.sceneFollowupRetryAt; return; }
    let reading: ReturnType<NonNullable<ConductorPorts['scenePrFiles']>> = null;
    try { reading = d.ports.scenePrFiles?.(pr) ?? null; } catch { unread(); return; }
    const { sceneReview } = require('./scene-harvest.js') as typeof import('./scene-harvest.js');
    const review = sceneReview(pr, view.head, reading);
    if (review.way === 'unknown') { unread(); return; }
    delete g.sceneFollowupRetryAt;
    g.sceneReview = review;
    event(d, { kind: 'implementation-scene', cell: g.id, ...review });
    if (review.way !== 'partial') return;
  }
  const id = prior ? `${canonical}-SCENE-${g.id}` : canonical;
  if (l.goals[id]) { g.sceneFollowup = id; return; }
  const instruction = "add the lines that check this cell's done conditions to its scene";
  l.goals[id] = { id, version: g.version, kind: kindOf(id, d.policy), world: g.world, priority: g.priority,
    title: `Add scene checks for ${g.id} on PR #${pr}`, done: g.done, route: 'goal', why: instruction,
    status: 'verified', attempts: 0, at: d.now.toISOString(), triedHosts: [], repairHead: g.sceneReview.head ?? undefined,
    goal: `Continue PR #${pr} on its existing branch for ${g.id}; ${instruction}.\nDone conditions:\n${g.done}\nCommit the changes on the same branch and report the same PR.` };
  g.sceneFollowup = id;
  event(d, { kind: 'implementation-scene-requeued', cell: g.id, pr, followup: id });
}

function queuePregate(d: ConductorDeps, l: Ledger, g: GoalRow, cr: ChildResult, queued: number[]): void {
  const pr = cr.pr!;
  if (g.kind === 'implement') {
    const { sceneReview } = require('./scene-harvest.js') as typeof import('./scene-harvest.js');
    let reading: ReturnType<NonNullable<ConductorPorts['scenePrFiles']>> = null;
    try { reading = d.ports.scenePrFiles?.(pr) ?? null; } catch { /* unread is not a clean diff */ }
    g.sceneReview = sceneReview(pr, cr.head ?? null, reading);
    event(d, { kind: 'implementation-scene', cell: g.id, ...g.sceneReview });
  }
  g.status = 'done'; g.progressAt = d.now.toISOString(); g.pr = pr;
  queueSceneFollowup(d, l, g);
  if (l.pregates[String(pr)]) return;
  l.pregates[String(pr)] = { pr, cell: cr.cell || g.id || null, world: cr.world || g.world || null, version: g.version, state: 'queued', tried: [], requeues: 0, at: d.now.toISOString() };
  queued.push(pr);
}

/** A spent continuation hands its saved PR to the existing repair path. */
function clockSpent(d: ConductorDeps, l: Ledger, g: GoalRow, why: string): void {
  const pr = g.clockHead?.pr;
  if (!pr || !handToRepair(d, l, g, pr, 'clock-continuation-spent')) {
    g.status = 'card'; g.cls = 'clock-continuation-spent'; g.why = why;
  } else g.why += ` · ${why}`;
  g.progressAt = d.now.toISOString(); delete g.clockResume; delete g.clockResumeAt; delete g.clockHead;
  event(d, { kind: 'clock-continuation-spent', cell: g.id, pr, attempts: g.attempts, why });
}

function clockRetry(d: ConductorDeps, l: Ledger, g: GoalRow, why: string): boolean {
  g.attempts += 1;
  if (g.attempts >= d.policy.placement.retryMax) { clockSpent(d, l, g, `${why} · retries spent`); return false; }
  g.status = 'verified'; g.clockResume = true; g.clockResumeAt ??= d.now.toISOString(); g.why = why;
  return true;
}

/** Reconcile the PR before trusting a result pinned to an older head. */
function clockPrState(d: ConductorDeps, l: Ledger, g: GoalRow, row?: PregateRow): 'same' | 'ended' | 'unread' {
  const saved = g.clockHead;
  if (!saved) return 'ended';
  let view: ReturnType<ConductorPorts['prView']> = null;
  try { view = d.ports.prView(saved.pr); } catch { /* retry until the policy timeout */ }
  if (!view) {
    g.clockWaitSince ??= d.now.toISOString();
    if (minutesSince(d.now, g.clockWaitSince) * 60 > d.policy.pregate.timeoutSec) {
      g.status = 'card'; g.why = `PR #${saved.pr} unreadable until pregate timeout; goal checks not measured`;
      if (row) { if (row.state !== 'running') row.state = 'error'; delete row.clockGoal; row.cell = null; row.why = g.why; }
      delete g.clockResume; delete g.clockHead;
      event(d, { kind: 'clock-pr-unreadable-spent', cell: g.id, pr: saved.pr });
      return 'ended';
    }
    g.why = `PR #${saved.pr} unreadable; retrying`;
    return 'unread';
  }
  delete g.clockWaitSince;
  if (view.state === 'MERGED') {
    g.status = 'done'; g.why = `#${saved.pr} merged; goal checks not measured`;
    if (row) { if (row.state !== 'running') row.state = 'merged'; delete row.clockGoal; row.cell = null; }
  } else if (view.state !== 'OPEN') {
    g.status = 'card'; g.why = `#${saved.pr} closed; goal checks not measured`;
    if (row) { if (row.state !== 'running') row.state = 'closed'; delete row.clockGoal; row.cell = null; }
  } else if (!view.isDraft || view.head !== saved.head || view.branch !== saved.branch) {
    g.status = 'card'; g.why = `#${saved.pr} changed; goal checks not measured; ordinary pregate continues`;
    if (row) { delete row.clockGoal; row.cell = null; if (row.state !== 'running') { row.state = 'queued'; row.tried = []; row.head = null; } }
    else l.pregates[String(saved.pr)] = { pr: saved.pr, cell: null, world: g.world, version: g.version,
      state: 'queued', tried: [], requeues: 0, at: d.now.toISOString() };
  } else return 'same';
  g.progressAt = d.now.toISOString(); delete g.clockHead; delete g.clockResume;
  event(d, { kind: 'clock-pr-changed', cell: g.id, pr: saved.pr, state: view.state, why: g.why });
  return 'ended';
}

function queueClockCheck(d: ConductorDeps, l: Ledger, g: GoalRow, queued: number[]): void {
  const saved = g.clockHead;
  if (!saved) return;
  const existing = l.pregates[String(saved.pr)];
  if (clockPrState(d, l, g, existing) !== 'same') return;
  if (existing) {
    const attaching = !existing.clockGoal;
    if (attaching) existing.clockGoal = { id: g.id, head: saved.head, branch: saved.branch };
    if (attaching && ['red', 'error', 'closed', 'merged'].includes(existing.state)) {
      existing.state = 'queued'; existing.tried = []; existing.requeues = 0; existing.head = null;
      existing.cell = isCellGoal(d, g) ? g.id : null; existing.world = g.world; existing.version = g.version;
      delete existing.repairCell; queued.push(saved.pr); g.clockOuterProgressAt = d.now.toISOString();
    }
    if (existing.clockGoal!.id !== g.id || existing.clockGoal!.head !== saved.head) {
      g.clockSeatSince ??= d.now.toISOString();
      if (minutesSince(d.now, g.clockSeatSince) * 60 > d.policy.pregate.timeoutSec) clockSpent(d, l, g, 'saved PR belongs to another provisional check until timeout');
      else g.why = 'saved PR already belongs to another provisional check';
    } else if (existing.state === 'handled') {
      existing.state = 'queued'; existing.tried = []; existing.head = null;
      existing.clockGoal = { id: g.id, head: saved.head, branch: saved.branch };
      delete g.clockResume; delete g.clockResumeAt; queued.push(saved.pr);
    }
    return;
  }
  l.pregates[String(saved.pr)] = { pr: saved.pr, cell: isCellGoal(d, g) ? g.id : null, world: g.world, version: g.version,
    state: 'queued', tried: [], requeues: 0, at: d.now.toISOString(), clockGoal: { id: g.id, head: saved.head, branch: saved.branch } };
  g.why = '';
  queued.push(saved.pr); g.clockOuterProgressAt = d.now.toISOString();
  event(d, { kind: 'clock-outer-check', cell: g.id, ...saved });
}

/** Register an externally launched ship-mode batch for the normal harvest path. The caller must supply
 * the actual launch environment and goal metadata; never replace existing ledger rows. */
export function registerManualShipBatch(d: ConductorDeps, input: {
  id: string; host: string; env: Readonly<Record<string, string>>;
  goals: readonly { id: string; title: string }[];
}): boolean {
  const required = Object.entries(d.policy.ship.env);
  if (!input.id || !input.host || !input.goals.length || !required.length ||
      !required.every(([key, value]) => input.env[key] === value) || d.ports.preemptible?.(input.host) !== true) return false;
  const l = readLedger(d);
  const ids = input.goals.map(g => g.id);
  if (l.batches[input.id] || ids.some(id => !id || l.goals[id]) || new Set(ids).size !== ids.length) return false;
  const at = d.now.toISOString();
  l.batches[input.id] = { id: input.id, host: input.host, goals: ids, at, state: 'placed', account: null, ship: true };
  for (const g of input.goals) l.goals[g.id] = { id: g.id, title: g.title, version: '', kind: 'implement', world: '', priority: '',
    done: '', route: 'goal', why: 'manual ship batch', status: 'placed', attempts: 0, at, triedHosts: [], batch: input.id, host: input.host };
  saveLedger(d, l);
  event(d, { kind: 'manual-ship-registered', batch: input.id, host: input.host, goals: ids });
  return true;
}

// ── checkpoint (SPOT-WORK-CHECKPOINT-TO-HQ) ─────────────────────────────────────────────────────────────────────────
export const checkpointStatePath = (d: Pick<ConductorDeps, 'dir'>): string => join(d.dir, 'checkpoints.json');
export const readCheckpointState = (d: Pick<ConductorDeps, 'dir'>): CheckpointState => {
  const s = readJson<CheckpointState | null>(checkpointStatePath(d), null);
  return s && typeof s === 'object' && s.hosts && s.goals ? s : emptyCheckpointState();
};
/** `since` = when `s` was read: rows another writer added after that stay (a pull can take half a minute). */
export function writeCheckpointState(d: Pick<ConductorDeps, 'dir'>, s: CheckpointState, since?: number): void {
  if (since !== undefined) {
    const now = readCheckpointState(d);
    for (const [id, row] of Object.entries(now.goals)) if (Date.parse(row.at) > since && !(Date.parse(s.goals[id]?.at ?? '') > Date.parse(row.at))) s.goals[id] = row;
    if (Date.parse(now.missionCopies?.rows.at(-1)?.at ?? '') > since) s.missionCopies = now.missionCopies;
  }
  writeJson(checkpointStatePath(d), s);
}

/** The placed batches of the servers that are being taken back, and which of their goals are still theirs. */
function reclaimed(d: ConductorDeps, l: Ledger, noticeHost?: string): { due: BatchRow[]; pending: (b: BatchRow) => string[] } {
  return { due: Object.values(l.batches).filter(b => (!noticeHost || b.host === noticeHost) && b.state === 'placed' && !b.gateway && !b.adopted && d.ports.drain?.(b.host)?.signal === 'interrupt'),
    pending: b => b.goals.filter(id => l.goals[id]?.batch === b.id && l.goals[id]?.status === 'placed') };
}

/** Both nodes of graphs/triggers/spot-checkpoint.yaml in one call: the notice of one server does not wait for the next minute. */
export function nodeCheckpoint(d: ConductorDeps, noticeHost?: string, lockHeld = false): Out {
  const pulled = nodePull(d, noticeHost);
  nodeResumeElsewhere(d, noticeHost, lockHeld);
  return pulled;
}

/** The minute pull: every due server's copies of the work running there. */
export function nodePull(d: ConductorDeps, noticeHost?: string): Out {
  if (!d.checkpoint || !d.ports.fetchCheckpoints) return { outcome: 'none', why: 'no checkpoint policy or port in this world' };
  const l = readLedger(d);
  const s = readCheckpointState(d), readAt = +d.now;
  // An incoming notice bypasses the periodic pull clock only for its host.
  if (noticeHost && s.hosts[noticeHost]) s.hosts[noticeHost]!.pulledAt = new Date(0).toISOString();   // its row of failures stays counted
  const scope = noticeHost ? { ...l, batches: Object.fromEntries(Object.entries(l.batches).filter(([, b]) => b.host === noticeHost)) } : l;
  for (const b of Object.values(scope.batches)) {
    if (b.state !== 'placed' || b.executionPath !== 'mission' || b.adopted || !d.ports.goingAway?.(b.host)) continue;
    for (const id of b.goals) {
      const saved = s.goals[id];
      if (saved?.host === b.host && saved.step?.startsWith('interruption-notice') && (!noticeHost || bodyStopped(saved.reason)) && Date.parse(saved.at) >= Date.parse(b.at)) continue;
      const stopped = !!noticeHost && !b.unread && d.ports.cancelMission?.(b.host, b.id, b.missionId) === true;   // the copy after the end is the one that may move
      if (!d.ports.parkMission?.(b.host, b.id, id, stopped)) event(d, { kind: 'park-failed', host: b.host, cell: id });
    }
  }
  const savesMission = (h: string): boolean => !!d.ports.saveMissions && d.ports.preemptible?.(h) === true;
  const r = checkpointPass({ ledger: scope, state: s, policy: d.checkpoint.hq, now: d.now,
    ports: { fetchCheckpoints: d.ports.fetchCheckpoints, goingAway: h => d.ports.goingAway?.(h) === true, savesMission, saveMissions: d.ports.saveMissions, clock: d.ports.clock } });
  const pruned = pruneCheckpoints(s, l);

  for (const e of r.events) event(d, e);
  const off = r.events.find(e => e.kind === 'mission-copy-off');
  if (off) d.ports.mail(`mission-copy-off:${d.now.toISOString().slice(0, 13)}`, d.policy.cards.from, 'GUARDIAN',
    `[FLEET-CONDUCTOR] HQ stopped copying the work of missions: ${String(off.why)}. Repair that, then raise spot-checkpoint.yaml#hq.mission_copy.restart by one.`);
  for (const x of stuckPulls(l, s, d.checkpoint.hq, d.now)) {
    const row = s.hosts[x.host]!;
    if (d.ports.drain?.(x.host)?.signal === 'interrupt') { delete row.stuck; continue; }   // the cloud takes it back: its goals move below
    row.stuck = true;
    if (x.told) continue;
    event(d, { kind: 'checkpoint-pull-stuck', host: x.host, failed: x.failed, since: x.since, detail: x.why });
    if (d.ports.mail(`checkpoint-pull-stuck:${x.host}:${x.since}`, d.policy.cards.from, 'GUARDIAN',
      `[FLEET-CONDUCTOR] HQ could not read the saved work of ${x.host} ${x.failed} times in a row since ${x.since}: ${x.why}. If the server is taken back now, the work after the last copy is lost. New work still goes there. The line in \`eln fleet runs\` leaves by itself when a read works.`)) row.told = true;
  }
  // The minute pull can beat the regular harvest. Fence both with the conductor lock.
  const { due, pending } = reclaimed(d, l, noticeHost);
  const lost = due.flatMap(b => Date.parse(d.ports.drain!(b.host)!.time) > +d.now ? [] :
    pending(b).filter(id => s.goals[id]?.host !== b.host || Date.parse(s.goals[id]!.at) < Date.parse(b.at)));
  s.safety = { ...spotSafety(s.goals, l.goals, d.ports.drain), lost_work: lost.length, missing: lost };
  writeCheckpointState(d, s, readAt);
  return { outcome: r.pulled.length || r.failed.length ? 'ok' : 'none', pulled: r.pulled, failed: r.failed, deferred: r.deferred,
    checkpoints: r.events.filter(e => e.kind !== 'checkpoint-pull-failed').length, pruned };
}

function isTriageOnlyBatch(b: { goals: readonly string[] }, goals: Readonly<Record<string, GoalRow | undefined>>): boolean {
  return b.goals.length > 0 && b.goals.every(id => !!goals[id]?.triage);
}

/** Mark claimed goals for retry, closing their former batch only when no goal remains there. */
export function markInterrupted(d: ConductorDeps, current: Ledger, b: BatchRow, waiting: readonly string[], go: readonly string[], notice: { at: number; time: string }, saved: CheckpointState): string[] {
  const row = current.batches[b.id], moved: string[] = [];
  if (!row) return moved;
  event(d, { kind: 'park-handoff', batch: b.id, host: b.host, outcome: 'infra-retry',
    goals: go.map(id => ({ id, head: saved.goals[id]?.head, branch: saved.goals[id]?.branch })) });
  if (go.length === waiting.length) {
    row.finishedAt = d.now.toISOString(); row.state = 'lost'; row.lostAt = d.now.toISOString(); delete row.launching; removeLaunchFiles(d, row.id);
    row.outcomes = harvestOutcomes(row, current.goals, [], d.policy, d.now, 'host lost before envelope collection');
    event(d, { kind: 'batch-harvested', batch: row.id, host: row.host, envelopes: 0, outcomes: row.outcomes,
      ...(isTriageOnlyBatch(row, current.goals) ? { triageOnly: true } : { goals: row.goals.length, usablePrs: 0, interrupted: true }) });
  }
  for (const id of go) {
    const g = current.goals[id];
    if (g?.batch !== b.id || g.status !== 'placed') continue;
    g.cls = 'infra'; g.status = 'verified'; g.why = 'infra_interrupted';
    g.takenBack = { host: b.host, at: new Date(Math.min(notice.at, Date.parse(notice.time))).toISOString() };
    g.triedHosts = [...new Set([...g.triedHosts, b.host])];
    moved.push(id);
  }
  return moved;
}

/** RECLAIMED-BODY-GOES-ON · a body whose server was taken back is closed, and its goals go on elsewhere from the copy HQ has. The conductor lock
 *  makes it one of two seats at a time; a server that still answers keeps its goal. */
export function nodeResumeElsewhere(d: ConductorDeps, noticeHost?: string, lockHeld = false): Out {
  if (!d.checkpoint || !d.ports.fetchCheckpoints) return { outcome: 'none', why: 'no checkpoint policy or port in this world' };
  const l = readLedger(d), s = readCheckpointState(d), moved: string[] = [];
  const { due, pending } = reclaimed(d, l, noticeHost);
  if (!due.length && !Object.values(l.goals).some(g => g.status === 'verified' && g.why === 'infra_interrupted')) return { outcome: 'none', moved };
  if (!lockHeld) { const lock = takeLock(d); if (!lock.ok) return { outcome: 'none', moved, why: `the ledger is held by ${lock.holder}` }; }
  try {
    const current = readLedger(d);
    for (const b of due) {
      const row = current.batches[b.id];
      if (row?.state !== 'placed' || row.host !== b.host || row.unread) continue;   // unread = it is done, and its result waits for GitHub
      const notice = d.ports.drain!(b.host)!;
      const ended = d.ports.machineEnded?.(b.host, b.at) === true; // the cloud's own word that the machine is off
      const beforeDeadline = !ended && !notice.voluntary && Date.parse(notice.time) > +d.now;
      // SPOT-RECLAIM-SIGNAL-MOVES-WORK-NOW: before its time is over only a goal whose last copy says that its body stopped may start elsewhere,
      // or one of a batch that has ended itself. Any other body may still work.
      const waiting = pending(b), told = waiting.filter(id => { const c = s.goals[id]; return c?.host === b.host && Date.parse(c.at) >= Date.parse(b.at) && bodyStopped(c.reason); });
      const all = waiting.length > 0 && told.length === waiting.length;
      const wrote = b.executionPath !== 'mission' && !ended && !all && !notice.voluntary && (!beforeDeadline || (!!noticeHost && !!s.hosts[b.host]?.ok && Date.parse(s.hosts[b.host]!.pulledAt) >= notice.at))   // early: every copy it left is here
        && typeof d.ports.readBatch(b.host, b.id, b.gateway) === 'string';
      const quiet = wrote && d.ports.quietBatch ? d.ports.quietBatch(b.host) : undefined;   // the batch has its result; a tool of its bodies may still work
      const over = beforeDeadline && quiet === true;
      let go = beforeDeadline && !over ? told : waiting;
      if (beforeDeadline && !go.length) continue;
      if (!go.every(id => s.goals[id]?.host === b.host && Date.parse(s.goals[id]!.at) >= Date.parse(b.at))) {
        event(d, { kind: 'park-missing', batch: b.id, host: b.host });
        if (notice.voluntary) continue;
      }
      if (b.executionPath === 'mission' && !ended && !(all || (beforeDeadline && go === told)) && !d.ports.cancelMission?.(b.host, b.id, b.missionId)) {   // no id yet = launched, its receipt is still on the way
        // Its body is not stopped and the cloud has not said the machine is off. Only a server that answers nothing at all, past the time the
        // cloud gave it, is gone; with any other word, or none, a second body could work beside the first one.
        const said = beforeDeadline || notice.voluntary ? null : d.ports.readMission?.(b.host, b.id, b.missionId);
        const silent = !!said && 'unreachable' in said && !said.answered;
        if (!silent && !beforeDeadline && !notice.voluntary) event(d, { kind: 'old-body-unconfirmed', batch: b.id, host: b.host, goals: b.goals, why: `${b.host} was not confirmed gone after its notice` });
        if (!silent) continue;
      }
      // A batch that still runs on a server that answers keeps its goals too: no second body beside it.
      if (b.executionPath !== 'mission' && !ended && !all && !beforeDeadline && !notice.voluntary && (quiet === false || d.ports.readBatch(b.host, b.id, b.gateway) === null)) {
        event(d, { kind: 'old-body-unconfirmed', batch: b.id, host: b.host, goals: b.goals, why: `${b.host} still runs it after its notice` });
        if (!told.length) continue;
        go = told;   // the others wait
      }
      // A silent SSH connection is not proof that an unconfirmed workspace stopped. The cloud's own end, or a successful
      // fresh quiet check, is needed before a second body can take that checkpoint. Other confirmed-stopped goals may still move.
      if (!ended && quiet !== true) {
        const held = go.filter(id => s.goals[id]?.host === b.host && s.goals[id]?.reason === QUIESCENCE_UNCONFIRMED);
        if (held.length) event(d, { kind: 'old-body-unconfirmed', batch: b.id, host: b.host, goals: held, why: 'workspace quiescence unconfirmed and host loss not verified' });
        go = go.filter(id => !held.includes(id));
      }
      go = go.filter(id => (!d.only || d.only.has(id)) && claimGoal(d, id, b.id, b.host));   // one run gives it its next body
      if (!go.length) continue;
      moved.push(...markInterrupted(d, current, b, waiting, go, notice, s));
    }
    saveLedger(d, current);
    if (!d.ledgerFile) for (const b of due) for (const id of b.goals) releaseGoal(d, id, b.id);   // the ledger says it now
    // The checkpoint tick has a different run ID from the original execution plan.
    // A host-scoped interruption notice stays narrow; the next full tick resumes and places.
    if (!noticeHost) {
      if (d.ports.launchMission && Object.values(current.goals).some(g => g.status === 'verified' &&
          g.why === 'infra_interrupted' && current.batches[g.batch ?? '']?.executionPath === 'mission')) nodeExecution(d);
      nodePlace(d);
    }
  } finally { if (!lockHeld) releaseLock(d); }
  return { outcome: 'ok', moved };
}

/** A host-fault goal whose lost ship batch has not had a pull since it was lost, still inside hq.resume_wait_min. */
function awaitsCheckpoint(d: ConductorDeps, l: Ledger, g: GoalRow): boolean {
  if (!d.checkpoint || g.cls !== 'infra' || g.why === 'infra_interrupted') return false;
  if (g.unsaved) {
    const { host, at, why } = g.unsaved, inTime = minutesSince(d.now, at) < d.checkpoint.hq.resumeWaitMin;
    if (saveUnfinished(d, { ...g, host }, why) === 'unread') {
      event(d, { kind: inTime ? 'resume-wait' : 'checkpoint-given-up', cell: g.id, host, lostAt: at });
      if (inTime) return true;
    }
    delete g.unsaved; return false;
  }
  const b = l.batches[g.batch ?? ''];
  if (!b || b.state !== 'lost' || !keepsCheckpoint(b) || !b.lostAt || minutesSince(d.now, b.lostAt) >= d.checkpoint.hq.resumeWaitMin) return false;
  const pulled = readCheckpointState(d).hosts[b.host]?.pulledAt;
  const wait = !pulled || Date.parse(pulled) < Date.parse(b.lostAt);
  if (wait) event(d, { kind: 'resume-wait', cell: g.id, host: b.host, lostAt: b.lostAt });
  return wait;
}

/** The unfinished files of a body that is replaced by a heavier one: HQ takes them from its host now, before that host cleans up.
 *  null = the host answered and holds none · 'unread' = the host did not hand them over, so there may be some. */
function saveUnfinished(d: ConductorDeps, g: GoalRow, why?: string): CheckpointRow | 'unread' | null {
  if (!d.checkpoint || !d.ports.fetchCheckpoints || !g.host) return null;
  const r = d.ports.fetchCheckpoints(g.host);
  if (!r.ok) { event(d, { kind: 'checkpoint-pull-failed', host: g.host, cell: g.id, detail: r.detail.slice(0, 200) }); return 'unread'; }
  const ref = r.refs.find(x => x.goal === g.id);
  if (!ref) { // the body wrote its copies itself and is gone: none can still come, so nobody waits for one
    if (why) event(d, { kind: 'checkpoint-none', host: g.host, cell: g.id, why });
    return null;
  }
  const s = readCheckpointState(d), row = checkpointRow(d.checkpoint.hq, g.host, why ? { ...ref, reason: why } : ref, d.now);
  s.goals[g.id] = row; writeJson(checkpointStatePath(d), s);
  event(d, { kind: 'checkpoint', host: g.host, cell: g.id, head: ref.head, reason: row.reason });
  return row;
}

/** The last files of a body that ended before its work was done. */
const saveCut = (d: ConductorDeps, g: GoalRow, b: BatchRow | undefined, why: string): CheckpointRow | 'unread' | null =>
  b && (b.executionPath === 'mission' || keepsCheckpoint(b)) ? saveUnfinished(d, g, why) : null;

/** A body ended by its server's fault: take its last files now, or leave the ask on the goal for placement (awaitsCheckpoint). */
function saveFromFailed(d: ConductorDeps, g: GoalRow, b: BatchRow | undefined, infra: string): void {
  const why = `server failed: ${infra}`.replace(/\s+/g, ' ').slice(0, 200);
  delete g.unsaved;
  if (saveCut(d, g, b, why) === 'unread') g.unsaved = { host: g.host!, at: d.now.toISOString(), why };
}

const payerOf = (agent: string): string | null => Object.values(loadBrainDoorPolicy().policy?.providers ?? {}).find(p => p.mission === agent)?.usage ?? null;

/** CUT-BODY-GOES-ON: a body cut off by a limit or by its death left work behind → the next body starts from it, with another brain · past
 *  autopsy.takeover_max a repair item with every cut. null = not cut, or nothing was saved: the class decides as before. */
function goOn(d: ConductorDeps, l: Ledger, g: GoalRow): string | null {
  const max = d.policy.autopsy.takeoverMax, cut = cutOf(g.summary ?? ''), batch = l.batches[g.batch ?? ''];
  if (endsUnfinished(d, g, batch, g.summary ?? '')) return g.why;
  const saved = cut && (batch?.executionPath !== 'mission' || cut === 'gave up') ? saveCut(d, g, batch, cut) : null;
  // A mission with work left must never be placed again unchanged. Until its remaining-work goal can
  // be registered from a saved checkpoint, leave one actionable card rather than retrying from main.
  if (cut === 'gave up' && batch?.executionPath === 'mission') {
    // A child harness is not the same mission again: it has another brain and reads all the last body said. A repair, a triage and a goal
    // bound to one mission brain never go to a child harness, so those keep the card.
    if (max !== undefined && (g.cuts?.length ?? 0) < max && !g.missionAgent && !g.triage && !isRepairKind(g.kind, d.policy) && !repairPrOf(g.id, d.policy)) {
      const from = saved && saved !== 'unread' ? saved : null, brain = recordFailedGoalBrain(g, batch, 'tool-budget', d.policy, payerOf);
      g.cuts = [...(g.cuts ?? []), { cut, host: batch.host, head: from?.head ?? 'not saved', brain }];
      if (from) g.goesOn = true;
      g.childNext = true; g.promotion = promotionOf(g, g.isolationLevel ?? 'L2b', 'L3'); g.isolationLevel = 'L3';
      g.status = 'verified'; g.progressAt = d.now.toISOString();
      g.why = `${cut}: a child harness goes on ${from ? `from ${from.head.slice(0, 12)}` : 'with what the mission said; its files were not saved'}`;
      event(d, { kind: 'cut-body-goes-on', cell: g.id, cut, host: batch.host, head: from?.head ?? null, brain, body: 'child-harness', times: g.cuts.length, status: g.status });
      return `${cut}→${g.status}`;
    }
    const where = saved && saved !== 'unread' ? `work saved at ${saved.ref} (${saved.head})` : 'work was not saved at HQ';
    const rest = restLines(bodyEnd(d, g.id) ?? g.summary ?? '');
    g.status = 'card'; g.progressAt = d.now.toISOString();
    g.why = `${cut}: ${where}${rest ? ` · ${rest}` : ' · remaining work was not named'}`;
    event(d, { kind: 'mission-work-left', cell: g.id, saved: saved && saved !== 'unread' ? saved.ref : null, rest });
    return `${cut}→card`;
  }
  if (!cut || !saved || saved === 'unread' || max === undefined) return null;
  // the class can be anything here: a cut always marks the brain that ran
  const brain = recordFailedGoalBrain(g, batch, 'tool-budget', d.policy, payerOf);
  const test = redTestOf(g.summary ?? ''), stuck = test !== null && !!g.cuts?.some(c => c.test === test);   // two brains, the same test: a third one is no other method
  const cuts = g.cuts = [...(g.cuts ?? []), { cut, host: saved.host, head: saved.head, brain, ...(test === null ? {} : { test }) }];
  g.progressAt = d.now.toISOString();
  if (cuts.length <= max && !stuck) {
    g.goesOn = true; g.status = 'verified'; g.why = `${cut}: the next body goes on from ${saved.head.slice(0, 12)}`;
    // WORK-LEFT-OTHER-BODY: a subagent that gave up is followed by a child harness that reads why; a child harness by another brain.
    delete g.childNext;
    if (cut === 'gave up' && batch?.executionPath === 'subagent') { g.childNext = true; g.promotion = promotionOf(g, g.isolationLevel ?? 'L2b', 'L3'); g.isolationLevel = 'L3'; }
  } else {
    g.status = 'card'; g.why = `cut ${cuts.length} times, needs a repair: ${cuts.map(c => `${c.cut} (${c.brain ?? 'brain unknown'} on ${c.host}, saved ${c.head.slice(0, 12)}${c.test ? `, red again: ${c.test}` : ''})`).join(' · ')} · last work ${saved.ref}`;
    const { recordFailure } = require('../failure-inbox/index.js') as typeof import('../failure-inbox/index.js');
    recordFailure(`${g.id} ${g.why}`, { by: 'fleet-conductor', ref: g.id }, dirname(dirname(d.dir)), +d.now);
  }
  event(d, { kind: 'cut-body-goes-on', cell: g.id, cut, host: saved.host, head: saved.head, brain, ...(g.childNext ? { body: 'child-harness' } : {}), times: cuts.length, status: g.status });
  return `${cut}→${g.status}`;
}

/** CHILD-GETS-THE-WHOLE-CONTEXT: how the last body of a goal ended, whole, for the body that tries next. The ledger keeps only its last
 *  600 characters, and the next body never saw even those. `null` = it delivered, so there is nothing to tell. */
const bodyEndPath = (d: Pick<ConductorDeps, 'dir'>, cell: string) => join(d.dir, 'body-ends', `${cell.replace(/[^\w.-]/g, '_')}.txt`);
function keepBodyEnd(d: ConductorDeps, cell: string, text: string | null): void {
  const path = bodyEndPath(d, cell);
  if (text === null) return rmSync(path, { force: true });
  mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text);
}
const bodyEnd = (d: ConductorDeps, cell: string): string | null => existsSync(bodyEndPath(d, cell)) ? readFileSync(bodyEndPath(d, cell), 'utf8') : null;

/** goal id → the resumed goal text for the goals of one placement on `host` (a seed that fails is named and skipped). */
function resumeTexts(d: ConductorDeps, goals: readonly GoalRow[], host: string): Record<string, string> | null {
  const out: Record<string, string> = {};
  for (const g of goals) {
    if (g.personWait?.saved && g.resumedFrom) out[g.id] = g.goal ?? '';
  }
  if (!d.checkpoint) return out;
  const s = readCheckpointState(d);
  for (const g of goals) {
    if (g.cls === 'infra' && !g.promotion && !g.goesOn && s.goals[g.id]?.host === host) return null;
    const ck = resumeFor(s, g, host);
    if (!ck) continue;
    // A saved child must never restart from main because its transfer door is unavailable.
    // Keep it queued: the next placement tick can retry the same checkpoint and goal identity.
    let seeded: ReturnType<NonNullable<ConductorPorts['seedResume']>>;
    try {
      seeded = d.ports.seedResume?.(host, ck) ?? { ok: false, detail: 'checkpoint transfer unavailable' };
    } catch (error) {
      seeded = { ok: false, detail: `checkpoint transfer threw: ${String(error)}` };
    }
    if (!seeded.ok && seeded.broken) {
      // The saved work is unreadable, so waiting cannot help: the goal starts over instead of being held forever, and says so.
      delete s.goals[g.id]; writeJson(checkpointStatePath(d), s);
      event(d, { kind: 'resume-abandoned', cell: g.id, host, from: ck.host, head: ck.head, detail: seeded.detail.slice(0, 200) });
      continue;
    }
    if (!seeded.ok) { event(d, { kind: 'resume-seed-failed', cell: g.id, host, from: ck.host, head: ck.head, detail: seeded.detail.slice(0, 200) }); return null; }
    out[g.id] = resumeGoalText(d.checkpoint.hq, ck, g.goal ?? '');
    g.resumedFrom = { branch: ck.branch, host: ck.host, head: ck.head, ref: seeded.ref, at: d.now.toISOString() };
    event(d, { kind: 'resume-seeded', cell: g.id, host, from: ck.host, head: ck.head, ref: seeded.ref, reason: ck.reason });
  }
  return out;
}

// ── ship (SPOT-SHIP-VIA-HQ) ─────────────────────────────────────────────────────────────────────────────────────────
/** An explicit ship receipt from a subagent, gateway or preemptible capsule uses the common HQ publication door. */
function markShip(d: ConductorDeps, g: GoalRow, host: string, gateway?: boolean, body?: string): boolean {
  if (body !== 'subagent' && !gateway && d.ports.preemptible?.(host) !== true && !d.ports.gateway?.(host)) return false;
  const branch = shipBranchOf(g.summary ?? '', d.policy);
  if (!branch) return false;
  g.status = 'ship'; g.ship = { host, branch, tries: 0 };
  return true;
}

/** `shipToHq` found the branch without one commit of its own. */

export interface ShipTicketJob {
  readonly goalId: string;
  readonly host: string;
  readonly branch: string;
  readonly clockHead?: string;
  readonly repo?: string;
  readonly securityCommit?: string;
  readonly expectedHead?: string;
  readonly ticket: ShipTicket;
  readonly firstLine: string;
  readonly title: string;
  readonly done: string;
  readonly version: string;
  readonly priority: string;
  readonly summary: string;
  readonly rest?: string;
  readonly repairKey?: string;
  readonly repairLines: readonly string[];
  readonly mission: ShipRow['mission'] | null;
  readonly gateway: boolean;
  readonly batchId?: string;
  readonly repair?: GatewayRepair;
  readonly pinTip?: string;
  readonly invalid: boolean;
  readonly untyped?: ShipRow['untyped'];
  /** ASKED-GOAL-TERMS: the asker wants the commit, not a pull request */ readonly branchOnly?: true;
  /** The board cells an asked goal is about */ readonly measures?: readonly string[];
  /** Its text asks for scenes and leaves the product as it is */ readonly scenesAsked?: true;
}

let shipTicketSeq = 0;
const shipPidAlive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; }
  catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
};
export function isShipTicketLive(ticket: ShipTicket | undefined, nowMs: number, staleSec: number): boolean {
  if (!ticket || typeof ticket.pid !== 'number' || !shipPidAlive(ticket.pid)) return false;
  const atMs = Date.parse(ticket.at);
  return Number.isFinite(atMs) && nowMs - atMs < staleSec * 1000;
}
const shipNowMs = (d: ConductorDeps): number => d.ports.clock ? d.ports.clock() : d.now.getTime();

export interface ShipPick { readonly limit?: number; readonly noticeHost?: string; /** a ship that failed or was held waits this long before the next try */ readonly retryWaitSec?: number }
export const shipDue = (s: ShipRow, nowMs: number, staleSec: number, retryWaitSec = 0): boolean =>
  !isShipTicketLive(s.ticket, nowMs, staleSec) && !(s.why && s.at && nowMs - Date.parse(s.at) < retryWaitSec * 1000);

/** Turn 1: claim ship tickets for goals still waiting in status `ship` with no live ticket. */
export function takeShipTicketsFromLedger(d: ConductorDeps, l: Ledger, opts: ShipPick = {}): ShipTicketJob[] {
  const nowMs = shipNowMs(d), nowIso = new Date(nowMs).toISOString();
  const out: ShipTicketJob[] = [];
  for (const g of Object.values(l.goals).filter(x => (x.status === 'ship' || x.status === 'outer-check' && x.clockLocal) && x.ship)) {
    if (opts.limit !== undefined && out.length >= opts.limit) break;
    const s = g.ship!;
    if (opts.noticeHost && s.host !== opts.noticeHost) continue;
    if (!shipDue(s, nowMs, d.policy.ship.ticketStaleSec, opts.retryWaitSec)) continue;
    const ticket: ShipTicket = { id: `${d.runId}:${process.pid}:${++shipTicketSeq}:${nowMs}`, run: d.runId, pid: process.pid, at: nowIso };
    s.ticket = ticket;
    const firstLine = (g.goal ?? g.title ?? '').trim().split('\n')[0]!.slice(0, 90);
    const mission = s.mission && d.missionHarvest ? s.mission : null;
    const repairLines = g.kind === 'main-red' && /^MAIN-RED-[A-F0-9]{12}$/i.test(g.id) ? ['op-waiver:main-red'] : [];
    const batch = l.batches[g.batch ?? ''];
    const repair = s.untyped ? s.untyped.repair : batch?.gatewayRepair;
    const pin = s.untyped ? { from: repair?.head, tip: s.untyped.head } : repairPin(g.summary ?? '', !!batch?.gateway);
    const pr = repairPrOf(g.id, d.policy);
    const invalid = Boolean((batch?.gateway || repair) && (pr || repair) && (!repair || repair.pr !== pr ||
      repair.head !== batch.repairHeads?.[g.id] || pin?.from !== (repair.start ?? repair.head) || mission || g.repairKey));
    out.push({
      goalId: g.id, host: s.host, branch: s.branch, ...(g.clockLocal ? { clockHead: g.clockLocal.head } : {}), ...(s.repo ? { repo: s.repo } : {}), ...(s.securityCommit ? { securityCommit: s.securityCommit } : {}), ...(s.expectedHead ? { expectedHead: s.expectedHead } : {}), ticket,
      firstLine, title: g.title, done: g.done, version: g.version, priority: g.priority, summary: g.summary ?? '', ...(g.rest ? { rest: g.rest } : {}),
      ...(g.repairKey ? { repairKey: g.repairKey } : {}), repairLines, mission,
      gateway: !!batch?.gateway, ...(batch?.id ? { batchId: batch.id } : {}), ...(repair ? { repair } : {}), ...(pin?.tip ? { pinTip: pin.tip } : {}), invalid, ...(s.untyped ? { untyped: s.untyped } : {}), ...(g.terms?.commitOnly ? { branchOnly: true as const } : {}),
      ...(g.terms?.measures?.cells.length ? { measures: g.terms.measures.cells, ...(asksForScenes(g.goal ?? '') ? { scenesAsked: true as const } : {}) } : {}),
    });
  }
  return out;
}

export async function takeShipTickets(d: ConductorDeps, opts: ShipPick = {}): Promise<ShipTicketJob[]> {
  const r = await withTurn(d, d.policy.lock.turnWaitSec * 1000, () => {
    const td = atTurn(d);
    const holder = conductorLockHolder(td);
    if (holder && !holder.turns) return [];
    const l = readLedger(td);
    const jobs = takeShipTicketsFromLedger(td, l, opts);
    if (jobs.length) saveLedger(td, l);
    return jobs;
  });
  return r.ok ? r.value : [];
}

/** Name a parent's product only on positive, readable evidence from main. */
function landedParentLine(d: ConductorDeps, id: string): string[] {
  const match = /^(.+)-REST-[A-Z0-9][A-Z0-9-]*$/u.exec(id);
  if (!match || !d.ports.mergedOnMain || !d.ports.mergedFiles) return [];
  try {
    const parent = match[1]!;
    const pr = readLedger(d).goals[parent]?.pr;
    if (typeof pr !== 'number' || !Number.isSafeInteger(pr) || pr < 1 || d.ports.mergedOnMain(pr) !== true) return [];
    const files = d.ports.mergedFiles(pr);
    if (!Array.isArray(files) || !files.length || files.some(f => typeof f !== 'string' || !f.trim() || /[\r\n\\]/u.test(f) || f.startsWith('/') || f.split('/').some(part => !part || part === '.' || part === '..'))) return [];
    const proof = /(?:^|\/)(?:tests?|__tests__|docs?|documentation|scenes?|fixtures?|examples?)(?:\/|$)|^src\/ux-sim\/|^scripts\/ratchets\/|(?:^|\/)(?:test_[^/]+|[^/]+[._-](?:test|tests|spec|e2e|scene))\.[^/]+$|\.(?:md|mdx|rst|txt|adoc|asciidoc|pdf)$/iu;
    return files.some(f => !proof.test(f)) ? ['', `Changes: tests only — the product change of ${parent} is on main since #${pr}.`] : [];
  } catch { return []; }
}

/** Copy the old landing hold before closing its PR; unreadable holds fail closed. */
export function carryRepairHolds(stateRoot: string, from: number, to: number): boolean {
  const { readHolds, holdsUnreadable, setHold } = require('../../land-graph/land-graph.js') as typeof import('../../land-graph/land-graph.js');
  try {
    const holds = readHolds(stateRoot);
    if (holdsUnreadable(holds)) return false;
    const old = holds[String(from)], current = holds[String(to)];
    if (!old) return true;
    if (current && (current.reason !== old.reason || current.by !== old.by || JSON.stringify(current.conditions ?? []) !== JSON.stringify(old.conditions ?? []))) return false;
    if (!current) setHold(stateRoot, to, old.reason, old.by, old.at && Number.isFinite(Date.parse(old.at)) ? new Date(old.at) : new Date(), old.conditions);
    const after = readHolds(stateRoot);
    if (holdsUnreadable(after)) return false;
    const latest = after[String(from)], copy = after[String(to)];
    return !!latest && !!copy && latest.reason === old.reason && latest.by === old.by && JSON.stringify(latest.conditions ?? []) === JSON.stringify(old.conditions ?? []) &&
      copy.reason === old.reason && copy.by === old.by && JSON.stringify(copy.conditions ?? []) === JSON.stringify(old.conditions ?? []);
  } catch { return false; }
}

/** No turn: build shipToHq input from the ticket snapshot (stillAuthorized runs right before push). */
export function buildShipInput(d: ConductorDeps, job: ShipTicketJob):
  { ok: true; input: Parameters<NonNullable<ConductorPorts['shipToHq']>>[0] } | { ok: false; detail: string } {
  if (job.invalid) return { ok: false, detail: 'Unverified gateway repair target' };
  if (!d.ports.shipToHq) return { ok: false, detail: 'no ship port in this world' };
  if (!job.branchOnly && !job.repair && (typeof job.title !== 'string' || !job.title.trim() || job.title.trim().toLowerCase() === 'none')) return { ok: false, detail: 'Goal heading is missing' };
  if (job.mission) {
    const m = job.mission;
    return {
      ok: true,
      input: {
        host: job.host, branch: job.branch, goalId: job.goalId, repairKey: job.repairKey, repo: job.repo, missionCheck: true, draft: !!m.stackedOn,
        title: job.title,
        body: [...job.repairLines, ...(m.summaryNotices ?? (m.summaryFirstLine?.includes('질문 미응답') ? [m.summaryFirstLine] : [])), `칸: ${job.goalId}`, ...(m.goal && m.goal !== job.goalId ? [`골: ${m.goal}`] : []), '',
          `Harvested by the HQ fleet conductor (MISSION-AUTO-HARVEST): the ${m.seat} supervisor mission on ${job.host} ended with commits on \`${job.branch}\`${m.head ? ` (head ${m.head.slice(0, 12)})` : ''} that are not in main — HQ pushed it and opened this PR.`,
          ...(m.stackedOn ? ['', `Stacked on #${m.stackedOn} — stays a draft until the parent lands.`] : []),
          '', `Cell (${job.version} · ${job.priority}): ${job.title.slice(0, 300)}`,
          ...(m.summaryFirstLine && !job.summary.slice(-300).includes(m.summaryFirstLine) ? ['', `Mission first line: ${m.summaryFirstLine}`] : []),
          '', `Mission end: ${job.summary.slice(-300)}`, ...landedParentLine(d, job.goalId), ...(job.rest ? ['', `part — not all conditions are proven`, job.rest] : []), '', 'No shadow mode.', '', '지도 갱신 메모: none'].join('\n'),
      },
    };
  }
  return {
    ok: true,
    input: {
      host: job.host, branch: job.branch, goalId: job.goalId, repairKey: job.repairKey, ...(job.expectedHead ? { expectedHead: job.expectedHead } : {}), ...(job.clockHead ? { expectedHead: job.clockHead, draft: true } : {}), ...(job.repo ? { repo: job.repo } : {}), ...(job.securityCommit ? { securityCommit: job.securityCommit, expectedHead: job.securityCommit } : {}),
      ...(job.gateway && job.batchId ? { gatewayBatch: job.batchId } : {}),
      ...(job.repair ? { expectedHead: job.pinTip, repair: { ...job.repair, stillOpen: () => stillAuthorized(d, job.repair!),
        ...(job.repair.proposal ? {
          refuses: (files: readonly string[]) => keptFile(files) ?? idleKept(files),
          carryHolds: (pr: number) => carryRepairHolds(dirname(dirname(d.dir)), job.repair!.pr, pr),
          closeOriginal: (pr: number) => !!d.ports.prComment?.(job.repair!.pr, `Continued in #${pr}.`) && stillAuthorized(d, job.repair!) && !!d.ports.closeProposal?.(job.repair!.pr),
          reopenOriginal: () => !!d.ports.reopenProposal?.(job.repair!.pr),
        } : job.repair.idle ? { refuses: (files: readonly string[]) => keptFile(files) ?? idleKept(files), pushed: (head: string, did: string) => tellOwner(d, job.repair!, head, did, row => event(d, row)) } : job.gateway || job.untyped ? {} : { refuses: keptFile }) } } : {}),
      ...(job.untyped ? { from: `capsule-left/${job.untyped.head}`, expectedHead: job.untyped.head } : {}), ...(job.branchOnly ? { branchOnly: true } : {}), ...(job.scenesAsked ? { scenesAsked: true } : {}),
      title: job.title,
      body: [...job.repairLines, `Shipped by the HQ fleet conductor (SPOT-SHIP-VIA-HQ): capsule goal \`${job.goalId}\` (${job.version} · ${job.priority}) handed publication to HQ — HQ fetched its branch \`${job.branch}\` and opened this draft.`,
        '', job.measures ? `칸: ${job.measures.join(', ')}` : `Cell: ${job.title.slice(0, 300)}`, '', `Done-when: ${job.done.slice(0, 600)}`, '', `Capsule end: ${job.summary.slice(-300)}`, ...landedParentLine(d, job.goalId),
        ...(job.rest ? ['', `part — not all conditions are proven`, job.rest] : []), '', 'DRAFT — the landing train still needs its pregate.', '', '지도 갱신 메모: none'].join('\n'),
    },
  };
}

export async function sendShip(d: ConductorDeps, job: ShipTicketJob): Promise<ShipToHqResult> {
  return d.ports.shipAside && !job.invalid ? d.ports.shipAside(job) : sendShipHere(d, job);
}
export async function sendShipHere(d: ConductorDeps, job: ShipTicketJob): Promise<ShipToHqResult> {
  const built = buildShipInput(d, job);
  if (!built.ok) return built;
  return await d.ports.shipToHq!(built.input);
}

/** Turn 2: apply the ship result to the ledger if the goal still holds the same ticket, host and branch. */
/** A pull request of the fleet that conflicts with main as it opens gets its repair goal in the same write. On 12-23 two of them waited 20 minutes
 *  for a gate, whose answer was read a round later and went to a board that takes no new cells before a release (49 repairs stood there). */
function repairOwnConflict(d: ConductorDeps, l: Ledger, row: PregateRow, head: string, files: readonly string[]): void {
  const id = `${loadRepairCellPolicy().cell.idPrefix}${row.pr}`;
  if (l.goals[id]) return;   // the gate reads this head as it does today
  const more = files.length > 5 ? ` and ${files.length - 5} more` : '', said = `it conflicts with main in ${files.slice(0, 5).join(', ')}${more}`;
  addOwnRepair(d, l, id, row, head, said, `PR #${row.pr} merges origin/main with both sides kept, and its pregate is green on the new head`);
  row.state = 'red'; row.head = head; row.why = said; row.repairCell = id;
  event(d, { kind: 'pregate-red-repair', pr: row.pr, head, cell: id, version: row.version, own: true, conflicts: files.slice(0, 20) });
}

function addOwnRepair(d: ConductorDeps, l: Ledger, id: string, row: PregateRow, head: string | undefined, refused: string, done: string, own = true, version = row.version!): void {
  l.goals[id] = { id, version, kind: kindOf(id, d.policy), world: worldOf(id, d.policy), priority: loadRepairCellPolicy().cell.priority,
    title: `Repair PR #${row.pr}: ${refused}`, done, route: 'goal', why: refused, status: 'routed', attempts: 0, at: d.now.toISOString(), triedHosts: [],
    repairHead: head, ...(own ? { ownPrRefused: refused } : {}), contract: repairCellContract(id, row.pr, 'pregate-red', done) };
}

export function writeShipResultToLedger(d: ConductorDeps, l: Ledger, job: ShipTicketJob, r: ShipToHqResult, queued: number[]): string {
  const g = l.goals[job.goalId]!, s = g.ship!, batch = l.batches[g.batch ?? ''];
  const nowIso = new Date(shipNowMs(d)).toISOString();
  s.at = nowIso;
  delete s.ticket;
  if (job.clockHead) {
    if (r.ok && r.pr > 0 && r.head === job.clockHead && g.clockLocal?.head === job.clockHead && g.clockLocal.branch === job.branch) {
      g.clockHead = { pr: r.pr, head: r.head, branch: job.branch }; delete g.clockLocal; delete g.ship;
      g.status = 'outer-check'; g.clockOuterProgressAt = nowIso; queueClockCheck(d, l, g, queued);
      event(d, { kind: 'clock-local-preserved', cell: g.id, pr: r.pr, head: r.head, host: job.host });
      return `#${r.pr}`;
    }
    if (!r.ok && hqFault(d, r.detail, `${g.id} (${s.host}:${s.branch})`, { kind: 'hq-ship-held', cell: g.id, host: s.host, branch: s.branch, tries: s.tries })) {
      s.why = r.detail.slice(0, 300); return `held: ${s.why}`;
    }
    s.tries += 1; s.why = r.ok ? 'the preserved head changed during transfer' : r.detail.slice(0, 300);
    g.why = `saved head transfer pending: ${s.why}`;
    event(d, { kind: 'clock-local-transfer-failed', cell: g.id, host: job.host, head: job.clockHead, why: s.why });
    if (s.tries >= d.policy.ship.retryMax) {
      g.attempts += 1; g.status = g.attempts >= d.policy.placement.retryMax ? 'card' : 'verified';
      g.why = `saved work on ${job.host}:${job.branch} commit ${job.clockHead}; transfer failed ${s.tries} times: ${s.why}`;
      g.progressAt = nowIso; delete g.clockLocal; delete g.ship;
      event(d, { kind: 'clock-local-transfer-spent', cell: g.id, host: job.host, branch: job.branch, head: job.clockHead, attempts: g.attempts, status: g.status });
    }
    return g.why;
  }
  if (!r.ok && r.detail.startsWith(NOTHING_TO_SHIP)) {
    // The capsule named a branch and left no commit on it: its own last answer decides (split, retry, card). `ship` stays, so a card
    // with the same summary is not shipped again.
    s.why = r.detail; g.summary = emptyShipSummary(g.summary, r.detail); g.status = 'autopsy';
    if (job.branchOnly) endAsked(d, g, 'failed', 'its body ended without a commit', null);
    event(d, { kind: 'hq-ship-empty', cell: g.id, host: s.host, branch: s.branch, detail: r.detail });
    return r.detail;
  }
  if (!r.ok && hqFault(d, r.detail, `${g.id} (${s.host}:${s.branch})`, { kind: 'hq-ship-held', cell: g.id, host: s.host, branch: s.branch, tries: s.tries })) {
    s.why = r.detail.slice(0, 300);
    return `held: ${s.why}`;
  }
  if (!r.ok && job.repair && !job.gateway && headMoved(r.detail)) {
    // The work was made for a head that is gone. The goal reads the pull request again: a new head is a new start, a closed one ends it.
    event(d, { kind: 'repair-head-moved', cell: g.id, pr: job.repair.pr, from: job.repair.head, host: s.host, branch: s.branch, why: r.detail });
    delete g.ship; g.status = 'verified'; g.why = `#${job.repair.pr} moved past ${job.repair.head.slice(0, 12)} during the repair`;
    return r.detail;
  }
  if (!r.ok && job.repair && r.detail.startsWith(NOT_FOR_LIGHT)) {
    // The repair itself went into a part no light body may change. Nothing was pushed: a heavier body does it, with the review it has today.
    // REFUSED-REPAIR-GOES-ON: only a test line is missing, so once the next body starts from this commit and hears which one.
    const kept = d.checkpoint && !g.toldTest && ASKS_LESS.test(r.detail) ? repairPin(g.summary ?? '', false) : null;
    if (kept) {
      const st = readCheckpointState(d), reason = `HQ did not take its repair. ${r.detail.slice(0, 400)}. Put that back as the pull request and main have it, and keep the rest of the repair`;
      st.goals[g.id] = { host: AT_HQ, goal: g.id, ref: `refs/heads/${s.branch}`, head: kept.tip, base: kept.from, reason, at: nowIso }; writeJson(checkpointStatePath(d), st);
      event(d, { kind: 'refused-repair-goes-on', cell: g.id, pr: job.repair.pr, head: kept.tip, why: r.detail, host: s.host });
      delete g.ship; delete g.isolationLevel; delete g.notLight; delete g.promotion; delete g.childNext;
      g.goesOn = true; g.toldTest = g.askedAgain = kept.tip; g.status = 'verified'; g.why = `the next body goes on from ${kept.tip.slice(0, 12)}: ${r.detail}`.slice(0, 300); g.refused = { at: nowIso, why: r.detail.slice(0, 300) };
      return r.detail;
    }
    event(d, { kind: 'repair-stays-heavy', cell: g.id, pr: job.repair.pr, why: r.detail, host: s.host, branch: s.branch });
    g.toldTest ??= s.branch;
    delete g.ship; g.isolationLevel = 'L3'; g.attempts += 1; g.status = 'verified'; g.why = r.detail.slice(0, 300); g.refused = { at: nowIso, why: g.why };
    return r.detail;
  }
  if (!r.ok && job.branchOnly && job.expectedHead) {
    s.tries += 1; s.why = r.detail.slice(0, 300);
    if (r.unreached) {
      let gone = false;
      try { gone = !d.ports.hosts(d.policy.placement.purpose).includes(s.host); } catch { /* unknown: read again */ }
      if (!gone) return `waiting: ${s.why}`;
      endAsked(d, g, 'failed', `server ${s.host} is gone; branch ${s.branch} was not fetched`, null);
    } else endAsked(d, g, 'failed', s.why, null);
    return `failed: ${g.why}`;
  }
  s.tries += 1;
  if (r.ok && job.branchOnly && job.expectedHead && r.head !== job.expectedHead) {
    endAsked(d, g, 'failed', `expected head ${job.expectedHead}, fetched head ${r.head}`, null);
    return `failed: ${g.why}`;
  }
  if (r.ok && job.branchOnly) {
    s.head = r.head; delete s.why;
    endAsked(d, g, 'done', 'its commit is at HQ', { head: r.head, ref: `refs/heads/${s.branch}` });
    return r.head;
  }
  const outcome = updateShippedOutcome(batch, g.id, r, s.branch, s.tries >= d.policy.ship.retryMax);
  if (outcome) event(d, { kind: 'harvest-outcome-updated', batch: batch!.id, outcome });
  if (r.ok) {
    s.pr = r.pr; s.head = r.head; delete s.why;
    const proposal = s.untyped?.proposalFor ? batch?.proposals?.[g.id] : undefined;
    if (proposal) {   // the same end as a proposal the mission opened itself
      (batch!.produced ??= {})[g.id] = `proposal:${r.pr}:${proposal.pr}`;
      g.status = 'done'; g.progressAt = nowIso; g.pr = r.pr;
      proposal.proposalPr = r.pr; proposal.commented = false;
      postProposalComment(d, proposal, batch!.repairHeads?.[g.id] ?? '');
      event(d, { kind: 'foreign-pr-proposal', cell: g.id, pr: proposal.pr, proposalPr: r.pr, commented: proposal.commented, by: 'hq' });
      return `#${r.pr}`;
    }
    const existing = l.pregates[String(r.pr)];
    if (job.repair && existing && existing.head !== r.head && ['red', 'error', 'handled'].includes(existing.state))
      delete l.pregates[String(r.pr)];
    const isCell = isCellGoal(d, g);
    queuePregate(d, l, g, { id: g.id, pr: r.pr, head: r.head, world: isCell ? g.world : null, cell: isCell ? g.id : null }, queued);
    const row = l.pregates[String(r.pr)];
    if (r.conflicts?.length && !job.repair && !job.mission?.stackedOn && row?.state === 'queued' && d.policy.foreignPr?.ownBranch.test(job.branch)) repairOwnConflict(d, l, row, r.head, r.conflicts);
    if (job.mission && row && !row.lane) row.lane = {
      priority: g.priority,
      ...(job.mission.stackedOn ? { stackedOn: job.mission.stackedOn } : {}),
      ...(r.created ? (job.mission.stackedOn ? { openedStackedDraft: true } : { readiedByHarvest: true }) : {}),
    };
    recordOutput(l, g, r.pr, r.head, !!job.repair);
    event(d, { kind: 'hq-shipped', cell: g.id, host: s.host, branch: s.branch, pr: r.pr, head: r.head });
    return `#${r.pr}`;
  }
  s.why = r.detail.slice(0, 300);
  event(d, { kind: 'hq-ship-failed', cell: g.id, host: s.host, branch: s.branch, tries: s.tries, detail: s.why });
  if (s.tries >= d.policy.ship.retryMax) {
    g.status = 'card'; g.cls = 'hq-ship'; g.why = `hq-ship failed ${s.tries}× · ${s.why}`;
    // MISSION-HARVEST-LANDED-BY-COMMIT C2: a mission result that is not in main and cannot be shipped goes to the seat that launched it
    // with where it lies (host · checkout · branch · commit) — never left as «landed», never lost without a word
    if (job.mission) {
      const goal = job.mission.goal ?? g.id;
      const mailed = d.ports.mail(`mission-stranded:${job.mission.batch ?? g.id}:${job.mission.head ?? s.branch}`, d.policy.cards.from, job.mission.seat,
        `[FLEET-CONDUCTOR · stranded mission result] ${goal}${goal !== g.id ? ` (cell ${g.id})` : ''} · ${g.version} — commit ${job.mission.head ?? '(unread)'} on ${s.host}:${s.repo ?? '?'} branch ${s.branch} is not in main and could not be shipped (${s.tries}× · ${s.why}). Push it and open its PR by hand, or relaunch.`);
      event(d, { kind: 'mission-harvest-stranded', batch: job.mission.batch ?? null, goal, cell: g.id, host: s.host, repo: s.repo ?? null, branch: s.branch, head: job.mission.head ?? null, seat: job.mission.seat, why: s.why, mailed });
    }
  }
  return `failed: ${s.why}`;
}

export const SHIP_WRITE_BUSY = 'the ledger is held';
export async function writeShipResult(d: ConductorDeps, job: ShipTicketJob, r: ShipToHqResult, queued: number[] = []): Promise<string | null> {
  const res = await withTurn(d, d.policy.lock.turnWaitSec * 1000, () => {
    const td = atTurn(d);
    const holder = conductorLockHolder(td);
    if (holder && !holder.turns) return SHIP_WRITE_BUSY;
    const l = readLedger(td);
    const g = l.goals[job.goalId];
    const why = !g ? 'goal missing'
      : g.status !== 'ship' && !(g.status === 'outer-check' && g.clockLocal && job.clockHead === g.clockLocal.head) ? `status is ${g.status}`
      : !g.ship ? 'ship row missing'
      : g.ship.host !== job.host || g.ship.branch !== job.branch ? `host/branch changed (${g.ship.host}:${g.ship.branch})`
      : g.ship.ticket?.id !== job.ticket.id ? `ticket mismatch (${g.ship.ticket?.id ?? 'none'})`
      : null;
    if (why) {
      event(td, { kind: 'ship-late', cell: job.goalId, ticket: job.ticket.id, host: job.host, branch: job.branch, why });
      return null;
    }
    const out = writeShipResultToLedger(td, l, job, r, queued);
    if (!r.ok) tellUnnamed(td, l);
    saveLedger(td, l);
    if (l.goals[job.goalId]?.status === 'autopsy') nodeAutopsy(td);   // the round does this only after failures of its own harvest
    return out;
  });
  if (!res.ok) event(d, { kind: 'turn-late', node: 'ship-result', cell: job.goalId, holder: res.late });
  return res.ok ? res.value : SHIP_WRITE_BUSY;
}

/** A server that is being taken away ships its own goals at once using the same ticket, so ship-round and noticeHost never send one goal twice. */
function shipNoticeHost(d: ConductorDeps, l: Ledger, queued: number[], noticeHost: string): Record<string, string> {
  const out: Record<string, string> = {};
  const clock = d.ports.clock ?? Date.now;
  const start = clock();
  for (const job of takeShipTicketsFromLedger(d, l, { noticeHost })) {
    if ((clock() - start) / 1000 >= d.policy.ship.budgetSec) {
      const g = l.goals[job.goalId];
      if (g?.ship?.ticket?.id === job.ticket.id) delete g.ship.ticket;
      event(d, { kind: 'ship-deferred', cell: job.goalId, budgetSec: d.policy.ship.budgetSec });
      continue;
    }
    if (Object.keys(out).length) saveLedger(d, l);
    const built = buildShipInput(d, job);
    const r = built.ok ? d.ports.shipToHq!(built.input) as ShipToHqResult : built;
    out[job.goalId] = writeShipResultToLedger(d, l, job, r, queued);
  }
  return out;
}

/** SPOT-SHIP-VIA-HQ: the goals of one batch HQ shipped to a PR (the spot hand proof reads these — done ⊕ a PR, made on HQ). */
export function shippedOf(l: Ledger, host: string, batchId: string): Array<{ id: string; state: 'done'; pr: number }> {
  return Object.values(l.goals).filter(g => g.batch === batchId && g.status === 'done' && g.ship?.host === host && typeof g.ship.pr === 'number')
    .map(g => ({ id: g.id, state: 'done' as const, pr: g.ship!.pr! }));
}

// ── harvest ─────────────────────────────────────────────────────────────────────────────────────────────────────────
export function recordAskEnvelope(dir: string, goal: GoalRow, batch: string, host: string, envelope: Record<string, unknown>,
  ledger = { load: loadRunLedger, append: appendRunLedgerEntry }): void {
  if (!goal.askRunId) return;
  if (ledger.load(goal.askRunId, dir)?.some(e => e.event === 'fleet-result' && e.data.batch === batch)) return;
  const summary = typeof envelope.summary === 'string' ? envelope.summary : '';
  const result = childResultOf(summary) ?? graphOpenedPrOf(summary, goal, false);
  const childRunId = /(?:^| · )run ([^ ·]+(?:[^ ·]*))/.exec(summary)?.[1];
  ledger.append({ runId: goal.askRunId, event: 'fleet-result',
    data: { substrate: 'fleet', host, batch, envelope, childRunId: childRunId && childRunId !== 'none' ? childRunId : null, pr: result?.pr ?? null, head: result?.head ?? null } }, dir);
}

// ── mission harvest (MISSION-AUTO-HARVEST · graphs/policies/mission-harvest.yaml · ./mission-harvest.ts) ──────────────────
const LIVE_GOAL: readonly GoalStatus[] = ['routed', 'written', 'verified', 'placed', 'outer-check', 'autopsy', 'ship'];
/** Goals whose captain had them until now or longer ago; a time nobody can read is over. */
export const captainHoldsOver = (l: Pick<Ledger, 'goals'>, now: Date): GoalRow[] => Object.values(l.goals).filter(g => g.captainHold && !(Date.parse(g.captainHold.until) > now.getTime()));
/** CAPTAIN-HOLD-ENDS-BY-ITSELF: a captain keeps goals for itself for a time. On 12-24 the time of 105 repairs passed and nobody gave them back,
 *  because only a hand tool knew the mark. Past its time a goal stands in the line again, whether or not the captain lives. */
function endCaptainHolds(d: ConductorDeps, l: Ledger): void {
  const over = captainHoldsOver(l, d.now), ended: string[] = [];
  if (!over.length) return;
  for (const g of over) {
    if (g.status === 'carded') { g.status = 'verified'; g.why = g.captainHold!.was; g.progressAt = d.now.toISOString(); ended.push(g.id); }
    delete g.captainHold;
  }
  saveLedger(d, l);
  if (ended.length) event(d, { kind: 'captain-hold-ended', goals: ended });
}
/** FAILURE-GOAL-QUEUE: goal writes left while a run held the lock (this one or an earlier one) enter the ledger now. */
export function takeQueuedGoals(d: ConductorDeps, l: Ledger): { taken: string[]; refused: { id: string; why: string }[]; bad: string[] } {
  endCaptainHolds(d, l);
  const { settle, ...r } = takeGoalQueue(d.dir, l.goals as Parameters<typeof takeGoalQueue>[1], opsNumber('failure-inbox.yaml#goal_queue_max'), l.chunks as Parameters<typeof takeGoalQueue>[3]);
  const close = takeCloseQueue(d.dir, l.goals as Parameters<typeof takeCloseQueue>[1], opsNumber('failure-inbox.yaml#goal_queue_max'),
    (req, goals) => (require('../failure-inbox/index.js') as typeof import('../failure-inbox/index.js')).applyPendingClose(req, goals, d.now.getTime()));
  const hasGoalWork = r.taken.length || r.refused.length || r.bad.length;
  const hasCloseWork = close.taken.length || close.refused.length || close.bad.length;
  if (!hasGoalWork && !hasCloseWork) return r;
  saveLedger(d, l);
  settle();
  close.settle();
  if (hasGoalWork) event(d, { kind: 'goal-queue', ...r, ...goalQueueState(d.dir, d.now.getTime()) });
  if (hasCloseWork) event(d, { kind: 'close-queue', taken: close.taken, refused: close.refused, bad: close.bad });
  return r;
}
/** Inbox registrations → one ledger batch per mission (adopted under this run's lock) · a re-registration renews the claim · a cell
 *  the conductor itself is building (a live goal row) is refused — never two PRs for one cell. */
function adoptMissions(d: ConductorDeps, l: Ledger): void {
  const mp = d.missionHarvest;
  if (!mp) return;
  const inbox = readMissionInbox(d.dir, mp, l.missionInbox ?? 0);
  l.missionInbox = inbox.offset;
  for (const x of inbox.refused) event(d, { kind: 'mission-harvest-refused', why: x.why, line: x.line });
  for (const m of inbox.rows) {
    const id = `mission-${m.missionId}`;
    const claimUntil = m.claim ? new Date(Date.parse(m.at) + mp.claimMin * 60_000).toISOString() : undefined;   // 출처: minutes → ms
    const had = l.batches[id];
    if (had?.adopted) {
      if (claimUntil) had.adopted.claimUntil = claimUntil;
      event(d, { kind: 'mission-harvest-renewed', batch: id, cell: m.cell, claimUntil: claimUntil ?? null });
      continue;
    }
    const g = l.goals[m.cell];
    if (had || (g && LIVE_GOAL.includes(g.status))) {
      event(d, { kind: 'mission-harvest-refused', cell: m.cell, batch: id, why: `cell busy in the conductor ledger (${g?.status ?? 'batch exists'})` });
      continue;
    }
    l.batches[id] = { id, host: m.host, goals: [m.cell], at: m.at, state: 'placed', account: null, missionId: m.missionId,
      adopted: { cell: m.cell, branch: m.branch, checkout: m.checkout, base: m.base, seat: m.seat, ...(claimUntil ? { claimUntil } : {}), ...(m.goal ? { goal: m.goal } : {}) } };
    l.goals[m.cell] = { id: m.cell, version: m.version, kind: 'implement', world: '', priority: m.priority, title: m.title, done: '', route: 'goal',
      why: `supervisor mission ${m.missionId.slice(0, 8)} (${m.seat})`, status: 'placed', attempts: g?.attempts ?? 0, at: m.at, triedHosts: [m.host], batch: id, host: m.host };
    event(d, { kind: 'mission-harvest-adopted', batch: id, goal: m.goal ?? m.cell, cell: m.cell, host: m.host, branch: m.branch, seat: m.seat, claimUntil: claimUntil ?? null });
  }
}

/** FLEET-MISSION-BRAIN-BY-PACE: which agent really ran a finished native mission, and what the brain door learns from it — a success, or
 *  a provider that never worked. A mission that failed on its own merits, or thought through the HQ relay, holds nothing. Returned: the brain
 *  whose work this was, for the success rate the caller counts once it knows the result · null = the provider's own fault, or no known brain. */
function missionBrainRan(d: ConductorDeps, b: BatchRow, m: { status: 'done' | 'failed'; agent?: string; tried?: readonly MissionTry[] }): CapsuleBrain | null {
  const ran = m.tried?.at(-1)?.body ?? m.agent;
  if (!ran) return null;
  b.brainRan = ran;
  if (m.status === 'done') versionWorked(d, b);
  const provider = Object.values(loadBrainDoorPolicy().policy?.providers ?? {}).find(p => p.mission === ran)?.usage;
  const fault = m.status === 'failed' && d.missionHarvest ? relaunchVerdict({ status: m.status, tried: m.tried ?? [], relaunches: 0 }, d.missionHarvest) : null;
  // A relay mission names its body by the door it came through (`acp-hq-relay`), which is no provider: its brain is the one HQ picked.
  if (!provider) return b.missionDoor === 'relay' && b.brain?.payer && !fault ? { route: `mission:${b.brain.route}`, payer: b.brain.payer } : null;
  const own = fault ? null : { route: `mission:${ran}`, payer: provider };
  if (b.missionDoor === 'relay' || (m.status === 'failed' && !fault)) return own;
  try {
    d.ports.brainReport?.(b.host, { route: `mission:${ran}`, payer: provider, ...(b.account && ran === b.brain?.route ? { account: b.account } : {}) },
      m.status === 'done' ? { ok: true } : { ok: false, error: fault!.reason.slice(-300) });
  } catch { /* the report never blocks harvest */ }
  return own;
}

/** MISSION-HARVEST-OPEN-PR-DEDUP: the open PR (naming the batch's cell) whose head already holds this mission's work · null = none ·
 *  error = a candidate could not be read (the harvest holds — a guess would open the duplicate). Candidates = the open-PR snapshot. */
export function missionOpenPr(d: ConductorDeps, b: BatchRow, head: string): { pr: number; via: string } | null | { error: string } {
  const a = b.adopted!;
  const read = d.ports.missionOpenPrs ?? d.ports.openPrs;
  if (!read || !d.ports.missionInPr) return null;   // a world without open-PR facts (tests) — the ship path as before
  let prs: readonly OpenPrLike[];
  try { prs = read.call(d.ports); } catch (e) { return { error: `open PR snapshot unreadable: ${e instanceof Error ? e.message : String(e)}` }; }   // never «no candidate» on a failed read
  const candidates = openPrCellMap(prs).get(a.cell) ?? [];
  if (!candidates.length) return null;
  for (const pr of candidates) {
    const r = d.ports.missionInPr({ host: b.host, checkout: a.checkout, branch: a.branch, head, batch: b.id, scan: d.missionHarvest!.landedScan, pr });
    if ('error' in r) return { error: `open PR #${pr} read: ${r.error}` };
    if (r.landed) return { pr, via: r.via };
  }
  return null;
}

/** One registered supervisor mission: never launched or cancelled here (not the conductor's mission) · running → wait · ended →
 *  a live claim keeps it (E1) · else the branch on the host decides: no commits → «no change» · the mission's own commit already in
 *  main (MISSION-HARVEST-LANDED-BY-COMMIT: ancestry or patch-id — never the cell's merged PR) → not opened · else C1 ship from the
 *  mission's checkout (shipPending: push · PR named by its goal · draft when stacked → pregate · unshippable → stranded to its seat). */
function harvestAdopted(d: ConductorDeps, l: Ledger, b: BatchRow, harvested: string[]): void {
  const a = b.adopted!;
  const mp = d.missionHarvest;
  const g = l.goals[a.cell];
  if (!mp || !g || g.batch !== b.id) { b.state = 'harvested'; return; }   // no policy here · the row was taken over meanwhile
  const m = d.ports.readMission?.(b.host, b.id, b.missionId) ?? { unreachable: 'mission status port unavailable' };
  if (!('unreachable' in m) && m.status === 'running' && a.endedAt) {   // running again (a reply · a relaunch outside the conductor) → takes its slot again
    delete a.endedAt;
    event(d, { kind: 'mission-harvest-resumed', batch: b.id, cell: a.cell, host: b.host });
  }
  if ('unreachable' in m) {
    if (!a.verifiedAt && !a.verifyCarded && d.now.getTime() - Date.parse(b.at) >= mp.verifyMinutes * 60_000) {
      a.verifyCarded = true;
      g.status = 'card'; g.why = `Launch not verified within ${mp.verifyMinutes} minutes: ${m.unreachable}`;
      event(d, { kind: 'mission-launch-unverified', batch: b.id, cell: a.cell, host: b.host, why: g.why });
    }
    return; // Unknown does not release the slot or launch a duplicate; continue observing next tick.
  }
  if (m.status === 'running') {
    if (m.shipping) b.shipping = true; else delete b.shipping;
    if (!a.verifiedAt) {
      a.verifiedAt = d.now.toISOString();
      event(d, { kind: 'mission-launch-verified', batch: b.id, cell: a.cell, host: b.host, mission: b.missionId });
    }
    if (a.verifyCarded) { delete a.verifyCarded; g.status = 'placed'; }
    return;
  }
  if (!a.endedAt) {   // MISSION-HARVEST-CLAIM-NO-SLOT: ended = no worker process · from the next read the batch takes no host slot
    a.endedAt = d.now.toISOString();
    event(d, { kind: 'mission-harvest-ended', batch: b.id, cell: a.cell, host: b.host, status: m.status, claimUntil: a.claimUntil ?? null, ...(m.status === 'failed' ? { why: m.summary } : {}) });
  }
  if (claimHolds(a.claimUntil, d.now)) { event(d, { kind: 'mission-harvest-claimed', batch: b.id, cell: a.cell, until: a.claimUntil }); return; }
  // C2: the provider never worked (the last body try: failed ⊕ no result file ⊕ a start failure or zero provider items) → that body's
  // provider on this host is marked in the world ledger and the mission runs again once on the other provider (same prompt · folder ·
  // output) · a spent relaunch harvests what is there
  const fault = relaunchVerdict({ status: m.status, tried: m.tried ?? [], relaunches: a.relaunches ?? 0 }, mp);
  if (fault) {
    try { d.ports.degrade?.(b.host, fault.from, fault.reason.slice(-300)); } catch { /* the mark never blocks the harvest */ }
    const r = fault.to && b.missionId ? d.ports.relaunchMission?.(b.host, a.checkout, b.missionId, fault.to, b.version) ?? { ok: false as const, detail: 'no relaunch port in this world' } : null;
    if (r) a.relaunches = (a.relaunches ?? 0) + 1;
    event(d, { kind: r?.ok ? 'mission-harvest-relaunched' : 'mission-harvest-provider-fault', batch: b.id, cell: a.cell, host: b.host, why: fault.why, from: fault.from,
      to: fault.to, ...(r ? (r.ok ? { from_mission: b.missionId, mission: r.id } : { detail: r.detail.slice(0, 160) }) : {}) });
    if (r?.ok) { b.missionId = r.id; a.agent = fault.to!; b.at = d.now.toISOString(); delete a.endedAt; delete a.verifiedAt; delete a.verifyCarded; return; }   // running again → takes its slot
  }
  const goal = a.goal ?? a.cell;
  const result = parseMissionResult(m.summary, goal);
  if (result) {
    if (!a.result) {
      a.result = result;
      event(d, { kind: 'mission-result-collected', batch: b.id, cell: a.cell, mission: b.missionId, result });
    }
    if (result.kind === 'blocked' || result.kind === 'invalid') {
      b.state = 'harvested'; b.finishedAt = d.now.toISOString(); harvested.push(b.id);
      const waits = result.kind === 'blocked' && m.status === 'done' ? approvalWait({ status: 'completed', result: m.summary, tried: m.tried as MissionBodyTry[] | undefined }) : null;
      if (waits) event(d, { kind: 'mission-awaiting-approval', batch: b.id, cell: a.cell, host: b.host, mission: b.missionId, why: waits });
      g.status = 'card'; g.summary = m.summary; g.why = waits ? `waiting for approval: ${waits}` : result.reason;
      return;
    }
    if (result.kind === 'pr') {
      let actual: ReturnType<ConductorPorts['prView']> = null;
      try { actual = d.ports.prView?.(result.pr) ?? null; } catch { /* unknown: retry next tick */ }
      if (!actual) {
        event(d, { kind: 'mission-result-unread', batch: b.id, cell: a.cell, pr: result.pr });
        return;
      }
      if (m.status !== 'done' || actual.state !== 'OPEN' || actual.branch !== a.branch || !actual.head.startsWith(result.head)) {
        b.state = 'harvested'; b.finishedAt = d.now.toISOString(); harvested.push(b.id);
        g.status = 'card'; g.why = `RESULT PR #${result.pr} is not open on the registered branch and reported head`;
        event(d, { kind: 'mission-result-refused', batch: b.id, cell: a.cell, why: g.why });
        return;
      }
      b.state = 'harvested'; b.finishedAt = d.now.toISOString(); harvested.push(b.id);
      g.summary = m.summary; g.why = `Collected PR #${result.pr} head=${actual.head}; awaiting pregate`;
      queuePregate(d, l, g, { id: g.id, cell: a.cell, world: g.world, pr: result.pr, head: actual.head }, []);
      event(d, { kind: 'mission-result-queued', batch: b.id, cell: a.cell, pr: result.pr, head: actual.head });
      return;
    }
    // already-done is a report, not proof: the existing branch/main checks below still decide.
  }
  const br = d.ports.missionBranch?.(b.host, a.checkout, a.branch, a.base) ?? { error: 'no branch port in this world' };
  // MISSION-HARVEST-LANDED-BY-COMMIT: landed = THIS mission's commit (or its patch-id) in main, read against a freshly fetched main —
  // a failed read is read again next tick, never «landed» (12-16 01:55: the cell's #46681 was taken for mission 47735931's landing)
  const inMain = 'error' in br || br.ahead <= 0 ? null
    : d.ports.missionInMain?.({ host: b.host, checkout: a.checkout, branch: a.branch, head: br.head, batch: b.id, scan: mp.landedScan }) ?? { error: 'no landing port in this world' };
  if ('error' in br || (inMain && 'error' in inMain)) {
    event(d, { kind: 'mission-harvest-unread', batch: b.id, goal, cell: a.cell, why: ('error' in br ? br.error : (inMain as { error: string }).error).slice(0, 160) });
    return;   // read again next tick
  }
  const v = harvestVerdict({ ahead: br.ahead, inMain });
  // observation only: the cell's earlier merged PR (the 12-16 false proof) is named on the event so a duplicate is visible, never obeyed
  const cellPr = v.verdict === 'no-change' ? null : landedPrOf(d.ports.mainSubjects?.(mp.landedScan) ?? [], a.cell);
  // a stacked mission's parent PR — a failed lookup holds the harvest (a ready PR on a guess would land the parent's commits)
  const parent = a.base.replace(/^origin\//, '');
  const stack = v.verdict !== 'ship' || a.base === mp.base || parent === d.policy.ship.base ? null : d.ports.openPrForBranch?.(parent) ?? null;
  if (stack !== null && typeof stack === 'object') {
    event(d, { kind: 'mission-harvest-unread', batch: b.id, cell: a.cell, why: `parent PR lookup: ${stack.error.slice(0, 140)}` });
    return;   // read again next tick
  }
  const stackedOn = stack;
  // MISSION-HARVEST-OPEN-PR-DEDUP: the mission's work already rides an open PR naming the cell (a supervisor shipped it by hand —
  // #46957 #46958 #46965 were the duplicates a lapsed claim opened) → link that PR, open none · a failed read holds the harvest
  const rides = v.verdict === 'ship' ? missionOpenPr(d, b, br.head) : null;
  if (rides && 'error' in rides) {
    event(d, { kind: 'mission-harvest-unread', batch: b.id, cell: a.cell, why: rides.error.slice(0, 160) });
    return;   // read again next tick
  }
  b.state = 'harvested'; b.finishedAt = d.now.toISOString(); harvested.push(b.id);
  reportMission(dirname(dirname(d.dir)), b.missionId ?? b.id, d.now, m.summary);
  g.summary = keepBothEnds(m.summary);
  keepBodyEnd(d, g.id, m.status === 'done' ? null : m.summary);
  if (rides) {
    g.status = 'done'; g.progressAt = d.now.toISOString(); g.pr = rides.pr;
    g.why = `linked: the mission's commit ${br.head.slice(0, 12)} rides open PR #${rides.pr} (${rides.via}) · no new PR`;
    const line = `${d.now.toISOString().slice(0, 16)}Z mission ${(b.missionId ?? b.id).slice(0, 8)} → linked to open pr:#${rides.pr} (head ${br.head.slice(0, 12)} · ${rides.via} · MISSION-HARVEST-OPEN-PR-DEDUP)`;
    let evidence = false;
    try { evidence = d.ports.evidenceAdd?.(g.version, a.cell, line) ?? false; } catch { evidence = false; }
    event(d, { kind: 'mission-harvest-linked', batch: b.id, goal, cell: a.cell, host: b.host, head: br.head, pr: rides.pr, via: rides.via, evidence });
    return;
  }
  if (v.verdict !== 'ship') {
    g.status = 'done'; g.progressAt = d.now.toISOString(); g.pr = null;
    g.why = v.verdict === 'no-change' ? 'no change: the mission left no commits on its branch'
      : `not opened: the mission's commit ${br.head.slice(0, 12)} is in main${v.main && v.main !== br.head ? ` as ${v.main.slice(0, 12)}` : ''}${v.pr ? ` (#${v.pr})` : ''} · ${v.via}`;
    event(d, { kind: `mission-harvest-${v.verdict}`, batch: b.id, goal, cell: a.cell,
      ...(v.verdict === 'landed' ? { host: b.host, head: br.head, main: v.main, via: v.via, pr: v.pr, cellPr } : {}) });
    return;
  }
  g.status = 'ship';
  g.ship = { host: b.host, branch: a.branch, tries: 0, repo: a.checkout,
    mission: { seat: a.seat, ...(stackedOn ? { stackedOn } : {}), ...(a.goal ? { goal: a.goal } : {}), head: br.head, batch: b.id,
      summaryFirstLine: m.summary.split(/\r?\n/, 1)[0]!.slice(0, 300),
      summaryNotices: m.summary.split(/\r?\n/).filter(line => line.startsWith('질문 미응답 · 기본값 ')) } };
  event(d, { kind: 'mission-harvest-ship', batch: b.id, goal, cell: a.cell, host: b.host, branch: a.branch, ahead: br.ahead, head: br.head, stackedOn,
    missing: inMain && !inMain.landed ? inMain.missing : null, cellPr });
}

/** harvest-funnel.json (rows by hour) ⊕ one event when an hour closes. A reader's file: a failure here never stops the harvest. */
export function recordFunnel(d: ConductorDeps, l: Ledger): void {
  const { recountHours, keepHours } = d.policy.harvestFunnel, file = join(d.dir, 'harvest-funnel.json'), nowHour = d.now.toISOString().slice(0, 13);
  try {
    const from = Date.parse(`${nowHour}:00:00Z`) - recountHours * 3_600_000;   // whole hours only: a half-counted hour would replace a full one
    const old = readJson<{ at?: string; rows?: FunnelRow[] }>(file, {}), rows = mergeFunnel(old.rows ?? [], harvestFunnel(l, pr => d.ports.mergedOnMain?.(pr) ?? false, from), keepHours);
    writeJson(file, { at: d.now.toISOString(), rows });
    const seen = old.at?.slice(0, 13);
    if (seen) for (const r of rows) if (r.hour >= seen && r.hour < nowHour) event(d, { kind: 'harvest-funnel', ...r });
  } catch (e) { event(d, { kind: 'harvest-funnel-failed', why: String(e).slice(0, 200) }); }
}

/** FLEET-FAILURE-CAUSES: a failure no rule names goes to its owner in the same tick, one letter for all of them. A letter that could not
 *  be sent is sent the next tick. */
const TELL_BUDGET_MS = 5_000; // not-policy: a share of one harvest round, never a fleet limit
const TELL_WINDOW_MS = 24 * 60 * 60 * 1000; // not-policy: a failure older than a day opens no case now
/** `clock` is the wall clock of the budget; `d.now` is the round's own time. */
export function tellUnnamed(d: ConductorDeps, l: Ledger, clock: () => number = Date.now): void {
  const unheard = settleOutcomes(l.batches, l.goals);
  // The saved batch outcome is the outbox: an inbox write may fail without losing the harvest.
  // Replaying after a cut is safe because the inbox compares source IDs while holding its lock.
  const { recordFleetOutcome, markFleetMass } = require('../failure-inbox/index.js') as typeof import('../failure-inbox/index.js');
  const fleetTotal = Object.values(l.batches).reduce((n, batch) => n + (batch.goals?.length ?? 0), 0);
  // TELL-ONLY-THE-NEW-FAILURES: every write reads the whole inbox (117 MB on 12-28), and the round holds the conductor's lock. Telling all batches ever
  // run (14,604 outcomes) stopped every placement for 17 minutes. Newest first, only the last day, a short share of one round; the next one goes on.
  const end = clock() + TELL_BUDGET_MS;
  const recent = Object.values(l.batches).filter(b => !b.failuresTold && b.outcomes?.length).map(batch => ({ batch, at: Date.parse(batch.finishedAt ?? '') }))
    .filter(x => Number.isFinite(x.at) && x.at <= +d.now && +d.now - x.at <= TELL_WINDOW_MS).sort((x, y) => y.at - x.at);
  telling: for (const { batch } of recent) for (const row of batch.outcomes ?? []) {
    if (clock() >= end) break telling;
    if (batch.state === 'placed' || row.inboxCase || FINE.includes(row.class) || row.class === 'lost' || row.class === 'environment' || row.class === 'no-change') continue;
    try {
      const reason = row.reason?.trim() || 'Failure without detail';
      const generic = row.reportedReason !== undefined && (!row.reportedReason.trim() || row.reportedReason.trim().toLowerCase() === 'other');
      const signature = generic
        ? `fleet:body:${JSON.stringify([row.bodyLastLine || '(silent)', row.failureStage || 'unclassified', row.body])}`
        : `fleet:reason:${JSON.stringify([row.reportedReason ?? reason, row.failureStage || 'unclassified', row.body])}`;
      const observedAt = Date.parse(batch.finishedAt ?? '');
      row.inboxCase = recordFleetOutcome(reason, { kind: 'other', ref: 'fleet:outcome', by: 'fleet-conductor', signature,
        evidence: `${batch.id}/${row.goal} on ${batch.host}: ${reason}`,
        ...(Number.isFinite(observedAt) && observedAt <= +d.now ? { observedAt } : {}),
        fleetTotal,
        hoursLost: row.wallMin && row.wallMin > 0 ? row.wallMin / 60 : undefined,
        fleetServer: batch.host, fleetHarvest: batch.id, fleetStage: row.failureStage, fleetBodyKind: row.body },
        dirname(dirname(d.dir)), +d.now, JSON.stringify([batch.id, row.goal]));
    } catch (error) {
      event(d, { kind: 'failure-inbox-write-failed', batch: batch.id, goal: row.goal, why: String(error).slice(0, 200) });
    }
  }
  // All completed outcomes form the denominator; only measured durations contribute lost time.
  const windowRows = Object.values(l.batches).flatMap(batch => {
    const finished = Date.parse(batch.finishedAt ?? '');
    return Number.isFinite(finished) && finished > +d.now - 3_600_000 && finished <= +d.now ? batch.outcomes ?? [] : [];
  });
  const measures = new Map<string, { count: number; minutes: number }>();
  for (const row of windowRows) if (row.inboxCase) {
    const m = measures.get(row.inboxCase) ?? { count: 0, minutes: 0 };
    m.count++;
    if (typeof row.wallMin === 'number' && Number.isFinite(row.wallMin) && row.wallMin >= 0) m.minutes += row.wallMin;
    measures.set(row.inboxCase, m);
  }
  for (const [id, m] of measures) if (clock() < end) try { markFleetMass(dirname(dirname(d.dir)), id, +d.now, m.count, windowRows.length, m.minutes); }
  catch (error) { event(d, { kind: 'failure-inbox-mass-failed', case: id, why: String(error).slice(0, 200) }); }
  const { unnamed, maxWords } = loadCausePolicy();
  const cases = new Map<string, typeof unheard>();
  for (const failure of unheard) {
    // Lost outcomes have a separate RUN-DOCTOR intake; retain their existing unnamed letter.
    const id = failure.row.inboxCase ?? (failure.row.class === 'lost' ? `lost:${failure.batch.id}:${failure.row.goal}` : undefined);
    if (!id) continue;
    const group = cases.get(id) ?? [];
    group.push(failure); cases.set(id, group);
  }
  for (const [id, group] of cases) {
    const lines = group.map(({ batch, row }) => {
      const at = lastWordAt(row.reason), then = at && d.ports.cleanersAt?.(batch.host, at);
      return `- ${row.goal} · ${batch.host} · ${batch.id}: ${row.reason.replace(/\s+/g, ' ').slice(-maxWords)}${then ? ` · ${then}` : ''}`;
    });
    let mailed = false, mailError: string | undefined;
    try {
      mailed = !!d.ports.mail?.(`fleet-failure-case:${id}`, d.policy.cards.from, unnamed.owner,
        `[FLEET-CONDUCTOR · case ${id} · ${group.length} failure(s) without a known cause] ${unnamed.action} (graphs/policies/fleet-failure-causes.yaml).\n${lines.join('\n')}`, true);
    } catch (e) { mailError = String(e).slice(0, 200); }
    event(d, { kind: 'failure-unnamed', owner: unnamed.owner, mailed, ...(mailError ? { mailError } : {}), failures: group.map(u => ({ batch: u.batch.id, goal: u.row.goal })) });
    if (mailed) for (const { row } of group) row.told = true;
  }
}

const isWorkspaceRefusal = (summary: string | undefined): boolean =>
  !!summary && summary.includes('workspace-requires-child-harness') && !summary.includes('subagent result not exported');

function handleWorkspaceRefusal(d: ConductorDeps, g: GoalRow, host: string, retryMax: number): void {
  g.childHarnessRefusals = (g.childHarnessRefusals ?? 0) + 1;
  g.isolationLevel = 'L3';
  g.childNext = true;
  g.progressAt = d.now.toISOString();
  if (g.childHarnessRefusals <= retryMax) {
    g.status = 'verified';
    g.why = `workspace-requires-child-harness: placed again with a child harness (${g.childHarnessRefusals}/${retryMax})`;
    event(d, { kind: 'workspace-requires-child-harness', cell: g.id, host, attempt: g.childHarnessRefusals, status: g.status });
    return;
  }
  g.status = 'card';
  g.cls = 'workspace-requires-child-harness';
  g.why = `workspace-requires-child-harness: refused ${g.childHarnessRefusals} times — stopped`;
  event(d, { kind: 'workspace-requires-child-harness', cell: g.id, host, attempt: g.childHarnessRefusals, status: g.status, cause: 'workspace-requires-child-harness' });
  if (g.askRunId) endAsked(d, g, 'failed', g.why, null);
}

/** `only` = the refill's harvest: just these ended batches, none of the sweeps. */
export function nodeHarvest(d: ConductorDeps, noticeHost?: string, only?: ReadonlySet<string>): Out {
  const l = readLedger(d), whole = !noticeHost && !only;
  const causePolicy = loadCausePolicy();
  if (whole && d.harvestRoute && !('error' in d.harvestRoute)) {
    const paths = d.harvestRoute.paths, rows = readHarvestRows(paths);
    // HARVEST-ASKS-ONLY-WHAT-LANDED: 12-24, 249 claims of three days had each its own question to GitHub in every round, two and a half minutes under
    // the ledger's lock and half of HQ's questions for the hour. Main says by itself which PRs landed; GitHub is asked once for the
    // head of those, and a second time when it names another head than the claim: just after a merge its answer can still be the older one.
    const landed = new Set<string>(), other = new Set<string>();
    for (const r of rows) if (r.harvester === 'fleet') { const key = `${r.pr}:${r.head}`; if (r.event === 'landed' || (r.event === 'landed-other-head' && other.has(key))) landed.add(key); else if (r.event === 'landed-other-head') other.add(key); }
    const claims = rows.filter(r => r.harvester === 'fleet' && r.event === 'claim' && r.granted && r.head);
    for (const r of claims) {
      const key = `${r.pr}:${r.head}`;
      if (landed.has(key) || d.ports.mergedOnMain?.(r.pr) === false) continue;
      let view: ReturnType<ConductorPorts['prView']>;
      try { view = d.ports.prView(r.pr); } catch { continue; }
      if (view?.state !== 'MERGED') continue;
      appendHarvestRow(paths, { at: d.now.toISOString(), event: view.head === r.head ? 'landed' : 'landed-other-head', harvester: 'fleet', pr: r.pr, head: r.head });
      landed.add(key);
    }
  }
  reconcileLaunchingBatches(d, l);
  // Retry failed comments during harvest as well as on PR-book ticks.
  if (whole) for (const b of Object.values(l.batches)) for (const [id, p] of Object.entries(b.proposals ?? {})) {
    if (p.proposalPr && !l.proposalSweep?.rows[p.proposalPr]?.closed && p.commented === false && postProposalComment(d, p, b.repairHeads?.[id] ?? '')) event(d, { kind: 'foreign-pr-comment-retried', cell: id, pr: p.pr });
    if (b.state === 'placed' || p.headMovedCommented === false) {
      const owner = d.ports.prView(p.pr);
      if (owner) reportForeignHeadMoved(d, b, id, p, owner.head);
    }
  }
  const batchYields: Array<ReturnType<typeof batchYield>> = [];
  const harvested: string[] = []; const failures: string[] = []; const refused: string[] = []; const queued: number[] = [];
  for (const g of Object.values(l.goals)) if (g.status === 'outer-check') {
    g.clockOuterSince ??= d.now.toISOString();
    const row = g.clockHead ? l.pregates[String(g.clockHead.pr)] : undefined;
    const running = !!(row?.clockGoal?.id === g.id && (row.state === 'running' || row.clockReservation)) || isShipTicketLive(g.ship?.ticket, shipNowMs(d), d.policy.ship.ticketStaleSec);
    if (!running && minutesSince(d.now, g.clockOuterProgressAt ?? g.clockOuterSince) * 60 > d.policy.pregate.timeoutSec * d.policy.placement.retryMax) {
      if (row?.clockGoal?.id === g.id) { row.state = 'error'; row.why = 'clock outer check timed out without progress'; delete row.clockGoal; }
      const local = g.clockLocal && g.ship ? `; saved work ${g.ship.host}:${g.ship.branch} commit ${g.clockLocal.head}` : '';
      clockSpent(d, l, g, `outer check timed out without progress${local}`); delete g.clockLocal; delete g.ship;
    } else queueClockCheck(d, l, g, queued);
  }
  if (whole) {
    takeQueuedGoals(d, l); adoptMissions(d, l);
    const sceneBudget = { remaining: d.policy.sceneFollowup.readMaxPerHarvest };
    for (const g of Object.values(l.goals)) if (g.kind === 'implement' && g.status === 'done') queueSceneFollowup(d, l, g, sceneBudget);
  }
  else if (noticeHost) for (const r of Object.values(l.pregates)) {
    if (r.state === 'running' && r.host === noticeHost) interruptPregate(d, r);
  }
  // A carded goal whose stored summary already names the PR its graph opened (harvested before graphOpenedPrOf) is a result, not a card.
  if (whole) for (const g of Object.values(l.goals).filter(x => x.status === 'carded' && x.summary)) {
    const cr = graphOpenedPrOf(g.summary ?? '', g, isCellGoal(d, g));
    if (cr?.pr) { event(d, { kind: 'reharvested', cell: g.id, pr: cr.pr, from: g.cls ?? null }); queuePregate(d, l, g, cr, queued); continue; }
    // SPOT-SHIP-VIA-HQ: a carded goal from a preemptible host whose summary names a branch it left there (and never shipped) → ship it
    if (!g.ship && g.host && markShip(d, g, g.host)) event(d, { kind: 'ship-found', cell: g.id, host: g.host, branch: g.ship!.branch, from: g.cls ?? null });
  }
  let replacements = 0;
  let live: Set<string> | null;
  try { live = noticeHost ? null : new Set(d.ports.hosts(d.policy.placement.purpose)); } catch { live = null; }   // unknown = no batch is called lost
  const views: PrViews = new Map();
  // Batches whose host started nothing for them. Judged after every batch is read (below).
  const faults: Array<{ batch: BatchRow; why: string; known: boolean }> = [];
  if (whole) renewLeases(d, l);
  /** A new body may start only when the old one is known to be gone. */
  const mayStillRun = (b: BatchRow): boolean => {
    const why = oldBodyUnconfirmed(d, b);
    if (why) event(d, { kind: 'old-body-unconfirmed', batch: b.id, host: b.host, goals: b.goals, why });
    return why !== null;
  };
  for (const b of Object.values(l.batches).filter(x => x.state === 'placed' && (!only || only.has(x.id)))) {
    if (b.launching) continue;
    if (urgentWaits(d)) break;   // the rest is read in the next run
    if (noticeHost && (b.host !== noticeHost || b.adopted)) continue;
    if (!noticeHost && !b.gateway && !b.adopted && !b.unread && d.ports.drain?.(b.host)?.signal === 'interrupt') continue; // checkpoint owns this handoff · a result that waits for GitHub stays here
    if (b.adopted) {
      harvestAdopted(d, l, b, harvested);
      if (b.state === 'harvested') {
        delete b.failuresTold;
        b.outcomes = harvestOutcomes(b, l.goals, b.goals.map(id => ({ id, state: l.goals[id]?.status === 'done' ? 'done' : 'failed', summary: l.goals[id]?.summary ?? '' })), d.policy, d.now);
        event(d, { kind: 'batch-harvested', batch: b.id, host: b.host, envelopes: b.outcomes.length, outcomes: b.outcomes, ...(isTriageOnlyBatch(b, l.goals) ? { triageOnly: true } : {}) });
      }
      continue;
    }   // MISSION-AUTO-HARVEST: a supervisor's mission
    // FLEET-SPOT-IDLE-LOST-BATCH: the host left the placement purpose (a reclaimed spot) long ago — the batch is gone with it; its goals
    // are placed again without an attempt (a host fault) and the host is never read again
    if (!b.splitPending && !b.gateway && live && !live.has(b.host) && minutesSince(d.now, b.at) > d.policy.placement.lostAfterMin &&
        !(b.proofRequest && d.ports.proofAllowed?.(b.host))) {
      if (mayStillRun(b)) continue;
      b.state = 'lost'; b.finishedAt = b.lostAt = d.now.toISOString();
      delete b.failuresTold;
      b.outcomes = harvestOutcomes(b, l.goals, [], d.policy, d.now, 'host lost before envelope collection');
      event(d, { kind: 'batch-harvested', batch: b.id, host: b.host, envelopes: 0, outcomes: b.outcomes, ...(isTriageOnlyBatch(b, l.goals) ? { triageOnly: true } : {}) });
      if (b.executionPath === 'mission') b.finishedAt = d.now.toISOString();
      for (const id of b.goals) { const g = l.goals[id]; if (g && g.status === 'placed' && g.batch === b.id) infraRequeue(d, l, g, b.host, 'host gone from placement'); }
      event(d, { kind: 'batch-lost', batch: b.id, host: b.host, ageMin: Math.round(minutesSince(d.now, b.at)) });
      continue;
    }
    let text: ReturnType<ConductorPorts['readBatch']>, missionBrainOf: CapsuleBrain | null = null;
    if (b.splitPending) text = b.splitPending;
    else if (b.executionPath === 'mission' && !b.gateway) {
      const answer = missionAhead(d.ahead, b) ?? d.ports.readMission?.(b.host, b.id, b.missionId) ?? { unreachable: 'mission status port unavailable' };
      const mission: MissionRead = 'unreachable' in answer && b.unread?.said ? { status: 'done', id: b.missionId ?? undefined, summary: b.unread.said } : answer;
      if (noticeHost && !('status' in mission && mission.status === 'done')) continue; // unfinished: the checkpoint of that server hands it over
      if ('status' in mission && mission.status !== 'failed' &&
          (b.missionVerifiedAt === null || !b.missionId) && (mission.id ?? b.missionId)) {
        b.missionId = mission.id ?? b.missionId;
        b.missionVerifiedAt = d.now.toISOString();
        event(d, { kind: 'placed', host: b.host, batch: b.id, executionPath: 'mission', missionId: b.missionId, goals: b.goals });
        for (const id of b.goals) {
          const g = l.goals[id];
          if (g?.kind === 'main-red') g.mainRedLaunchedAt ??= d.now.toISOString();
        }
      }
      if ('unreachable' in mission) text = mission;
      else if (mission.status === 'running') {
        b.missionId = mission.id ?? b.missionId;
        b.lastReplyAt = mission.lastReplyAt ?? b.lastReplyAt;
        b.heardAt = d.now.toISOString();
        delete b.silentTicks;
        if (mission.shipping) {
          if (!b.shipping) event(d, { kind: 'mission-ship-waits', host: b.host, batch: b.id, missionId: b.missionId });
          b.shipping = true;
          continue;
        }
        delete b.shipping;
        if (minutesSince(d.now, b.at) < d.policy.yield.missionDeadlineMin) continue;
        if (!d.ports.cancelMission?.(b.host, b.id, b.missionId)) {
          event(d, { kind: 'mission-cancel-deferred', host: b.host, batch: b.id, missionId: b.missionId });
          continue;
        }
        event(d, { kind: 'mission-cancelled', host: b.host, batch: b.id, why: 'mission deadline exceeded' });
        text = JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: b.goals[0], state: 'failed', summary: 'mission deadline exceeded' }] });
      } else if ((mission as { status?: string }).status === 'cancelled') {
        const reason = `officially cancelled on ${b.host}: ${(mission as { summary?: string }).summary ?? ''}`;
        b.state = 'harvested'; b.finishedAt = d.now.toISOString(); harvested.push(b.id);
        for (const id of b.goals) {
          const g = l.goals[id];
          if (!g || g.batch !== b.id || g.status !== 'placed') continue;
          g.status = 'verified'; g.summary = reason; g.why = 'Officially cancelled; ready to place again'; g.progressAt = d.now.toISOString();
        }
        b.outcomes = b.goals.map(goal => ({ goal, class: 'cancelled', reason, wallMin: null, peakRssMb: null, body: 'child-harness' }));
        event(d, { kind: 'batch-harvested', batch: b.id, host: b.host, outcomes: b.outcomes, ...(isTriageOnlyBatch(b, l.goals) ? { triageOnly: true } : {}) });
        continue;
      } else {
        // The mission named its PR and HQ itself could not read GitHub: the work stays with the batch until HQ can (12-22: 13 PRs in one
        // hour became failed goals; at 20:00 four more, behind a rate limit).
        const claimed = mission.status === 'done' ? missionResult(mission.summary, b, b.goals[0]!) : null;
        if (claimed?.pr && prUnread(d, b, b.goals[0]!, claimed.pr, views, mission.summary)) continue;
        missionBrainOf = missionBrainRan(d, b, mission);
        // no memory seat there in time: the mission's agent never started, so the goal goes to another host and no try is counted
        const turnedAway = mission.status === 'failed' && NO_SEAT.test(mission.summary);
        text = JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: b.goals[0], state: turnedAway ? 'refused' : mission.status, summary: mission.summary, ...(mission.untyped ? { untyped: mission.untyped } : {}), ...(turnedAway ? { refusal: 'slot-timeout' } : {}), ...(mission.testedGreen ? { testedGreen: true } : {}) }] });
      }
    } else { const early = batchAhead(d.ahead, b); text = early === undefined ? d.ports.readBatch(b.host, b.id, b.gateway) : early; }
    if (noticeHost) {
      const result = typeof text === 'string' && parseBatchOut(text);
      if (!result) continue;
      const completed = result.envelopes.filter(e => e.state === 'done' && b.goals.includes(e.id)
        && l.goals[e.id]?.batch === b.id && l.goals[e.id]?.status === 'placed');
      if (!completed.length) continue;
      // Keep unfinished lanes on the original batch so checkpointPass still owns their work.
      text = JSON.stringify({ envelopes: completed.map(e => ({ ...e, ...(e.brainRan ? { selectedBrain: { name: e.brainRan } } : {}), ...(e.answered ? { answeredBy: [b.brain ?? {}] } : {}) })) });
    }
    // FLEET-BATCH-LIVENESS (12-07 00:0x: msb1 batch 6122 had no process yet stayed `placed` · jzey 6125 never answered — both waited
    // for lost_after_min 180): a host that does not answer placement.unreachable_ticks harvest ticks in a row loses the batch now
    if (text !== null && typeof text === 'object' && 'unreachable' in text) {
      b.silentTicks = (b.silentTicks ?? 0) + 1;
      // SPOT-WORK-CHECKPOINT-TO-HQ: a silent host under a going-away fact is the reclaim itself — lost now (its checkpoint is on HQ)
      const reclaimed = b.executionPath !== 'mission' && d.ports.goingAway?.(b.host) === true;
      if (b.silentTicks < d.policy.placement.unreachableTicks && !reclaimed) continue;
      if (b.executionPath === 'mission' && !b.gateway) {
        if (b.silentTicks === d.policy.placement.unreachableTicks) {
          event(d, { kind: 'mission-unreachable', batch: b.id, host: b.host, why: text.unreachable.slice(0, 160) });
        }
        const g = l.goals[b.goals[0]!];
        if (!live?.has(b.host) || b.goals.length !== 1 || !g || g.status !== 'placed' || g.batch !== b.id || g.askRunId) continue;
        const signal = (reason: string) => {
          if (b.immuneSignal === reason) return;
          const sent = handoff(d, b.id, reason);
          if (sent) b.immuneSignal = reason;
          event(d, { kind: 'immune-handoff', antigen, batch: b.id, host: b.host, reason, sent });
        };
        let guard;
        try {
          if (!stoppedDuring(d, b)) continue;
          guard = replacementGuard(d, l, b, replacements);
        } catch { signal('Unreadable host recovery evidence'); continue; }
        if (!guard.allow) { signal(guard.reason); continue; }
        const detectedAt = d.now.toISOString();
        b.state = 'lost'; b.finishedAt = b.lostAt = detectedAt;
        b.replacementAttempted = true;
        delete b.failuresTold;
        b.outcomes = harvestOutcomes(b, l.goals, [], d.policy, d.now, 'host lost before envelope collection');
        event(d, { kind: 'batch-harvested', batch: b.id, host: b.host, envelopes: 0, outcomes: b.outcomes, ...(isTriageOnlyBatch(b, l.goals) ? { triageOnly: true } : {}) });
        replacements++;
        if (infraRequeue(d, l, g, b.host, antigen) === 'verified') {
          g.replacement = { source: b.host, batch: b.id, detectedAt, memory: guard.memory };
        } else signal('Infrastructure retries exhausted');
        event(d, { kind: 'batch-lost', antigen, batch: b.id, host: b.host, detectedAt, memory: guard.memory });
        continue;
      }
      if (mayStillRun(b)) continue;
      b.state = 'lost'; b.finishedAt = b.lostAt = d.now.toISOString();
      delete b.failuresTold;
      b.outcomes = harvestOutcomes(b, l.goals, [], d.policy, d.now, 'host lost before envelope collection');
      event(d, { kind: 'batch-harvested', batch: b.id, host: b.host, envelopes: 0, outcomes: b.outcomes, ...(isTriageOnlyBatch(b, l.goals) ? { triageOnly: true } : {}) });
      for (const id of b.goals) { const g = l.goals[id]; if (g && g.status === 'placed' && g.batch === b.id) infraRequeue(d, l, g, b.host, `host silent ${b.silentTicks} ticks`); }
      event(d, { kind: 'batch-lost', batch: b.id, host: b.host, ageMin: Math.round(minutesSince(d.now, b.at)), why: `unreachable ${b.silentTicks} ticks · ${text.unreachable.slice(0, 160)}` });
      continue;
    }
    if (b.silentTicks) delete b.silentTicks;
    if (text === null) continue;   // still running
    const died = typeof text === 'object' ? (text as { died: string }).died : null;
    if (died === null && !(text as string).trim()) continue;
    const out = died !== null ? { slots: 0, envelopes: [] } : parseBatchOut(text as string);
    if (died !== null) event(d, { kind: 'batch-died', batch: b.id, host: b.host, detail: died.slice(0, 300) });
    if (!out) {
      b.state = 'unreadable'; b.finishedAt = d.now.toISOString();
      delete b.failuresTold;
      b.outcomes = harvestOutcomes(b, l.goals, [], d.policy, d.now, 'batch output unreadable');
      event(d, { kind: 'batch-harvested', batch: b.id, host: b.host, envelopes: 0, outcomes: b.outcomes, ...(isTriageOnlyBatch(b, l.goals) ? { triageOnly: true } : {}) });
      for (const id of b.goals) { const g = l.goals[id]; if (g) { g.status = 'card'; g.why = `batch ${b.id} output unreadable`; } }
      event(d, { kind: 'batch-unreadable', batch: b.id, host: b.host });
      continue;
    }
    // Only receipt names are evidence of a brain that ran; the requested brain is not.
    if (b.executionPath !== 'mission' || b.gateway) {
      const seenReceipts = new Set<string>();
      const names = new Set(b.brainRan ? b.brainRan.split(', ') : []);
      for (const e of out.envelopes) {
        const g = l.goals[e.id];
        if (!g || g.batch !== b.id || !b.goals.includes(e.id) || seenReceipts.has(e.id) || g.status !== 'placed' || g.takenBack) continue;
        seenReceipts.add(e.id);
        const name = e.brainRan?.trim();
        if (name) names.add(name);
      }
      if (names.size) b.brainRan = [...names].join(', ');
    }
    // A refusal is admission infrastructure, not evidence about the goal's execution yield.
    const preflight: Record<string, string> = {};
    if (b.executionPath !== 'mission') {
      const diedClass = died !== null ? capsulePreflightClass(died) : null;
      for (const id of b.goals) {
        const g = l.goals[id];
        if (!g || g.batch !== b.id || g.status !== 'placed') continue;
        const e = out.envelopes.find(e => e.id === id);
        const cls = diedClass ?? (e?.state === 'refused' ? capsulePreflightClass(e.summary) : null);
        if (!cls) continue;
        preflight[id] = cls;
        if (e) { g.stage = e.stage; g.reason = e.reason; g.owner = e.owner; }
        g.status = 'verified'; g.why = `capsule preflight refused: ${e?.summary ?? died}`;
        // The text was refused, not the host: the second time in the same words it is written again, and after that a card says so
        // (12-24 01:46: one goal went to four servers in ten minutes with the same text, and no try was counted).
        if (cls !== 'launch-contract-refused' && cls !== 'goal-lint') delete g.textRefused;
        else if (g.textRefused?.why !== g.why) g.textRefused = { why: g.why, rewritten: g.textRefused?.rewritten ?? false };
        else if (!g.textRefused.rewritten && dropGoalText(d, g, true)) {
          g.status = 'routed'; g.textRefused = { why: g.why, rewritten: true };
          event(d, { kind: 'refused-text-rewritten', cell: g.id, cls, why: g.why });
        } else { g.status = 'card'; g.cls = 'needs-contract'; g.summary = g.why.slice(0, 600); delete g.textRefused; }
        g.progressAt = d.now.toISOString();
      }
      if (Object.keys(preflight).length) {
        const firstRefusal = !b.preflightRefused;
        b.preflightRefused = { ...b.preflightRefused, ...preflight };
        if (firstRefusal) event(d, { kind: 'capsule-preflight-refused', batch: b.id, host: b.host, class: [...new Set(Object.values(preflight))].join(','), goals: preflight });
        if (b.goals.every(id => b.preflightRefused?.[id])) {
          b.state = 'refused'; b.finishedAt = d.now.toISOString(); refused.push(b.id);
          delete b.failuresTold;
          b.outcomes = harvestOutcomes(b, l.goals, out.envelopes, d.policy, d.now, died ?? 'no envelope: batch refused');
          event(d, { kind: 'batch-harvested', batch: b.id, host: b.host, ...(b.brainRan ? { brainRan: b.brainRan } : {}), envelopes: out.envelopes.length, outcomes: b.outcomes, ...(isTriageOnlyBatch(b, l.goals) ? { triageOnly: true } : {}) });
          continue;
        }
      }
    }
    // BODY-ENVIRONMENT-ERROR: nothing was measured about these goals — no attempt, no yield row, one alert a day per kind of body. A
    // subagent goal goes on in a heavier body; a mission starts from the pad's own shell, so there the pad is what is wrong.
    const environment = environmentErrors(b, died, out.envelopes, d.policy.environment);
    // DEAD-CHILD-NOT-IMPLEMENTED: once per goal, on another brain or another server. The second time it is a failure with its own words.
    const gone = new Set(out.envelopes.filter(e => !environment.has(e.id) && l.goals[e.id]?.batch === b.id && !l.goals[e.id]!.brainGone && brainGone(e)).map(e => e.id));
    for (const id of gone) {
      const g = l.goals[id]!, e = out.envelopes.find(x => x.id === id)!;
      g.brainGone = true; g.summary = keepBothEnds(e.summary);
      keepBodyEnd(d, id, e.summary);
      g.failedBrain = b.executionPath !== 'mission' && e.brainRan ? (b.brain ? workedBrain(b.brain, e.brainRan) : null) : undefined;
      recordFailedGoalBrain(g, b, 'brain-call-failed', d.policy, payerOf);
      if (!g.triedHosts.includes(b.host)) g.triedHosts.push(b.host);
      environment.set(id, 'its brain went away before it changed anything');
    }
    if (environment.size) {
      const [id0, why0] = [...environment][0]!;
      for (const [id, why] of environment) {
        delete b.goalKinds?.[id]; delete b.scheduler?.[id];
        const g = l.goals[id]; if (!g || g.batch !== b.id || g.status !== 'placed') continue;
        const receipt = out.envelopes.find(e => e.id === id);
        if (receipt) { g.stage = receipt.stage; g.reason = receipt.reason; g.owner = receipt.owner; }
        if (b.executionPath === 'subagent') { g.isolationLevel = 'L3'; g.notLight = `a light body could not run it: ${why}`; }
        if (died !== null && !g.triedHosts.includes(b.host)) g.triedHosts.push(b.host);
        g.status = 'verified'; g.cls = 'environment'; g.progressAt = d.now.toISOString();
        g.why = `environment error on ${b.host}: ${why} — waits to be placed again (attempt not counted)`;
      }
      if (b.executionPath === 'mission' && !gone.has(id0)) holdHost(d, l, b.host, `environment: ${why0}`);
      else if (died !== null) faults.push({ batch: b, why: died, known: false }); // judged with the host's other batches below
      const body = b.executionPath === 'capsule' ? 'child harness' : b.executionPath ?? 'fleet';
      event(d, { kind: 'environment-error', batch: b.id, host: b.host, body, goals: [...environment.keys()], why: why0,
        said: (died ?? out.envelopes.find(e => e.id === id0)?.summary ?? '').slice(0, 300) });
      d.ports.mail?.(`fleet-environment:${body}:${d.now.toISOString().slice(0, 10) /* source: #1535, ISO date length */}`, d.policy.cards.from, d.policy.cards.to, `[FLEET-CONDUCTOR] ${environment.size} ${body} goal(s) on ${b.host} had no working environment (${b.id} · ${id0}: ${why0}) — not counted; the launch path of that body needs a repair`);
      if (environment.size === b.goals.length) {
        b.state = 'refused'; b.finishedAt = d.now.toISOString(); refused.push(b.id);
        delete b.failuresTold;
        b.outcomes = harvestOutcomes(b, l.goals, out.envelopes, d.policy, d.now, died ?? undefined, environment);
        event(d, { kind: 'batch-harvested', batch: b.id, host: b.host, ...(b.brainRan ? { brainRan: b.brainRan } : {}), envelopes: 0, outcomes: b.outcomes, ...(isTriageOnlyBatch(b, l.goals) ? { triageOnly: true } : {}) });
        continue;
      }
    }
    // FLEET-SLOTS0-WITH-ENVELOPES (OP 12-12 20:0x KST): the batch plan may read slots 0 at start (load from the host's other batch) and
    // still launch every lane — aws2 fc-202612120945-101591 «slots 0 · launched 10 of 10 · failed 10» · fc-202612120737-11547 «slots 0 ·
    // launched 1 of 1» ran 160 min. Those were read as «nothing ran»: 11 goals re-placed with their results dropped and aws2 held
    // 11 times. Nothing ran only when every envelope is `refused` (or none was written); a launched lane is harvested like any batch.
    // FLEET-LAUNCH-DOOR: every goal was turned away by the host (an old build, no room) — the same answer, whatever the slot count said. A goal without an answer may be running, so it is not placed again here.
    const turnedAway = b.goals.length > 0 && b.goals.every(id => out.envelopes.some(e => e.id === id)) && out.envelopes.every(e => e.state === 'refused' && launchElsewhere(e.refusal));
    if (turnedAway || out.slots === 0 && out.envelopes.every(e => e.state === 'refused')) {   // the host had no slot — nothing ran: place the same goals again on the next host
      b.state = 'refused'; b.finishedAt = d.now.toISOString(); refused.push(b.id);
      delete b.failuresTold;
      b.outcomes = harvestOutcomes(b, l.goals, out.envelopes, d.policy, d.now, died ?? 'no envelope: batch refused');
      event(d, { kind: 'batch-harvested', batch: b.id, host: b.host, ...(b.brainRan ? { brainRan: b.brainRan } : {}), envelopes: out.envelopes.length, outcomes: b.outcomes, ...(isTriageOnlyBatch(b, l.goals) ? { triageOnly: true } : {}) });
      // FLEET-INFRA-FAILURE-NO-ATTEMPT · FLEET-SPOT-IDLE-LOST-BATCH: a host with no slot is the host's state, never the goal's — no
      // attempt is spent (12-06 mbp refused 4 batches in 2 h at load 0.8/core, each one burning an attempt of 6 goals) and the host
      // leaves placement for infra_failure.host_cooldown_min, so the next tick places on a host with room
      const hostFault = died !== null ? infraFailureOf(died, d.policy) : null;
      const infra = hostFault ?? died ?? hostRefusal(turnedAway ? out.envelopes : []);
      const prelaunch = died !== null && d.policy.infraFailure.noHoldPatterns.some(pattern => pattern.test(died));
      if (died !== null && !prelaunch && b.executionPath === 'subagent') {
        b.state = 'lost'; b.finishedAt = b.lostAt = d.now.toISOString();
        event(d, { kind: 'subagent-parent-lost', batch: b.id, host: b.host, goals: b.goals });
      }
      for (const id of b.goals) {
        const g = l.goals[id]; if (!g) continue;
        const receipt = out.envelopes.find(e => e.id === id);
        if (receipt) { g.stage = receipt.stage; g.reason = receipt.reason; g.owner = receipt.owner; }
        if (prelaunch) {
          g.status = 'verified';
          g.why = `batch ${b.id} died before launch on ${b.host}; ready to place again`;
        } else if (receipt?.state === 'refused' && isWorkspaceRefusal(receipt.summary)) {
          handleWorkspaceRefusal(d, g, b.host, causePolicy.workspaceRefusalRetryMax);
        } else if (died !== null && !hostFault && g.status === 'placed' && g.batch === b.id
          && goOn(d, l, Object.assign(g, { summary: `body process died: ${died}`.slice(0, 600), failedBrain: undefined }))) {
          g.triedHosts = [...new Set([...g.triedHosts, b.host])];
        } else {
          // The server's fault takes no try and blames no brain, but the work of its body is as real as any other: save it for the next host.
          if (died !== null && g.status === 'placed' && g.batch === b.id) saveFromFailed(d, g, b, infra);
          infraRequeue(d, l, g, b.host, infra, false);
          if (turnedAway) endRefusedAsk(d, g, b.host, infra);
        }
      }
      const onlyWorkspaceRefusal = out.envelopes.length > 0 && out.envelopes.every(e => e.state === 'refused' && isWorkspaceRefusal(e.summary));
      if (!prelaunch && !onlyWorkspaceRefusal) faults.push({ batch: b, why: infra, known: hostFault !== null });
      if (prelaunch) event(d, { kind: 'batch-died-prelaunch', batch: b.id, host: b.host });
      // The host's own words, so «refused» can be read without opening the host (12-22: 14 child-harness batches refused with no reason written).
      const said = died ?? out.envelopes.find(e => e.summary)?.summary ?? 'no slot and no words from the host';
      event(d, { kind: 'batch-refused', batch: b.id, host: b.host, body: b.executionPath ?? 'capsule', why: said.slice(0, 300) });
      continue;
    }
    let splitRetry = false;
    b.state = 'harvested'; b.finishedAt = d.now.toISOString(); harvested.push(b.id);
    const rawEnvelopes: unknown[] = died === null ? JSON.parse((text as string).slice((text as string).indexOf('{'))).envelopes : [];
    const completed = completedGoals(d, b.goals.flatMap(id => l.goals[id] ? [l.goals[id]!] : []), true);
    const seen = new Set<string>();
    const yieldRows: Array<{ pr: number | null; summary: string }> = [];
    for (const e of out.envelopes) {
      const g = l.goals[e.id];
      if (!g || g.batch !== b.id || !b.goals.includes(e.id) || seen.has(e.id) || (b.splitPending && g.status !== 'placed')) continue;
      if (g.takenBack && g.status === 'verified') continue;   // it goes on elsewhere: a late word of its first body is not a second result
      seen.add(e.id);
      // A goal that gets one body only hands back what that body said, however it ended (the row for every other ask is written below).
      if (g.terms?.commitOnly) recordAskEnvelope(runLedgerDir(dirname(dirname(d.dir))), g, b.id, b.host, (rawEnvelopes.find(x => x && typeof x === 'object' && (x as { id?: unknown }).id === e.id) ?? e) as Record<string, unknown>);
      if (b.preflightRefused?.[e.id] || environment.has(e.id)) continue;
      // The host turned this goal away while it took others of the batch: nothing ran, so it is placed again and no try is counted.
      if (e.state === 'refused' && launchElsewhere(e.refusal)) { g.stage = e.stage; g.reason = e.reason; g.owner = e.owner; infraRequeue(d, l, g, b.host, hostRefusal([e]), false); endRefusedAsk(d, g, b.host, hostRefusal([e])); continue; }
      const measured = (rawEnvelopes.find(x => x && typeof x === 'object' && (x as { id?: unknown }).id === e.id) as { measurement?: { rss_mb?: number; body_mb?: number; minutes?: number } } | undefined)?.measurement;
      // the memory seat of its next run; the checks inside it take their own seats
      if (Number.isFinite(measured?.body_mb) && measured!.body_mb! > (g.expectedRamMb ?? 0)) g.expectedRamMb = Math.ceil(measured!.body_mb!);
      const memory = memoryStopOf(e);
      if (memory) { // the server was too small, not the goal at fault: no try is counted and its work goes along
        g.memoryStop = { host: b.host, totalMb: d.ports.batchHost?.(b.host)?.totalRamMb ?? null, mb: memory.mb, at: d.now.toISOString() };
        g.stage = e.stage; g.reason = e.reason; g.owner = e.owner; g.summary = keepBothEnds(e.summary);
        saveFromFailed(d, g, b, 'no memory left for this body');
        infraRequeue(d, l, g, b.host, 'no memory left for this body', false);
        event(d, { kind: 'memory-stop-moves-on', cell: g.id, batch: b.id, ...g.memoryStop });
        continue;
      }
      const allocation = b.scheduler?.[e.id];
      if (allocation && measured && Number.isFinite(measured.rss_mb) && measured.rss_mb! >= 0 && Number.isFinite(measured.minutes) && measured.minutes! >= 0) {
        allocation.memoryMb = measured.rss_mb!; allocation.hours = measured.minutes! / 60;
      }
      if (e.summary.includes('repair-diff-refused')) {
        const { recordFailure } = require('../failure-inbox/index.js') as typeof import('../failure-inbox/index.js');
        const normalized = e.summary.replace(/\s+/g, ' ').trim();
        const cause = repairDiffRefusedCause(normalized);
        recordFailure(normalized, {
          by: 'fleet-conductor',
          ref: `repair-diff-refused:${cause}`,
          signature: cause,
          evidence: `${e.id}: ${normalized}`,
        }, dirname(dirname(d.dir)), +d.now);
      }
      const yieldRow: { pr: number | null; summary: string } = { pr: null, summary: e.summary };
      if (!g.triage) yieldRows.push(yieldRow);
      if (g.askRunId) {
        const raw = rawEnvelopes.find(x => x && typeof x === 'object' && (x as { id?: unknown }).id === e.id);
        recordAskEnvelope(runLedgerDir(dirname(dirname(d.dir))), g, b.id, b.host, (raw ?? e) as Record<string, unknown>);
      }
      g.stage = e.stage; g.reason = e.reason; g.owner = e.owner;
      reportMission(dirname(dirname(d.dir)), b.missionId ?? b.id, d.now, e.summary);
      g.summary = keepBothEnds(e.summary);
      const last = (rawEnvelopes.find(x => x && typeof x === 'object' && (x as { id?: unknown }).id === e.id) as { reply?: unknown } | undefined)?.reply;
      keepBodyEnd(d, g.id, e.state === 'done' ? null : [e.summary, ...(typeof last === 'string' ? [last] : [])].join('\n\n'));   // the summary names one line of the answer
      const answerText = `${e.summary}\n${typeof last === 'string' ? last : ''}`;
      const target = b.gatewayRepair ?? b.repairTarget;
      const refusal = target ? refusalOf(d, g, target) : null;
      const namedCell = /proof only: ([^\s]+) asks for a repair/u.exec(refusal ?? '')?.[1];
      if (target && namedCell && answerText.includes('PROOF_ONLY_ANSWER:')) {
        let cell: ReturnType<NonNullable<ConductorPorts['proofRepairCell']>> = null;
        try { cell = d.ports.proofRepairCell?.(g.version, namedCell) ?? null; } catch { /* unread is refused */ }
        const decision = proofOnlyAnswer(answerText, namedCell, cell);
        let written = false;
        if (decision.line) try { written = d.ports.writeProofOnlyLine?.(target.pr, target.head, namedCell, decision.line) ?? false; } catch { /* retry as a refusal */ }
        const why = decision.line && !written ? 'PR body or head could not be safely updated' : decision.why;
        event(d, { kind: 'proof-only-answer', pr: target.pr, cell: namedCell, answer: decision.quote ?? '', decision: written ? 'accepted' : 'refused', why });
        if (written) { g.status = 'done'; g.why = why; g.progressAt = d.now.toISOString(); continue; }
        g.summary = `PROOF_ONLY_ANSWER refused: ${why}`;
        g.why = g.summary;
        keepBodyEnd(d, g.id, `${answerText}\n\nHeadquarters: ${g.summary}`);
      }
      g.failedBrain = b.executionPath !== 'mission' && e.brainRan ? (b.brain ? workedBrain(b.brain, e.brainRan) : null) : undefined;
      // Keep the per-goal receipt, not a possibly multi-brain batch receipt, for a later repair refusal.
      if (g.ownPrRefused) {
        const key = g.failedBrain === null ? null : g.failedBrain
          ? brainKey(g.failedBrain.payer, g.failedBrain.account)
          : b.executionPath === 'mission' ? batchBrainKey(b, payerOf) : null;
        if (key) g.repairBrain = key; else delete g.repairBrain;
      }
      if (b.executionPath !== 'mission' && e.state === 'refused' && isWorkspaceRefusal(e.summary)) {
        handleWorkspaceRefusal(d, g, b.host, causePolicy.workspaceRefusalRetryMax);
        continue;
      }
      if (b.executionPath !== 'mission' && e.state === 'refused' && (!e.refusal || e.refusal === 'no-input' || launchElsewhere(e.refusal))) {
        infraRequeue(d, l, g, b.host, g.summary || 'worker preflight refused', e.refusal !== 'no-input');
        endRefusedAsk(d, g, b.host, g.summary || 'worker preflight refused');
        continue;
      }
      // A relay's kept branch is a deliverable even when shipment was refused.
      if (g.terms?.commitOnly && !g.stopAsked && b.executionPath === 'mission') {
        const kept = refusedShipment(e.summary, d.policy);
        const line = /COMMIT_ONLY_BRANCH head=([a-f0-9]{40}) branch=([A-Za-z0-9._/-]+) repo=(\/[A-Za-z0-9._/-]+)/i.exec(e.summary);
        const oldHead = /\bhead=([a-f0-9]{40})\b/i.exec(e.summary)?.[1];
        const branch = line?.[2] ?? kept?.branch, repo = line?.[3] ?? kept?.repo, head = line?.[1] ?? oldHead;
        if (branch && repo && head && !branch.includes('..') && !repo.includes('..')) {
          g.status = 'ship'; g.ship = { host: b.host, branch, repo, expectedHead: head, tries: 0 };
          event(d, { kind: 'ship-found', cell: g.id, host: b.host, branch, head, from: 'commit-only' });
          continue;
        }
      }
      if (e.state !== 'done' && endsUnfinished(d, g, b, e.summary)) continue;
      if (e.state !== 'done') {
        const split = takeSplit(d, l, g, rawEnvelopes.find(x => x && typeof x === 'object' && (x as { id?: unknown }).id === e.id));
        if (split === 'retry') { splitRetry = true; b.splitPending = text as string; b.splitPendingAt ??= d.now.toISOString(); b.state = 'placed'; delete b.finishedAt; const i = harvested.indexOf(b.id); if (i >= 0) harvested.splice(i, 1); continue; }
        if (split) continue;
      }
      // An inbox test already green on main ends with a measured receipt, without a placeholder PR. The same words from a brain close nothing:
      // the goal goes on as unfinished, and its next launch runs the test before a brain is asked.
      const green = testGreen(e);
      if (evidenceClose(g, e) && green) {
        g.greenReceipt = 'test green ' + green.sha + ' ' + green.passed + ' pass 0 fail';
        g.status = 'done';
        g.progressAt = d.now.toISOString();
        event(d, { kind: 'failure-test-green', goal: g.id, test: redTestFile(g.contract?.red_test?.split(' > ')[0]) ?? redTestFile(redFile(g)) ?? askedFile(g), main: green.sha, passed: green.passed, evidence: g.greenReceipt });
        continue;
      }
      if (completed.has(g.id) && !childResultOf(e.summary)?.pr) {
        g.status = 'done'; g.progressAt = d.now.toISOString();
        const ended = completed.get(g.id)!;
        g.why = `not opened: ${ended.why}`;
        endedWait(g, d.now, ended.why, ended.merged);
        continue;
      }
      const way = readWay(`${typeof last === 'string' ? last : ''}\n${e.summary}`);
      if (way) event(d, { kind: 'six-ways', cell: g.id, batch: b.id, way, state: e.state });
      if (toldBuilt(d, g, e)) continue;
      if (way === 'split' && e.state !== 'done') g.rest = restLines(e.summary) ?? undefined;
      if (e.state === 'done' && !g.triage && ((b.executionPath === 'mission' ? missionResult(e.summary, b, g.id) : childResultOf(e.summary))?.pr || shipBranchOf(e.summary, d.policy))) {
        const answer = typeof last === 'string' ? last : e.summary;
        const rest = conditionRest(g, answer, repairPrOf(g.id, d.policy) !== null) ?? restLines(answer) ?? restLines(e.summary);
        if (rest) g.rest = rest;
      }
      if (g.triage) {
        const rows = e.state === 'done' && b.executionPath === 'mission' ? verdicts(e.summary, g.triage) : null;
        g.progressAt = d.now.toISOString();
        g.status = rows ? 'done' : 'failed';
        if (rows) g.verdicts = rows;
        else g.why = 'Missing or invalid PR-LEAD batch verdicts';
        event(d, { kind: 'pr-lead-triage', goal: g.id, status: g.status });
        continue;
      }
      if (e.state === 'done') versionWorked(d, b);
      const cr = b.executionPath === 'mission'
        ? missionResult(e.summary, b, g.id)
        : b.gatewayRepair && !b.gateway ? null   // HQ pushes this repair: what the body says about the pull request is not its state
        : childResultOf(e.summary) ?? graphOpenedPrOf(e.summary, g, isCellGoal(d, g));
      const repairPr = repairPrOf(g.id, d.policy);
      // A resumed mission may report a new PR head; it still needs both layers of the outer check.
      if (g.clockResume && g.clockHead && b.executionPath === 'mission') {
        const view = d.ports.prView(g.clockHead.pr);
        if (e.state === 'done' && cr?.id === g.id && cr.pr === g.clockHead.pr && cr.head && view?.state === 'OPEN' &&
            view.isDraft && view.branch === g.clockHead.branch && view.head === cr.head && /^[a-f0-9]{40}$/i.test(cr.head)) {
          g.clockHead = { ...g.clockHead, head: cr.head };
          g.status = 'outer-check'; g.clockOuterSince = g.clockOuterProgressAt = d.now.toISOString(); delete g.clockResume; delete g.clockResumeAt;
          delete l.pregates[String(cr.pr)];
          queueClockCheck(d, l, g, queued);
        } else {
          const same = view?.state === 'OPEN' && view.isDraft && view.branch === g.clockHead.branch && view.head === g.clockHead.head;
          if (same) clockRetry(d, l, g, 'resume did not deliver from the saved head');
          else { g.status = 'outer-check'; clockPrState(d, l, g, l.pregates[String(g.clockHead.pr)]); }
          event(d, { kind: 'clock-resume-unverified', cell: g.id, pr: b.goals.length ? (g.pr ?? null) : null });
        }
        continue;
      }
      const localClock = /CHILD_CLOCK_LOCAL goal=([A-Za-z0-9._-]+) head=([a-f0-9]{40}) branch=([A-Za-z0-9._/-]+)/i.exec(e.summary);
      if (e.state === 'continue' && localClock && localClock[1] === g.id && b.ship && !repairPr && !b.proposals?.[g.id] && !localClock[3]!.includes('..')) {
        g.status = 'outer-check'; g.clockOuterSince = g.clockOuterProgressAt = d.now.toISOString(); g.clockLocal = { head: localClock[2]!, branch: localClock[3]! };
        g.ship = { host: b.host, branch: localClock[3]!, tries: 0 };
        g.why = 'saved head awaits transfer to its draft PR';
        event(d, { kind: 'clock-local-awaits-transfer', cell: g.id, host: b.host, ...g.clockLocal });
        continue;
      }
      const clock = /CHILD_CLOCK_CONTINUE pr=(\d+) head=([a-f0-9]{40}) branch=([A-Za-z0-9._/-]+)/i.exec(e.summary);
      if ((e.state === 'continue' || e.state === 'timeout') && clock && !repairPr && !b.proposals?.[g.id]) {
        const pr = Number(clock[1]), head = clock[2]!, branch = clock[3]!;
        if (!branch.includes('..')) {
          g.status = 'outer-check'; g.clockOuterSince = g.clockOuterProgressAt = d.now.toISOString(); g.pr = pr; g.clockHead = { head, branch, pr };
          queueClockCheck(d, l, g, queued);
          continue;
        }
      }
      if (e.state === 'done' && cr?.pr) yieldRow.pr = cr.pr;
      // FLEET-NO-PUSH-FOREIGN-PR: a proposal ends in its own draft PR on the owner's branch. The owner's PR keeps its head (checked
      // here: a moved head is reported, never hidden), gets one comment and no pregate from the fleet.
      const proposal = b.proposals?.[g.id];
      if (proposal) {
        const baseline = b.repairHeads?.[g.id];
        const owner = d.ports.prView(proposal.pr);
        if (owner && baseline && reportForeignHeadMoved(d, b, g.id, proposal, owner.head)) {
          g.summary = `FLEET-NO-PUSH-FOREIGN-PR: #${proposal.pr} head moved ${baseline.slice(0, 12)} → ${owner.head.slice(0, 12)} during the proposal · ${g.summary}`.slice(0, 600);
        }
        const view = e.state === 'done' && cr?.pr && cr.pr !== proposal.pr && cr.id === g.id ? views.get(cr.pr) ?? d.ports.prView(cr.pr) : null;
        // Older in-flight proposals were stacked on the owner. New drafts target main.
        if (view && cr?.pr && view.state === 'OPEN' && view.isDraft && view.branch === proposal.proposal && (view.base === d.policy.ship.base || view.base === proposal.branch)
          && !!cr.head && /^[0-9a-f]{7,40}$/i.test(cr.head) && view.head.startsWith(cr.head)) {
          (b.produced ??= {})[g.id] = `proposal:${cr.pr}:${proposal.pr}`;
          g.status = 'done'; g.progressAt = d.now.toISOString(); g.pr = cr.pr;
          proposal.proposalPr = cr.pr; proposal.commented = false;
          postProposalComment(d, proposal, baseline ?? '');
          event(d, { kind: 'foreign-pr-proposal', cell: g.id, pr: proposal.pr, proposalPr: cr.pr, commented: proposal.commented });
          recordGoalOutcome(l, g.id, true, undefined, d.now.toISOString(), d.policy.breaker.window);
          continue;
        }
        if (e.state === 'done') g.summary = `proposal PR could not be verified: ${g.summary}`;
      }
      if (!proposal && e.state === 'done' && cr?.pr && (b.executionPath !== 'mission' || cr.id === g.id)) {
        const needsView = b.executionPath === 'mission' || !!repairPr;
        const actual = needsView ? views.get(cr.pr) ?? d.ports.prView?.(cr.pr) : null;
        const matchesHead = !!actual && !!cr.head && /^[a-f0-9]{7,40}$/i.test(cr.head) && actual.head.startsWith(cr.head);
        let validRepair = !repairPr || (repairPr === cr.pr && !!b.repairHeads?.[g.id] && actual?.head !== b.repairHeads[g.id]);
        // LAND-REPAIR-CONFLICT-HANDOFF: a repair delivered with conflict markers left in its changed files is refused.
        const markers = repairPr && validRepair && actual?.head ? d.ports.conflictMarkers?.(cr.pr, actual.head) ?? null : null;
        if (markers?.length) {
          validRepair = false;
          event(d, { kind: 'repair-conflict-markers', cell: g.id, pr: cr.pr, head: actual!.head, files: markers.slice(0, 20), batch: b.id });
          g.summary = `LAND-REPAIR-CONFLICT-HANDOFF: delivery refused — conflict markers left in ${markers.slice(0, 5).join(', ')}${markers.length > 5 ? ` (+${markers.length - 5})` : ''} · ${g.summary}`.slice(0, 600);
        }
        if (repairPr && repairPr === cr.pr && actual?.state === 'MERGED') {
          // Landed while the body worked: with its own push that is a delivery, else there was nothing left to repair. Neither is a failure.
          const own = matchesHead && !!b.repairHeads?.[g.id] && actual.head !== b.repairHeads[g.id];
          g.status = 'done'; g.progressAt = d.now.toISOString(); delete g.rest;
          if (own) g.pr = cr.pr; else delete g.pr;
          g.why = own ? `#${repairPr} landed at ${actual.head.slice(0, 12)}` : `not opened: #${repairPr} landed at ${actual.head.slice(0, 12)} before the repair ended`;
          event(d, { kind: 'repair-landed-meanwhile', cell: g.id, pr: repairPr, head: actual.head, own, batch: b.id });
          recordGoalOutcome(l, g.id, true, undefined, d.now.toISOString(), d.policy.breaker.window);
          continue;
        }
        if (b.executionPath !== 'mission' || (actual?.state === 'OPEN' && matchesHead && validRepair)) {
          if (validRepair && (!repairPr || !!actual && (!cr.head || matchesHead))) {
            recordOutput(l, g, cr.pr, actual?.head ?? cr.head, !!repairPr);
          }
          const existing = l.pregates[String(cr.pr)];
          if (repairPr && validRepair && actual?.head && existing && existing.head !== actual.head &&
            (existing.state === 'red' || existing.state === 'error' || existing.state === 'handled')) {
            delete l.pregates[String(cr.pr)];
          }
          queuePregate(d, l, g, cr, queued);
          recordGoalOutcome(l, g.id, true, undefined, d.now.toISOString(), d.policy.breaker.window);
          continue;
        }
        g.summary = `${UNREAD_PR}${g.summary}`;
      }
      const untyped = (rawEnvelopes.find(x => x && typeof x === 'object' && (x as { id?: unknown }).id === e.id) as { untyped?: string } | undefined)?.untyped;
      if (untyped && repairPr && (proposal || b.repairTarget?.pr === repairPr)) {
        const branch = proposal ? proposal.proposal : b.repairTarget!.branch;
        g.status = 'ship'; g.ship = { host: b.host, branch, tries: 0, untyped: { head: untyped, ...(proposal ? { proposalFor: proposal.pr } : { repair: b.repairTarget! }) } };
        event(d, { kind: 'ship-found', cell: g.id, host: b.host, branch, state: e.state, from: 'types-unmeasured', head: untyped });
        continue;
      }
      // SPOT-SHIP-VIA-HQ: no PR from a preemptible host is the contract there — its branch is shipped by HQ below
      if ((b.gateway || b.executionPath !== 'mission' || (b.ship && b.missionDoor === 'native')) && markShip(d, g, b.host, b.gateway || b.ship, e.body ?? e.measurement?.driver)) { event(d, { kind: 'ship-found', cell: g.id, host: b.host, branch: g.ship!.branch, state: e.state }); recordGoalOutcome(l, g.id, e.state === 'done', e.state === 'done' ? undefined : failureShapeKey(g.summary), d.now.toISOString(), d.policy.breaker.window); continue; }
      const kept = b.executionPath === 'mission' && !b.gateway && !repairPr ? refusedShipment(e.summary, d.policy) : null;
      if (kept) {
        g.status = 'ship'; g.ship = { host: b.host, ...kept, tries: 0 };
        event(d, { kind: 'ship-found', cell: g.id, host: b.host, branch: kept.branch, state: e.state, from: 'refused-shipment' });
        continue;
      }
      if (!g.failureHistory) { g.failureHistory = []; g.failureHistoryComplete = g.attempts === 0; }
      g.failureHistory.push(g.summary);
      g.status = 'autopsy'; failures.push(g.id);
      recordGoalOutcome(l, g.id, false, failureShapeKey(g.summary), d.now.toISOString(), d.policy.breaker.window);
    }
    for (const id of b.goals) {
      const g = l.goals[id];
      if (seen.has(id) || !g || g.batch !== b.id || g.status !== 'placed') continue;
      if (noticeHost) {
        b.state = 'placed';
        delete b.finishedAt;
        continue;
      }
      g.summary = 'batch finished without an envelope for this goal';
      delete g.stage; delete g.reason; delete g.owner; // the prior attempt is not evidence for this failure
      delete g.failedBrain;   // that was the brain of an earlier body
      yieldRows.push({ pr: null, summary: g.summary });
      g.status = 'autopsy';
      failures.push(id);
      recordGoalOutcome(l, id, false, failureShapeKey(g.summary), d.now.toISOString(), d.policy.breaker.window);
    }
    if (splitRetry) continue;
    delete b.splitPending; delete b.splitPendingAt;
    delete b.failuresTold;
    b.outcomes = harvestOutcomes(b, l.goals, out.envelopes, d.policy, d.now, undefined, environment);
    // CAPSULE-BRAIN-BY-DOOR: every capsule tells the host's brain door how its brain went (the door classifies the error —
    // a task that failed on its own merits holds nothing · a missing key holds that brain on that host)
    if (b.brain && b.executionPath !== 'mission' && d.ports.brainReport) for (const e of out.envelopes) {
      const reported = ranBrain(b.brain, e.brainRan);
      if (reported.relay) continue;
      try { d.ports.brainReport(b.host, reported, e.state === 'done' ? { ok: true } : { ok: false, error: e.summary }); } catch { /* the report never blocks harvest */ }
    }
    // BRAIN-BY-NEEDS: the success rate counts only a brain the worker's receipt names and the catalog knows (a fixture brain is neither).
    // BRAIN-SUCCESS-IS-A-RESULT: «ended» is no success. A PR, a commit on its way to one, or a goal closed with evidence is. A host's fault
    // and a goal cut into pieces say nothing about the brain.
    if (b.brain && d.ports.brainWorked) for (const e of out.envelopes) {
      const g = l.goals[e.id], ran = b.executionPath === 'mission' ? missionBrainOf : !e.brainRan && e.answered ? b.brain : workedBrain(b.brain, e.brainRan);
      if (!ran || !g || g.batch !== b.id || environment.has(e.id)) continue;
      const ok = g.status === 'done' || g.status === 'ship';
      if (!ok && g.status !== 'autopsy') continue;
      try { d.ports.brainWorked(b.host, ran, ok ? { ok: true } : { ok: false, error: e.state === 'done' ? 'it ended without a result' : e.summary.slice(-300) }, b.outcomes?.find(o => o.goal === e.id)?.cause); } catch { /* never blocks harvest */ }
    }
    // FLEET-SCAFFOLD-PR-FILTER: the batch reports its yield — usable PRs / goals (scaffold-only = no PR · scaffold-partial draft = not usable)
    const triageOnly = isTriageOnlyBatch(b, l.goals);
    const y = batchYield(yieldRows);
    if (!triageOnly) batchYields.push(y);
    const realEnvelopes = out.envelopes.filter(e => !environment.has(e.id));
    event(d, { kind: 'batch-harvested', batch: b.id, host: b.host, ...(b.executionPath === 'mission' ? { brain: b.brain } : {}), ...(b.brainRan ? { brainRan: b.brainRan } : {}), envelopes: realEnvelopes.length,
      aborts: fleetAbortRows(realEnvelopes), outcomes: b.outcomes, ...(triageOnly ? { triageOnly: true } : { goals: y.goals, usablePrs: y.usable, scaffold: y.scaffold, scaffoldPartial: y.partial, yield: y.ratio }) });
  }
  // One failed launch is not a dead host: 828a sat out 20 min (12-22 13:57) for one of its eight batches while the other seven delivered.
  // A named host fault (disk, ssh, git) still holds it, whatever the others did.
  for (const { batch, why, known } of faults) {
    const others = Object.values(l.batches).filter(o => o.id !== batch.id && o.host === batch.host);
    // Nor is one dead subagent beside others that run: its seat is filled again. A second one within the cooldown, with nothing delivered, holds the host.
    // Spots only: a fixed host keeps its cooldown after a dead body.
    const alone = d.policy.yield.spotSubagentFirst && d.ports.preemptible?.(batch.host) === true && batch.executionPath === 'subagent' && others.some(o => o.state === 'placed' && o.executionPath === 'subagent')
      && !others.some(o => o.state === 'lost' && minutesSince(d.now, o.lostAt ?? o.at) < d.policy.infraFailure.hostCooldownMin);
    const works = !known && (alone || others.some(o => o.state === 'harvested' && (o.finishedAt ?? '') >= batch.at));
    if (works) event(d, { kind: 'host-fault-not-held', host: batch.host, batch: batch.id, why });
    else holdHost(d, l, batch.host, `infra: ${why}`);
  }
  settleTrials(d, l);
  saveLedger(d, l);   // FLEET-SPOT-IDLE-LOST-BATCH: what was harvested is kept even if a ship below outruns the node's bound

  if (only) {
    tellUnnamed(d, l);
    saveLedger(d, l);
    return { outcome: failures.length ? 'failures' : 'ok', harvested, refused, failures, queued };
  }
  if (!d.deferChores) takeRest(d, l);
  saveLedger(d, l);   // a piece on the board is never offered twice, whatever a ship below does
  const shipped = noticeHost ? shipNoticeHost(d, l, queued, noticeHost) : {};
  tellUnnamed(d, l);
  saveLedger(d, l);
  if (noticeHost) return { outcome: 'ok', harvested, shipped };
  const yieldTotal = batchYields.reduce((a, y) => ({ goals: a.goals + y.goals, usable: a.usable + y.usable, scaffold: a.scaffold + y.scaffold, partial: a.partial + y.partial }), { goals: 0, usable: 0, scaffold: 0, partial: 0 });
  const out = { harvested, refused, failures, queued, ...(Object.keys(shipped).length ? { shipped } : {}),
    ...(yieldTotal.goals ? { yield: { ...yieldTotal, ratio: Math.round((yieldTotal.usable / yieldTotal.goals) * 1000) / 1000 } } : {}) };
  const due = Object.values(l.goals).filter(g => g.status === 'autopsy' && g.wait?.code === 'cause-unnamed' &&
    (!g.wait.asked || +d.now - Date.parse(g.wait.at) >= d.policy.autopsy.causeUnnamedRetryHours * 60 * 60 * 1000)).map(g => g.id);
  return failures.length ? { outcome: 'failures', ...out } : due.length ? { outcome: 'cause-due', due, ...out } : harvested.length || refused.length ? { outcome: 'ok', ...out } : { outcome: 'none', ...out };
}

// ── autopsy ─────────────────────────────────────────────────────────────────────────────────────────────────────────
/** Reconcile a repair before any retry. A moved head alone is not proof that this body pushed it. */
function reconcileEndedRepair(d: ConductorDeps, l: Ledger, g: GoalRow): boolean {
  const pr = repairPrOf(g.id, d.policy);
  if (!pr) return false;
  let view: ReturnType<ConductorPorts['prView']> = null;
  try { view = d.ports.prView(pr); } catch { return false; }
  if (!view) return false;
  if (view.state === 'MERGED') {
    g.status = 'done'; g.progressAt = d.now.toISOString(); g.why = `#${pr} landed while the repair ran`;
    delete g.wait; delete g.repairCheck;
    event(d, { kind: 'repair-landed-meanwhile', cell: g.id, pr, head: view.head, batch: g.batch });
    return true;
  }
  const batch = l.batches[g.batch ?? ''], baseline = batch?.repairHeads?.[g.id] ?? g.repairHead;
  if (view.state !== 'OPEN' || !batch || batch.proposals?.[g.id] || !baseline || view.head === baseline) return false;
  const result = batch.executionPath === 'mission' ? missionResult(g.summary ?? '', batch, g.id) : childResultOf(g.summary ?? '');
  const produced = batch.produced?.[g.id] === `head:${pr}:${view.head}`;
  if (!produced && !(result?.id === g.id && result.pr === pr && result.head && view.head.startsWith(result.head))) return false;
  const existing = l.pregates[String(pr)];
  if (existing && existing.head !== view.head && ['queued', 'running'].includes(existing.state)) return false;
  if (!existing || existing.head !== view.head) {
    l.pregates[String(pr)] = { pr, head: view.head, cell: null, world: null, version: g.version, state: 'queued', tried: [], requeues: 0, at: d.now.toISOString() };
  }
  g.repairCheck = { pr, head: view.head }; g.why = `awaiting check of #${pr} at ${view.head}`;
  delete g.wait;
  event(d, { kind: 'repair-check-wait', cell: g.id, pr, head: view.head, batch: g.batch });
  return true;
}

/** BRAIN-FAILURE-ALARM: each change of a subscription's seats is one event and one mail to every name in the policy. */
function brainAlarms(d: ConductorDeps, l: Ledger): void {
  const p = d.policy.brainAlarm;
  if (!p) return;
  for (const c of lookAtBrains(l, p, d.policy.yield.subagentBrainMax, d.now)) {
    const said = c.kind === 'narrowed' ? `stopped answering in ${c.cut} of ${c.ended} bodies that ended in the last ${p.windowMin} min. Its subagent seats go from ${c.from} to ${c.to}; its work goes to other brains`
      : `answers again (${c.ended - c.cut} of ${c.ended} bodies). Its subagent seats go from ${c.from} to ${c.to}${c.kind === 'over' ? ', all of them' : ''}`;
    const mailed = p.tell.filter(to => d.ports.mail(`brain-alarm:${c.brain}:${d.now.toISOString().slice(0, 16)}:${to}`, d.policy.cards.from, to, `[FLEET-CONDUCTOR] The brain ${c.brain} ${said}.`));
    event(d, { kind: 'brain-alarm', change: c.kind, brain: c.brain, ended: c.ended, cut: c.cut, from: c.from, to: c.to, mailed });
  }
}

export function nodeAutopsy(d: ConductorDeps): Out {
  const l = readLedger(d);
  brainAlarms(d, l);
  const decided: Record<string, string> = {};
  // A goal whose pieces are not on the board yet is not judged: harvestChores writes them, and this goal then waits for them.
  for (const g of Object.values(l.goals).filter(x => x.status === 'autopsy' && !(x.rest && x.rest !== x.restRegistered && /\bway=split\b/u.test(x.summary ?? '')))) {
    if (reconcileEndedRepair(d, l, g)) { decided[g.id] = g.status === 'done' ? 'repair→merged' : 'repair→check'; continue; }
    const promoted = escalation(d, g);
    if (promoted) {
      const receipt = l.batches[g.batch ?? '']?.scheduler?.[g.id];
      if (receipt) receipt.escalated = true;
      const from = g.isolationLevel; g.isolationLevel = promoted;
      g.promotion = promotionOf(g, from!, promoted); saveUnfinished(d, g);
      decided[g.id] = infraRequeue(d, l, g, null, `isolation-insufficient ${from} → ${promoted}`);
      event(d, { kind: 'isolation-escalation', cell: g.id, from, to: promoted, attempts: g.attempts }); continue;
    }
    delete g.promotion; delete g.goesOn;
    // FLEET-INFRA-FAILURE-NO-ATTEMPT: a host fault first — never an attempt, never an autopsy class
    const content = contentFailure(g.summary ?? '');
    const infra = content ? null : infraFailureOf(g.summary ?? '', d.policy);
    if (infra) { saveFromFailed(d, g, l.batches[g.batch ?? ''], infra); decided[g.id] = `infra→${infraRequeue(d, l, g, g.host ?? null, infra)}`; continue; }
    // CUT-BRAIN-GOES-TO-ANOTHER: before every rule about the work itself, which nobody has judged yet.
    if (!content && classifyEnvelope(g.summary ?? '', d.policy).cls === 'brain-relay-cut') {
      const batch = l.batches[g.batch ?? ''], brain = recordFailedGoalBrain(g, batch, 'brain-relay-cut', d.policy, payerOf);
      saveFromFailed(d, g, batch, 'its brain stopped answering');
      decided[g.id] = `brain cut→${infraRequeue(d, l, g, null, `its brain stopped answering (${brain ?? 'unknown'})`)}`; continue;
    }
    // A repair that a subagent could not finish goes on in a heavier body, whatever the class of its failure says about trying again.
    const from = l.batches[g.batch ?? ''];
    if (from?.gatewayRepair && from.executionPath === 'subagent') {
      g.isolationLevel = 'L3'; g.attempts += 1; g.status = 'verified'; g.progressAt = d.now.toISOString();
      g.why = 'a subagent could not finish it: ' + (g.summary ?? '').slice(0, 200);
      event(d, { kind: 'repair-stays-heavy', cell: g.id, pr: from.gatewayRepair.pr, why: g.why }); decided[g.id] = 'light repair→heavier body';
      continue;
    }
    const c = goalFailureClass(d, l, g, true);
    if (c.cls !== 'unclassified' && g.wait?.code === 'cause-unnamed') delete g.wait;
    recordFailedGoalBrain(g, l.batches[g.batch ?? ''], c.cls, d.policy, payerOf);
    if (content && c.action !== 'retry' && c.cls !== 'unclassified') g.attempts += 1;
    g.cls = c.cls;
    if (c.organ) event(d, { kind: 'organ-evidence', organ: c.organ, cell: g.id, owner: g.owner, cls: c.cls, summary: (g.summary ?? '').slice(-200) });
    if (c.action === 'repair' && c.pr && handToRepair(d, l, g, c.pr, c.cls)) { decided[g.id] = `${c.cls}→repair #${c.pr}`; continue; }
    // SIX-WAY-TRIAGE: the body that ended this way judged it already; words in its answer do not make it a cut.
    const gone = /\bway=(?:prerequisite|split)\b/u.test(g.summary ?? '') ? null : goOn(d, l, g);
    if (gone) {
      // A spent takeover becomes a card inside goOn: its observed cut is the cause, even when no autopsy class matched.
      if (g.status === 'card' && c.cls === 'unclassified') g.cls = cutOf(g.summary ?? '') ?? c.cls;
      decided[g.id] = gone; continue;
    }
    // FLEET-DECOMPOSE-FLEET-FAILURES: the child's own «needs-decompose» verdict → the split placement now (never the same goal again)
    // FLEET-GOAL-PREREQ-GATE: the verdict names an earlier cell that is not on main → wait for it (a split would meet the same wall)
    if (d.policy.autopsy.splitNow.includes(c.cls) && recordPrereqs(d, l, g)) { decided[g.id] = `${c.cls}→prerequisite`; continue; }
    if (PR_FIRST.test(g.summary ?? '')) { g.status = 'card'; g.why = `waits for a pull request no cell is known for: ${(g.summary ?? '').slice(-200)}`; decided[g.id] = `${c.cls}→card`; continue; }
    if (d.policy.autopsy.splitNow.includes(c.cls) && splitsWhenSpent(d, l, g, c.cls)) { decided[g.id] = `${c.cls}→split`; continue; }
    if (c.action === 'retry' && g.attempts < d.policy.placement.retryMax) {
      g.attempts += 1;
      g.progressAt = d.now.toISOString();
      if (c.avoidHost && g.host) g.triedHosts = [...new Set([...g.triedHosts, g.host])];
      // LAUNCH-REFUSED-REWRITE: the stored text was what the host refused — the write node writes it again (template ⊕ cell contract)
      // REAUTHOR-INHERITS-GOAL-CONTRACT: the refused text's contract stays on the row · re-authorings spent in total → a card
      if (d.policy.autopsyRewriteOnRetry.includes(c.cls)) {
        const kept = dropGoalText(d, g, true);
        if (kept) { g.status = 'routed'; event(d, { kind: 'rewrite-on-retry', cell: g.id, cls: c.cls, contract: kept.contract, reauthors: g.reauthors }); }
        else { g.status = 'card'; g.why = `${c.cls} · re-authorings spent (autopsy.reauthor_max)`; }
      }
      else g.status = 'verified';
    }
    else if (splitsWhenSpent(d, l, g, c.cls)) { decided[g.id] = `${c.cls}→split`; continue; }
    else if (c.cls === 'unclassified') {
      const previous = g.wait?.code === 'cause-unnamed' ? g.wait : undefined;
      const due = !previous || +d.now - Date.parse(previous.since) >= d.policy.autopsy.causeUnnamedRetryHours * 60 * 60 * 1000; // hours → ms
      const repair = g.kind === 'main-red' || isRepairKind(g.kind, d.policy) || d.policy.board.mainBrokenIds.some(p => p.test(g.id));
      const lastLine = unnamedFailureHead(g.summary ?? '').split('\n').map(s => s.trim()).filter(Boolean).at(-1);
      const machine = machineKeys();
      if (g.unnamedRetry && g.batch && g.batch !== g.unnamedRetry.batch && g.host && machine(g.host) !== machine(g.unnamedRetry.host)) {
        g.cls = UNNAMED_RETRY_CAUSE; g.why = lastLine ?? 'retry failed without a failure message'; g.status = 'card'; g.progressAt = d.now.toISOString(); delete g.wait;
        event(d, { kind: 'cause-unnamed-last-line', cell: g.id, cause: g.why });
        decided[g.id] = 'last-line→card'; continue;
      }
      if ((repair || (previous && due)) && !g.unnamedRetry && g.host && g.batch && g.goal) {
        // Ask for eligible servers, not their current free room. An unreadable list is not proof of absence.
        let hosts: string[] | null = null;
        try { hosts = d.ports.hosts(d.policy.placement.purpose); } catch { /* look again next round */ }
        const used = new Set([g.host, ...g.triedHosts].map(machine));
        if (hosts && !hosts.some(h => !used.has(machine(h)))) {
          const cause = `no other server${lastLine ? `: ${lastLine}` : ''}`;
          g.cls = 'no-other-server'; g.why = cause; g.status = 'card'; g.progressAt = d.now.toISOString(); delete g.wait;
          event(d, { kind: 'cause-unnamed-no-other-server', cell: g.id, cause });
          decided[g.id] = 'no-other-server→card'; continue;
        }
        // Without a wait row no later harvest looks at this goal again: a full or unread server list is asked again next round.
        const lookAgain = () => { g.wait ??= { code: 'cause-unnamed', since: d.now.toISOString(), at: d.now.toISOString(), why: 'Waiting for room on another server' }; decided[g.id] = 'cause-unnamed→wait'; };
        if (!hosts) { lookAgain(); continue; }
        const other = hosts.filter(h => !used.has(machine(h)));
        let room = false;
        try { room = other.some(h => hostBatchRoom(d, l, h).left > 0); } catch { /* unmeasured is not absent */ }
        if (!room) { lookAgain(); continue; }
        g.unnamedRetry = { batch: g.batch, host: g.host };
        g.triedHosts = [...new Set([...g.triedHosts, g.host])];
        g.status = 'verified'; g.progressAt = d.now.toISOString(); g.why = 'doctor silent: retry on another server'; delete g.wait;
        event(d, { kind: 'cause-unnamed-retry', cell: g.id, host: g.host });
        decided[g.id] = 'cause-unnamed→retry'; continue;
      }
      let asked = previous?.asked === true;
      if (!asked) {
        try {
          asked = !!d.ports.mail(`cause-unnamed:${g.id}:${previous?.since ?? d.now.toISOString()}`, d.policy.cards.from, 'RUN-DOCTOR', `Name the autopsy cause for ${g.id}: ${(g.summary ?? '').slice(0, 500)}`);
          event(d, { kind: asked ? 'cause-unnamed-asked' : 'cause-unnamed-ask-failed', cell: g.id });
        } catch (error) { event(d, { kind: 'cause-unnamed-ask-failed', cell: g.id, error: String(error).slice(0, 200) }); }
      }
      g.wait = { code: 'cause-unnamed', since: previous?.since ?? d.now.toISOString(), at: d.now.toISOString(), why: 'Awaiting RUN-DOCTOR cause', ...(asked ? { asked: true as const } : {}) };
      decided[g.id] = 'cause-unnamed→wait';
      continue;
    }
    else if (c.action === 'retry' || c.action === 'human' || c.action === 'repair') { g.status = 'card'; const asked = c.cls === 'child-needs-decision' ? decisionAsked(g.summary ?? '') : null; g.why = `${c.cls}${c.action === 'retry' ? ' · retries spent' : ''}${asked ? `: ${asked}` : ''}`; }
    else { g.status = 'failed'; g.progressAt = d.now.toISOString(); }   // organ (the row above is the evidence) · next (take the next goal)
    decided[g.id] = `${c.cls}→${g.status}`;
  }
  saveLedger(d, l);
  return { outcome: 'ok', decided };
}

// ── cards (human) ───────────────────────────────────────────────────────────────────────────────────────────────────
export function nodeCards(d: ConductorDeps): Out {
  const l = readLedger(d);
  const sent: string[] = [];
  for (const g of Object.values(l.goals).filter(x => x.status === 'card')) {
    const body = `[FLEET-CONDUCTOR] ${g.route === 'goal' ? 'needs a person' : g.route} · ${g.id} (${g.version} · ${g.priority}) — ${g.why}${g.title ? ` · ${g.title.slice(0, 140)}` : ''}`;
    let to = d.policy.cards.to;
    if (g.stage && g.reason && g.reason !== 'ok' && g.owner) {
      const codes = loadCapsuleStageCodes();
      if (codes.rules.get(g.reason)?.stage === g.stage && codes.owner_by_stage[g.stage] === g.owner) to = g.owner;
    }
    d.ports.mail(`fleet-card:${g.id}:${g.attempts}`, d.policy.cards.from, to, body);
    g.status = 'carded'; sent.push(g.id);
  }
  saveLedger(d, l);
  return { outcome: 'ok', cards: sent };
}

// ── pregate ─────────────────────────────────────────────────────────────────────────────────────────────────────────
class PregateTickExpired extends Error {}

/** FLEET-PREGATE-RED-REPAIR-CHECKLIST-ELAN: the board kind a pregate row's version names (pregate.repair_boards · first match) · null = unknown. */
export const pregateBoardKind = (p: FleetConductorPolicy, version: string): string | null => p.pregate.repairBoards.find(b => b.version.test(version))?.kind ?? null;

/** Its owner gave the branch to the fleet with a label, and nobody holds the pull request: it is repaired as the fleet's own. On the board 41 of
 *  70 such cells of a day never became a goal (12-24). */
const handedOver = (d: ConductorDeps, pr: number, labels: readonly unknown[] | undefined): boolean =>
  !!labels?.some(x => d.policy.foreignPr?.delegateLabels.includes(typeof x === 'string' ? x : String((x as { name?: unknown } | null)?.name))) && !d.ports.landHold?.(pr);
/** Reds that went to the board before their branch was handed over, the newest first, few in a round. The list of open pull requests is one shared read. */
const HANDED_PER_ROUND = 5;   // not-policy: each becomes a launch
function handedReds(d: ConductorDeps, l: Ledger, rows: readonly PregateRow[]): PregateRow[] {
  const waits = rows.filter(r => r.state === 'red' && r.repairCell && r.boardRepair && !l.goals[r.repairCell]);
  if (!waits.length) return [];
  let open: ReadonlyMap<number, { labels?: readonly unknown[] }>;
  try { open = new Map((d.ports.openPrs?.() ?? []).flatMap(p => p.number === undefined ? [] : [[p.number, p as { labels?: readonly unknown[] }] as const])); }
  catch (error) { event(d, { kind: 'handed-reds-unread', error: String(error).slice(0, 200) }); return []; }
  return waits.filter(r => handedOver(d, r.pr, open.get(r.pr)?.labels)).sort((a, b) => b.pr - a.pr).slice(0, HANDED_PER_ROUND);
}

function routePregateRed(
  d: ConductorDeps, l: Ledger, r: PregateRow, lastLine: string, ioTimeout: () => number, checkBudget: () => void, lost = false,
): void {
  const boardKind = r.version ? pregateBoardKind(d.policy, r.version) : 'checklist';
  if (!d.ports.pregateRedEvidence || !r.host || (r.repairCell && !lost)) return;
  const ref = readPregateRed(lastLine);
  const evidence = ref && !lost && d.ports.pregateRedEvidence(r.pr, r.host, ref.path, ioTimeout());
  // The gate's answer of a lost repair was read once, and its server may be gone: the goal's body reads the pull request itself.
  let kind = lost ? 'defect' : ref && evidence && classifyPregateRed(ref.digest, evidence.receipt, evidence.focused, r.pr, r.head, evidence.focusedJunit);
  if (kind === 'host' && evidence && r.head && installFailed(JSON.parse(evidence.receipt))) {
    if (r.installRed?.head === r.head && r.installRed.host !== r.host) kind = 'defect'; else r.installRed = { host: r.host, head: r.head };
  }
  if ((!ref && !lost) || !kind || kind === 'unreadable') {
    event(d, { kind: 'pregate-red-evidence-unavailable', pr: r.pr, host: r.host, head: r.head });
    // A red nobody can read says nothing: three looks (its server may only be busy), then it is measured again.
    if (!lost && (r.redUnread = (r.redUnread ?? 0) + 1) >= 3) { // not-policy: three looks are about three minutes
      delete r.redUnread;
      if (r.requeues < d.policy.pregate.requeueMax && !(minutesSince(d.now, r.redAgainAt ?? '') < 1_440)) { // not-policy: once a day
        r.state = 'queued'; r.requeues += 1; r.timeoutRetry = true; r.redAgainAt = d.now.toISOString();
      } else { r.state = 'error'; r.why = `Its red on ${r.host} can no longer be read`; }
    }
    return;
  }
  if (kind === 'timeout-only' || kind === 'host') {
    if (r.requeues < d.policy.pregate.requeueMax) { r.state = 'queued'; r.requeues += 1; r.timeoutRetry = true; }
    else { r.state = 'error'; r.why = kind === 'host' ? `No check of the pull request ran on any server: ${redCause(evidence ? evidence.receipt : '{}')}` : 'Bun test timeout retry budget exhausted'; }
    event(d, { kind: kind === 'host' ? 'pregate-red-host' : 'pregate-red-timeouts', pr: r.pr, host: r.host, state: r.state, requeues: r.requeues });
    return;
  }

  if (d.ports.mergedOnMain?.(r.pr) && d.policy.pregate.doneStates.includes('MERGED')) {
    r.state = 'merged';
    return;
  }
  const pr = d.ports.prView(r.pr, ioTimeout());
  if (!pr) return; // Read again next tick before registering work for this head.
  if (pr.state !== 'OPEN') {
    r.state = d.policy.pregate.doneStates.includes(pr.state) ? 'merged' : 'closed';
    return;
  }
  const own = !!d.policy.foreignPr?.ownBranch.test(pr.branch ?? '') || handedOver(d, r.pr, pr.labels);
  if (lost && !own) { r.boardRepair = true; return; }
  if (pr.head !== r.head) {
    r.state = 'queued'; r.head = pr.head; r.tried = []; r.requeues = 0; delete r.repairCell;
    event(d, { kind: 'pregate-red-head-moved', pr: r.pr, head: pr.head });
    return;
  }

  // The board kind decides the writer: an elan version is no checklist board (`checklist add` refused it «체크리스트 판이 아니다: elan» every tick).
  if (!boardKind && !own) {
    r.state = 'error'; r.why = `Pregate RED repair refused: unknown board kind for version «${r.version}»`;
    event(d, { kind: 'pregate-red-repair-refused', pr: r.pr, head: r.head, version: r.version, why: r.why });
    return;
  }
  try {
    checkBudget();
    // A repair of the fleet's own pull request needs no board: there it waited for the version to take new cells.
    if (boardKind === 'elan' || own) {
      const { idPrefix, owner } = loadRepairCellPolicy().cell;
      const id = `${idPrefix}${r.pr}`;
      const done = `Fix the sealed pregate failure on PR #${r.pr} and obtain a green pregate on its new head`;
      const prior = l.goals[id], refused = `its pregate is red at ${r.head} on ${r.host}${evidence ? `: ${redCause(evidence.receipt)}` : ''}`;
      if (!prior) {
        const boards = r.version ? [r.version] : d.ports.boards(0);
        if (!Array.isArray(boards) || !boards[0]) throw new Error('No board available for pregate repair');
        addOwnRepair(d, l, id, r, r.head ?? undefined, refused, done, own, boards[0]);
      } else if (own && prior.route === 'goal' && prior.status === 'verified' && !prior.ownPrRefused) {
        // Another step wrote this goal before the red: no board says why it was refused, and that alone sent it to a heavier body.
        prior.ownPrRefused = refused; prior.redAt = d.now.toISOString(); delete prior.isolationLevel;
      } else if (prior.route !== 'goal' || ['failed', 'card', 'carded', 'done'].includes(prior.status)) {
        const manual = prior.route !== 'goal' || prior.status === 'card' || prior.status === 'carded';
        const max = d.policy.autopsy.reauthorMax;
        const spent = max !== undefined && (prior.reauthors ?? 0) >= max;
        const head = r.head;
        if (!head) return;
        const unknown = !prior.repairHead && !(prior.status === 'done' && prior.pr === r.pr);   // done with this pull request: this is the head it made
        if (manual || spent || unknown || prior.repairHead === head) {
          const reason = manual ? 'manual handoff' : spent ? 'rewrite budget exhausted' : 'no verified head change';
          const reds = prior.pregateReds ??= [];
          if (ref && !reds.some(e => e.digest === ref.digest)) {
            reds.push({ at: d.now.toISOString(), head, host: r.host, ...ref, reason });
          }
          // One incident per handoff, even as further heads add evidence. Keep the last repair head intact.
          const key = `pregate-red-held:${id}:${prior.reauthors ?? 0}`;
          if ((manual || spent) && prior.pregateIncident !== key) {
            const to = prior.owner || owner;
            const sent = d.ports.mail(key, d.policy.cards.from, to,
              `[FLEET-CONDUCTOR] ${id} needs review: ${reason}. Sealed RED on PR #${r.pr} at ${head} on ${r.host}. Receipt: ${ref?.path ?? 'none'}`, true);
            event(d, { kind: 'pregate-red-incident', cell: id, head, to, sent, reason });
            if (!sent) return;
            prior.pregateIncident = key;
          }
          r.repairCell = id;
          event(d, { kind: 'pregate-red-held', cell: id, pr: r.pr, head, reason });
          return;
        }
        const kept = dropGoalText(d, prior, true);
        if (!kept) return;
        const by = 'pregate-red';
        reopenRepair(d, prior, by, head);
        prior.progressAt = prior.at;
        prior.why = `Revived for sealed RED at ${head} on ${r.host}`;
        delete prior.pr;
        event(d, { kind: 'goal-revived', cell: id, by, pr: r.pr, head, contract: kept.contract, reauthors: prior.reauthors, previous: prior.revived });
      }
      r.repairCell = id;
      event(d, { kind: 'pregate-red-repair', pr: r.pr, head: r.head, cell: id, version: r.version, board: boardKind });
      return;
    }
    const boards = r.version ? [r.version] : d.ports.boards(0);
    const version = Array.isArray(boards) ? boards[0] : null;
    if (!version) throw new Error('No board available for pregate repair');
    const { idPrefix, priority, owner, dispatchKind } = loadRepairCellPolicy().cell;
    const id = `${idPrefix}${r.pr}`;
    const doneCriterion = `Fix the sealed pregate failure on PR #${r.pr} and obtain a green pregate on its new head`;
    if (!d.ports.addPregateRepair) throw new Error('Pregate repair door unavailable');
    const repairVersion = d.ports.addPregateRepair(version, {
      id, title: `Repair pregate RED on PR #${r.pr}`, priority, owner, dispatchKind, doneCriterion,
      body: `Sealed RED at ${r.head} on ${r.host}. Receipt: ${ref!.path}`,
      source: `PR #${r.pr}`, contract: repairCellContract(id, r.pr, 'pregate-red', doneCriterion),
      doneProof: { universe: 'test', command: `eln sim run supervisors/GOAL-${id}-PROOF --cell ${id}` },
      origin: { by: 'generator', generator: 'fleet-conductor', purpose: 'work' },
    }, checkBudget) ?? version;
    r.repairCell = id; r.boardRepair = true;
    event(d, { kind: 'pregate-red-repair', pr: r.pr, head: r.head, cell: id, version: repairVersion });
  } catch (e) {
    if (e instanceof PregateTickExpired) throw e;
    event(d, { kind: 'pregate-red-repair-failed', pr: r.pr, detail: String(e).slice(0, 200) });
  }
}

function interruptPregate(d: ConductorDeps, r: PregateRow) {
  event(d, { kind: 'infra_interrupted', pr: r.pr, host: r.host, head: r.head,
    startedAt: r.startedAt, partial: true, outcome: 'infra-retry' });
  r.state = 'queued'; r.requeues++; r.timeoutRetry = true;
  d.ports.abortPregate?.(r.pr);
}

/** Consume only a desk answer for the exact head this repair reported; never manufacture a gate pass. */
function settleRepairCheck(d: ConductorDeps, l: Ledger, r: PregateRow, lastLine?: string): boolean {
  const g = Object.values(l.goals).find(x => x.status === 'autopsy' && x.repairCheck?.pr === r.pr && x.repairCheck.head === r.head);
  if (!g || !g.repairCheck) return false;
  let view: ReturnType<ConductorPorts['prView']> = null;
  try { view = d.ports.prView(r.pr); } catch { return true; }
  if (!view) return true;
  if (view.state === 'MERGED') {
    g.status = 'done'; g.why = `#${r.pr} merged`; g.progressAt = d.now.toISOString(); delete g.repairCheck; return true;
  }
  if (view.state !== 'OPEN' || view.head !== g.repairCheck.head) return true;
  if (r.state === 'pass' || r.state === 'handled') {
    g.status = 'done'; g.pr = r.pr; g.why = `check green at ${r.head}`; g.progressAt = d.now.toISOString(); delete g.repairCheck;
    event(d, { kind: 'repair-check-green', cell: g.id, pr: r.pr, head: r.head }); return true;
  }
  if (r.state !== 'red' || !lastLine || !r.host || !d.ports.pregateRedEvidence) return true;
  const ref = readPregateRed(lastLine), evidence = ref && d.ports.pregateRedEvidence(r.pr, r.host, ref.path);
  if (!ref || !evidence || classifyPregateRed(ref.digest, evidence.receipt, evidence.focused, r.pr, r.head) !== 'defect') return true;
  const red = [redCause(evidence.receipt), evidence.focused].filter(Boolean).join('\n').slice(0, 12000);
  g.why = `check red at ${r.head}: ${red}`; g.progressAt = d.now.toISOString();
  if (g.attempts < d.policy.placement.retryMax) {
    g.attempts += 1; g.status = 'verified'; g.goal = `${g.goal ?? ''}\n\nCheck red at ${r.head}:\n${red}`;
  } else { g.status = 'card'; g.why += ' · retries spent'; }
  g.repairHead = r.head ?? undefined; delete g.repairCheck; r.repairCell = g.id;
  event(d, { kind: 'repair-check-red', cell: g.id, pr: r.pr, head: r.head, status: g.status });
  return true;
}

/** The goal checks and regular pregates share the same capacity ledger. */
function clockReservations(d: ConductorDeps, rows: PregateRow[]): Record<string, number> {
  const running: Record<string, number> = {};
  for (const r of rows) {
    const c = r.clockReservation;
    if (c) {
      const attached = r.clockGoal?.started && r.clockGoal.planKey === c.planKey;
      let finished = false;
      if (!attached) { try { finished = !!d.ports.clockCheckPoll?.(r.pr, c.head, c.planKey); } catch { /* retry */ } }
      if (finished || minutesSince(d.now, c.startedAt) * 60 > d.policy.pregate.timeoutSec + 30) delete r.clockReservation;
      else running[c.host] = (running[c.host] ?? 0) + 1;
    }
    if (r.state === 'running' && r.host) running[r.host] = (running[r.host] ?? 0) + 1;
  }
  return running;
}

export function nodePregate(d: ConductorDeps): Out {
  const clock = d.pregateClock ?? (() => performance.now());
  const startedAt = clock();
  const policy = parseYaml(readFileSync(fleetConductorPolicyPath(), 'utf8')) as {
    pregate_tick_budget_ms: number;
    pregate_tick_io_timeout_ms: number;
  };
  const budgetMs = d.pregateBudgetMs ?? policy.pregate_tick_budget_ms;
  const ioTimeoutMs = d.pregateBudgetMs ? Math.min(policy.pregate_tick_io_timeout_ms, Math.floor(budgetMs / 2)) : policy.pregate_tick_io_timeout_ms;
  if (!Number.isSafeInteger(budgetMs) || !Number.isSafeInteger(ioTimeoutMs) || ioTimeoutMs <= 0 || budgetMs <= ioTimeoutMs) {
    throw new Error('Invalid fleet-conductor pregate tick budget');
  }
  const deadline = startedAt + budgetMs;
  const remainingTime = () => {
    const remaining = Math.ceil(deadline - clock());
    if (remaining <= 0) throw new PregateTickExpired();
    return remaining;
  };
  const ioTimeout = () => Math.min(ioTimeoutMs, remainingTime());
  // Old reds may take half of the time, never the part that starts gates (12-24: seven reds of 12-04 on servers long gone took 8 s of every 8 s look, for hours,
  // and no look started one gate; 48 waited, the median 63 minutes).
  const redsUntil = startedAt + budgetMs / 2 - ioTimeoutMs / 2;   // the last read still gets half of its time, and ends in the reds' half
  const redTimeout = () => Math.max(1, Math.min(ioTimeout(), Math.ceil(startedAt + budgetMs / 2 - clock())));
  const l = readLedger(d);
  const rows = Object.values(l.pregates);
  for (const r of rows) if (r.state === 'pass' || r.state === 'handled' || r.state === 'merged') settleRepairCheck(d, l, r);
  const finished: Record<string, string> = {};
  const started: Record<string, string> = {};
  // GATE-LOOK-FILLS-ROOMS: the shared list of open pull requests answers two questions, and GitHub is not asked. One that is missing from two lists in a row
  // (a list is read page by page and may miss one) has landed or closed and leaves the line, a red too. One that waits to land goes before a draft.
  // No list: by number as before, and nobody leaves.
  let list: ReturnType<NonNullable<ConductorPorts['openPrsStrict']>> = null;
  try { list = d.ports.openPrsStrict?.() ?? null; } catch { /* no list */ }
  type ListedPr = OpenPrLike & { headRefOid?: string | null; headRefName?: string | null; isDraft?: boolean };
  const open = new Map<number, ListedPr>((list?.prs ?? []).flatMap(p => (p.number === undefined ? [] : [[p.number, p] as const])));
  if (list && open.size) for (const r of rows) {
    if (open.has(r.pr)) { delete r.goneSince; continue; }
    if (r.clockGoal || !(r.state === 'queued' || (r.state === 'red' && !r.repairCell)) || !(Date.parse(r.at) < list.fetchedAt - 600_000)) continue; // not-policy: a list takes minutes to read, a newer pull request may not be in it
    if (r.goneSince === undefined) { r.goneSince = list.fetchedAt; continue; }
    if (list.fetchedAt <= r.goneSince) continue;
    r.state = d.ports.mergedOnMain?.(r.pr) ? 'merged' : 'closed';
    event(d, { kind: 'pregate-left-line', pr: r.pr, state: r.state });
  }
  // 12-26: 22 reds of asked goals were refused for good, and 108 open reds or errors named an old head, 44 of them drafts nobody else asks a check for.
  // A goal that still waits or works on it reads the new head itself.
  if (list) {
    const candidates = rows.flatMap(row => {
      if (row.state !== 'red' && row.state !== 'error') return [];
      const r = row, pr = open.get(r.pr);
      if (!pr || !pr.headRefOid || !d.policy.foreignPr?.ownBranch.test(pr.headRefName ?? '')) return [];
      const goal = r.repairCell && l.goals[r.repairCell];
      const moved = pr.isDraft === true && !!r.head && pr.headRefOid !== r.head &&
        Date.parse(r.at) < list.fetchedAt - 600_000 && !r.clockGoal && (!goal || ['done', 'failed', 'card', 'carded'].includes(goal.status));
      const refused = r.state === 'error' && pr.headRefOid === r.head && !r.unknownBoardRetried &&
        r.why?.startsWith('Pregate RED repair refused: unknown board kind');
      return moved || refused ? [{ r, pr, moved }] : [];
    }).sort((a, b) => b.r.pr - a.r.pr).slice(0, HANDED_PER_ROUND);
    for (const { r, pr, moved } of candidates) {
      r.state = 'queued'; r.tried = [];
      if (moved) {
        const from = r.head; r.head = pr.headRefOid!; r.requeues = 0; r.at = d.now.toISOString();
        delete r.repairCell; delete r.redUnread; delete r.boardRepair;
        event(d, { kind: 'pregate-new-head', pr: r.pr, from, head: r.head });
      } else { r.unknownBoardRetried = true; delete r.why; }
    }
  }
  const later = (r: PregateRow) => Number((open.get(r.pr) as { isDraft?: boolean } | undefined)?.isDraft !== false);
  const queued = () => rows.filter(r => r.state === 'queued').sort((a, b) => later(a) - later(b) || a.pr - b.pr);
  const polling = [
    ...rows.filter(r => r.state === 'red' && !r.repairCell),
    ...rows.filter(r => r.state === 'running'),
  ];
  const resume = polling.findIndex(r => r.pr === l.pregateNextPoll);
  // A repair that went to a board and never became a goal (12-23: 213 of the fleet's own). Only so many a round: each asks GitHub once.
  const lost = rows.filter(x => x.state === 'red' && x.repairCell && !x.boardRepair && !l.goals[x.repairCell]).sort((a, b) => b.pr - a.pr).slice(0, d.policy.foreignPr?.registerPerTick ?? 0);
  for (const r of [...handedReds(d, l, rows), ...lost]) {
    if (clock() >= redsUntil) break;
    try { routePregateRed(d, l, r, '', redTimeout, remainingTime, true); } catch (e) { if (!(e instanceof PregateTickExpired)) throw e; }
  }
  let redLater: number | undefined;
  const polls = resume < 0 ? polling : [...polling.slice(resume), ...polling.slice(0, resume)];
  const partial = (remaining: PregateRow[], nextPoll?: number): Out => {
    l.pregateNextPoll = nextPoll;
    saveLedger(d, l);
    const deferred = new Set(remaining.map(r => r.pr)).size;
    const summary = `Pregate budget exhausted; deferred ${deferred} PR(s) to the next tick`;
    event(d, { kind: 'pregate-tick-deferred', deferred, nextPoll, summary });
    return { outcome: 'ok', finished, started, deferred, summary };
  };
  for (const [index, r] of polls.entries()) {
    if (clock() >= deadline) return partial([...polls.slice(index), ...queued()], r.pr);
    const repair = (lastLine: string, timeout = ioTimeout) => {
      try { routePregateRed(d, l, r, lastLine, timeout, remainingTime); }
      catch (e) {
        if (!(e instanceof PregateTickExpired)) throw e;
      }
    };
    if (r.state === 'red') {
      if (r.clockGoal) continue; // the original goal must resume from this head; never open a separate repair cell
      if (clock() >= redsUntil) { redLater ??= r.pr; continue; }
      const result = d.ports.pregatePoll(r.pr);
      if (result && !settleRepairCheck(d, l, r, result.lastLine)) repair(result.lastLine, redTimeout);
      if (clock() >= deadline && !r.repairCell && r.state === 'red') {
        return partial([...polls.slice(index), ...queued()], polls[index + 1]?.pr ?? r.pr);
      }
      continue;
    }
    if (r.host && d.ports.goingAway?.(r.host)) {
      interruptPregate(d, r);
      continue;
    }
    const polled = d.ports.pregatePoll(r.pr);
    // no result past the pregate's own timeout = the run died without one (host reboot) → as a timeout
    const res = polled ?? (minutesSince(d.now, r.startedAt) * 60 > d.policy.pregate.timeoutSec ? { rc: d.policy.pregate.timeoutExit, lastLine: 'no result (lost)' } : null);
    if (!res) continue;
    const v = pregateVerdict(res.rc, res.lastLine, d.policy);
    if (r.clockGoal && l.goals[r.clockGoal.id]) l.goals[r.clockGoal.id]!.clockOuterProgressAt = d.now.toISOString();
    r.why = v.why; r.head = v.head ?? r.head ?? null;
    if (v.verdict === 'pass') r.state = r.verifyOnly ? 'handled' : 'pass';
    else if (v.verdict === 'merged') r.state = 'merged';   // FLEET-PREGATE-MERGED-IS-DONE: the pass node writes the evidence, never a requeue
    else if (v.verdict === 'closed') r.state = 'closed';
    else if (v.verdict === 'red') r.state = 'red';
    // PREGATE-INFRA-RED-NOT-REUSED: a red that points at no receipt (a host fault — see pregateVerdict) returns the
    // 'requeue' verdict, so the row is never sealed red: the faulty host stays in `tried` (added at placement) and the
    // same head is redispatched to a different host, bounded by requeue_max — the plain requeue line below handles it.
    else if ((v.verdict === 'timeout' || v.verdict === 'requeue') && r.requeues < d.policy.pregate.requeueMax) { r.state = 'queued'; r.requeues += 1; }
    else r.state = 'error';
    if (r.state === 'red' && r.clockGoal) {
      const g = l.goals[r.clockGoal.id];
      if (g && g.status === 'outer-check' && r.head === r.clockGoal.head && g.clockHead?.head === r.head) {
        clockRetry(d, l, g, `pregate red: continue from ${r.head}`);
        r.state = 'handled';
        event(d, { kind: 'clock-resume', cell: g.id, pr: r.pr, head: r.head, branch: r.clockGoal.branch });
      } else if (g && g.status === 'outer-check') {
        if (r.requeues < d.policy.pregate.requeueMax) { r.requeues += 1; r.state = 'queued'; }
        else { clockSpent(d, l, g, 'pregate repeatedly returned red without the saved head'); r.state = 'error'; delete r.clockGoal; }
      }
    } else if (r.state === 'red' && !settleRepairCheck(d, l, r, res.lastLine)) repair(res.lastLine);
    if (r.state === 'error' && r.clockGoal) {
      const g = l.goals[r.clockGoal.id];
      if (g && g.status === 'outer-check') clockSpent(d, l, g, `pregate infrastructure retries spent: ${r.why ?? 'no result'}`);
      delete r.clockGoal;
    }
    finished[String(r.pr)] = `${v.verdict}→${r.state}`;
    // the verdict's own why (infra red, timeout, …) is the transition's audit trail — it lives on the event, while the
    // row's why is repurposed below by placement to say the current state (which host it now runs on, or the wait reason)
    event(d, { kind: 'pregate-done', pr: r.pr, host: r.host, rc: res.rc, verdict: v.verdict, state: r.state, why: v.why });
    if (clock() >= deadline && r.state === 'red' && !r.repairCell) {
      return partial([...polls.slice(index), ...queued()], polls[index + 1]?.pr ?? r.pr);
    }
  }
  if (redLater === undefined) delete l.pregateNextPoll; else l.pregateNextPoll = redLater;
  const waiting = queued();
  if (!waiting.length) {
    saveLedger(d, l);
    return { outcome: 'ok', finished, started };
  }
  if (clock() >= deadline) return partial(waiting);
  const eligible = d.ports.hosts(d.policy.pregate.purpose).filter(h => !d.ports.drain?.(h) && !d.ports.goingAway?.(h));
  const paid = new Set(costOrder(dirname(dirname(d.dir)), d.now)?.pregate);
  eligible.sort((a,b) => Number(paid.has(b)) - Number(paid.has(a)));
  const facts: Record<string, import('./index.js').PregateHostFacts | null> = {};
  for (const host of eligible) {
    if (clock() >= deadline) return partial(waiting);
    facts[host] = d.ports.pregateFacts?.(host) ?? null;
  }
  // Every running gate stays reserved until it finishes. Host facts cannot tell a gate's own load/RSS from other work on the
  // host, so a fact never releases a reservation (conservative: a gate already in load1 is counted twice, never zero times).
  const running = clockReservations(d, rows);
  for (const [index, r] of waiting.entries()) {
    if (clock() >= deadline) return partial(waiting.slice(index));
    // Once a retry round is spent, reuse earlier hosts while still avoiding the host that just timed out.
    const available = r.timeoutRetry ? eligible.filter(h => h !== r.host) : eligible;
    if (available.length && available.every(h => r.tried.includes(h))) r.tried = [];
    const host = nextPregateHost(available, r.tried, running, facts);
    if (!host) { r.why = `waiting: ${available.filter(h => !r.tried.includes(h)).map(h => `${h} ${pregateRoom(h, running[h] ?? 0, facts[h]).why}`).join(' · ') || 'no eligible untried gate host'}`; continue; }
    let continued: ReturnType<typeof continuedPr>;
    try { continued = continuedPr(l.proposalSweep, r.pr, n => d.ports.prView(n, ioTimeout())); }
    catch (e) { if (e instanceof PregateTickExpired) return partial(waiting.slice(index)); throw e; }
    if (continued !== 'ok') {
      if (continued === 'moved') delete l.pregates[String(r.pr)];
      else r.why = 'waiting: the PR this continues, or the link to it, could not be read';
      event(d, { kind: 'pregate-continued-pr', pr: r.pr, continued });
      continue;
    }
    const waitingRepair = Object.values(l.goals).find(g => g.status === 'autopsy' && g.repairCheck?.pr === r.pr && g.repairCheck.head === r.head);
    if (waitingRepair) {
      let view: ReturnType<ConductorPorts['prView']> = null;
      try { view = d.ports.prView(r.pr); } catch { /* unread is not the requested head */ }
      if (!view || view.state !== 'OPEN' || view.head !== waitingRepair.repairCheck!.head) continue;
    }
    r.why = pregateRoom(host, running[host] ?? 0, facts[host]).why;
    event(d, { kind: 'pregate-placement', pr: r.pr, host, why: r.why });
    const s = d.ports.pregateStart(r.pr, host);
    r.tried = [...r.tried, host];
    if (!s.ok) { event(d, { kind: 'pregate-start-failed', pr: r.pr, host, detail: s.detail.slice(0, 200) }); continue; }
    r.state = 'running'; r.host = host; r.startedAt = d.now.toISOString();
    if (r.clockGoal && l.goals[r.clockGoal.id]) l.goals[r.clockGoal.id]!.clockOuterProgressAt = r.startedAt;
    delete r.timeoutRetry;
    running[host] = (running[host] ?? 0) + 1;
    started[String(r.pr)] = host;
  }
  saveLedger(d, l);
  return { outcome: 'ok', finished, started };
}

/** TRAIN-HONOR-LAND-HOLD — the live `held` port: a held label / title marker (land-review-hold.yaml held) or a land hold on file
 *  (holds.json · any seat — the PR triage keep rule). null = not held. */
export function fleetPrHeld(stateRoot: string, pr: number, view: { title?: string; labels?: readonly string[] }): string | null {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { heldMark, loadReviewHoldPolicy } = require('../../land-graph/review-hold.js') as typeof import('../../land-graph/review-hold.js');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { readHolds } = require('../../land-graph/land-graph.js') as typeof import('../../land-graph/land-graph.js');
  const mark = heldMark({ title: view.title ?? '', labels: view.labels ?? [] }, loadReviewHoldPolicy());
  const h = readHolds(stateRoot)[String(pr)];
  return mark ?? (h ? `land hold by ${h.by}: ${h.reason}`.slice(0, 160) : null);
}

/** The same last-drop and abbreviated-head semantics as train intake. */
export function missionLaneDropped(queue: string): (pr: number, head: string) => boolean {
  const drops = queueDropReader(queueDropFile(queue));
  return (pr, head) => droppedHeadOf(drops(), pr, head);
}

// ── pass (subgraph-shaped per-PR handling: view → ready → evidence) ─────────────────────────────────────────────────
export async function nodePass(d: ConductorDeps): Promise<Out> {
  const l = readLedger(d);
  const ready: Array<{ pr: number; head: string; host: string | null; cell: string | null; evidence: boolean; readied: boolean }> = [];
  const skipped: Record<string, string> = {};
  const reservations = clockReservations(d, Object.values(l.pregates));
  const boards = new Map<string, BoardItem[] | null>();
  const readBoard = async (v: string): Promise<BoardItem[] | null> => {
    try { const r = await d.ports.boardList(v); if (Array.isArray(r)) return r; event(d, { kind: 'board-unreadable', versions: [v], errors: { [v]: r.error.slice(0, 300) } }); }
    catch (e) { event(d, { kind: 'board-unreadable', versions: [v], errors: { [v]: String(e).slice(0, 300) } }); }
    return null;
  };
  const evidenceFor = async (r: PregateRow): Promise<boolean> => {
    if (!(r.cell && r.world && r.version)) return false;
    if (!boards.has(r.version)) boards.set(r.version, await readBoard(r.version));
    const item = boards.get(r.version)?.find(x => x.id === r.cell);
    const rest = l.goals[r.cell]?.rest;
    const current = item?.doneCriterion ?? '';
    const next = item ? rest ? (current.includes(rest) ? null : `${current.trim()} · part: ${rest}`) : evidenceDone(current, r.cell, r.world, r.pr, d.policy, cellContractOf(item)) : null;
    if (!item || (next !== null && !d.ports.boardSet(r.cell, r.version, next))) return false;
    if (rest) return true;
    if (!r.cell.startsWith('SCENE-AUTHOR-')) return true;
    // Only the generated binding can name another cell. Never parse the quoted contract text.
    const binding = /^judge-scene-author (\S+) (\S+)$/mu.exec(item.source ?? '');
    if (!binding || sceneAuthorId(binding[1]!, binding[2]!) !== r.cell ||
        cellContractOf(item)?.core[0]?.proof.ref !== binding[2]) return false;
    return d.ports.evidenceAdd?.(r.version, binding[1]!, `Scene ${binding[2]} · pull/${r.pr}`) ?? false;
  };
  const merged: number[] = [];
  for (const r of Object.values(l.pregates).filter(x => (x.state === 'pass' || x.state === 'merged') && (d.passOnly === undefined || x.pr === d.passOnly))) {
    if (r.clockGoal) {
      const c = r.clockGoal, g = l.goals[c.id];
      if (!g || g.status !== 'outer-check' || g.clockHead?.head !== c.head) {
        skipped[String(r.pr)] = 'clock goal is not verified'; continue;
      }
      const prState = clockPrState(d, l, g, r);
      if (prState !== 'same') { skipped[String(r.pr)] = g.why; continue; }
      if (r.state !== 'pass' || r.head !== c.head) { skipped[String(r.pr)] = 'clock pregate head is not verified'; continue; }
      const plan = clockCheckPlan(g);
      if (!plan) {
        const note = `[FLEET-CONDUCTOR] Goal ${g.id}: goal tests could not be measured; light pregate passed at ${c.head}.`;
        let posted = false;
        try { posted = d.ports.prComment?.(r.pr, note) ?? false; } catch { /* retry the note */ }
        if (!posted) {
          g.clockNoteSince ??= d.now.toISOString();
          if (minutesSince(d.now, g.clockNoteSince) * 60 > d.policy.pregate.timeoutSec) { clockSpent(d, l, g, 'goal check note could not be posted before timeout'); r.state = 'error'; delete r.clockGoal; }
          skipped[String(r.pr)] = 'goal check note could not be posted'; continue;
        }
        delete g.clockNoteSince;
        g.status = 'card'; g.why = `goal tests not measured; pregate passed at ${c.head}`; g.progressAt = d.now.toISOString();
        delete g.clockHead; delete g.clockResume; delete r.clockGoal; r.cell = null;
        event(d, { kind: 'clock-goal-check-unmeasured', cell: g.id, pr: r.pr, head: c.head });
      } else {
      if (!d.ports.clockCheckStart) {
        g.attempts += 1;
        if (g.attempts >= d.policy.placement.retryMax) { clockSpent(d, l, g, 'goal check start port unavailable'); r.state = 'error'; delete r.clockGoal; }
        skipped[String(r.pr)] = 'goal check server not available'; continue;
      }
      const planKey = createHash('sha256').update(JSON.stringify({ plan, goal: g.goal ?? '', done: g.done, contract: g.contract ?? null })).digest('hex');
      if (c.started && c.planKey !== planKey) {
        const old = d.ports.clockCheckPoll?.(r.pr, c.head, c.planKey!);
        if (!old && minutesSince(d.now, c.startedAt) * 60 <= d.policy.pregate.timeoutSec + 30) { skipped[String(r.pr)] = 'previous goal check still running'; continue; }
        if (r.clockReservation) { reservations[r.clockReservation.host] -= 1; delete r.clockReservation; }
        delete c.started; delete c.startedAt; delete c.planKey;
      }
      if (!c.started) {
        const eligible = d.ports.hosts(d.policy.pregate.purpose).filter(h => !d.ports.drain?.(h) && !d.ports.goingAway?.(h));
        const paid = new Set(costOrder(dirname(dirname(d.dir)), d.now)?.pregate);
        eligible.sort((a, b) => Number(paid.has(b)) - Number(paid.has(a)));
        const facts = Object.fromEntries(eligible.map(host => [host, d.ports.pregateFacts?.(host) ?? null]));
        const host = nextPregateHost(eligible, [], reservations, facts);
        if (!host) {
          g.clockSeatSince ??= d.now.toISOString();
          if (minutesSince(d.now, g.clockSeatSince) * 60 > d.policy.pregate.timeoutSec) { clockSpent(d, l, g, 'no pregate server slot before timeout'); r.state = 'error'; delete r.clockGoal; }
          skipped[String(r.pr)] = 'waiting for a pregate server slot'; continue;
        }
        delete g.clockSeatSince;
        const started = d.ports.clockCheckStart({ pr: r.pr, head: c.head, host, planKey, plan });
        if (!started.ok) {
          g.attempts += 1;
          if (g.attempts >= d.policy.placement.retryMax) { clockSpent(d, l, g, `goal check start failed: ${started.detail}`); r.state = 'error'; delete r.clockGoal; }
          skipped[String(r.pr)] = `goal check start: ${started.detail}`; continue;
        }
        c.started = true; c.planKey = planKey;
        c.startedAt = d.now.toISOString(); g.clockOuterProgressAt = c.startedAt;
        r.clockReservation = { host, head: c.head, planKey, startedAt: c.startedAt };
        reservations[host] = (reservations[host] ?? 0) + 1;
        event(d, { kind: 'clock-goal-check-start', cell: g.id, pr: r.pr, head: c.head, tests: plan.tests, scenes: plan.scenes });
        continue;
      }
      const checked = d.ports.clockCheckPoll?.(r.pr, c.head, planKey);
      if (!checked || checked.head !== c.head || checked.infra) {
        if (checked?.infra || (c.startedAt && minutesSince(d.now, c.startedAt) * 60 > d.policy.pregate.timeoutSec + 30)) {
          if (r.clockReservation) { reservations[r.clockReservation.host] -= 1; delete r.clockReservation; }
          delete c.started; delete c.startedAt; delete c.planKey;
          g.attempts += 1;
          if (g.attempts >= d.policy.placement.retryMax) { clockSpent(d, l, g, 'goal check infrastructure retries spent'); r.state = 'error'; delete r.clockGoal; }
          event(d, { kind: 'clock-goal-check-retry', cell: g.id, pr: r.pr, head: c.head });
        }
        skipped[String(r.pr)] = 'goal tests and scene remain unverified'; continue;
      }
      if (r.clockReservation) { reservations[r.clockReservation.host] -= 1; delete r.clockReservation; }
      if (!checked.tests || !checked.scene) {
        clockRetry(d, l, g, `goal checks red: continue from ${c.head}`);
        r.state = 'handled';
        event(d, { kind: 'clock-goal-check-red', cell: g.id, pr: r.pr, head: c.head, tests: checked.tests, scene: checked.scene });
        continue;
      }
      g.status = 'done'; g.why = `pregate and goal checks passed at ${c.head}: ${[plan.tests.length ? 'tests' : '', plan.scenes.length ? 'scenes' : ''].filter(Boolean).join(' and ')}`;
      delete g.clockResume;
      event(d, { kind: 'clock-goal-check-pass', cell: g.id, pr: r.pr, head: c.head });
      delete r.clockGoal;
      }
    }
    // FLEET-PREGATE-MERGED-IS-DONE: a merged PR is done — the cell's evidence line, no ready, no requeue
    if (r.state !== 'merged' && d.policy.pregate.doneStates.includes('MERGED') && d.ports.mergedOnMain?.(r.pr)) r.state = 'merged';
    const view = r.state === 'merged' ? null : d.ports.prView(r.pr);
    if (r.state === 'merged' || (view && d.policy.pregate.doneStates.includes(view.state))) {
      const evidence = await evidenceFor(r);
      if (!evidence && (r.cell?.startsWith('SCENE-AUTHOR-') || (r.cell && l.goals[r.cell]?.rest))) { skipped[String(r.pr)] = 'Scene evidence pending — retry next tick'; continue; }
      r.state = 'handled'; r.why = 'merged'; merged.push(r.pr);
      event(d, { kind: 'merged-done', pr: r.pr, cell: r.cell, evidence });
      continue;
    }
    if (!view) { skipped[String(r.pr)] = 'pr view failed — next tick'; continue; }
    if (view.state !== 'OPEN') { r.state = 'closed'; skipped[String(r.pr)] = view.state; continue; }
    // MISSION-AUTO-HARVEST: a stacked mission PR stays a draft while its parent is open — never readied, never on the lane. The row
    // stays «pass» and asks again each tick (#46668 r1 ②): the parent landed → picked up again on main (pregate again at its head —
    // the gate merges main — then ready ⊕ lane as any harvested PR) · the parent closed unmerged → left to a person · unread → next tick
    if (r.lane?.stackedOn) {
      const up = d.ports.mergedOnMain?.(r.lane.stackedOn) ? { state: 'MERGED' } : d.ports.prView(r.lane.stackedOn);
      const ps = !up ? 'unread' : d.policy.pregate.doneStates.includes(up.state) ? 'merged' : up.state === 'OPEN' ? 'open' : 'closed';
      if (ps === 'merged') {
        event(d, { kind: 'mission-harvest-unstacked', pr: r.pr, cell: r.cell, parent: r.lane.stackedOn });
        delete r.lane.stackedOn; r.state = 'queued'; r.tried = []; r.head = null; r.why = 'parent landed — pregate again on main';
      } else if (ps === 'closed') {
        r.state = 'handled'; r.why = `stacked on #${r.lane.stackedOn}, which closed unmerged — left to a person`;
        event(d, { kind: 'mission-harvest-stack-orphan', pr: r.pr, cell: r.cell, parent: r.lane.stackedOn });
      } else r.why = `stacked on #${r.lane.stackedOn} (${ps}) — stays a draft until the parent lands`;
      skipped[String(r.pr)] = r.why;
      continue;
    }
    if (!r.head || view.head !== r.head) {   // the PASS judged another head — pregate the new head, never ready
      skipped[String(r.pr)] = `head moved ${String(r.head).slice(0, 10)}→${view.head.slice(0, 10)}`;
      event(d, { kind: 'head-moved', pr: r.pr, passHead: r.head, head: view.head });
      r.state = 'queued'; r.tried = []; r.head = null;
      continue;
    }
    // HARVEST-RESPECT-HOLD: a draft observed after our own ready (creation or prReady) proves
    // a conversion back to draft. This history belongs to the PR, even across head changes.
    if (r.lane) {
      const why = (() => {
        if (/\[hold\]/i.test(view.title ?? '')) return '[hold] title';
        if (/\[hold\]/i.test(view.body?.split(/\r?\n/, 1)[0] ?? '')) return '[hold] body';
        if (view.isDraft) {
          if (r.lane.readiedByHarvest) return 'converted_to_draft';
          // Only our own initial stacked draft may advance after unstacking and a fresh GREEN.
          if (r.lane.openedStackedDraft !== true) return 'draft-without-harvest-ready-record';
        }
        try {
          if (d.ports.laneDropped?.(r.pr, view.head)) return 'dropped';
          return d.ports.held?.(r.pr, view) ?? null;
        } catch { return 'hold state unreadable'; }
      })();
      if (why) {
        const reason = `held: ${why}`;
        if (r.why !== reason) event(d, { kind: 'mission-harvest-held', pr: r.pr, cell: r.cell, head: view.head, why });
        r.why = skipped[String(r.pr)] = reason;
        continue;
      }
      if (r.why?.startsWith('held: ')) delete r.why;
    }
    // TRAIN-HONOR-LAND-HOLD (12-15 #45678: a held draft was readied by a harvester that read no hold): a held draft stays a draft —
    // the row stays «pass», so the first tick after the unhold readies it (the PR triage keep rule · land-review-hold.yaml held)
    const hold = !r.lane && view.isDraft ? (() => { try { return d.ports.held?.(r.pr, view) ?? null; } catch { return 'hold state unreadable'; } })() : null;
    if (hold) { skipped[String(r.pr)] = `held: ${hold}`.slice(0, 200); continue; }
    const receipt = r.lane ? d.ports.greenReceipt?.(r.pr, view.head) ?? null : null;
    if (r.lane && !receipt) { skipped[String(r.pr)] = 'no GREEN receipt at this head yet — next tick'; continue; }
    // FLEET-HARVEST-ROUTE-1: the fleet takes the PR with its envelope, then claims it — the shell harvester owns it when it already
    // holds a live lease (one owner per PR · no double boarding). A busy mutex = next tick.
    const hr = d.harvestRoute;
    if (hr && 'error' in hr) {
      skipped[String(r.pr)] = `harvest route policy unreadable — ${hr.error.slice(0, 120)}`;
      continue;
    }
    if (hr) {
      let wrote = false;
      const envRes = updateEnvelope(hr.paths, r.pr, d.now.getTime(), hr.policy, (old) => {
        if (old?.head === view.head) return old;
        if (old && Date.parse(old.at) > d.now.getTime()) return old;
        wrote = true;
        return {
          pr: r.pr, head: view.head, at: d.now.toISOString(), cell: r.cell, receipt,
          missing: [...(receipt ? [] : ['receipt-row']), 'floor', 'review', ...(r.cell ? [] : ['contract'])],
        };
      });
      if (envRes.busy) {
        skipped[String(r.pr)] = 'harvest route: mutex held by another claimer';
        continue;
      }
      if (wrote && envRes.envelope) {
        appendHarvestRow(hr.paths, { at: envRes.envelope.at, event: 'envelope', harvester: 'fleet', pr: r.pr, head: view.head, cell: r.cell, missing: envRes.envelope.missing });
      }
      const c = claimHarvest(hr.paths, { pr: r.pr, head: view.head, by: 'fleet' }, d.now.getTime(), hr.policy);
      if (!c.granted) {
        // the row stays `pass`: when the shell's lease runs out (a failed shell) the fleet claims it on a later tick
        skipped[String(r.pr)] = `harvest route: ${c.owner} owns — ${c.why}`;
        r.why = `harvest route: ${c.owner} owns — ${c.why}`.slice(0, 200);
        event(d, { kind: 'harvest-route', pr: r.pr, owner: c.owner, why: c.why });
        continue;
      }
    }
    const continued = view.isDraft ? continuedPr(l.proposalSweep, r.pr, n => d.ports.prView(n)) : 'ok';
    if (continued !== 'ok') {
      if (continued === 'moved') delete l.pregates[String(r.pr)];
      skipped[String(r.pr)] = continued === 'moved' ? 'the PR this continues moved — stays a draft' : 'the PR this continues, or the link to it, could not be read — next tick';
      continue;
    }
    const readied = view.isDraft ? d.ports.prReady(r.pr) : false;
    if (view.isDraft && !readied) { skipped[String(r.pr)] = 'gh pr ready failed — next tick'; continue; }
    if (readied && r.lane) {
      delete r.lane.openedStackedDraft;
      r.lane.readiedByHarvest = true;
      saveLedger(d, l); // persist before evidence or lane writes can fail
    }
    if (hr) {
      updateEnvelope(hr.paths, r.pr, d.now.getTime(), hr.policy, (env) =>
        env?.head === view.head ? { ...env, readiedAt: d.now.toISOString() } : env,
      );
      if (readied) {
        const opened = view.createdAt ? Date.parse(view.createdAt) : NaN;
        appendHarvestRow(hr.paths, { at: d.now.toISOString(), event: 'ready', harvester: 'fleet', pr: r.pr, head: view.head, readied,
          ...(Number.isFinite(opened) ? { dwellMin: Math.round((d.now.getTime() - opened) / 60_000) } : {}) });
      }
    }
    const evidence = await evidenceFor(r);
    if (!evidence && r.cell?.startsWith('SCENE-AUTHOR-')) { skipped[String(r.pr)] = 'Scene evidence pending — retry next tick'; continue; }
    // MISSION-AUTO-HARVEST: the GREEN head rides hq-lane by the cell priority with its receipt · the cell evidence names PR · head · receipt
    // #46668 r1 ①: a write that failed is retried on the next ticks (only the part still missing — a lane line written once is never
    // written again: the train may have taken it) · after pass_retry_max ticks the row is left to a person with the reason
    if (r.lane && receipt && d.missionHarvest) {
      const mh = d.missionHarvest;
      const vars = { priority: lanePriority(r.lane.priority, mh), head12: view.head.slice(0, 12), receipt, cell: r.cell ?? '', pr: r.pr };
      // #46686 r1 ②: the written marks belong to the head they were written for — a new head writes its lane line and evidence again
      const todo = pendingLaneWrites(r.lane, view.head);
      if (todo.reset) { delete r.lane.queued; delete r.lane.evidenced; delete r.lane.tries; r.lane.head = view.head; }
      if (todo.lane && (d.ports.laneAdd?.(r.pr, fillHarvest(mh.laneNote, vars)) ?? false)) r.lane.queued = true;
      if (todo.evidence && (!(r.cell && r.version) || (d.ports.evidenceAdd?.(r.version!, r.cell!, fillHarvest(mh.evidenceLine, vars)) ?? false))) r.lane.evidenced = true;
      event(d, { kind: 'mission-harvest-queued', pr: r.pr, cell: r.cell, head: view.head, receipt, priority: vars.priority, lane: !!r.lane.queued, evidence: !!r.lane.evidenced });
      if (!r.lane.queued || !r.lane.evidenced) {
        r.lane.tries = (r.lane.tries ?? 0) + 1;
        const missing = [r.lane.queued ? '' : 'hq-lane line', r.lane.evidenced ? '' : 'cell evidence'].filter(Boolean).join(' ⊕ ');
        if (r.lane.tries < mh.passRetryMax) { skipped[String(r.pr)] = `${missing} not written — next tick (${r.lane.tries}/${mh.passRetryMax})`; continue; }
        r.why = `${missing} not written after ${r.lane.tries} ticks — left to a person`;
        event(d, { kind: 'mission-harvest-write-spent', pr: r.pr, cell: r.cell, missing, tries: r.lane.tries });
      }
    }
    r.state = 'handled';
    ready.push({ pr: r.pr, head: view.head, host: r.host ?? null, cell: r.cell, evidence, readied });
    event(d, { kind: 'pass-handled', pr: r.pr, head: view.head, readied, evidence });
  }
  saveLedger(d, l);
  writeJson(join(d.dir, 'ready.json'), { at: d.now.toISOString(), run: d.runId, ready });
  return { outcome: ready.length ? 'ready' : 'none', ready: ready.map(x => x.pr), skipped, ...(merged.length ? { merged } : {}) };
}

// ── notify ──────────────────────────────────────────────────────────────────────────────────────────────────────────
export function nodeNotify(d: ConductorDeps): Out {
  const r = readJson<{ run?: string; ready?: Array<{ pr: number; head: string; host: string | null; cell: string | null; evidence: boolean }> }>(join(d.dir, 'ready.json'), {});
  if (r.run !== d.runId) return { outcome: 'ok', posted: [] };
  const posted: number[] = [];
  for (const x of r.ready ?? []) {
    const body = `[FLEET-CONDUCTOR] PR #${x.pr} ready at head ${x.head.slice(0, 12)} — light pregate PASS${x.host ? ` on ${x.host}` : ''}${x.cell ? ` · cell ${x.cell}${x.evidence ? ' evidence command on the board' : ''}` : ''}`;
    if (d.ports.mail(`fleet-ready:${x.pr}:${x.head.slice(0, 12)}`, d.policy.notify.from, d.policy.notify.to, body)) posted.push(x.pr);
  }
  return { outcome: 'ok', posted };
}

// ── report ──────────────────────────────────────────────────────────────────────────────────────────────────────────
type ReportDeps = Omit<ConductorDeps, 'ports'> & { readonly ports?: Pick<ConductorDeps['ports'], 'throughput'> };

function readFleetLeadTick(d: Pick<ConductorDeps, 'dir' | 'now' | 'policy'>): Readonly<Record<string, unknown>> | null {
  try {
    const file = join(dirname(d.dir), 'fleet-lead', 'last-tick.json');
    if (!existsSync(file)) return null;
    const raw = JSON.parse(readFileSync(file, 'utf8')) as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const rec = raw as Record<string, unknown>;
    const atMs = typeof rec.at === 'number' ? rec.at : typeof rec.at === 'string' ? Date.parse(rec.at) : Number.NaN;
    if (!Number.isFinite(atMs)) return null;
    const ageMs = d.now.getTime() - atMs;
    if (ageMs < -60_000 || ageMs > d.policy.milestones.freshMin * 60_000) return null;
    return rec;
  } catch {
    return null;
  }
}

function hasHourJudgement(file: string, hour: string): boolean {
  if (!existsSync(file)) return false;
  try {
    const lines = readFileSync(file, 'utf8').split('\n');
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = JSON.parse(trimmed) as { hour?: unknown };
        if (parsed.hour === hour) return true;
      } catch { /* ignore malformed lines */ }
    }
  } catch {
    return false;
  }
  return false;
}

function judgeFleetMilestonesOncePerHour(
  d: ReportDeps,
  yieldKpi: Readonly<Record<string, unknown>> | null,
): FleetMilestoneJudgement | null {
  const cfg = d.policy.milestones;
  if (!cfg.items.length) return null;
  const hour = d.now.toISOString().slice(0, 13);
  const ledgerFile = join(d.dir, cfg.ledgerFile);
  if (hasHourJudgement(ledgerFile, hour)) return null;

  let tp: { lands: number | null; target: number | null } | null = null;
  try {
    tp = d.ports?.throughput ? d.ports.throughput() : null;
  } catch {
    tp = null;
  }
  const tpMap: Readonly<Record<string, unknown>> | null =
    tp && typeof tp === 'object' ? { lands: tp.lands, target: tp.target } : null;
  const targets: Partial<Record<string, number | null>> = {
    lands_per_hour: tp && typeof tp.target === 'number' && Number.isFinite(tp.target) && tp.target > 0 ? tp.target : null,
  };
  const judgement = judgeMilestones(
    cfg.items,
    {
      yield: yieldKpi,
      fleet_lead: readFleetLeadTick(d),
      throughput: tpMap,
    },
    targets,
    d.now,
    d.runId,
  );
  mkdirSync(d.dir, { recursive: true });
  writeJson(join(d.dir, cfg.lastFile), judgement);
  appendFileSync(ledgerFile, `${JSON.stringify(judgement)}\n`);
  return judgement;
}

export function nodeReport(d: ReportDeps): Out {
  let l: Ledger | null = null;
  if (ledgerReadState(d) === 'ok') { try { l = readLedger(d); } catch { /* unreadable */ } }
  const count = (xs: ReadonlyArray<{ readonly state?: string; readonly status?: string }>): Record<string, number> => {
    const c: Record<string, number> = {};
    for (const x of xs) { const k = x.status ?? x.state ?? '?'; c[k] = (c[k] ?? 0) + 1; }
    return c;
  };
  const run = /^[A-Za-z0-9]/.test(d.runId) && SAFE.test(d.runId) && readJson<{ nodes?: Array<{ nodeId: string; ok: boolean; reason?: string }> }>(
    graphRunPath('fleet-conductor', d.runId, dirname(dirname(d.dir))), {},
  );
  const { pregateFailureNodeId } = d.policy;
  const failedPregate = pregateFailureNodeId && run
    && run.nodes?.find(node => node.nodeId === pregateFailureNodeId && node.ok === false);
  const pregateFailure = failedPregate ? (failedPregate.reason?.split(/\r?\n/, 1)[0] || 'Pregate recipe failed') : null;
  const line = { ts: d.now.toISOString(), run: d.runId, goals: l ? count(Object.values(l.goals)) : null, batches: l ? count(Object.values(l.batches)) : null,
    ...(l && l.proposalSweep?.counts ? { proposals: l.proposalSweep.counts } : {}),
    pregates: l ? count(Object.values(l.pregates)) : null, ...(pregateFailure ? { pregateFailure } : {}) };
  writeJson(join(d.dir, 'last.json'), line);
  let placedNow: number | null = null;
  let yieldKpi: Readonly<Record<string, unknown>> | null = null;
  // FLEET-YIELD-KPI: the funnel → the owner's agent home (its agent.yaml kpis read it · a write failure never fails the report)
  try {
    const evPath = join(d.dir, 'events.jsonl');
    const evText = existsSync(evPath) ? readFileSync(evPath, 'utf8') : '';
    const events = evText.split('\n').flatMap(x => { try { return x.trim() ? [JSON.parse(x) as { run?: string; ts?: string; kind?: string; batch?: string; envelopes?: number }] : []; } catch { return []; } });
    // what the refill placed while this run was on its way counts for the run too
    const since = conductorLockHolder(d)?.at ?? d.now.toISOString();
    placedNow = events.filter(e => e.kind === 'placed' && (e.run === d.runId || (e.run?.startsWith('refill-') && (e.ts ?? '') >= since))).length;
    // Unreadable or absent ledgers are not measured zeroes.
    if (!l) throw new Error('Conductor ledger unavailable');
    const funnel = fleetYield({ events, batches: l.batches, goals: l.goals, pregates: Object.values(l.pregates) }, d.policy, d.now);
    yieldKpi = funnel.kpi as Readonly<Record<string, unknown>>;
    writeJson(join(d.dir, 'last-tick.json'), {
      ...line, ...funnel, kpiLine: `fleet_goals_to_pr_ratio ${funnel.kpi.goals_to_pr_ratio ?? 'unknown'}`,
    });
    writeJson(join(dirname(d.dir), d.policy.yield.home, d.policy.yield.file), {
      ...funnel,
      by_execution: executionYield(Object.values(l.batches), yieldSince(d)),
      pr_by_execution: executionYield(Object.values(l.batches), prYieldSince(d), 'pr', d.now.toISOString()),
      native_capability_pr_by_execution: executionYield(Object.values(l.batches).filter(b => b.missionCapability === 'native'), prYieldSince(d), 'pr', d.now.toISOString()),
      relay_capability_pr_by_execution: executionYield(Object.values(l.batches).filter(b => b.missionCapability === 'relay'), prYieldSince(d), 'pr', d.now.toISOString()),
    });
  } catch { /* the KPI stays at its last value — unmeasured past its age */ }
  let milestoneJudgement: FleetMilestoneJudgement | null = null;
  try {
    milestoneJudgement = judgeFleetMilestonesOncePerHour(d, yieldKpi);
  } catch { /* milestone judgement never blocks report lock release */ }
  releaseLock(d);
  return { outcome: 'ok', ...line, placedNow, ...(milestoneJudgement ? { milestoneJudgement: milestoneJudgement.summary } : {}) };
}

/** Nodes that read the ledger, change it and save it whole. `write` takes a turn per save instead: its time goes to brain turns. */
const LEDGER_NODES: ReadonlySet<string> = new Set(['read', 'route', 'verify', 'execution', 'place', 'harvest', 'autopsy', 'cards', 'pregate', 'pass', 'report']);
/** What the hosts say about the batches that are out, asked before the ledger is held: a slow host then costs the harvest nothing, and a freed
 *  seat is filled meanwhile. A failure here is no answer at all, so the harvest asks in its turn as before. */
export async function readBeforeTurn(d: ConductorDeps, only?: ReadonlySet<string>): Promise<ReadonlyMap<string, AheadRead>> {
  const started = Date.now();
  const rows = Object.values(readLedger(d).batches).filter(b => b.state === 'placed' && !b.gateway && !b.adopted && (!only || only.has(b.id)));
  if (!rows.length || !d.ports.readAhead) return new Map();
  try {
    const ahead = await d.ports.readAhead(rows);
    event(d, { kind: 'harvest-read-ahead', asked: rows.length, answered: ahead.size, tookMs: Date.now() - started });
    return ahead;
  } catch (error) { event(d, { kind: 'harvest-read-ahead', asked: rows.length, answered: 0, error: String(error).slice(0, 200) }); return new Map(); }
}
/** Read now, before the turn. An answer older than the longest wait for a turn is read again. */
function readFirst<T>(d: ConductorDeps, read: () => T): () => T {
  const until = Date.now() + d.policy.lock.turnWaitSec * 1000;
  let answer: () => T;
  try { const value = read(); answer = () => value; } catch (error) { answer = () => { throw error; }; }
  return () => Date.now() < until ? answer() : read();
}
const listedIn = (prs: () => readonly OpenPrLike[]): NonNullable<ConductorDeps['listedPr']> => pr => {
  const row = prs().find(p => p.number === pr) as (OpenPrLike & { isCrossRepository?: boolean }) | undefined, view = row ? prViewOf(JSON.stringify(row)) : null;
  return view && { ...view, isCrossRepository: row!.isCrossRepository };
};
/** ONE-LIST-ANSWERS-A-ROUND (12-24 08:12-08:33: with the list in place for `place` only, this node still asked GitHub about 60 to 77 pull requests in
 *  every round, for 30 seconds inside the ledger's turn, nearly all of them landed days ago). */
export function openListBeforeTurn(d: ConductorDeps): ConductorDeps {
  const { openPrs } = d.ports;
  return openPrs ? { ...d, listedPr: listedIn(readFirst(d, () => openPrs.call(d.ports))) } : d;
}
/** The lists that cost a GitHub or git call (55, 35 and 8 seconds on 12-23) are read before the turn, so the other nodes do not wait for them. */
export function listsBeforeTurn(d: ConductorDeps): ConductorDeps {
  const first = <T>(read: () => T): (() => T) => readFirst(d, read);
  const { openPrs, openRepairs, mainScenes } = d.ports, prs = openPrs ? first(() => openPrs.call(d.ports)) : undefined;
  const ready: ConductorDeps = { ...d, ...(prs ? { listedPr: listedIn(prs) } : {}), ports: { ...d.ports,
    ...(prs ? { openPrs: prs } : {}),
    ...(openRepairs ? { openRepairs: first(() => openRepairs.call(d.ports)) } : {}),
    ...(mainScenes ? { mainScenes: first(() => mainScenes.call(d.ports)) } : {}) } };
  if (!ready.listedPr || !d.ports.repairFacts) return ready;
  let timed = ready;
  if (prs && d.ports.headTimes) {
    try { const made = d.ports.headTimes(prs().flatMap(p => (p as { headRefOid?: string }).headRefOid ?? [])); const open = prs() as { number: number; headRefOid?: string }[], moved = headMoves(d.dir, d.now, open);
      timed = { ...ready, headAt: h => { const at = made.get(h); return at === undefined ? undefined : Math.max(at, moved.get(h) ?? 0); } }; }
    catch (error) { timed = { ...ready, headAt: () => undefined }; event(d, { kind: 'goal-error', at: 'head-times', error: String(error).slice(0, 300) }); }
    try { tellOwners(d, row => event(d, row)); } catch (error) { event(d, { kind: 'goal-error', at: 'tell-owners', error: String(error).slice(0, 300) }); }
    const unread = idleUnread(d);
    if (unread) event(d, { kind: 'idle-rules-unread', why: unread });
  }
  try { const l = readLedger(d); return { ...timed, closedPrs: closedAhead(timed, l, ready.listedPr), ports: { ...timed.ports, repairFacts: repairFactsAhead(timed, l, ready.listedPr) } }; }
  catch (error) { event(d, { kind: 'goal-error', at: 'repairs-ahead', error: String(error).slice(0, 300) }); return timed; }
}
/** PLACE-MANY-IN-ONE-PASS (12-23: msb1 took 12 of a pass's 90 s to say what it has installed, with three free hosts behind it). Every host is
 *  asked at the same time, before the turn; the pass goes on with the answers that came. */
export async function versionsBeforeTurn(d: ConductorDeps): Promise<ConductorDeps> {
  const ask = d.ports.installedVersionsAhead;
  if (!ask) return d;
  const started = Date.now();
  try {
    const hosts = [...d.ports.hosts(d.policy.placement.purpose)].filter(h => !d.ports.gateway?.(h)), v = versionState(dirname(dirname(d.dir)), Object.values(readLedger(d).batches));
    const versionsAhead = new Map((await Promise.all(hosts.map(async h => [h, await inTime(ask(h, v.good, v.blocked, canaryPolicy().trial.oldest(d.now)), d.policy.refill.aheadWaitSec * 1000, undefined)] as const))).filter((r): r is [string, InstalledVersions | null] => r[1] !== undefined));
    const late = hosts.filter(h => !versionsAhead.has(h));
    event(d, { kind: 'versions-read-ahead', asked: hosts.length, ...(late.length ? { late } : {}), tookMs: Date.now() - started });
    return { ...d, versionsAhead };
  } catch (error) { event(d, { kind: 'versions-read-ahead', asked: 0, error: String(error).slice(0, 200) }); return d; }
}
/** PLACE-ASKS-TOGETHER (12-23 10:00Z: in seven passes the load of one host after the other took 107 s inside the ledger's turn, and each relay key a
 *  command of its own). Both are asked for all hosts at once before the turn. What is missing is asked in the pass as before, except the load
 *  of a host that just kept silent: that host is left out of this pass only. */
export async function hostsBeforeTurn(d: ConductorDeps): Promise<ConductorDeps> {
  const { ports } = d, started = Date.now(), now = ports.clock?.() ?? Date.now(), half = d.policy.placement.loadMaxAgeMin * 30_000, waitMs = d.policy.refill.aheadWaitSec * 1000;
  const safe = async <T>(ask: () => Promise<T>, none: T): Promise<T> => { try { return await ask(); } catch (error) { event(d, { kind: 'hosts-read-ahead', error: String(error).slice(0, 200) }); return none; } };
  let hosts: string[] = [];
  try { hosts = [...ports.hosts(d.policy.placement.purpose)].filter(h => !ports.gateway?.(h)); } catch { return d; }
  // Half the age that is allowed: the pass that follows may take minutes itself.
  const old = ports.measureLoads ? hosts.filter(h => now - Date.parse(ports.batchHost?.(h)?.measuredAt ?? '') > half) : [];
  const relayed = ports.prepareRelays ? hosts.filter(h => { try { return ports.relayDoor?.(h).door === 'relay'; } catch { return false; } }) : [];
  if (!old.length && !relayed.length) return d;
  const [answered, relays] = await Promise.all([
    old.length ? safe(() => ports.measureLoads!(old, waitMs), null) : [] as string[],
    relayed.length ? safe(() => ports.prepareRelays!(relayed, waitMs), new Map<string, RelayPreparation>()) : new Map<string, RelayPreparation>(),
  ]);
  const silent = answered ? old.filter(h => !answered.includes(h)) : [];
  event(d, { kind: 'hosts-read-ahead', loads: old.length, ...(silent.length ? { silent } : {}), relays: relays.size, tookMs: Date.now() - started });
  return { ...d, loadSilent: new Set(silent), relaysAhead: relays };
}
/** LOADS-AT-THE-TURN (12-23 15:18Z: a pass read 19 loads at once, stood in line for the ledger, and by its first start they were older than the
 *  three minutes a load may be. It read twelve of them again one after the other, 46 s of the 99 it had for starts). When the turn has come, what
 *  was not read just now is read once more for all hosts together. A host that says nothing is left out of this pass. */
export async function loadsAtTurn(d: ConductorDeps): Promise<ConductorDeps> {
  const { ports } = d, waitMs = d.policy.refill.aheadWaitSec * 1000, now = ports.clock?.() ?? Date.now(), started = Date.now();
  if (!ports.measureLoads) return d;
  try {
    const old = ports.hosts(d.policy.placement.purpose).filter(h => !ports.gateway?.(h) && !d.loadSilent?.has(h) && now - Date.parse(ports.batchHost?.(h)?.measuredAt ?? '') > waitMs);
    if (!old.length) return d;
    const answered = await ports.measureLoads(old, waitMs), silent = old.filter(h => !answered.includes(h));
    event(d, { kind: 'loads-at-turn', loads: old.length, ...(silent.length ? { silent } : {}), tookMs: Date.now() - started });
    return { ...d, loadSilent: new Set([...(d.loadSilent ?? []), ...silent]) };
  } catch (error) { event(d, { kind: 'loads-at-turn', error: String(error).slice(0, 200) }); return d; }   // each is read before its start, as before
}
/** ROUND-ASKS-TOGETHER (12-23 14:07Z: of the 566 s of one pass, 94 went to the hosts, 6 to their versions and 14 to the lists, one after the other,
 *  and the 94 were one renewal command behind the other). What does not need another answer first is asked at the same time, and a host that is
 *  late misses this pass only. */
export async function askBeforeTurn(d: ConductorDeps): Promise<ConductorDeps> {
  const ask = d.ports.openRepairsAhead;
  const [versions, hosts, repairs] = await Promise.all([versionsBeforeTurn(d), hostsBeforeTurn(d),
    ask ? ask.call(d.ports).then(rows => () => rows, (error: unknown) => () => { throw error; }) : undefined]);
  let all: ConductorDeps = { ...hosts, ...(versions.versionsAhead ? { versionsAhead: versions.versionsAhead } : {}) };
  if (all.ports.cellVersionsMany) {
    // Read at once for every goal that may be asked about. When that read fails, or a cell came later, the cell is read by itself as before: one error holds nothing.
    const one = all.ports.cellVersions;
    try {
      const read = all.ports.cellVersionsMany([...new Set([...Object.values(readLedger(all).goals).filter(g => ['verified', 'routed', 'written', 'placed', 'autopsy', 'carded'].includes(g.status)).map(g => g.id), ...queuedGoalWrites(all.dir).map(w => w.id)])]);
      all = { ...all, ports: { ...all.ports, cellVersions: cell => read.get(cell) ?? one?.call(all.ports, cell) ?? [] } };
    } catch (error) { event(all, { kind: 'goal-error', at: 'cell-history-ahead', error: String(error).slice(0, 300) }); }
  }
  if (repairs) all = { ...all, ports: { ...all.ports, openRepairs: repairs } };
  if (all.ports.repairStanding?.ahead && all.ports.openPrs) {
    const open = all.ports.openPrs, prs = readFirst(all, () => open.call(all.ports));
    all = { ...all, listedPr: listedIn(prs), ports: { ...all.ports, openPrs: prs } };
    try {
      const heads = repairHeadsAhead(all, readLedger(all), all.listedPr!);
      await all.ports.repairStanding!.ahead!(heads);
    } catch (error) { event(all, { kind: 'goal-error', at: 'repair-standing-ahead', error: String(error).slice(0, 300) }); }
  }
  return askCutOffLaunches(listsBeforeTurn(all));
}
/** The deps as they are when the turn starts. */
export const atTurn = (d: ConductorDeps): ConductorDeps => d.liveNow ? { ...d, now: d.liveNow() } : d;
export { nodePrBook } from './pr-book.js';

/** HARVEST-CHORES-OUTSIDE-THE-TURN (12-23 11:49Z: the harvest held the ledger for six minutes, most of them for one `eln` or `gh` command after the other,
 *  while the refill stood outside with seats free). The board cells of what is left over are done on a copy
 *  of the ledger, and a short turn writes down what came of them. What another writer put there meanwhile stays. */
export async function harvestChores(d: ConductorDeps): Promise<void> {
  const l = readLedger(d), rests = new Map(Object.values(l.goals).flatMap(g => g.rest ? [[g.id, g.rest] as const] : []));
  const said = (at: string, run: () => void): void => { try { run(); } catch (error) { event(d, { kind: 'goal-error', at, error: String(error).slice(0, 300) }); } };
  const taken: { id: string; waits?: readonly string[] }[] = [];
  said('take-rest', () => { takeRest(d, l, taken); });
  if (!taken.length) return;
  const r = await withTurn(d, d.policy.lock.turnWaitSec * 1000, () => {
    const cur = readLedger(d);
    for (const { id, waits } of taken) {
      const g = cur.goals[id];
      if (!g || g.rest !== rests.get(id)) continue;
      if (l.goals[id]?.rest) g.restRegistered = g.rest;
      else { delete g.rest; delete g.restRegistered; }
      if (waits && g.status === 'autopsy') waitsForPieces(atTurn(d), cur, g, waits);
    }
    saveLedger(atTurn(d), cur);
  });
  if (!r.ok) event(d, { kind: 'turn-late', node: 'harvest-chores', holder: r.late });
}
/** Ask before taking the fleet turn. The dispatch record is written by HQ, never by the body. */
function securityBeforeTurn(d: ConductorDeps): SecurityAnswer[] {
  const l = readLedger(d), answers: SecurityAnswer[] = [];
  for (const g of Object.values(l.goals)) {
    if (answers.length >= 2) break;
    if (!['verified', 'routed'].includes(g.status) || g.ship || !g.batch) continue;
    const receipt = refusedSecurityCommit(g.summary ?? ''), b = l.batches[g.batch];
    if (!receipt || !b || b.executionPath !== 'subagent' || g.securityAsked?.includes(receipt.commit)) continue;
    const dispatch = readJson<{ host?: string; goals?: string[]; universe?: { headSha?: string; patchHash?: string | null } }>(join(d.dir, 'batches', `${g.batch}.dispatch.json`), {});
    const base = b.askedBases?.[g.id]?.commit ?? (g.base && /^[0-9a-f]{40}$/.test(g.base) ? g.base :
      !g.base && !repairsMain(g.id) && dispatch.host === b.host && dispatch.goals?.includes(g.id) && !dispatch.universe?.patchHash ? dispatch.universe?.headSha : undefined) ?? '';
    const cwd = d.policy.ship.cwd.replace('{seatState}', d.seatState ?? '');
    const server = d.securityServer?.(b.host, d.policy.placement.remoteRepo) ?? `${b.host}:${d.policy.placement.remoteRepo.replace(/^~\//, '')}`;
    // Its files may be fine, but the body had not finished: that is no pull request of a finished goal. The goal is made again, as before.
    const result = receipt.finished ? securityResultAgain({ cwd, server, remote: d.policy.ship.remote, base, commit: receipt.commit, ref: receipt.ref })
      : { ok: false as const, why: 'the body had not finished its goal' };
    answers.push({ goal: g.id, batch: g.batch, summary: g.summary!, base, commit: receipt.commit, result });
  }
  return answers;
}

async function harvestPersonWaits(d: ConductorDeps): Promise<void> {
  const l = readLedger(d);
  for (const b of Object.values(l.batches)) {
    if (b.state !== 'placed' || b.launching || b.gateway || b.adopted || b.executionPath === 'mission') continue;
    const early = batchAhead(d.ahead, b); // null = it still runs, which is an answer: such a host is not asked again, one after the other
    if (early === undefined && d.ports.readAhead) continue; // no early answer that still holds: the harvest asks in its turn
    const text = early === undefined ? d.ports.readBatch(b.host, b.id, b.gateway) : early;
    const out = typeof text === 'string' ? parseBatchOut(text) : null;
    for (const e of out?.envelopes ?? []) {
      const g = l.goals[e.id];
      if (e.state !== 'blocked' || !g || g.status !== 'placed' || g.batch !== b.id || !b.goals.includes(e.id)) continue;
      const question = /\bblocked on decision:\s*([^\n]+)/i.exec(e.summary)?.[1]?.trim();
      if (!question || !(g.goal ?? '').replace(/\s+/g, ' ').includes(question.replace(/\s+/g, ' '))) continue;
      const r = await pauseGoalForPerson(d, g.id, { question, expectedBatch: b.id, save: (current, goal) => {
        const saved = saveCut(d, goal, current.batches[b.id], 'waiting for person');
        return saved && saved !== 'unread' && saved.base ? { base: saved.base, head: saved.head, host: saved.host, ref: saved.ref, ...(saved.branch ? { branch: saved.branch } : {}) } : null;
      } });
      if (!r.ok) event(d, { kind: 'person-wait-refused', cell: g.id, batch: b.id, why: r.no });
    }
  }
}

export async function runConductorNode(command: string, d: ConductorDeps): Promise<Out> {
  if (!LEDGER_NODES.has(command)) return runNode(command, d);
  let questionsMs = 0;
  if (command === 'read') d = { ...openListBeforeTurn(d), securityAnswers: securityBeforeTurn(d) };
  if (command === 'harvest') {
    const q0 = Date.now();
    await d.ports.prepareActivity?.();
    const [ahead, renewedLeases] = await Promise.all([readBeforeTurn(d), renewLeasesBeforeTurn(d, readLedger(d))]);
    d = askCutOffLaunches({ ...d, ahead, renewedLeases, deferChores: true });
    await harvestPersonWaits(d);
    questionsMs = Date.now() - q0;
  }
  if (command === 'place') {
    const at = refillPlaces(d);
    if (at) {
      event(d, { kind: 'place-left-to-refill', refillAt: at });
      const done = await withTurn(d, d.policy.lock.turnWaitSec * 1000, () => settleRail(d));   // the part of this node that is not a placement
      if (!done.ok) event(d, { kind: 'turn-late', node: command, holder: done.late });
      return { outcome: 'none', why: 'the refill places these goals', refillAt: at };
    }
    d = await askBeforeTurn(d);
    const failedHosts = new Set<string>();
    const placed: LaunchRound['placed'] = [], failed: LaunchRound['failed'] = [], pending: string[] = [];
    let rest: Out = { outcome: 'none' };
    for (;;) {
      const ports = d.ports;
      const round = {
        ...d,
        ports: {
          ...ports,
          hosts: (purpose: string, placement?: Parameters<ConductorPorts['hosts']>[1]) => {
            const allow = (host: string) => purpose !== d.policy.placement.purpose || !failedHosts.has(host);
            const next = placement && purpose === d.policy.placement.purpose
              ? { ...placement, candidates: placement.candidates.filter(c => allow(c.host)) }
              : placement;
            return (next ? ports.hosts(purpose, next) : ports.hosts(purpose)).filter(allow);
          },
        },
      };
      const r = await withTurn(round, d.policy.lock.turnWaitSec * 1000, () => runNode('place', { ...atTurn(round), deferLaunch: d.deferLaunch ?? true }));
      if (!r.ok) {
        event(d, { kind: 'turn-late', node: command, holder: r.late });
        return { outcome: 'error', error: `the ledger stayed with ${r.late}` };
      }
      const jobs = (r.value.queuedLaunches as LaunchJob[] | undefined) ?? [];
      const { queuedLaunches: _q, ...value } = r.value;
      rest = value;
      if (!jobs.length) break;
      const launched = await runPendingLaunches(atTurn(d), jobs, d.policy.refill.launchWaitSec * 1000);
      leaveStarters();
      placed.push(...launched.placed);
      pending.push(...launched.pending, ...launched.open);
      failed.push(...launched.failed);
      for (const f of launched.failed) failedHosts.add(f.host);
      if (!launched.failed.length) break;
    }
    if (placed.length) return { ...rest, outcome: 'placed', host: placed[0]!.host, batch: placed[0]!.batch, goals: placed.reduce((n, p) => n + p.goals, 0), batches: placed, ...(pending.length ? { pending } : {}), ...(failed.length ? { failed } : {}) };
    if (pending.length) return { ...rest, outcome: 'none', why: 'Awaiting mission status', pending };
    if (failed.length) return { ...rest, outcome: 'refused', hosts: failed.map(f => f.host), why: failed.map(f => `${f.host}: ${f.detail}`).join(' · ').slice(0, 600) };
    return rest;
  }
  const t0 = Date.now();
  const r = await withTurn(d, d.policy.lock.turnWaitSec * 1000, () => runNode(command, atTurn(d)));
  const turnMs = Date.now() - t0;
  if (r.ok && command === 'harvest') {
    event(d, { kind: 'harvest-timing', questionsMs, turnMs });
    await harvestChores(d);
  }
  if (r.ok) return r.value;
  event(d, { kind: 'turn-late', node: command, holder: r.late });
  return command === 'read' ? { outcome: 'busy', holder: r.late } : { outcome: 'error', error: `the ledger stayed with ${r.late}` };
}
export async function settleRail(d: ConductorDeps): Promise<void> {
  try {
    const { liveRailIo } = await import('../stage-ledger/rail-live.js');
    const { io } = liveRailIo({ stateRoot: dirname(dirname(d.dir)) });
    if (io) {
      try { await (await import('../stage-ledger/rail-interruption.js')).settleInterruptions(io, d.now); }
      catch (error) { event(d, { kind: 'rail-interruption', error: String(error).slice(0, 300) }); }
      (await import('../stage-ledger/rail-install-checks.js')).settleInstallChecks(io, d.now);
    }
  } catch (error) { event(d, { kind: 'rail-interruption', error: String(error).slice(0, 300) }); }
}
/** ONE-PLACER (12-23 14:05Z: the round placed for 422 s with the build it had started with, while the refill, one install newer, stood in line for the
 *  same goals). The refill looks every few seconds and places the same goals by the same rules, so a round leaves them to it. No sign of the
 *  refill for a whole window and its wait = the round places as before. The time is the refill's last look, or null. */
export function refillPlaces(d: ConductorDeps): string | null {
  const { loopSec, turnWaitSec } = d.policy.refill, last = readJson<{ at?: string }>(join(d.dir, REFILL_FILE), {}).at, age = +d.now - Date.parse(last ?? '');
  return last && age > -60_000 && age <= (loopSec + turnWaitSec) * 1000 ? last : null;
}
async function runNode(command: string, d: ConductorDeps): Promise<Out> {
  switch (command) {
    case 'read': {
      const out = await nodeRead(d);
      markConductorTurns(d.dir, d.runId);
      return out;
    }
    case 'route': return nodeRoute(d);
    case 'write': return nodeWrite(d);
    case 'verify': return nodeVerify(d);
    case 'execution': return nodeExecution(d);
    case 'place': {
      // a refill between the two nodes wrote its own plan; without this run's plan every goal would fall back to a capsule
      if (readJson<{ run?: string }>(executionPlanPath(d), {}).run?.startsWith('refill-')) nodeExecution(d);
      const out = nodePlace(d);
      await settleRail(d);
      return out;
    }
    case 'refill': return (await import('./refill.js')).nodeRefill(d);   // its own trigger (graphs/triggers/fleet-refill.yaml)
    case 'harvest': await d.ports.prepareActivity?.(); return nodeHarvest(d);
    case 'pr-book': return nodePrBook(d);
    case 'autopsy': return nodeAutopsy(d);
    case 'cards': return nodeCards(d);
    case 'pregate': return nodePregate(d);
    case 'pass': return nodePass(d);
    case 'notify': return nodeNotify(d);
    case 'report': {
      const report = nodeReport(d);
      try {
        const { observeFleet } = await import('../supply-refill/depth.js');
        await observeFleet(dirname(dirname(d.dir)), d.dir, d.runId, d.now, report.placedNow as number | null);
      } catch (error) { event(d, { kind: 'supply-watch-error', error: String(error) }); }
      return report;
    }
    case 'revive-infra': return reviveInfraCarded(d);   // one-shot (not a graph node)
    case 'checkpoint': {
      const started = Date.now(), out = nodePull(d);
      if (!d.ports.endedBodies || !d.checkpoint) return out;
      const seen = noticeEndedBodies({ ...d, staleMin: d.policy.lock.staleMin }, Object.values(readLedger(d).batches), d.ports.endedBodies, () => Date.now() - started < d.checkpoint!.hq.budgetSec * 1000);
      if (seen.ended.length) event(d, { kind: 'body-ended', batches: seen.ended });
      return { ...out, ...seen };
    }   // SPOT-WORK-CHECKPOINT-TO-HQ ⊕ body-ended.ts: its own trigger (graphs/triggers/spot-checkpoint.yaml)
    case 'resume-elsewhere': return nodeResumeElsewhere(d);
    default: return { outcome: 'error', error: `unknown fleet-conductor node: ${command}` };
  }
}

/** Walk the graph YAML's own edges in process (sims): entry → node (recipe cmd:fleet-conductor-<command>) → outcome edge →
 *  … → a terminal. Returns the path. The trigger registry runs the same file through the graph runner in live. */
export async function walkConductorGraph(d: ConductorDeps, graphPath = fleetConductorGraphPath()): Promise<{ path: string[]; outcomes: string[]; terminal: string }> {
  const g = readGraphFile(graphPath) as { entry_node: string; terminal_nodes: string[];
    nodes: Array<{ node_id: string; recipe?: string; max_visits: number }>; edges: Array<{ from: string; map: Record<string, string> }> };
  const path: string[] = []; const outcomes: string[] = []; const visits: Record<string, number> = {};
  let cur = g.entry_node;
  while (!g.terminal_nodes.includes(cur)) {
    const node = g.nodes.find(n => n.node_id === cur);
    if (!node) throw new Error(`fleet-conductor graph: no node ${cur}`);
    visits[cur] = (visits[cur] ?? 0) + 1;
    if (visits[cur]! > node.max_visits) throw new Error(`fleet-conductor graph: ${cur} over max_visits`);
    const cmd = /^cmd:fleet-conductor-([a-z-]+)$/.exec(node.recipe ?? '')?.[1];
    if (!cmd) throw new Error(`fleet-conductor graph: ${cur} has no fleet-conductor recipe`);
    let out: Out;
    try { out = await runConductorNode(cmd, d); } catch (e) { out = { outcome: 'error', error: String(e) }; }
    path.push(cur); outcomes.push(out.outcome);
    const next = g.edges.find(e => e.from === cur)?.map[out.outcome];
    if (!next) throw new Error(`fleet-conductor graph: ${cur} outcome ${out.outcome} has no edge`);
    cur = next;
  }
  return { path, outcomes, terminal: cur };
}

// ── live wiring (graph runner `cmd:` recipe) ───────────────────────────────────────────────────────────────────────
interface NodeContext { runId?: string; input?: { vars?: { stateRoot?: string; seatState?: string } } }
const SAFE = /^[A-Za-z0-9._-]+$/;
const lastLineOf = (t: string): string => t.trim().split('\n').filter(Boolean).at(-1) ?? '';

/** `ship-one` of this file, with the job on its stdin. A child that hangs is stopped before its ticket may be taken over. */
function shipInChild(job: ShipTicketJob, staleMs: number): Promise<ShipToHqResult> {
  return new Promise(done => {
    const child = spawn(process.execPath, [import.meta.path, 'ship-one'], { stdio: ['pipe', 'pipe', 'ignore'] });
    const timer = setTimeout(() => child.kill('SIGKILL'), staleMs * 0.9); // not-policy: ends before the ticket is stale
    let out = '';
    child.stdout.on('data', (chunk: Buffer) => { out += String(chunk); });
    child.stdin.on('error', () => { /* `close` answers for it */ });
    child.on('error', e => { clearTimeout(timer); done({ ok: false, detail: `ship process: ${String(e).slice(0, 200)}` }); });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      try {
        const r = JSON.parse(out.trim().split('\n').at(-1) ?? '') as { ok?: unknown; error?: string };
        done(typeof r.ok === 'boolean' ? r as ShipToHqResult : { ok: false, detail: `ship process: ${r.error ?? 'no answer'}` });
      } catch { done({ ok: false, detail: `ship process ended without an answer (${signal ?? `exit ${code}`})` }); }
    });
    child.stdin.end(JSON.stringify(job));
  });
}
/** SPOT-SHIP-VIA-HQ live port: `git fetch <host>:<fleet checkout> +refs/heads/<branch>:<fetch_ref_prefix><goal>` over ssh (HQ's own ssh
 *  alias · BatchMode) → `git push <remote> <head>:refs/heads/<branch>` (never forced · a non-fast-forward is a failure, not an
 *  overwrite) → the open PR of that branch, else `gh pr create --draft` — all with HQ's own git remote and gh (the gh door). */
/** `eln harness stop <number>`: the door that ends one asked goal of the fleet · null = no goal has this number here. */
export function stopAskedGoal(runId: string, by: string | undefined, why: string | undefined): { ok: boolean; detail: string } | null {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const { effectiveInstanceRoot } = require('../../instance/resolve.js') as typeof import('../../instance/resolve.js');
  const { withConductorLock } = require('./external-goal.js') as typeof import('./external-goal.js');
  /* eslint-enable @typescript-eslint/no-require-imports */
  const policy = loadFleetConductorPolicy(), dir = join(effectiveInstanceRoot(), 'loop-agents', 'fleet-conductor');
  if (!existsSync(join(dir, 'ledger.json'))) return null;
  return stopAsked({ work: policy.placement.remoteWork, knows: run => !!askedRow(readJson<{ goals?: Record<string, GoalRow> }>(join(dir, 'ledger.json'), {}).goals ?? {}, run), write: fn => withConductorLock(dir, `ask-stop-${process.pid}`, new Date(), policy.lock.staleMin, fn), now: () => new Date(),
    tell: sshTell(sshArgvFor(policy.placement.sshArgv, true), policy.placement.readTimeoutSec) }, runId, by, why);
}

export function liveShipToHq(...[input, policy, cwd, gh]: Parameters<typeof shipBranch>): ReturnType<typeof shipBranch> & { conflicts?: string[] } {
  const r = shipBranch(input, policy, cwd, gh);
  if (!r.ok || !r.pr || input.repair || input.repairKey) return r;
  // `shipBranch` fetched main a moment ago. A merge that cannot be read is no answer: then the gate says it, as before.
  const m = spawnSync('git', ['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', `${policy.ship.fetchRefPrefix}base/${policy.ship.base}`, r.head], { cwd, encoding: 'utf8', timeout: policy.ship.timeoutSec * 1000 });
  const conflicts = m.status === 1 ? m.stdout.split('\0').slice(1).filter(Boolean) : [];
  return conflicts.length ? { ...r, conflicts } : r;
}

function shipBranch(input: { gatewayBatch?: string; /** the branch on the host when it has another name there */ from?: string; host: string; branch: string; goalId: string; title: string; body: string; expectedHead?: string; securityCommit?: string; repo?: string; missionCheck?: boolean; draft?: boolean; repairKey?: string; /** A slice of a union: its branch goes up and the union opens the pull request (`pr` is 0) */ branchOnly?: boolean; scenesAsked?: boolean; /** Why this commit may not go up, read at HQ before it does */ refuses?: (head: string) => string | null;
  repair?: { pr: number; branch: string; head: string; start?: string; proposal?: string; stillOpen: () => boolean; carryHolds?: (pr: number) => boolean; closeOriginal?: (pr: number) => boolean; reopenOriginal?: () => boolean; pushed?: (head: string, did: string) => void; /** Why these files may not go out from a light body */ refuses?: (files: readonly string[]) => string | null } }, policy: FleetConductorPolicy, cwd: string,
  gh?: typeof import('../../git-fs/gh-cli.js').runGhCliWithResult):
  { ok: true; pr: number; head: string; url?: string; created?: boolean } | { ok: false; detail: string; /** The branch could not be read from the server at all */ unreached?: true } {
  const sh = policy.ship;
  if (!SAFE.test(input.host) || !SAFE.test(input.goalId) || !/^[A-Za-z0-9._/-]+$/.test(input.branch) || input.branch.includes('..')) return { ok: false, detail: 'unsafe host, goal or branch' };
  const git = (args: string[], env: Record<string, string> = {}) => spawnSync('git', args, { cwd, encoding: 'utf8', timeout: sh.timeoutSec * 1000, env: { ...process.env, ...env } });
  const why = (step: string, r: ReturnType<typeof git>): string => {
    const lines = redactSecretText(String(r.stderr || r.stdout || r.error || `exit ${r.status}${r.signal ? ` signal ${r.signal}` : ''}`)).trim().split(/\r?\n/).filter(Boolean);
    return `${step}: ${lines.slice(-2).reverse().join(' · ')}`;
  };
  const ref = `${sh.fetchRefPrefix}${input.goalId}`;
  // MISSION-AUTO-HARVEST: a supervisor mission ships from its own checkout on the host (a worktree of the host's repo)
  if (input.repo !== undefined && (!/^~?[A-Za-z0-9._/-]+$/.test(input.repo) || input.repo.includes('..'))) return { ok: false, detail: 'unsafe repo path' };
  const repo = (input.repo ?? policy.placement.remoteRepo).replace(/^~\//, '');
  if (input.gatewayBatch && (!SAFE.test(input.gatewayBatch) || input.branch !== 'OP/spot-' + input.gatewayBatch))
    return { ok: false, detail: 'Mismatched gateway branch' };
  if (input.securityCommit && (!/^[0-9a-f]{40}$/.test(input.securityCommit) || input.expectedHead !== input.securityCommit)) return { ok: false, detail: 'invalid security recheck pin' };
  const f = input.securityCommit ? git(['update-ref', ref, `refs/elanous/security-recheck/${input.securityCommit}`])
    : input.gatewayBatch ? git(['update-ref', ref, 'refs/spot/verified/' + input.gatewayBatch])
    : git(['fetch', '-q', `${input.host}:${repo}`, `+refs/heads/${input.from ?? input.branch}:${ref}`], { GIT_SSH_COMMAND: sh.gitSsh });
  const head = String(git(['rev-parse', '--verify', `${ref}^{commit}`]).stdout ?? '').trim();
  // HQ keeps what it fetched before, so a repair asked about again goes out though its host is gone.
  if (f.status !== 0 && !(input.repair && input.expectedHead && head === input.expectedHead)) return { ok: false, detail: why('fetch', f), unreached: true };
  if (!/^[0-9a-f]{40}$/.test(head)) return { ok: false, detail: `fetch: ${ref} is not a commit` };
  if (input.expectedHead && head !== input.expectedHead) return { ok: false, detail: `fetch: expected head ${input.expectedHead}, fetched head ${head}` };
  if (input.missionCheck) {
    // The compiler runs on the worker's clean checkout, not HQ's fetched copy. Only an answer for this fetched SHA permits publication.
    const cmd = `cd '${repo}' && test "$(git rev-parse HEAD)" = '${head}' && test -z "$(git status --porcelain --untracked-files=all)" && base=$(git merge-base '${head}' refs/remotes/origin/main) && test -n "$base" && TSC_BASE_REF="$base" bun run scripts/ci-typecheck-changed.ts --local && test "$(git rev-parse HEAD)" = '${head}' && test -z "$(git status --porcelain --untracked-files=all)" && printf '\\nchecked ${head}\\n'`;
    const quoted = "'" + cmd.replaceAll("'", "'\\''") + "'";
    const check = spawnSync('sh', ['-c', `${sh.gitSsh} ${input.host} ${quoted}`], { cwd, encoding: 'utf8', timeout: sh.timeoutSec * 1000, maxBuffer: policy.placement.spawnMaxBufferBytes });
    if (check.status !== 0 || !String(check.stdout).trim().endsWith(`checked ${head}`)) {
      const text = `${check.stdout ?? ''}\n${check.stderr ?? ''}\n${check.error ?? ''}`;
      const diagnostics = text.split('\n').filter(line => /error TS\d+/.test(line));
      return { ok: false, detail: `worker changed-tsc: ${(diagnostics.length ? diagnostics.join(' ') : text.trim()).slice(0, 2000) || `exit ${check.status}`}` };
    }
  }
  if (input.branchOnly) {
    const no = input.refuses?.(head);
    if (no) return { ok: false, detail: no };
    const up = git(['push', '-q', sh.remote, `${head}:refs/heads/${input.branch}`]);
    return up.status === 0 ? { ok: true, pr: 0, head } : { ok: false, detail: why('push', up) };
  }
  const mainRef = `${sh.fetchRefPrefix}base/${sh.base}`;
  const readBase = () => git(['fetch', '-q', '--no-tags', '--refmap=', sh.remote, `+refs/heads/${sh.base}:${mainRef}`]);
  let fMain = readBase();
  if (fMain.status !== 0) fMain = readBase();   // another ship may write the same ref at this moment
  if (fMain.status !== 0) return { ok: false, detail: why('fetch main', fMain) };
  const underMain = git(['merge-base', '--is-ancestor', head, mainRef]);
  if (underMain.status !== 0 && !(underMain.status === 1 && !/^(error|fatal):/m.test(String(underMain.stderr ?? '')))) {
    return { ok: false, detail: why('merge-base', underMain) };
  }
  const onMain = underMain.status === 0;
  // Stop the directly recognizable reversal before a branch can be pushed or
  // a PR can be opened. Other reversal forms and a reader hold are separate work.
  if (/^(?:FU-MAIN-|MAIN-RED-|RECOVERY(?:-|$))/.test(input.goalId)) {
    const fork = git(['merge-base', mainRef, head]);
    if (fork.status !== 0) return { ok: false, detail: why('main repair base', fork) };
    const base = fork.stdout.trim();
    const names = git(['diff', '--no-renames', '--name-only', '-z', base, head]);
    if (names.status !== 0) return { ok: false, detail: why('main repair files', names) };
    for (const file of names.stdout.split('\0').filter(Boolean)) {
      if (!/(?:\.test\.|\.spec\.|(?:^|\/)test\/|^src\/ux-sim\/)/i.test(file)) continue;
      const diff = git(['diff', '--no-ext-diff', '--no-renames', '--unified=0', base, head, '--', file]);
      const result = git(['show', `${head}:${file}`]);
      if (diff.status !== 0 || result.status !== 0) continue;
      const lines = diff.stdout.split('\n');
      const old = lines.filter(x => x.startsWith('-') && !x.startsWith('---')).map(x => x.slice(1));
      const added = lines.filter(x => x.startsWith('+') && !x.startsWith('+++')).map(x => x.slice(1));
      const reversal = reversedRefusal(file, old, added, result.stdout);
      if (reversal) return { ok: false, detail: `main repair needs a reader: ${reversal}` };
    }
  }
  if (input.repairKey) {
    if (onMain) return { ok: false, detail: `${NOTHING_TO_SHIP}: ${input.branch} at ${head.slice(0, 12)} has no commit that ${sh.base} lacks` };
    try {
      const io = repairIo(cwd, input.title);
      const result = publishRepair(input.repairKey, input.body, { ...io, push(branch, prior) {
        if (prior) io.check(prior);
        const pushed = git(['push', '-q', sh.remote, head + ':refs/heads/' + branch]);
        if (pushed.status !== 0) throw Error(why('repair push', pushed));
        return head;
      } });
      return { ok: true, pr: result.pr, head };
    } catch (error) { return { ok: false, detail: String(error) }; }
  }
  const repair = input.repair;
  if (repair) {
    if (!input.expectedHead || head === repair.head || git(['merge-base', '--is-ancestor', repair.head, head]).status !== 0)
      return { ok: false, detail: 'repair does not extend the bundled head' };
    const rule = ruleRewritten(git, mainRef, repair.head, head);   // of every body: the heavy ones too
    if (rule) return { ok: false, detail: rule };
    if (repair.refuses) {
      // What the new head has other than main, not what changed since the old head: a repair that merges main brings main's files with it, and
      // on 12-23 five finished repairs were refused for a file only main had changed. A file of main that the merge left different still counts.
      const main = `${sh.fetchRefPrefix}base/${sh.base}`, read = ['fetch', '-q', '--no-tags', '--refmap=', sh.remote, `+refs/heads/${sh.base}:${main}`];
      const got = git(read).status === 0 ? null : git(read);   // another ship may write the same ref at this moment
      if (got && got.status !== 0) return { ok: false, detail: why('repair main', got) };
      const left = git(['merge-base', main, head]);
      if (left.status !== 0) return { ok: false, detail: why('repair base', left) };
      const touched = git(['diff', '--no-renames', '--name-only', '-z', left.stdout.trim(), head]);
      if (touched.status !== 0) return { ok: false, detail: why('repair files', touched) };
      const kept = repair.refuses(touched.stdout.split('\0').filter(Boolean));
      if (kept) return { ok: false, detail: `${NOT_FOR_LIGHT}: ${kept}` };
      const changed = git(['diff', '--no-renames', '--name-only', '-z', repair.head, head]);
      if (changed.status !== 0) return { ok: false, detail: why('repair tests', changed) };
      // where the pull request left main before this repair: a merge moves the common base, and then main's own removals look like losses
      const forked = git(['merge-base', main, repair.head]);
      if (forked.status !== 0) return { ok: false, detail: why('repair base', forked) };
      const show = (rev: string, path: string): string | null => { const r = git(['show', `${rev}:${path}`]); return r.status === 0 ? r.stdout : null; }, base = forked.stdout.trim();
      // A repair that merged main changes the thousands of tests main changed. Those the pull request
      // itself did not touch and the repair left as main has them are not read: four reads each took minutes.
      const moved = git(['diff', '--no-renames', '--name-only', '-z', base, left.stdout.trim()]);
      const its = git(['diff', '--no-renames', '--name-only', '-z', base, repair.head]);
      if (moved.status !== 0 || its.status !== 0) return { ok: false, detail: why('repair tests', moved.status !== 0 ? moved : its) };
      const own = new Set([...touched.stdout.split('\0'), ...its.stdout.split('\0')]), mains = new Set(moved.stdout.split('\0'));
      const lost = lostTest(show, { from: repair.head, head, main, base }, changed.stdout.split('\0').filter(f => f && (own.has(f) || !mains.has(f))))
        ?? (repair.start ? lostOfMain(show, { main: `${repair.start}^2`, head, from: repair.head, base }, touched.stdout.split('\0').filter(Boolean)) : null);
      if (lost) return { ok: false, detail: `${NOT_FOR_LIGHT}: ${lost}` };
      if (repair.start) {
        const marked = conflictMarkerFiles(cwd, main, head);
        if (!marked) return { ok: false, detail: 'repair markers: could not be read' };
        if (marked.length) return { ok: false, detail: `${NOT_FOR_LIGHT}: conflict markers left in ${marked.slice(0, 5).join(', ')}` };
      }
    }
    if (repair.proposal) {
      if (repair.proposal !== fillProposalBranch(policy.foreignPr, repair.pr, repair.head) || !policy.foreignPr.ownBranch.test(repair.proposal) || !repair.refuses || !repair.carryHolds || !repair.closeOriginal || !repair.reopenOriginal)
        return { ok: false, detail: 'invalid proposal repair authorization' };
      if (!repair.stillOpen()) return { ok: false, detail: 'head-moved or PR no longer open' };
      const original = `refs/heads/${repair.branch}`, tip = git(['ls-remote', '--refs', sh.remote, original]);
      if (tip.status !== 0 || tip.stdout.trim() !== `${repair.head}\t${original}`) return { ok: false, detail: 'head-moved or PR no longer open' };
      const push = git(['push', '-q', sh.remote, `${head}:refs/heads/${repair.proposal}`]);
      if (push.status !== 0) return { ok: false, detail: why('proposal push', push) };
      const run = gh ?? (require('../../git-fs/gh-cli.js') as typeof import('../../git-fs/gh-cli.js')).runGhCliWithResult;
      const made = run(['pr', 'create', '--draft', '--base', sh.base, '--head', repair.proposal, '--title', input.title,
        '--body', `Continues #${repair.pr}.\n\n${input.body}`, ...sh.labels.flatMap(x => ['--label', x])], { cwd });
      const text = `${made.stdout.toString('utf8')}\n${made.stderr?.toString('utf8') ?? ''}`;
      const url = /(https?:\/\/[^\s]+\/pull\/(\d+))/.exec(text);
      if (!url || !(made.ok || /already exists/.test(text))) return { ok: false, detail: `pr create: ${redactSecretText(text).trim().slice(-300)}` };
      const pr = Number(url[2]);
      if (!made.ok) {
        const view = run(['pr', 'view', String(pr), '--json', 'state,headRefName,baseRefName,headRefOid,body'], { cwd });
        try {
          const row = JSON.parse(view.stdout.toString('utf8')) as { state?: string; headRefName?: string; baseRefName?: string; headRefOid?: string; body?: string };
          if (!view.ok || row.state !== 'OPEN' || row.headRefName !== repair.proposal || row.baseRefName !== sh.base || row.headRefOid !== head || !row.body?.startsWith(`Continues #${repair.pr}.\n`))
            return { ok: false, detail: `proposal #${pr} could not be verified` };
        } catch { return { ok: false, detail: `proposal #${pr} could not be verified` }; }
      }
      if (!repair.carryHolds(pr)) return { ok: false, detail: `proposal #${pr} opened; could not carry holds` };
      if (!repair.stillOpen()) return { ok: false, detail: `head-moved after proposal #${pr} opened; original remains open` };
      if (!repair.carryHolds(pr)) return { ok: false, detail: `proposal #${pr} opened; holds changed before close` };
      const latest = git(['ls-remote', '--refs', sh.remote, original]);
      if (latest.status !== 0 || latest.stdout.trim() !== `${repair.head}\t${original}`) return { ok: false, detail: `head-moved after proposal #${pr} opened; original remains open` };
      if (!repair.closeOriginal(pr)) return { ok: false, detail: `proposal #${pr} opened; original could not be closed` };
      // GitHub cannot close conditionally on a head. If it raced the close, reopen the original.
      const after = git(['ls-remote', '--refs', sh.remote, original]);
      if (after.status !== 0 || after.stdout.trim() !== `${repair.head}\t${original}`) {
        const reopened = repair.reopenOriginal();
        return { ok: false, detail: `head-moved while closing after proposal #${pr}; ${reopened ? 'original reopened' : 'original needs reopening'}` };
      }
      return { ok: true, pr, head, url: url[1], created: made.ok };
    }
    const dest = `refs/heads/${repair.branch}`;
    if (!repair.stillOpen()) return { ok: false, detail: 'head-moved or PR no longer open' };
    const tip = git(['ls-remote', '--refs', sh.remote, dest]);
    if (tip.status !== 0 || tip.stdout.trim() !== `${repair.head}\t${dest}`)
      return { ok: false, detail: 'head-moved or PR no longer open' };
    // A plain push rejects divergence, but would accept a reset to an ancestor. Check the
    // advertisement from this very push, then let receive-pack compare that old SHA atomically.
    const prior = git(['rev-parse', '--path-format=absolute', '--git-path', 'hooks/pre-push']);
    if (prior.status !== 0) return { ok: false, detail: why('pre-push', prior) };
    const hooks = mkdtempSync(join(tmpdir(), 'hq-repair-'));
    try {
      writeFileSync(join(hooks, 'pre-push'), `#!/bin/sh
set -eu
read -r local_ref local_sha remote_ref remote_sha
[ "$remote_ref" = "$HQ_DEST" ] && [ "$remote_sha" = "$HQ_OLD" ] && [ "$local_sha" = "$HQ_NEW" ] || exit 1
if read -r extra; then exit 1; fi
if [ -x "$HQ_HOOK" ]; then
  printf '%s %s %s %s\n' "$local_ref" "$local_sha" "$remote_ref" "$remote_sha" | "$HQ_HOOK" "$@"
fi
`, { mode: 0o700 });
      const push = git(['-c', 'core.hooksPath=' + hooks, 'push', '-q', sh.remote, head + ':' + dest],
        { HQ_HOOK: prior.stdout.trim(), HQ_DEST: dest, HQ_OLD: repair.head, HQ_NEW: head });
      if (push.status === 0) {
        // The files say what was done. The first line of a body's commit is the first line of its task (12-24, #50814: «Overlap at start (untrusted …»).
        repair.pushed?.(head, pushedText(git, repair.head, head, repair.start));
        return { ok: true, pr: repair.pr, head };
      }
      // Somebody may have pushed after the check above, and then the refusal is git's own. The branch says which it was.
      const now = git(['ls-remote', '--refs', sh.remote, dest]);
      if (now.status !== 0 || now.stdout.trim() === `${repair.head}\t${dest}`) return { ok: false, detail: why('push', push) };
      return now.stdout.trim() === `${head}\t${dest}` ? { ok: true, pr: repair.pr, head } : { ok: false, detail: `head-moved while HQ pushed: ${why('push', push)}` };
    } finally { rmSync(hooks, { recursive: true, force: true }); }
  }
  // A capsule that ended «needs-decompose» still named its branch: three such branches stood at the main they were cut from (12-22).
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { runGhCliWithResult } = require('../../git-fs/gh-cli.js') as typeof import('../../git-fs/gh-cli.js');
  const holds = (pr: number, prHead: string): boolean | null => {
    const has = () => objectPresence(cwd, `${prHead}^{commit}`);
    const first = has();
    if (first === 'not known in time') return null;
    if (first === 'not there') spawnSync('git', ['fetch', '-q', '--no-tags', sh.remote, prHead],
      { cwd, encoding: 'utf8', timeout: gitControlPolicy.fetchTimeoutMs });
    if (first !== 'there' && has() !== 'there') return null;
    const under = git(['merge-base', '--is-ancestor', head, prHead]);
    // Git 2.43 ends with 1 also when it could not read a parent, and says so on stderr: that is «not known», never «not there».
    return under.status === 0 ? true : under.status === 1 && !/^(error|fatal):/m.test(String(under.stderr ?? '')) ? false : null;
  };
  const branchPr = () => prOfBranch(head, input.branch, args => (gh ?? runGhCliWithResult)(args, { cwd }), holds);
  if (onMain) {
    // Main holds the commit: as one of its own (the branch is empty) or behind a merge — then a PR brought it, and that PR is the receipt.
    const line = git(['log', '--first-parent', '--format=%P', mainRef, `^${head}`]);
    const next = String(line.stdout ?? '').trim().split('\n').at(-1)!;
    const landed = line.status === 0 && (!next || next.split(' ')[0] === head) ? {} : branchPr();
    if (landed.pr) return { ok: true, pr: landed.pr, head, url: landed.url };
    return { ok: false, detail: landed.error ?? `${NOTHING_TO_SHIP}: ${input.branch} at ${head.slice(0, 12)} has no commit that ${sh.base} lacks` };
  }
  // ONE-HEAD-ONE-PR: a mission that opened its own PR got a second one here for the same commit (6 of them on 12-23).
  const heads = spawnSync('git', ['ls-remote', '--heads', sh.remote], { cwd, encoding: 'utf8', timeout: sh.timeoutSec * 1000, maxBuffer: policy.placement.spawnMaxBufferBytes });
  const own = openPrOfHead(head, { ...heads, mustHaveBranch: true }, args => (gh ?? runGhCliWithResult)(args, { cwd }), openPrNumberOf);
  if (own.error) return { ok: false, detail: own.error };
  if (own.pr) return { ok: true, pr: own.pr, head, url: own.url };
  // Asked before the push: the branch of a PR that took more commits refuses this head, and an ended PR's branch is not to be made again.
  // #46686 r1 rule 3: an answer that is not a PR list (or a failed call) is never «no PR yet» — a second PR for the branch is not opened
  const known = branchPr();
  if (known.error) return { ok: false, detail: known.error };
  if (known.pr && known.held) return { ok: true, pr: known.pr, head, url: known.url };
  const p = git(['push', '-q', sh.remote, `${head}:refs/heads/${input.branch}`]);
  if (p.status !== 0) return { ok: false, detail: why('push', p) };
  if (known.pr) return { ok: true, pr: known.pr, head, url: known.url };
  // A declaration alone is not evidence that checks stayed intact. Leave the landing rule in force until the committed diff is verified.
  const body = input.body;
  const made = (gh ?? runGhCliWithResult)(['pr', 'create', ...(input.draft === false ? [] : ['--draft']), '--base', sh.base, '--head', input.branch, '--title', input.title, '--body', body,
    ...sh.labels.flatMap(x => ['--label', x])], { cwd });
  // «a pull request for branch … already exists: <url>» (a snapshot that had not seen it yet) is that PR, not a failure
  const text = `${made.stdout.toString('utf8')}\n${made.stderr?.toString('utf8') ?? ''}`;
  const url = /(https?:\/\/[^\s]+\/pull\/(\d+))/.exec(text);
  if (!url || !(made.ok || /already exists/.test(text))) return { ok: false, detail: `pr create: ${redactSecretText(text).trim().split(/\r?\n/).filter(Boolean).at(-1) ?? 'no output'}` };
  return { ok: true, pr: Number(url[2]), head, url: url[1], created: made.ok };
}

/** #46686 r1 rule 3: a `gh pr view --json state,isDraft,headRefOid,…` answer → the view the nodes read, only when its shape holds (state ·
 *  draft flag · a 40-hex head; the optional fields typed) · anything else = null (unreadable: the callers wait for the next tick). */
export function prViewOf(stdout: string): { state: string; isDraft: boolean; head: string; branch?: string; base?: string; title?: string; body?: string; labels: string[] } | null {
  let j: Record<string, unknown>;
  try { const v = JSON.parse(stdout) as unknown; if (!v || typeof v !== 'object' || Array.isArray(v)) return null; j = v as Record<string, unknown>; } catch { return null; }
  const opt = (k: string): string | undefined => (typeof j[k] === 'string' ? j[k] as string : undefined);
  if (typeof j.state !== 'string' || !j.state || typeof j.isDraft !== 'boolean' || typeof j.headRefOid !== 'string' || !/^[0-9a-f]{40}$/.test(j.headRefOid)) return null;
  if (j.labels !== undefined && !Array.isArray(j.labels)) return null;
  const labels = ((j.labels ?? []) as unknown[]).map(x => (x && typeof x === 'object' && typeof (x as { name?: unknown }).name === 'string' ? (x as { name: string }).name : '')).filter(Boolean);
  return { state: j.state, isDraft: j.isDraft, head: j.headRefOid, branch: opt('headRefName'), base: opt('baseRefName'), title: opt('title'), body: opt('body'), labels };
}

/** Recard only reads the local tracking ref. Missing history defers the decision. */
export function liveMainSubjectsRead(cwd: string, policy: FleetConductorPolicy, n: number): string[] | null {
  const sh = policy.ship;
  const r = spawnSync('git', ['log', '--first-parent', '-n', String(n), '--format=%s', `refs/remotes/${sh.remote}/${sh.base}`, '--'],
    { cwd, encoding: 'utf8', timeout: sh.timeoutSec * 1000, maxBuffer: policy.placement.spawnMaxBufferBytes, env: { ...process.env, GIT_NO_LAZY_FETCH: '1' } });
  return r.status === 0 ? r.stdout.split('\n').filter(Boolean) : null;
}

// Fleet lead still needs a fresh range since installation, isolated from the landing train.
export const CONDUCTOR_MAIN_REF = 'refs/fleet-conductor-audit/main';
function refreshLeadMain(cwd: string, policy: FleetConductorPolicy): boolean {
  const sh = policy.ship;
  return spawnSync('git', ['fetch', '-q', '--no-tags', '--no-write-fetch-head', '--refmap=', sh.remote, `+refs/heads/${sh.base}:${CONDUCTOR_MAIN_REF}`],
    { cwd, encoding: 'utf8', timeout: sh.timeoutSec * 1000 }).status === 0;
}

/** The green proof scenes of main as it is now: fetched first (a scene can land between the read and the launch) · null = no fresh read. */
export function liveMainScenes(cwd: string, policy: FleetConductorPolicy): ReadonlyMap<string, string> | null {
  if (!refreshLeadMain(cwd, policy)) return null;
  const git = (args: string[]) => spawnSync('git', args, { cwd, encoding: 'utf8', timeout: policy.ship.timeoutSec * 1000, maxBuffer: policy.placement.spawnMaxBufferBytes });
  // exit 1 = no match, which is an answer
  return mainSceneIds(args => { const r = git(args); return r.status === 0 || r.status === 1 ? r.stdout : null; }, CONDUCTOR_MAIN_REF);
}

/** Harvest refreshes main before reading its subjects. */
export function liveMainSubjects(cwd: string, policy: FleetConductorPolicy, n: number): string[] | null {
  const sh = policy.ship;
  const git = (args: string[]) => spawnSync('git', args, { cwd, encoding: 'utf8', timeout: sh.timeoutSec * 1000 });
  if (git(['fetch', '-q', sh.remote, sh.base]).status !== 0) return null;
  const r = git(['log', '--first-parent', '-n', String(n), '--format=%s', `${sh.remote}/${sh.base}`]);
  return r.status === 0 ? String(r.stdout).split('\n').filter(Boolean) : null;
}

/** MISSION-HARVEST-LANDED-BY-COMMIT live port: fetch the mission branch from its checkout on the host (HQ's own ssh) and main into two
 *  PRIVATE refs under fetch_ref_prefix (`landed/<batch>` · `landed/<batch>-main` — never the shared remote-tracking main the landing
 *  train fetches: #46776 r1 ① · both removed after), then hand the git answers (verbatim patch-ids) to missionInMainOf · any failed
 *  fetch or git call = an error (read again next tick), never «landed». */
export function liveMissionInMain(input: { readonly host: string; readonly checkout: string; readonly branch: string; readonly head: string; readonly batch: string; readonly scan: number;
  /** MISSION-HARVEST-OPEN-PR-DEDUP: read against this open PR's head (`refs/pull/<pr>/head`) instead of main */
  readonly pr?: number },
  policy: FleetConductorPolicy, cwd: string): MissionInMain | { error: string } {
  const sh = policy.ship;
  if (!SAFE.test(input.host) || !SAFE.test(input.batch) || !/^[A-Za-z0-9._/-]+$/.test(input.branch) || input.branch.includes('..')
    || !/^~?[A-Za-z0-9._/-]+$/.test(input.checkout) || input.checkout.includes('..') || !/^[0-9a-f]{40}$/.test(input.head)
    || !Number.isSafeInteger(input.scan) || input.scan <= 0
    || (input.pr !== undefined && (!Number.isSafeInteger(input.pr) || input.pr <= 0))) return { error: 'landing read: unsafe locator' };
  const git = (args: string[], stdin?: string) => spawnSync('git', args, { cwd, encoding: 'utf8', timeout: sh.timeoutSec * 1000, input: stdin,
    maxBuffer: 512 * 1024 * 1024, env: { ...process.env, GIT_SSH_COMMAND: sh.gitSsh } });   // 출처: a 400-commit main range of diffs
  const why = (step: string, r: ReturnType<typeof git>): string => `landing read · ${step}: ${String(r.stderr || r.error || `exit ${r.status}`).trim().split('\n').slice(-2).join(' ').slice(0, 200)}`;
  const ref = `${sh.fetchRefPrefix}landed/${input.batch}`;
  const main = input.pr ? `${ref}-pr${input.pr}` : `${ref}-main`;
  const target = input.pr ? `refs/pull/${input.pr}/head` : `refs/heads/${sh.base}`;
  // MISSION-HARVEST-OPEN-PR-DEDUP: a PR read counts only the PR's own commits (main..PR head) — a commit main already holds never
  // reads as «rides the PR»
  const prMain = `${ref}-prmain`;
  try {
    const f = git(['fetch', '-q', `${input.host}:${input.checkout.replace(/^~\//, '')}`, `+refs/heads/${input.branch}:${ref}`]);
    if (f.status !== 0) return { error: why('branch fetch', f) };
    if (String(git(['rev-parse', '--verify', `${ref}^{commit}`]).stdout ?? '').trim() !== input.head) return { error: 'landing read: the branch head moved since it was read' };
    const m = git(['fetch', '-q', sh.remote, `+${target}:${main}`]);
    if (m.status !== 0) return { error: why(input.pr ? 'PR head fetch' : 'main fetch', m) };
    const anc = git(['merge-base', '--is-ancestor', input.head, main]);
    if (anc.status === 0) return missionInMainOf({ head: input.head, ancestor: true, missionPatch: '', missionCommits: '', mainPatches: '', mainSubjects: '' });
    if (anc.status !== 1) return { error: why('ancestry', anc) };
    const fork = git(['merge-base', input.head, main]);
    const base = String(fork.stdout ?? '').trim();
    if (fork.status !== 0 || !/^[0-9a-f]{40}$/.test(base)) return { error: why('fork', fork) };
    if (input.pr) {
      const pm = git(['fetch', '-q', sh.remote, `+refs/heads/${sh.base}:${prMain}`]);
      if (pm.status !== 0) return { error: why('main fetch', pm) };
    }
    const from = input.pr ? prMain : base;
    const quiet = ['--no-color', '--no-ext-diff'];
    const diff = git(['diff', ...quiet, base, input.head]);
    // A merge can add work absent from both parents. Include its first-parent diff in the per-commit proof.
    const own = git(missionCommitLogArgs(base, input.head));
    const log = git(['log', '--first-parent', '-p', ...quiet, '-n', String(input.scan), `${from}..${main}`]);
    const subjects = git(['log', '--first-parent', '-n', String(input.scan), '--format=%H %s', `${from}..${main}`]);
    for (const [step, r] of [['diff', diff], ['mission log', own], ['main log', log], ['main subjects', subjects]] as const) if (r.status !== 0) return { error: why(step, r) };
    const pid = (step: string, text: string): string | { error: string } => { const r = git(['patch-id', '--verbatim'], text); return r.status === 0 ? String(r.stdout) : { error: why(step, r) }; };
    const missionPatch = pid('mission patch-id', String(diff.stdout)); const missionCommits = pid('mission commit patch-ids', String(own.stdout));
    const mainPatches = pid('main patch-ids', String(log.stdout));
    for (const x of [missionPatch, missionCommits, mainPatches]) if (typeof x !== 'string') return x;
    return missionInMainOf({ head: input.head, ancestor: false, missionPatch: missionPatch as string, missionCommits: missionCommits as string,
      mainPatches: mainPatches as string, mainSubjects: String(subjects.stdout) });
  } finally { git(['update-ref', '-d', ref]); git(['update-ref', '-d', main]); if (input.pr) git(['update-ref', '-d', prMain]); }
}

/** MISSION-AUTO-HARVEST: the GREEN pregate receipt dir name of exactly this PR head under a pregate evidence root · null = none. */
export function greenReceiptOf(seatState: string, pr: number, head: string): string | null {
  const r = findSameHeadPregateReceipt(seatState, pr, head);
  return r?.dir ? basename(r.dir) : null;
}

export function proposalLedgerPorts(stateRoot: string, seatState: string, policy: FleetConductorPolicy):
    Pick<ProposalSweepPorts, 'sealedGreen' | 'deltaReview'> {
  return {
    sealedGreen: (pr, head) => {
      const receipt = findSameHeadPregateReceipt(seatState, pr, head);
      if (!receipt?.dir || receipt.status !== policy.pregate.passStatus) return false;
      const { verifyReceiptSecurity } = require('../../land-graph/review-hold.js') as typeof import('../../land-graph/review-hold.js');
      const verified = verifyReceiptSecurity(receipt.dir, pr, undefined, { securityOptional: true });
      return verified.kind === 'local' && verified.head === head;
    },
    deltaReview: (pr, head, since) => {
      const { liveReviewIo } = require('../stage-ledger/review-live.js') as typeof import('../stage-ledger/review-live.js');
      const { requestReview } = require('../stage-ledger/review.js') as typeof import('../stage-ledger/review.js');
      const io = liveReviewIo(stateRoot);
      return !!io && requestReview(io, { pr, head, since, actor: 'fleet-conductor', via: 'other', reason: since ? 'proposal adopted' : 'new head of a fleet or adopted PR' }).ok;
    },
  };
}

const capsuleRelayFacts = (body?: { kind: string; onHq: boolean; host: string }) => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const relay = require('../../llm/brain-relay/serve-facts.js') as typeof import('../../llm/brain-relay/serve-facts.js');
  return relay.liveRelayPinFacts(body);
};

/** One readiness probe per host and agent for as long as the caller keeps it (a tick) · its answer is also a sign-in fact for the brain door. */
export function hostBodyProbe(policy: FleetConductorPolicy): MissionBodies['probe'] {
  const ready = new Map<string, string | null>();
  const { sshArgv, readTimeoutSec, spawnMaxBufferBytes } = policy.placement;
  return (host, agent) => {
    const key = `${host}/${agent}`;
    if (!ready.has(key)) {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { isBodyName, loadBodyLoginPolicy } = require('../body-login/index.js') as typeof import('../body-login/index.js');
      const [ssh, ...args] = sshArgvFor(sshArgv, false);
      const r = SAFE.test(host) && isBodyName(agent) ? spawnSync(ssh!, [...args, host, missionAgentProbe(agent, loadBodyLoginPolicy().bodies[agent], missionPathEnv)],
        { encoding: 'utf8', maxBuffer: spawnMaxBufferBytes, timeout: readTimeoutSec * 1000 }) : null;
      const why = missionAgentVerdict(host, r?.status === 0 ? String(r.stdout) : null);
      ready.set(key, why);
      const provider = Object.values(loadBrainDoorPolicy().policy?.providers ?? {}).find(p => p.mission === agent)?.usage;
      if (provider && r?.status === 0) liveBrainDoor().signin(host, provider, why === null, 'fleet-conductor.mission-probe');
    }
    return ready.get(key) ?? null;
  };
}

/** The brain door's route check (kit/brain-door/capsule-ready) over this conductor's ssh, once per host and route for as long as the caller keeps it. */
/** Hosts that said they are signed in, for ten minutes: the ssh question held the ledger's turn 4 s in each pass (12-23 22:16). A «no» or no answer is not kept,
 *  and a start that then finds no login fails as it did when the login ended after the question. */
const routesOpen = new Map<string, number>(), ROUTE_OPEN_MS = 600_000;   // not-policy: reuse window of one process
export function hostRouteReady(policy: FleetConductorPolicy, clock = Date.now): NonNullable<MissionBodies['ready']> {
  const seen = new Map<string, string | null | undefined>();
  const { sshArgv, spawnMaxBufferBytes, account } = policy.placement;
  return (host, c) => {
    const key = `${host}/${c.id}`;
    const open = [...sshArgv, key, c.accounts[0] ?? ''].join('\0');
    if (clock() - (routesOpen.get(open) ?? -Infinity) < ROUTE_OPEN_MS) return null;
    if (!seen.has(key)) {
      const [ssh, ...args] = sshArgvFor(sshArgv, false);
      seen.set(key, SAFE.test(host) ? capsuleReady({ host, route: c.id, ...(c.accounts[0] ? { account: { env: account.env, name: c.accounts[0] } } : {}), path: missionPathEnv }, script => {
        const r = spawnSync(ssh!, [...args, host, script], { encoding: 'utf8', maxBuffer: spawnMaxBufferBytes, timeout: policy.missionDoor.probeTimeoutSec * 1000 });
        return r.status === 0 ? String(r.stdout) : null;
      }) : 'unsafe worker host');
      if (seen.get(key) === null) routesOpen.set(open, clock()); else routesOpen.delete(open);
    }
    return seen.get(key);
  };
}

const selectAccountPinFor = accountPinFor;

/** CAPSULE-BRAIN-BY-DOOR (live): the same `implement` ask as a mission, with a capsule's doors on this host — the host's own logins
 *  and keys, or an HQ relay session. `probe` = the tick's readiness probe (binary · login). */
export function liveCapsulePin(policy: FleetConductorPolicy, host: string, spot = false, probe = hostBodyProbe(policy), ready = hostRouteReady(policy), spread?: BrainSpread, relayFull?: (backend?: string) => string | undefined): CapsulePin {
  // Gateway capsules must have a selected relay brain; ordinary preemptible hosts retain their fallback.
  const accountPinFor: typeof selectAccountPinFor = (preemptible, account, pick, relay, brain) =>
    selectAccountPinFor(preemptible, account, pick, relay, brain, spot);
  const pl = policy.placement;
  /* eslint-disable @typescript-eslint/no-require-imports */
  const { livePick } = require('../resource-facts/llm-pick.js') as typeof import('../resource-facts/llm-pick.js');
  const rf = require('../resource-facts/index.js') as typeof import('../resource-facts/index.js');
  const { isBodyName } = require('../body-login/index.js') as typeof import('../body-login/index.js');
  const { liveRelayPolicy } = require('../../llm/brain-relay/policy.js') as typeof import('../../llm/brain-relay/policy.js');
  /* eslint-enable @typescript-eslint/no-require-imports */
  const use = pl.account.use as Parameters<typeof livePick>[0]['use'];
  const pick = (provider: string) => livePick({ use, provider, host });
  const facts = rf.resourceFacts();
  const hostFact = facts.hosts.find(h => h.host === host);
  const preemptible = spot || hostFact?.preemptible === true;
  const hq = rf.hqHosts(facts);
  const relay = preemptible
    ? (pl.account.preemptible.provider === ACP_HQ_RELAY ? capsuleRelayFacts(spot ? undefined : { kind: 'spot-capsule', onHq: false, host }) : undefined)
    : hostFact && hq.length
      ? capsuleRelayFacts({ kind: 'fleet-capsule', onHq: hq.includes(host), host })
      : { url: null, backend: null, why: 'HQ placement unknown in world facts' };
  const door = liveBrainDoor(), here = thisHost();
  let noSeat = false;
  const thinkWith = (shun: readonly string[]) => missionBrainFor(door, { backends: preemptible && !spot ? spotKeyBackends(host, liveRelayBackends(door)) : liveRelayBackends(door), hqHost: here,
    relay: (_h, backend) => { const full = relayFull?.(backend); noSeat ||= !!full; return full ? { why: full } : relay?.url ? { url: relay.url } : { why: relay?.why ?? 'not the spot provider' }; },
    ready,
    probe: (h, agent) => isBodyName(agent) ? probe(h, agent) : keyReady(h, agent, here),
    // Any account the route allows and that is signed in on the host may think; which one is the brain door's choice, not the first that fits.
    account: (_h, _provider, account) => { const p = livePick({ use, provider: pl.account.provider, account, host }); return p.verdict !== 'refused' ? null : `${account} cannot think there: ${p.why}`; },
  }, { host, native: !preemptible, relay: !!relay, capsule: true, avoid: shun, needs: { work: 'implement', body: 'capsule', ...(spread?.guarded ? { guarded: true } : {}) }, ...(spread?.inBody ? { inBody: spread.inBody } : {}) });
  const brain = spreadBrain(thinkWith, spread);
  if (spread?.full.length && 'wait' in brain) return { account: null, why: brain.wait, wait: brain.wait };
  // With spot keys on, a spot whose key opens no free brain waits: it holds no login of its own, and a paid provider was never allowed there.
  // A full seat is free again in minutes: it never moves the goal to the paid fallback below.
  if (preemptible && 'wait' in brain && (noSeat || liveRelayPolicy().policy.spotKey)) return { account: null, why: brain.wait, wait: brain.wait };
  // A spot thinks through the relay only; with no relay brain left its own provider env stands (preemptible.fallback_provider).
  if (preemptible) return accountPinFor(true, pl.account, pick, 'wait' in brain ? relay && { url: null, backend: null, why: brain.wait } : relay && { ...relay, backend: brain.agent }, brain);
  return accountPinFor(false, pl.account, pick, relay, brain);
}

/** The brain that really ran: the worker's ladder may have moved past the one HQ picked. */
function ranBrain(picked: CapsuleBrain, ran?: string): CapsuleBrain {
  if (!ran || ran === picked.route) return picked;
  const { policy } = loadBrainDoorPolicy();
  const c = policy && catalogCandidate(policy, ran);
  return c ? { route: ran, payer: c.provider, model: c.model, ...(c.accounts[0] ? { account: c.accounts[0] } : {}) } : picked;
}

/** The brain a capsule's receipt proves, or null. A relay capsule's receipt names the HQ session (`hq:<backend>`), which HQ picked. */
function workedBrain(picked: CapsuleBrain, ran?: string): CapsuleBrain | null {
  if (!ran) return null;
  if (picked.relay && ran.startsWith('hq')) return picked;
  const { policy } = loadBrainDoorPolicy();
  return policy && catalogCandidate(policy, ran) ? ranBrain(picked, ran) : null;
}

/** The last answer of one readiness probe for a host, from the shared resource facts · undefined = never measured. */
function probeAnswer(host: string, probe: string): boolean | undefined {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const rf = require('../resource-facts/index.js') as typeof import('../resource-facts/index.js');
  const seen = rf.resourceFacts().hosts.find(h => h.host === host)?.capability as Record<string, { ok?: unknown } | undefined> | undefined;
  const ok = seen?.[probe]?.ok;
  return typeof ok === 'boolean' ? ok : undefined;
}

export function capsuleLaunchEnv(policy: FleetConductorPolicy, pin: ReturnType<ConductorPorts['accountPin']>, ship: boolean) {
  const env = { ...(pin.env ?? (pin.account ? { [policy.placement.account.env]: pin.account } : {})), ...(ship ? policy.ship.env : {}) };
  return capsuleProvenance({ stage: 'launch', env: { ...env, ELANOUS_CAPSULE_PROD_DISPATCH: '1' } }).env;
}

/** `override.policy` = the same live ports on another policy (a test swaps placement.ssh_argv for a local fake hop · never a host). */
const NAMED_FIRST = -2;   // not-policy: a rank before the long waiters' -1
const PREDECESSOR_SCAN = 10_000;   // not-policy: about ten days of main; a cell that landed earlier has been judged
const WALK_ROUNDS = 2, WALK_KEEP_MS = 30 * 60_000, WALK_AGAIN_MS = 3 * 60 * 60_000;   // not-policy: how long one goal is kept for the walk of the body graph before the next one gets the turn
const MAIN_TIP_HELD_MS = 60_000;   // not-policy: a PR that lands inside this minute is seen by the next pass
/** Trees kept between two questions: the main of now and a few asked bases (about 650 MB each). */
const PROOF_TREES_KEPT = 2; // not-policy: disk room of one process, not an operating value
const PROOF_MAIN_FRESH_MS = 60_000; // not-policy: one pass over the hosts asks one main
let lastProofMain: { repo: string; sha: string; at: number } | undefined;
export function liveDeps(ctx: NodeContext, override: { readonly policy?: FleetConductorPolicy; readonly hostHoldReason?: (host: string) => string | null; readonly universe?: ReturnType<typeof captureCurrentUniverse>; readonly sceneGh?: typeof import('../../git-fs/gh-cli.js').runGhCliWithResult } = {}): ConductorDeps {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { seatStateRoot } = require('../../seat/seat-identity.js') as typeof import('../../seat/seat-identity.js');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { effectiveInstanceRoot } = require('../../instance/resolve.js') as typeof import('../../instance/resolve.js');
  const seatState = ctx.input?.vars?.seatState ?? process.env.ELANOUS_SEAT_STATE ?? seatStateRoot();
  const stateRoot = ctx.input?.vars?.stateRoot ?? process.env.ELANOUS_STATE_DIR ?? effectiveInstanceRoot();
  const policy = override.policy ?? loadFleetConductorPolicy(undefined, stateRoot);
  const dir = join(stateRoot, 'loop-agents', 'fleet-conductor');
  const at = (t: string): string => t.replace('{seatState}', seatState);
  const pl = policy.placement;
  const missionReady = hostBodyProbe(policy);
  let spots: import('../../res-graphs/spot-workers.js').SpotDeps | undefined;
  /** The relay-token rows of HQ's lease ledger (names and times · no value). No ledger = no rows. */
  const relayLeases = (): { item: string; leases: readonly RelayLeaseRow[] } => {
    const argv = policy.missionDoor.leaseArgv;
    const item = argv[argv.indexOf('lease') + 1] ?? '';
    try {
      /* eslint-disable @typescript-eslint/no-require-imports */
      const { readStaticLeaseRecords } = require('../../secret/static-lease.js') as typeof import('../../secret/static-lease.js');
      const { getElanousConfigDir } = require('../../elanous-config-dir.js') as typeof import('../../elanous-config-dir.js');
      /* eslint-enable @typescript-eslint/no-require-imports */
      return { item, leases: readStaticLeaseRecords(getElanousConfigDir()) };
    } catch { return { item, leases: [] }; }
  };
  // BRAIN-RELAY-SOURCE-MISSING (12-08): a spot host is not in the static allow-list, so the renewal always refuses there — its relay token is
  // the guardian's onboarding lease (guardian-spot-workers.yaml relay_leases) in this HQ's lease ledger.
  const relayPrepared = (host: string, renewed: boolean): RelayPreparation => {
    const url = capsuleRelayFacts().url;
    return url ? relayPreparationFor({ url, renewed, ...relayLeases(), host, nowMs: Date.now(), needMs: policy.yield.missionDeadlineMin * 60_000 }) : { ok: false, why: 'HQ relay is not serving' };
  };
  const routeReady = hostRouteReady(policy);
  let checkpoint: SpotCheckpointPolicy | undefined;
  try { checkpoint = loadSpotCheckpointPolicy(spotCheckpointPolicyPath(REPO)); } catch { checkpoint = undefined; }   // no policy = no pull, no resume
  let goalSize: CoreEdgeSplitPolicy | undefined;
  try { goalSize = loadGoalSizePolicy(); } catch { goalSize = undefined; }   // no policy = goals are written whole
  const refusals = new Map<string, string | null>();   // what the cell door said, per cell of this tick
  let cellBusy: CellBusyPolicy | undefined;
  try { cellBusy = loadCellBusyPolicy(); } catch { cellBusy = undefined; }   // no policy = no claim / open-PR check (logged by the read node)
  let harvestRoute: ConductorDeps['harvestRoute'];
  const harvestRoutePath = join(REPO, 'graphs', 'policies', 'fleet-harvest-route.yaml');
  try {
    const hp = parseHarvestRoutePolicy(parseYaml(readFileSync(harvestRoutePath, 'utf8')));
    harvestRoute = { paths: harvestPaths(stateRoot, hp), policy: hp };
  } catch (e) { harvestRoute = { error: String(e) }; }
  let missionHarvest: MissionHarvestPolicy | undefined;
  try { missionHarvest = loadMissionHarvestPolicy(); } catch { missionHarvest = undefined; }   // no policy = no supervisor mission adopted
  let away: Set<string> | null = null;
  const goingAwayHosts = (): Set<string> => {
    if (away) return away;
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { readGoingAwayFacts } = require('../../worker/fleet-pool-live.js') as typeof import('../../worker/fleet-pool-live.js');
      const fp = parseYaml(readFileSync(join(REPO, 'graphs', 'policies', 'fleet-pool.yaml'), 'utf8')) as { preempt?: { going_away_dir?: string } };
      away = new Set([...readGoingAwayFacts(join(seatState, fp.preempt?.going_away_dir ?? ''), Date.now()).keys()]);
    } catch { away = new Set(); }
    return away;
  };
  const gateway = (host: string) => gatewayHost(host, seatState);
  let ended: ReturnType<typeof import('./refill.js').endedReader> | undefined;
  const spotRows = (): import('../../res-graphs/spot-workers.js').SpotWorker[] => {
    const { resRoot } = require('../../res-graphs/burst.js') as typeof import('../../res-graphs/burst.js');
    const file = join(resRoot(seatState), 'spot-workers', 'fleet.json');
    if (!existsSync(file)) return [];   // this HQ never had a spot
    return (JSON.parse(readFileSync(file, 'utf8')) as { workers: import('../../res-graphs/spot-workers.js').SpotWorker[] }).workers.filter(w => w.market === 'spot' && !w.endedAt && SAFE.test(w.host));
  };
  const noticeLines = new Map<string, InstanceType<typeof import('./refill.js').HostLine>>();
  const fetchFrom = (p: SpotCheckpointPolicy) => ({ policy: p, storeAbs: hostPathAbsolute(p.hq.store), objectsFromAbs: at(p.hq.objectsFrom), remoteRepo: pl.remoteRepo });
  const leaseAsk = (host: string, batchIds: readonly string[], text: string): string | null => {
    const ids = batchIds.filter(id => SAFE.test(id));
    return !SAFE.test(host) || !ids.length || !/^\d+ [\dTZ:.-]+$/.test(text) ? null : leaseScript(ids.map(id => ({ id, work: remoteHomePath(`${pl.remoteWork}/${id}`) })), text);
  };
  const remoteAsync = (host: string, cmd: string, timeoutSec: number): Promise<HostAnswer> => new Promise(done => {
    const [ssh, ...args] = sshArgvFor(pl.sshArgv, false);
    execFile(ssh!, [...args, host, cmd], { encoding: 'utf8', maxBuffer: policy.placement.spawnMaxBufferBytes, timeout: timeoutSec * 1000 }, (error, stdout, stderr) =>
      done({ status: !error ? 0 : typeof error.code === 'number' ? error.code : null, stdout, stderr, ...(error && typeof error.code !== 'number' ? { error } : {}) }));
  });
  const remote = (host: string, cmd: string, timeoutSec: number, input?: string) => {
    if (gateway(host)) throw Error('Gateway workers do not accept SSH');
    const [ssh, ...args] = sshArgvFor(pl.sshArgv, input !== undefined);
    return spawnSync(ssh!, [...args, host, cmd], { input, encoding: 'utf8', maxBuffer: policy.placement.spawnMaxBufferBytes, timeout: timeoutSec * 1000 });
  };
  let captured: ReturnType<typeof captureCurrentUniverse> | undefined = override.universe;
  const versionsQuestion = (good: readonly string[], blocked: readonly string[], since: string): string => `${missionPathEnv}
bun -e ${shellQuote(`console.log(JSON.stringify((${installedVersions.toString()})(process.argv[1],${JSON.stringify(good)},${JSON.stringify(blocked)},${JSON.stringify(since)})))`)} "\${ELANOUS_HOME:-\${ELANOUS_INSTALL_PREFIX:-$HOME/.local/share/elanous}}"`;
  /** undefined = no answer */
  const versionsSaid = (r: { status: number | null; stdout?: unknown }): InstalledVersions | null | undefined => {
    try { return r.status === 0 ? JSON.parse(String(r.stdout)) as InstalledVersions | null : undefined; } catch { return undefined; }
  };
  /** ssh's own words when it never reached the host */
  const NOT_CONNECTED = /could not resolve hostname|connect to host \S+ port \d+|permission denied \(|host key verification failed/i;
  const padAnswers = new Map<string, string | null>();   // one question per host in a pass
  const missionPath = (batchId: string) => remoteHomePath(`${pl.remoteWork}/${batchId}`);
  const missionIdValid = (id: string | undefined): id is string => !!id && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id);
  /** Ends a mission · a finished one is not ended: its result is there. */
  const cancelScript = (batchId: string, missionId?: string): string => missionIdValid(missionId)
    ? `said=$(eln mission cancel ${missionId} --json) && ! printf %s "$said" | grep -Eq '"status": *"(done|completed)"'`
    : `mkdir -p ${missionPath(batchId)} && touch ${missionPath(batchId)}/cancel && test ! -d ${missionPath(batchId)}/starting`;
  /** One mission's answer, a command at a time: the same questions whether they are asked inside the ledger turn or ahead of it. */
  function* missionSteps(host: string, batchId: string, missionId?: string): Generator<string, MissionRead, HostAnswer> {
    if (!SAFE.test(host) || !SAFE.test(batchId)) return { unreachable: 'invalid mission locator' };
    const work = missionPath(batchId);
    const env = (cmd: string) => `${missionPathEnv}\n${cmd}`;
    const ran = (r: HostAnswer) => r.status !== null && r.status !== 255 ? { answered: true as const } : {}; // 255 = ssh itself failed · null = no end in time
    try {
      if (!missionIdValid(missionId)) {
        const receipt = yield env(missionStartRead(work));
        if (receipt.status !== 0) return { unreachable: 'could not read mission receipt', ...ran(receipt) };
        const raw = String(receipt.stdout).trim();
        const startup = missionStartupFailure(raw);
        if (startup !== null) return { status: 'failed', summary: startup };
        if (raw === 'NOTHING') return { status: 'running', nothing: true };
        if (!raw) return { status: 'running' };
        missionId = JSON.parse(raw).missionId;
        if (!missionIdValid(missionId)) return { status: 'failed', summary: 'invalid mission receipt' };
      }
      const result = yield env(`eln mission status ${missionId} --json && { if [ -s ${work}/diff-refused ]; then printf '\\nREFUSED '; cat ${work}/diff-refused; elif [ -s ${work}/waits-for-types ]; then printf '\\nUNTYPED '; cat ${work}/waits-for-types; fi; }`);
      if (result.status !== 0) return { unreachable: 'could not read mission status', ...ran(result) };
      const [answer, left] = String(result.stdout).split('\nUNTYPED '), untyped = /^[a-f0-9]{40}$/.test(left?.trim() ?? '') ? { untyped: left!.trim() } : {};
      const [rawStatus, refusal] = answer!.split('\nREFUSED ');
      const status = JSON.parse(rawStatus!) as {
        status?: string; shipmentWaiting?: boolean; result?: string; body?: string; doneReceived?: boolean; agent?: string; replies?: Array<{ createdAt?: string; done?: boolean; text?: string }>; testedGreen?: boolean;
      };
      const agent = { ...(typeof status.agent === 'string' ? { agent: status.agent } : {}), tried: missionTriesOf((status as { tried?: unknown }).tried) };
      if (!['running', 'done', 'completed', 'cancelled', 'failed', 'timeout'].includes(status.status ?? '')) return { unreachable: 'unknown mission status', answered: true };
      if (status.status === 'running') return { status: 'running', id: missionId, lastReplyAt: status.replies?.at(-1)?.createdAt, ...(status.shipmentWaiting === true ? { shipping: true as const } : {}) };
      if (status.status === 'cancelled') {
        const location = yield env(`if cd ${work}/tree 2>/dev/null; then branch=$(git symbolic-ref --quiet --short HEAD) && { count=$(git rev-list --count '@{upstream}..HEAD' 2>/dev/null) || count=unknown; printf '%s %s' "$branch" "$count"; }; fi`);
        const match = location.status === 0 ? /^([^\s]+) (\d+|unknown)$/.exec(String(location.stdout).trim()) : null;
        const detail = match ? `branch ${match[1]}: ${match[2]} unpushed commits` : 'unpushed commits and branch unknown';
        return { status: 'cancelled', id: missionId, summary: detail } as unknown as MissionRead;
      }
      if (refusal) return { status: 'failed', summary: 'repair-diff-refused ' + refusal };
      const reply = status.replies?.find(event => event.done)?.text;
      if (status.status === 'done' && status.doneReceived && reply) return { status: 'done', id: missionId, summary: reply, ...agent, ...untyped, ...(status.testedGreen === true ? { testedGreen: true as const } : {}) };
      return { status: 'failed', summary: status.body ?? 'mission ended without a verified final reply', ...agent, ...untyped };
    } catch {
      return { unreachable: 'unreadable mission status or receipt', answered: true };
    }
  }
  const heldLaunchReason = (host: string): { ok: false; notStarted: true; detail: string } | null => {
    if (override.hostHoldReason) {
      const why = override.hostHoldReason(host);
      if (why) return { ok: false, notStarted: true, detail: `host ${host} is held: ${why}` };
    }
    const ledger = readJson<Ledger | null>(join(dir, 'ledger.json'), null);
    for (const key of ledger ? operatorHoldKeys(ledger, host) : []) {
      const operatorHold = ledger?.operatorHostHolds?.[key];
      if (!ledger?.operatorHostHolds || !Object.hasOwn(ledger.operatorHostHolds, key)) continue;
      const until = Date.parse(operatorHold?.until ?? '');
      if (!Number.isFinite(until) || until > Date.now()) return { ok: false, notStarted: true, detail: `host ${host} is held until ${operatorHold?.until ?? 'unknown'}: ${operatorHold?.why ?? 'unreadable hold'}` };
    }
    const lHold = ledger?.hostHolds?.[host];
    if (lHold && Date.parse(lHold.until) > Date.now()) {
      return { ok: false, notStarted: true, detail: `host ${host} is held until ${lHold.until}: ${lHold.why}` };
    }
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const rf = require('../resource-facts/index.js') as typeof import('../resource-facts/index.js');
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const rl = require('../../resource-ledger/resource-ledger.js') as typeof import('../../resource-ledger/resource-ledger.js');
      const localPolicy = join(stateRoot, 'resource-facts', 'policy.json');
      const localLedger = rl.resourceLedgerPath(stateRoot);
      const facts = rf.resourceFacts({
        fresh: true,
        ...(existsSync(localPolicy) ? { policyFile: localPolicy } : {}),
        ...(existsSync(localLedger) ? { ledgerPath: localLedger } : {}),
      });
      const hostKey = host.toLowerCase();
      const match = facts.hosts.find(h => h.host.toLowerCase() === hostKey)
        ?? facts.retiredHosts?.find(h => h.host.toLowerCase() === hostKey);
      if (match?.health === 'reserved') {
        return { ok: false, notStarted: true, detail: `host ${host} is held: ${match.note ? `reserved (${match.note})` : 'reserved'}` };
      }
    } catch { /* fail-open when resource facts are unavailable in an isolated test */ }
    return null;
  };
  const pgDir = join(dir, 'pregate');
  // Each live recipe has its own deps, so these snapshots live for one pregate tick.
  const pregateBoards = new Map<string, Set<string>>();
  let pregateVersions: string[] | undefined;
  const cwd = at(policy.ship.cwd);
  let activity: ((seat: string, branch: string) => boolean) | undefined;
  let laneDropped: ConductorPorts['laneDropped'];
  // git-spawn-allow: one guarded push attempt, never replay after a lock error.
  const proposalGit = (args: string[], env?: NodeJS.ProcessEnv) =>
    spawnSync('git', args, { cwd, env, encoding: 'utf8', timeout: policy.ship.timeoutSec * 1000 });
  const editProposal = (pr: number, field: string) => {
    const { runGhCliWithResult } = require('../../git-fs/gh-cli.js') as typeof import('../../git-fs/gh-cli.js');
    return runGhCliWithResult(['api', '--method', 'PATCH', 'repos/{owner}/{repo}/pulls/' + pr, '-f', field], { cwd }).ok;
  };
  const { mergedOnMain, mergedFiles, gitAt } = require('../../land-graph/landed-local.js') as typeof import('../../land-graph/landed-local.js');
  let place: ReturnType<typeof gatePlacement> | undefined;
  const deskJobs = deskJobsKept(stateRoot, pl.loadMaxAgeMin * 6_000);   // a tenth of the age a load reading may have
  let prFault: string | null = null;   // why the last PR read failed
  const ports: ConductorPorts = {
    comebackInstallAt: () => (require('../../version/install-info.js') as typeof import('../../version/install-info.js')).currentInstallInfo().installedAt ?? null,
    boardDedup: () => {
      try {
        const snapshot = openPrList(stateRoot);
        if (!snapshot) return { unread: 'open PR list' };
        const days = loadRefillPolicy().main_window_days;
        const since = new Date(Date.now() - days * 86_400_000).toISOString();
        const names = mainLogNames(cwd, since, policy.ship.timeoutSec * 1000, policy.placement.spawnMaxBufferBytes);
        return typeof names === 'string' ? { mainLog: names, openPrCells: extractOpenPrCellIds(snapshot.prs) } : names;
      } catch (e) { return { unread: String(e).slice(0, 200) }; }
    },
    openRepairs: () => repairIo(at(policy.ship.cwd)).open(),
    openRepairsAhead: () => repairIo(at(policy.ship.cwd)).openAhead(),
    // one pass asks this for more than a hundred PRs; every answer read the tip of main again (8 s of a pass on 12-23)
    mergedOnMain: mergedOnMain(stateRoot, gitAt(cwd), MAIN_TIP_HELD_MS),
    mergedFiles: mergedFiles(stateRoot, gitAt(cwd)),
    mainText: words => readMainText((args, input) => {
      const r = spawnSync('git', ['-C', at(policy.ship.cwd), ...args], { ...(input ? { input } : {}), timeout: policy.ship.timeoutSec * 1000, maxBuffer: policy.placement.spawnMaxBufferBytes, env: { ...process.env, GIT_NO_LAZY_FETCH: '1' } });
      return gitAnswer(args, r);
    }, `refs/remotes/${policy.ship.remote}/${policy.ship.base}`, words),
    ...liveGoalFactPorts(stateRoot, seatState),
    prepareActivity: async () => {
      activity = undefined;
      try {
        const { federationPanesForPool } = require('../../els/federation-client.js') as typeof import('../../els/federation-client.js');
        const { paneSeatOf, paneStatesOf } = require('../../seat/hand-pool-live.js') as typeof import('../../seat/hand-pool-live.js');
        const panes = await federationPanesForPool();
        if (!panes) return;
        const states = paneStatesOf(panes);
        const unknown = new Set(panes.map(paneSeatOf).filter(s => s && !states.has(s)));
        const missions = join(stateRoot, 'agent-missions');
        const active: string[] = [];
        for (const name of readdirSync(missions)) {
          if (!name.endsWith('.json')) continue;
          const m = JSON.parse(readFileSync(join(missions, name), 'utf8')) as import('../../agent-mission/mission-out.js').MissionOutRecord;
          if (m.status === 'running' || Date.now() - Date.parse(m.updatedAt) < policy.foreignPr.idleMin * 60_000)
            active.push(m.cwd + '\n' + m.prompt);
        }
        activity = (seat, branch) => {
          const pane = states.get(seat.toUpperCase());
          return unknown.has(seat.toUpperCase()) || !!(pane && (pane.state !== 'EXITED' || Date.now() - pane.since < policy.foreignPr.idleMin * 60_000))
            || active.some(text => text.includes(branch) || text.includes('/seats/' + seat + '\n') || text.includes('[' + seat + ']'));
        };
      } catch { /* unknown activity holds adoption */ }
    },
    ownerBusy: (seat, branch) => activity?.(seat, branch) ?? null,
    alertOversize: (pr, head, message) => ports.mail(`oversized-pr:${pr}:${head}`, policy.cards.from, policy.cards.to, message),
    proposalSnapshot: () => {
      const { snapshotOpenPrSource } = require('../work-pull/open-pr-pages.js') as typeof import('../work-pull/open-pr-pages.js');
      return snapshotOpenPrSource(cwd, policy.ship.timeoutSec * 1000);
    },
    endedParents: ids => {
      const { liveGhGovernorPolicy } = require('../gh-governor/index.js') as typeof import('../gh-governor/index.js');
      const { endedParents } = require('./proposal-snapshot.js') as typeof import('./proposal-snapshot.js');
      const { runGhCliWithResult } = require('../../git-fs/gh-cli.js') as typeof import('../../git-fs/gh-cli.js');
      return endedParents(ids, liveGhGovernorPolicy()?.snapshot.filesBatch ?? 0, args => {
        const r = runGhCliWithResult(args, { cwd });
        return r.ok ? r.stdout.toString('utf8') : null;
      });
    },
    retargetProposal: (pr, base) => editProposal(pr, 'base=' + base),
    describeProposal: (pr, body) => editProposal(pr, 'body=' + body),
    closeProposal: pr => editProposal(pr, 'state=closed'),
    reopenProposal: pr => editProposal(pr, 'state=open'),
    proposalGit: (args, expected) => expected ? pushProposal(proposalGit, args, expected) : proposalGit(args),
    ...proposalLedgerPorts(stateRoot, seatState, policy),
    boards: (lookahead) => {
      try { return fleetBoards(lookahead); } catch (e) { return { error: e instanceof Error ? e.message : String(e) }; }
    },
    nextBoards: (lookahead) => {
      try { return fleetNextBoards(lookahead); } catch (e) { return { error: e instanceof Error ? e.message : String(e) }; }
    },
    throughput: () => {
      // the hourly land target (throughput-targets.yaml · an open OP phase wins) ⊕ the throughput controller's last measured row
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { liveThroughputTargets } = require('../stage-slots/live.js') as typeof import('../stage-slots/live.js');
      let target: number | null = null;
      try { target = liveThroughputTargets().landsPerHour; } catch { target = null; }
      // FLEET-YIELD-CAPACITY: lands = git main first-parent «(#N)» in the last hour (the same reading as `eln fed kpi` · #42751) —
      // null (unknown) when git cannot answer
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const kpi = require('../../fed-state/kpi.js') as typeof import('../../fed-state/kpi.js');
      const now = new Date();
      let lands: number | null = null;
      try { lands = kpi.gitLandCount(new Date(now.getTime() - 3_600_000), now); } catch { lands = null; }
      return { lands, target };
    },
    capacityAskRead: () => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const kc = require('../../res-graphs/kpi-capacity.js') as typeof import('../../res-graphs/kpi-capacity.js');
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { resRoot } = require('../../res-graphs/burst.js') as typeof import('../../res-graphs/burst.js');
      return kc.readSpotAsk(resRoot(seatState), new Date());
    },
    capacityAskWrite: (ask) => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const kc = require('../../res-graphs/kpi-capacity.js') as typeof import('../../res-graphs/kpi-capacity.js');
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { resRoot } = require('../../res-graphs/burst.js') as typeof import('../../res-graphs/burst.js');
      writeJson(kc.spotAskPath(resRoot(seatState)), { at: new Date().toISOString(), ...ask, stage: 'impl', by: 'DSP' });
      return true;
    },
    boardList: async (version) => {
      // the same reader `eln release checklist list` uses (the nexus board when this process is pointed at one, else the local
      // store) — in process: a child CLI's stdout (4 MB board JSON on 12-04) overflowed spawnSync's 1 MB buffer (ENOBUFS).
      try {
        const [{ readRemoteChecklist }, { listChecklist }] = await Promise.all([import('../../cli/release-checklist-remote.js'), import('../../release-loop/checklist.js')]);
        const snap = await readRemoteChecklist(version) ?? listChecklist(version);
        if (!Array.isArray(snap.items)) return { error: `board ${version}: no items` };
        // FLEET-SKIP-CLAIMED-CELLS: each cell's current claim from the claim ledger rows (who · when) rides on the item
        const claims = Array.isArray(snap.history) ? claimsFromHistory(snap.history as readonly ClaimHistoryRow[]) : null;
        return claims ? (snap.items as BoardItem[]).map(x => ({ ...x, claim: claims.get(x.id) ?? null })) : snap.items as BoardItem[];
      } catch (e) { return { error: e instanceof Error ? e.message : String(e) }; }
    },
    // ROSTER-SUPPLY-FOLLOW-RANK: OP's roster ledger (the row `eln work next` reads) ⊕ every version board's statuses
    releaseP0: () => {
      const working = fleetBoards(0)[0];
      if (!working) return new Set<string>();
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { listChecklist } = require('../../release-loop/checklist.js') as typeof import('../../release-loop/checklist.js');
      return new Set(listChecklist(working).items.filter(i => i.priority === 'P0' && i.status !== 'green').map(i => i.id));
    },
    roster: (version) => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const wp = require('../work-pull/index.js') as typeof import('../work-pull/index.js');
      const ledger = wp.readRoster(stateRoot);
      const working = version ?? fleetBoards(0)[0];
      const row = [ledger, ...(ledger?.rows ?? [])].find(r => r?.version === working);
      return row?.cells.length ? row.cells : undefined;
    },
    crossStatus: () => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { crossVersionStatusMap } = require('../../release-loop/feature-store.js') as typeof import('../../release-loop/feature-store.js');
      return crossVersionStatusMap();
    },
    implementationCap: (_now, ledger) => liveFleetSlots({ now: Date.now(), stateRoot, inflight: fleetInflight(ledger) }),
    authorCap: () => liveAuthorSlots({ now: Date.now(), stateRoot })?.cap ?? null,
    authorSignal: row => recordStageSignal(row, { path: stageSignalsPath(stateRoot) }),
    cellRefusal: id => refusals.get(id) ?? null,
    ...(goalSize ? { cellAdd: (cell: EdgeCell) => liveCellAdd(cell, goalSize!, {
      spawn: (bin, args, o) => { const r = spawnSync(bin, [...args], { encoding: 'utf8', cwd: REPO, maxBuffer: policy.placement.spawnMaxBufferBytes, timeout: o.timeoutMs, env: o.env }); return { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` }; },
      writeTemp: (name, text) => { const p = join(dir, 'edge-cells', name); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, text); return p; },
      refused: (said, answered) => { refusals.set(cell.id, answered ? said : null); event({ dir, now: new Date(), runId: ctx.runId ?? `pid-${process.pid}` }, { kind: 'cell-refused', cell: cell.id, version: cell.version, said }); },
    }) } : {}),
    repairOpenNote: (ids, pr, goal, rest, date) => {
      const { assignedVersions } = require('../../release-loop/feature-store.js') as typeof import('../../release-loop/feature-store.js');
      const { listChecklist, setItemIfSnapshot } = require('../../release-loop/checklist.js') as typeof import('../../release-loop/checklist.js');
      return writeRepairOpenNote(ids, pr, goal, rest, date, assignedVersions().flatMap(version => listChecklist(version).items.map(item => ({ version, item }))),
        (version, item, body) => { setItemIfSnapshot(version, item.id, { body }, 'fleet-conductor', repairNoteSnapshot(item)); });
    },
    // CELL-CLAIM-BLOCKS-FLEET-PICK C2: the claims' (and hands') live leases — one read of the lease ledger per call
    cellLeases: () => liveCellLeases(stateRoot),
    mainScenes: () => liveMainScenes(cwd, policy),
    // DSP-KPI-PICKABLE-HONEST: the same snapshot, but unread = null (never an empty list standing in for «no open PR»)
    openPrsStrict: () => {
      try {
        const snap = openPrList(stateRoot);
        return snap ? { prs: snap.prs as readonly OpenPrLike[], fetchedAt: snap.fetchedAt } : null;
      } catch { return null; }
    },
    mergedPrs: () => liveMergedPrs(stateRoot),
    // MISSION-HARVEST-OPEN-PR-DEDUP r1b: the harvest's strict read — no snapshot at all (source throws ⊕ no file) is an error, never
    // «no open PR» (that would open the duplicate) · the place node's openPrs below keeps its lenient [] fallback
    missionOpenPrs: () => {
      try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { snapshotOpenPrSource } = require('../work-pull/open-pr-pages.js') as typeof import('../work-pull/open-pr-pages.js');
        return snapshotOpenPrSource(REPO) as readonly OpenPrLike[];
      } catch (e) {
        const file = openPrList(stateRoot);
        if (!file) throw new Error(`open PR snapshot: source failed (${e instanceof Error ? e.message.slice(0, 120) : String(e).slice(0, 120)}) and no snapshot file`);
        return file.prs as readonly OpenPrLike[];
      }
    },
    openPrs: () => {
      // The governed shared list (kit/gh-governor), at most refill.open_prs_max_age_sec old. What is done to a pull request is decided on a
      // new read of that one. Unreadable → the file as it is.
      try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { snapshotOpenPrSource } = require('../work-pull/open-pr-pages.js') as typeof import('../work-pull/open-pr-pages.js');
        return snapshotOpenPrSource(REPO, undefined, false, policy.refill.openPrsMaxAgeSec) as readonly OpenPrLike[];
      } catch {
        return openPrList(stateRoot)?.prs ?? [];
      }
    },
    noteMainRepair: (cell, version, title, reason) => {
      const { listChecklist, setItemIfSnapshot } = require('../../release-loop/checklist.js') as typeof import('../../release-loop/checklist.js');
      const item = listChecklist(version).items.find(row => row.id === cell);
      if (!item || item.title !== title) return false;
      if (!item.body?.split('\n').includes(reason)) setItemIfSnapshot(version, cell, { body: [item.body, reason].filter(Boolean).join('\n') }, 'fleet-conductor', item);
      return true;
    },
    boardSet: (cell, version, done) => {
      const [bin, ...args] = policy.board.setArgv;
      const r = spawnSync(bin!, [...args, cell, '--version', version, '--done', done], { encoding: 'utf8', maxBuffer: policy.placement.spawnMaxBufferBytes, timeout: policy.board.timeoutSec * 1000, env: { ...process.env, ...policy.board.env } });
      return r.status === 0;
    },
    boardPredecessors: (cell, version, predecessors) => {
      const [bin, ...args] = policy.board.setArgv;
      const r = spawnSync(bin!, [...args, cell, '--version', version, ...(predecessors.length ? ['--predecessor', ...predecessors] : ['--no-predecessor'])], { encoding: 'utf8', maxBuffer: policy.placement.spawnMaxBufferBytes, timeout: policy.board.timeoutSec * 1000, env: { ...process.env, ...policy.board.env } });
      return r.status === 0;
    },
    brain: async (prompt) => {
      const { streamAuthoringLlm } = await import('../authoring-llm/index.js');
      const role = policy.write.role as Parameters<typeof streamAuthoringLlm>[0];
      try { return await streamAuthoringLlm(role, [{ role: 'user', content: prompt }], () => undefined, { usagePhase: 'fleet-conductor-goal', usageSite: 'fleet-conductor-goal' } as Parameters<typeof streamAuthoringLlm>[3]); } catch { return null; }
    },
    proofAllowed: host => {
      const rf = require('../resource-facts/index.js') as typeof import('../resource-facts/index.js');
      const f = rf.resourceFacts({ fresh: true }).hosts.find(row => row.host === host);
      return !!f?.preemptible && rf.isRoutePurpose(pl.purpose) &&
        rf.eligibility({ ...f, roles: [...f.roles, rf.PURPOSE_ROLE[pl.purpose]] }, pl.purpose).ok;
    },
    hosts: (purpose, request) => {
      if (request) {
        if (purpose !== 'ta-launch') return [];
        place ??= gatePlacement(Date.now(), undefined, stateRoot, undefined, deskJobs);
        return place({ ...request, body: request.body ?? 'child-harness',
          action: request.body === 'codex-mission' ? 'mission' : 'fleet-goal', kind: 'fleet-batch', purpose });
      }
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const rf = require('../resource-facts/index.js') as typeof import('../resource-facts/index.js');
      place = undefined; // A new route query starts a new dispatch pass.
      return rf.isRoutePurpose(purpose) ? rf.hostsFor(purpose) : [];
    },
    testReservedSlots: host => {
      const { liveLaneHosts } = require('../stage-slots/live.js') as typeof import('../stage-slots/live.js');
      return liveLaneHosts('test-run').find(h => h.host === host)?.testReserve ?? 0;
    },
    capsulePreflight: (host, goals, body) => {
      const rf = require('../resource-facts/index.js') as typeof import('../resource-facts/index.js');
      const facts = rf.resourceFacts();
      const measured = body === 'mission' ? null : batchHostFromFact(facts.hosts.find(h => h.host === host));
      let base: string | undefined;
      let proofRoot: string | undefined;
      let mainUnreadable: string | undefined;
      const explicitRoots = new Map<string, string>();
      const explicitShas = new Map<string, string>();
      const explicitFailed = new Set<string>();
      const unreadable: Record<string, string> = {};
      const { sharedFleetProofSnapshots } = require('../../worker/fleet-proof-snapshot.js') as typeof import('../../worker/fleet-proof-snapshot.js');
      const snapshots = sharedFleetProofSnapshots();
      snapshots.trim(PROOF_TREES_KEPT);
      {
        if (goals.some(g => !g.pr)) {
          try {
            const { freshCapsuleMain, ensureCapsuleCommit } = require('../../worker/fleet-child-harness-worktree.js') as typeof import('../../worker/fleet-child-harness-worktree.js');
            const { realChildHarnessHost } = require('../../worker/fleet-child-harness.js') as typeof import('../../worker/fleet-child-harness.js');
            const repo = at(policy.ship.cwd);
            if (goals.some(g => !g.base && !g.pr) && !process.env.ELANOUS_UNIVERSE_HEAD_SHA && !process.env.ELANOUS_UNIVERSE_PATCH_HASH) {
              try {
                const last = lastProofMain;
                base = last && last.repo === repo && Date.now() - last.at < PROOF_MAIN_FRESH_MS ? last.sha : freshCapsuleMain(repo, realChildHarnessHost.git);
                if (base !== last?.sha || last.repo !== repo || Date.now() - last.at >= PROOF_MAIN_FRESH_MS) lastProofMain = { repo, sha: base, at: Date.now() };
                proofRoot = snapshots.read(repo, base);
              } catch (error) {
                const detail = `proof-main-unavailable: cannot read or prepare the body base (${String((error as Error)?.message ?? error).slice(0, 160)})`;
                if (body === 'subagent') return { goals: {}, placement: detail };
                mainUnreadable = detail;
              }
            }
            for (const ref of new Set(goals.flatMap(g => g.base && !g.pr ? [g.base] : []))) {
              try {
                ensureCapsuleCommit(repo, ref, realChildHarnessHost.git);
                const sha = realChildHarnessHost.git(repo, ['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`]).trim();
                explicitRoots.set(ref, snapshots.read(repo, sha));
                explicitShas.set(ref, sha);
              } catch (error) {
                if (body === 'subagent') explicitFailed.add(ref);
                else {
                  const detail = `proof-base-unavailable: cannot read or prepare the body base (${String((error as Error)?.message ?? error).slice(0, 160)})`;
                  for (const g of goals) if (g.base === ref && !g.pr) unreadable[g.id] = detail;
                }
              }
            }
          } catch (error) {
            const detail = `proof-main-unavailable: cannot read or prepare the body base (${String((error as Error)?.message ?? error).slice(0, 160)})`;
            if (body === 'subagent') return { goals: {}, placement: detail };
            mainUnreadable = detail;
          }
        }
        const retry = Object.fromEntries(goals.flatMap(g => g.base && !g.pr && explicitFailed.has(g.base)
          ? [[g.id, 'proof-base-unavailable: cannot read or prepare the body base']] : []));
        return {
          goals: Object.fromEntries(goals.flatMap(g => {
            if (g.base && !g.pr && explicitFailed.has(g.base)) return [];
            if (unreadable[g.id]) return [];
            if (!g.base && !g.pr && mainUnreadable) { unreadable[g.id] = mainUnreadable; return []; }
            try {
              const { error } = preflightBatchGoal(g, g.base && !g.pr ? explicitRoots.get(g.base) ?? at(policy.ship.cwd)
                : !g.pr && proofRoot ? proofRoot : at(policy.ship.cwd));
              return error ? [[g.id, error]] : [];
            } catch (error) {
              unreadable[g.id] = `launch lint threw: ${String((error as Error)?.message ?? error).slice(0, 160)}`;
              return [];
            }
          })),
          ...(Object.keys(retry).length ? { retry } : {}),
          ...(Object.keys(unreadable).length ? { unreadable } : {}),
          placement: body === 'mission' ? null : measured ? preflightBatchPlacement(measured, facts, rf.hqHosts(facts), loadFleetBatchPolicy()) : 'Target host facts unavailable',
          ...(base ? { base } : {}),
          bases: Object.fromEntries(goals.flatMap(g => g.base && explicitShas.has(g.base) ? [[g.id, explicitShas.get(g.base)!]] : [])),
        };
      }
    },
    measureLoad: host => measureHostLoad(host, { timeoutMs: policy.refill.probeTimeoutSec * 1000 }),
    measureLoads: (hosts, waitMs) => measureHostLoads(hosts, { timeoutMs: policy.refill.probeTimeoutSec * 1000 }, policy.refill.aheadSide, undefined, waitMs),
    batchHost: (host) => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const rf = require('../resource-facts/index.js') as typeof import('../resource-facts/index.js');
      return batchHostFromFact(rf.resourceFacts().hosts.find(h => h.host === host));
    },
    sandbox: host => {
      const rf = require('../resource-facts/index.js') as typeof import('../resource-facts/index.js');
      const { sandboxOf } = require('../host-readiness/capability.js') as typeof import('../host-readiness/capability.js');
      const f = rf.resourceFacts().hosts.find(h => h.host === host);
      return f && sandboxOf(f);
    },
    pregateFacts: (host) => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const rf = require('../resource-facts/index.js') as typeof import('../resource-facts/index.js');
      const f = rf.resourceFacts().hosts.find(h => h.host === host);
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { loadCapacityPolicy } = require('../resource-facts/capacity.js') as typeof import('../resource-facts/capacity.js');
      try { return pregateFactsFromResource(f, Date.now(), loadCapacityPolicy().maxFactAgeMin); } catch { return null; }
    },
    gateway: host => !!gateway(host),
    accountPin: (host, spread, relayFull) => liveCapsulePin(policy, host, !!gateway(host), missionReady, routeReady, spread, relayFull),
    brainReport: (host, brain, result) => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const live = require('../brain-door/live.js') as typeof import('../brain-door/live.js');
      live.liveBrainDoor().report({ host, candidate: { id: brain.route, provider: brain.payer, ...(brain.account ? { account: brain.account } : {}) }, result, consumer: 'fleet-capsule', fromBody: true });
    },
    brainWorked: (host, brain, result, cause) => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const live = require('../brain-door/live.js') as typeof import('../brain-door/live.js');
      live.liveBrainDoor().worked({ host, candidate: { id: brain.route, provider: brain.payer, ...(brain.account ? { account: brain.account } : {}) }, work: 'implement', result, ...(cause ? { cause } : {}), consumer: 'fleet' });
    },
    roomReader: () => fleetRoomReader(Date.now(), stateRoot, undefined, undefined, false, deskJobs),
    resourceRoom: (host, inflight, body, bodies, checksTypes, proof) => fleetResourceRoom(host, inflight, body, Date.now(), stateRoot, undefined, undefined, bodies, checksTypes, proof),
    bodyDoor: host => {
      const rf = require('../resource-facts/index.js') as typeof import('../resource-facts/index.js');
      return bodyOpen(rf.resourceFacts({ fresh: true }).hosts.find(f => f.host === host));
    },
    missionAvailable: host => {
      const rf = require('../resource-facts/index.js') as typeof import('../resource-facts/index.js');
      return missionPad(rf.resourceFacts({ fresh: true }).hosts.find(f => f.host === host),
        policy.yield.missionRelay, capsuleRelayFacts().url);
    },
    prepareRelayMission: (host) => {
      if (!SAFE.test(host)) return { ok: false, why: 'unsafe worker host' };
      if (!capsuleRelayFacts().url) return { ok: false, why: 'HQ relay is not serving' };
      const [bin, ...args] = policy.missionDoor.leaseArgv;
      return relayPrepared(host, spawnSync(bin!, args.map(arg => arg === '{host}' ? host : arg), { stdio: 'ignore', timeout: pl.readTimeoutSec * 1000 }).status === 0);
    },
    prepareRelays: async (hosts, waitMs) => {
      if (!capsuleRelayFacts().url) return new Map();
      const [bin, ...args] = policy.missionDoor.leaseArgv, { item, leases } = relayLeases(), { spotLeaseFresh } = await import('../../secret/static-lease.js');
      return relayKeys(hosts.filter(h => SAFE.test(h)), policy.refill.aheadSide, {
        // A spot has a key of its own, and its key is as good as the renewal command itself would call «fresh». A spot that still holds the shared key is asked.
        lasts: h => ports.preemptible?.(h) ? spotLeaseFresh(item, h) : relayLeaseLive({ item, leases, host: h, nowMs: Date.now(), needMs: policy.yield.missionDeadlineMin * 60_000 }),
        renew: h => new Promise<boolean>(done => { execFile(bin!, args.map(arg => arg === '{host}' ? h : arg), { timeout: pl.readTimeoutSec * 1000 }, error => done(!error)); }),
        answer: relayPrepared,
      }, waitMs);
    },
    renewRelays: () => {
      const due = ports.hosts(pl.purpose).filter(h => !gateway(h) && ports.relayDoor!(h).door === 'relay');
      void ports.prepareRelays!(due).catch(() => { /* the pass asks again */ });
    },
    relayDoor: host => {
      const rf = require('../resource-facts/index.js') as typeof import('../resource-facts/index.js');
      return missionPad(rf.resourceFacts({ fresh: true }).hosts.find(f => f.host === host),
        policy.yield.missionRelay, capsuleRelayFacts().url, Date.now(), true, () => relayLeaseLive({ ...relayLeases(), host, nowMs: Date.now(), needMs: 0 }));
    },
    missionBrain: (ask, relay) => missionBrainFor(liveBrainDoor(), { backends: ask.native ? liveRelayBackends(liveBrainDoor()) : ownKeyBackends(ask.host, liveRelayBackends(liveBrainDoor())), hqHost: thisHost(), relay, probe: missionReady }, ask),
    installedVersions: (host, good, blocked, since) => versionsSaid(remote(host, versionsQuestion(good, blocked, since), pl.readTimeoutSec)) ?? null,
    installedVersionsAhead: async (host, good, blocked, since) => versionsSaid(await remoteAsync(host, versionsQuestion(good, blocked, since), policy.refill.probeTimeoutSec)),
    launchMission: (host, batchId, goal, mission, repairPr, guard, resume, scoped, version, expectedHead) => {
      if (!SAFE.test(host) || !SAFE.test(batchId)) return { ok: false, notStarted: true, detail: 'unsafe host or batch id' };
      const cell = scoped?.id ?? /\b(?:CHILD_RESULT|CAPSULE_SHIP) ([A-Za-z0-9._-]+)/.exec(goal)?.[1];
      const left = cell ? bodyLeftBehind(ports, cell, goal) : null;
      if (left) return { ok: false, notStarted: true, detail: left };
      const held = heldLaunchReason(host);
      if (held) return held;
      const instance = gateway(host);
      if (instance) {
        if (!scoped?.files.length || guard || repairPr || mission.agent !== ACP_HQ_RELAY)
          return { ok: false, notStarted: true, detail: 'Gateway requires a scoped relay mission' };
        const repo = at(policy.ship.cwd), ref = 'refs/remotes/' + policy.ship.remote + '/' + policy.ship.base;
        const head = gitText(repo, ['rev-parse', ref]);
        const { queueWork } = require('../compute-grant/spot-work.js') as typeof import('../compute-grant/spot-work.js');
        queueWork(gatewayMission(batchId, repo, host, head, policy.yield.missionDeadlineMin * 60_000, scoped, goal, 'backend' in mission ? mission.backend : undefined), () => instance);
        return { ok: true };
      }
      if (mission.agent === 'subagent' && !padAnswers.has(host)) padAnswers.set(host, subagentPadRefusal(mission.agent, missionPathEnv, script => {
        const r = remote(host, script, policy.missionDoor.probeTimeoutSec);
        return r.status === 0 ? String(r.stdout) : null;
      }));
      const refusal = mission.agent === 'subagent' ? padAnswers.get(host) : null;
      if (refusal) return { ok: false, notStarted: true, detail: refusal };
      const relayUrl = 'relayUrl' in mission ? mission.relayUrl : null;
      const work = missionPath(batchId);
      const limits = Object.entries({ ...launchEnv(), ...bodySeatsEnv(host) }).map(([k, v]) => `${k}=${shellQuote(v)} `).join('');
      const missionCommand = `${limits}${neverPaysWord('payer' in mission && typeof mission.payer === 'string' ? mission.payer : null)}${relayUrl ? `ELANOUS_BRAIN_RELAY_URL=${shellQuote(relayUrl)} ELANOUS_MISSION_RELAY_HOST=${shellQuote(host)} ${'backend' in mission && mission.backend ? `${pl.account.preemptible.modelEnv}=${shellQuote(`hq:${mission.backend}`)} ` : ''}` : 'account' in mission && mission.account ? `ELANOUS_CODEX_ACCOUNT=${shellQuote(mission.account)} ` : ''}${fleetVersionCommand(version)} mission run --agent ${shellQuote(mission.agent)} --workdir "$w/tree" --prompt-file "$w/prompt.txt" --out "$w/result.md" --json > "$w/receipt.tmp" || exit 1`;
      const launch = missionLaunchScript({ pathEnv: `${missionPathEnv}\n${BODY_ENVIRONMENT_GUARD}`, work, checkout: fleetMissionCheckoutScript(policy, repairPr ?? null, undefined, resume, expectedHead), guard, command: missionCommand, ...(resume?.startsWith('capsule-base/') ? { startCommit: resume.slice('capsule-base/'.length) } : {}) });
      const local = join(dir, 'batches', `${batchId}.prompt.txt`);
      mkdirSync(dirname(local), { recursive: true });
      writeFileSync(local, goal);
      // PLACE-MANY-IN-ONE-PASS (12-23: one mission took 26 s in four connections, so a pass of 90 s started two or three): the folder, the
      // prompt and the start go in one connection. Nothing starts before the whole prompt is there.
      const upload = `mkdir -p ${work} || { echo NO_FOLDER; exit 71; }
cat > ${work}/prompt.txt.in && [ "$(wc -c < ${work}/prompt.txt.in | tr -d ' ')" = ${Buffer.byteLength(goal)} ] && mv ${work}/prompt.txt.in ${work}/prompt.txt || { echo NO_PROMPT; exit 72; }
echo PROMPT_READY`;
      const body = `${bodyScopeFunction()}\n(eln_body_start sh -c ${shellQuote(launch)} || touch ${work}/failed) > ${work}/launch.log 2>&1`;
      const script = `if mkdir ${work}/starting 2>/dev/null; then nohup sh -c ${shellQuote(body)} </dev/null >/dev/null 2>&1 & echo $! > ${work}/launch.pid; fi`;
      const wait = `n=${Math.floor(policy.missionDoor.launchWaitSec)}
while [ "$n" -gt 0 ] && [ ! -s ${work}/receipt.json ] && [ ! -e ${work}/failed ]; do sleep 1; n=$((n-1)); done
[ -s ${work}/receipt.json ] || [ -e ${work}/failed ] || echo NO_RECEIPT_YET`;
      const started = remote(host, `${upload}\n${script}\n${wait}`, pl.readTimeoutSec + policy.missionDoor.launchWaitSec, goal), said = String(started.stdout ?? '');
      if (started.status === 71) return { ok: false, detail: 'mission work directory unavailable' };
      if (started.status === 72) return { ok: false, detail: 'mission prompt upload failed' };
      // No connection at all: nothing was started, and the goal goes to the next host now.
      if (started.status === 255 && !said && NOT_CONNECTED.test(String(started.stderr ?? ''))) return { ok: false, detail: 'mission work directory unavailable' };
      // A disconnected SSH may have started the worker. Let harvest recover the receipt.
      if (started.status === 0) return { ok: true, ...(said.includes('NO_RECEIPT_YET') ? { pending: true as const } : {}) };
      if (started.status === 255 || started.error) return { ok: true, pending: true };
      return { ok: false, detail: 'mission startup shell failed' };
    },
    endedBodies: (host, rows) => {
      if (!SAFE.test(host) || rows.some(b => !SAFE.test(b.id) || (b.missionId && !missionIdValid(b.missionId)))) return null;
      const door = !!gateway(host), direct = rows.filter(b => !b.gateway && !door), queued = rows.filter(b => b.gateway || door);
      const r = direct.length ? remote(host, endedScript(direct, missionPath), pl.endedReadSec) : { status: 0, stdout: '' };
      const jobs = queued.length ? endedGatewayJobs(queued.map(b => b.id), pl.endedReadSec, Math.floor(Date.now() / 60_000), hqGateway) : [];
      return r.status === 0 && jobs ? [String(r.stdout), ...jobs].join('\n') : null;
    },
    readMission: (host, batchId, missionId) => driveRead(missionSteps(host, batchId, missionId), cmd => remote(host, cmd, pl.readTimeoutSec)),
    cancelMission: (host, batchId, missionId) => {
      return SAFE.test(host) && SAFE.test(batchId) && remote(host, `${missionPathEnv}\n${cancelScript(batchId, missionId)}${checkpoint ? `\n[ $? = 0 ] || exit 1\n${QUIET}\n[ ! -d ${missionPath(batchId)} ] || quiet ${missionPath(batchId)} ${checkpoint.capsule.interruption.quietSec}` : ''}`, pl.readTimeoutSec).status === 0;   // ended = nothing it started works in its folder either
    },
    launch: (host, batchId, goals, env, kind = 'child-harness', version) => {
      if (!SAFE.test(host) || !SAFE.test(batchId)) return { ok: false, notStarted: true, detail: 'unsafe host or batch id' };
      const left = goals.map(g => bodyLeftBehind(ports, g.id, g.goal)).find(Boolean);
      if (left) return { ok: false, notStarted: true, detail: left };
      const held = heldLaunchReason(host);
      if (held) return held;
      const target = gateway(host);
      if (target) {
        const goal = goals[0];
        if (goals.length !== 1 || !goal || (!goal.files.length && !goal.gatewayRepair))
          return { ok: false, notStarted: true, detail: 'Gateway requires scoped goal' };
        const repo = at(policy.ship.cwd);
        const model = env[pl.account.preemptible.modelEnv];
        if (goal.gatewayRepair && !model?.startsWith('hq:'))
          return { ok: false, notStarted: true, detail: 'Gateway repair requires HQ brain' };
        const { input, main } = gatewayInput(repo, policy, batchId, host, target, goal, model, kind);
        hqGateway().enqueue(repo, input, main);
        return { ok: true, detail: 'Gateway enqueued' };
      }
      const own = captured ??= captureCurrentUniverse(stateRoot);
      if ('error' in own) return { ok: false, notStarted: true, detail: own.error };
      const universe = bodyUniverse(own, stateRoot);
      const unfit = dispatchRefusal(universe, env);
      if (unfit) return { ok: false, notStarted: true, detail: unfit };
      const work = `${pl.remoteWork}/${batchId}`;
      const local = join(dir, 'batches', `${batchId}.goals.json`);
      writeJson(join(dir, 'batches', `${batchId}.dispatch.json`), { host, universe: universe.stamp, goals: goals.map((goal) => goal.id), starts: Object.fromEntries(goals.filter(goal => goal.base && /^[a-f0-9]{40}$/.test(goal.base)).map(goal => [goal.id, goal.base])) });
      writeJson(local, goals);
      const script = fleetBatchScript({ universe, workDir: work, runId: batchId, kind, version }, loadRemoteUniversePolicy(), fleetCheckoutScript(policy, undefined, universe.stamp.kind === 'prod' ? universe.stamp.headSha : undefined), { ...bodySeatsEnv(host), ...env });
      // As a mission does: the folder, the goals and the start in one connection. Nothing starts before the whole list is there.
      const list = JSON.stringify(goals), folder = remoteHomePath(work), put = `mkdir -p ${folder} || exit 71
cat > ${folder}/goals.json.in <<'__FLEET_GOALS__' || exit 72
${list}
__FLEET_GOALS__
[ "$(wc -c < ${folder}/goals.json.in | tr -d ' ')" = ${Buffer.byteLength(list) + 1} ] && mv ${folder}/goals.json.in ${folder}/goals.json || exit 72
`;
      const r = remote(host, `bash -l -s && test -s ${remoteHomePath(`${work}/batch.pid`)}`, pl.launchTimeoutSec, put + script);
      if (r.status === 71 || r.status === 72) return { ok: false, notStarted: true, detail: r.status === 71 ? `mkdir: ${String(r.stderr).trim()}` : 'the goal list did not arrive whole' };
      if (r.status === 255 && !r.stdout && NOT_CONNECTED.test(String(r.stderr ?? ''))) return { ok: false, notStarted: true, detail: String(r.stderr).trim() };
      return r.status === 0 ? { ok: true, detail: 'launched' } : { ok: false, ...(r.status === 255 || r.error ? { unsure: true as const } : {}), detail: String(r.stderr || r.error || `exit ${r.status}`).trim() };
    },
    renewLeases: (host, batchIds, text) => {
      const script = leaseAsk(host, batchIds, text), r = script === null ? null : remote(host, script, pl.readTimeoutSec);
      return r?.status === 0 ? leaseReply(r.stdout) : null;
    },
    renewLeasesAhead: async (host, batchIds, text) => {
      const script = leaseAsk(host, batchIds, text), r = script === null ? null : await remoteAsync(host, script, policy.refill.probeTimeoutSec);
      return r?.status === 0 ? leaseReply(String(r.stdout)) : null;
    },
    endedBatches: async rows => (ended ??= (await import('./refill.js')).endedReader({ argv: sshArgvFor(pl.sshArgv, false), timeoutSec: policy.refill.probeTimeoutSec,
      maxWaitSec: policy.refill.probeMaxWaitSec, work: missionPath, jobsSec: policy.refill.jobsSec, gateway: host => !!gateway(host),
      jobs: ids => endedGatewayJobs(ids, pl.endedReadSec, Math.floor(Date.now() / 60_000), hqGateway) }))(rows.filter(b => SAFE.test(b.host) && SAFE.test(b.id) && (!b.missionId || missionIdValid(b.missionId)))),
    askLeaving: rows => (require('./refill.js') as typeof import('./refill.js')).askLeaving({ dir, now: new Date(), runId: ctx.runId ?? 'refill' }, stateRoot, rows),
    startPrRuns: async () => { const land = await import('../../cli/land-graph-cli.js'); return land.startOpenPrWalks({ ...land.defaultLandDeps(), stateRoot }); },
    endedClose: () => { ended?.close(); for (const line of noticeLines.values()) line.close(); },
    readAhead: rows => readAhead(rows.filter(b => SAFE.test(b.host) && SAFE.test(b.id) && !gateway(b.host)), pl.readAhead, (host, cmd) => remoteAsync(host, cmd, pl.readTimeoutSec),
      b => b.executionPath === 'mission' ? { kind: 'mission', steps: missionSteps(b.host, b.id, b.missionId) } : { kind: 'batch', steps: batchSteps(`${pl.remoteWork}/${b.id}`, b.id) }),
    readBatch: (host, batchId, queued) => {
      if (!SAFE.test(host) || !SAFE.test(batchId)) return null;
      const work = `${pl.remoteWork}/${batchId}`;
      if (queued || gateway(host)) {
        try { return harvestGateway(at(policy.ship.cwd), batchId, host); }
        catch (error) { return { unreachable: String(error) }; }
      }
      return readBatchOutcome(remote(host, readBatchScript(work, batchId), pl.readTimeoutSec));
    },
    abortPregate: pr => {
      const pid = readJson<number>(join(pgDir, `${pr}.pid`), 0);
      if (!pid || !spawnSync('ps', ['-p', String(pid), '-o', 'args='], { encoding: 'utf8' }).stdout?.includes(join(pgDir, `${pr}.log`))) return;
      if (Number.isSafeInteger(pid) && pid > 1) try { process.kill(-pid, 'SIGTERM'); } catch { /* already exited */ }
    },
    pregateStart: (pr, host) => {
      if (!Number.isSafeInteger(pr) || !SAFE.test(host)) return { ok: false, detail: 'unsafe pr or host' };
      mkdirSync(pgDir, { recursive: true });
      const log = join(pgDir, `${pr}.log`); const rc = join(pgDir, `${pr}.rc`);
      rmSync(rc, { force: true });
      // The script brings the head itself, and only when it is not here. A fetch of a head that is here still walks every ref (HQ-FETCH-ONLY-WHAT-IS-MISSING).
      const sh = `timeout ${policy.pregate.timeoutSec} python3 '${at(policy.pregate.script)}' ${pr} --host ${host} --light > '${log}' 2>&1; echo $? > '${rc}'`;
      try {
        const child = spawn('sh', ['-c', sh], { cwd: at(policy.pregate.cwd), detached: true, stdio: 'ignore' });
        writeFileSync(join(pgDir, `${pr}.pid`), String(child.pid));
        child.unref();
        return { ok: true, detail: `pid ${child.pid}` };
      } catch (e) { return { ok: false, detail: String(e) }; }
    },
    pregatePoll: (pr) => {
      const rc = join(pgDir, `${pr}.rc`);
      if (!existsSync(rc)) return null;
      const code = Number(readFileSync(rc, 'utf8').trim());
      let log = ''; try { log = readFileSync(join(pgDir, `${pr}.log`), 'utf8'); } catch { log = ''; }
      // The wrapper can print receipt preservation diagnostics after the worker's verdict.
      const summary = log.trimEnd().split('\n').reverse().find(line => line.startsWith('{"status":"RED"') && readPregateRed(line));
      return { rc: Number.isFinite(code) ? code : -1, lastLine: summary ?? lastLineOf(log) };
    },
    clockCheckStart: ({ pr, host, head, planKey, plan }) => {
      if (!Number.isSafeInteger(pr) || pr <= 0 || !SAFE.test(host) || !/^[a-f0-9]{40}$/i.test(head) || !/^[a-f0-9]{64}$/.test(planKey) ||
          (!plan.tests.length && !plan.scenes.length) || plan.tests.some(x => !/^(?:src|test|tests|apps)\/[A-Za-z0-9_./-]+\.test\.[cm]?[jt]sx?$/.test(x) || x.split('/').includes('..')) ||
          plan.scenes.some(x => !/^[a-z0-9-]+\/[A-Za-z0-9_-]+$/.test(x))) return { ok: false, detail: 'unsafe or incomplete goal checks' };
      mkdirSync(pgDir, { recursive: true });
      const stem = join(pgDir, `clock-${pr}-${head}-${planKey}`), script = `${stem}.sh`, log = `${stem}.log`, rc = `${stem}.rc`;
      rmSync(rc, { force: true });
      const tests = plan.tests.map(shellQuote).join(' ');
      const scenes = plan.scenes.map(scene => `bun bin/elanous.mjs sim run ${shellQuote(scene)} || { printf '%s\\n' '${JSON.stringify({ head, tests: true, scene: false })}'; exit 0; }`).join('\n');
      const body = [
        'set -eu', missionPathEnv,
        'tmp=$(mktemp -d "${TMPDIR:-/tmp}/eln-clock-check.XXXXXXXX")',
        'trap \'rm -rf "$tmp"\' EXIT',
        `src=${remoteHomePath(pl.remoteRepo)}`,
        'git clone -q --shared --no-checkout "$src" "$tmp/repo"',
        'cd "$tmp/repo"',
        'url=$(git -C "$src" remote get-url origin)',
        'git remote set-url origin "$url"',
        'git fetch -q origin +refs/heads/main:refs/remotes/origin/main',
        `git fetch -q origin pull/${pr}/head`,
        `test "$(git rev-parse FETCH_HEAD)" = '${head}'`,
        'git checkout -q --detach FETCH_HEAD',
        'git config user.name elanous-clock-check',
        'git config user.email clock-check@elanous.invalid',
        `git merge -q --no-commit --no-ff origin/main || { printf '%s\\n' '${JSON.stringify({ head, tests: false, scene: false })}'; exit 0; }`,
        'test -d "$src/node_modules"',
        'command -v bun >/dev/null',
        'ln -s "$src/node_modules" node_modules',
        ...(plan.tests.length ? [`bun test ${tests} > "$tmp/tests.log" 2>&1 || { cat "$tmp/tests.log"; printf '%s\\n' '${JSON.stringify({ head, tests: false, scene: false })}'; exit 0; }`,
        'cat "$tmp/tests.log"',
        `grep -Eq '(^|[[:space:]])[1-9][0-9]* pass' "$tmp/tests.log" || { printf '%s\\n' '${JSON.stringify({ head, tests: false, scene: false })}'; exit 0; }`] : []),
        scenes,
        `printf '%s\\n' '${JSON.stringify({ head, tests: true, scene: true })}'`,
      ].join('\n');
      try {
        writeFileSync(script, body, { mode: 0o600 });
        const ssh = sshArgvFor(pl.sshArgv, true).map(shellQuote).join(' ');
        const cmd = `timeout ${policy.pregate.timeoutSec} ${ssh} ${shellQuote(host)} 'bash -l -s' < ${shellQuote(script)} > ${shellQuote(log)} 2>&1; code=$?; printf '%s\\n' "$code" > ${shellQuote(`${rc}.tmp`)}; mv ${shellQuote(`${rc}.tmp`)} ${shellQuote(rc)}`;
        const child = spawn('sh', ['-c', cmd], { detached: true, stdio: 'ignore' }); child.unref();
        return { ok: true, detail: `pid ${child.pid}` };
      } catch (e) { return { ok: false, detail: String(e) }; }
    },
    clockCheckPoll: (pr, head, planKey) => {
      if (!Number.isSafeInteger(pr) || !/^[a-f0-9]{40}$/i.test(head) || !/^[a-f0-9]{64}$/.test(planKey)) return { head, tests: false, scene: false, infra: true };
      const stem = join(pgDir, `clock-${pr}-${head}-${planKey}`), rc = `${stem}.rc`;
      if (!existsSync(rc)) return null;
      try {
        if (Number(readFileSync(rc, 'utf8').trim()) !== 0) return { head, tests: false, scene: false, infra: true };
        const result = JSON.parse(lastLineOf(readFileSync(`${stem}.log`, 'utf8'))) as { head?: unknown; tests?: unknown; scene?: unknown };
        if (result.head !== head || typeof result.tests !== 'boolean' || typeof result.scene !== 'boolean') throw new Error('invalid result');
        return { head, tests: result.tests, scene: result.scene };
      } catch { return { head, tests: false, scene: false, infra: true }; }
    },
    pregateRedEvidence: (pr, host, path, timeoutMs) => {
      if (!SAFE.test(host)) return null;
      // The direct wrapper archives RED logs before the worker's cleanup removes the checkout.
      try {
        const log = readFileSync(join(pgDir, `${pr}.log`), 'utf8');
        const kept = /^PREGATE_RED_KEPT (.+)$/m.exec(log)?.[1];
        const root = pregateLaneDir('PREGATE-RED', seatState);
        if (kept && dirname(kept) === root && /^[a-zA-Z0-9_-]+$/.test(kept.slice(root.length + 1))) {
          const files = readTar(readFileSync(join(kept, 'red.tar')));
          const receipt = files.get('receipt.json');
          const focusedJunit = files.get('focused.junit.xml');
          if (receipt) return { receipt, focused: files.get('focused.raw') ?? '', ...(focusedJunit ? { focusedJunit } : {}) };
        }
      } catch { /* read from the worker if the wrapper did not keep an archive */ }
      const raw = join(dirname(path), 'focused.raw');
      const junitFile = join(dirname(path), 'focused.junit.xml');
      const result = remote(host, `cat -- ${shellQuote(path)} && printf '\\000' && { if test -f ${shellQuote(raw)}; then cat -- ${shellQuote(raw)}; fi; } && printf '\\000' && { if test -f ${shellQuote(junitFile)}; then cat -- ${shellQuote(junitFile)}; fi; }`, Math.min(pl.readTimeoutSec, (timeoutMs ?? Infinity) / 1000));
      if (result.status !== 0) return null;
      const first = result.stdout.indexOf('\0');
      if (first < 0) return null;
      const second = result.stdout.indexOf('\0', first + 1);
      if (second < 0) return { receipt: result.stdout.slice(0, first), focused: result.stdout.slice(first + 1) };
      const focusedJunit = result.stdout.slice(second + 1);
      return { receipt: result.stdout.slice(0, first), focused: result.stdout.slice(first + 1, second), ...(focusedJunit ? { focusedJunit } : {}) };
    },
    addPregateRepair: (version, cell, checkBudget) => {
      const { addItem, listChecklist } = require('../../release-loop/checklist.js') as typeof import('../../release-loop/checklist.js');
      if (!pregateVersions) {
        const { assignedVersions } = require('../../release-loop/feature-store.js') as typeof import('../../release-loop/feature-store.js');
        const { releaseLedgerRoot } = require('../../instance/resolve.js') as typeof import('../../instance/resolve.js');
        const releaseDir = join(releaseLedgerRoot(), 'release');
        const legacy = existsSync(releaseDir) ? readdirSync(releaseDir)
          .filter(v => /^\d+\.\d+\.\d+(?:-(?:rc|alpha|beta)\.\d+)?$/.test(v) && existsSync(join(releaseDir, v, 'checklist.json'))) : [];
        pregateVersions = [...new Set([...assignedVersions(), ...legacy])];
      }
      const versions = [...new Set([...pregateVersions, version])].sort((a, b) => compareVersions(b, a));
      const matches = versions.filter(v => {
        checkBudget();
        let ids = pregateBoards.get(v);
        if (!ids) {
          ids = new Set(listChecklist(v).items.map(item => item.id));
          pregateBoards.set(v, ids);
        }
        return ids.has(cell.id);
      });
      if (matches.length > 1) {
        console.error(`⚠ 중복 id: ${cell.id} — ${matches.join(' / ')} (pregate: ${matches[0]})`);
      }
      if (matches[0]) return matches[0];

      checkBudget();
      try { addItem(version, cell, { allowDuplicateId: true }); }
      catch (e) {
        // A concurrent writer may have added the same cell after this tick read the board.
        if (!(e instanceof Error) || e.message !== `이미 있는 칸: ${cell.id}`) throw e;
      }
      pregateBoards.get(version)!.add(cell.id);
      if (!pregateVersions.includes(version)) pregateVersions.push(version);
      return version;
    },
    prViewFault: () => prFault,
    scenePrFiles: pr => {
      const { runGhCliWithResult } = require('../../git-fs/gh-cli.js') as typeof import('../../git-fs/gh-cli.js');
      const read = override.sceneGh ?? runGhCliWithResult;
      const opts = { cwd: at(policy.ship.cwd), timeoutMs: pl.readTimeoutSec * 1000 };
      const endpoint = `repos/{owner}/{repo}/pulls/${pr}`;
      const before = read(['api', endpoint], opts);
      const files = read(['api', '--paginate', '--slurp', `${endpoint}/files?per_page=100`], opts);
      if (!before.ok || !files.ok) return null;
      try {
        const first = JSON.parse(before.stdout.toString('utf8'));
        const head = first.head?.sha;
        const pages = JSON.parse(files.stdout.toString('utf8'));
        if (typeof head !== 'string' || !head || !Number.isInteger(first.changed_files) || first.changed_files < 1 || !Array.isArray(pages) || pages.some(p => !Array.isArray(p))) return null;
        const names = pages.flat().map(f => f?.filename);
        return names.length === first.changed_files && names.every(f => typeof f === 'string' && f.trim()) && new Set(names).size === names.length ? { head, files: names } : null;
      } catch { return null; }
    },
    prView: (pr, timeoutMs) => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const gh = override.sceneGh ?? (require('../../git-fs/gh-cli.js') as typeof import('../../git-fs/gh-cli.js')).runGhCliWithResult;
      // FLEET-GH-CWD (12-07): the trigger runs in the installed package dir (no .git) — gh there cannot resolve the repo, every view
      // was null and every mission PR was carded «PR/head could not be verified». gh runs in the HQ checkout (ship.cwd) instead.
      const { text, fault } = askPrView((args, ms) => { const r = gh(args, { cwd: at(policy.ship.cwd), timeoutMs: ms }); return { ok: r.ok, stdout: r.stdout.toString('utf8'), stderr: r.stderr.toString('utf8') }; }, pr, timeoutMs);
      prFault = fault;
      const view = text ? prViewOf(text) : null;
      if (!view) return null;
      const { createdAt, updatedAt, isCrossRepository, changedFiles } = JSON.parse(text!) as { changedFiles?: number; createdAt?: string; updatedAt?: string; isCrossRepository?: boolean };
      return { ...view, changedFiles, ...(createdAt ? { createdAt } : {}), updatedAt, isCrossRepository };
    },
    conflictMarkers: (pr, head) => {
      const cwd = at(policy.ship.cwd);
      const fetched = spawnSync('git', ['fetch', '-q', policy.ship.remote, `+pull/${pr}/head:refs/fleet-conflict-check/${pr}`], { cwd, encoding: 'utf8', timeout: pl.readTimeoutSec * 1000 });
      if (fetched.status !== 0) return null;
      return conflictMarkerFiles(cwd, `refs/remotes/${policy.ship.remote}/${policy.ship.base}`, head);
    },
    // FLEET-NO-PUSH-FOREIGN-PR: the train's own queue file · a missing file = no car on the lane · unreadable = null
    hqLaneText: () => {
      const file = join(stateRoot, policy.foreignPr.hqLaneQueue);
      // a missing file in a readable train dir = no car on the lane · anything else unreadable (dir gone, no access) = null (hold)
      try { return readFileSync(file, 'utf8'); } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return null;
        try { readdirSync(dirname(file)); return ''; } catch { return null; }
      }
    },
    prComment: (pr, body) => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { runGhCliWithResult } = require('../../git-fs/gh-cli.js') as typeof import('../../git-fs/gh-cli.js');
      return runGhCliWithResult(['pr', 'comment', String(pr), '--body', body], { cwd: at(policy.ship.cwd) }).ok;
    },
    prComments: (pr) => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { runGhCliWithResult } = require('../../git-fs/gh-cli.js') as typeof import('../../git-fs/gh-cli.js');
      const r = runGhCliWithResult(['pr', 'view', String(pr), '--json', 'comments'], { cwd: at(policy.ship.cwd) });
      if (!r.ok) return null;
      try {
        const parsed = JSON.parse(r.stdout.toString('utf8')) as { comments?: Array<{ body?: string }> };
        return (parsed.comments ?? []).map(c => c.body ?? '').filter(Boolean);
      } catch { return null; }
    },
    prReady: (pr) => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { runGhCliWithResult } = require('../../git-fs/gh-cli.js') as typeof import('../../git-fs/gh-cli.js');
      return runGhCliWithResult(['pr', 'ready', String(pr)], { cwd: at(policy.ship.cwd) }).ok;
    },
    incidents: () => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { liveIncidentIo, msgStoreMail } = require('../incident/live.js') as typeof import('../incident/live.js');
      return liveIncidentIo(stateRoot, msgStoreMail(policy.cards.from));
    },
    held: (pr, view) => fleetPrHeld(stateRoot, pr, view),
    mail: (key, from, to, body, acceptExisting) => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { msgStoreMail } = require('../incident/live.js') as typeof import('../incident/live.js');
      const mail = msgStoreMail(from);
      return (acceptExisting ? mail.accept : mail)(key, to, body) !== null;
    },
    market: host => {
      const rf = require('../resource-facts/index.js') as typeof import('../resource-facts/index.js');
      const f = rf.resourceFacts().hosts.find(h => h.host === host);
      return f ? workerMarket(f) : undefined;
    },
    busyFolders: async (host, folders) => {
      if (!SAFE.test(host) || gateway(host)) return null;
      // Only the shape of the names is in the command, or it would find itself. A body may show its folder in its words or only as the place it runs in.
      const r = await remoteAsync(host, `{ ps axww -o args=; for p in /proc/[0-9]*; do readlink $p/cwd; done; } 2>/dev/null | grep -oE 'grid-s[0-9]+-[0-9]+' | sort -u; echo asked`, policy.refill.probeTimeoutSec);
      const said = String(r.stdout ?? '').split('\n');
      return said.includes('asked') ? folders.filter(f => said.includes(f)) : null;
    },
    machineEnded: (host, since) => {
      const { spotEndedSince } = require('../../res-graphs/spot-workers.js') as typeof import('../../res-graphs/spot-workers.js');
      const { resRoot } = require('../../res-graphs/burst.js') as typeof import('../../res-graphs/burst.js');
      return spotEndedSince(resRoot(seatState), host, since);
    },
    preemptible: (host) => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const rf = require('../resource-facts/index.js') as typeof import('../resource-facts/index.js');
      return rf.resourceFacts().hosts.some(h => h.host === host && (h.preemptible || workerMarket(h) === 'spot'));
    },
    headTimes: headTimesReader(at(policy.ship.cwd), policy.ship.timeoutSec * 1000),
    branchWork: branchWorkReader(stateRoot, at(policy.ship.cwd), policy.ship.timeoutSec * 1000),
    repairFacts: repairFactsReader(policy, at(policy.ship.cwd)),
    freshMain: (host, heads) => gateway(host) ? null : liveFreshMain(host, heads, policy, at(policy.ship.cwd)),
    resolveAskedBase: base => {
      const cwd = at(policy.ship.cwd), remote = policy.ship.remote;
      if (/^[a-f0-9]{40}$/.test(base)) {
        const r = spawnSync('git', ['cat-file', '-e', `${base}^{commit}`], { cwd, timeout: policy.ship.timeoutSec * 1000 });
        if (r.status !== 0) return { ok: false, detail: 'commit not found', missing: true };
        const main = spawnSync('git', ['fetch', '-q', '--no-tags', '--no-write-fetch-head', remote, `+refs/heads/${policy.ship.base}:refs/fleet-repair/main`], { cwd, timeout: policy.ship.timeoutSec * 1000 });
        return main.status === 0 ? { ok: true, commit: base } : { ok: false, detail: 'cannot fetch main for seeding' };
      }
      if (spawnSync('git', ['check-ref-format', '--branch', base], { cwd }).status !== 0) return { ok: false, detail: 'invalid branch', missing: true };
      const r = spawnSync('git', ['ls-remote', '--exit-code', '--heads', remote, `refs/heads/${base}`], { cwd, encoding: 'utf8', timeout: policy.ship.timeoutSec * 1000 });
      if (r.status !== 0) return { ok: false, detail: r.status === 2 ? 'branch no longer exists' : 'cannot read branch from remote', ...(r.status === 2 ? { missing: true as const } : {}) };
      const commit = /^([a-f0-9]{40})\s/.exec(r.stdout)?.[1];
      if (!commit) return { ok: false, detail: 'invalid remote branch response' };
      const ref = `refs/fleet-asked/base/${commit}`;
      const fetched = spawnSync('git', ['fetch', '-q', '--no-tags', '--no-write-fetch-head', remote, `+refs/heads/${base}:${ref}`, `+refs/heads/${policy.ship.base}:refs/fleet-repair/main`], { cwd, encoding: 'utf8', timeout: policy.ship.timeoutSec * 1000 });
      if (fetched.status !== 0) return { ok: false, detail: 'cannot fetch requested branch' };
      const head = spawnSync('git', ['rev-parse', '--verify', `${ref}^{commit}`], { cwd, encoding: 'utf8' });
      const actual = head.stdout.trim();
      return head.status === 0 && /^[a-f0-9]{40}$/.test(actual) ? { ok: true, commit: actual } : { ok: false, detail: 'cannot resolve fetched branch' };
    },
    seedRepair: (host, t) => liveSeedRepair(host, t, policy, at(policy.ship.cwd)),
    repairWhy: liveRepairWhy(),
    repairHeadWhy: repairHeadWhyReader(stateRoot, seatState),
    proofRepairCell: (version, id) => {
      const { listChecklist } = require('../../release-loop/checklist.js') as typeof import('../../release-loop/checklist.js');
      return listChecklist(version, stateRoot).items.find(item => item.id === id) ?? null;
    },
    writeProofOnlyLine: (pr, head, cell, line) => {
      const gh = override.sceneGh ?? (require('../../git-fs/gh-cli.js') as typeof import('../../git-fs/gh-cli.js')).runGhCliWithResult;
      const cwd = at(policy.ship.cwd);
      const read = () => {
        const r = gh(['api', `repos/{owner}/{repo}/pulls/${pr}`], { cwd });
        if (!r.ok) return null;
        try { return JSON.parse(r.stdout.toString('utf8')) as { state?: string; title?: string; body?: string | null; head?: { sha?: string } }; } catch { return null; }
      };
      const before = read();
      if (!before || before.state !== 'open' || before.head?.sha !== head || typeof before.body !== 'string' || typeof before.title !== 'string') return false;
      const { cellNames } = require('../../land-graph/cell-link.js') as typeof import('../../land-graph/cell-link.js');
      const { cellOwners } = require('../../release-loop/feature-store.js') as typeof import('../../release-loop/feature-store.js');
      const names = cellNames({ title: before.title, body: before.body });
      if (cellOwners(names, stateRoot)[0]?.id !== cell) return false;
      if (before.body.split(/\r?\n/u).includes(line)) return true;
      // Refuse to overwrite a changed body. GitHub's REST API has no conditional body update.
      const again = read();
      if (!again || again.state !== 'open' || again.head?.sha !== head || again.body !== before.body || again.title !== before.title) return false;
      const wrote = gh(['api', '--method', 'PATCH', `repos/{owner}/{repo}/pulls/${pr}`, '-f', `body=${before.body.trimEnd()}\n\n${line}\n`], { cwd }).ok;
      if (wrote) {
        // The landing reads a shared snapshot: force its next reader to refresh the changed body.
        const { invalidateOpenPrSnapshot } = require('../gh-governor/open-pr-snapshot.js') as typeof import('../gh-governor/open-pr-snapshot.js');
        invalidateOpenPrSnapshot(stateRoot, { slug: null, cwd });
      }
      return wrote;
    },
    landHold: pr => landHoldOf(stateRoot, pr),
    clashesUnderWay: () => clashesUnderWay(stateRoot, Date.now()),
    repairStanding: repairStandingReader(stateRoot, join(stateRoot, 'loop-agents', 'fleet-conductor'), policy, at(policy.ship.cwd)),
    // One read serves a minute: a round asks three times, and each living walk costs one `ps`.
    walkedPrs: (() => { let read: { at: number; prs: ReadonlySet<number> } | null = null; return () => (read && Date.now() - read.at <= 60_000 ? read : (read = { at: Date.now(), prs: walkedPrs(stateRoot, processBorn) })).prs; })(),
    holdPr: (pr, reason) => holdForReading(stateRoot, pr, reason),
    typecheckSlot: host => probeAnswer(host, 'tsc_slot'),
    githubLogin: host => probeAnswer(host, 'gh_auth'),
    shipAside: job => shipInChild(job, policy.ship.ticketStaleSec * 1000),
    shipToHq: input => !input.gatewayBatch && gateway(input.host) ? { ok: false, detail: 'Missing verified gateway branch' } : liveShipToHq(input, policy, at(policy.ship.cwd)),
    // MISSION-AUTO-HARVEST: the mission branch on its host (ssh) · main's subjects in the HQ checkout · the parent PR (gh) · the
    // GREEN receipt (pregate evidence root) · the lane line (the train's queue door, both locks) · the cell evidence (checklist door)
    missionBranch: (host, checkout, branch, base) => {
      if (!SAFE.test(host)) return { error: 'unsafe host' };
      const r = remote(host, `cd ${remoteHomePath(checkout)} && git rev-list --count ${shellQuote(base)}..${shellQuote(branch)} && git rev-parse --verify ${shellQuote(`${branch}^{commit}`)}`, pl.readTimeoutSec);
      const [ahead, head] = String(r.stdout ?? '').trim().split('\n');
      return r.status === 0 && /^\d+$/.test(ahead ?? '') && /^[0-9a-f]{40}$/.test(head ?? '') ? { ahead: Number(ahead), head: head! }
        : { error: `branch read: ${String(r.stderr || r.error || `exit ${r.status}`).trim().slice(-200)}` };
    },
    mainSubjects: (n) => liveMainSubjects(at(policy.ship.cwd), policy, n),
    fleetLead: {
      lastInstallAt: () => (require('../../version/install-info.js') as typeof import('../../version/install-info.js')).currentInstallInfo().installedAt,
      railDir: join(seatState, 'OP', 'rail'),
      sinceInstall: sha => {
        const n = policy.autopsy.onMainScan;
        if (!refreshLeadMain(cwd, policy)) return null;
        const r = spawnSync('git', ['log', '--first-parent', '-n', String(n), '--format=%s', sha + '..' + CONDUCTOR_MAIN_REF],
          { cwd, encoding: 'utf8', timeout: policy.ship.timeoutSec * 1000 });
        return r.status === 0 ? r.stdout.split('\n') : null;
      },
      railNow: id => spawnElanousSync(['loop', 'trigger', 'emit', 'rail.now', '--data', 'actor=FLEET-LEAD', 'why=' + id, '--json'],
        { stateDir: stateRoot, timeout: policy.ship.timeoutSec * 1000 }).status === 0,
      canary: request => launchCanary(stateRoot, request),
    },
    mainSubjectsRead: (n) => liveMainSubjectsRead(at(policy.ship.cwd), policy, n),
    missionInMain: (input) => liveMissionInMain(input, policy, at(policy.ship.cwd)),
    missionInPr: (input) => liveMissionInMain(input, policy, at(policy.ship.cwd)),
    openPrForBranch: (branch) => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { runGhCliWithResult } = require('../../git-fs/gh-cli.js') as typeof import('../../git-fs/gh-cli.js');
      const r = runGhCliWithResult(['pr', 'list', '--head', branch, '--state', 'open', '--json', 'number', '--limit', '1'], { cwd: at(policy.ship.cwd) });
      return openPrNumberOf(r.ok, r.stdout.toString('utf8'), String(r.stderr ?? ''));
    },
    greenReceipt: (pr, head) => greenReceiptOf(seatState, pr, head),
    laneDropped: (pr, head) => {
      if (!laneDropped) {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const q = require('../../land-graph/train/queue.js') as typeof import('../../land-graph/train/queue.js');
        laneDropped = missionLaneDropped(q.landTrainQueuePath(stateRoot));
      }
      return laneDropped(pr, head);
    },
    laneAdd: (pr, note) => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const q = require('../../land-graph/train/queue.js') as typeof import('../../land-graph/train/queue.js');
      return q.enqueueCanonical(q.landTrainQueuePath(stateRoot), { pr, note }).ok;
    },
    relaunchMission: (host, checkout, missionId, agent, version) => {
      if (!SAFE.test(host) || !missionIdValid(missionId) || !SAFE.test(agent)) return { ok: false, detail: 'unsafe relaunch locator' };
      const next = missionBrainFor(liveBrainDoor(), { backends: [], hqHost: thisHost(), relay: () => ({ why: 'not for a relaunch' }), probe: missionReady }, { host, native: true, relay: false, agent, named: true });
      if ('wait' in next) return { ok: false, detail: `relaunch: ${next.wait}`.slice(0, 200) };
      const r = remote(host, `${missionPathEnv}\ncd ${remoteHomePath(checkout)} && ${neverPaysWord(next.payer)}${next.account ? `ELANOUS_CODEX_ACCOUNT=${shellQuote(next.account)} ` : ''}${fleetVersionCommand(version)} mission relaunch ${missionId} --agent ${agent} --json`, pl.readTimeoutSec);
      try { const id = (JSON.parse(String(r.stdout).trim().split('\n').at(-1) ?? '{}') as { missionId?: string }).missionId; if (r.status === 0 && missionIdValid(id)) return { ok: true, id }; } catch { /* below */ }
      return { ok: false, detail: `relaunch: ${String(r.stderr || r.stdout || `exit ${r.status}`).trim().slice(-200)}` };
    },
    degrade: (host, provider, error) => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const live = require('../brain-door/live.js') as typeof import('../brain-door/live.js');
      live.liveBrainDoor().report({ host, candidate: { id: `mission:${provider}`, provider }, result: { ok: false, error }, consumer: 'mission-harvest' });
    },
    evidenceAdd: (version, cell, line) => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { appendEvidenceLine } = require('../../release-loop/checklist.js') as typeof import('../../release-loop/checklist.js');
      return appendEvidenceLine(version, cell, line, policy.notify.from);
    },
    findEvidence: g => {
      try {
        const res = spawnSync('git', ['-C', REPO, 'grep', '-l', '--fixed-strings', g.id, '--', 'src', 'docs', 'graphs', 'test'], { encoding: 'utf8', timeout: pl.readTimeoutSec * 1000 });
        const files = res.status === 0 ? String(res.stdout).trim().split('\n').filter(Boolean).slice(0, 8) : [];
        return files.length ? { files } : null;
      } catch { return null; }
    },
    // FLEET-SPOT-IDLE-LOST-BATCH: the graph runner's own run record (graph-runs/<graph>/<run>.json) — ended = done · failed
    runEnded: runId => SAFE.test(runId) && graphRunEnded(stateRoot, runId),
    // SPOT-WORK-CHECKPOINT-TO-HQ: HQ pulls a spot's checkpoint refs into its bare store and seeds a resume on the next host — both
    // with HQ's own ssh alias (no credential on any worker) · the going-away facts are guardian-spot-watch's (fleet-pool.yaml dir)
    ...(checkpoint ? {
      fetchCheckpoints: (host: string) => gateway(host) ? { ok: true, refs: [] } : liveFetchCheckpoints(host, fetchFrom(checkpoint)),
      seedResume: (host: string, ck: CheckpointRow) => gateway(host) ? { ok: false, detail: 'Relay owns checkpoint' } : liveSeedResume(host, ck, { policy: checkpoint, storeAbs: hostPathAbsolute(checkpoint.hq.store), remoteRepo: pl.remoteRepo }),
      drain: host => spotDrain(stateRoot, host),
      noticeLine: (host, answered) => {
        if (!SAFE.test(host) || gateway(host)) return Promise.resolve(null);
        const file = remoteHomePath(checkpoint.capsule.interruption.noticeFile.replace(homedir(), '~')), wait = policy.refill.probeTimeoutSec;
        const line = noticeLines.get(host) ?? new (require('./refill.js') as typeof import('./refill.js')).HostLine(host, { argv: sshArgvFor(pl.sshArgv, false), timeoutSec: 2 * wait, maxWaitSec: policy.refill.probeMaxWaitSec });
        noticeLines.set(host, line);
        return line.ask(`n=${wait}; while [ "$n" -gt 0 ] && [ ! -s ${file} ]; do sleep 1; n=$((n-1)); done; cat ${file} 2>/dev/null; echo`).then(said => {
          if (said !== null) answered?.();
          try {
            const n = JSON.parse(said ?? '') as Partial<SpotNotice>, gone = Date.parse(n.goneBy ?? '');
            return Date.now() - gone < checkpoint.capsule.interruption.staleMin * 60_000 ? { provider: n.provider, goneBy: n.goneBy!, noticeAt: Number.isFinite(Date.parse(n.noticeAt ?? '')) ? n.noticeAt! : new Date().toISOString() } : null;
          } catch { return null; }
        });
      },
      noteNotice: (host, n) => acceptSpotSignal(stateRoot, host, 'interrupt', n.goneBy, Date.parse(n.noticeAt), () => {}, () => {
        const { writeGoingAway } = require('../../res-graphs/spot-workers.js') as typeof import('../../res-graphs/spot-workers.js');
        const fp = parseYaml(readFileSync(join(REPO, 'graphs', 'policies', 'fleet-pool.yaml'), 'utf8')) as { preempt?: { going_away_dir?: string } };
        writeGoingAway(join(seatState, fp.preempt?.going_away_dir ?? ''), { schema: 1, host, reason: 'spot-preempt', source: 'server-watch', noticeAt: n.noticeAt, goneBy: n.goneBy, provider: n.provider ?? 'unknown', writer: 'guardian.spot-watch' });
      }),
      runningSpots: () => spotRows().filter(w => w.state === 'ready' && w.transport !== 'gateway').map(w => w.host),
      awsNotices: p => (require('./cloud-notices.js') as typeof import('./cloud-notices.js')).awsQueue(p),
      spotOf: id => spotRows().find(w => w.instanceId === id)?.host ?? null,
      noteAdvice: (host, at, forMin) => (require('../../worker/spot-park.js') as typeof import('../../worker/spot-park.js')).adviseLeaving(stateRoot, host, at, Date.now(), Date.now() + forMin * 60_000),
      handJobs: host => (require('../../worker/spot-park.js') as typeof import('../../worker/spot-park.js')).handDeskJobs(stateRoot, host, Date.now()),
      // every body at the same time: 30 seconds are all that GCP and Azure leave
      stopAndSave: async (host, missions) => {
        const each = missions.filter(x => SAFE.test(x.batch) && SAFE.test(x.goal)).map(x => `${missionStopScript(missionPath(x.batch), cancelScript(x.batch, x.missionId), x.goal, checkpoint)} >/dev/null 2>&1 &`);
        if (!SAFE.test(host) || gateway(host)) return null;
        if (each.length) await remoteAsync(host, `${missionPathEnv}\n${each.join('\n')}\nwait`, pl.readTimeoutSec);
        const got = await liveFetchCheckpointsAsync(host, fetchFrom(checkpoint));
        return got.ok ? { refs: got.refs } : null;
      },
      watchedSpot: host => spotRows().some(w => w.host === host),
      tellServer: async (host, notice) => {
        if (!SAFE.test(host) || gateway(host)) return false;
        const file = remoteHomePath(checkpoint.capsule.interruption.noticeFile.replace(homedir(), '~'));
        return (await remoteAsync(host, tellServerScript(file, notice), pl.readTimeoutSec)).status === 0;
      },
      quietBatch: host => SAFE.test(host) && !gateway(host) && remote(host, quietCheckouts(pl.remoteRepo), pl.readTimeoutSec).status === 0,
      // The copy of each minute (spot-move.ts `save`: nothing waits for it). A server that is taken back is copied by `stopAndSave` above, which waits in no
      // line; one that hears its notice while this copy waits is copied there too. So a waiting copy never delays a server that leaves.
      saveNow: async (host, missions) => {
        if (!SAFE.test(host) || gateway(host)) return null;
        const known = missions.filter(x => SAFE.test(x.batch) && SAFE.test(x.goal));
        const said = known.length ? (await remoteAsync(host, known.map(x => `(cd ${missionPath(x.batch)}/tree && ${missionParkScript(x.goal, checkpoint, false)})`).join('; '), checkpoint.hq.missionCopy.waitSec)).stdout : '';
        const got = await liveFetchCheckpointsInLine(host, fetchFrom(checkpoint), () => spotDrain(stateRoot, host) !== null);
        return got.ok ? { refs: got.refs, copies: parseCopyLines(String(said ?? '')) } : null;
      },
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      cleanersAt: (host, at) => cleanersAt(cleanerLedgers((require('../../res-graphs/burst.js') as typeof import('../../res-graphs/burst.js')).resRoot(seatState), stateRoot), host, at),
      borrow: (host, batchId) => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const sw = require('../../res-graphs/spot-workers.js') as typeof import('../../res-graphs/spot-workers.js');
        return sw.borrowSpot({ ...(spots ??= sw.liveDeps({ input: { vars: { seatState, stateRoot } } })), now: new Date() }, host, batchId);
      },
      poolSpots: () => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { poolSpots } = require('../../res-graphs/spot-warm-pool.js') as typeof import('../../res-graphs/spot-warm-pool.js');
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        return poolSpots({ root: (require('../../res-graphs/burst.js') as typeof import('../../res-graphs/burst.js')).resRoot(seatState) });
      },
      parkMission: (host, batch, goal, stopped) => {
        if (gateway(host) || ![host, batch, goal].every(x => SAFE.test(x))) return false;
        return remote(host, stopped ? missionStopScript(missionPath(batch), 'true', goal, checkpoint) : `cd ${missionPath(batch)}/tree && ${missionParkScript(goal, checkpoint, true)}`, pl.readTimeoutSec).status === 0;
      },
      saveMissions: (host, bodies) => {
        const known = bodies.filter(x => SAFE.test(x.batch) && SAFE.test(x.goal));
        if (gateway(host) || !SAFE.test(host) || !known.length) return null;
        const one = (x: { batch: string; goal: string }): string => `(cd ${missionPath(x.batch)}/tree && ${missionParkScript(x.goal, checkpoint, false)})`;
        const r = remote(host, known.map(one).join('; '), checkpoint.hq.missionCopy.waitSec);
        const said = String(r.stdout ?? '');
        const late = (r.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT';
        return r.error && !late ? null : { copies: parseCopyLines(said), left: parseLeftFiles(said), ...(late ? { late } : {}) };
      },
      goingAway: (host: string) => spotDrain(stateRoot, host)?.signal === 'interrupt' || goingAwayHosts().has(host.toLowerCase().split('.')[0]!),
    } : {}),
  };
  const deps: ConductorDeps = { now: new Date(), liveNow: () => new Date(), dir, seatState, runId: ctx.runId ?? `pid-${process.pid}`, policy, ports, launchInChild: true, ...(checkpoint ? { checkpoint } : {}), ...(goalSize ? { goalSize } : {}),
    ...(cellBusy ? { cellBusy } : {}), harvestRoute, ...(missionHarvest ? { missionHarvest } : {}) };
  const states = new Map<number, string | undefined>();
  return { ...deps, finishedPr: pr => { if (!states.has(pr)) states.set(pr, finishedPrState(deps, pr)); return states.get(pr); } };
}

/** The listener is a process of its own: the run that starts it has to end. */
function startListener(ctx: NodeContext): void {
  const own = join(liveDeps(ctx).dir, 'spot-move-context.json'); writeFileSync(own, JSON.stringify({ runId: ctx.runId, input: { vars: { stateRoot: ctx.input?.vars?.stateRoot, seatState: ctx.input?.vars?.seatState } } }));
  spawn(process.execPath, [import.meta.path, 'move', 'until-next'], { detached: true, stdio: 'ignore', env: { ...process.env, ELANOUS_GRAPH_CONTEXT: own } }).unref();
}

if (startedHere(import.meta)) void (async () => {
  try {
    const p = process.env.ELANOUS_GRAPH_CONTEXT;
    const ctx = p && existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) as NodeContext : {};
    const command = process.argv[2] ?? '';
    if (command === 'refill') console.log(JSON.stringify(await (await import('./refill.js')).refillLoop(() => liveDeps(ctx), liveDeps(ctx).policy.refill)));
    // `lend` is lend-main.ts: the desktop app shares this file, and what is named here goes into its build (desktop-carries-no-grid.test.ts).
    else if (command === 'launch-one') console.log(JSON.stringify(await runLaunchFile(liveDeps(ctx), process.argv[3] ?? '')));
    else if (command === 'ship-one') console.log(JSON.stringify(await sendShipHere(liveDeps(ctx), JSON.parse(readFileSync(0, 'utf8')) as ShipTicketJob)));
    else if (command === 'ship') console.log(JSON.stringify(await (await import('./ship-round.js')).shipLoop(() => liveDeps(ctx), liveDeps(ctx).policy.ship, (await import('./gate-look.js')).gateLooker(() => liveDeps(ctx)))));
    else if (command === 'move') {
      // SPOT-NOTICE-ALWAYS-HEARD: the listener until the next window is a process of its own, because this run has to end for that window to start
      const next = process.argv[3] === 'until-next' ? undefined : () => startListener(ctx);
      console.log(JSON.stringify(await (await import('./spot-move.js')).moveLoop(() => liveDeps(ctx), liveDeps(ctx).policy.move, next)));
    }
    else if (command === 'checkpoint') {
      const d = liveDeps(ctx), revived = (await import('./spot-move.js')).reviveListener(d, d.policy.move.silentSec, () => startListener(ctx));
      console.log(JSON.stringify({ ...await runConductorNode(command, d), ...(revived ? { revived } : {}) }));
    }
    else console.log(JSON.stringify(await runConductorNode(command, liveDeps(ctx))));
  } catch (error) {
    console.log(JSON.stringify({ outcome: 'error', error: error instanceof Error ? error.message : String(error) }));
    process.exitCode = 1;
  }
})();

/** DSP-KPI-PICKABLE-HONEST: merged PR numbers from cached files only — the land graph's cell links (cell-link-state.json done) ⊕ the
 *  judge butler's PR facts (merged) · either file unreadable = null (unread · ended goals keep their cells). */
export function liveMergedPrs(stateRoot: string): ReadonlySet<number> | null {
  try {
    const links = JSON.parse(readFileSync(join(stateRoot, 'land-graph', 'cell-link-state.json'), 'utf8')) as { done?: Record<string, unknown> };
    const facts = JSON.parse(readFileSync(join(stateRoot, 'loop-agents', 'judge-butler', 'pr-facts.json'), 'utf8')) as Record<string, { facts?: { pr?: number; merged?: boolean } }>;
    if (!links || typeof links.done !== 'object' || !facts || typeof facts !== 'object') return null;
    const out = new Set<number>(Object.keys(links.done ?? {}).map(Number).filter(Number.isSafeInteger));
    for (const r of Object.values(facts)) if (r?.facts?.merged === true && typeof r.facts.pr === 'number') out.add(r.facts.pr);
    return out;
  } catch { return null; }
}
