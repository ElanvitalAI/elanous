import { chooseVersion, installedVersions, recordVersionWork, trialFault, versionState, watchVersion, type InstalledVersions, type PlacementVersion, type VersionWatch } from '../../worker/fleet-placement-version.js';
import { workLimitsEnv } from '../../worker/work-limits.js';
import { scheduled, codeSubagentLoad, codeSubagentsOut, schedulerRank, schedulerCapacity, escalation, promotionOf, promotedText, contentFailure, schedulerKpi, type SchedulerInput, type PlacementReceipt, type SchedulerUsage } from './subagent-scheduler.js';
import { approvalWait } from '../../agent-mission/approval-wait.js';
import type { MissionBodyTry } from '../../agent-mission/mission-out.js';
import { leaseReply, leaseScript, oldBodyUnconfirmed, renewLeases } from './body-lease.js';
import { alreadyOnMain, evidenceClose, evidenceCloseInstruction, harvestOutcomes, noChange, updateShippedOutcome } from './harvest-outcomes.js';
import { bodiesOf, fleetInflight, liveFleetSlots, type FleetStageCap } from '../stage-slots/live.js';
import { costOrder } from "../flow-council/cost-order.js";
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
import { fleetBatchCap, fleetResourceRoom, gatePlacement, placementPolicy, unsettled, type PlacementBody, type PlacementRoom, type RunningBody, type Candidate as PlacementCandidate } from '../gate-desk/placement.js';
import { verdicts, type Park, type Verdict } from '../pr-aging/lead-verdict.js';
import { reportMission } from '../../land-graph/train/known-tests.js';
import { sceneAuthorId } from '../elan-organ/scene-author-id.js';
import { reviewReservations } from './review-share.js';
import { stageOrder } from './stage-share.js';
import { loadCapsuleStageCodes } from '../../worker/capsule-stage.js';
import { capsulePushSetup } from '../../worker/capsule-pre-push.js';
import { queueAgeMinutes } from '../stage-slots/index.js';
import { liveAuthorSlots, recordStageSignal, stageSignalsPath } from '../stage-slots/live.js';
import { spawn, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { appendFileSync, mkdtempSync, existsSync, linkSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { appendRunLedgerEntry, loadRunLedger, runLedgerDir } from '../../self-implement/run-ledger.js';
import { batchYield } from '../../self-implement/scaffold-pr-filter.js';
import { captureCurrentUniverse, loadRemoteUniversePolicy } from '../../worker/remote-universe.js';
import { gatewayInput, gatewayMission, stillAuthorized, type GatewayRepair } from './spot-repair.js';
import { gatewayHost, gitText, hqGateway } from '../compute-grant/spot-hq.js';
import { harvestGateway } from './spot-harvest.js';
import { bodyUniverse, fleetBatchScript, fleetVersionCommand } from './remote-fleet-batch.js';
import { BODY_ENVIRONMENT_GUARD, bodyGate, dispatchRefusal, environmentErrors } from './body-environment.js';
import { capsuleProvenance } from '../../worker/fleet-capsule-brain.js';
import { catalogCandidate, liveBrainDoor, loadBrainDoorPolicy, overPace, thisHost } from '../brain-door/index.js';
import { capsuleReady } from '../brain-door/capsule-ready.js';
import { keyReady, liveRelayBackends, missionAgentProbe, missionAgentVerdict, missionBrainFor, type MissionAsk, type MissionBodies, type MissionBrain } from './mission-brain.js';
import { brainKey, accountPinFor, ACP_HQ_RELAY, type BrainSpread, type CapsuleBrain, type CapsulePin } from './account-pin.js';
import { readBatchOutcome, readBatchScript } from './batch-read.js';
import type { PregateRow } from './pregate-ledger.js';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { opsNumber, withOpsValuesText } from '../ops-values/reader.js';
import { relayLaunchEnv } from '../../worker/subagent-relay-live.js';
import { wrapLaunchEnv } from '../../worker/body-wrap.js';
import { noticeNarrowingExpiries } from '../ops-values/expiry-notice.js';
import { dispatchPath, executionYield, preferredExecution, type ExecutionBatch, type ExecutionPath, type HostClass } from './execution-yield.js';
import { hostCostClass } from '../resource-facts/cost-class.js';
import { subagentPadRefusal } from './subagent-pad.js';
import { bodyOpen, missionPad } from './mission-pad.js';
import { missionPathEnv } from './mission-path.js';
import { relayLeaseLive, relayPreparationFor, type MissionDoor, type MissionDoorDecision, type MissionLaunch, type RelayLeaseRow, type RelayPreparation } from './mission-door.js';
import { fleetBoards } from './release-line.js';
import { classifyPregateRed, readPregateRed } from './pregate-red.js';
import { readTar } from '../../land-graph/autofix.js';
import { findSameHeadPregateReceipt, pregateLaneDir } from '../receipt/index.js';
import { workerMarket } from '../resource-facts/spot-fact.js';
import { repairStage } from './repair-stage.js';
import { goalFactReader, liveGoalFactPorts, type GoalFactPorts } from './goal-facts.js';
import { predecessorFiles, predecessorText, type PredecessorFiles } from './predecessor-files.js';
import { proofRequestPath, waitingCells, repairDepth, repairKey, type SpotProofRequest } from './spot-proof.js';
import { loadRepairCellPolicy, repairCellContract } from '../../land-graph/repair-cell.js';
import type { ChecklistAddInput } from '../../release-loop/checklist.js';
import { compareVersions } from '../../directives/version-at.js';
import { graphRunPath } from '../../graph-runner/runner/state-store.js';
import { spotDrain, spotSafety } from '../../worker/spot-park.js';
import { checkpointPass, checkpointRow, emptyCheckpointState, keepsCheckpoint, liveFetchCheckpoints, liveSeedResume, pruneCheckpoints, resumeFor, resumeGoalText, type CheckpointRow, type CheckpointState, type PulledRef } from './spot-checkpoint-hq.js';
import { loadSpotCheckpointPolicy, spotCheckpointPolicyPath, type SpotCheckpointPolicy } from '../../worker/spot-checkpoint.js';
import { hostPathAbsolute } from '../../worker/host-layout.js';
import { contractDocumentBlock, contractFromDocument, type GoalContract } from '../goal-contract/index.js';
import { coreContract, liveCellAdd, loadGoalSizePolicy, planCoreEdgeSplit, type CoreEdgeSplitPolicy, type EdgeCell } from './core-edge-split.js';
import { supervise, type FleetDoors } from './fleet-lead.js';
import { spawnElanousSync } from '../../instance/spawn-elanous.js';
import { waitedLong, wavePaused } from '../director-catch/axes.js';
import { endedGatewayJobs, endedScript, noticeEndedBodies, type PlacedBody } from './body-ended.js';
import { launchCanary, launchIfOpen } from '../../worker/fleet-canary-ledger.js';
import { canaryPolicy } from '../pr-steward/fleet-canary.js';
import { liveClaimFreezePolicy } from '../work-pull/claim-freeze-live.js';
import { liveRepairRowFor, retireContractlessRepairRows } from './external-goal.js';
import { droppedHeadOf, queueDropFile, queueDropReader } from '../../land-graph/train/queue-drop.js';
import { appendHarvestRow, claimHarvest, harvestPaths, parseHarvestRoutePolicy, readEnvelope, writeEnvelope, type HarvestPaths, type HarvestRoutePolicy } from '../fleet-harvest-route/index.js';
import { dispatchOverlap } from '../feature-overlap/inventory.js';
import { fileBlocker } from '../../worker/fleet-file-lanes.js';
import { parseMissionResult, type MissionResult, claimHolds, fillHarvest, harvestVerdict, landedPrOf, lanePriority, loadMissionHarvestPolicy, missionInMainOf, missionTriesOf, openPrNumberOf, pendingLaneWrites, readMissionInbox, relaunchVerdict, type MissionHarvestPolicy, type MissionInMain, type MissionTry } from './mission-harvest.js';
import { pushProposal } from './proposal-push.js';
import { sweepProposals, type ProposalSweepPorts, type ProposalSweep, hqLaneHead, prePushHook, proposalComment, proposalGoalText, repairPushRight, type PushRight, type RepairPrFacts } from './foreign-pr.js';
import { cellBusyWhy, claimsFromHistory, evidencePrNumbers, holdingPr, loadCellBusyPolicy, openPrCellMap, type CellBusyFacts, type CellBusyPolicy, type CellLease, type ClaimHistoryRow, type OpenPrLike } from '../cell-busy/index.js';
import { liveCellLeases } from '../cell-busy/leases-live.js';
import { builtScenes, mainSceneIds } from '../cell-busy/main-scenes.js';
import { liftRosterRank, openPredecessors } from '../work-pull/roster-lift.js';
import { carriedSplit, registerSplit } from './split-harvest.js';
import { namedPrereqs, settlePrereq, type GoalPrereq } from './goal-prereq.js';
import { batchSlots, loadFleetBatchPolicy, type BatchHost } from '../../worker/fleet-batch.js';
import { enableWorktreeConfigShellLines } from '../../git-fs/worktree-config-shell.js';
import {
  admitBoardCells, boardCandidateEligible, causeFirst, boardCellWhy, ineligibleWhy, rosterRowCmp, CONTRACTLESS_CELL_REASON, NEEDS_CONTRACT_REASON, briefOf, capacityAskOf, featureWant, isRepairKind, kindOf, worldOf, mergeCapacityAsk, mixBatch, roomWhy, childResultOf, graphOpenedPrOf, conflictMarkerFiles, fleetCheckoutScript, fleetMissionCheckoutScript, goalsWanted, mergeBoards, shellQuote, classifyEnvelope, infraFailureOf, repairPrOf, remoteHomePath, salvageRepairOf, fleetYield, fleetAbortRows, evidenceDone, nextPregateHost, pregateRoom, pregateFactsFromResource, parseBatchOut, parseFleetConductorPolicyText, pickCandidates, sshArgvFor,
  pregateVerdict, routeCandidate, shipBranchOf, refusedShipment, cellContractOf, shipGoalText, verifyGoal, writeGoal, type BatchEnvelopeLite, type BoardItem, type Candidate, type ChildResult, type FleetConductorPolicy, type Route, goalTextContract, inheritedContract
} from './index.js';

import { antigen, handoff, replacementGuard, stoppedDuring, type Replacement } from './dead-host.js';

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
  /** HARNESS-ASK-FLEET: an individually submitted `harness ask` goal keeps its caller's base · seat · correlation · run id */
  readonly base?: string; readonly seat?: string; readonly correlation?: string; readonly askRunId?: string;
  /** the open PR this goal repairs on its own branch (`eln fleet batch` goals file `pr`) */
  readonly pr?: number; readonly gatewayRepair?: GatewayRepair;
  /** the brain door's order for this host — the worker's supply ladder walks it instead of drawing its own */
  readonly brains?: readonly string[] }
/** One board read: the cells, or why they could not be read. */
export type BoardRead = BoardItem[] | { readonly error: string };
const boardError = (r: BoardRead): string | null => (Array.isArray(r) ? null : r.error);
type MissionRead =
  | { status: 'running'; id?: string; lastReplyAt?: string }
  | { status: 'done' | 'failed'; id?: string; summary: string; /** the provider it ended on (`eln mission status` agent) */ agent?: string;
      /** MISSION-AUTO-HARVEST C2: the worker's body tries (structural · shape-checked) */ tried?: readonly MissionTry[] }
  | { unreachable: string };

export interface ConductorPorts extends ProposalSweepPorts {
  /** What the host has installed · null = could not be read (the batch then runs the host's current version, unpinned). */
  installedVersions?(host: string, good: readonly string[], blocked: readonly string[], since: string): InstalledVersions | null;
  /** LAND-REPAIR-CONFLICT-HANDOFF: files of a delivered repair head that still carry conflict markers · null = unknown. */
  conflictMarkers?(pr: number, head: string): string[] | null;
  schedulerUsage?(batch: string, goal: string): SchedulerUsage | null;
  openRepairs?(): Repair[];
  mergedOnMain?(pr: number): boolean;
  /** Files a landed PR changed · null = not landed or unreadable. */
  mergedFiles?(pr: number): string[] | null;
  /** FLEET-GOAL-CARRIES-CELL: the failure inbox and the cell body a goal takes to its host. */
  failureFacts?: GoalFactPorts['failureFacts'];
  cellBodies?: GoalFactPorts['cellBodies'];
  customerNames?: GoalFactPorts['customerNames'];
  fleetLead?: FleetDoors;
  authorCap?(now: number): number | null;
  implementationCap?(now: number, ledger: Pick<Ledger, 'batches'>): number | FleetStageCap;
  authorSignal?(row: Record<string, unknown>): boolean;
  resourceRoom?(host: string, inflight: number, body?: PlacementBody, bodies?: readonly RunningBody[]): PlacementRoom;
  missionAvailable?(host: string): MissionDoorDecision;
  /** Can any fleet body start on this host now (capsule or mission bundle measured)? */
  bodyDoor?(host: string): boolean;
  prepareRelayMission?(host: string): RelayPreparation;
  /** FLEET-MISSION-BRAIN-BY-PACE: the brain door's answer for one mission · absent = a world without the door */
  missionBrain?(ask: MissionAsk, relay: MissionBodies['relay']): MissionBrain | { readonly wait: string };
  /** the HQ relay door of a host whose native door is open */
  relayDoor?(host: string): MissionDoorDecision;
  launchMission?(host: string, batchId: string, goal: string, launch: MissionLaunch, repairPr: number | null, guard?: PushGuard | null, resume?: string, scoped?: BatchGoalRow, version?: PlacementVersion): { ok: true; id?: string } | { ok: false; detail: string; notStarted?: true };
  readMission?(host: string, batchId: string, missionId?: string): MissionRead;
  /** the ids of the listed batches that ended on that host · null = no answer */
  endedBodies?(host: string, rows: readonly PlacedBody[]): string | null;
  cancelMission?(host: string, batchId: string, missionId?: string): boolean;
  /** the boards to read: the working board, then the next `board.lookahead` scheduled boards (release line order) */
  boards(lookahead: number): string[] | { readonly error: string };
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
  roster?(): readonly string[] | undefined;
  /** ROSTER-SUPPLY-FOLLOW-RANK: cell statuses on every version board (a predecessor green on an older board) · absent = only the
   *  boards this tick reads */
  crossStatus?(): ReadonlyMap<string, string> | undefined;
  boardSet(cell: string, version: string, done: string): boolean;
  /** FLEET-GOAL-PREREQ-GATE: the cell's whole predecessor list (empty = none) */
  boardPredecessors?(cell: string, version: string, predecessors: readonly string[]): boolean;
  /** one brain turn through the authoring door · null = no answer (the template brief is used) */
  brain(prompt: string): Promise<string | null>;
  /** eligible hosts for a resource-facts route purpose, in route order */
  hosts(purpose: string, placement?: { candidates: PlacementCandidate[]; key: string; body?: PlacementBody }): string[];
  proofAllowed?(host: string): boolean;
  /** CONDUCTOR-ROOM-FROM-SLOTS: the host facts `batchSlots` reads (cpus · load · RAM) · null = unmeasured (placement.batch_goals_unmeasured) */
  batchHost?(host: string): BatchHost | null;
  testReservedSlots?(host: string): number;
  pregateFacts?(host: string): import('./index.js').PregateHostFacts | null;
  /** the account the llm-accounts route picks for a placement on this host · null = no pin (with why) · `env` = the brain env to
   *  launch with instead of the account pin (SPOT-IMPLEMENT-ROLE: a preemptible host runs the `placement.account.preemptible`
   *  provider — never a copied codex login) */
  accountPin(host: string, spread?: BrainSpread): CapsulePin;
  /** FLEET-CAPSULE-MIX: a capsule's result on its brain → the host's brain door (a host without the key is held there after
   *  its first auth failure · a success clears it) · absent = not reported. */
  brainReport?(host: string, brain: CapsuleBrain, result: { readonly ok: true } | { readonly ok: false; readonly error: string }): void;
  /** BRAIN-BY-NEEDS: did the brain get its goal done? Its measured success rate (no hold, no sign-in) · absent = not measured. */
  brainWorked?(host: string, brain: CapsuleBrain, result: { readonly ok: true } | { readonly ok: false; readonly error: string }): void;
  /** THE placement port — today `eln fleet batch` on the host (its fleet checkout made first when missing); the fleet pool later */
  gateway?(host: string): boolean;
  launch(host: string, batchId: string, goals: readonly BatchGoalRow[], env: Readonly<Record<string, string>>, kind?: 'child-harness' | 'subagent', version?: PlacementVersion): { ok: boolean; detail: string; notStarted?: true };
  /** the batch result text · null = not finished yet (or unreachable this tick) · `{ died }` = no batch process and no result,
   *  only an error (e.g. «setsid: command not found» on macOS 12-04) — nothing ran */
  /** batch.out text · null = still running · `died` = no batch process and no output (FLEET-BATCH-LIVENESS: an empty batch.err no
   *  longer reads as running) · `unreachable` = the host did not answer (ssh failed) */
  /** BODY-LEASE: rewrites the mark of these batches on `host` · batch id → its build obeys it · null = the host was not reached */
  renewLeases?(host: string, batchIds: readonly string[], text: string): Map<string, boolean> | null;
  readBatch(host: string, batchId: string, gateway?: boolean): string | null | { readonly died: string } | { readonly unreachable: string };
  pregateStart(pr: number, host: string): { ok: boolean; detail: string };
  /** a finished pregate's exit code ⊕ last output line · null = still running */
  pregatePoll(pr: number): { rc: number; lastLine: string } | null;
  pregateRedEvidence?(pr: number, host: string, path: string, timeoutMs?: number): { receipt: string; focused: string } | null;
  addPregateRepair?(version: string, cell: ChecklistAddInput, checkBudget: () => void): string | void;
  prReady(pr: number): boolean;
  /** TRAIN-HONOR-LAND-HOLD: the hold that keeps this PR a draft (land hold on file · held label / title marker) · null = none ·
   *  absent = no hold source (tests) */
  held?(pr: number, view: { title?: string; labels?: readonly string[] }): string | null;
  /** one mail (deduped by key) · true = posted */
  mail(key: string, from: string, to: string, body: string): boolean;
  market?(host: string): ReturnType<typeof workerMarket> | undefined;
  /** SPOT-SHIP-VIA-HQ: the resource fact `preemptible` of a host (the guardian's spot row) · absent = no preemptible host here */
  preemptible?(host: string): boolean;
  /** BODY-LEASE: the cloud says this host's machine ended after `since` */
  machineEnded?(host: string, since: string): boolean;
  /** CAPSULE-REMOTE-TYPECHECK: the readiness probe's last answer on «can this host run a type check» · undefined = never measured */
  typecheckSlot?(host: string): boolean | undefined;
  /** The readiness probe's last answer on «is this host logged in to GitHub» · undefined = never measured */
  githubLogin?(host: string): boolean | undefined;
  /** SPOT-SHIP-VIA-HQ: fetch `branch` from the host's fleet checkout into HQ, push it (never forced) and open its draft PR (or find the
   *  open one) with HQ's own git remote and gh · absent = this world cannot ship (the goal is carded) */
  shipToHq?(input: { readonly host: string; readonly branch: string; readonly goalId: string; readonly title: string; readonly body: string;
    /** MISSION-AUTO-HARVEST: fetch from this checkout on the host (a supervisor mission's worktree) · `draft` false = a ready PR */
    readonly expectedHead?: string; readonly repair?: GatewayRepair & { stillOpen(): boolean };
    readonly gatewayBatch?: string; readonly repo?: string; readonly draft?: boolean; readonly repairKey?: string }):
    { readonly ok: true; readonly pr: number; readonly head: string; readonly created?: boolean } | { readonly ok: false; readonly detail: string };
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
  parkMission?(host: string, batch: string, goal: string): boolean;
  abortPregate?(pr: number): void;
  /** FLEET-GOAL-SPLIT-CORE-EDGE: the cell door for one edge cell of a big goal · added · already on the board · refused (false) ·
   *  absent = no edge cells in this world (the edges stay in the core goal) */
  cellAdd?(cell: EdgeCell): 'added' | 'exists' | false;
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
export interface ConductorDeps {
  readonly seatState?: string;
  readonly verifyReplay?: (sha: string) => boolean;
  readonly now: Date;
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
  /** SPOT-WORK-CHECKPOINT-TO-HQ: graphs/policies/spot-checkpoint.yaml · absent = no checkpoint pull and no resume */
  readonly checkpoint?: SpotCheckpointPolicy;
  /** FLEET-GOAL-SPLIT-CORE-EDGE: graphs/policies/goal-size.yaml core_edge_split · absent = goals are written whole */
  readonly goalSize?: CoreEdgeSplitPolicy;
  /** FLEET-SKIP-CLAIMED-CELLS: graphs/policies/cell-busy.yaml · absent = no claim / open-PR check (older sims) */
  readonly cellBusy?: CellBusyPolicy;
  /** MISSION-AUTO-HARVEST: graphs/policies/mission-harvest.yaml · absent = no supervisor missions are adopted in this world */
  readonly missionHarvest?: MissionHarvestPolicy;
  /** SUBAGENT-CODE-COUNT-CAP: code subagents that may still start in this tick · absent = no cap */
  readonly codeSubagentRoom?: () => number;
}

// ── ledger ──────────────────────────────────────────────────────────────────────────────────────────────────────────
export type GoalStatus = 'routed' | 'written' | 'verified' | 'placed' | 'autopsy' | 'ship' | 'card' | 'carded' | 'done' | 'failed';
/** SPOT-SHIP-VIA-HQ: the branch a preemptible capsule left on its host, and what HQ made of it */
export interface ShipRow { host: string; branch: string; tries: number; pr?: number; head?: string; why?: string; at?: string;
  /** MISSION-AUTO-HARVEST: the supervisor mission's checkout (fetched from) · its seat · the open PR it is stacked on (→ a draft) ·
   *  MISSION-HARVEST-LANDED-BY-COMMIT: its goal when not the cell · the commit it ended on · its batch (the stranded report names them) */
  repo?: string; mission?: { seat: string; stackedOn?: number; goal?: string; head?: string; batch?: string; summaryFirstLine?: string; summaryNotices?: string[] } }
export interface GoalRow extends SchedulerInput {
  replacement?: Replacement;
  missionAgent?: string;
  /** FLEET-MISSION-BRAIN-BY-PACE: why the last place tick left this goal without a mission brain (cleared when it is placed) */
  brainWait?: { at: string; host: string; why: string };
  triage?: Park[];
  verdicts?: Verdict[];
  mainRedLaunchedAt?: string;
  greenReceipt?: string; inboxLaunchedAt?: string;
  repairKey?: string;
  stage?: string; reason?: string; owner?: string;
  external?: true;
  split?: Candidate['split'];
  id: string; version: string; kind: string; world: string; priority: string; title: string; done: string;
  route: Route; why: string; status: GoalStatus; attempts: number; at: string;
  progressAt?: string;
  /** ROSTER-SUPPLY-FOLLOW-RANK: the roster place the candidate carried (write ⊕ place order) */
  rosterRank?: number;
  goal?: string; brain?: 'llm' | 'template'; batch?: string; host?: string; triedHosts: string[];
  askRunId?: string; askHost?: string; base?: string; seat?: string; correlation?: string; repairHead?: string;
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
  /** SPOT-WORK-CHECKPOINT-TO-HQ: the checkpoint this goal's last placement resumed from (host lost mid-work) */
  resumedFrom?: { branch?: string; host: string; head: string; ref: string; at: string };
  /** FLEET-INFRA-FAILURE-NO-ATTEMPT: re-places after a host fault (never counted in `attempts`) · the revive's undo note */
  /** FLEET-DECOMPOSE-FLEET-FAILURES: the one extra placement a spent goal got to be split by the host's goal-decompose graph */
  splitTried?: string;
  infraRequeues?: number; revived?: { at: string; attempts: number; cls: string | null; host: string | null };
  revivedHistory?: Array<{ at: string; attempts: number; cls: string | null; host: string | null; by?: string }>;
  failureHistory?: string[] | null; failureHistoryComplete?: boolean;
  /** FLEET-CONDUCTOR-PIN-AND-MISSION-RESULT: the goal's pinned target files (DSP supply-refill writes them) — carried into the
   *  batch goals row so `eln fleet batch` sees the pin (lanes · «launched as is (listed files)» · test-file lint) */
  files?: string[];
  /** FLEET-CONDUCTOR-SPOT-GOAL-CONTRACT: the cell's goal-contract@1 (read from the board) — the write node embeds it as ## CONTRACT */
  contract?: GoalContract;
  /** REAUTHOR-INHERITS-GOAL-CONTRACT: re-authorings this row had in total (recard · rewrite_on_retry) — never reset (revive · new head) */
  reauthors?: number;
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
  return { contract: fromGoal ? 'goal' : g.contract ? 'board' : null };
}
export function batchGoalFromRow(g: GoalRow, text: string, pr: number | null): BatchGoalRow {
  const files = Array.isArray(g.files) ? g.files.filter((f): f is string => typeof f === 'string' && f.trim() !== '') : [];
  return { id: g.id, goal: text + evidenceCloseInstruction(g), files, isolationTags: g.isolationTags, isolationLevel: g.isolationLevel, verb: g.verb, expectedMinutes: g.expectedMinutes, ...(g.split ? { parent: g.split.parent } : {}), ...(g.askRunId ? {} : { cellId: g.id }),
    ...(g.base !== undefined ? { base: g.base } : {}), ...(g.seat !== undefined ? { seat: g.seat } : {}),
    ...(g.correlation !== undefined ? { correlation: g.correlation } : {}), ...(g.askRunId ? { askRunId: g.askRunId } : {}), ...(pr ? { pr } : {}) };
}
export type BatchState = 'placed' | 'refused' | 'harvested' | 'unreadable' | 'lost';
export interface BatchRow extends ExecutionBatch {
  /** The installation this batch runs on, and whether a goal of it was finished there (fleet-placement-version.ts). */
  version?: PlacementVersion; versionTrial?: true; versionWorked?: true; versionFault?: string | null; /** the subscription a trial thought with, as the brain draw names it */ versionBrain?: string;
  scheduler?: Record<string, PlacementReceipt>; resourceBody?: PlacementBody; gatewayRepair?: GatewayRepair; gateway?: true; market?: ReturnType<typeof workerMarket>; proofRequest?: string; id: string; host: string; goals: string[]; at: string; state: BatchState; account: string | null; ship?: boolean; brain?: CapsuleBrain;
  /** FLEET-MISSION-BRAIN-BY-PACE: why `brain` pays for this mission · its measured pace at launch (null = not measured) */
  brainWhy?: string; brainPace?: number | null;
  /** the mission agent that really did the work (`eln mission status` agent — the worker may have moved on from `brain`) */
  brainRan?: string;
  /** FLEET-BATCH-LIVENESS: consecutive harvest ticks the host did not answer (reset by any answer) */
  silentTicks?: number;
  /** HQ could not read the PR of this finished batch: since when, how often, and the last reason */
  unread?: { since: string; times: number; why: string };
  /** BODY-LEASE: HQ's last renewal that reached the host · obeys = the body's build stops without it */
  lease?: { at: string; obeys: boolean };
  replacementAttempted?: boolean;
  immuneSignal?: string;
  /** SPOT-WORK-CHECKPOINT-TO-HQ: when the batch was called lost (the checkpoint pull keeps trying its host a little longer) */
  lostAt?: string;
  missionDoor?: Exclude<MissionDoor, 'none'>;
  /** null = awaiting status; absent = a batch written before launch verification. */
  missionVerifiedAt?: string | null;
  missionId?: string; lastReplyAt?: string; repairHeads?: Record<string, string>;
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
  proposalPr?: number; commented?: boolean }
/** The guard a proposal mission runs under: a pre-push hook that refuses `branch`. */
export interface PushGuard { readonly pr: number; readonly branch: string; readonly owner: string; readonly proposal: string;
  /** the head the push right was judged on — the mission refuses to start on any other (the owner pushed meanwhile) */
  readonly head: string }
/** FLEET-INFRA-FAILURE-NO-ATTEMPT: a host out of placement until `until` (a host fault seen on it · infra_failure.host_cooldown_min). */
export interface HostHold { until: string; why: string; at: string }
export interface Ledger { /** new versions that have not finished work yet (fleet-placement-version.ts) */ versionWatch?: VersionWatch; /** FLEET-GOAL-PREREQ-GATE: goal → the earlier cells its brain found missing */ prereqs?: Record<string, GoalPrereq>; /** cells asked for registration (once each) */ prereqAsked?: Record<string, string>; rosterRevives?: Record<string, { n: number; at?: string; seenStuck?: string }>; proposalSweep?: ProposalSweep; goals: Record<string, GoalRow>; batches: Record<string, BatchRow>; pregates: Record<string, PregateRow>; pregateNextPoll?: number; hostHolds?: Record<string, HostHold>; hostHoldCounts?: Record<string, number>; missionDoors?: { run: string; hosts: Record<string, MissionDoorDecision> };
  /** MISSION-AUTO-HARVEST: the inbox bytes already adopted */
  missionInbox?: number }
type Out = Record<string, unknown> & { outcome: string };

function readJson<T>(p: string, fb: T): T { if (!existsSync(p)) return fb; try { return JSON.parse(readFileSync(p, 'utf8')) as T; } catch { return fb; } }
function writeJson(p: string, v: unknown): void { mkdirSync(dirname(p), { recursive: true }); const t = `${p}.${process.pid}.tmp`; writeFileSync(t, `${JSON.stringify(v, null, 1)}\n`); renameSync(t, p); }
export const ledgerPath = (d: Pick<ConductorDeps, 'dir'>): string => join(d.dir, 'ledger.json');
export function readLedger(d: Pick<ConductorDeps, 'dir'>): Ledger {
  const l = readJson<Partial<Ledger>>(ledgerPath(d), {});
  return { ...(l.versionWatch ? { versionWatch: l.versionWatch } : {}), ...(l.prereqs ? { prereqs: l.prereqs } : {}), ...(l.prereqAsked ? { prereqAsked: l.prereqAsked } : {}), ...(l.rosterRevives ? { rosterRevives: l.rosterRevives } : {}), ...(l.proposalSweep ? { proposalSweep: l.proposalSweep } : {}), goals: l.goals ?? {}, batches: l.batches ?? {}, pregates: l.pregates ?? {}, pregateNextPoll: l.pregateNextPoll, hostHolds: l.hostHolds ?? {}, hostHoldCounts: l.hostHoldCounts ?? {}, missionDoors: l.missionDoors, ...(l.missionInbox !== undefined ? { missionInbox: l.missionInbox } : {}) };
}
const saveLedger = (d: ConductorDeps, l: Ledger): void => writeJson(ledgerPath(d), l);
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
function event(d: ConductorDeps, row: Record<string, unknown>): void {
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
  return out;
}
/** A goal that died of its host: no attempt spent · the host held · placed again (another host first) — or, past
 *  infra_failure.requeue_max such re-places, one card. Returns the goal's new status. */
function infraRequeue(d: ConductorDeps, l: Ledger, g: GoalRow, host: string | null, pattern: string, hold = true): GoalStatus {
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
  const read = (): Ledger => readJson<Ledger>(ledgerPath(d), { goals: {}, batches: {}, pregates: {} });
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
    const previousLedger = structuredClone(ledger);
    const kept = dropGoalText(d, g, true);
    if (!kept) throw new Error(`${id} exhausted its reauthoring budget`);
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
    g.attempts = 0;
    g.infraRequeues = 0;
    g.status = 'routed';
    g.why = `revived by ${by}`;
    g.at = d.now.toISOString();
    g.triedHosts = [];
    delete g.batch;
    delete g.host;
    delete g.cls;
    delete g.summary;
    delete g.ship;
    delete g.resumedFrom;
    g.repairHead = head;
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
const lockPath = (d: Pick<ConductorDeps, 'dir'>): string => join(d.dir, 'conductor.lock');
function tryCreateLock(lock: string, payload: string): boolean {
  const tmp = `${lock}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  writeFileSync(tmp, payload);
  try {
    linkSync(tmp, lock);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'EEXIST') return false;
    throw err;
  } finally {
    rmSync(tmp, { force: true });
  }
}
/** Drop the lock only when this run holds it. */
export function releaseLock(d: Pick<ConductorDeps, 'dir' | 'runId'>): void {
  const held = readJson<{ run?: string } | null>(lockPath(d), null);
  if (held?.run === d.runId) rmSync(lockPath(d), { force: true });
}
// A supply change must not race a pass that has already selected a mission host.
// Never take over a running conductor or rewrite its ledger.
export function withIdleConductor(dir: string, runId: string, now: Date, apply: () => boolean): boolean {
  if (!tryCreateLock(lockPath({ dir }), JSON.stringify({ run: runId, at: now.toISOString() }))) return false;
  try { return apply(); } finally { releaseLock({ dir, runId }); }
}
/** One conductor at a time: the lock names its graph run; another run's lock younger than lock.stale_min = busy. */
export function takeLock(d: ConductorDeps): { ok: true } | { ok: false; holder: string; ageMin: number } {
  mkdirSync(d.dir, { recursive: true });
  const lock = lockPath(d);
  const payload = `${JSON.stringify({ run: d.runId, at: d.now.toISOString() }, null, 1)}\n`;
  if (tryCreateLock(lock, payload)) return { ok: true };
  if (!existsSync(lock) && tryCreateLock(lock, payload)) return { ok: true };
  const held = readJson<{ run?: string; at?: string } | null>(lock, null);
  if (held?.run === d.runId) {
    writeJson(lock, { run: d.runId, at: d.now.toISOString() });
    return { ok: true };
  }
  if (held && held.run) {
    const age = minutesSince(d.now, held.at);
    let ended = false;
    try { ended = d.ports.runEnded?.(held.run) === true; } catch { ended = false; }
    if (age < d.policy.lock.staleMin && !ended) return { ok: false, holder: held.run, ageMin: Math.round(age) };
    const takeover = `${lock}.takeover`;
    if (!tryCreateLock(takeover, payload)) return { ok: false, holder: held.run, ageMin: Math.round(age) };
    try {
      const current = readJson<{ run?: string; at?: string } | null>(lock, null);
      if (!current || !current.run) {
        if (tryCreateLock(lock, payload)) return { ok: true };
        const raced = readJson<{ run?: string; at?: string } | null>(lock, null);
        return { ok: false, holder: raced?.run ?? 'unknown', ageMin: raced?.at ? Math.round(minutesSince(d.now, raced.at)) : 0 };
      }
      if (current.run !== held.run || current.at !== held.at) {
        return { ok: false, holder: current.run, ageMin: Math.round(minutesSince(d.now, current.at)) };
      }
      event(d, { kind: 'lock-takeover', from: held.run, ageMin: Math.round(age), ...(ended ? { ended: true } : {}) });
      writeJson(lock, { run: d.runId, at: d.now.toISOString() });
      return { ok: true };
    } finally {
      rmSync(takeover, { force: true });
    }
  }
  return { ok: false, holder: 'unknown', ageMin: 0 };
}

/** Guardian capacity may include total RAM; retain the uncertainty when only available RAM is known. */
export function batchHostFromFact(f: { host: string; spotProfile?: { ramGiB?: number }; ncpu?: number | null; load1?: number | null; loadAt?: string | null; memAvailGb?: number | null; guardian?: Readonly<Record<string, unknown>> } | undefined): BatchHost | null {
  if (!f || typeof f.ncpu !== 'number' || !Number.isFinite(f.ncpu) || f.ncpu <= 0 || typeof f.load1 !== 'number' || !Number.isFinite(f.load1) || f.load1 < 0 || typeof f.memAvailGb !== 'number' || !Number.isFinite(f.memAvailGb) || f.memAvailGb < 0) return null;
  const capacity = f.guardian?.capacity;
  const total = f.spotProfile?.ramGiB ?? (capacity && typeof capacity === 'object' ? (capacity as Record<string, unknown>).memGb : null);
  const totalRamMb = typeof total === 'number' && Number.isFinite(total) && total > 0 ? total * 1024 : null;
  return { hostname: f.host, cpus: f.ncpu, load1: f.load1, freeRamMb: f.memAvailGb * 1024, totalRamMb, ...(f.loadAt ? { measuredAt: f.loadAt } : {}) };
}

function admissionBody(d: ConductorDeps, host: string): PlacementBody {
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
export const takesSlot = (b: Pick<BatchRow, 'adopted' | 'unread'>): boolean => !b.adopted?.endedAt && !b.unread;

// Keep placement and the read node's busy list on the same definition of occupancy.
const occupiesBatchSlot = (b: BatchRow): boolean => b.state === 'placed' && takesSlot(b);
/** What runs on a host, for admission to charge. */
const runningBodies = (l: Pick<Ledger, 'batches'>, host: string): RunningBody[] => Object.values(l.batches)
  .filter(b => b.host === host && occupiesBatchSlot(b)).flatMap(bodiesOf);

/** FLEET-HOST-MULTI-BATCH (OP 12-11: one placed batch made a 32-core host «busy» — 1 goal per 20 min with 11 slots free): how many
 *  batches this host runs at once — the fleet-goal profile's CPU baseline, or on a spot the larger RAM room
 *  (SPOT-HAND-FLEET-BODY), bounded by batches_max · an unmeasured host keeps the old one batch · `left` = cap − batches placed there now. */
export function hostBatchRoom(d: ConductorDeps, l: Pick<Ledger, 'batches'>, host: string, body?: PlacementBody): { cap: number; placed: number; left: number; why?: string; detail?: string; all?: readonly string[] } {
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
/** The room of a light capsule (subagent) on this host · null = the body has no measured size there. */
export function lightBatchRoom(d: ConductorDeps, l: Pick<Ledger, 'batches'>, host: string, placed: number): PlacementRoom | null {
  return !d.ports.gateway?.(host) && d.ports.batchHost?.(host) ? d.ports.resourceRoom?.(host, placed, 'subagent', runningBodies(l, host)) ?? null : null;
}
// A route query lists workers for harvest. A placement query admits and ranks only the offered workers.
// Admission is always told which bodies run: from a bare count it charges every one of them again.
function fleetOrder(d: ConductorDeps, l: Pick<Ledger, 'batches'>, offers: PlacementCandidate[], body?: PlacementBody): string[] {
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
  const hosts = d.ports.hosts(d.policy.placement.purpose);
  return hosts.some(h => d.ports.market ? d.ports.market(h) === 'spot' : d.ports.preemptible?.(h)) ? null : req;
}

export async function nodeRead(d: ConductorDeps): Promise<Out> {
  const lock = takeLock(d);
  if (!lock.ok) return { outcome: 'busy', holder: lock.holder, ageMin: lock.ageMin };
  // SUPPLY-KPI-PICKABLE-PER-IDLE r1b m1: the ledger's state BEFORE this node may rewrite it (readLedger falls back to {} silently)
  const ledgerState = ledgerReadState(d);
  const l = readLedger(d);
  const freeze = liveClaimFreezePolicy(dirname(dirname(d.dir)));
  const claimFreeze = freeze === null ? 'claim freeze: board 0 (unreadable)' : freeze.enabled ? 'claim freeze: board 0' : undefined;
  // DSP-KPI-PICKABLE-HONEST (12-17 실측: 노랑 514 칸을 지휘자 골이 막음 · 그중 done·PR 닫힘 17 은 아무도 일하지 않는 칸): a goal
  // holds its cell while it is live · an ended goal (done · failed · carded) releases it only when its PR is known CLOSED unmerged
  // (not in the open snapshot · not known merged) · a merged PR keeps the cell for the judge · facts unread keep it (conservative)
  const holds = goalHolds(l.goals, d);
  const taken = new Set(Object.keys(l.goals).filter(id => holds.why[id] !== null));
  // Capacity follows the free hosts’ batch slots, cut to the hourly land deficit.
  const placedBatches = Object.values(l.batches).filter(occupiesBatchSlot);
  const held = heldHosts(d, l);   // FLEET-INFRA-FAILURE-NO-ATTEMPT: a host held after a host fault has no room
  const hosts = d.ports.hosts(d.policy.placement.purpose).filter(h => !held.has(h));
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
    ...d.ports.hosts(d.policy.placement.purpose).filter(h => held.has(h)).map(host => ({ ...hostBatchCapacity(d, host), excluded: 'held' }))];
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
  const fWant = Math.max(needsProofCell ? 1 : 0, featureWant({ deficit: cap.deficit, hostSlots: allCapacity.map(h => h.slots), queuedFeatures }, d.policy));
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
  let backfill = 0;
  let contractless = 0;
  const needsContractIds: string[] = [];
  // FLEET-CONDUCTOR-SPOT-GOAL-CONTRACT (terra r1): the boards are read also when a ledger goal still waits for its cell's contract
  // (a routed goal · a retry card · a verified goal written without one) — a full queue must not keep them contractless
  const needsContract = contractPending(d, l).length > 0;
  // FLEET-SKIP-CLAIMED-CELLS: a goal still waiting for its batch is checked against its cell's claim / open PRs every tick
  const busyFacts = cellBusyFacts(d);
  const recheck = !!busyFacts && waiting.some(g => busyCheckable(g, d));
  const busySkipped: Record<string, string> = {};
  const busyDropped: Record<string, string> = {};
  const evidencePrs: Record<string, number[]> = {};
  // SUPPLY-KPI-PICKABLE-PER-IDLE: the boards are read EVERY tick — the supply reading (what this node would pick and why not) is written
  // even when there is no room (room 0 was exactly when the supply went unmeasured) · picking still runs only when wanted
  const work = cap.want > 0 || fWant > 0 || needsContract || recheck;
  const supplyWhy: Record<string, number> = {}; const supplyBoards: Record<string, number> = {}; const supplyIds: string[] = [];
  const depth = { placeable: 0, main: 0, reserve: 0, must: 0, basics: 0, features: 0 };
  const supplySeen = new Set<string>(); let supplyRead = versions.length > 0;
  // r1b m1: the ledger the supply counts `taken` from — absent = a first run (no goal holds any cell · read stays true) · present but
  // unparsable = the supply is UNMEASURED (readLedger falls back to {} for the conductor's own work — its meaning is unchanged here)
  // r1d m1: the KPI measures only once a ledger has been written — absent (a first tick · or ledger ⊕ events both lost) is
  // UNMEASURED for the supply reading only (placement still runs on the empty ledger as before)
  if (ledgerState !== 'ok') supplyRead = false;
  // ROSTER-SUPPLY-FOLLOW-RANK: every board first (the roster lift and the predecessor gate read statuses across them), then the pick
  const rp = d.policy.board.roster;
  const reads: { v: string; items: BoardRead }[] = [];
  const roster = { rank: undefined as ReadonlyMap<string, number> | undefined, own: undefined as ReadonlyMap<string, number> | undefined, liftedFor: new Map<string, string>() as ReadonlyMap<string, string>,
    statusById: new Map<string, string>(), cross: undefined as ReadonlyMap<string, string> | undefined, predBlocked: {} as Record<string, string[]>, revived: [] as string[], stuckSeen: false, onBoard: new Map<string, BoardItem>(), contractless: new Set<string>() };
  // ROSTER-SUPPLY-FOLLOW-RANK (terra r1): with a roster section the boards are read every tick — a slot-0 tick still names the
  // roster-blocked cells and drops waiting goals whose predecessors are open
  {
    for (const v of versions) {
      let items: BoardRead;
      try { items = await d.ports.boardList(v); } catch (e) { items = { error: e instanceof Error ? e.message : String(e) }; }
      reads.push({ v, items });
      if (Array.isArray(items)) for (const x of items) { if (!roster.onBoard.has(x.id)) { roster.onBoard.set(x.id, x); roster.statusById.set(x.id, x.status ?? ''); } }
    }
    settlePrereqs(d, l, reads, taken);
    if (rp) {
      let ids: readonly string[] | undefined;
      try { ids = rp.follow ? d.ports.roster?.() : undefined; } catch { ids = undefined; }
      try { roster.cross = d.ports.crossStatus?.(); } catch { roster.cross = undefined; }
      if (ids?.length) {
        const own = new Map<string, number>(); ids.forEach((id, i) => { if (!own.has(id)) own.set(id, i); });
        roster.own = own;
        const lifted = liftRosterRank(own, [...roster.onBoard.values()].map(x => ({ id: x.id, status: x.status ?? '', predecessors: x.predecessors ?? [] })), roster.cross);
        roster.rank = lifted.rank; roster.liftedFor = lifted.liftedFor;
      }
    }
  }
  const longWaiters = waitedLong(d.dir, +d.now);
  const rank = new Map(roster.rank);
  for (const id of longWaiters) rank.set(id, -1);
  const before = readJson<{ unowned?: Record<string, string> }>(join(d.dir, 'candidates.json'), {}).unowned;
  const unowned: Record<string, string> = {};
  const predOpen = (x: BoardItem): string[] => openPredecessors({ id: x.id, predecessors: x.predecessors ?? [] }, roster.statusById, roster.cross);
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
  if (d.ports.fleetLead) await supervise(d, l, roster.onBoard, d.ports.fleetLead);
  if (rp?.predecessorGate) for (const g of Object.values(l.goals)) {
    if (!['routed', 'written', 'verified'].includes(g.status) || g.askRunId) continue;
    const x = roster.onBoard.get(g.id);
    if (!x) { if (unreadableBoards.length) unreadableHold.push(g.id); continue; }
    const open = predOpen(x);
    if (open.length) { delete l.goals[g.id]; taken.delete(g.id); predDropped[g.id] = open; }
  }
  if (Object.keys(predDropped).length) { saveLedger(d, l); event(d, { kind: 'predecessor-drop', dropped: predDropped }); }
  if (unreadableHold.length) event(d, { kind: 'board-unreadable-hold', boards: unreadableBoards, held: unreadableHold.slice(0, 200), n: unreadableHold.length });
  // (terra r3 · OP) the held goals are not written or placed this run either — the write and place nodes read this file (same run id)
  writeJson(join(d.dir, UNREADABLE_HOLD_FILE), { run: d.runId, at: d.now.toISOString(), held: unreadableHold });
  {
    for (const { v, items } of reads) {   // every board is read: a P0 on a future board comes before a P1 on the working board
      const err = boardError(items);
      if (err !== null || !Array.isArray(items)) { unreadable.push(v); errors[v] = (err ?? 'no items').slice(0, 300); perBoard.push([]); perBoardFeat.push([]); supplyRead = false; continue; }
      const busy = busyFacts ? busyBoardCells(items, busyFacts, d, v) : new Map<string, string>();
      if (work || rp) {
        backfill += backfillContracts(l, items, d.policy);
        if (busyFacts) for (const x of items) { const prs = evidencePrNumbers(x.evidence); if (prs.length) evidencePrs[x.id] = prs; }
        for (const [id, why] of busy) {
          const g = l.goals[id];
          if (g && g.version === v && busyCheckable(g, d) && ['routed', 'written', 'verified'].includes(g.status)) {
            delete l.goals[id]; taken.delete(id); busyDropped[id] = why;   // not placed: the cell is someone's · back to the board when free
            continue;
          }
          const x = items.find(i => i.id === id);
          if (x && boardCandidateEligible(x, taken, d.policy, d.now.getTime())) busySkipped[id] = why;
        }
        if (claimFreeze) { counts[v] = 0; supplyRead = false; continue; }
        // ROSTER-SUPPLY-FOLLOW-RANK revive: a top ranked cell whose goal was carded / failed without a PR, still yellow, free and
        // with its predecessors met, goes back to the board once after revive_after_h (12-18 03:24 the demo cells were goaled
        // before their predecessors landed, carded, and stayed «taken» for good)
        if (rp && roster.rank) for (const x of items) {
          const g = l.goals[x.id];
          if (topOf(x.id) >= rp.reviveTop || !g || !['carded', 'failed'].includes(g.status) || g.pr) continue;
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
        const w = boardCellWhy(x, l.goals, d.policy, d.now.getTime()) ?? blocked;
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
      needsContractIds.push(...admitted.needsContract.map(id => `${id}@${v}`));
      // ROSTER-SUPPLY-FOLLOW-RANK predecessor gate: a cell whose predecessor is still open is not goaled (it would build on code that
      // is not there yet — the 12-18 demo capsules) · its open predecessors are lifted ahead of it instead
      const ready = rp?.predecessorGate ? admitted.eligible.filter(x => { const open = predOpen(x); if (open.length) roster.predBlocked[x.id] = open; return !open.length; }) : admitted.eligible;
      const picked = pickCandidates(v, ready, taken, d.policy, cap.want, d.now.getTime(), rank);
      const feats = pickCandidates(v, ready.filter(x => !isRepairKind(kindOf(x.id, d.policy), d.policy)), taken, d.policy, fWant, d.now.getTime(), rank);
      counts[v] = picked.length;
      perBoard.push(picked); perBoardFeat.push(feats);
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
  if (Object.keys(busySkipped).length || Object.keys(busyDropped).length) {
    // the skip row: which cells were not placed and why (claim seat · until · open PR numbers)
    event(d, { kind: 'cell-busy-skip', skipped: busySkipped, dropped: busyDropped });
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
  const candidates = [...general, ...extraFeat].slice(0, d.policy.board.goalsPerTickMax);
  const rosterBlocked = rp && roster.rank ? rosterBlockedRows(d, l, roster, candidates, busySkipped, predOpen, topOf, holds.why) : [];
  if (rosterBlocked.length) event(d, { kind: 'roster-blocked', to: 'BRD', cells: rosterBlocked });
  const from: Record<string, number> = {};
  for (const c of candidates) from[c.version] = (from[c.version] ?? 0) + 1;
  const skipped = { [CONTRACTLESS_CELL_REASON]: contractless, ...(Object.keys(busySkipped).length ? { [CELL_BUSY_REASON]: Object.keys(busySkipped).length } : {}) };
  writeJson(join(d.dir, 'candidates.json'), { unowned, run: d.runId, claimFreeze, at: d.now.toISOString(), boards: versions, ...(rosterBlocked.length ? { rosterBlocked } : {}), capacity: { ...cap, hosts: hostRows, freeHosts, queued, queuedFeatures, featureWant: fWant, ...tp, why, ask }, eligible: counts, skipped, [NEEDS_CONTRACT_REASON]: needsContractIds, from, candidates, unreadable, errors,
    // SUPPLY-KPI-PICKABLE-PER-IDLE: BRD's control KPI reads THIS (kit/supply-pickable live) — never a second copy of the predicate
    supply: { depth, at: d.now.toISOString(), read: supplyRead, ...(ledgerState === 'corrupt' ? { unread: 'ledger-unreadable' } : ledgerState === 'absent' ? { unread: 'ledger-absent' } : {}), pickable: supplyRead ? Object.values(supplyBoards).reduce((a, n) => a + n, 0) : null, boards: supplyBoards, why: supplyWhy, ids: supplyIds },
    // DSP-KPI-PICKABLE-HONEST: why each ledger goal still holds its cell (counts) ⊕ the cells an ended goal released this tick
    taken: holds.counts, released: holds.released, ...(holds.confirmed.length ? { confirmed: holds.confirmed } : {}) });
  // GOAL-CONTRACT-AT-REGISTRATION: one row naming the cells skipped for a missing contract (BRD's supply queue · `contract-intake`)
  if (needsContractIds.length) event(d, { kind: NEEDS_CONTRACT_REASON, cells: needsContractIds.slice(0, 200), n: needsContractIds.length });
  event(d, { kind: 'read', claimFreeze, boards: versions, want: cap.want, room: cap.room, deficit: cap.deficit, lands: tp.lands, featureWant: fWant, stuck: waiting.length - queued, why, from, skipped });
  if (unreadable.length || errors.boards) event(d, { kind: 'board-unreadable', versions: unreadable, errors });
  if (candidates.length) return { outcome: 'candidates', candidates: candidates.map(c => `${c.id}@${c.version}`) };
  return { outcome: versions.length === 0 || (unreadable.length > 0 && unreadable.length === versions.length) ? 'error' : 'none', unreadable, want: cap.want };
}

/** ROSTER-SUPPLY-FOLLOW-RANK (OP 결정 must1): goals the read node held because their board was unreadable — this run's write and
 *  place nodes skip them (another run's file = nothing held). */
export const UNREADABLE_HOLD_FILE = 'unreadable-hold.json';
export function unreadableHeld(d: Pick<ConductorDeps, 'dir' | 'runId'>): ReadonlySet<string> {
  const f = readJson<{ run?: string; held?: unknown } | null>(join(d.dir, UNREADABLE_HOLD_FILE), null);
  return f?.run === d.runId && Array.isArray(f.held) ? new Set(f.held.filter((x): x is string => typeof x === 'string')) : new Set();
}

/** ROSTER-SUPPLY-FOLLOW-RANK — the top `blocked_top` ranked cells (lifted rank) that this tick did not goal, each with the one
 *  reason no supply path takes it («roster-blocked:<reason>») · `brd: true` = a reason only the board can fix (contract · kind ·
 *  skip list · a predecessor no board walk reaches). In flight (a ledger goal still routed..placed) and finished cells are not
 *  blocked. Pure over its inputs. */
export function rosterBlockedRows(d: Pick<ConductorDeps, 'policy' | 'now'>, l: Pick<Ledger, 'goals'>,
  roster: { rank?: ReadonlyMap<string, number>; own?: ReadonlyMap<string, number>; liftedFor: ReadonlyMap<string, string>; onBoard: ReadonlyMap<string, BoardItem>; statusById: ReadonlyMap<string, string>; cross?: ReadonlyMap<string, string>; predBlocked: Record<string, string[]>; contractless: ReadonlySet<string> },
  candidates: readonly Candidate[], busy: Readonly<Record<string, string>>, predOpen: (x: BoardItem) => string[], topOf: (id: string) => number, heldBy: Readonly<Record<string, string | null>> = {}): { id: string; rank: number; liftedFor?: string; why: string; brd?: true }[] {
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
    if (g?.status === 'done') { row(`fleet-done:${doneWhy(g, heldBy[id])}`); continue; }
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
const HOLDING_GOAL = new Set<GoalStatus>(['routed', 'written', 'verified', 'placed', 'autopsy', 'ship', 'card']);
/** A cached gh answer for one PR: CLOSED / MERGED / UNKNOWN (no answer) ⊕ when it was checked (ms). */
export interface PrTerminal { readonly state: 'CLOSED' | 'MERGED' | 'UNKNOWN'; readonly at: number }
/** DSP-KPI-PICKABLE-HONEST — why a ledger goal holds its cell · null = released (an ended goal whose PR is CONFIRMED closed unmerged).
 *  Pure: `open` / `merged` null = unread · `openAt` = when the open snapshot was taken · `terminal` = the cached gh answers. A repair
 *  goal never releases (the land graph's lane). CLOSED releases only when an open snapshot taken AFTER that check still lacks the PR
 *  (r1b m1 · a reopen inside the window is never released) · not open ⊕ not known merged ⊕ not confirmed = `pr-unconfirmed`. */
export function goalHoldWhy(g: Pick<GoalRow, 'id' | 'status' | 'pr' | 'kind'>, open: ReadonlySet<number> | null, merged: ReadonlySet<number> | null, p: FleetConductorPolicy, terminal: Readonly<Record<string, PrTerminal>> = {}, openAt: number | null = null): string | null {
  if (HOLDING_GOAL.has(g.status)) return `live:${g.status}`;
  if (isRepairKind(g.kind as Parameters<typeof isRepairKind>[0], p) || p.board.kinds.some(k => k.repairsPr && g.id.startsWith(k.prefix))) return 'repair';
  if (typeof g.pr !== 'number') return `ended-no-pr:${g.status}`;
  if (open === null || merged === null) return 'pr-unread';
  if (open.has(g.pr)) return 'pr-open';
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
export function goalHolds(goals: Readonly<Record<string, GoalRow>>, d: Pick<ConductorDeps, 'ports' | 'policy' | 'dir' | 'now'>): { why: Record<string, string | null>; counts: Record<string, number>; released: string[]; confirmed: number[] } {
  const { open, openAt, merged } = prFactsNow(d);
  const terminal = readPrTerminal(d);
  const pass = () => {
    const why: Record<string, string | null> = {};
    for (const [id, g] of Object.entries(goals)) why[id] = goalHoldWhy(g, open, merged, d.policy, terminal, openAt);
    return why;
  };
  let why = pass();
  // confirm up to confirm_closed_per_tick unconfirmed PRs — oldest check first (never checked first), so a PR gh does not answer
  // never starves the ones behind it (r1b should) · every answer (or its absence) is cached with its time
  const unconfirmed = [...new Set(Object.entries(why).filter(([, w]) => w === 'pr-unconfirmed').map(([id]) => goals[id]!.pr as number))];
  const todo = unconfirmed.sort((a, b) => (terminal[String(a)]?.at ?? -1) - (terminal[String(b)]?.at ?? -1) || a - b).slice(0, Math.max(0, d.policy.board.confirmClosedPerTick));
  const confirmed: number[] = [];
  for (const pr of todo) {
    let state: string | null = null;
    try { state = d.ports.prView(pr)?.state ?? null; } catch { state = null; }
    terminal[String(pr)] = { state: state === 'CLOSED' || state === 'MERGED' ? state : 'UNKNOWN', at: d.now.getTime() };
    if (state === 'CLOSED' || state === 'MERGED') confirmed.push(pr);
  }
  if (todo.length) { writeJson(prTerminalPath(d), terminal); why = pass(); }
  const counts: Record<string, number> = {}; const released: string[] = [];
  for (const [id, w] of Object.entries(why)) { if (w === null) released.push(id); else counts[w] = (counts[w] ?? 0) + 1; }
  return { why, counts, released: released.sort(), confirmed };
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

// Graph nodes run in separate processes. Use the read node's decision for this run only.
function tickFreeze(d: Pick<ConductorDeps, 'dir' | 'runId'>): string | undefined {
  const c = readJson<{ run?: string; claimFreeze?: string }>(join(d.dir, 'candidates.json'), {});
  return c.run === d.runId ? c.claimFreeze : undefined;
}

// Hold pre-freeze board work before authoring and launch. Older external rows predate the marker.
function tickGoals(d: ConductorDeps, l: Ledger): GoalRow[] {
  const rows = Object.values(l.goals);
  return tickFreeze(d) ? rows.filter(g => exemptFromHold(d, g)) : rows;
}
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
function exemptFromHold(d: ConductorDeps, g: GoalRow) {
  return isRepairKind(g.kind, d.policy) || g.external || g.askRunId || g.why?.startsWith('elan overflow — ');
}

// ── route (decision) ────────────────────────────────────────────────────────────────────────────────────────────────
export function nodeRoute(d: ConductorDeps): Out {
  const c = readJson<{ candidates?: Candidate[] }>(join(d.dir, 'candidates.json'), {});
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
      if (typeof prior.pr === 'number') { delete (terminalNow as Record<string, PrTerminal>)[String(prior.pr)]; terminalUsed = true; }
    }
    // ELAN-REPAIR-GOAL-CONTRACT-MISSING: one repair goal per PR — a board repair cell whose PR an Elan unit row already repairs joins it
    const rpr = repairPrOf(cand.id, d.policy);
    const twin = rpr === null ? undefined : liveRepairRowFor(l.goals, rpr, cand.id.slice(0, cand.id.length - String(rpr).length));
    if (twin) { joined[cand.id] = twin.id; event(d, { kind: 'repair-joined', cell: cand.id, pr: rpr, goal: twin.id }); continue; }
    // a contractless legacy Elan row for the same PR would be refused again — it ends, the board cell (with its contract) runs
    const retired = rpr === null ? [] : retireContractlessRepairRows(l.goals, rpr, cand.id);
    if (retired.length) event(d, { kind: 'repair-superseded', cell: cand.id, pr: rpr, retired });
    const r = routeCandidate(cand, d.policy);
    l.goals[cand.id] = { ...cand, route: r.route, why: prior ? `${r.why} · retaken (${prior.status} · PR #${prior.pr} confirmed closed unmerged)` : r.why, status: r.route === 'goal' ? 'routed' : 'card', attempts: 0, at: d.now.toISOString(), triedHosts: [],
      // r1c m2: the WHOLE ended row goes to the append-only archive first (a legacy retakenFrom row too) · the ledger keeps light
      // summaries, newest first, up to board.retaken_history_max — each names its archive line (archivedAt)
      ...(prior ? { retaken: { status: prior.status, pr: prior.pr ?? null, at: prior.at },
        retakenHistory: [retakenSummary(prior, archivedAt!), ...(prior.retakenHistory ?? [])].slice(0, Math.max(1, d.policy.board.retakenHistoryMax)) } : {}) };
    routed[cand.id] = r.route;
  }
  if (terminalUsed) writeJson(prTerminalPath(d), terminalNow);
  const recarded = recardFixed(d, l);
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
function splitsWhenSpent(d: ConductorDeps, g: GoalRow, cls: string): boolean {
  if (g.splitTried || !(d.policy.autopsy.splitWhenSpent.includes(cls) || d.policy.autopsy.splitNow.includes(cls)) || repairPrOf(g.id, d.policy)) return false;
  g.splitTried = d.now.toISOString(); g.cls = cls; g.status = 'verified'; g.progressAt = d.now.toISOString(); g.why = `${cls} · retries spent → split on the host`;
  event(d, { kind: 'split-placed', cell: g.id, cls, attempts: g.attempts });
  return true;
}

/** FLEET-GOAL-PREREQ-GATE: what is already there — green / done on a board, or named by a commit on main. */
function prereqFacts(d: ConductorDeps): { met(id: string): boolean; known(id: string): boolean } | null {
  let cross: ReadonlyMap<string, string> | undefined;
  try { cross = d.ports.crossStatus?.(); } catch { cross = undefined; }
  if (!cross?.size) return null;   // no board statuses → nothing can be judged this tick
  const statuses = cross;
  const subjects = d.ports.mainSubjectsRead?.(d.policy.autopsy.onMainScan) ?? [];
  return { known: id => statuses.has(id), met: id => ['green', 'verified', 'done'].includes(statuses.get(id) ?? '') || landedPrOf(subjects, id) !== null };
}

/** true = the answer names an earlier cell that is really missing: the goal waits. An answer that names only cells already there or
 *  already marked circular is judged as before (split). */
function recordPrereqs(d: ConductorDeps, l: Ledger, g: GoalRow): boolean {
  const p = d.policy.autopsy.prerequisite;
  const facts = p && d.ports.boardPredecessors && !repairPrOf(g.id, d.policy) ? prereqFacts(d) : null;
  if (!p || !facts) return false;
  const prev = l.prereqs?.[g.id];
  const names = namedPrereqs(g.summary ?? '', g.id, p, facts.known).filter(n => !facts.met(n) && !prev?.cyclic?.includes(n));
  if (!names.length) return false;
  l.prereqs = { ...(l.prereqs ?? {}), [g.id]: { ...prev, version: g.version, at: d.now.toISOString(), names: [...new Set([...(prev?.names ?? []), ...names])] } };
  g.status = 'failed'; g.progressAt = d.now.toISOString(); g.why = `waits for ${names.join(', ')}`;
  event(d, { kind: 'prereq-recorded', cell: g.id, version: g.version, waitsFor: names });
  return true;
}

/** SPLIT-CARRIED-TO-HQ: true = the split its body could not write is on the board now and the goal waits for it. A row the door
 *  refuses, or a split whose cells are all in already (split once before), leaves the goal to autopsy. */
function takeSplit(d: ConductorDeps, l: Ledger, g: GoalRow, envelope: unknown): boolean {
  const { loadFleetDecomposePolicy } = require('../../worker/fleet-decompose.js') as typeof import('../../worker/fleet-decompose.js');
  const facts = d.ports.cellAdd && d.ports.boardPredecessors ? prereqFacts(d) : null;
  const cells = facts ? carriedSplit(envelope, g, loadFleetDecomposePolicy().plan.maxSubcells) : null;
  if (!facts || !cells) return false;
  const r = 'error' in cells ? { added: [], exists: [], refused: cells.error } : registerSplit(cells, c => d.ports.cellAdd!(c));
  const names = [...r.added, ...r.exists].filter(id => !facts.met(id));
  const waits = !r.refused && names.length > 0;
  event(d, { kind: 'split-registered', cell: g.id, host: g.host, ...r, waits });
  if (r.refused) g.summary = `split not registered at HQ: ${r.refused} · ${g.summary}`.slice(0, 600);
  if (!waits) return false;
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
    if (!at) continue;   // its board was not read this tick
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

function recardFixed(d: ConductorDeps, l: Ledger): string[] {
  const rank = (p: string): number => { const i = d.policy.board.priorities.indexOf(p); return i < 0 ? d.policy.board.priorities.length : i; };
  const carded = Object.values(l.goals).filter(g => g.status === 'carded' && g.route === 'goal' && g.summary)
    .map(g => ({ g, c: classifyEnvelope(g.summary ?? '', d.policy) }));
  // FLEET-UNCLASSIFIED-RECLASSIFY: a class that says «nothing left to do» (`next` · the repair's PR already merged / closed) drops the
  // goal — it was never a person's decision. Not bounded per tick: no host work follows.
  for (const { g, c } of carded.filter(({ g, c }) => c.action === 'next' && c.cls !== g.cls)) {
    event(d, { kind: 'recarded', cell: g.id, from: g.cls ?? null, cls: c.cls, status: 'failed' });
    g.cls = c.cls; g.status = 'failed'; g.progressAt = d.now.toISOString(); g.why = `${c.cls} — dropped (nothing left to do)`;
  }
  // FLEET-SALVAGE-TO-REPAIR: a card whose work sits on an open PR becomes that PR's repair goal (not bounded per tick — the write
  // node bounds the brain turns, the place node the hosts)
  for (const { g, c } of carded.filter(({ g, c }) => g.status === 'carded' && c.action === 'repair' && c.pr)) handToRepair(d, l, g, c.pr!, c.cls);
  // FLEET-DECOMPOSE-FLEET-FAILURES: spent cards of a split class get their one split placement (P0 first · ≤ recard_per_tick)
  const splits = carded.filter(({ g, c }) => g.status === 'carded' && !g.splitTried && g.goal && ((c.action === 'retry' && g.attempts >= d.policy.placement.retryMax) || d.policy.autopsy.splitNow.includes(c.cls)))
    .sort((a, b) => rank(a.g.priority) - rank(b.g.priority)).slice(0, d.policy.autopsy.recardPerTick)
    .filter(({ g, c }) => splitsWhenSpent(d, g, c.cls));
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
      if (!d.ports.evidenceAdd?.(g.version, g.id, line)) { event(d, { kind: 'on-main-judge-unwritten', cell: g.id, pr }); continue; }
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
export async function nodeWrite(d: ConductorDeps): Promise<Out> {
  const rank = (p: string): number => { const i = d.policy.board.priorities.indexOf(p); return i < 0 ? d.policy.board.priorities.length : i; };
  const heldW = unreadableHeld(d);
  const all = tickGoals(d, readLedger(d)).filter(g => g.status === 'routed' && !heldW.has(g.id)).sort((a, b) => rosterRowCmp(a, b) || rank(a.priority) - rank(b.priority) || a.at.localeCompare(b.at));
  const { concurrency, perTick } = d.policy.write;
  const cap = d.ports.authorCap?.(d.now.getTime()) ?? concurrency;
  const width = Math.max(1, Math.min(concurrency, cap));
  // Preserve the existing upper bound on waves inside the write recipe timeout.
  const pick = all.slice(0, Math.min(perTick, width * Math.ceil(perTick / concurrency)));
  // A refused capsule loses its goal text on reauthoring. The board title carries only the incident ID.
  const recovery = new Map<string, string>();
  const ids = new Set(pick.filter(g => g.id.startsWith('FU-RECOVERY-')).map(g => g.id));
  if (ids.size) {
    const { failures, recoveryBrief } = await import('../failure-inbox/index.js');
    for (const row of failures(dirname(dirname(d.dir)))) {
      const id = 'FU-RECOVERY-' + row.id;
      if (ids.has(id)) recovery.set(id, recoveryBrief(row));
    }
  }
  let timeouts = 0;
  const timeoutMs = d.policy.write.brainTimeoutSec * 1000;
  const inflight = new Set<Promise<unknown>>();
  const sleep = (ms: number) => new Promise<void>(res => { const t = setTimeout(res, ms); (t as { unref?: () => void }).unref?.(); });
  const written: string[] = [];
  const save = (id: string, brain: string | null): void => {
    const l = readLedger(d); const g = l.goals[id];
    if (!g || g.status !== 'routed') return;
    // REAUTHOR-INHERITS-GOAL-CONTRACT ③: no contract from the goal text or the board → the kind's common template (repair kinds)
    if (!g.contract) { const t = inheritedContract(g, d.policy); if (t) { g.contract = t.contract; event(d, { kind: 'contract-template', cell: g.id, source: t.source }); } }
    if (g.contract && d.goalSize) g.contract = splitBigGoal(d, g, g.contract, d.goalSize);
    const cand: Candidate = { id: g.id, version: g.version, priority: g.priority, title: g.title, done: g.done, kind: g.kind, world: g.world, ...(g.contract ? { contract: g.contract } : {}) };
    if (g.split && g.contract) {
      g.files = g.split.files;
      g.goal = `${g.split.text}\n\n${d.policy.templates.rules}\n\n${contractDocumentBlock(g.contract)}`;
    } else {
      let earlier: PredecessorFiles[] = [];
      try { earlier = isRepairKind(g.kind, d.policy) || !d.ports.mergedFiles ? [] : predecessorFiles(cand, d.ports.mergedFiles); } catch { /* unreadable history = the goal names no path */ }
      const { target, hint } = predecessorText(earlier);
      g.goal = writeGoal(cand, [briefOf(brain, cand, d.policy), recovery.get(g.id), target].filter(Boolean).join(' '), d.policy, hint);
      if (earlier.length) event(d, { kind: 'predecessor-files', cell: g.id, prs: earlier.map(e => ({ pr: e.pr, named: e.named, others: e.others.length })) });
    }
    g.brain = brain && brain.trim() ? 'llm' : 'template';
    g.status = 'written';
    g.progressAt = d.now.toISOString();
    saveLedger(d, l);
    written.push(`${g.id}:${g.brain}`);
  };
  const results: Array<Promise<void>> = [];
  let stopped = false;
  for (const g0 of pick) {
    if (g0.split) { save(g0.id, null); continue; }
    if (inflight.size >= width) {
      // a slot frees only when a turn really settles — wait at most one brain timeout, then leave the rest for the next tick
      await Promise.race([Promise.race(inflight), sleep(timeoutMs)]);
      if (inflight.size >= width) { stopped = true; break; }
    }
    let turn: Promise<string | null>;
    try { turn = Promise.resolve(d.ports.brain(`${d.policy.write.instruction}\n\nCell ${g0.id} (${g0.version} · ${g0.priority})\nTitle: ${g0.title || '(none)'}\nDone-when: ${g0.done || '(none)'}`)).catch(() => null); }
    catch { turn = Promise.resolve(null); }
    const held: Promise<unknown> = turn.finally(() => { inflight.delete(held); });
    inflight.add(held);
    d.ports.authorSignal?.({ at: d.now.toISOString(), stage: 'author', cap: width, waiting: all.length - written.length, done: 0, inflight: inflight.size });
    results.push(Promise.race([turn, sleep(timeoutMs).then(() => undefined)]).then(brain => {
      if (brain === undefined) timeouts++;
      save(g0.id, brain ?? null);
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
  const pass: string[] = []; const fail: string[] = [];
  for (const g of Object.values(l.goals).filter(x => x.status === 'written')) {
    // Restore only omitted canonical data; never invent evidence or replace the owner's instructions.
    if (g.contract && g.goal && !/^## CONTRACT\s*$/m.test(g.goal)) {
      const repaired = `${g.goal.trimEnd()}\n\n${contractDocumentBlock(g.contract)}\n`;
      if (verifyGoal(g.id, repaired, d.policy).length === 0) {
        g.goal = repaired;
        event(d, { kind: 'goal-contract-restored', id: g.id, source: 'board-contract' });
      }
    }
    const errors = verifyGoal(g.id, g.goal ?? '', d.policy);
    if (errors.length === 0) { g.status = 'verified'; g.progressAt = d.now.toISOString(); pass.push(g.id); continue; }
    g.status = 'card'; g.why = `goal contract: ${errors.join(' · ')}`; fail.push(g.id);
    event(d, { kind: 'goal-rejected', id: g.id, errors });
  }
  saveLedger(d, l);
  return { outcome: pass.length ? 'pass' : 'fail', pass, fail };
}

// ── place (the one placement port) ──────────────────────────────────────────────────────────────────────────────────
type ExecutionPlan = {
  run: string;
  paths: Record<HostClass, Record<string, ExecutionPath>>;
  subagentShare?: number;
  limited: Record<HostClass, boolean>;
};

const executionPlanPath = (d: ConductorDeps): string => join(d.dir, 'execution.json');
const usesRelay = (b: BatchRow): boolean =>
  b.executionPath === 'mission' && (b.missionDoor === 'relay' || (!b.missionDoor && b.ship === true));

/** A failure of HQ itself (ship.hq_fault): the caller keeps the work waiting, the owner gets one mail an hour. */
function hqFault(d: ConductorDeps, detail: string, first: string, row: Record<string, unknown> & { kind: string }): boolean {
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
function prUnread(d: ConductorDeps, b: BatchRow, goal: string, pr: number, views: PrViews): boolean {
  const { owner, prAbsent, readWaitMin } = d.policy.ship.hqFault;
  const view = d.ports.prView?.(pr);
  if (view) views.set(pr, view);   // the judgement below uses this answer, not a second read that may fail
  // Only GitHub's own words say a PR is not there; a failure without a word, or an answer that does not read, is «not read».
  const why = d.ports.prViewFault?.()?.trim() || 'no readable answer';
  if (view || prAbsent.test(why)) { delete b.unread; return false; }
  const since = b.unread?.since ?? d.now.toISOString(), times = (b.unread?.times ?? 0) + 1;
  b.unread = { since, times, why: why.slice(0, 200) };
  const row = { batch: b.id, host: b.host, cell: goal, pr, since, times };
  if (minutesSince(d.now, since) < readWaitMin) {
    if (!hqFault(d, why, `${goal} (PR #${pr})`, { kind: 'mission-harvest-held', ...row })) event(d, { kind: 'mission-harvest-held', ...row, owner, detail: why.slice(0, 300) });
    return true;
  }
  const mailed = d.ports.mail(`unread-pr:${b.id}:${times}`, d.policy.cards.from, owner, `[FLEET-CONDUCTOR] ${goal} finished with PR #${pr}, and HQ could not read it for ${readWaitMin} min (${times} tries): ${why.slice(0, 300)}. The goal is judged without the PR now.`);
  event(d, { kind: 'mission-harvest-unread', ...row, owner, mailed, detail: why.slice(0, 300) });
  return !mailed;   // no owner knows yet: held, and told on the next tick
}
const UNREAD_PR = 'mission PR/head could not be verified: ';
/** Goals that were charged for a PR HQ could not read: once GitHub answers and the PR stands as reported, it goes to its pregate. */
function reclaimUnreadPrs(d: ConductorDeps, l: Ledger, queued: number[]): void {
  for (const g of Object.values(l.goals)) {
    if (!g.summary?.includes(UNREAD_PR) || g.pr || !['failed', 'autopsy', 'card', 'carded', 'verified'].includes(g.status)) continue;
    const cr = childResultOf(g.summary.split('\n').map(x => x.trim()).filter(x => x.startsWith(`CHILD_RESULT ${g.id} `)).at(-1) ?? '');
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
  if (!usesRelay(batch)) return childResultOf(summary.trim().split('\n').map(line => line.trim()).filter(line => /^CHILD_RESULT /.test(line)).at(-1) ?? '');
  // The worker writes the first line from HQ's verified receipt. SimKit evidence may follow in the model's answer.
  const receipt = /^https?:\/\/[^\s]+\/pull\/(\d+) · ([a-f0-9]{40})(?:\r?\n|$)/.exec(summary);
  return receipt ? childResultOf(`CHILD_RESULT ${goalId} pr=${receipt[1]} head=${receipt[2]}\n${summary}`) : null;
}
/** FLEET-NO-PUSH-FOREIGN-PR: the push right of a repair goal, read once per tick and only for a goal about to be placed (one gh
 *  view each · src/kit/fleet-conductor/foreign-pr.ts). A PR on hq-lane with a receipt at its head (or no longer open) is carded
 *  with the reason. A PR that cannot be read waits for the next tick (null): an unknown owner is never pushed to. */
function foreignPrRights(d: ConductorDeps) {
  const targets = new Map<string, GatewayRepair>();
  const rights = new Map<string, { r: PushRight | null; head?: string }>();
  const carded: string[] = [];
  let lane: string | null | undefined;
  const read = (g: GoalRow, pr: number): { r: PushRight | null; head?: string } => {
    const v = d.ports.prView?.(pr) ?? null;
    const facts: RepairPrFacts | null = v && typeof v.branch === 'string' && typeof v.title === 'string'
      ? { state: v.state, head: v.head, branch: v.branch, title: v.title, labels: v.labels ?? [] } : null;
    if (!facts) { event(d, { kind: 'foreign-pr-unread', cell: g.id, pr }); return { r: null }; }
    if (lane === undefined) lane = d.ports.hqLaneText ? d.ports.hqLaneText() : '';
    // an unreadable lane says nothing about a receipt — hold (never push on an unknown) and judge again next tick
    if (lane === null) { event(d, { kind: 'foreign-pr-lane-unread', cell: g.id, pr }); return { r: null }; }
    const r = repairPushRight(pr, facts, lane ? hqLaneHead(lane, pr) : null, d.policy.foreignPr);
    if (r.right === 'refuse') {
      g.status = 'carded'; g.why = `FLEET-NO-PUSH-FOREIGN-PR: ${r.why}`; g.summary = g.why;
      event(d, { kind: 'foreign-pr-refused', cell: g.id, pr, why: r.why });
      carded.push(g.id);
    }
    if (r.right === 'push' && v?.isCrossRepository === false && facts.branch !== d.policy.ship.base &&
        /^[a-f0-9]{40}$/.test(facts.head) && d.ports.hqLaneText)
      targets.set(g.id, { pr, branch: facts.branch, head: facts.head });
    return { r, head: facts.head };
  };
  const at = (g: GoalRow) => {
    const pr = repairPrOf(g.id, d.policy);
    if (!pr) return null;
    let x = rights.get(g.id);
    if (!x) { x = read(g, pr); rights.set(g.id, x); }
    return x;
  };
  return { target(g: GoalRow) { at(g); return targets.get(g.id); },
    rightOf: (g: GoalRow) => at(g)?.r ?? null, head: (g: GoalRow) => at(g)?.head, blockedKnown: (g: GoalRow) => { const x = rights.get(g.id); return !!x && (x.r ?? { right: 'refuse' }).right === 'refuse'; }, carded };
}

function postProposalComment(d: ConductorDeps, p: ProposalRow, head: string): boolean {
  if (!p.proposalPr) return false;
  let ok = false;
  try { ok = d.ports.prComment?.(p.pr, proposalComment(d.policy.foreignPr, { pr: p.pr, proposalPr: p.proposalPr, proposal: p.proposal, owner: p.owner, head })) ?? false; } catch { ok = false; }
  p.commented = ok;
  return ok;
}

/** FLEET-NO-PUSH-FOREIGN-PR: the launch-script lines that install the pre-push hook in the mission work dir and point every git the
 *  mission runs in that checkout at it (core.hooksPath in the checkout's own git config). */
export function missionPushGuardLines(guard: PushGuard): string[] {
  if (!/^[0-9a-f]{40}$/.test(guard.head)) throw new Error('push guard: head must be a full sha');
  return [
    // the checkout must sit on the head the right was judged on — an owner push in between = refuse, the next tick judges again
    `[ "$repair_head" = ${guard.head} ] || { echo "FLEET-NO-PUSH-FOREIGN-PR: #${guard.pr} head moved since placement" >&2; exit 1; }`,
    'mkdir -p "$w/hooks" || exit 1',
    `printf '%s' ${shellQuote(prePushHook(guard.branch, guard.pr, guard.owner, guard.proposal))} > "$w/hooks/pre-push" || exit 1`,
    'chmod +x "$w/hooks/pre-push" || exit 1',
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
export function missionLaunchScript(o: { pathEnv: string; work: string; checkout: string; guard?: PushGuard | null; command: string }): string {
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
    // tracking ref that all worktrees of this host share.
    'if [ -n "${repair_head:-}" ]; then printf "%s\\n" "$repair_head" > "$dir/repair-head" && git -C "$w/tree" merge-base HEAD refs/remotes/origin/main > "$dir/repair-base" || exit 1; ln -s "$w" "$dir/mission" || exit 1; fi',
    o.command,
    'mv "$w/receipt.tmp" "$w/receipt.json"',
  ].join('\n');
}

const yieldSince = (d: Pick<ConductorDeps, 'now' | 'policy'>): string => new Date(d.now.getTime() - d.policy.yield.windowMin * 60_000).toISOString();

export function nodeExecution(d: ConductorDeps): Out {
  const l = readLedger(d);
  const kpi = schedulerKpi(d, l); event(d, kpi);
  for (const proposal of kpi.proposals) event(d, proposal);
  const batches = Object.values(l.batches);
  const rates = executionYield(batches, yieldSince(d));
  const previous = readJson<ExecutionPlan | null>(executionPlanPath(d), null);
  const ready = Object.values(l.goals).filter(g => g.status === 'verified');
  const share = ready.length ? ready.filter(g => schedulerRank(d, g) < 3).length / ready.length : 0;
  const plan: ExecutionPlan = { run: d.runId, subagentShare: share, paths: { local: {}, spot: {} }, limited: { local: false, spot: false } };
  const kinds = new Set(Object.values(l.goals).filter(g => g.status === 'verified').map(g => g.kind));
  for (const hostClass of ['local', 'spot'] as const) {
    const silent = batches.filter(b => b.executionPath === 'mission' && b.hostClass === hostClass && b.state === 'placed' && !b.unread
      && minutesSince(d.now, b.lastReplyAt ?? b.at) >= d.policy.yield.noReplyMin);
    plan.limited[hostClass] = silent.length >= d.policy.yield.maxSilentMissions;
    if (plan.limited[hostClass] || previous?.limited[hostClass]) {
      event(d, { kind: 'execution-inspector', hostClass, limited: plan.limited[hostClass],
        why: 'missions past no-reply threshold', batches: silent.map(b => b.id) });
    }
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

export function nodePlace(d: ConductorDeps): Out {
  const root = dirname(dirname(d.dir));
  let result: Out;
  const ledger = readLedger(d);
  const repairs = repairStage(ledger, d.policy, +d.now, root);
  try { result = placeTick(d, ledger, repairs); }
  catch (error) {
    event(d, { kind: 'place-tick', repair: repairs.row, placed: 0, reason: 'placement error', detail: String(error).slice(0,300) });
    throw error;
  }
  const placed = Number(result.goals ?? 0);
  const l = readLedger(d), held = heldHosts(d, l);
  const spare = d.ports.hosts(d.policy.placement.purpose).some(h =>
    !held.has(h) && !d.ports.drain?.(h) && !d.ports.goingAway?.(h) && hostBatchRoom(d,l,h).left > 0 && hostBatchCapacity(d,h).slots > 0);
  const idle = !placed && spare;
  const holds = placeHolds(result.holds as PlaceHold[] | undefined, d.policy.placement.holdOwners);
  const top = holds[0];
  // FLEET-ROOM-EXCLUDE-STUCK: what this tick left verified while a host still had room → the read node's room skips it next tick.
  // Global holds (stage-cap, wave-paused) stop every goal equally, so marking verified goals stuck only triggers excess goal minting.
  // Also after a partial placement: the goals behind the cap wait for room, they are not stuck.
  const globalHold = result.why === 'outcome_fail_ratio_1h' || holds.some(h => h.code === 'stage-cap');
  const stuck = spare && !globalHold ? Object.values(l.goals).filter(g => g.status === 'verified').map(g => g.id) : [];
  // The guardian sizes the VM fleet from this pair: goals only a new host can move (no goal-side hold, no ceiling) · 0 is written too.
  const waits = { placeable: Number(result.placeable ?? 0), placeableRepairs: Number(result.placeableRepairs ?? 0) };
  writeJson(join(d.dir, PLACE_STUCK_FILE), { run: d.runId, at: d.now.toISOString(), ids: stuck, ...waits });
  if (stuck.length) event(d, { kind: 'place-stuck', goals: stuck.length });
  const read = readJson<{ run?: string; capacity?: { room: number } }>(join(d.dir,'candidates.json'), {});
  const full = read.run === d.runId && read.capacity?.room === 0;
  // FLEET-CANDIDATES-TRUTH (12-22 11:34: 921 goals queued, two hosts with room 34, «no candidates»): «no candidates» means an empty
  // queue. A queue nothing left names its largest hold and the owner whose door opens it.
  const queued = Object.values(l.goals).filter(g => g.status === 'verified').length;
  const reason = placed ? 'placed' : tickFreeze(d) || (full || !idle ? 'room 0'
    : !queued ? 'no candidates' : result.why && result.why !== 'no verified goal' ? result.why as string : top?.why ?? 'unnamed hold');
  const red = idle && queued > 0;
  event(d, { kind: 'place-tick', repair: repairs.row, placed, pending: Number(result.started ?? 0), reason, idle, queued, ...waits, ...(red ? { red } : {}), ...(holds.length ? { holds } : {}) });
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
  try {
    const due = noticeNarrowingExpiries(root, d.now, (key, to, body) => d.ports.mail(key, d.policy.cards.from, to, body));
    if (due.length) event(d, { kind: 'ops-expiry', due });
  } catch (error) { event(d, { kind: 'ops-expiry', error: String(error).slice(0, 300) }); }
  return result;
}

export type HoldCode = 'no-detail' | 'repair-cap' | 'repair-running' | 'repairs-unread' | 'file-lane' | 'same-failure' | 'host-draining' | 'host-room' | 'mission-door' | 'brain-wait' | 'repair-refused'
  | 'repair-share' | 'stage-cap' | 'place-time' | 'board-unread' | 'checkpoint-wait' | 'host-unfit' | 'launch-closed' | 'cause-first' | 'body-environment';
/** One reason verified goals stayed in the queue: how many goals it held and on which hosts it was met. */
export interface PlaceHold { code: HoldCode; why: string; goals: number; hosts: string[] }
/** The tick's holds, largest first, each with the owner and door that clears it (placement.hold_owners). */
export function placeHolds(holds: readonly PlaceHold[] | undefined, owners: FleetConductorPolicy['placement']['holdOwners']): Array<PlaceHold & { owner: string; door: string }> {
  return [...holds ?? []].filter(h => h.goals > 0).sort((a, b) => b.goals - a.goals || b.hosts.length - a.hosts.length)
    .map(h => ({ ...h, ...owners[h.code]! }));
}

export const PLACE_STUCK_FILE = 'place-stuck.json';
/** FLEET-ROOM-EXCLUDE-STUCK: the goals the last place tick could not place on any host that still had room */
export function stuckGoals(d: Pick<ConductorDeps, 'dir' | 'now' | 'policy'>): Set<string> {
  const row = readJson<{ at?: string; ids?: string[] }>(join(d.dir, PLACE_STUCK_FILE), {});
  const at = Date.parse(row.at ?? '');
  return Number.isFinite(at) && +d.now - at <= d.policy.placement.stuckTtlMin * 60_000 ? new Set(row.ids ?? []) : new Set();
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

function completedGoals(d: ConductorDeps, goals: readonly GoalRow[]): Map<string, string> {
  const statuses = d.ports.crossStatus?.();
  const subjects = d.ports.mainSubjectsRead?.(d.policy.autopsy.onMainScan) ?? [];
  return new Map(goals.flatMap(g => {
    const status = statuses?.get(g.id);
    const pr = landedPrOf(subjects, g.id);
    const why = pr ? `Merged on main in PR #${pr}` : ['green', 'verified', 'done'].includes(status ?? '') ? `Board row is ${status}` : null;
    return why ? [[g.id, why] as const] : [];
  }));
}

function placeTick(deps: ConductorDeps, l: Ledger, repairs: ReturnType<typeof repairStage>): Out {
  const d: ConductorDeps = { ...deps, codeSubagentRoom: () => deps.policy.yield.subagentCodeMax - codeSubagentsOut(l) };
  const holds = new Map<HoldCode, PlaceHold>();
  const hold = (code: HoldCode, why: string, goals: number, host?: string) => {
    const row = holds.get(code) ?? { code, why, goals: 0, hosts: [] };
    row.goals = Math.max(row.goals, goals);
    if (host && !row.hosts.includes(host)) row.hosts.push(host);
    holds.set(code, row);
  };
  const queueSide: HoldCode[] = ['cause-first', 'no-detail', 'repair-cap', 'repair-running', 'repairs-unread', 'file-lane', 'same-failure', 'board-unread', 'checkpoint-wait', 'repair-refused', 'repair-share'];
  const left: PlaceLeft = { goals: [], started: 0, named: () => Math.max(0, ...[...holds.values()].filter(h => !queueSide.includes(h.code)).map(h => h.goals)) };
  const result = placeQueue(d, l, repairs, hold, left);
  if (d.codeSubagentRoom!() <= 0) event(d, { kind: 'subagent-code-full', out: codeSubagentsOut(l), max: d.policy.yield.subagentCodeMax, why: 'further code goals take a heavier body' });
  // Every goal still in the queue has a name: a goal-side hold above, a host-side hold below, or this one.
  return { ...result, started: left.started, placeable: left.goals.length, placeableRepairs: left.goals.filter(g => isRepairKind(g.kind, d.policy)).length, holds: [...holds.values()] };
}

/** What the placement left behind only for want of a host slot · `started` = missions launched whose receipt is not read yet */
interface PlaceLeft { goals: GoalRow[]; started: number; /** the most goals a host-side hold already explains */ named: () => number }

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
/** The failing test a main repair names, and its file · undefined = the record names a commit or a suite, not one test */
const redTest = (g: GoalRow): string | undefined => {
  // Three saved forms: a test name, a commit's failure evidence (names[0]), and a row of the failure inbox (ref, or line).
  const task = /^Task: .+$/m.exec(g.goal ?? '')?.[0] ?? '';
  const raw = /(?:"ref":|"line":|"names":\[|\(data only\) )("(?:[^"\\]|\\.)*")/.exec(task)?.[1];
  try { return raw ? JSON.parse(raw) as string : undefined; } catch { return undefined; }
};
const redFile = (g: GoalRow): string | undefined => /^(\S+\.[cm]?tsx?)(?: > |$)/.exec(redTest(g) ?? '')?.[1];

function placeQueue(d: ConductorDeps, l: Ledger, repairs: ReturnType<typeof repairStage>,
  hold: (code: HoldCode, why: string, goals: number, host?: string) => void, left: PlaceLeft): Out {
  // Counted before the pause below: a paused tick still says how many goals wait for a cause.
  const longWaiters = waitedLong(d.dir, +d.now), verified = tickGoals(d, l).filter(g => g.status === 'verified');
  const uncaused = new Set(verified.filter(g => causeFirst(g.id, d.policy)).map(g => g.id));
  hold('cause-first', 'a repeated failure waits for its cause', uncaused.size);
  if (wavePaused(dirname(dirname(d.dir)), l, +d.now)) {
    event(d, { kind: 'wave-paused', why: 'outcome_fail_ratio_1h' });
    return { outcome: 'none', why: 'outcome_fail_ratio_1h' };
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
  const folder = (g: GoalRow): number => { if (!ranks.has(g.id)) ranks.set(g.id, Math.min(2, schedulerRank(d, g))); return ranks.get(g.id)!; };
  hold('board-unread', "the goal's board could not be read", verified.filter(g => heldP.has(g.id)).length);
  const facts = goalFactReader(d.ports, d.policy.write.factsMaxChars, row => event(d, row));
  // The inbox writes a repair to the board, then to this ledger. When another run held the ledger the second write failed, and the board
  // row came back as ordinary work (12-22: 84 waiting). It is a main repair again as soon as its record names the red test.
  for (const g of verified) if (g.id.startsWith(MAIN_FAILURE) && g.kind !== 'main-red') {
    const was = g.kind, test = facts.failing(g.id);
    g.kind = 'main-red';
    if (!test || !keyMainRepair(d, g, test)) g.kind = was;
    else event(d, { kind: 'main-repair-kind', cell: g.id, was });
  }
  let queue = verified.filter(g => !heldP.has(g.id) && !uncaused.has(g.id)).sort((a, b) => Number(!!b.askRunId) - Number(!!a.askRunId) || Number(b.kind === 'main-red') - Number(a.kind === 'main-red') || Number(longWaiters.has(b.id)) - Number(longWaiters.has(a.id)) || rosterRowCmp(a, b) || late(a) - late(b) || prio(a) - prio(b) || folder(a) - folder(b) || a.at.localeCompare(b.at));
  // Re-read completion facts after routing/verification and before either body launches.
  const completed = completedGoals(d, queue);
  queue = queue.filter(g => {
    const reason = completed.get(g.id) ?? facts.closed(g.id);
    if (!reason) return true;
    g.status = 'done'; g.progressAt = d.now.toISOString(); g.why = reason;
    event(d, { kind: 'skip-already-verified', goal: g.id, reason });
    return false;
  });
  const told = queue.filter(g => facts.detail(g.id));
  const untold = queue.length - told.length;
  hold('no-detail', 'the failure record does not say what went wrong', untold);
  queue = told;
  saveLedger(d, l);
  // Upgrade verified missions persisted before the marker existed. Never launch an old create instruction.
  const unkeyed = queue.filter(g => g.kind === 'main-red' && !g.repairKey && !keyMainRepair(d, g, facts.failing(g.id)));
  if (unkeyed.length) {
    hold('no-detail', 'the failure record does not say what went wrong', untold + unkeyed.length);
    queue = queue.filter(g => !unkeyed.includes(g));
  }
  // SPOT-WORK-CHECKPOINT-TO-HQ: a goal just lost with its spot waits (≤ hq.resume_wait_min) for HQ's first pull after the loss, so
  // the next host never starts from main while the spot's last checkpoint is still on its way
  const waiting = d.checkpoint ? new Set(queue.filter(g => awaitsCheckpoint(d, l, g)).map(g => g.id)) : new Set<string>();
  queue = queue.filter(g => !waiting.has(g.id));
  hold('checkpoint-wait', "the lost spot's last checkpoint is not pulled yet", waiting.size);
  // FLEET-SKIP-CLAIMED-CELLS: right before placement — an open PR that names the goal's cell now (opened since the read node)
  // takes the goal off the queue (the read node checked the claim ledger this tick)
  const pinned = queue.some(g => g.files?.length);
  let prs: ReturnType<NonNullable<ConductorPorts['openPrs']>> = [];
  try { if (pinned) prs = d.ports.openPrs?.() ?? []; }
  catch { return { outcome: 'none', why: 'waiting for open PR files' }; }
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
  // Keep blocked goals verified for the next tick, including across hosts and mission launches.
  const running = new Map<string, string>();
  for (const b of Object.values(l.batches)) if (b.state === 'placed') {
    for (const id of b.goals) for (const file of l.goals[id]?.files ?? []) running.set(file, b.id);
  }
  const blocker = fileBlocker(prs, running);
  const deferred = new Set<string>();
  const available = (g: GoalRow) => {
    const why = blocker({ files: g.files, pr: repairPrOf(g.id, d.policy) });
    if (why) { deferred.add(g.id); event(d, { kind: 'file-lane-wait', cell: g.id, why }); }
    return !why;
  };
  queue = queue.filter(available);
  hold('file-lane', 'an open PR or a running batch holds the same files', deferred.size);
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
    hold('same-failure', 'another goal already repairs the same failure', twins.length);
    queue = queue.filter(g => !twins.includes(g));
    if (!queue.length) return { outcome: 'none', why: 'waiting for the goal that repairs the same failure' };
  }
  // The open-PR cap is asked last: a goal that waits for a file or for its twin must not hold a slot another repair could use.
  if (queue.some(g => g.kind === 'main-red')) {
    try {
      const active = Object.values(l.goals).filter(g => g.kind === 'main-red' && ['placed', 'ship'].includes(g.status));
      const root = dirname(dirname(d.dir)), { open, stale } = openMainRepairs(d, l, root), cap = repairCap(root);
      // MAIN-RED-FIRST: one goal per test file, then the open-PR cap, then at most running_max at work. A file's second goal takes no slot.
      const working = active.filter(g => g.status === 'placed'), files = new Map(active.map(g => [redFile(g) ?? g.id, g.id]));
      const reds = queue.filter(g => g.kind === 'main-red'), same: Array<{ cell: string; carrier: string }> = [];
      const leads = reds.filter(g => {
        const file = redFile(g) ?? g.id, carrier = files.get(file);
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
      hold('same-failure', 'another goal already repairs the same test file', same.length);
      hold('repair-running', `${max} main repairs may run at once`, later.length);
      queue = queue.filter(g => !wait.has(g.id));
      const front = queue.filter(g => g.kind === 'main-red').length;
      hold('repair-cap', `${open.length} open main-repair PRs${stale ? ` (read ${stale} min ago)` : ''} and ${active.length} running of ${cap} · ${front} goals ahead hold the other slots`, over.size);
    } catch (error) {
      event(d, { kind: 'main-repair-deferred', why: String(error) });
      hold('repairs-unread', 'the open main-repair PRs could not be read', queue.filter(g => g.kind === 'main-red').length);
      queue = queue.filter(g => g.kind !== 'main-red');
    }
    if (!queue.length) return { outcome: 'none', why: 'waiting for a main-repair slot' };
  }
  const proof = pendingProof(d, l);
  const hosts = [...d.ports.hosts(d.policy.placement.purpose)];
  if (proof) hosts.unshift(proof.host);
  const normalized = (h: string) => h.toLowerCase().split('.')[0];
  const unroutable = queue.filter(g => g.askRunId && (!g.askHost || !hosts.some(h => normalized(h) === normalized(g.askHost!) && d.ports.preemptible?.(h) !== true)));
  for (const g of unroutable) {
    const reason = `host ${g.askHost ?? '?'} is not available for fleet placement`;
    g.status = 'failed'; g.progressAt = d.now.toISOString();
    g.why = `${reason} · check fleet host and retry`;
    appendRunLedgerEntry({ runId: g.askRunId!, event: 'fleet-refused', data: { substrate: 'fleet', host: g.askHost ?? null, reason, next: 'check fleet host and retry' } }, runLedgerDir(dirname(dirname(d.dir))));
  }
  if (unroutable.length) {
    saveLedger(d, l);
    queue = queue.filter(g => g.status === 'verified');
    if (!queue.length) return { outcome: 'refused', why: unroutable.map(g => g.why).join(' · ') };
  }
  const gate = foreignPrRights(d);
  const proposalOf = (g: GoalRow): Extract<PushRight, { right: 'proposal' }> | null => { const r = gate.rightOf(g); return r?.right === 'proposal' ? r : null; };
  /** a repair goal the fleet may not take this tick: its PR unread, or refused (carded) */
  const repairBlocked = (g: GoalRow): boolean => repairPrOf(g.id, d.policy) !== null && (gate.rightOf(g) ?? { right: 'refuse' }).right === 'refuse';
  const tried = new Set(queue.flatMap(g => g.triedHosts));
  const held = heldHosts(d, l);   // FLEET-INFRA-FAILURE-NO-ATTEMPT: never place on a host held after a host fault
  // FLEET-HOST-MULTI-BATCH: busy = no batch room left (hostBatchRoom), not «any batch placed». The load guard applies even before the first batch.
  const lightReady = queue.some(g => schedulerRank(d, g) < 3);
  // Without measured host facts a capsule has no size. Such a host keeps the existing mission or child-harness path for every goal.
  const gateOf = (path: ExecutionPath) => bodyGate(Object.values(l.batches), path, d.now, d.policy.environment);
  const subagentsHeld = gateOf('subagent') === 'held';
  const capsuleReady = new Map(hosts.map(h => [h, !subagentsHeld && !d.ports.gateway?.(h) && !!d.ports.batchHost?.(h)]));
  const rooms = new Map(hosts.map(h => {
    const room = hostBatchRoom(d, l, h);
    const light = lightReady ? lightBatchRoom(d, l, h, room.placed) : null;
    return [h, light?.left ? { ...room, cap: light.cap, left: light.left } : room];
  }));
  const eligible = hosts.filter(h => rooms.get(h)!.left > 0 && !held.has(h));
  // A host with no light slot can still have room for a mission.
  const capacities = new Map(eligible.map(host => {
    const light = lightReady && capsuleReady.get(host) ? schedulerCapacity(d, host, 'L0') : null;
    return [host, light?.slots ? light : hostBatchCapacity(d, host)];
  }));
  const lightFull = new Set<string>(), heavyFull = new Set<string>();
  const free = eligible.filter(h => capacities.get(h)!.slots > 0);
  // Why each host took nothing, in admission's own words (overloaded · outside fixed fallback · batch cap …).
  const out = Object.fromEntries(hosts.filter(h => !free.includes(h)).map(h => [h, held.has(h) ? 'held after a host fault' : rooms.get(h)!.why ?? 'no batch slot']));
  if (Object.keys(out).length) event(d, { kind: 'hosts-out', hosts: out });
  if (!free.length) for (const h of hosts) hold('host-room', 'no host has room', queue.length, h);
  if (!free.length) left.goals = repairs.admit(queue);
  if (!free.length) return { outcome: 'none', why: eligible.length ? 'no host has available batch slots' : `no free host for ${d.policy.placement.purpose}` };
  const candidates = free.map(host => ({ host, free: host === proof?.host ? 1 : capacities.get(host)!.slots,
    inflight: rooms.get(host)!.placed, spent: 0, proof: host === proof?.host, tried: tried.has(host),
    idleSpot: !rooms.get(host)!.placed && d.ports.preemptible?.(host) === true }));
  let remaining = stageOrder(queue, d.policy.mix.stageShare, g => g.kind,
    g => longWaiters.has(g.id) || g.rosterRank != null || g.askRunId ? g.id : g.priority);
  remaining = repairs.spread(remaining, 1 - d.policy.mix.featureShare, g => longWaiters.has(g.id) || !!g.askRunId || g.kind === 'main-red');
  const overlap = dispatchOverlap(dirname(dirname(d.dir)));
  const paths = (g: GoalRow) => overlap.files(g, repairPrOf(g.id, d.policy));
  // Within one capsule batch hotFileLanes serializes peers. Across batches reserve the paths until harvest.
  const busy = new Set(overlap.batchPaths);
  for (const g of Object.values(l.goals)) {
    const b = g.batch && l.batches[g.batch];
    if (g.status === 'placed' && b && b.state === 'placed' && takesSlot(b)) for (const f of paths(g)) busy.add(f);   // a placed row without a batch holds no lane (#49139 file-lane retry)
  }
  const overlapFree = (g: GoalRow) => !paths(g).some(f => busy.has(f));
  const laneWaits = () => remaining.filter(g => !overlapFree(g)).length;
  if (!remaining.some(overlapFree)) hold('file-lane', 'an open PR or a running batch holds the same files', deferred.size + remaining.length);
  if (!remaining.some(overlapFree)) return { outcome: 'none', why: 'Shared files reserved until the active batch finishes' };
  const failed: Array<{ host: string; detail: string }> = [];
  const pending: string[] = [];
  const placed: Array<{ host: string; batch: string; goals: number }> = [];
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
  // The HQ relay of a host, asked only when the door's next brain would think there. Shut once = shut for this tick.
  const relayShut = new Map<string, string>();
  const relayFor: MissionBodies['relay'] = host => {
    if (relayPlaced >= d.policy.yield.relayMissionsMax) return { why: `quota ${relayPlaced}/${d.policy.yield.relayMissionsMax}` };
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
  const missionBrain = (g: GoalRow, host: string, native: boolean, relay = relayFor, avoid?: readonly string[]): MissionBrain | { readonly wait: string } => {
    const started = native ? startedBrain(g) : undefined;
    const agent = (native ? g.missionAgent : undefined) ?? started;
    if (d.ports.missionBrain) return d.ports.missionBrain({ host, native, ...(agent ? { agent, named: !!g.missionAgent } : {}),
      relay: !native || !(agent || g.triage || proposalOf(g) || isRepairKind(g.kind, d.policy)),
      ...(avoid?.length ? { avoid } : {}), needs: { work: 'implement', body: 'mission' } }, relay);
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
  let relayPlaced = Object.values(l.batches).filter(b => b.state === 'placed' && usesRelay(b)).length;
  let quotaReported = false;
  const capRead = d.ports.implementationCap?.(+d.now, l);
  const stage = typeof capRead === 'number' ? { cap: capRead, limit: 'stage-table' as const, why: '' } : capRead;
  const stageCap = stage?.cap;
  const runningGoals = Object.values(l.batches).filter(b => b.state === 'placed' && takesSlot(b) && !b.adopted)
    .reduce((n, b) => n + b.goals.length, 0);
  let stageLeft = stageCap === undefined ? Infinity : Math.max(0, Math.floor(stageCap) - runningGoals);
  // Named with its numbers wherever it stops the tick: at the start, or after some launches with hosts still free (12-22 13:27).
  const doorless = new Set<string>(), thoughtless = new Set<string>();   // hosts named for a missing mission door · a missing brain
  const freeHosts = candidates.map(c => c.host);
  // `late` = the time budget ended the tick, not the hosts
  const settle = (late = false) => {
    const waits = remaining.filter(overlapFree);
    const share = waits.filter(g => repairs.key(g));
    const refused = share.length - repairs.admit(share).length;
    hold('file-lane', 'an open PR or a running batch holds the same files', deferred.size + laneWaits());
    hold('repair-share', 'the repair share of this tick is used up', refused);
    const free = waits.length - refused, started = Object.values(l.batches).filter(b => b.at === d.now.toISOString() && b.state === 'placed').reduce((n, b) => n + b.goals.length, 0);
    if (stageLeft <= 0) {
      if (free) event(d, { kind: 'stage-cap-held', stage: 'fleet-impl', limit: stage!.limit, why: stage!.why, cap: stageCap, running: runningGoals, started, waiting: free, hostsFree: candidates.map(c => c.host) });
      hold('stage-cap', `the fleet stage cap ${stageCap} is reached (${stage!.limit} · ${runningGoals} running, ${started} started${stage!.why ? ` · ${stage!.why}` : ''})`, free);
    } else if (late) hold('place-time', `placing used its ${d.policy.placement.placeBudgetSec} s with hosts still free`, free);
    else if (free > left.named()) for (const h of hosts) hold('host-room', 'every host that could take work is full', free, h);
    // A new host moves these goals unless a ceiling or the time stopped the tick, or no host at all found a brain. A missing mission
    // door is that host's own fault: one such fixed host must not hide the demand for the rest.
    const admitted = new Set(repairs.admit(waits));
    if (!freeHosts.every(h => thoughtless.has(h)) && !(stageLeft <= 0 ? stage!.limit === 'ceiling' || stage!.limit === 'unreadable' : late)) left.goals = waits.filter(g => admitted.has(g));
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
  // one batch on `host` with at most `budget` goals → the goals placed (0 = nothing more for this host this tick) · `stop` = the
  // launch failed there (its goals move on to the next host)
  const trialRule = canaryPolicy().trial;
  const versions = versionState(dirname(dirname(d.dir)), Object.values(l.batches));
  const installed = new Map<string, InstalledVersions | null>();
  const placeOne = (host: string, budget: number, next?: string): { goals: number; stop?: true } => {
    if (stageLeft <= 0) return { goals: 0 };
    budget = Math.min(budget, stageLeft);
    const asked = budget;
    if (d.ports.drain?.(host) || d.ports.goingAway?.(host)) {
      hold('host-draining', 'the guardian is draining the host', remaining.length, host);
      return { goals: 0 };
    }
    const gateway = d.ports.gateway?.(host) === true;
    const capsuleShips = gateway || d.ports.preemptible?.(host) === true;
    const hostClass: HostClass = capsuleShips ? 'spot' : 'local';
    // Gateway repairs ship through HQ. Other spot repairs still require a native mission.
    // HARNESS-ASK-FLEET: an ask goal runs alone, as a capsule, only on its planned (non-preemptible) host.
    const proving = host === proof?.host;
    // The gateway image carries its own version, so nothing is chosen there and its work is never refused for it.
    if (!gateway && d.ports.installedVersions && !installed.has(host)) installed.set(host, d.ports.installedVersions(host, versions.good, versions.blocked, trialRule.oldest(d.now)));
    const found = installed.get(host);
    if (found?.stopped) watchVersion(l.versionWatch ??= {}, found.stopped, versions, d.now);
    const pick = found ? chooseVersion(found, versions, Object.values(l.batches)) : undefined;
    if (pick === null) {
      event(d, { kind: 'placement-version-unavailable', host, why: 'Every version installed on this host failed' });
      hold('host-unfit', 'every version installed on the host failed its canary', remaining.length, host);
      return { goals: 0 };
    }
    let pool = remaining.filter(g => (!lightFull.has(host) || schedulerRank(d, g) === 3) && (!heavyFull.has(host) || schedulerRank(d, g) < 3) && (!gateway || schedulerRank(d, g) === 3) && (!g.replacement || normalized(g.replacement.source) !== normalized(host)) && !brainless.has(`${host}/${g.id}`) && overlapFree(g) && (!proving || !repairKey(g, d.policy)) && !gate.blockedKnown(g) &&
      (!g.askRunId || (!capsuleShips && !!g.askHost && normalized(g.askHost) === normalized(host))));
    // A new version starts with a few goals that are easy to undo. None queued = it waits, and the work goes to the last good version.
    const small = pick?.trial ? pool.filter(g => !isRepairKind(g.kind, d.policy) && !g.askRunId && paths(g).length && paths(g).every(f => trialRule.files.some(x => f.startsWith(x) || f.endsWith(x)))) : [];
    // After wait_min one ordinary goal stands in, a new one before a repair: a version nobody tries never brings its fixes to the fleet.
    const waited = pick?.trial ? minutesSince(d.now, watchVersion(l.versionWatch ??= {}, pick.trial.sha, versions, d.now).toISOString()) : 0;
    if (!small.length && pick?.trial && waited >= trialRule.waitMin) {
      const ordinary = pool.filter(g => !g.askRunId), one = ordinary.find(g => !isRepairKind(g.kind, d.policy)) ?? ordinary[0];
      if (one) small.push(one);
    }
    const version = small.length ? pick!.trial! : pick?.version;
    if (small.length) { pool = small; budget = Math.min(budget, trialRule.goalsMax); }
    const first = pool[0];
    const unfit = () => { if (!doorless.has(host) && !thoughtless.has(host) && !lightFull.has(host)) hold('host-unfit', 'the queued work may not run on the host (no GitHub login, native mission door or repair share there)', remaining.length, host); return { goals: 0 }; };
    if (!first) return unfit();
    const ask = !!first.askRunId;
    // Guardian capability evidence decides native vs relay — gating the view on mission_relay
    // here would also hide an authenticated native hand on a preemptible worker (#43622 r9 review).
    const canInspect = !proving && !ask && plan?.run === d.runId && !plan.limited[hostClass] &&
      d.ports.launchMission && d.ports.missionAvailable;
    let decision = canInspect ? doors.get(host) : undefined;
    if (canInspect && !decision) {
      try { decision = gateway ? { door: d.policy.yield.missionRelay ? 'relay' : 'none', why: 'Gateway lease' }
        : d.ports.missionAvailable!(host); }
      catch { decision = { door: 'none', why: 'guardian capability view unavailable' }; }
    }
    const preferredPath = (kind: string, extra = 0): ExecutionPath =>
      kind === 'main-red' ? 'mission' : dispatchPath(plan?.paths[hostClass][kind] ?? 'capsule', count(hostClass, kind) + extra, d.policy.yield.explorationShare);
    // READY-GH-OR-HARVEST: without a GitHub login HQ can publish a new branch from here, but nothing here can push to an existing PR.
    const noLogin = !gateway && d.ports.githubLogin?.(host) === false;
    const eligibleGoals = pool.filter(g => !g.askRunId && (!noLogin || !(g.triage || repairPrOf(g.id, d.policy) || proposalOf(g))) && (!(resumingMission(g) || g.triage || g.missionAgent) || decision?.door === 'native') && (!capsuleShips || !isRepairKind(g.kind, d.policy) ||
      decision?.door === 'native' || (gateway && g.kind === 'land-repair' && !!gate.target(g))));
    // A repair this host cannot start (no native mission door, no brain) never hides the small cells behind it.
    const lead = eligibleGoals.find(g => !isRepairKind(g.kind, d.policy) || !decision || (decision.door === 'native' && !brainless.has(host))) ?? first;
    const light = capsuleReady.get(host) === true && gateOf('subagent') !== 'held' && !ask && !proving && !isRepairKind(lead.kind, d.policy) && !lead.missionAgent && !lead.triage && schedulerRank(d, lead) < 3;
    const level = light ? scheduled(d, lead).level : 'L3';
    const capacity = capacityFor(host, level);
    // The guardian's room admitted this host. The batch formula (load ⊕ test reserve) may still trim a child-harness batch, but not
    // to zero: two measures that disagree left msb1 (room 32) and minim5 (room 2) refused in silence every tick.
    if (light || capacity.memoryMb !== null) budget = Math.min(budget, light || !d.ports.resourceRoom ? capacity.slots : Math.max(1, capacity.slots));
    if (light && level === 'L2b' && d.codeSubagentRoom) {
      const room = d.policy.yield.subagentHostMax - (codeSubagentLoad(l).hosts.get(host) ?? 0);
      if (room <= 0) hold('host-room', 'the host already runs its share of code subagents', pool.filter(g => schedulerRank(d, g) === 2).length, host);
      budget = Math.min(budget, room, d.codeSubagentRoom(), d.policy.yield.subagentBatchMax);
    }
    if (light && budget <= 0) {
      hold('host-room', 'no capsule slot on the host', pool.filter(g => schedulerRank(d, g) < 3).length, host);
      lightFull.add(host);
      return placeOne(host, asked, next);
    }
    const sameLevel = eligibleGoals.filter(g => scheduled(d, g).level === level);
    // The queue carries the shares between batches: a repair at its head brings the other repairs, a small cell its feature share.
    const batchOf = (rows: GoalRow[], size: number) => isRepairKind(lead.kind, d.policy) && rows.includes(lead)
      ? [...rows.filter(g => isRepairKind(g.kind, d.policy)), ...rows.filter(g => !isRepairKind(g.kind, d.policy))].slice(0, size)
      : mixBatch(rows, size, g => !isRepairKind(g.kind, d.policy), d.policy);
    // A subagent batch takes only what the shared order gives this host next, never same-level goals from further back.
    const window = new Set((eligibleGoals.includes(lead) ? eligibleGoals.slice(eligibleGoals.indexOf(lead)) : pool).slice(0, budget));
    const mixed = light ? sameLevel.filter(g => window.has(g)) : ask ? [first] : batchOf(repairs.admit(capsuleReady.get(host) && !proving ? sameLevel : eligibleGoals), gateway ? 1 : budget);
    if (!mixed.length) {
      if (decision) rememberDoor(host, decision);
      return unfit();
    }
    const goals: GoalRow[] = [];
    const explored: string[] = [];
    let executionPath: ExecutionPath = 'capsule';
    // FLEET-ROUTE-MISSION-FIRST (48 h 12-11→12-13: a goal sent as a capsule only because its host had no mission door — relay lease
    // renewal failed · probe failed · missions silent · relay quota · a repair on a relay door — made a PR 2–3 % of the time (618 goals
    // → 15 PRs) and spent an attempt; the same goals as missions 38–63 %). yield.forced_capsule false = such a goal is not placed on
    // this host this tick — it waits for a mission door. Exploration capsules and ask goals are untouched; with no plan for this run
    // (the execution node did not run) or no mission ports, placement is as before.
    const missionFirst = !light && !gateway && !proving && !ask && !d.policy.yield.forcedCapsule && plan?.run === d.runId && !!d.ports.launchMission && !!d.ports.missionAvailable;
    let held = 0;
    for (const g of mixed) {
      if (repairBlocked(g)) continue;
      const canChoose = decision?.door === 'native' || (decision?.door === 'relay' && !isRepairKind(g.kind, d.policy));
      if (missionFirst && !canChoose) { held++; continue; }
      let path: ExecutionPath = light ? 'subagent' : canChoose
        ? preferredPath(g.kind, explored.filter(kind => kind === g.kind).length)
        : 'capsule';
      // FLEET-NO-PUSH-FOREIGN-PR: a proposal has one door — the native mission (its own branch and PR). Never left to the yield
      // draw, or a capsule-preferred kind would skip it every tick.
      if ((resumingMission(g) || g.triage || g.missionAgent || (capsuleShips && isRepairKind(g.kind, d.policy)) || proposalOf(g)) && decision?.door === 'native') path = 'mission';
      if (path === 'capsule' && canChoose && gateOf('capsule') === 'held') path = 'mission';
      if (path === 'mission' && decision?.door === 'relay' && relayPlaced >= d.policy.yield.relayMissionsMax) {
        if (!quotaReported) {
          event(d, { kind: 'execution-inspector', door: 'relay', limited: true, why: 'relay quota', placed: relayPlaced });
          quotaReported = true;
        }
        if (missionFirst) { held++; continue; }
        path = 'capsule';
      } else if (canChoose && !(path === 'mission' && goals.length) && !(proposalOf(g) && path !== 'mission')) {
        explored.push(g.kind);
      }
      // FLEET-NO-PUSH-FOREIGN-PR: a proposal needs the mission door (its own branch · its own PR) — a capsule pushes the PR branch
      if (proposalOf(g) && path !== 'mission') continue;
      if (path === 'mission' && goals.length) break;
      if (path === 'mission' && brainless.has(host) && !(decision?.door === 'native' && (g.missionAgent || startedBrain(g)))) continue;
      goals.push(g);
      executionPath = path;
      if (path === 'mission') break;
    }
    // `held` = goals this host evaluated and left waiting this tick (a goal can be counted again on the next door-less host)
    if (held) { hold('mission-door', 'no mission door on the host', pool.length, host); doorless.add(host); }
    if (held) event(d, { kind: 'execution-inspector', host, hostClass, why: 'forced capsule off — no mission door for these goals',
      door: decision?.door ?? (plan?.limited[hostClass] ? 'limited' : 'uninspected'), held });
    // FLEET-NO-PUSH-FOREIGN-PR: every drawn goal was a repair the fleet may not take here — those now known blocked leave the pool
    // and the host draws again (they never come back, so the draw ends)
    if (!goals.length && mixed.some(g => gate.blockedKnown(g))) {
      hold('repair-refused', 'the PR owner keeps the branch or the PR is unread', remaining.filter(g => gate.blockedKnown(g)).length);
      if (decision) rememberDoor(host, decision);
      return placeOne(host, budget);
    }
    if (!goals.length && !missionFirst) {
      if (decision) rememberDoor(host, decision);
      return unfit();
    }
    let mission: MissionLaunch | undefined;
    let brain: MissionBrain | undefined;
    // The gateway relay runs the brain of its own queue, and a world without a draw leaves the relay worker's own order in place.
    if (executionPath === 'mission' && !gateway && goals[0] && (decision?.door !== 'relay' || d.ports.missionBrain)) {
      const g = goals[0];
      // A trial leaves out the brains that already failed on this version, when another one can start here.
      const failedOn = small.length ? Object.values(l.batches).flatMap(b => b.version?.sha === version?.sha && b.versionFault && b.versionBrain ? [b.versionBrain] : []) : [];
      const other = failedOn.length ? missionBrain(g, host, decision?.door !== 'relay', relayFor, failedOn) : null;
      const choice = other && !('wait' in other) ? other : missionBrain(g, host, decision?.door !== 'relay');
      if ('wait' in choice) {
        // A resumed goal waits alone; otherwise no drawn mission can start here this tick. Goals that need no draw still go.
        brainless.add(decision?.door !== 'relay' && (g.missionAgent || startedBrain(g)) ? `${host}/${g.id}` : host);
        g.brainWait = { at: d.now.toISOString(), host, why: choice.wait };
        brainWait = `${host}: ${choice.wait}`;
        event(d, { kind: 'mission-brain-wait', host, cell: g.id, why: choice.wait });
        hold('brain-wait', 'no brain can start a mission', pool.length, host);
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
      else if (missionFirst) {
        decision = { door: 'none', why: prepared.why };
        event(d, { kind: 'execution-inspector', host, hostClass, why: 'forced capsule off — relay not prepared', held: goals.length });
        goals.length = 0;
        explored.length = 0;
        executionPath = 'capsule';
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
    if (missionFirst && !goals.length) {
      // every goal here waits for a mission door — an ask planned on this host still runs alone, as a capsule (HARNESS-ASK-FLEET)
      const hostAsk = pool.find(g => !!g.askRunId);
      if (decision) rememberDoor(host, decision);
      if (!hostAsk) return held ? { goals: 0 } : unfit();
      goals.push(hostAsk);
      executionPath = 'capsule';
    }
    if (decision) rememberDoor(host, decision);
    const bodyState = gateway || executionPath === 'mission' ? 'open' : gateOf(executionPath);
    if (bodyState === 'held') {
      hold('body-environment', 'this kind of body has no working environment', goals.length, host);
      return { goals: 0 };
    }
    if (bodyState === 'probe') { goals.length = Math.min(goals.length, 1); explored.length = Math.min(explored.length, 1); }
    const resourceBody: PlacementBody = executionPath === 'subagent' ? 'subagent' : gateway ? 'ta-pod' : mission?.agent === ACP_HQ_RELAY ? 'subagent' : mission ? 'codex-mission' : 'child-harness';
    if (d.ports.resourceRoom) {
      const bodies = runningBodies(l, host);
      const { left: free } = d.ports.resourceRoom(host, bodies.length, resourceBody, bodies);
      if (free <= 0) {
        hold('host-room', `no guardian room for a ${resourceBody}`, light ? pool.filter(g => schedulerRank(d, g) < 3).length : pool.length, host);
        if (!light && (heavyFull.has(host) || lightFull.has(host) || !capsuleReady.get(host) || !pool.some(g => schedulerRank(d, g) < 3))) return { goals: 0 };
        (light ? lightFull : heavyFull).add(host);
        return placeOne(host, asked, next);
      }
      if (goals.length > free) {   // each goal is a body with its own RAM and folder: the batch takes what the host still has
        const later = new Set(goals.splice(free).map(g => g.id));
        explored.splice(0, explored.length, ...explored.filter(id => !later.has(id)));
      }
    }
    const thinking = executionPath === 'subagent' && level === 'L2b' ? codeSubagentLoad(l).brains : null;
    const spread: BrainSpread | undefined = thinking ? { busy: [...thinking.keys()], full: [...thinking].filter(([, n]) => n + goals.length > d.policy.yield.subagentBrainMax).map(([id]) => id) } : undefined;
    const pin: CapsulePin = executionPath !== 'mission' ? d.ports.accountPin(host, spread) : { account: null, why: 'mission runtime' };
    if (pin.wait && spread?.full.length) {
      // Every subscription that can think here has its share: these goals wait, and the host may still take heavier work.
      hold('brain-wait', 'every subscription that can think there already has its share of code subagents', goals.length, host);
      event(d, { kind: 'subagent-brain-full', host, cells: goals.map(g => g.id), full: spread.full, why: pin.wait });
      lightFull.add(host);
      return placeOne(host, asked, next);
    }
    if (pin.wait) {
      for (const g of goals) g.brainWait = { at: d.now.toISOString(), host, why: pin.wait };
      brainWait = `${host}: ${pin.wait}`;
      hold('brain-wait', 'no brain can start a capsule', goals.length, host);
      thoughtless.add(host);
      event(d, { kind: 'capsule-brain-wait', host, cells: goals.map(g => g.id), why: pin.wait });
      return { goals: 0 };
    }
    const missionDoor = mission?.agent === ACP_HQ_RELAY ? 'relay' : mission ? 'native' : undefined;
    const noTypecheck = !mission && d.ports.typecheckSlot?.(host) === false;
    const ship = mission ? missionDoor === 'relay' || noLogin : capsuleShips || noTypecheck || noLogin;
    const shipText = (text: string) => shipGoalText(text, d.policy, noTypecheck);
    const batchId = `fc-${d.now.toISOString().replace(/[-:T]/g, '').slice(0, 12)}-${goals.length}${Object.keys(l.batches).length + failed.length}`;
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
    if (!resumed) { hold('checkpoint-wait', 'the lost goal\'s checkpoint could not be seeded on the host', goals.length, host); return { goals: 0 }; }
    const env: Record<string, string> = { ...capsuleLaunchEnv(d.policy, pin, ship), ...relayLaunchEnv(), ...wrapLaunchEnv(goals.map(g => g.id)), ...(noTypecheck ? d.policy.ship.noTypecheckEnv : {}) };
    const scheduler = Object.fromEntries(goals.map(g => {
      const receipt = scheduled(d, g);
      // A host fallback is not a finding about the goal: the next placement may still choose a capsule.
      if (executionPath !== 'subagent' && receipt.level !== 'L3') return [g.id, { ...receipt, level: 'L3' as const }];
      g.isolationLevel = receipt.level;
      g.isolationTags = receipt.level !== 'L3' ? receipt.tags.filter(t => t !== 'size:large') : receipt.tags;
      return [g.id, { ...receipt, memoryMb: schedulerCapacity(d, host, receipt.level).memoryMb }];
    }));
    const batch: BatchRow = { resourceBody, scheduler, ...(version ? { version } : {}), ...(small.length ? { versionTrial: true as const, ...(brain ? { versionBrain: brainKey(brain.payer ?? brain.agent, brain.account) } : {}) } : {}),
      ...(gateway ? { gateway: true as const, gatewayRepair: gate.target(goals[0]!) } : {}),
      ...(proof?.host === host ? { proofRequest: proof.at } : {}),
      id: batchId, host, market, goals: goals.map(g => g.id), at: d.now.toISOString(), state: 'placed',
      account: brain?.account ?? pin.account, executionPath, hostClass, explored, goalKinds: Object.fromEntries(goals.map(g => [g.id, g.kind])),
      repairHeads, ...(Object.keys(proposals).length ? { proposals } : {}), ...(missionDoor ? { missionDoor } : {}), ...(ship ? { ship: true } : {}), ...(pin.brain ? { brain: pin.brain, brainWhy: pin.why, brainPace: pin.pace ?? null } : {}),
      ...(brain ? { brain: { route: brain.agent, payer: brain.payer ?? brain.agent, ...(brain.model ? { model: brain.model } : {}) }, brainWhy: brain.why, brainPace: brain.pace } : {}),
    };
    const reserve = () => {
      const used = reserved.get(host) ?? { memory: 0, cpu: 0 };
      used.memory += (capacity.memoryMb ?? 0) * goals.length; used.cpu += capacity.cpu * goals.length; reserved.set(host, used);
      l.batches[batchId] = batch;
      for (const g of goals) { g.status = 'placed'; g.progressAt = d.now.toISOString(); g.batch = batchId; g.host = host; delete g.brainWait; }
    };
    let r!: { ok: boolean; detail: string };
    const launch = () => {
      if (mission) {
        reserve();
        saveLedger(d, l); // A process loss after dispatch leaves a recoverable host and receipt locator.
        const g = goals[0]!;
        const pr = repairPrOf(g.id, d.policy);
        const proposal = proposalOf(g);
        const full = facts.text(g, resumed[g.id] ?? g.goal ?? '');
        const own = promotedText(g, ship ? shipText(full) : full);
        // FLEET-NO-PUSH-FOREIGN-PR: another seat's PR → the proposal opening and steps · its branch refused by the mission's hook
        const text = proposal && pr ? proposalGoalText(own, pr, proposal, d.policy.foreignPr) : own;
        const guard: PushGuard | null = proposal && pr ? { pr, branch: proposal.branch, owner: proposal.owner, proposal: proposal.proposal, head: proposal.head } : null;
        const hand = pr && !proposal
          ? `Repair PR #${pr}. This worktree merges its PR head into fresh origin/main. If ../conflicts.txt exists, that merge stopped on conflicts in the files it lists and resolving them is part of this repair: keep both sides' intent, \`git add\` each file and finish with \`git commit --no-edit\` (one merge commit, never a rebase). A head that still carries conflict markers is refused. Push the changed head to the actual PR head branch yourself and verify it before reporting.

`
          : '';
        const prompt = g.triage ? text.split('\n## CONTRACT')[0]! : mission.agent === ACP_HQ_RELAY
          ? `${text}\n\nKeep all changes local. Do not push or run gh. HQ opens the PR and the mission worker records its receipt. Include test evidence in your reply and leave the PR number and head to the worker.\n`
          : ship
          ? `${text}\n\nThis host has no GitHub access: commit on a local branch (create one if HEAD is detached), never push and never run gh. HQ pushes the commit and opens the PR. End your final mission reply with this one line (the conductor reads only it): CAPSULE_SHIP ${g.id} branch=<that branch>\n`
          : `${hand}${text}\n\nEnd your final mission reply with this one line (the conductor reads only it): CHILD_RESULT ${g.id} pr=<PR number or none> head=<the PR head commit sha, 40 hex>\n`;
        const greenExit = evidenceCloseInstruction(g);
        const launched = d.ports.launchMission!(host, batchId, overlap.brief(g, pr) + prompt + greenExit, mission, pr, guard, resumed[g.id] ? g.resumedFrom?.branch : undefined,
          gateway ? { id: g.id, files: paths(g), goal: prompt } : undefined, version);
        if (launched.ok) {
          // A receipt is a locator, not proof of running. Keep the reservation even when status is unreadable.
          batch.missionId = launched.id;
          batch.missionVerifiedAt = null;
          let why = 'mission status unavailable';
          try {
            const status = d.ports.readMission?.(host, batchId, batch.missionId);
            if (status && 'status' in status) {
              batch.missionId = status.id ?? batch.missionId;
              if (batch.missionId && (status.status === 'running' || status.status === 'done')) {
                batch.missionVerifiedAt = d.now.toISOString();
                why = `mission ${status.status}`;
              } else why = status.status === 'failed' ? status.summary : 'mission receipt unavailable';
            } else if (status && 'unreachable' in status) why = status.unreachable;
          } catch (e) { why = e instanceof Error ? e.message : String(e); }
          if (!batch.missionVerifiedAt) pending.push(batchId);
          event(d, { kind: 'mission-launch-verify', host, batch: batchId, missionId: batch.missionId,
            verified: !!batch.missionVerifiedAt, why });
          if (batch.missionVerifiedAt && g.kind === 'main-red') g.mainRedLaunchedAt ??= d.now.toISOString();
          r = { ok: true, detail: why };
        }
        else r = launched;
      } else {
        r = d.ports.launch(host, batchId, goals.map(g => {
          const pr = repairPrOf(g.id, d.policy);
          const text = promotedText(g, facts.text(g, resumed[g.id] ?? g.goal ?? ''));
          return { ...batchGoalFromRow(g, overlap.brief(g, pr) + (ship ? shipText(text) : text), pr), files: paths(g), ...(pin.ladder?.length ? { brains: pin.ladder } : {}),
            ...(batch.gatewayRepair ? { gatewayRepair: batch.gatewayRepair } : {}),
            ...(resumed[g.id] ? { base: g.resumedFrom!.branch ?? g.resumedFrom!.head } : {}),
            ...(!pr && (g.attempts > 0 || g.splitTried) ? { pastFailures: g.splitTried ? Math.max(g.attempts, d.policy.placement.retryMax) : g.attempts } : {}) };
        }), env, executionPath === 'subagent' ? 'subagent' : 'child-harness', version);
      }
    };
    try {
      // The version was chosen above: an install that is still being checked never stops a dispatch (exempt = true).
      launchIfOpen(dirname(dirname(d.dir)), launch, host, true, d.policy.placement.launchTimeoutSec);
    } catch (e) { r = { ok: false, detail: e instanceof Error ? e.message : String(e) }; }
    if (!r.ok) {
      if (executionPath === 'mission') {
        batch.state = 'refused';
        batch.finishedAt = d.now.toISOString();
        for (const kind of explored) bump(hostClass, kind);
        for (const g of goals) { g.status = 'verified'; delete g.batch; delete g.host; }
      }
      for (const g of goals) {
        g.triedHosts = [...new Set([...g.triedHosts, host])];
        if (g.askRunId) {
          g.status = 'failed'; g.progressAt = d.now.toISOString();
          g.why = `remote launch refused: ${r.detail} · check fleet host and retry`;
          appendRunLedgerEntry({ runId: g.askRunId, event: 'fleet-refused', data: { substrate: 'fleet', host, reason: r.detail, next: 'check fleet host and retry' } }, runLedgerDir(dirname(dirname(d.dir))));
        }
      }
      remaining = remaining.filter(g => g.status !== 'failed');
      const infra = infraFailureOf(r.detail, d.policy);
      if (infra) holdHost(d, l, host, `launch: ${infra}`);
      failed.push({ host, detail: r.detail.slice(0, 300) });
      for (const g of goals) if (g.replacement) {
        const sent = handoff(d, g.replacement.batch, 'Replacement launch failed');
        event(d, { kind: 'immune-handoff', antigen, cell: g.id, host, sent });
      }
      event(d, { kind: 'launch-failed', host, batch: batchId, detail: r.detail.slice(0, 300), next: next ?? null });
      return { goals: 0, stop: true };
    }
    reserve();
    stageLeft -= goals.length;
    repairs.reserve(goals);
    for (const g of goals) for (const file of paths(g)) busy.add(file);
    for (const g of goals) if (g.why.startsWith('failure-inbox ')) g.inboxLaunchedAt ??= d.now.toISOString();
    if (missionDoor === 'relay') relayPlaced++;
    for (const kind of explored) bump(hostClass, kind);
    for (const g of goals) for (const file of g.files ?? []) running.set(file, batchId);
    remaining = remaining.filter(g => !goals.includes(g) && available(g) && (overlapFree(g) || !deferred.add(g.id)));
    for (const g of goals) if (g.replacement) {
      const { detectedAt, source, memory, batch: previous } = g.replacement;
      event(d, { kind: 'immune-treatment', antigen, detectedAt, source, memory, previous, cell: g.id,
        action: 're-place', host, batch: batchId, mttrMs: +d.now - Date.parse(detectedAt) });
      delete g.replacement;
    }
    if (mission && !batch.missionVerifiedAt) {
      saveLedger(d, l);
      event(d, { kind: 'mission-start-pending', host, batch: batchId, brain: batch.brain, brainWhy: batch.brainWhy, brainPace: batch.brainPace });
      return { goals: goals.length };
    }
    placed.push({ host, batch: batchId, goals: goals.length });
    saveLedger(d, l);
    event(d, { kind: 'placed', host, market, recovered, batch: batchId, executionPath, hostClass, missionDoor, missionId: batch.missionId, goals: goals.map(g => g.id), boards: [...new Set(goals.map(g => g.version))], account: batch.account, pinWhy: pin.why, ...(batch.brain ? { brain: batch.brain, brainWhy: batch.brainWhy, brainPace: batch.brainPace } : {}), ...(pin.env ? { brainEnv: pin.env } : {}), ...(ship ? { ship: 'hq' } : {}),
      ...(failed.length ? { after: failed.map(f => f.host) } : {}) });
    return { goals: goals.length };
  };
  // FLEET-HOST-BY-BRAIN-ROOM (12-22 13:03: the host was chosen by cost alone, then its brain: 8 missions went to the one host whose only
  // brain was a codex login at 1.52 × its pace). 0 = a brain with room there · 1 = only one over pace · 2 = none. Asked once per tick,
  // without preparing a relay (that is the launch's own step).
  const brainRooms = new Map<string, number>();
  const relayPeek: MissionBodies['relay'] = host => {
    const door = d.ports.relayDoor?.(host);
    return door?.door === 'relay' && relayPlaced < d.policy.yield.relayMissionsMax ? { url: host } : { why: door?.why ?? 'relay quota' };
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
  const paid = new Set(costOrder(dirname(dirname(d.dir)), d.now)?.impl);
  while (remaining.length && candidates.length && Date.now() - started <= d.policy.placement.placeBudgetSec * 1000) {
    const small = !!remaining[0] && schedulerRank(d, remaining[0]) < 3, order = (body?: PlacementBody) => fleetOrder(d, l, candidates, body);
    const ready = candidates.some(c => capsuleReady.get(c.host));
    // No host admits the head's body, yet one may admit the other body's goals behind it.
    let offered = order(small && ready ? 'subagent' : undefined);
    if (!offered.length && ready && remaining.some(g => (schedulerRank(d, g) < 3) !== small)) offered = order(small ? undefined : 'subagent');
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
    const [host, next] = ranked;
    if (!host) break;
    const index = candidates.findIndex(c => c.host === host);
    const c = candidates[index]!;
    const r = placeOne(host, paid.delete(host) ? 1 : c.free, next);
    c.free -= r.goals;
    if (r.goals) { c.spent++; c.inflight += d.ports.resourceRoom ? r.goals : 1; c.idleSpot = false; }   // room counts bodies, one per goal
    // A spent stage cap stops the tick, not the host: the host stays listed as free in the event.
    if (stageLeft <= 0) break;
    // The cap at the start of the tick was one body's. With measured room every batch asks again for its own body, so a host full of
    // small cells still gets asked for a repair; it leaves when it takes nothing.
    if (!r.goals || !c.free || (!d.ports.resourceRoom && c.inflight >= rooms.get(host)!.cap)) candidates.splice(index, 1);
  }
  settle(candidates.length > 0 && remaining.length > 0 && Date.now() - started > d.policy.placement.placeBudgetSec * 1000);
  left.started = pending.length;
  saveLedger(d, l);
  if (!placed.length && pending.length) return { outcome: 'none', why: 'Awaiting mission status', pending };
  if (!placed.length && !failed.length && brainWait) return { outcome: 'none', why: brainWait };
  if (!placed.length && !failed.length && candidates.length) return { outcome: 'none', why: 'no eligible fleet capacity' };
  if (placed.length) return { outcome: 'placed', host: placed[0]!.host, batch: placed[0]!.batch, goals: placed.reduce((n, p) => n + p.goals, 0), batches: placed, left: remaining.length + deferred.size, ...(failed.length ? { failed } : {}) };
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

function queuePregate(d: ConductorDeps, l: Ledger, g: GoalRow, cr: ChildResult, queued: number[]): void {
  const pr = cr.pr!;
  g.status = 'done'; g.progressAt = d.now.toISOString(); g.pr = pr;
  if (l.pregates[String(pr)]) return;
  l.pregates[String(pr)] = { pr, cell: cr.cell, world: cr.world, version: g.version, state: 'queued', tried: [], requeues: 0, at: d.now.toISOString() };
  queued.push(pr);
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

export function missionParkScript(goal: string, prefix: string): string {
  return `(set -e
    tmp=$(mktemp -d)
    export GIT_INDEX_FILE="$tmp/index"
    trap 'rm -f "$GIT_INDEX_FILE"; rmdir "$(dirname "$GIT_INDEX_FILE")"' EXIT
    git read-tree HEAD
    git add -A
    head=$(git -c user.name=HEAL -c user.email=heal@invalid commit-tree "$(git write-tree)" -p HEAD -m "checkpoint ${goal}" -m "reason=interruption-notice mission")
    git update-ref ${prefix}${goal} "$head"
    git update-ref "refs/heads/park/${goal}/$(printf %.12s "$head")" "$head")`;
}

/** The minute pull saves snapshots independently, then takes the conductor lock to hand off parked work. */
export function nodeCheckpoint(d: ConductorDeps, noticeHost?: string, lockHeld = false): Out {
  if (!d.checkpoint || !d.ports.fetchCheckpoints) return { outcome: 'none', why: 'no checkpoint policy or port in this world' };
  const l = readLedger(d);
  const s = readCheckpointState(d);
  // An incoming notice bypasses the periodic pull clock only for its host.
  if (noticeHost) delete s.hosts[noticeHost];
  const scope = noticeHost ? { ...l, batches: Object.fromEntries(Object.entries(l.batches).filter(([, b]) => b.host === noticeHost)) } : l;
  for (const b of Object.values(scope.batches)) {
    if (b.state !== 'placed' || b.executionPath !== 'mission' || b.adopted || !d.ports.goingAway?.(b.host)) continue;
    for (const id of b.goals) {
      const saved = s.goals[id];
      if (saved?.host === b.host && saved.step === 'interruption-notice mission' && Date.parse(saved.at) >= Date.parse(b.at)) continue;
      if (!d.ports.parkMission?.(b.host, b.id, id)) event(d, { kind: 'park-failed', host: b.host, cell: id });
    }
  }
  const r = checkpointPass({ ledger: scope, state: s, policy: d.checkpoint.hq, now: d.now,
    ports: { fetchCheckpoints: d.ports.fetchCheckpoints, goingAway: h => d.ports.goingAway?.(h) === true, clock: d.ports.clock } });
  const pruned = pruneCheckpoints(s, l);

  for (const e of r.events) event(d, e);
  // The minute pull can beat the regular harvest. Fence both with the conductor lock.
  const due = Object.values(l.batches).filter(b => (!noticeHost || b.host === noticeHost) && b.state === 'placed' && !b.gateway && !b.adopted && d.ports.drain?.(b.host)?.signal === 'interrupt');
  const pending = (b: BatchRow) => b.goals.filter(id => l.goals[id]?.batch === b.id && l.goals[id]?.status === 'placed');
  const lost = due.flatMap(b => Date.parse(d.ports.drain!(b.host)!.time) > +d.now ? [] :
    pending(b).filter(id => s.goals[id]?.host !== b.host || Date.parse(s.goals[id]!.at) < Date.parse(b.at)));
  s.safety = { ...spotSafety(s.goals, l.goals, d.ports.drain), lost_work: lost.length, missing: lost };
  writeJson(checkpointStatePath(d), s);
  if ((due.length || Object.values(l.goals).some(g => g.status === 'verified' && g.why === 'infra_interrupted')) && (lockHeld || takeLock(d).ok)) try {
    const current = readLedger(d);
    for (const b of due) {
      const row = current.batches[b.id];
      if (row?.state !== 'placed' || row.host !== b.host) continue;
      const notice = d.ports.drain!(b.host)!;
      const beforeDeadline = !notice.voluntary && Date.parse(notice.time) > +d.now;
      if (beforeDeadline && (!noticeHost || !pending(b).every(id => s.goals[id]?.reason?.startsWith('interruption-notice')))) continue;
      if (!pending(b).every(id => s.goals[id]?.host === b.host && Date.parse(s.goals[id]!.at) >= Date.parse(b.at))) {
        event(d, { kind: 'park-missing', batch: b.id, host: b.host });
        if (beforeDeadline || notice.voluntary) continue;
      }
      if (b.executionPath === 'mission' && b.missionId && !d.ports.cancelMission?.(b.host, b.id, b.missionId) && (beforeDeadline || notice.voluntary)) continue;
      event(d, { kind: 'park-handoff', batch: b.id, host: b.host, outcome: 'infra-retry',
        goals: pending(b).map(id => ({ id, head: s.goals[id]?.head, branch: s.goals[id]?.branch })) });
      row.finishedAt = d.now.toISOString();
      row.state = 'lost'; row.lostAt = d.now.toISOString();
      for (const id of b.goals) {
        const g = current.goals[id];
        if (g?.batch !== b.id || g.status !== 'placed') continue;
        g.cls = 'infra'; g.status = 'verified'; g.why = 'infra_interrupted';
        g.triedHosts = [...new Set([...g.triedHosts, b.host])];
      }
    }
    saveLedger(d, current);
    // The checkpoint tick has a different run ID from the original execution plan.
    // A host-scoped interruption notice stays narrow; the next full tick resumes and places.
    if (!noticeHost) {
      if (d.ports.launchMission && Object.values(current.goals).some(g => g.status === 'verified' &&
          g.why === 'infra_interrupted' && current.batches[g.batch ?? '']?.executionPath === 'mission')) nodeExecution(d);
      nodePlace(d);
    }
  } finally { if (!lockHeld) releaseLock(d); }
  return { outcome: r.pulled.length || r.failed.length ? 'ok' : 'none', pulled: r.pulled, failed: r.failed, deferred: r.deferred,
    checkpoints: r.events.filter(e => e.kind !== 'checkpoint-pull-failed').length, pruned };
}

/** A host-fault goal whose lost ship batch has not had a pull since it was lost, still inside hq.resume_wait_min. */
function awaitsCheckpoint(d: ConductorDeps, l: Ledger, g: GoalRow): boolean {
  if (!d.checkpoint || g.cls !== 'infra' || g.why === 'infra_interrupted') return false;
  const b = l.batches[g.batch ?? ''];
  if (!b || b.state !== 'lost' || !keepsCheckpoint(b) || !b.lostAt || minutesSince(d.now, b.lostAt) >= d.checkpoint.hq.resumeWaitMin) return false;
  const pulled = readCheckpointState(d).hosts[b.host]?.pulledAt;
  const wait = !pulled || Date.parse(pulled) < Date.parse(b.lostAt);
  if (wait) event(d, { kind: 'resume-wait', cell: g.id, host: b.host, lostAt: b.lostAt });
  return wait;
}

/** The unfinished files of a body that is replaced by a heavier one: HQ takes them from its host now, before that host cleans up. */
function saveUnfinished(d: ConductorDeps, g: GoalRow): void {
  if (!d.checkpoint || !d.ports.fetchCheckpoints || !g.host) return;
  const r = d.ports.fetchCheckpoints(g.host);
  if (!r.ok) { event(d, { kind: 'checkpoint-pull-failed', host: g.host, cell: g.id, detail: r.detail.slice(0, 200) }); return; }
  const ref = r.refs.find(x => x.goal === g.id); if (!ref) return;
  const s = readCheckpointState(d); s.goals[g.id] = checkpointRow(d.checkpoint.hq, g.host, ref, d.now); writeJson(checkpointStatePath(d), s);
  event(d, { kind: 'checkpoint', host: g.host, cell: g.id, head: ref.head, reason: ref.reason });
}

/** goal id → the resumed goal text for the goals of one placement on `host` (a seed that fails is named and skipped). */
function resumeTexts(d: ConductorDeps, goals: readonly GoalRow[], host: string): Record<string, string> | null {
  const out: Record<string, string> = {};
  if (!d.checkpoint) return out;
  const s = readCheckpointState(d);
  for (const g of goals) {
    if (g.cls === 'infra' && !g.promotion && s.goals[g.id]?.host === host) return null;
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
const NOTHING_TO_SHIP = 'nothing to ship';

/** Every goal waiting to be shipped: HQ fetches the branch, pushes it, opens (or finds) the draft PR → pregate queued like any capsule
 *  PR · a failure is tried again next tick, then carded (`ship.retry_max`). Returns goal → PR number or the failure. */
function shipPending(d: ConductorDeps, l: Ledger, queued: number[], noticeHost?: string): Record<string, string> {
  const out: Record<string, string> = {};
  const clock = d.ports.clock ?? Date.now;
  const start = clock();
  for (const g of Object.values(l.goals).filter(x => x.status === 'ship' && x.ship)) {
    if (noticeHost && g.ship?.host !== noticeHost) continue;
    // FLEET-SPOT-IDLE-LOST-BATCH: no new ship past ship.budget_sec (the rest ship next tick) · each ship is saved as it ends
    if ((clock() - start) / 1000 >= d.policy.ship.budgetSec) { event(d, { kind: 'ship-deferred', cell: g.id, budgetSec: d.policy.ship.budgetSec }); continue; }
    if (Object.keys(out).length) saveLedger(d, l);
    const s = g.ship!;
    const firstLine = (g.goal ?? g.title).trim().split('\n')[0]!.slice(0, 90);
    const mission = s.mission && d.missionHarvest ? s.mission : null;
    const repairLines = g.kind === 'main-red' && /^MAIN-RED-[A-F0-9]{12}$/i.test(g.id) ? ['op-waiver:main-red'] : [];
    const batch = l.batches[g.batch ?? ''];
    const repair = batch?.gatewayRepair;
    const pin = / base=([a-f0-9]{40}) tip=([a-f0-9]{40})$/.exec(g.summary ?? '');
    const pr = repairPrOf(g.id, d.policy);
    const invalid = batch?.gateway && (pr || repair) && (!repair || repair.pr !== pr ||
      repair.head !== batch.repairHeads?.[g.id] || pin?.[1] !== repair.head || mission || g.repairKey);
    const r = invalid ? { ok: false as const, detail: 'Unverified gateway repair target' } : !d.ports.shipToHq ? { ok: false as const, detail: 'no ship port in this world' } : mission ? d.ports.shipToHq({
      host: s.host, branch: s.branch, goalId: g.id, repairKey: g.repairKey, repo: s.repo, draft: !!mission.stackedOn,
      title: fillHarvest(d.missionHarvest!.title, { seat: mission.seat, priority: g.priority.toLowerCase(), cell: g.id, goal: mission.goal ?? g.id, title: g.title }),
      body: [...repairLines, ...(mission.summaryNotices ?? (mission.summaryFirstLine?.includes('질문 미응답') ? [mission.summaryFirstLine] : [])), `칸: ${g.id}`, ...(mission.goal && mission.goal !== g.id ? [`골: ${mission.goal}`] : []), '',
        `Harvested by the HQ fleet conductor (MISSION-AUTO-HARVEST): the ${mission.seat} supervisor mission on ${s.host} ended with commits on \`${s.branch}\`${mission.head ? ` (head ${mission.head.slice(0, 12)})` : ''} that are not in main — HQ pushed it and opened this PR.`,
        ...(mission.stackedOn ? ['', `Stacked on #${mission.stackedOn} — stays a draft until the parent lands.`] : []),
        '', `Cell (${g.version} · ${g.priority}): ${g.title.slice(0, 300)}`,
        ...(mission.summaryFirstLine && !(g.summary ?? '').slice(-300).includes(mission.summaryFirstLine) ? ['', `Mission first line: ${mission.summaryFirstLine}`] : []),
        '', `Mission end: ${(g.summary ?? '').slice(-300)}`, '', 'No shadow mode.', '', '지도 갱신 메모: none'].join('\n'),
    }) : d.ports.shipToHq({
      host: s.host, branch: s.branch, goalId: g.id, repairKey: g.repairKey, ...(s.repo ? { repo: s.repo } : {}),
      ...(batch?.gateway ? { gatewayBatch: batch.id } : {}),
      ...(repair ? { expectedHead: pin?.[2], repair: { ...repair, stillOpen: () => stillAuthorized(d, repair) } } : {}),
      title: `${d.policy.ship.titlePrefix} ${firstLine}`,
      body: [...repairLines, `Shipped by the HQ fleet conductor (SPOT-SHIP-VIA-HQ): capsule goal \`${g.id}\` (${g.version} · ${g.priority}) handed publication to HQ — HQ fetched its branch \`${s.branch}\` and opened this draft.`,
        '', `Cell: ${g.title.slice(0, 300)}`, '', `Done-when: ${g.done.slice(0, 600)}`, '', `Capsule end: ${(g.summary ?? '').slice(-300)}`,
        '', 'DRAFT — the landing train still needs its pregate.', '', '지도 갱신 메모: none'].join('\n'),
    });
    s.at = d.now.toISOString();
    if (!r.ok && r.detail.startsWith(NOTHING_TO_SHIP)) {
      // The capsule named a branch and left no commit on it: its own last answer decides (split, retry, card). `ship` stays, so a card
      // with the same summary is not shipped again.
      s.why = r.detail; g.status = 'autopsy'; out[g.id] = r.detail;
      event(d, { kind: 'hq-ship-empty', cell: g.id, host: s.host, branch: s.branch, detail: r.detail });
      continue;
    }
    if (!r.ok && hqFault(d, r.detail, `${g.id} (${s.host}:${s.branch})`, { kind: 'hq-ship-held', cell: g.id, host: s.host, branch: s.branch, tries: s.tries })) {
      s.why = r.detail.slice(0, 300); out[g.id] = `held: ${s.why}`;
      continue;
    }
    s.tries += 1;
    const outcome = updateShippedOutcome(batch, g.id, r, s.branch);
    if (outcome) event(d, { kind: 'harvest-outcome-updated', batch: batch!.id, outcome });
    if (r.ok) {
      s.pr = r.pr; s.head = r.head; delete s.why;
      const existing = l.pregates[String(r.pr)];
      if (repair && existing && existing.head !== r.head && ['red', 'error', 'handled'].includes(existing.state))
        delete l.pregates[String(r.pr)];
      const isCell = isCellGoal(d, g);
      queuePregate(d, l, g, { id: g.id, pr: r.pr, head: r.head, world: isCell ? g.world : null, cell: isCell ? g.id : null }, queued);
      const row = l.pregates[String(r.pr)];
      if (mission && row && !row.lane) row.lane = {
        priority: g.priority,
        ...(mission.stackedOn ? { stackedOn: mission.stackedOn } : {}),
        ...(r.created ? (mission.stackedOn ? { openedStackedDraft: true } : { readiedByHarvest: true }) : {}),
      };
      recordOutput(l, g, r.pr, r.head, !!repair);
      event(d, { kind: 'hq-shipped', cell: g.id, host: s.host, branch: s.branch, pr: r.pr, head: r.head });
      out[g.id] = `#${r.pr}`;
      continue;
    }
    s.why = r.detail.slice(0, 300);
    event(d, { kind: 'hq-ship-failed', cell: g.id, host: s.host, branch: s.branch, tries: s.tries, detail: s.why });
    if (s.tries >= d.policy.ship.retryMax) {
      g.status = 'card'; g.cls = 'hq-ship'; g.why = `hq-ship failed ${s.tries}× · ${s.why}`;
      // MISSION-HARVEST-LANDED-BY-COMMIT C2: a mission result that is not in main and cannot be shipped goes to the seat that launched it
      // with where it lies (host · checkout · branch · commit) — never left as «landed», never lost without a word
      if (mission) {
        const goal = mission.goal ?? g.id;
        const mailed = d.ports.mail(`mission-stranded:${mission.batch ?? g.id}:${mission.head ?? s.branch}`, d.policy.cards.from, mission.seat,
          `[FLEET-CONDUCTOR · stranded mission result] ${goal}${goal !== g.id ? ` (cell ${g.id})` : ''} · ${g.version} — commit ${mission.head ?? '(unread)'} on ${s.host}:${s.repo ?? '?'} branch ${s.branch} is not in main and could not be shipped (${s.tries}× · ${s.why}). Push it and open its PR by hand, or relaunch.`);
        event(d, { kind: 'mission-harvest-stranded', batch: mission.batch ?? null, goal, cell: g.id, host: s.host, repo: s.repo ?? null, branch: s.branch, head: mission.head ?? null, seat: mission.seat, why: s.why, mailed });
      }
    }
    out[g.id] = `failed: ${s.why}`;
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
const LIVE_GOAL: readonly GoalStatus[] = ['routed', 'written', 'verified', 'placed', 'autopsy', 'ship'];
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
 *  a provider that never worked. A mission that failed on its own merits, or thought through the HQ relay, teaches the door nothing. */
function missionBrainRan(d: ConductorDeps, b: BatchRow, m: { status: 'done' | 'failed'; agent?: string; tried?: readonly MissionTry[] }): void {
  const ran = m.tried?.at(-1)?.body ?? m.agent;
  if (!ran) return;
  b.brainRan = ran;
  if (m.status === 'done') versionWorked(d, b);
  const provider = Object.values(loadBrainDoorPolicy().policy?.providers ?? {}).find(p => p.mission === ran)?.usage;
  const fault = m.status === 'failed' && d.missionHarvest ? relaunchVerdict({ status: m.status, tried: m.tried ?? [], relaunches: 0 }, d.missionHarvest) : null;
  if (!provider) return;
  const own = { route: `mission:${ran}`, payer: provider };
  // The provider's own fault is not the brain's work; any other end is — also when it thought through the HQ relay.
  if (!fault) try { d.ports.brainWorked?.(b.host, own, m.status === 'done' ? { ok: true } : { ok: false, error: 'the mission ended without its goal' }); } catch { /* never blocks harvest */ }
  if (b.missionDoor === 'relay' || (m.status === 'failed' && !fault)) return;
  try {
    d.ports.brainReport?.(b.host, { route: `mission:${ran}`, payer: provider, ...(b.account && ran === b.brain?.route ? { account: b.account } : {}) },
      m.status === 'done' ? { ok: true } : { ok: false, error: fault!.reason.slice(-300) });
  } catch { /* the report never blocks harvest */ }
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
  g.summary = m.summary.slice(-600);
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

export function nodeHarvest(d: ConductorDeps, noticeHost?: string): Out {
  const l = readLedger(d);
  // FLEET-NO-PUSH-FOREIGN-PR: an owner comment that failed on an earlier harvest is posted now (once — `commented` keeps it so)
  if (!noticeHost) for (const b of Object.values(l.batches)) for (const [id, p] of Object.entries(b.proposals ?? {})) {
    if (p.proposalPr && !l.proposalSweep?.rows[p.proposalPr]?.closed && p.commented === false && postProposalComment(d, p, b.repairHeads?.[id] ?? '')) event(d, { kind: 'foreign-pr-comment-retried', cell: id, pr: p.pr });
  }
  const batchYields: Array<ReturnType<typeof batchYield>> = [];
  const harvested: string[] = []; const failures: string[] = []; const refused: string[] = []; const queued: number[] = [];
  if (!noticeHost) adoptMissions(d, l);
  else for (const r of Object.values(l.pregates)) {
    if (r.state === 'running' && r.host === noticeHost) interruptPregate(d, r);
  }
  // A carded goal whose stored summary already names the PR its graph opened (harvested before graphOpenedPrOf) is a result, not a card.
  if (!noticeHost) for (const g of Object.values(l.goals).filter(x => x.status === 'carded' && x.summary)) {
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
  if (!noticeHost) renewLeases(d, l);
  /** A new body may start only when the old one is known to be gone. */
  const mayStillRun = (b: BatchRow): boolean => {
    const why = oldBodyUnconfirmed(d, b);
    if (why) event(d, { kind: 'old-body-unconfirmed', batch: b.id, host: b.host, goals: b.goals, why });
    return why !== null;
  };
  for (const b of Object.values(l.batches).filter(x => x.state === 'placed')) {
    if (noticeHost && (b.host !== noticeHost || b.executionPath === 'mission' || b.adopted)) continue;
    if (!noticeHost && !b.gateway && !b.adopted && d.ports.drain?.(b.host)?.signal === 'interrupt') continue; // checkpoint owns this handoff
    if (b.adopted) {
      harvestAdopted(d, l, b, harvested);
      if (b.state === 'harvested') {
        b.outcomes = harvestOutcomes(b, l.goals, b.goals.map(id => ({ id, state: l.goals[id]?.status === 'done' ? 'done' : 'failed', summary: l.goals[id]?.summary ?? '' })), d.policy, d.now);
        event(d, { kind: 'batch-harvested', batch: b.id, host: b.host, envelopes: b.outcomes.length, outcomes: b.outcomes });
      }
      continue;
    }   // MISSION-AUTO-HARVEST: a supervisor's mission
    // FLEET-SPOT-IDLE-LOST-BATCH: the host left the placement purpose (a reclaimed spot) long ago — the batch is gone with it; its goals
    // are placed again without an attempt (a host fault) and the host is never read again
    if (!b.gateway && live && !live.has(b.host) && minutesSince(d.now, b.at) > d.policy.placement.lostAfterMin &&
        !(b.proofRequest && d.ports.proofAllowed?.(b.host))) {
      if (mayStillRun(b)) continue;
      b.state = 'lost'; b.finishedAt = b.lostAt = d.now.toISOString();
      b.outcomes = harvestOutcomes(b, l.goals, [], d.policy, d.now, 'host lost before envelope collection');
      event(d, { kind: 'batch-harvested', batch: b.id, host: b.host, envelopes: 0, outcomes: b.outcomes });
      if (b.executionPath === 'mission') b.finishedAt = d.now.toISOString();
      for (const id of b.goals) { const g = l.goals[id]; if (g && g.status === 'placed' && g.batch === b.id) infraRequeue(d, l, g, b.host, 'host gone from placement'); }
      event(d, { kind: 'batch-lost', batch: b.id, host: b.host, ageMin: Math.round(minutesSince(d.now, b.at)) });
      continue;
    }
    let text: ReturnType<ConductorPorts['readBatch']>;
    if (b.executionPath === 'mission' && !b.gateway) {
      const mission = d.ports.readMission?.(b.host, b.id, b.missionId) ?? { unreachable: 'mission status port unavailable' };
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
        delete b.silentTicks;
        if (minutesSince(d.now, b.at) < d.policy.yield.missionDeadlineMin) continue;
        if (!d.ports.cancelMission?.(b.host, b.id, b.missionId)) {
          event(d, { kind: 'mission-cancel-deferred', host: b.host, batch: b.id, missionId: b.missionId });
          continue;
        }
        event(d, { kind: 'mission-cancelled', host: b.host, batch: b.id, why: 'mission deadline exceeded' });
        text = JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: b.goals[0], state: 'failed', summary: 'mission deadline exceeded' }] });
      } else {
        // The mission named its PR and HQ itself could not read GitHub: the work stays with the batch until HQ can (12-22: 13 PRs in one
        // hour became failed goals; at 20:00 four more, behind a rate limit).
        const claimed = mission.status === 'done' ? missionResult(mission.summary, b, b.goals[0]!) : null;
        if (claimed?.pr && prUnread(d, b, b.goals[0]!, claimed.pr, views)) continue;
        missionBrainRan(d, b, mission);
        text = JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: b.goals[0], state: mission.status, summary: mission.summary }] });
      }
    } else text = d.ports.readBatch(b.host, b.id, b.gateway);
    if (noticeHost) {
      const result = typeof text === 'string' && parseBatchOut(text);
      if (!result) continue;
      const completed = result.envelopes.filter(e => e.state === 'done' && b.goals.includes(e.id)
        && l.goals[e.id]?.batch === b.id && l.goals[e.id]?.status === 'placed');
      if (!completed.length) continue;
      // Keep unfinished lanes on the original batch so checkpointPass still owns their work.
      text = JSON.stringify({ envelopes: completed });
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
        replacements++;
        if (infraRequeue(d, l, g, b.host, antigen) === 'verified') {
          g.replacement = { source: b.host, batch: b.id, detectedAt, memory: guard.memory };
        } else signal('Infrastructure retries exhausted');
        event(d, { kind: 'batch-lost', antigen, batch: b.id, host: b.host, detectedAt, memory: guard.memory });
        continue;
      }
      if (mayStillRun(b)) continue;
      b.state = 'lost'; b.finishedAt = b.lostAt = d.now.toISOString();
      b.outcomes = harvestOutcomes(b, l.goals, [], d.policy, d.now, 'host lost before envelope collection');
      event(d, { kind: 'batch-harvested', batch: b.id, host: b.host, envelopes: 0, outcomes: b.outcomes });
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
      b.outcomes = harvestOutcomes(b, l.goals, [], d.policy, d.now, 'batch output unreadable');
      event(d, { kind: 'batch-harvested', batch: b.id, host: b.host, envelopes: 0, outcomes: b.outcomes });
      for (const id of b.goals) { const g = l.goals[id]; if (g) { g.status = 'card'; g.why = `batch ${b.id} output unreadable`; } }
      event(d, { kind: 'batch-unreadable', batch: b.id, host: b.host });
      continue;
    }
    // BODY-ENVIRONMENT-ERROR: nothing was measured about these goals — no attempt, no yield row, one alert a day per kind of body. A
    // subagent goal goes on in a heavier body; a mission starts from the pad's own shell, so there the pad is what is wrong.
    const environment = environmentErrors(b, died, out.envelopes, d.policy.environment);
    if (environment.size) {
      const [id0, why0] = [...environment][0]!;
      for (const [id, why] of environment) {
        delete b.goalKinds?.[id]; delete b.scheduler?.[id];
        const g = l.goals[id]; if (!g || g.batch !== b.id || g.status !== 'placed') continue;
        if (b.executionPath === 'subagent') g.isolationLevel = 'L3';
        if (died !== null && !g.triedHosts.includes(b.host)) g.triedHosts.push(b.host);
        g.status = 'verified'; g.cls = 'environment'; g.progressAt = d.now.toISOString();
        g.why = `environment error on ${b.host}: ${why} — waits to be placed again (attempt not counted)`;
      }
      if (b.executionPath === 'mission') holdHost(d, l, b.host, `environment: ${why0}`);
      else if (died !== null) faults.push({ batch: b, why: died, known: false }); // judged with the host's other batches below
      const body = b.executionPath === 'capsule' ? 'child harness' : b.executionPath ?? 'fleet';
      event(d, { kind: 'environment-error', batch: b.id, host: b.host, body, goals: [...environment.keys()], why: why0,
        said: (died ?? out.envelopes.find(e => e.id === id0)?.summary ?? '').slice(0, 300) });
      d.ports.mail?.(`fleet-environment:${body}:${d.now.toISOString().slice(0, 10)}`, d.policy.cards.from, d.policy.cards.to, `[FLEET-CONDUCTOR] ${environment.size} ${body} goal(s) on ${b.host} had no working environment (${b.id} · ${id0}: ${why0}) — not counted; the launch path of that body needs a repair`);
      if (environment.size === b.goals.length) {
        b.state = 'refused'; b.finishedAt = d.now.toISOString(); refused.push(b.id);
        b.outcomes = harvestOutcomes(b, l.goals, out.envelopes, d.policy, d.now, died ?? undefined, environment);
        event(d, { kind: 'batch-harvested', batch: b.id, host: b.host, envelopes: out.envelopes.length, outcomes: b.outcomes });
        continue;
      }
    }
    // FLEET-SLOTS0-WITH-ENVELOPES (OP 12-12 20:0x KST): the batch plan may read slots 0 at start (load from the host's other batch) and
    // still launch every lane — aws2 fc-202612120945-101591 «slots 0 · launched 10 of 10 · failed 10» · fc-202612120737-11547 «slots 0 ·
    // launched 1 of 1» ran 160 min. Those were read as «nothing ran»: 11 goals re-placed with their results dropped and aws2 held
    // 11 times. Nothing ran only when every envelope is `refused` (or none was written); a launched lane is harvested like any batch.
    if (out.slots === 0 && out.envelopes.every(e => e.state === 'refused')) {   // the host had no slot — nothing ran: place the same goals again on the next host
      b.state = 'refused'; b.finishedAt = d.now.toISOString(); refused.push(b.id);
      b.outcomes = harvestOutcomes(b, l.goals, out.envelopes, d.policy, d.now, died ?? 'no envelope: batch refused');
      event(d, { kind: 'batch-harvested', batch: b.id, host: b.host, envelopes: out.envelopes.length, outcomes: b.outcomes });
      // FLEET-INFRA-FAILURE-NO-ATTEMPT · FLEET-SPOT-IDLE-LOST-BATCH: a host with no slot is the host's state, never the goal's — no
      // attempt is spent (12-06 mbp refused 4 batches in 2 h at load 0.8/core, each one burning an attempt of 6 goals) and the host
      // leaves placement for infra_failure.host_cooldown_min, so the next tick places on a host with room
      const hostFault = died !== null ? infraFailureOf(died, d.policy) : null;
      const infra = hostFault ?? died ?? 'no slots';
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
        } else infraRequeue(d, l, g, b.host, infra, false);
      }
      if (!prelaunch) faults.push({ batch: b, why: infra, known: hostFault !== null });
      if (prelaunch) event(d, { kind: 'batch-died-prelaunch', batch: b.id, host: b.host });
      // The host's own words, so «refused» can be read without opening the host (12-22: 14 child-harness batches refused with no reason written).
      const said = died ?? out.envelopes.find(e => e.summary)?.summary ?? 'no slot and no words from the host';
      event(d, { kind: 'batch-refused', batch: b.id, host: b.host, body: b.executionPath ?? 'capsule', why: said.slice(0, 300) });
      continue;
    }
    b.state = 'harvested'; b.finishedAt = d.now.toISOString(); harvested.push(b.id);
    const rawEnvelopes: unknown[] = died === null ? JSON.parse((text as string).slice((text as string).indexOf('{'))).envelopes : [];
    const completed = completedGoals(d, b.goals.flatMap(id => l.goals[id] ? [l.goals[id]!] : []));
    const seen = new Set<string>();
    const yieldRows: Array<{ pr: number | null; summary: string }> = [];
    for (const e of out.envelopes) {
      const g = l.goals[e.id];
      if (!g || g.batch !== b.id || !b.goals.includes(e.id) || seen.has(e.id)) continue;
      seen.add(e.id);
      if (environment.has(e.id)) continue;
      const measured = (rawEnvelopes.find(x => x && typeof x === 'object' && (x as { id?: unknown }).id === e.id) as { measurement?: { rss_mb?: number; minutes?: number } } | undefined)?.measurement;
      const allocation = b.scheduler?.[e.id];
      if (allocation && measured && Number.isFinite(measured.rss_mb) && measured.rss_mb! >= 0 && Number.isFinite(measured.minutes) && measured.minutes! >= 0) {
        allocation.memoryMb = measured.rss_mb!; allocation.hours = measured.minutes! / 60;
      }
      if (e.summary.includes('repair-diff-refused')) {
        const { recordFailure } = require('../failure-inbox/index.js') as typeof import('../failure-inbox/index.js');
        recordFailure(e.summary.replace(/\s+/g, ' '), { by: 'fleet-conductor', ref: e.id }, dirname(dirname(d.dir)), +d.now);
      }
      const yieldRow: { pr: number | null; summary: string } = { pr: null, summary: e.summary };
      if (!g.triage) yieldRows.push(yieldRow);
      if (g.askRunId) {
        const raw = rawEnvelopes.find(x => x && typeof x === 'object' && (x as { id?: unknown }).id === e.id);
        recordAskEnvelope(runLedgerDir(dirname(dirname(d.dir))), g, b.id, b.host, (raw ?? e) as Record<string, unknown>);
      }
      g.stage = e.stage; g.reason = e.reason; g.owner = e.owner;
      reportMission(dirname(dirname(d.dir)), b.missionId ?? b.id, d.now, e.summary);
      g.summary = e.summary.slice(-600);
      if (e.state !== 'done' && takeSplit(d, l, g, rawEnvelopes.find(x => x && typeof x === 'object' && (x as { id?: unknown }).id === e.id))) continue;
      // An inbox test already green on main ends with a measured receipt, without a placeholder PR.
      const green = /^CHILD_RESULT (\S+) pr=none test-green ([a-f0-9]{40}) ([1-9]\d*) pass 0 fail$/.exec(e.summary.trim().split('\n').at(-1) ?? '');
      if (evidenceClose(g, e) && green) {
        g.greenReceipt = 'test green ' + green[2] + ' ' + green[3] + ' pass 0 fail';
        g.status = 'done';
        g.progressAt = d.now.toISOString();
        event(d, { kind: 'failure-test-green', goal: g.id, evidence: g.greenReceipt });
        continue;
      }
      if (completed.has(g.id) && !childResultOf(e.summary)?.pr) {
        g.status = 'done'; g.progressAt = d.now.toISOString();
        g.why = `not opened: ${completed.get(g.id)}`;
        continue;
      }
      if (toldBuilt(d, g, e)) continue;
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
        : childResultOf(e.summary) ?? graphOpenedPrOf(e.summary, g, isCellGoal(d, g));
      const repairPr = repairPrOf(g.id, d.policy);
      if (e.state === 'done' && cr?.pr) yieldRow.pr = cr.pr;
      // FLEET-NO-PUSH-FOREIGN-PR: a proposal ends in its own draft PR on the owner's branch. The owner's PR keeps its head (checked
      // here: a moved head is reported, never hidden), gets one comment and no pregate from the fleet.
      const proposal = b.proposals?.[g.id];
      if (proposal) {
        const baseline = b.repairHeads?.[g.id];
        const owner = d.ports.prView(proposal.pr);
        if (owner && baseline && owner.head !== baseline) {
          event(d, { kind: 'foreign-pr-head-moved', cell: g.id, pr: proposal.pr, from: baseline, to: owner.head, batch: b.id });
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
          continue;
        }
        g.summary = `${UNREAD_PR}${g.summary}`;
      }
      // SPOT-SHIP-VIA-HQ: no PR from a preemptible host is the contract there — its branch is shipped by HQ below
      if ((b.gateway || b.executionPath !== 'mission' || (b.ship && b.missionDoor === 'native')) && markShip(d, g, b.host, b.gateway || b.ship, e.body ?? e.measurement?.driver)) { event(d, { kind: 'ship-found', cell: g.id, host: b.host, branch: g.ship!.branch, state: e.state }); continue; }
      const kept = b.executionPath === 'mission' && !b.gateway && !repairPr ? refusedShipment(e.summary, d.policy) : null;
      if (kept) {
        g.status = 'ship'; g.ship = { host: b.host, ...kept, tries: 0 };
        event(d, { kind: 'ship-found', cell: g.id, host: b.host, branch: kept.branch, state: e.state, from: 'refused-shipment' });
        continue;
      }
      if (!g.failureHistory) { g.failureHistory = []; g.failureHistoryComplete = g.attempts === 0; }
      g.failureHistory.push(g.summary);
      g.status = 'autopsy'; failures.push(g.id);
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
      yieldRows.push({ pr: null, summary: g.summary });
      g.status = 'autopsy';
      failures.push(id);
    }
    b.outcomes = harvestOutcomes(b, l.goals, out.envelopes, d.policy, d.now, undefined, environment);
    // CAPSULE-BRAIN-BY-DOOR: every capsule tells the host's brain door how its brain went (the door classifies the error —
    // a task that failed on its own merits holds nothing · a missing key holds that brain on that host)
    if (b.brain && !b.brain.relay && b.executionPath !== 'mission' && d.ports.brainReport) for (const e of out.envelopes) {
      try { d.ports.brainReport(b.host, ranBrain(b.brain, e.brainRan), e.state === 'done' ? { ok: true } : { ok: false, error: e.summary.slice(-300) }); } catch { /* the report never blocks harvest */ }
    }
    // BRAIN-BY-NEEDS: the success rate counts only a brain the worker's receipt names and the catalog knows (a fixture brain is neither).
    if (b.brain && b.executionPath !== 'mission' && d.ports.brainWorked) for (const e of out.envelopes) {
      const ran = workedBrain(b.brain, e.brainRan);
      if (ran) try { d.ports.brainWorked(b.host, ran, e.state === 'done' ? { ok: true } : { ok: false, error: e.summary.slice(-300) }); } catch { /* never blocks harvest */ }
    }
    // FLEET-SCAFFOLD-PR-FILTER: the batch reports its yield — usable PRs / goals (scaffold-only = no PR · scaffold-partial draft = not usable)
    if (b.goals.every(id => l.goals[id]?.triage)) continue;
    const y = batchYield(yieldRows);
    batchYields.push(y);
    event(d, { kind: 'batch-harvested', batch: b.id, host: b.host, ...(b.executionPath === 'mission' ? { brain: b.brain, brainRan: b.brainRan } : {}), envelopes: out.envelopes.length,
      aborts: fleetAbortRows(out.envelopes), outcomes: b.outcomes, goals: y.goals, usablePrs: y.usable, scaffold: y.scaffold, scaffoldPartial: y.partial, yield: y.ratio });
  }
  // One failed launch is not a dead host: 828a sat out 20 min (12-22 13:57) for one of its eight batches while the other seven delivered.
  // A named host fault (disk, ssh, git) still holds it, whatever the others did.
  for (const { batch, why, known } of faults) {
    const works = !known && Object.values(l.batches).some(o => o.id !== batch.id && o.host === batch.host && o.state === 'harvested' && (o.finishedAt ?? '') >= batch.at);
    if (works) event(d, { kind: 'host-fault-not-held', host: batch.host, batch: batch.id, why });
    else holdHost(d, l, batch.host, `infra: ${why}`);
  }
  settleTrials(d, l);
  saveLedger(d, l);   // FLEET-SPOT-IDLE-LOST-BATCH: what was harvested is kept even if a ship below outruns the node's bound
  if (!noticeHost) reclaimUnreadPrs(d, l, queued);
  const shipped = shipPending(d, l, queued, noticeHost);
  saveLedger(d, l);
  if (noticeHost) return { outcome: 'ok', harvested, shipped };
  sweepProposals(d, l, () => saveLedger(d, l), row => event(d, row));
  if (l.proposalSweep) saveLedger(d, l);
  const yieldTotal = batchYields.reduce((a, y) => ({ goals: a.goals + y.goals, usable: a.usable + y.usable, scaffold: a.scaffold + y.scaffold, partial: a.partial + y.partial }), { goals: 0, usable: 0, scaffold: 0, partial: 0 });
  const out = { harvested, refused, failures, queued, ...(Object.keys(shipped).length ? { shipped } : {}),
    ...(yieldTotal.goals ? { yield: { ...yieldTotal, ratio: Math.round((yieldTotal.usable / yieldTotal.goals) * 1000) / 1000 } } : {}) };
  return failures.length ? { outcome: 'failures', ...out } : harvested.length || refused.length ? { outcome: 'ok', ...out } : { outcome: 'none', ...out };
}

// ── autopsy ─────────────────────────────────────────────────────────────────────────────────────────────────────────
export function nodeAutopsy(d: ConductorDeps): Out {
  const l = readLedger(d);
  const decided: Record<string, string> = {};
  for (const g of Object.values(l.goals).filter(x => x.status === 'autopsy')) {
    const promoted = escalation(d, g);
    if (promoted) {
      const receipt = l.batches[g.batch ?? '']?.scheduler?.[g.id];
      if (receipt) receipt.escalated = true;
      const from = g.isolationLevel; g.isolationLevel = promoted;
      g.promotion = promotionOf(g, from!, promoted); saveUnfinished(d, g);
      decided[g.id] = infraRequeue(d, l, g, null, `isolation-insufficient ${from} → ${promoted}`);
      event(d, { kind: 'isolation-escalation', cell: g.id, from, to: promoted, attempts: g.attempts }); continue;
    }
    delete g.promotion;
    // FLEET-INFRA-FAILURE-NO-ATTEMPT: a host fault first — never an attempt, never an autopsy class
    const content = contentFailure(g.summary ?? '');
    const infra = content ? null : infraFailureOf(g.summary ?? '', d.policy);
    if (infra) { decided[g.id] = `infra→${infraRequeue(d, l, g, g.host ?? null, infra)}`; continue; }
    const c = classifyEnvelope(g.summary ?? '', d.policy, g);
    if (content && c.action !== 'retry') g.attempts += 1;
    g.cls = c.cls;
    if (c.organ) event(d, { kind: 'organ-evidence', organ: c.organ, cell: g.id, owner: g.owner, cls: c.cls, summary: (g.summary ?? '').slice(-200) });
    if (c.action === 'repair' && c.pr && handToRepair(d, l, g, c.pr, c.cls)) { decided[g.id] = `${c.cls}→repair #${c.pr}`; continue; }
    // FLEET-DECOMPOSE-FLEET-FAILURES: the child's own «needs-decompose» verdict → the split placement now (never the same goal again)
    // FLEET-GOAL-PREREQ-GATE: the verdict names an earlier cell that is not on main → wait for it (a split would meet the same wall)
    if (d.policy.autopsy.splitNow.includes(c.cls) && recordPrereqs(d, l, g)) { decided[g.id] = `${c.cls}→prerequisite`; continue; }
    if (d.policy.autopsy.splitNow.includes(c.cls) && splitsWhenSpent(d, g, c.cls)) { decided[g.id] = `${c.cls}→split`; continue; }
    if (c.action === 'retry' && g.attempts < d.policy.placement.retryMax) {
      g.attempts += 1;
      g.progressAt = d.now.toISOString();
      // LAUNCH-REFUSED-REWRITE: the stored text was what the host refused — the write node writes it again (template ⊕ cell contract)
      // REAUTHOR-INHERITS-GOAL-CONTRACT: the refused text's contract stays on the row · re-authorings spent in total → a card
      if (d.policy.autopsyRewriteOnRetry.includes(c.cls)) {
        const kept = dropGoalText(d, g, true);
        if (kept) { g.status = 'routed'; event(d, { kind: 'rewrite-on-retry', cell: g.id, cls: c.cls, contract: kept.contract, reauthors: g.reauthors }); }
        else { g.status = 'card'; g.why = `${c.cls} · re-authorings spent (autopsy.reauthor_max)`; }
      }
      else g.status = 'verified';
    }
    else if (splitsWhenSpent(d, g, c.cls)) { decided[g.id] = `${c.cls}→split`; continue; }
    else if (c.action === 'retry' || c.action === 'human' || c.action === 'repair') { g.status = 'card'; g.why = `${c.cls}${c.action === 'retry' ? ' · retries spent' : ''}`; }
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

function routePregateRed(
  d: ConductorDeps, l: Ledger, r: PregateRow, lastLine: string, ioTimeout: () => number, checkBudget: () => void,
): void {
  const boardKind = r.version ? pregateBoardKind(d.policy, r.version) : 'checklist';
  if (!d.ports.pregateRedEvidence || (boardKind === 'checklist' && !d.ports.addPregateRepair) || !r.host || r.repairCell) return;
  const ref = readPregateRed(lastLine);
  const evidence = ref && d.ports.pregateRedEvidence(r.pr, r.host, ref.path, ioTimeout());
  const kind = ref && evidence && classifyPregateRed(ref.digest, evidence.receipt, evidence.focused, r.pr, r.head);
  if (!ref || !kind || kind === 'unreadable') {
    event(d, { kind: 'pregate-red-evidence-unavailable', pr: r.pr, host: r.host, head: r.head });
    return;
  }
  if (kind === 'timeout-only') {
    if (r.requeues < d.policy.pregate.requeueMax) { r.state = 'queued'; r.requeues += 1; r.timeoutRetry = true; }
    else { r.state = 'error'; r.why = 'Bun test timeout retry budget exhausted'; }
    event(d, { kind: 'pregate-red-timeouts', pr: r.pr, host: r.host, state: r.state, requeues: r.requeues });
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
  if (pr.head !== r.head) {
    r.state = 'queued'; r.head = pr.head; r.tried = []; r.requeues = 0;
    event(d, { kind: 'pregate-red-head-moved', pr: r.pr, head: pr.head });
    return;
  }

  // The board kind decides the writer: an elan version is no checklist board (`checklist add` refused it «체크리스트 판이 아니다: elan» every tick).
  if (!boardKind) {
    r.state = 'error'; r.why = `Pregate RED repair refused: unknown board kind for version «${r.version}»`;
    event(d, { kind: 'pregate-red-repair-refused', pr: r.pr, head: r.head, version: r.version, why: r.why });
    return;
  }
  try {
    checkBudget();
    if (boardKind === 'elan') {
      const { idPrefix, priority } = loadRepairCellPolicy().cell;
      const id = `${idPrefix}${r.pr}`;
      const done = `Fix the sealed pregate failure on PR #${r.pr} and obtain a green pregate on its new head`;
      const prior = l.goals[id];
      if (!prior || ['failed', 'card', 'carded', 'done'].includes(prior.status)) {
        l.goals[id] = { id, version: r.version!, kind: kindOf(id, d.policy), world: worldOf(id, d.policy), priority, title: `Repair pregate RED on PR #${r.pr}`, done,
          route: 'goal', why: `Sealed RED at ${r.head} on ${r.host}`, status: 'routed', attempts: prior?.attempts ?? 0, at: d.now.toISOString(), triedHosts: [],
          repairHead: r.head ?? undefined, contract: repairCellContract(id, r.pr, 'pregate-red', done) };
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
      body: `Sealed RED at ${r.head} on ${r.host}. Receipt: ${ref.path}`,
      source: `PR #${r.pr}`, contract: repairCellContract(id, r.pr, 'pregate-red', doneCriterion),
      doneProof: { universe: 'test', command: `eln sim run supervisors/GOAL-${id}-PROOF --cell ${id}` },
      origin: { by: 'generator', generator: 'fleet-conductor', purpose: 'work' },
    }, checkBudget) ?? version;
    r.repairCell = id;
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

export function nodePregate(d: ConductorDeps): Out {
  const clock = d.pregateClock ?? (() => performance.now());
  const startedAt = clock();
  const policy = parseYaml(readFileSync(fleetConductorPolicyPath(), 'utf8')) as {
    pregate_tick_budget_ms: number;
    pregate_tick_io_timeout_ms: number;
  };
  const { pregate_tick_budget_ms: budgetMs, pregate_tick_io_timeout_ms: ioTimeoutMs } = policy;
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
  const l = readLedger(d);
  const rows = Object.values(l.pregates);
  const finished: Record<string, string> = {};
  const started: Record<string, string> = {};
  const queued = () => rows.filter(r => r.state === 'queued').sort((a, b) => a.pr - b.pr);
  const polling = [
    ...rows.filter(r => r.state === 'red' && !r.repairCell),
    ...rows.filter(r => r.state === 'running'),
  ];
  const resume = polling.findIndex(r => r.pr === l.pregateNextPoll);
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
    const repair = (lastLine: string) => {
      try { routePregateRed(d, l, r, lastLine, ioTimeout, remainingTime); }
      catch (e) {
        if (!(e instanceof PregateTickExpired)) throw e;
      }
    };
    if (r.state === 'red') {
      const result = d.ports.pregatePoll(r.pr);
      if (result) repair(result.lastLine);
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
    if (r.state === 'red') repair(res.lastLine);
    finished[String(r.pr)] = `${v.verdict}→${r.state}`;
    // the verdict's own why (infra red, timeout, …) is the transition's audit trail — it lives on the event, while the
    // row's why is repurposed below by placement to say the current state (which host it now runs on, or the wait reason)
    event(d, { kind: 'pregate-done', pr: r.pr, host: r.host, rc: res.rc, verdict: v.verdict, state: r.state, why: v.why });
    if (clock() >= deadline && r.state === 'red' && !r.repairCell) {
      return partial([...polls.slice(index), ...queued()], polls[index + 1]?.pr ?? r.pr);
    }
  }
  delete l.pregateNextPoll;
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
  const running: Record<string, number> = {};
  for (const r of rows.filter(x => x.state === 'running' && x.host)) running[r.host!] = (running[r.host!] ?? 0) + 1;
  for (const [index, r] of waiting.entries()) {
    if (clock() >= deadline) return partial(waiting.slice(index));
    // Once a retry round is spent, reuse earlier hosts while still avoiding the host that just timed out.
    const available = r.timeoutRetry ? eligible.filter(h => h !== r.host) : eligible;
    if (available.length && available.every(h => r.tried.includes(h))) r.tried = [];
    const host = nextPregateHost(available, r.tried, running, facts);
    if (!host) { r.why = `waiting: ${available.filter(h => !r.tried.includes(h)).map(h => `${h} ${pregateRoom(h, running[h] ?? 0, facts[h]).why}`).join(' · ') || 'no eligible untried gate host'}`; continue; }
    r.why = pregateRoom(host, running[host] ?? 0, facts[host]).why;
    event(d, { kind: 'pregate-placement', pr: r.pr, host, why: r.why });
    const s = d.ports.pregateStart(r.pr, host);
    r.tried = [...r.tried, host];
    if (!s.ok) { event(d, { kind: 'pregate-start-failed', pr: r.pr, host, detail: s.detail.slice(0, 200) }); continue; }
    r.state = 'running'; r.host = host; r.startedAt = d.now.toISOString();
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
    const next = item ? evidenceDone(item.doneCriterion ?? '', r.cell, r.world, r.pr, d.policy, cellContractOf(item)) : null;
    if (!item || (next !== null && !d.ports.boardSet(r.cell, r.version, next))) return false;
    if (!r.cell.startsWith('SCENE-AUTHOR-')) return true;
    // Only the generated binding can name another cell. Never parse the quoted contract text.
    const binding = /^judge-scene-author (\S+) (\S+)$/mu.exec(item.source ?? '');
    if (!binding || sceneAuthorId(binding[1]!, binding[2]!) !== r.cell ||
        cellContractOf(item)?.core[0]?.proof.ref !== binding[2]) return false;
    return d.ports.evidenceAdd?.(r.version, binding[1]!, `Scene ${binding[2]} · pull/${r.pr}`) ?? false;
  };
  const merged: number[] = [];
  for (const r of Object.values(l.pregates).filter(x => x.state === 'pass' || x.state === 'merged')) {
    // FLEET-PREGATE-MERGED-IS-DONE: a merged PR is done — the cell's evidence line, no ready, no requeue
    if (r.state !== 'merged' && d.policy.pregate.doneStates.includes('MERGED') && d.ports.mergedOnMain?.(r.pr)) r.state = 'merged';
    const view = r.state === 'merged' ? null : d.ports.prView(r.pr);
    if (r.state === 'merged' || (view && d.policy.pregate.doneStates.includes(view.state))) {
      const evidence = await evidenceFor(r);
      if (!evidence && r.cell?.startsWith('SCENE-AUTHOR-')) { skipped[String(r.pr)] = 'Scene evidence pending — retry next tick'; continue; }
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
      const old = readEnvelope(hr.paths, r.pr);
      const env = old?.head === view.head ? old : { pr: r.pr, head: view.head, at: d.now.toISOString(), cell: r.cell, receipt,
        missing: [...(receipt ? [] : ['receipt-row']), 'floor', 'review', ...(r.cell ? [] : ['contract'])] };
      if (env !== old) { writeEnvelope(hr.paths, env); appendHarvestRow(hr.paths, { at: env.at, event: 'envelope', harvester: 'fleet', pr: r.pr, head: view.head, cell: r.cell, missing: env.missing }); }
      const c = claimHarvest(hr.paths, { pr: r.pr, head: view.head, by: 'fleet' }, d.now.getTime(), hr.policy);
      if (!c.granted) {
        // the row stays `pass`: when the shell's lease runs out (a failed shell) the fleet claims it on a later tick
        skipped[String(r.pr)] = `harvest route: ${c.owner} owns — ${c.why}`;
        r.why = `harvest route: ${c.owner} owns — ${c.why}`.slice(0, 200);
        event(d, { kind: 'harvest-route', pr: r.pr, owner: c.owner, why: c.why });
        continue;
      }
    }
    const readied = view.isDraft ? d.ports.prReady(r.pr) : false;
    if (view.isDraft && !readied) { skipped[String(r.pr)] = 'gh pr ready failed — next tick'; continue; }
    if (readied && r.lane) {
      delete r.lane.openedStackedDraft;
      r.lane.readiedByHarvest = true;
      saveLedger(d, l); // persist before evidence or lane writes can fail
    }
    if (hr) {
      const env = readEnvelope(hr.paths, r.pr);
      if (env?.head === view.head) writeEnvelope(hr.paths, { ...env, readiedAt: d.now.toISOString() });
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
export function nodeReport(d: Omit<ConductorDeps, 'ports'>): Out {
  const l = readLedger(d);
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
  const line = { ts: d.now.toISOString(), run: d.runId, claimFreeze: tickFreeze(d), goals: count(Object.values(l.goals)), batches: count(Object.values(l.batches)),
    ...(l.proposalSweep?.counts ? { proposals: l.proposalSweep.counts } : {}),
    pregates: count(Object.values(l.pregates)), ...(pregateFailure ? { pregateFailure } : {}) };
  writeJson(join(d.dir, 'last.json'), line);
  let placedNow: number | null = null;
  // FLEET-YIELD-KPI: the funnel → the owner's agent home (its agent.yaml kpis read it · a write failure never fails the report)
  try {
    const evText = existsSync(join(d.dir, 'events.jsonl')) ? readFileSync(join(d.dir, 'events.jsonl'), 'utf8') : '';
    const events = evText.split('\n').flatMap(x => { try { return x.trim() ? [JSON.parse(x) as { run?: string; ts?: string; kind?: string; batch?: string; envelopes?: number }] : []; } catch { return []; } });
    placedNow = events.filter(e => e.run === d.runId && e.kind === 'placed').length;
    const funnel = fleetYield({ events, batches: l.batches, goals: l.goals, pregates: Object.values(l.pregates) }, d.policy, d.now);
    writeJson(join(d.dir, 'last-tick.json'), {
      ...line, ...funnel, kpiLine: `fleet_goals_to_pr_ratio ${funnel.kpi.goals_to_pr_ratio ?? 'unknown'}`,
    });
    writeJson(join(dirname(d.dir), d.policy.yield.home, d.policy.yield.file), {
      ...funnel,
      by_execution: executionYield(Object.values(l.batches), yieldSince(d)),
    });
  } catch { /* the KPI stays at its last value — unmeasured past its age */ }
  const held = readJson<{ run?: string } | null>(lockPath(d), null);
  if (held?.run === d.runId) rmSync(lockPath(d), { force: true });
  return { outcome: 'ok', ...line, placedNow };
}

export async function runConductorNode(command: string, d: ConductorDeps): Promise<Out> {
  switch (command) {
    case 'read': return nodeRead(d);
    case 'route': return nodeRoute(d);
    case 'write': return nodeWrite(d);
    case 'verify': return nodeVerify(d);
    case 'execution': return nodeExecution(d);
    case 'place': return nodePlace(d);
    case 'harvest': await d.ports.prepareActivity?.(); return nodeHarvest(d);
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
      const started = Date.now(), out = nodeCheckpoint(d);
      if (!d.ports.endedBodies || !d.checkpoint) return out;
      const seen = noticeEndedBodies({ ...d, staleMin: d.policy.lock.staleMin }, Object.values(readLedger(d).batches), d.ports.endedBodies, () => Date.now() - started < d.checkpoint!.hq.budgetSec * 1000);
      if (seen.ended.length) event(d, { kind: 'body-ended', batches: seen.ended });
      return { ...out, ...seen };
    }   // SPOT-WORK-CHECKPOINT-TO-HQ ⊕ body-ended.ts: its own trigger (graphs/triggers/spot-checkpoint.yaml)
    default: return { outcome: 'error', error: `unknown fleet-conductor node: ${command}` };
  }
}

/** Walk the graph YAML's own edges in process (sims): entry → node (recipe cmd:fleet-conductor-<command>) → outcome edge →
 *  … → a terminal. Returns the path. The trigger registry runs the same file through the graph runner in live. */
export async function walkConductorGraph(d: ConductorDeps, graphPath = fleetConductorGraphPath()): Promise<{ path: string[]; outcomes: string[]; terminal: string }> {
  const g = parseYaml(readFileSync(graphPath, 'utf8')) as { entry_node: string; terminal_nodes: string[];
    nodes: Array<{ node_id: string; recipe?: string; max_visits: number }>; edges: Array<{ from: string; map: Record<string, string> }> };
  const path: string[] = []; const outcomes: string[] = []; const visits: Record<string, number> = {};
  let cur = g.entry_node;
  while (!g.terminal_nodes.includes(cur)) {
    const node = g.nodes.find(n => n.node_id === cur);
    if (!node) throw new Error(`fleet-conductor graph: no node ${cur}`);
    visits[cur] = (visits[cur] ?? 0) + 1;
    if (visits[cur]! > node.max_visits) throw new Error(`fleet-conductor graph: ${cur} over max_visits`);
    const cmd = /^cmd:fleet-conductor-([a-z]+)$/.exec(node.recipe ?? '')?.[1];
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

/** SPOT-SHIP-VIA-HQ live port: `git fetch <host>:<fleet checkout> +refs/heads/<branch>:<fetch_ref_prefix><goal>` over ssh (HQ's own ssh
 *  alias · BatchMode) → `git push <remote> <head>:refs/heads/<branch>` (never forced · a non-fast-forward is a failure, not an
 *  overwrite) → the open PR of that branch, else `gh pr create --draft` — all with HQ's own git remote and gh (the gh door). */
export function liveShipToHq(input: { gatewayBatch?: string; host: string; branch: string; goalId: string; title: string; body: string; expectedHead?: string; repo?: string; draft?: boolean; repairKey?: string;
  repair?: { pr: number; branch: string; head: string; stillOpen: () => boolean  } }, policy: FleetConductorPolicy, cwd: string,
  gh?: typeof import('../../git-fs/gh-cli.js').runGhCliWithResult):
  { ok: true; pr: number; head: string; url?: string; created?: boolean } | { ok: false; detail: string } {
  const sh = policy.ship;
  if (!SAFE.test(input.host) || !SAFE.test(input.goalId) || !/^[A-Za-z0-9._/-]+$/.test(input.branch) || input.branch.includes('..')) return { ok: false, detail: 'unsafe host, goal or branch' };
  const git = (args: string[], env: Record<string, string> = {}) => spawnSync('git', args, { cwd, encoding: 'utf8', timeout: sh.timeoutSec * 1000, env: { ...process.env, ...env } });
  const why = (step: string, r: ReturnType<typeof git>): string => `${step}: ${String(r.stderr || r.error || `exit ${r.status}${r.signal ? ` signal ${r.signal}` : ''}`).trim().split('\n').slice(-2).join(' ').slice(0, 240)}`;
  const ref = `${sh.fetchRefPrefix}${input.goalId}`;
  // MISSION-AUTO-HARVEST: a supervisor mission ships from its own checkout on the host (a worktree of the host's repo)
  if (input.repo !== undefined && (!/^~?[A-Za-z0-9._/-]+$/.test(input.repo) || input.repo.includes('..'))) return { ok: false, detail: 'unsafe repo path' };
  const repo = (input.repo ?? policy.placement.remoteRepo).replace(/^~\//, '');
  if (input.gatewayBatch && (!SAFE.test(input.gatewayBatch) || input.branch !== 'OP/spot-' + input.gatewayBatch))
    return { ok: false, detail: 'Mismatched gateway branch' };
  const f = input.gatewayBatch ? git(['update-ref', ref, 'refs/spot/verified/' + input.gatewayBatch])
    : git(['fetch', '-q', `${input.host}:${repo}`, `+refs/heads/${input.branch}:${ref}`], { GIT_SSH_COMMAND: sh.gitSsh });
  if (f.status !== 0) return { ok: false, detail: why('fetch', f) };
  const head = String(git(['rev-parse', '--verify', `${ref}^{commit}`]).stdout ?? '').trim();
  if (!/^[0-9a-f]{40}$/.test(head)) return { ok: false, detail: `fetch: ${ref} is not a commit` };
  if (input.expectedHead && head !== input.expectedHead) return { ok: false, detail: 'fetch: branch head changed before HQ shipping' };
  if (input.repairKey) {
    try {
      const io = repairIo(cwd, input.title);
      const result = publishRepair(input.repairKey, input.body, { ...io, push(branch, prior) {
        if (prior) io.check(prior);
        const pushed = git(['push', '-q', sh.remote, head + ':refs/heads/' + branch]);
        if (pushed.status !== 0) throw Error(why('repair push', pushed));
        return head;
      } }, repairCap());
      return { ok: true, pr: result.pr, head };
    } catch (error) { return { ok: false, detail: String(error) }; }
  }
  const repair = input.repair;
  if (repair) {
    if (!input.expectedHead || head === repair.head || git(['merge-base', '--is-ancestor', repair.head, head]).status !== 0)
      return { ok: false, detail: 'repair does not extend the bundled head' };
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
      return push.status === 0 ? { ok: true, pr: repair.pr, head } : { ok: false, detail: why('push', push) };
    } finally { rmSync(hooks, { recursive: true, force: true }); }
  }
  // A capsule that ended «needs-decompose» still named its branch: three such branches stood at the main they were cut from (12-22).
  const mainRef = `${sh.fetchRefPrefix}base/${sh.base}`;
  if (git(['fetch', '-q', '--no-tags', '--refmap=', sh.remote, `+refs/heads/${sh.base}:${mainRef}`]).status === 0
    && git(['merge-base', '--is-ancestor', head, mainRef]).status === 0) return { ok: false, detail: `${NOTHING_TO_SHIP}: ${input.branch} at ${head.slice(0, 12)} has no commit that ${sh.base} lacks` };
  const p = git(['push', '-q', sh.remote, `${head}:refs/heads/${input.branch}`]);
  if (p.status !== 0) return { ok: false, detail: why('push', p) };
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { runGhCliWithResult } = require('../../git-fs/gh-cli.js') as typeof import('../../git-fs/gh-cli.js');
  const open = (gh ?? runGhCliWithResult)(['pr', 'list', '--head', input.branch, '--state', 'open', '--json', 'number,url', '--limit', '1'], { cwd });
  // #46686 r1 rule 3: an answer that is not a PR list (or a failed call) is never «no PR yet» — a second PR for the branch is not opened
  const found = openPrNumberOf(open.ok, open.stdout.toString('utf8'), String(open.stderr ?? ''));
  if (found !== null && typeof found === 'object') return { ok: false, detail: found.error };
  if (found !== null) {
    let url: string | undefined;
    try { const u = (JSON.parse(open.stdout.toString('utf8')) as Array<{ url?: unknown }>)[0]?.url; url = typeof u === 'string' ? u : undefined; } catch { url = undefined; }
    return { ok: true, pr: found, head, url };
  }
  const made = (gh ?? runGhCliWithResult)(['pr', 'create', ...(input.draft === false ? [] : ['--draft']), '--base', sh.base, '--head', input.branch, '--title', input.title, '--body', input.body,
    ...sh.labels.flatMap(x => ['--label', x])], { cwd });
  // «a pull request for branch … already exists: <url>» (a snapshot that had not seen it yet) is that PR, not a failure
  const text = `${made.stdout.toString('utf8')}\n${made.stderr?.toString('utf8') ?? ''}`;
  const url = /(https?:\/\/[^\s]+\/pull\/(\d+))/.exec(text);
  if (!url || !(made.ok || /already exists/.test(text))) return { ok: false, detail: `pr create: ${text.trim().slice(0, 240)}` };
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
    { cwd, encoding: 'utf8', timeout: sh.timeoutSec * 1000, env: { ...process.env, GIT_NO_LAZY_FETCH: '1' } });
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
    const own = git(['log', '-p', '--diff-merges=first-parent', ...quiet, `${base}..${input.head}`]);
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
      return !!io && requestReview(io, { pr, head, since, actor: 'fleet-conductor', via: 'other', reason: since ? 'proposal adopted' : 'moved-during-adopt' }).ok;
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
export function hostRouteReady(policy: FleetConductorPolicy): NonNullable<MissionBodies['ready']> {
  const seen = new Map<string, string | null | undefined>();
  const { sshArgv, spawnMaxBufferBytes, account } = policy.placement;
  return (host, c) => {
    const key = `${host}/${c.id}`;
    if (!seen.has(key)) {
      const [ssh, ...args] = sshArgvFor(sshArgv, false);
      seen.set(key, SAFE.test(host) ? capsuleReady({ host, route: c.id, ...(c.accounts[0] ? { account: { env: account.env, name: c.accounts[0] } } : {}), path: missionPathEnv }, script => {
        const r = spawnSync(ssh!, [...args, host, script], { encoding: 'utf8', maxBuffer: spawnMaxBufferBytes, timeout: policy.missionDoor.probeTimeoutSec * 1000 });
        return r.status === 0 ? String(r.stdout) : null;
      }) : 'unsafe worker host');
    }
    return seen.get(key);
  };
}

/** CAPSULE-BRAIN-BY-DOOR (live): the same `implement` ask as a mission, with a capsule's doors on this host — the host's own logins
 *  and keys, or an HQ relay session. `probe` = the tick's readiness probe (binary · login). */
export function liveCapsulePin(policy: FleetConductorPolicy, host: string, spot = false, probe = hostBodyProbe(policy), ready = hostRouteReady(policy), spread?: BrainSpread): CapsulePin {
  const pl = policy.placement;
  /* eslint-disable @typescript-eslint/no-require-imports */
  const { livePick } = require('../resource-facts/llm-pick.js') as typeof import('../resource-facts/llm-pick.js');
  const rf = require('../resource-facts/index.js') as typeof import('../resource-facts/index.js');
  const { isBodyName } = require('../body-login/index.js') as typeof import('../body-login/index.js');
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
  const spotBackend = (require('../../llm/brain-relay/policy.js') as typeof import('../../llm/brain-relay/policy.js')).liveRelayPolicy().policy.spotKey?.backend; // eslint-disable-line @typescript-eslint/no-require-imports
  const thinkWith = (shun: readonly string[]) => missionBrainFor(door, { backends: liveRelayBackends(door).filter(b => !preemptible || spot || !spotBackend || b.id === spotBackend), hqHost: here,
    relay: () => relay?.url ? { url: relay.url } : { why: relay?.why ?? 'not the spot provider' },
    ready,
    probe: (h, agent) => isBodyName(agent) ? probe(h, agent) : keyReady(h, agent, here),
    // Any account the route allows and that is signed in on the host may think; which one is the brain door's choice, not the first that fits.
    account: (_h, _provider, account) => { const p = livePick({ use, provider: pl.account.provider, account, host }); return p.verdict !== 'refused' ? null : `${account} cannot think there: ${p.why}`; },
  }, { host, native: !preemptible, relay: !!relay, capsule: true, avoid: shun, needs: { work: 'implement', body: 'capsule' } });
  const other = spread?.busy.length ? thinkWith([...spread.busy, ...spread.full]) : null, brain = other && !('wait' in other) ? other : thinkWith(spread?.full ?? []);
  if (spread?.full.length && 'wait' in brain) return { account: null, why: brain.wait, wait: brain.wait };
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
export function liveDeps(ctx: NodeContext, override: { readonly policy?: FleetConductorPolicy; readonly hostHoldReason?: (host: string) => string | null } = {}): ConductorDeps {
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
  const routeReady = hostRouteReady(policy);
  let checkpoint: SpotCheckpointPolicy | undefined;
  try { checkpoint = loadSpotCheckpointPolicy(spotCheckpointPolicyPath(REPO)); } catch { checkpoint = undefined; }   // no policy = no pull, no resume
  let goalSize: CoreEdgeSplitPolicy | undefined;
  try { goalSize = loadGoalSizePolicy(); } catch { goalSize = undefined; }   // no policy = goals are written whole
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
  const remote = (host: string, cmd: string, timeoutSec: number, input?: string) => {
    if (gateway(host)) throw Error('Gateway workers do not accept SSH');
    const [ssh, ...args] = sshArgvFor(pl.sshArgv, input !== undefined);
    return spawnSync(ssh!, [...args, host, cmd], { input, encoding: 'utf8', maxBuffer: policy.placement.spawnMaxBufferBytes, timeout: timeoutSec * 1000 });
  };
  let captured: ReturnType<typeof captureCurrentUniverse> | undefined;
  const missionPath = (batchId: string) => remoteHomePath(`${pl.remoteWork}/${batchId}`);
  const missionIdValid = (id: string | undefined): id is string => !!id && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id);
  const heldLaunchReason = (host: string): { ok: false; notStarted: true; detail: string } | null => {
    if (override.hostHoldReason) {
      const why = override.hostHoldReason(host);
      if (why) return { ok: false, notStarted: true, detail: `host ${host} is held: ${why}` };
    }
    const lHold = readJson<Ledger | null>(join(dir, 'ledger.json'), null)?.hostHolds?.[host];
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
  let prFault: string | null = null;   // why the last PR read failed
  const ports: ConductorPorts = {
    openRepairs: () => repairIo(at(policy.ship.cwd)).open(),
    mergedOnMain: mergedOnMain(stateRoot, gitAt(cwd)),
    mergedFiles: mergedFiles(stateRoot, gitAt(cwd)),
    ...liveGoalFactPorts(stateRoot),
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
    closeProposal: pr => editProposal(pr, 'state=closed'),
    proposalGit: (args, expected) => expected ? pushProposal(proposalGit, args, expected) : proposalGit(args),
    ...proposalLedgerPorts(stateRoot, seatState, policy),
    boards: (lookahead) => {
      try { return fleetBoards(lookahead); } catch (e) { return { error: e instanceof Error ? e.message : String(e) }; }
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
    roster: () => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const wp = require('../work-pull/index.js') as typeof import('../work-pull/index.js');
      const ledger = wp.readRoster(stateRoot);
      return ledger?.cells.length ? ledger.cells : undefined;
    },
    crossStatus: () => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { crossVersionStatusMap } = require('../../release-loop/feature-store.js') as typeof import('../../release-loop/feature-store.js');
      return crossVersionStatusMap();
    },
    implementationCap: (now, ledger) => liveFleetSlots({ now, stateRoot, inflight: fleetInflight(ledger) }),
    authorCap: now => liveAuthorSlots({ now, stateRoot })?.cap ?? null,
    authorSignal: row => recordStageSignal(row, { path: stageSignalsPath(stateRoot) }),
    ...(goalSize ? { cellAdd: (cell: EdgeCell) => liveCellAdd(cell, goalSize!, {
      spawn: (bin, args, o) => { const r = spawnSync(bin, [...args], { encoding: 'utf8', cwd: REPO, maxBuffer: policy.placement.spawnMaxBufferBytes, timeout: o.timeoutMs, env: o.env }); return { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` }; },
      writeTemp: (name, text) => { const p = join(dir, 'edge-cells', name); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, text); return p; },
    }) } : {}),
    // CELL-CLAIM-BLOCKS-FLEET-PICK C2: the claims' (and hands') live leases — one read of the lease ledger per call
    cellLeases: () => liveCellLeases(stateRoot),
    mainScenes: () => liveMainScenes(cwd, policy),
    // DSP-KPI-PICKABLE-HONEST: the same snapshot, but unread = null (never an empty list standing in for «no open PR»)
    openPrsStrict: () => {
      try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { readOpenPrSnapshotFile } = require('../gh-governor/open-pr-snapshot.js') as typeof import('../gh-governor/open-pr-snapshot.js');
        const snap = readOpenPrSnapshotFile(stateRoot, { slug: null, cwd: REPO });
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
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { readOpenPrSnapshotFile } = require('../gh-governor/open-pr-snapshot.js') as typeof import('../gh-governor/open-pr-snapshot.js');
        const file = readOpenPrSnapshotFile(stateRoot, { slug: null, cwd: REPO });
        if (!file) throw new Error(`open PR snapshot: source failed (${e instanceof Error ? e.message.slice(0, 120) : String(e).slice(0, 120)}) and no snapshot file`);
        return file.prs as readonly OpenPrLike[];
      }
    },
    openPrs: () => {
      // the governed shared snapshot (kit/gh-governor: fresh within its ttl — one refresher per host refreshes an older file), so the
      // place node's check right before a launch sees a PR opened since the read node · unreadable → the file as it is
      try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { snapshotOpenPrSource } = require('../work-pull/open-pr-pages.js') as typeof import('../work-pull/open-pr-pages.js');
        return snapshotOpenPrSource(REPO) as readonly OpenPrLike[];
      } catch {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { readOpenPrSnapshotFile } = require('../gh-governor/open-pr-snapshot.js') as typeof import('../gh-governor/open-pr-snapshot.js');
        return readOpenPrSnapshotFile(stateRoot, { slug: null, cwd: REPO })?.prs ?? [];
      }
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
        place ??= gatePlacement(Date.now(), undefined, stateRoot);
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
    batchHost: (host) => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const rf = require('../resource-facts/index.js') as typeof import('../resource-facts/index.js');
      return batchHostFromFact(rf.resourceFacts().hosts.find(h => h.host === host));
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
    accountPin: (host, spread) => liveCapsulePin(policy, host, !!gateway(host), missionReady, routeReady, spread),
    brainReport: (host, brain, result) => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const live = require('../brain-door/live.js') as typeof import('../brain-door/live.js');
      live.liveBrainDoor().report({ host, candidate: { id: brain.route, provider: brain.payer, ...(brain.account ? { account: brain.account } : {}) }, result, consumer: 'fleet-capsule' });
    },
    brainWorked: (host, brain, result) => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const live = require('../brain-door/live.js') as typeof import('../brain-door/live.js');
      live.liveBrainDoor().worked({ host, candidate: { id: brain.route, provider: brain.payer, ...(brain.account ? { account: brain.account } : {}) }, work: 'implement', result, consumer: 'fleet' });
    },
    resourceRoom: (host, inflight, body, bodies) => fleetResourceRoom(host, inflight, body, Date.now(), stateRoot, undefined, undefined, bodies),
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
      const url = capsuleRelayFacts().url;
      if (!url) return { ok: false, why: 'HQ relay is not serving' };
      const [bin, ...args] = policy.missionDoor.leaseArgv;
      const lease = spawnSync(bin!, args.map(arg => arg === '{host}' ? host : arg), {
        stdio: 'ignore', timeout: pl.readTimeoutSec * 1000,
      });
      // BRAIN-RELAY-SOURCE-MISSING (12-08): a spot host is not in the static allow-list, so the renewal above always refuses there —
      // its relay token is the guardian's onboarding lease (guardian-spot-workers.yaml relay_leases) in this HQ's lease ledger.
      const { item, leases } = relayLeases();
      return relayPreparationFor({ url, renewed: lease.status === 0, leases, item, host, nowMs: Date.now(), needMs: policy.yield.missionDeadlineMin * 60_000 });
    },
    relayDoor: host => {
      const rf = require('../resource-facts/index.js') as typeof import('../resource-facts/index.js');
      return missionPad(rf.resourceFacts({ fresh: true }).hosts.find(f => f.host === host),
        policy.yield.missionRelay, capsuleRelayFacts().url, Date.now(), true, () => relayLeaseLive({ ...relayLeases(), host, nowMs: Date.now(), needMs: 0 }));
    },
    missionBrain: (ask, relay) => missionBrainFor(liveBrainDoor(), { backends: liveRelayBackends(liveBrainDoor()), hqHost: thisHost(), relay, probe: missionReady }, ask),
    installedVersions: (host, good, blocked, since) => {
      const code = `console.log(JSON.stringify((${installedVersions.toString()})(process.argv[1],${JSON.stringify(good)},${JSON.stringify(blocked)},${JSON.stringify(since)})))`;
      const r = remote(host, `${missionPathEnv}
bun -e ${shellQuote(code)} "\${ELANOUS_HOME:-\${ELANOUS_INSTALL_PREFIX:-$HOME/.local/share/elanous}}"`, pl.readTimeoutSec);
      try { return r.status === 0 ? JSON.parse(String(r.stdout)) as InstalledVersions | null : null; } catch { return null; }
    },
    launchMission: (host, batchId, goal, mission, repairPr, guard, resume, scoped, version) => {
      if (!SAFE.test(host) || !SAFE.test(batchId)) return { ok: false, notStarted: true, detail: 'unsafe host or batch id' };
      const held = heldLaunchReason(host);
      if (held) return held;
      const instance = gateway(host);
      if (instance) {
        if (!scoped?.files.length || guard || repairPr || mission.agent !== ACP_HQ_RELAY)
          return { ok: false, notStarted: true, detail: 'Gateway requires a scoped relay mission' };
        const repo = at(policy.ship.cwd), ref = 'refs/remotes/' + policy.ship.remote + '/' + policy.ship.base;
        const head = gitText(repo, ['rev-parse', ref]);
        const { queueWork } = require('../compute-grant/spot-work.js') as typeof import('../compute-grant/spot-work.js');
        queueWork(gatewayMission(batchId, repo, host, head, policy.yield.missionDeadlineMin * 60_000, scoped, goal), () => instance);
        return { ok: true };
      }
      const refusal = subagentPadRefusal(mission.agent, missionPathEnv, script => {
        const r = remote(host, script, policy.missionDoor.probeTimeoutSec);
        return r.status === 0 ? String(r.stdout) : null;
      });
      if (refusal) return { ok: false, notStarted: true, detail: refusal };
      const relayUrl = 'relayUrl' in mission ? mission.relayUrl : null;
      const work = missionPath(batchId);
      const limits = Object.entries(workLimitsEnv()).map(([k, v]) => `${k}=${shellQuote(v)} `).join('');
      const missionCommand = `${limits}${relayUrl ? `ELANOUS_BRAIN_RELAY_URL=${shellQuote(relayUrl)} ELANOUS_MISSION_RELAY_HOST=${shellQuote(host)} ${'backend' in mission && mission.backend ? `${pl.account.preemptible.modelEnv}=${shellQuote(`hq:${mission.backend}`)} ` : ''}` : 'account' in mission && mission.account ? `ELANOUS_CODEX_ACCOUNT=${shellQuote(mission.account)} ` : ''}${fleetVersionCommand(version)} mission run --agent ${shellQuote(mission.agent)} --prompt-file "$w/prompt.txt" --out "$w/result.md" --json > "$w/receipt.tmp" || exit 1`;
      const launch = missionLaunchScript({ pathEnv: `${missionPathEnv}\n${BODY_ENVIRONMENT_GUARD}`, work, checkout: fleetMissionCheckoutScript(policy, repairPr ?? null, undefined, resume), guard, command: missionCommand });
      const local = join(dir, 'batches', `${batchId}.prompt.txt`);
      mkdirSync(dirname(local), { recursive: true });
      writeFileSync(local, goal);
      const mk = remote(host, `mkdir -p ${work}`, pl.readTimeoutSec);
      if (mk.status !== 0) return { ok: false, detail: 'mission work directory unavailable' };
      const target = `${host}:${pl.remoteWork.replace(/^~\//, '')}/${batchId}/prompt.txt`;
      const cp = spawnSync(pl.scpArgv[0]!, [...pl.scpArgv.slice(1), local, target], { encoding: 'utf8', timeout: pl.readTimeoutSec * 1000 });
      if (cp.status !== 0) return { ok: false, detail: 'mission prompt upload failed' };
      const body = `(sh -c ${shellQuote(launch)} || touch ${work}/failed) > ${work}/launch.log 2>&1`;
      const script = `if mkdir ${work}/starting 2>/dev/null; then nohup sh -c ${shellQuote(body)} </dev/null >/dev/null 2>&1 & echo $! > ${work}/launch.pid; fi`;
      const wait = `n=${Math.floor(policy.missionDoor.probeTimeoutSec)}
while [ "$n" -gt 0 ] && [ ! -s ${work}/receipt.json ] && [ ! -e ${work}/failed ]; do sleep 1; n=$((n-1)); done`;
      const started = remote(host, script + '\n' + wait, pl.readTimeoutSec + policy.missionDoor.probeTimeoutSec);
      // A disconnected SSH may have started the worker. Let harvest recover the receipt.
      if (started.status === 0 || started.status === 255 || started.error) return { ok: true };
      return { ok: false, detail: 'mission startup shell failed' };
    },
    endedBodies: (host, rows) => {
      if (!SAFE.test(host) || rows.some(b => !SAFE.test(b.id) || (b.missionId && !missionIdValid(b.missionId)))) return null;
      const door = !!gateway(host), direct = rows.filter(b => !b.gateway && !door), queued = rows.filter(b => b.gateway || door);
      const r = direct.length ? remote(host, endedScript(direct, missionPath), pl.endedReadSec) : { status: 0, stdout: '' };
      const jobs = queued.length ? endedGatewayJobs(queued.map(b => b.id), pl.endedReadSec, Math.floor(Date.now() / 60_000), hqGateway) : [];
      return r.status === 0 && jobs ? [String(r.stdout), ...jobs].join('\n') : null;
    },
    readMission: (host, batchId, missionId) => {
      if (!SAFE.test(host) || !SAFE.test(batchId)) return { unreachable: 'invalid mission locator' };
      const work = missionPath(batchId);
      const read = (cmd: string) => remote(host, `${missionPathEnv}
${cmd}`, pl.readTimeoutSec);
      try {
        if (!missionIdValid(missionId)) {
          // FLEET-CONDUCTOR-SPOT-GOAL-CONTRACT: a startup failure carries its launch.log tail (the launch lint's refusal · a git
          // checkout race) so the autopsy classes can name it — «failed before receipt» alone was 27 unclassified cards on 12-11
          const failed = `{ echo failed; tail -c ${MISSION_LAUNCH_TAIL_BYTES} ${work}/launch.log 2>/dev/null; }`;
          const receipt = read(`if [ -s ${work}/receipt.json ]; then cat ${work}/receipt.json; elif [ -e ${work}/failed ]; then ${failed}; elif [ -s ${work}/launch.pid ]; then
            pid=$(cat ${work}/launch.pid)
            case "$pid" in *[!0-9]*|'') ;; *) kill -0 "$pid" 2>/dev/null || { if [ -s ${work}/receipt.json ]; then cat ${work}/receipt.json; else ${failed}; fi; } ;; esac
          fi`);
          if (receipt.status !== 0) return { unreachable: 'could not read mission receipt' };
          const raw = String(receipt.stdout).trim();
          const startup = missionStartupFailure(raw);
          if (startup !== null) return { status: 'failed', summary: startup };
          if (!raw) return { status: 'running' };
          missionId = JSON.parse(raw).missionId;
          if (!missionIdValid(missionId)) return { status: 'failed', summary: 'invalid mission receipt' };
        }
        const result = read(`eln mission status ${missionId} --json && { if [ -s ${work}/diff-refused ]; then printf '\\nREFUSED '; cat ${work}/diff-refused; fi; }`);
        if (result.status !== 0) return { unreachable: 'could not read mission status' };
        const [rawStatus, refusal] = String(result.stdout).split('\nREFUSED ');
        const status = JSON.parse(rawStatus!) as {
          status?: string; result?: string; body?: string; doneReceived?: boolean; agent?: string; replies?: Array<{ createdAt?: string; done?: boolean; text?: string }>;
        };
        const agent = { ...(typeof status.agent === 'string' ? { agent: status.agent } : {}), tried: missionTriesOf((status as { tried?: unknown }).tried) };
        if (status.status === 'running') return { status: 'running', id: missionId, lastReplyAt: status.replies?.at(-1)?.createdAt };
        if (refusal) return { status: 'failed', summary: 'repair-diff-refused ' + refusal };
        const reply = status.replies?.find(event => event.done)?.text;
        if (status.status === 'done' && status.doneReceived && reply) return { status: 'done', id: missionId, summary: reply, ...agent };
        return { status: 'failed', summary: status.body ?? 'mission ended without a verified final reply', ...agent };
      } catch {
        return { unreachable: 'unreadable mission status or receipt' };
      }
    },
    cancelMission: (host, batchId, missionId) => {
      if (!SAFE.test(host) || !SAFE.test(batchId)) return false;
      const work = missionPath(batchId);
      const cmd = missionIdValid(missionId)
        ? `eln mission cancel ${missionId} --json`
        : `mkdir -p ${work} && touch ${work}/cancel && test ! -d ${work}/starting`;
      return remote(host, `${missionPathEnv}
${cmd}`, pl.readTimeoutSec).status === 0;
    },
    launch: (host, batchId, goals, env, kind = 'child-harness', version) => {
      if (!SAFE.test(host) || !SAFE.test(batchId)) return { ok: false, notStarted: true, detail: 'unsafe host or batch id' };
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
        const { input, main } = gatewayInput(repo, policy, batchId, host, target, goal, model);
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
      writeJson(join(dir, 'batches', `${batchId}.dispatch.json`), { host, universe: universe.stamp, goals: goals.map((goal) => goal.id) });
      writeJson(local, goals);
      const mk = remote(host, `mkdir -p ${remoteHomePath(work)}`, pl.readTimeoutSec);
      if (mk.status !== 0) return { ok: false, notStarted: true, detail: `mkdir: ${String(mk.stderr || mk.error || mk.status).trim()}` };
      const cp = spawnSync(pl.scpArgv[0]!, [...pl.scpArgv.slice(1), local, `${host}:${work.replace(/^~\//, '')}/goals.json`], { encoding: 'utf8', maxBuffer: policy.placement.spawnMaxBufferBytes, timeout: pl.readTimeoutSec * 1000 });
      if (cp.status !== 0) return { ok: false, notStarted: true, detail: `scp: ${String(cp.stderr || cp.error || cp.status).trim()}` };
      const script = fleetBatchScript({ universe, workDir: work, runId: batchId, kind, version }, loadRemoteUniversePolicy(), fleetCheckoutScript(policy, undefined, universe.stamp.kind === 'prod' ? universe.stamp.headSha : undefined), env);
      const r = remote(host, `bash -l -s && test -s ${remoteHomePath(`${work}/batch.pid`)}`, pl.launchTimeoutSec, script);
      return r.status === 0 ? { ok: true, detail: 'launched' } : { ok: false, detail: String(r.stderr || r.error || `exit ${r.status}`).trim() };
    },
    renewLeases: (host, batchIds, text) => {
      const ids = batchIds.filter(id => SAFE.test(id));
      if (!SAFE.test(host) || !ids.length || !/^\d+ [\dTZ:.-]+$/.test(text)) return null;
      const r = remote(host, leaseScript(ids.map(id => ({ id, work: remoteHomePath(`${pl.remoteWork}/${id}`) })), text), pl.readTimeoutSec);
      return r.status === 0 ? leaseReply(r.stdout) : null;
    },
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
      const sh = `git fetch -q origin pull/${pr}/head 2>/dev/null; timeout ${policy.pregate.timeoutSec} python3 '${at(policy.pregate.script)}' ${pr} --host ${host} --light > '${log}' 2>&1; echo $? > '${rc}'`;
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
          if (receipt) return { receipt, focused: files.get('focused.raw') ?? '' };
        }
      } catch { /* read from the worker if the wrapper did not keep an archive */ }
      const raw = join(dirname(path), 'focused.raw');
      const result = remote(host, `cat -- ${shellQuote(path)} && printf '\\000' && { if test -f ${shellQuote(raw)}; then cat -- ${shellQuote(raw)}; fi; }`, Math.min(pl.readTimeoutSec, (timeoutMs ?? Infinity) / 1000));
      if (result.status !== 0) return null;
      const separator = result.stdout.indexOf('\0');
      return separator < 0 ? null : { receipt: result.stdout.slice(0, separator), focused: result.stdout.slice(separator + 1) };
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
    prView: (pr, timeoutMs) => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { runGhCliWithResult } = require('../../git-fs/gh-cli.js') as typeof import('../../git-fs/gh-cli.js');
      // FLEET-GH-CWD (12-07): the trigger runs in the installed package dir (no .git) — gh there cannot resolve the repo, every view
      // was null and every mission PR was carded «PR/head could not be verified». gh runs in the HQ checkout (ship.cwd) instead.
      const r = runGhCliWithResult(['pr', 'view', String(pr), '--json', 'state,isDraft,headRefOid,headRefName,baseRefName,title,body,labels,createdAt,updatedAt,isCrossRepository,changedFiles'], { cwd: at(policy.ship.cwd), timeoutMs });
      prFault = r.ok ? null : r.stderr.toString('utf8');
      const view = r.ok ? prViewOf(r.stdout.toString('utf8')) : null;
      if (!view) return null;
      const { createdAt, updatedAt, isCrossRepository, changedFiles } = JSON.parse(r.stdout.toString('utf8')) as { changedFiles?: number; createdAt?: string; updatedAt?: string; isCrossRepository?: boolean };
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
    prReady: (pr) => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { runGhCliWithResult } = require('../../git-fs/gh-cli.js') as typeof import('../../git-fs/gh-cli.js');
      return runGhCliWithResult(['pr', 'ready', String(pr)], { cwd: at(policy.ship.cwd) }).ok;
    },
    held: (pr, view) => fleetPrHeld(stateRoot, pr, view),
    mail: (key, from, to, body) => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { msgStoreMail } = require('../incident/live.js') as typeof import('../incident/live.js');
      return msgStoreMail(from)(key, to, body) !== null;
    },
    market: host => {
      const rf = require('../resource-facts/index.js') as typeof import('../resource-facts/index.js');
      const f = rf.resourceFacts().hosts.find(h => h.host === host);
      return f ? workerMarket(f) : undefined;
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
    typecheckSlot: host => probeAnswer(host, 'tsc_slot'),
    githubLogin: host => probeAnswer(host, 'gh_auth'),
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
      const r = remote(host, `${missionPathEnv}\ncd ${remoteHomePath(checkout)} && ${next.account ? `ELANOUS_CODEX_ACCOUNT=${shellQuote(next.account)} ` : ''}${fleetVersionCommand(version)} mission relaunch ${missionId} --agent ${agent} --json`, pl.readTimeoutSec);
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
    // FLEET-SPOT-IDLE-LOST-BATCH: the graph runner's own run record (graph-runs/fleet-conductor/<run>.json) — ended = done · failed
    runEnded: (runId) => {
      if (!SAFE.test(runId)) return false;
      const st = readJson<{ status?: string } | null>(join(stateRoot, 'graph-runs', 'fleet-conductor', `${runId}.json`), null)?.status;
      return st === 'done' || st === 'failed';
    },
    // SPOT-WORK-CHECKPOINT-TO-HQ: HQ pulls a spot's checkpoint refs into its bare store and seeds a resume on the next host — both
    // with HQ's own ssh alias (no credential on any worker) · the going-away facts are guardian-spot-watch's (fleet-pool.yaml dir)
    ...(checkpoint ? {
      fetchCheckpoints: (host: string) => gateway(host) ? { ok: true, refs: [] } : liveFetchCheckpoints(host, { policy: checkpoint, storeAbs: hostPathAbsolute(checkpoint.hq.store), objectsFromAbs: at(checkpoint.hq.objectsFrom), remoteRepo: pl.remoteRepo }),
      seedResume: (host: string, ck: CheckpointRow) => gateway(host) ? { ok: false, detail: 'Relay owns checkpoint' } : liveSeedResume(host, ck, { policy: checkpoint, storeAbs: hostPathAbsolute(checkpoint.hq.store), remoteRepo: pl.remoteRepo }),
      drain: host => spotDrain(stateRoot, host),
      parkMission: (host, batch, goal) => {
        if (gateway(host) || ![host, batch, goal].every(x => SAFE.test(x))) return false;
        return remote(host, `cd ${missionPath(batch)}/tree && ${missionParkScript(goal, checkpoint.capsule.refPrefix)}`, pl.readTimeoutSec).status === 0;
      },
      goingAway: (host: string) => spotDrain(stateRoot, host)?.signal === 'interrupt' || goingAwayHosts().has(host.toLowerCase().split('.')[0]!),
    } : {}),
  };
  return { now: new Date(), dir, seatState, runId: ctx.runId ?? `pid-${process.pid}`, policy, ports, ...(checkpoint ? { checkpoint } : {}), ...(goalSize ? { goalSize } : {}),
    ...(cellBusy ? { cellBusy } : {}), harvestRoute, ...(missionHarvest ? { missionHarvest } : {}) };
}

if (import.meta.main) void (async () => {
  try {
    const p = process.env.ELANOUS_GRAPH_CONTEXT;
    const ctx = p && existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) as NodeContext : {};
    console.log(JSON.stringify(await runConductorNode(process.argv[2] ?? '', liveDeps(ctx))));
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
