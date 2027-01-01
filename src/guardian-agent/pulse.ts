import { recordGuardianKpi } from '../kit/res-organs/idle-capacity.js';
// 수호자 — the THIN resident body (FEDERATION-ORG-SYSTEM-1127 v2 · GUARDIAN-CHARTER-1127 §4 ①): one LLM-0 pulse every trigger
// tick (≤ 2 min · trigger guardian-pulse) that only aggregates the world (host load/ncpu · supervisor heartbeats), keeps the
// sub-agent KPI table, decides which sub-agent to spawn (event or cadence — one spawn line each, the parent reaps) and makes
// the final load-switch decision (writes the route the 임대관 proposed). The heavy work runs inside the sub-agents.
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { resourceLedgerPath } from '../resource-ledger/resource-ledger.js';
import { readWorldView } from '../resource-ledger/room-view.js';
import { hostRowOf } from '../resource-ledger/host-registry.js';
import { effectiveTags, tryHostTagSchema } from '../kit/resource-facts/host-tags.js';
import type { ButlerMemory } from '../judge-butler/memory.js';
import { GUARDIAN_DEMOTERS, GUARDIAN_ID, GUARDIAN_SEAT, GUARDIAN_SUPERVISOR, planGuardian, runGuardian, type GuardianPorts, type GuardianView } from './body.js';
import { pickHost, type HostProbe } from './hosts.js';
import { dueSubAgents, memorySpawnLedger, runSubAgents, worldEvents, type KpiRow, type SpawnLedger, type SubAgentId, type SubAgentRunner, type SubAgentResult } from './subagents.js';
import { pulseBudget } from '../kit/guardian-pulse/pulse-budget.js';
import { launchSub, readLeases, subTick } from '../kit/loop-sub/sub-harvest.js';
import { accountEntries, annotateRoutes, judgeFuel, type FuelRoutes, type UsageSnapshot } from './fuel.js';
import { credentialEntries, judgeKeys, type CredentialIn, type ExposureIn } from './keys.js';
import { credentialId, refreshAdvanced, refreshDue, reloginCard, unrefreshedSoon, type KeyCard, type KeyRefreshResult } from '../kit/credential-keeper/index.js';
import type { WatchedLeases } from '../kit/credential-keeper/lease-watch.js';
import { duplicateOwnerAccounts, judgeRemoteMirror, ownerAccountName, type OwnerAccount, type RemoteMirrorVerdict, type RemoteProbe } from '../kit/credential-keeper/remote-mirror.js';
import { diffWorld, hostEntries, readPulseSnapshot, supervisorEntries, writePulseSnapshot, type PulseBudgetKpi, type PulseJobKpi, type SupervisorIn, type WorldChange, type WorldEntry } from './world.js';
import { gp, guardianDef, type GuardianSub } from './def.js';
import { resetWakeDue } from '../kit/resource-facts/llm-window-reset.js';
/** LLM-WINDOW-RESET-EVENT: agent.yaml window_reset_wake_after_sec · window_reset_retry_every_min (null when unreadable — no reset wake). */
const resetWakeMs = (): { wakeAfterMs: number; retryMs: number } | null => { try { return { wakeAfterMs: gp('window_reset_wake_after_sec') * 1000, retryMs: gp('window_reset_retry_every_min') * 60_000 }; } catch { return null; } };
import { mergeLadder, reconcileDetector, type DetectorObs, type LadderResult } from './ladder.js';
import { openGuardianSmart, type GuardianSmartReport } from './smart.js';
import { runKpiRollup } from '../kit/kpi/rollup.js';
import { reconcileOpenRouterBalanceIncident } from '../kit/or-balance/index.js';
import { runResourceCheck, type ActResult, type Row, type RunResult } from '../loop-agent/v3/resource-check.js';
import { liveApprovalFacts, reconcileGuardianEnvHands, type GuardianApprovalFact, type GuardianEnvHandsReport, type HandRoutesTable } from '../kit/mail-route/index.js';
import type { MsgStore } from '../msg/msg-store.js';
import { evaluateStandbyBaseline, type StandbyBaselineItem, type StandbyBaselineProbe, type StandbyBaselineVerdict, standbyProbeFailedVerdict } from '../kit/hq-standby/baseline.js';
import { withVoiceDoor } from '../kit/mail-door/voice-door.js';
import * as organs from '../kit/res-organs/index.js';
import { WORLD_ACTIONS as WORLD_ACTION_IDS } from '../kit/res-organs/world-rows.js';
import { declaredHqHost } from '../hq/declaration.js';
import { hqLocalHostName } from '../hq/hq.js';
import { liveHqLoadPolicy } from '../hq/load-policy.js';
import { localHqLoadSample, recordHqLoad, type HqLoadSample } from '../hq/load-receipt.js';
import { handsUnknown } from '../worker/census.js';
import { debug } from '../debug/log.js';
import { signatureKey, type AntigenSignature } from '../kit/immune/types.js';
import { patrolAccounts, spentLeases } from '../kit/immune/account-patrol.js';
import { convergeEvents, gradeTreatmentRows, loadMemoryPolicy, pruneDormantTreatments, readMemory, readQueueTreatmentEvents, readWithdrawnMemory, recordMemory, type CaseTreatmentEvent } from '../kit/immune/memory-ledger.js';

import { codexHomeMeta, liveCredentials } from '../kit/guardian-pulse/pulse-credentials.js';
import { liveFuelPhasePorts, liveFuelRoutes } from '../kit/guardian-pulse/pulse-fuel.js';
import { reconcileGuardianDelegations } from '../kit/guardian-delegation/index.js';

export { codexHomeMeta, liveCredentials, liveFuelPhasePorts, liveFuelRoutes };
import { fileQueue, resilientLedger, resolveGuardianPolicy, type GuardianPolicy, type LocalQueue } from '../kit/guardian-pulse/hardening.js';

export interface PulseDeps {
  readonly stateRoot: string;
  readonly now: Date;
  /** Treatment receipts collected from fleet case ledgers for this guardian. */
  treatmentEvents?(): readonly CaseTreatmentEvent[];
  /** GUARDIAN-PULSE-BUDGET: wall clock (ms) for the pulse budget — absent = Date.now (sims pass one that advances per sub). */
  clock?(): number;
  readonly memory: ButlerMemory;
  /** the guardian package dir (agent.yaml) — absent = the shipped graphs/loop-agents/guardian (sims run an edited copy) */
  readonly defDir?: string;
  probes(): HostProbe[];
  hqLoadSample?(): HqLoadSample | null;
  hqCpuBudget?(post: (key: string, owner: string, body: string) => number | null): import('../kit/hq-cpu-budget/index.js').CpuBudgetResult | null;
  /** LAND-LANE-ROOM-BY-CAPACITY: write this pulse's probes into the hosts' world rows (hosts.ts writeHostFacts · health · load1 ·
   *  ncpu · leases · factsAt) — kit/resource-facts and the land lane read them · absent = not written (sims). Returns rows written. */
  hostFacts?(probes: readonly HostProbe[], card: (key: string, body: string) => number | null): number;
  /** HOST-HEALTH-ONE-WRITER-GUARDIAN: this pulse's probes become `world-host-observation` rows and the guardian's one writer of
   *  registry health runs (kit/host-liveness/observations · liveHostHealthTick) · absent = not run (sims). Returns transitions applied. */
  /** EVENT-RULES: a server got into trouble; the person's own rules may wait for it. */
  serverAlarms?(before: readonly WorldEntry[], now: readonly WorldEntry[], at: string): void;
  hostHealth?(probes: readonly HostProbe[],
    /** HOST-SELF-HEAL-ACT: the acting pulse's post (the repair ladder's RES hand-off ⊕ OP card) · null = off / shadow → no repair act */
    post?: ((key: string, to: string, body: string) => number | null) | null): number;
  /** GUARDIAN-LOAD-ACT-BODY: the host-load relief organ over this pulse's probes (kit/host-load-relief · drain ⊕ certain-orphan reap ⊕
   *  OP card ⊕ release) — `card` = the OP mail port · absent = not run (sims that do not drive it). */
  hostLoadRelief?(probes: readonly HostProbe[], card: (key: string, body: string) => number | string | null, lanes?: import('../kit/host-load-relief/live.js').ReliefLanes): import('../kit/host-load-relief/index.js').ReliefResult | null;
  /** HQ-LOAD-WATCH-HEALS: the same organ on HQ itself, every pulse (kit/host-load-relief/hq) · null = this pulse does not run on HQ. */
  hqLoadRelief?(card: (key: string, body: string) => number | string | null): import('../kit/host-load-relief/index.js').ReliefResult | null;
  /** GUARDIAN-OP-ANSWER-NOT-APPLIED: answer the host registry proposal queue (oldest first · policy consume_per_tick) — reply mail via post. */
  hostProposals?(post: (key: string, to: string, body: string) => number | null): number;
  /** GUARDIAN-DIRECTOR-PRIORITY: priority proposals unanswered past priority_alarm_min → one alarm each (any level · returns the count). */
  hostProposalsOverdue?(post: (key: string, to: string, body: string) => number | null): number;
  maintWindow?(probes: readonly HostProbe[]): void;
  /** HAND-WORKTREE-AGE-HYGIENE (macrophage `hand-wt-age` step): every host's last hand tree pass ⊕ the next one started there ⊕ the
   *  disk hold written into its world row (hosts.ts handDiskSweep) · absent / null = no rows (unknown). */
  handDisk?(): readonly import('../kit/reap/hand-wt-age.js').HandDiskRow[] | null;
  /** GUARDIAN-ORPHAN-SWEEP: the remote hand · gate hosts the t-killer also patrols (same reachable sweep set as handDisk) · absent = this host only. */
  orphanSweepHosts?(): readonly string[];
  /** <state>/status/llm-usage.json (#40354) — null = none yet */
  fuelSnapshot(): UsageSnapshot | null;
  /** one bounded `eln usage status-cache` (the 연료관 refreshes a stale snapshot) */
  refreshFuel(): void;
  /** credential metadata (names · expiry · last refresh — never values) */
  credentials(): CredentialIn[];
  /** KEYS-PROACTIVE-REFRESH — refresh one credential home by the CLI's own flow (times in/out, never values) · absent = card only */
  refreshKey?(home: string): KeyRefreshResult;
  /** KEYS-PROACTIVE-REFRESH — one HITL card per ref in the decisions ledger (the id · null = not raised → mail fallback) */
  raiseKeyCard?(card: KeyCard, ref: string): string | null;
  /** the existing secret-exposure scan in shadow mode (logs · decisions · context) */
  scanSecrets(): ExposureIn[];
  /** REMOTE-CRED-MIRROR-FRESH — the remote tab hosts (the els host ledger) · absent = no remote check this install */
  remoteHosts?(): string[];
  /** one bounded metadata probe of a remote host's codex mirror ⊕ static lease metas (never a value) · null = not reachable */
  remoteProbe?(host: string): RemoteProbe | null;
  /** owner-side `eln codex mirror push <host>` (refresh-free access copies · the owner's single refresh stays home) */
  mirrorPush?(host: string): { ok: boolean; line: string };
  /** owner-side `eln secret lease <ENV,…> --to <host> --ttl <h>` (the allow-list decides · values never printed) */
  leaseRenew?(host: string, envNames: readonly string[]): { ok: boolean; line: string };
  /** LEASE-SPEAKS-BEFORE-IT-ENDS — HQ's own lease ledger for the computers in service, `seen` = read on their own disk this round · null = not read */
  watchedLeases?(seen: ReadonlySet<string>, renewBeforeH: number): WatchedLeases[] | null;
  /** OWNER-ACCOUNT-DISTINCT — a short hash of the account id in one owner CODEX_HOME (never the id) · null = unknown */
  accountTag?(home: string): string | null;
  /** RES thresholds (YAML/code defaults when missing · LAND-REPAIR-40385-2) */
  policy?(): GuardianPolicy;
  /** release cut window / reservation active (LAND-REPAIR-40385-2) */
  cutWindow?(): boolean;
  /** primary lease ledger (falls back to memorySpawnLedger + outage queue when down · LAND-REPAIR-40385-2) */
  primaryLedger?(): SpawnLedger;
  queue?(): LocalQueue;
  supervisors(): SupervisorIn[];
  idleCapacity?(post: PulseDeps['post']): ReturnType<typeof import('../kit/res-organs/idle-capacity.js').runIdleCapacity>;
  machineReview?(probes: readonly HostProbe[], post: PulseDeps['post']): void;
  /** Room by body on every host, written into the world ledger (GUARDIAN-BODY-ROOM-SELF-HEAL). */
  bodyRooms?(): number;
  /** ROOM-WAIT-HAS-A-NAME: goals without a seat, and money for each landed PR */ roomFlow?(): { kpi: { goal_room_wait_min: number | null; vm_usd_per_land: number | null } };
  post(key: string, to: string, body: string): number | null;
  /** the heavy view (process lists per host · supply) — built only when a sub-agent needs it */
  heavy(): { view: GuardianView; ports: GuardianPorts; close(): void };
  beat(saw: number): void;
  /** ALLOCATION-BUDGET 임대관 — take back allocations whose TTL passed without a release (alloc.reclaim rows); returns ids */
  reclaimAllocations?(): string[];
  /** GUARDIAN-SUBS 우체국·레일지기 — the installed rail commit (install.json) · absent/null = unknown. */
  installedSha?(): string | null;
  /** GUARDIAN-SUBS 연료관 — per usage account (`codex:third`) whether the llm-accounts decision still routes its subscription
   *  (`routed`) or any path at all (`routable` · credits), by pack provider for the dry check · absent/null = unknown. */
  fuelRoutes?(): FuelRoutes | null;
  /** LLM-PHASE-BY-GUARDIAN — the 연료관's phase ports (absent = no phase evaluation, e.g. sim worlds without a pack). */
  fuelPhase?(sent: Readonly<Record<string, string>>, mark: (key: string, value: string) => void): import('./fuel-phase-run.js').FuelPhasePorts;
  /** GUARDIAN-ALLOC-PUBLISH-LIVE — publish the LLM allocation snapshot (the one write door) · absent = sims without it. */
  publishAllocation?(): void;
  /** GUARDIAN-STATE-STALE-CREDITS — the incident port of the llm-state stall watch (absent = no watch, e.g. sim worlds without
   *  a ledger of their own · null = the incident policy is unreadable: the KPI and the log row still show the stall). */
  stateWatchIo?(): import('../kit/incident/index.js').IncidentIo | null;
  /** HQ-STANDBY-ALWAYS-READY (0.4.3 P1): standby HQ readiness probe folded into Guardian host-baseline. */
  standbyBaseline?(): StandbyBaselineProbe | null;
  /** Optional bounded remediation per red standby baseline item before opening `hq-standby-not-ready`. */
  remediateStandbyItem?(host: string, itemId: StandbyBaselineItem['id']): { ok: boolean; detail: string };
  /** STATE-CONVERGE — the generic kind's target ports (exec on self / a federation host · the host ledger) · absent = the
   *  state-converge subs report «no port» (sims without hosts never ssh) */
  converge?(): Pick<import('../loop-agent/v3/state-converge.js').ConvergePorts, 'exec' | 'ledgerHosts' | 'selfHost' | 'appendLedger'>;
  /** GUARDIAN-HAND-SLA-ENV — mail store for direct env-reason ✋ self-answer ⊕ loopHands SLA handoff · absent = skipped. */
  envHandsStore?(): MsgStore | null;
  /** GUARDIAN-HAND-SLA-ENV — structured approval facts (decisions ledger) for APPROVAL_PENDING direct answers. */
  approvalFacts?(): readonly GuardianApprovalFact[];
  /** GUARDIAN-HAND-SLA-ENV — optional hand-routes table override (tests/sims). */
  handRoutesTable?(): HandRoutesTable;
  /** GUARDIAN-HAND-SLA-ENV — federation ladder parent lookup for loopHands coordinator fallback. */
  parentOf?(): ((seat: string) => string) | null;
  /** GUARDIAN-FULL-ELAN — the RES lease ledger dir (res-graphs resRoot) · absent = no vm organs (sims without RES). */
  resRoot?(): string;
  fireExec?(argv: readonly string[]): { ok: boolean; line: string };
  /** GUARDIAN-FULL-ELAN — the providers' live state of these cloud hosts (kit/res-organs/live) · null = unknown (never «absent»). */
  cloudStates?(hosts: readonly string[]): ReadonlyMap<string, import('../kit/res-organs/index.js').CloudState> | null;
  /** GUARDIAN-FULL-ELAN · WORKER-UNIFY: idle = the census — the ONE worker census (src/worker/census.ts liveWorkerCensus, read
   *  once before the sync pulse) · null / absent = hands unknown (no hand rows · supply idle unknown — never 0). */
  census?(): import('../worker/census.js').WorkerCensus | null;
  /** GUARDIAN-FULL-ELAN swarm — start one child Elan of a template, detached (`eln elan run <template> --goal …`) · absent = the
   *  child is not started (the guardian's own TTL reclaim still runs on the lease). */
  spawnElan?(template: string, goal: string): { ok: boolean; line: string };
  ledgerPolicy?: import('../kit/elan-ledger/index.js').ElanLedgerPolicy;
  /** GUARDIAN-FULL-ELAN input cut — the stage's cap a consumer reads now (kit/stage-slots live readers) · null = unknown. */
  stageCap?(stage: string): number | null;
  /** GUARDIAN-INPUT-CUT-LANE: the hosts the stage's lane opens now (stage-slots snapshot hostOrder) · null / absent = unknown (the
   *  cut then applies as before). A host fire cuts only the stages whose lane holds that host. */
  stageHosts?(stage: string): readonly string[] | null;
  /** World ledger / policy the VM catalog consults for cloud hosts (HOSTNAME-LITERALS-GHOST-HOSTS) · absent = the live world. */
  readonly worldFacts?: import('../kit/resource-facts/facts.js').ReadOptions;
  /** GUARDIAN-CLAMP-PER-HOST: the stage's queue now (stage-slots snapshot queueDepth) · null = unknown → no clamp (nothing to verify it on). */
  stageQueue?(stage: string): number | null;
  /** GUARDIAN-CLAMP-PER-HOST: the stage's floor (stage-slots.yaml) — no clamp cuts below it · absent = 1. */
  stageFloor?(stage: string): number | null;
  /** GUARDIAN-V4 child (`eln loop guardian sub <id>`): run this one sub and return its result — the picks, the reclaim, the
   *  ✋ pass, the route and the snapshot stay the body's. */
  onlySub?: SubAgentId;
  /** GUARDIAN-V4 detached subs (agent.yaml sub_detached 1): the due subs leave as children (sub-harvest subTick) and are
   *  harvested on a later pulse · absent/null = inline, as before. */
  subLaunch?(): { dir: string; argvFor(agent: SubAgentId): readonly string[] | null; budgetMs: number; retryMax: number } | null;
  /** GUARDIAN-KPI-ACT (kit/review-host-caps) — the review wait ⊕ the routable hosts' facts and caps · absent / null = no rows. */
  reviewHostCaps?(): import('../kit/review-host-caps/live.js').ReviewHostCapsInputs | null;
  /** GUARDIAN-KPI-ACT — raise one host's heavy-slot review cap from → to (POOL-CAPS) · absent = no port. */
  setReviewHostCap?(host: string, from: number, to: number, policy: import('../kit/review-host-caps/index.js').ReviewHostCapsPolicy): { ok: boolean; line: string };
  /** GUARDIAN-KPI-ACT — one status line to the bus (kind status · kit/bus-post) · null = not posted · absent = no port. */
  busStatus?(key: string, body: string): number | string | null;
  /** GUARDIAN-KPI-ACT (kit/supervised-graphs) — the supervised graphs' registry state · null = registry unreadable. */
  supervisedGraphs?(supervises: readonly import('../kit/supervised-graphs/index.js').SupervisedIn[]): import('../kit/supervised-graphs/index.js').SupervisedGraph[] | null;
  /** GUARDIAN-KPI-ACT — register one supervised graph's declaration (create only · the register doors). */
  registerGraph?(file: string): { ok: boolean; line: string };
  /** GUARDIAN-SUPER-ELAN: the required world rows (kit/res-organs/world-rows · desk · spot graph · hosts · accounts · clamps) read
   *  once per pulse · absent = no world rows (sims without a world) · null = the policy could not be read (an incident line). */
  world?(i: { probes: readonly HostProbe[]; leases: ReadonlyArray<{ host: string; state: string; requestedAt: string; stoppedAt?: string }> }): { input: import('../kit/res-organs/world-rows.js').WorldInput; policy: import('../kit/res-organs/world-rows.js').WorldRowsPolicy } | { error: string };
  /** GUARDIAN-SUPER-ELAN: run one world door action on its target (the policy's door steps) · clamp-clear runs in process. */
  worldAct?(action: string, target: string, why: string, replacement?: { account: string; detectedAt: string }): ActResult;
  /** GUARDIAN-SUPER-ELAN: the act / outcome ledger (world-actions.jsonl) — absent = acts are not measured. */
  worldLedger?(): { append(row: import('../kit/res-organs/world-rows.js').ActRow): void; judge(stillOffered: (a: string, t: string) => boolean, afterMin: number, defer?: (a: string, t: string) => boolean): import('../kit/res-organs/world-rows.js').OutcomeRow[];
    /** WORLD-REFLEX-DEMOTE: the judged outcomes on file (newest window) — the reflex ladder counts strikes on them */
    outcomes?(): import('../kit/res-organs/world-rows.js').OutcomeRow[];
    /** WORLD-REFLEX-DEMOTE: the act rows on file (newest window) — a ladder step already taken inside outcome_after_min is not repeated */
    acts?(): import('../kit/res-organs/world-rows.js').ActRow[] };
  /** memory → reflex: healed outcomes become lessons → learned.md (the actions learned now) · the learned reflex actions. */
  worldLearn?(outcomes: readonly import('../kit/res-organs/world-rows.js').OutcomeRow[], promoteAfter: number): string[];
  worldReflexes?(): ReadonlySet<string>;
  /** POST-LAND-CORE-51893: the real body reset runner (clean worktree · revoke credentials · release actor) — absent = reset
   *  steps fail closed (apoptosis + OP escalation), never a synthetic success. */
  stemResetStep?(body: { readonly id: string; readonly kind: string; readonly host: string }, step: string): void;
  /** GUARDIAN-SUPER-ELAN: what an input cut was cut from (the stage reading's age and queue) — recorded beside the clamp. */
  clampInput?(stage: string, at: string): void;
  /** GUARDIAN-SITUATION-BOARD-HEAL: the board's reading (kit/res-organs/situation-board-live · derived from the existing ledgers) over this
   *  pulse's world host rows · absent = no board (sims without one) · error = one «못 읽음» line. */
  situation?(hosts: readonly import('../kit/res-organs/world-rows.js').HostView[] | null): { input: import('../kit/res-organs/situation-board.js').BoardInput; policy: import('../kit/res-organs/situation-board.js').BoardPolicy } | { error: string };
  /** GUARDIAN-SITUATION-BOARD-HEAL: keep the board's first-sight memory for the next pulse (a view cache · not a ledger). */
  situationSeen?(seen: Readonly<Record<string, string>>, at: string): void;
}

export interface PulseReport {
  readonly at: string; readonly level: string; readonly changes: WorldChange[]; readonly spawned: string[]; readonly reaped: string[]; readonly kpi: KpiRow[]; readonly route: string | null;
  /** GUARDIAN-PULSE-BUDGET: subs that were due but not started (the pulse was past pulse_budget_sec) · absent = none */
  readonly deferred?: string[];
  /** GUARDIAN-PULSE-BUDGET: wall time of the body (ms) ⊕ of each inline sub that ran (the slow one is named, not guessed) */
  readonly elapsedMs?: number;
  readonly subMs?: Readonly<Record<string, number>>;
  /** GUARDIAN-SUBS: detector ladders this pulse (kit/case-ledger guardian-<sub>) — opened · acting · resolved · escalated */
  readonly cases?: LadderResult;
  /** GUARDIAN-V3-SMART: plan lines that changed an action · lessons created · knowhow promoted · retro written */
  readonly smart?: GuardianSmartReport;
  /** GUARDIAN-HAND-SLA-ENV: direct fact-based env ✋ answers ⊕ loopHands SLA handoffs this pulse */
  readonly envHands?: GuardianEnvHandsReport;
  /** where the definition came from (agent.yaml · last-known-good) */
  readonly def?: string;
  /** HQ-STANDBY-ALWAYS-READY: evaluated standby HQ readiness baseline for the `hq_standby` board row. */
  readonly standbyBaseline?: StandbyBaselineVerdict;
  /** GUARDIAN-FULL-ELAN: what the resident organs read after the pulse (kit/elan-resident/pulse runPulseElan) — the sub-KPI
   *  breach count · the facet (demand the subs do not count ⊕ the body's own choices) · this pulse's OK acts · the picks it ran. */
  readonly elan?: { readonly value: number | null; readonly unobservable?: string; readonly facts: readonly string[]; readonly facet: GuardianElanFacet; readonly acted: Readonly<Record<string, string>>; readonly ranPicks: readonly string[];
    /** GUARDIAN-SUPER-ELAN: the world rows this pulse (bad rows · choices · incidents · clamps undone · outcomes judged) */
    readonly world?: { readonly rows: readonly string[]; readonly choices: readonly string[]; readonly incidents: readonly string[]; readonly undone: readonly string[]; readonly outcomes: readonly string[] };
    /** GUARDIAN-SITUATION-BOARD-HEAL: the board block · the rows past act_after_min · the ladder steps this pulse · the literal rules */
    readonly situation?: { readonly lines: readonly string[]; readonly due: readonly string[]; readonly ladder: readonly string[]; readonly literals: readonly string[]; readonly error?: string } };
  /** GUARDIAN-V4 child: the one sub's result (onlySub) */
  readonly subResult?: SubAgentResult;
  /** GUARDIAN-V4 detached: subs whose retries ran out this pulse (one incident line each to the L0) */
  readonly subIncidents?: readonly string[];
  /** LOOP-V4-WAVE2-GUARDIAN: main tick budget usage & deferred subs */
  readonly budget?: PulseBudgetKpi;
  /** LOOP-V4-WAVE2-GUARDIAN: per-sub job execution & visible KPI state (detached · inline · deferred) */
  readonly jobs?: readonly PulseJobKpi[];
}

/** The facet the guardian hands kit/elan-resident (ELAN-INTELLIGENCE-CONTRACT: ⊕ organ candidates · typed KPIs · declines · pick results). */
export type GuardianElanFacet = ReturnType<typeof organs.resourceFacet> & {
  readonly organChoices: ReadonlyArray<{ action: string; target: string; why: string }>;
  readonly kpis: readonly import('../kit/elan-resident/contract.js').ContractKpi[];
  readonly declined: Readonly<Record<string, string>>;
  readonly pickResults: Readonly<Record<string, { readonly ok: boolean; readonly line: string }>>;
};

/** ELAN-INTELLIGENCE-CONTRACT: organs that act on sensor rows (organ → the row kind and the status that means «this row can be
 *  acted on») — the ladder runs them on a breach (GUARDIAN-KPI-ACT); the contract reads the rows for choices and declines. */
const ORGAN_ROWS: Readonly<Record<string, { kind: string; status: string }>> = { 'review-cap-raise': { kind: 'review-host', status: 'raise' }, 'host-converge': { kind: 'baseline-drift', status: 'drift' } };
/** KPIs the facet leaves out: the card KPI (guardian-cli passes it as obs.kpi) and the contract's own defect file (written after). */
const CONTRACT_SELF_KPIS: ReadonlySet<string> = new Set(['subs_kpi_breached', 'elan_contract_defects']);

export function runResidentPulse(d: PulseDeps): PulseReport {
  const at = d.now.toISOString(); const nowMs = d.now.getTime();
  // GUARDIAN-PULSE-BUDGET (12-06 03:01–04:31Z: six pulses in a row killed at the 600 s node timeout — nothing was recorded, so the
  // world rows · KPI · route went stale for the whole federation): past pulse_budget_sec no further sub starts this pulse — it is
  // named in `deferred`, keeps its last KPI row and is due again next pulse. The pulse always reaches its snapshot and route.
  const clock = d.clock ?? Date.now; const t0 = clock();
  const subMs: Record<string, number> = {};
  if (d.treatmentEvents) {
    try {
      const events = d.treatmentEvents();
      const existing = readMemory(d.stateRoot);
      const withdrawn = readWithdrawnMemory(d.stateRoot);
      const policy = loadMemoryPolicy();
      const pending = convergeEvents(events, existing, withdrawn);
      const graded = gradeTreatmentRows(pending, existing, policy, nowMs);
      for (const row of graded) recordMemory(row, d.stateRoot);
      // Idle memories expire even on a quiet pulse. Include this pulse's refreshes first.
      const pruned = pruneDormantTreatments([...existing, ...graded], policy, nowMs);
      for (const row of pruned) recordMemory(row, d.stateRoot);
      debug.log('guardian.immune', 'treatment-convergence', {
        received: events.length, appended: graded.length, pruned: pruned.length,
      });
    } catch {
      // The next delivery can retry the batch against the rows already appended.
      debug.log('guardian.immune', 'treatment-convergence-failed', {}, { level: 'error' });
    }
  }
  const mem = d.memory; const level = mem.level().level;
  // GUARDIAN-V3-SMART: the ONE definition (graphs/loop-agents/guardian/agent.yaml) — refused → last-known-good ⊕ one L0 card
  const def = guardianDef({ stateRoot: d.stateRoot, ...(d.defDir ? { dir: d.defDir } : {}) });
  const l0 = (() => { try { return (require('../loop-agent/v3/agent-yaml.js') as typeof import('../loop-agent/v3/agent-yaml.js')).supervisorSeat(def.compiled?.supervisor ?? { duty: 'resource-supervision' }, GUARDIAN_SUPERVISOR); } catch { return GUARDIAN_SUPERVISOR; } })();
  if (def.source !== 'agent.yaml') {
    try { const r = (require('../loop-agent/v3/agent-yaml.js') as typeof import('../loop-agent/v3/agent-yaml.js')).refusalReport(GUARDIAN_ID, def.errors, l0); d.post(r.key, r.to, `${r.body} · 지금 ${def.source === 'last-known-good' ? '마지막 정상 정의(agent.lkg.json)로 돈다' : '정의 없음 — 맥박이 멈춘다'}`); } catch { /* the pulse still runs */ }
  }
  // GUARDIAN-FULL-ELAN voice: every line to the L0 / OP goes through the one door the agent.yaml declares (voice.door) — only
  // the first-class prefixes (budget · security · the ladder's last card) reach OP at once; the rest ride the COS bundle.
  d = { ...d, post: withVoiceDoor(def.compiled?.voice.door ?? null, [l0, 'OP'], d.post) };
  // ① aggregate (always — even shadow/off records the world)
  const prev = readPulseSnapshot(d.stateRoot);
  // 연료관: an account the llm-accounts decision already took off the subscription route is normalized (phase-set), not a miss
  const routes = (() => { try { return d.fuelRoutes?.() ?? null; } catch { return null; } })();
  let creds: CredentialIn[] = (() => { try { return d.credentials(); } catch { return []; } })();
  // GUARDIAN-DIRECTOR-PRIORITY: the proposal queue (a confirmed DIRECTOR/OP proposal at its head) is answered before this pulse's
  // own probes ⊕ health tick — a ssh sweep never delays the console's request. off / shadow = no registry write and no reply.
  // GUARDIAN-CHILD-ONE-PREP (12-23: one pulse cost 179 CPU s because each of its six children did the body's whole preparation again —
  // the ssh sweep, the host facts and health writes, the case row). The body did it seconds ago, so a child goes on to its own sub.
  const body = !d.onlySub;
  if (body && level !== 'off' && level !== 'shadow') { try { d.hostProposals?.((k, to, b) => d.post(k, to, b)); } catch { /* the cognition rows are the answer · the next pulse retries */ } }
  if (body) try { d.hostProposalsOverdue?.((k, to, b) => d.post(k, to, b)); } catch { /* the next pulse alarms */ }
  const observations = d.probes();
  // LAND-LANE-ROOM-BY-CAPACITY (12-01 18:17): the probes reached last-pulse.json only — the world registry never got a load, so
  // every land lane host was «unmeasured → 1 slot» (cap 4 with 169 ready). Write them each pulse (changed rows only · never throws).
  if (body) try { d.hostFacts?.(observations, (key, body) => d.post(key, key.startsWith('guardian-facts-stall:') ? 'OP' : l0, body)); } catch { /* the pulse still aggregates */ }
  // A facts-only measurement must not trigger recovery, maintenance or load relief.
  const probes = observations.filter(p => !p.factsOnly);
  if (body) try { d.hostHealth?.(probes, level !== 'off' && level !== 'shadow' ? (k, to, b) => d.post(k, to, b) : null); } catch { /* the pulse still aggregates */ }
  let world: WorldEntry[] = [...hostEntries(probes, at), ...supervisorEntries(d.supervisors(), d.now), ...annotateRoutes(accountEntries(d.fuelSnapshot(), nowMs, resetWakeMs()), routes), ...credentialEntries(creds, nowMs)];
  const changes = diffWorld(prev?.world ?? [], world, at);
  if (body) try { d.serverAlarms?.(prev?.world ?? [], world, at); } catch { /* the pulse still aggregates */ }
  if (body && changes.length) mem.appendCase({ at, kind: 'world', subject: `${changes.length} change(s)`, why: changes.slice(0, 8).map(c => `${c.kind}:${c.id} ${c.from ?? '∅'}→${c.to ?? '∅'}`).join(' · '), decidedBy: GUARDIAN_SEAT, supervisedBy: GUARDIAN_SUPERVISOR });
  let kpi: KpiRow[] = prev?.kpi ?? [];
  // HQ-STANDBY-ALWAYS-READY: fold standby HQ host-baseline checks into every pulse (with bounded auto-remediation).
  let standbyBaseline: StandbyBaselineVerdict | undefined = d.standbyBaseline || !body
    ? undefined : standbyProbeFailedVerdict('standby-host', 'baseline probe not configured');
  if (body && d.standbyBaseline) {
    try {
      let probe = d.standbyBaseline();
      if (!probe) { standbyBaseline = standbyProbeFailedVerdict("standby-host", "probe returned null"); } else {
        let verdict = evaluateStandbyBaseline(probe);
        if (!verdict.ready && level !== 'off' && level !== 'shadow' && d.remediateStandbyItem) {
          let attempted = false;
          for (const item of verdict.items) {
            if (!item.ok) {
              attempted = true;
              try { d.remediateStandbyItem(probe.host, item.id); } catch { /* re-probe observes actual state */ }
            }
          }
          if (attempted) {
            const refreshed = d.standbyBaseline();
            if (refreshed) {
              probe = refreshed;
              verdict = evaluateStandbyBaseline(refreshed);
            } else {
              verdict = standbyProbeFailedVerdict(probe.host, 're-probe returned null');
            }
          }
        }
        standbyBaseline = verdict;
        if (!verdict.ready && verdict.incidentKey && level !== 'off' && level !== 'shadow') {
          const details = verdict.items.filter((i) => !i.ok).map((i) => `${i.id}(${i.detail})`).join(' · ');
          d.post(verdict.incidentKey, l0, `[수호자 · ${verdict.incidentKey}] ${verdict.situationLine}${details ? ` — ${details}` : ''}`);
        }
      }
    } catch (err) { standbyBaseline = standbyProbeFailedVerdict("standby-host", String((err as Error)?.message ?? err).slice(0, 120)); /* probe failure keeps the board row non-green without stopping the pulse */ }
  }
  const report = (spawned: string[], reaped: string[], route: string | null): PulseReport => ({
    at, level, changes, spawned, reaped, kpi, route,
    ...(standbyBaseline ? { standbyBaseline } : {}),
  });
  if (level === 'off' || level === 'shadow') { writePulseSnapshot(d.stateRoot, { at, world, kpi }); d.beat(changes.length); return report([], [], null); }
  if (body) d.maintWindow?.(probes);
  // ② decide spawns
  const state = mem.readState();
  const lastSpawn: Record<string, string> = {};
  for (const [k, v] of Object.entries(state.sent)) if (k.startsWith('spawn:')) lastSpawn[k.slice(6)] = v;
  const tick = pulseBudget(join(d.stateRoot, 'loop-agents', GUARDIAN_ID, 'tick-progress.json'), at, t0, gp('pulse_budget_sec') * 1000, clock,
    name => (require('../kit/guardian-pulse/pulse-turn.js') as typeof import('../kit/guardian-pulse/pulse-turn.js')).markPulseStep(d.stateRoot, name));
  const { deferred } = tick;
  for (const [id, stamp] of Object.entries(tick.done)) {
    if (!lastSpawn[id] || stamp > lastSpawn[id]!) lastSpawn[id] = stamp;
  }
  // LLM-PHASE-BY-GUARDIAN: LLM-0 probe every tick — a level/phase/floor change spawns the 연료관 at once (event fuel-level).
  const phaseMarks: Record<string, string> = {};
  const phasePorts = d.fuelPhase?.(state.sent, (k, v) => { phaseMarks[k] = v; });
  // GUARDIAN-ALLOC-PUBLISH-LIVE: the central brain supply — the allocation snapshot every tick (readers fall back past its max age).
  if (body) try { d.publishAllocation?.(); } catch { /* fail-open: the consumers' stale rule */ }
  let fuelLevel = false;
  let burnSample = false;
  if (body && phasePorts) { // only decides which subs are due
    const fp = require('./fuel-phase-run.js') as typeof import('./fuel-phase-run.js');
    try { fuelLevel = fp.fuelPhaseDue(phasePorts, { creditBurn: false }); } catch { fuelLevel = false; }
    try { burnSample = (require('../kit/resource-facts/codex-credit-burn.js') as typeof import('../kit/resource-facts/codex-credit-burn.js')).creditBurnDue(phasePorts); } catch { burnSample = false; }
  }
  // REMOTE-CRED-MIRROR-FRESH: an owner home whose last_refresh moved since the last pulse → the 열쇠지기 pushes the mirrors now
  const prevRefresh = new Map((prev?.world ?? []).filter(e => e.kind === 'credential').map(e => [e.id, e.lastSeen ?? null] as const));
  const ownerRefreshed = world.some(e => e.kind === 'credential' && !!e.lastSeen && !!prevRefresh.get(e.id) && Date.parse(e.lastSeen) > Date.parse(prevRefresh.get(e.id)!));
  // LLM-WINDOW-RESET-EVENT: precise wake — a known window reset time (+ wake_after_sec) passed after the snapshot → fuel-reset
  const fuelReset = (() => { try { const w = resetWakeMs(); return !!w && resetWakeDue(d.fuelSnapshot(), nowMs, w).length > 0; } catch { return false; } })();
  // CODEX-CREDIT-BURN: the burn sample rides the next fuel pass; a window-reset wake already runs that pass, so the sample
  // never renames the reset (the 연료관 spawn keeps its specific cause · runFuelPhase samples the burn in the same pass).
  if (burnSample && !fuelReset) fuelLevel = true;
  const due = dueSubAgents(worldEvents(world, { fuelLevel, ownerRefreshed, fuelReset }), lastSpawn, nowMs);
  // ③ the subs (CODE-BODY-TO-KIND): every sub runs on its shared kind (agent.yaml subs[].kind) — kpi-rollup (kit/kpi) or
  // resource-check (src/loop-agent/v3/resource-check.ts). What a sub looks at, what normal is, which card goes to whom with
  // what text and how often, and how its KPI reads are its params block; this body only gives the kinds its sensors (rows)
  // and its action ports (the effects, named by the agent.yaml action ids). The heavy view is shared, built lazily, closed at the end.
  let heavy: ReturnType<PulseDeps['heavy']> | null = null;
  const H = () => (heavy ??= d.heavy());
  let proposedRoute: ReturnType<typeof pickHost> | null = null;
  let awayRoute: ReturnType<typeof pickHost> | null = null;
  type HostLedger = { status: 'read'; actors: ReturnType<typeof readWorldView>['actors'] }
    | { status: 'ledger-absent' | 'ledger-unobservable' };
  let hostLedgerRead: HostLedger | undefined;
  const hostLedger = (): HostLedger => {
    if (hostLedgerRead) return hostLedgerRead;
    const path = resourceLedgerPath(d.stateRoot);
    try {
      if (!statSync(path).isFile()) return hostLedgerRead = { status: 'ledger-unobservable' };
    } catch (error) {
      return hostLedgerRead = { status: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'ledger-absent' : 'ledger-unobservable' };
    }
    try { return hostLedgerRead = { status: 'read', actors: readWorldView(path, d.now).actors }; }
    catch { return hostLedgerRead = { status: 'ledger-unobservable' }; }
  };
  const laneHosts = () => {
    const source = hostLedger();
    if (source.status !== 'read') return null;
    const { actors } = source;
    const schema = tryHostTagSchema();
    return [...new Set(actors.flatMap(a => a.host ? [a.host] : []))].flatMap(host => {
      const row = hostRowOf(actors, host);
      const actor = row && actors.find(a => a.id === `${row.kind}:${host}`);
      if (!row?.registered || row.state !== 'active' || actor?.declaredState === 'off') return [];
      const roles = Array.isArray(actor?.meta.roles) ? actor.meta.roles.map(String) : [];
      const tags = effectiveTags(row.tags, roles, schema);
      return tags.some(tag => ['role:gate', 'role:test', 'role:review', 'role:hand'].includes(tag)) ? [row] : [];
    });
  };
  const mine: Record<string, string> = {}; // sub-agents write their own state; the body merges only its marks at the end
  // GUARDIAN-SUBS: every detector of a sub reconciles what it saw (kit/case-ledger) · GUARDIAN-V3-SMART: plan ⊕ outcome rows
  const smart = (() => { try { return openGuardianSmart({ stateRoot: d.stateRoot, now: d.now, def, l0, address: GUARDIAN_SEAT }); } catch { return null; } })();
  const ladders: LadderResult[] = [];
  const lports = { stateRoot: d.stateRoot, now: d.now, l0, by: GUARDIAN_SEAT, post: (k: string, to: string, b: string) => d.post(k, to, b) };
  const ladder = (sub: SubAgentId, detector: string, obs: readonly DetectorObs[], o: { complete?: boolean; ownCard?: boolean } = {}) => {
    const spec = def.subs.find(x => x.id === sub); const det = spec?.detectors.find(x => x.id === detector);
    if (!spec || !det) return;
    try { ladders.push(reconcileDetector({ sub: { id: sub, name: spec.name }, det, obs, ports: lports, ...o })); } catch { /* fail-open: the subject is seen again next spawn */ }
  };
  // ── sensors: the world rows ⊕ the rows derived from them (usage summary · pack providers · CLI credential homes · the
  //    credential summary · the exposure scan · the reap result). Unknown here (no sensor this spawn) = null.
  let exposures: ExposureIn[] | null = null;
  // ELAN-GAP-GUARDIAN: the host-baseline sub's per-item results, kept as rows (kind baseline-drift · status drift = actionable)
  let convergeRows: Row[] | null = null;
  const convergeRowOf = (target: string, item: string): Row | null => convergeRows?.find(r => r.id === `${target}:${item}`) ?? null;
  // ELAN-GAP-GUARDIAN: assignments live inside runSub / host-converge, which CFA treats as not-yet-called here,
  // so a direct `convergeRows && …filter` narrows the let to null (never). Read it through a function.
  const driftCount = (): number | null => {
    const rowsNow = convergeRows;
    return rowsNow ? rowsNow.filter((r) => r.status === 'drift').length : null;
  };
  const scan = (): ExposureIn[] => (exposures ??= d.scanSecrets());
  let reapRows: Row[] | null = null;
  let handDiskRows: Row[] | null = null;
  let reliefRows: Row[] | null = null;
  let reliefWhy: string | null = null;
  // REMOTE-CRED-MIRROR-FRESH sensors: the owner's own codex homes (names · exp · last_refresh) vs each remote tab host's disk
  const ownerAccounts = (): OwnerAccount[] => creds.flatMap(c => { const a = ownerAccountName(c.provider); return a ? [{ account: a, expiresAt: c.expiresAt, lastRefresh: c.lastRefresh, connected: c.connected }] : []; });
  const remotePolicy = () => ({ minLeftH: gp('remote_cred_min_left_h'), lagMin: gp('remote_cred_lag_min'), leaseRenewBeforeH: gp('remote_lease_renew_before_h') });
  let remote: Map<string, RemoteMirrorVerdict> | null = null;
  const judgeHost = (host: string): RemoteMirrorVerdict => {
    let probe: RemoteProbe | null; try { probe = d.remoteProbe!(host); } catch { probe = null; }
    return judgeRemoteMirror(host, probe, ownerAccounts(), nowMs, remotePolicy());
  };
  const remoteRows = (): Row[] | null => {
    if (!d.remoteHosts || !d.remoteProbe) return null;
    if (!remote) { let hosts: string[]; try { hosts = d.remoteHosts(); } catch { return null; } remote = new Map(hosts.map(h => [h, judgeHost(h)] as const)); }
    return [...remote.values()].map(v => ({ kind: 'remote-credential', id: v.host, owner: null, status: v.status,
      facts: { mirror: v.mirror, lease: v.lease, why: v.why, missing: v.missing, noConfig: v.noConfig, stale: v.stale, refreshLeak: v.refreshLeak, deadLeases: v.deadLeases, minLeftH: v.minLeftH } }));
  };
  const watched = (): WatchedLeases[] | null => {
    const tab = remoteRows(), seen = new Set((tab ?? []).filter(r => r.facts.lease !== 'unknown').map(r => r.id));
    try { return d.watchedLeases?.(seen, gp('remote_lease_renew_before_h')) ?? null; } catch { return null; }
  };
  const leaseRows = (): Row[] | null => watched()?.map(w => ({ kind: 'watched-lease', id: w.host, owner: null, status: w.ended.length ? 'ended' : w.ending.length ? 'ending' : 'ok',
    facts: { near: w.ending.length ? 'near' : 'none', past: w.ended.length ? 'past' : 'none', deadLeases: w.ending, ended: w.ended, endsAt: w.endsAt,
      why: [w.ended.length ? `ended: ${w.ended.join(', ')}` : '', w.ending.length ? `ends soon: ${w.ending.join(', ')}` : ''].filter(Boolean).join(' · ') || 'every lease runs' } })) ?? null;
  // ── GUARDIAN-FULL-ELAN sensors (read once per pulse · null = unknown, never «none») ──
  const vmPolicy = (): organs.VmOrgansPolicy => ({ flapWindowMin: gp('vm_flap_window_min'), flapFails: gp('vm_flap_fails'), startFailWindowMin: gp('vm_start_fail_window_min'), drainStaleMin: gp('vm_drain_stale_min') });
  type VmView = { root: string; leases: organs.LeaseLike[]; catalog: organs.CatalogHostLike[]; cloud: ReadonlyMap<string, organs.CloudState> | null; hostRows: Row[] };
  let vmView: VmView | null | undefined;
  let cloudSeen: { states: ReadonlyMap<string, organs.CloudState> | null } | null = null;   // one cloud list per pulse
  const vm = (refresh = false): VmView | null => {
    if (vmView !== undefined && !refresh) return vmView;
    if (!d.resRoot) return (vmView = null);
    try {
      const root = d.resRoot();
      const burst = require('../res-graphs/burst.js') as typeof import('../res-graphs/burst.js');
      const cap = require('../res-graphs/capacity.js') as typeof import('../res-graphs/capacity.js');
      const leases = burst.loadLeases(root); const catalog = cap.loadCatalog(root, d.worldFacts);
      const cloudHosts = catalog.filter(h => h.kind === 'cloud').map(h => h.host);
      cloudSeen ??= { states: (() => { try { return d.cloudStates?.(cloudHosts) ?? null; } catch { return null; } })() };
      const cloud = cloudSeen.states;
      const hostRows = organs.vmHostRows({ catalog, leases, holds: organs.activeHolds(root, nowMs), absent: organs.readAbsent(root), cloud, nowMs, policy: vmPolicy() });
      return (vmView = { root, leases, catalog, cloud, hostRows });
    } catch { return (vmView = null); }
  };
  // WORKER-UNIFY: idle = the census — hand rows ⊕ the supply idle read the one census; a census whose pane listing or hand pool
  // could not be read is unknown (null), never «0 idle»
  let censusSeen: { c: import('../worker/census.js').WorkerCensus | null } | null = null;
  const census = (): import('../worker/census.js').WorkerCensus | null => {
    if (censusSeen) return censusSeen.c;
    let c: import('../worker/census.js').WorkerCensus | null; try { c = d.census?.() ?? null; } catch { c = null; }
    if (c && handsUnknown(c)) c = null;   // census.ts handsUnknown — the one «hands unknown» rule
    return (censusSeen = { c }).c;
  };
  let handRows: Row[] | null | undefined;
  const hands = (): Row[] | null => {
    if (handRows !== undefined) return handRows;
    const c = census();
    if (!c) return (handRows = null);
    const cloudHosts = new Set((vm()?.catalog ?? []).filter(h => h.kind === 'cloud').map(h => h.host));
    return (handRows = organs.censusHandRows(c, c.policy, cloudHosts, nowMs));   // the census's own assignable rule
  };
  const supply = (): Row[] | null => {
    const c = census();
    type PoolSnap = { waiting?: { ready?: number } };
    const snap = ((): PoolSnap | null => { try { return JSON.parse(readFileSync(join(d.stateRoot, 'loop-agents', 'guardian', 'hand-pool.json'), 'utf8')) as PoolSnap; } catch { return null; } })();
    if (!snap && !c) return null;
    const w = snap?.waiting ?? {};
    return [organs.supplyRow(typeof w.ready === 'number' ? w.ready : null, c?.kpi ?? null, hands() ?? [])];
  };
  // GUARDIAN-KPI-ACT sensors — review_slot_wait_p50 → per-host review caps (kit/review-host-caps) · the supervised graphs that
  // were never registered (kit/supervised-graphs · their snapshot = a KPI «?» until they fire)
  type ReviewView = { inputs: import('../kit/review-host-caps/live.js').ReviewHostCapsInputs; plan: import('../kit/review-host-caps/index.js').ReviewHostPlan };
  let reviewView: ReviewView | null | undefined;
  const reviewDone: string[] = [];
  const review = (): ReviewView | null => {
    if (reviewView !== undefined) return reviewView;
    let inputs: ReviewView['inputs'] | null; try { inputs = d.reviewHostCaps?.() ?? null; } catch { inputs = null; }
    if (!inputs) return (reviewView = null);
    const rhc = require('../kit/review-host-caps/index.js') as typeof import('../kit/review-host-caps/index.js');
    return (reviewView = { inputs, plan: rhc.planReviewHostCaps({ waitP50: inputs.waitP50, target: gp('review_slot_wait_p50_max'), hosts: inputs.hosts, policy: inputs.policy }) });
  };
  let supervisedRows: Row[] | null | undefined;
  const supervised = (): Row[] | null => {
    if (supervisedRows !== undefined) return supervisedRows;
    if (!d.supervisedGraphs) return (supervisedRows = null);
    let got: import('../kit/supervised-graphs/index.js').SupervisedGraph[] | null;
    try { got = d.supervisedGraphs(def.compiled?.supervises ?? []); } catch { got = null; }
    return (supervisedRows = got ? got.map(g => ({ kind: 'supervised-graph', id: g.graph, owner: null, status: g.status, facts: { file: g.file, kpis: g.kpis.join(',') || '-' } })) : null);
  };
  const pctOf = (e: WorldEntry) => (typeof e.facts.used === 'number' ? `${Math.round((e.facts.used as number) * 100)}%` : '?');
  const rows = (kind: string): readonly Row[] | null => {
    // ELAN-GAP-GUARDIAN (brain named baseline-converge 6×/24h): the state-converge sub's per-item results are the
    // organ's sensor rows — a host:item still off its baseline is a `drift` row the brain table can act on
    // (host-converge · the sub's own action id — a re-run is gated by its own retry_min sent marks).
    if (kind === 'baseline-drift') return convergeRows;
    if (kind === 'review-host') { const v = review(); return v ? v.plan.rows.map(r => ({ kind, id: r.host, owner: null, status: r.status, facts: { cap: r.cap, to: r.to, bound: r.bound, loadPerCpu: r.loadPerCpu, idle: r.idle, why: r.why, waitP50: v.plan.waitP50, target: v.plan.target } })) : null; }
    if (kind === 'review-rebalance') {
      const v = review(); if (!v) return null;
      const status = reviewDone.length ? 'raised' : v.plan.stuck ? 'stuck' : v.plan.violated ? 'violated' : 'ok';
      return [{ kind, id: 'review', owner: null, status, facts: { waitP50: v.plan.waitP50, target: v.plan.target, done: reviewDone.join(' · '), raises: reviewDone.length } }];
    }
    if (kind === 'supervised-graph') return supervised();
    if (kind === 'fuel') {
      const v = judgeFuel(world); const has = world.some(e => e.kind === 'account');
      return [{ kind, id: 'llm-usage', owner: null, status: v.stale ? 'stale' : has ? 'ok' : 'missing', facts: { value: v.value, stale: v.stale, has, stuck: v.stuck, low: v.low, dry: v.dry, floorGone: v.floorGone } }];
    }
    if (kind === 'provider') {
      if (!routes) return null;
      const dry = judgeFuel(world).dry;
      return Object.keys(routes.providers).map(prov => ({ kind, id: prov, owner: null, status: dry.includes(prov) ? 'dry' : 'ok',
        facts: { route: routes.providers[prov]!.join(' → ') || '(크레딧만)', accounts: world.filter(e => e.kind === 'account' && e.facts.pack === prov).map(e => `${e.id} ${pctOf(e)}${e.facts.resetsIn ? ` 리셋 ${String(e.facts.resetsIn)}` : ''}`).join(' · ') } }));
    }
    if (kind === 'credential-home') return creds.filter(c => c.home).map(c => {
      const due = refreshDue(c, nowMs, { beforeH: gp('key_refresh_before_h'), afterDays: gp('key_refresh_after_days') });
      return { kind, id: credentialId(c), owner: null, status: due ? 'due' : 'ok', facts: { home: c.home, refreshable: c.refreshable ?? null, refreshDue: due } };
    });
    if (kind === 'keys') return [{ kind, id: 'credentials', owner: null, status: 'ok', facts: { value: judgeKeys(world, scan()).value, soon: unrefreshedSoon(creds, nowMs, gp('key_refresh_before_h')).map(credentialId) } }];
    if (kind === 'exposure') return scan().map(x => ({ kind, id: `${x.store}:${x.rowId}`, owner: null, status: 'exposed', facts: { ...x, prefixLen: x.prefix.length } }));
    if (kind === 'reap-host') return reapRows;
    if (kind === 'hand-disk-host') return handDiskRows;
    if (kind === 'host-load-host') return reliefRows;
    if (kind === 'remote-credential') return remoteRows();
    if (kind === 'watched-lease') return leaseRows();
    if (kind === 'owner-account') {
      if (!d.accountTag) return null;
      const tagged = creds.flatMap(c => { const a = ownerAccountName(c.provider); if (!a || !c.home) return []; let tag: string | null; try { tag = d.accountTag!(c.home); } catch { tag = null; } return [{ account: a, tag }]; });
      const dups = duplicateOwnerAccounts(tagged);
      return [{ kind, id: 'owner-homes', owner: null, status: dups.length ? 'duplicate' : 'ok', facts: { dups, homes: tagged.length, unknown: tagged.filter(t => !t.tag).map(t => t.account) } }];
    }
    // GUARDIAN-FULL-ELAN receptors (kit/res-organs): the RES lease ledger · the cloud lists · the live panes → rows
    if (kind === 'vm-host') { const v = vm(); return v ? v.hostRows : null; }
    if (kind === 'vm-lease') { const v = vm(); return v ? organs.vmLeaseRows(v.leases, v.cloud, nowMs, vmPolicy()) : null; }
    if (kind === 'swarm-child') { const v = vm(); return v ? organs.swarmRows(organs.readSwarm(d.stateRoot), v.leases, nowMs, gp('swarm_reclaim_grace_min')) : null; }
    if (kind === 'hand') return hands();
    if (kind === 'supply') return supply();
    return world.filter(e => e.kind === kind);
  };
  // ── action ports (the effects only — when, on what and how often is the sub's params block) ──
  const firePorts: Record<string, (t: { region: string; key: string; fire?: string; cause?: string }, args: Readonly<Record<string, unknown>>) => ActResult> = {
    // ladder ② input cut — lower the consumer-read cap of the declared stages one step for a while (GATE-DESK pregate · DSP hands)
    'input-cut': (t, args) => {
      const stages = Array.isArray(args.stages) ? args.stages.filter((x): x is string => typeof x === 'string') : [];
      const done: string[] = []; const outside: string[] = []; const unknown: string[] = []; const refused: string[] = [];
      const untilMs = nowMs + gp('fire_input_cut_ttl_min') * 60_000; const why = `${t.fire ?? t.key} ${t.cause ?? ''}`.trim();
      // GUARDIAN-CLAMP-PER-HOST: every clamp is one GUARDIAN knob row (kit/elan-ledger) — verified halfway through its life on the
      // stage queue (grew = it starved the stage → reverted → the read lifts it · 2 in a row → frozen ⊕ Rx to OP · a frozen knob clamps no more)
      const knob = (name: string, from: number, to: number, range: readonly [number, number], queue: number): string | null => {
        try {
          const el = require('../kit/elan-ledger/index.js') as typeof import('../kit/elan-ledger/index.js');
          const ep = d.ledgerPolicy ?? el.loadElanLedgerPolicy(); const file = el.knobPath(d.stateRoot, 'GUARDIAN', ep);
          const row = el.knobChange({ elan: 'GUARDIAN', knob: name, from, to, clamp: range, reason: why, verify_at: new Date(nowMs + (untilMs - nowMs) / 2).toISOString(),
            revert_if: `${name.split('.')[2]}.queue > ${queue}` }, el.readKnobs(file), d.now, ep.knob.freezeTtlMin);
          el.appendKnob(file, [row]);
          return row.id;
        } catch (e) { refused.push(`${name} ${String(e instanceof Error ? e.message : e).slice(0, 80)}`); return null; }
      };
      // CORE4-COUNCIL-WHOLE-BOARD (대표 12-17 03:1x «1차원적 판단을 안 하게»): the whole board first — a stage the confirmed board holds
      // (its cap is not its bound: the per-host slot cap binds · or its host ledgers split = unmeasured) is not cut: cutting it moves
      // nothing / measures nothing. The cut that runs cites the board id. Fail-open: no card / a stale card = the cut as before.
      const board = (() => { try {
        const bl = require('../coordination/board-live.js') as typeof import('../coordination/board-live.js');
        const b = require('../coordination/board.js') as typeof import('../coordination/board.js');
        // read only — the card is refreshed by the council and the TC board.read node (one detached whole read · single flight)
        const pol = bl.loadCore4Policy(); const card = bl.readBoardCard(d.stateRoot, GUARDIAN_ID);
        const fresh = !!card && nowMs - Date.parse(card.at) <= pol.cardMaxAgeMin * 60_000;
        return { id: fresh ? card!.board : null, hold: (stage: string) => b.cardHoldsStage(card, stage, nowMs, pol.cardMaxAgeMin) };
      } catch { return { id: null, hold: (_: string): string | null => null }; } })();
      const held: string[] = [];
      for (const stage of stages) {
        const boardHold = board.hold(stage);
        if (boardHold) { held.push(`${stage} 판 보류(${boardHold})`); continue; }
        let lane: readonly string[] | null; try { lane = d.stageHosts?.(stage) ?? null; } catch { lane = null; }
        // GUARDIAN-INPUT-CUT-LANE (12-09 03:5x · 출처: five pr-facts spot hosts outside the pregate lane cut test 6→1 · pregate room 0
        // with 12 queued): cutting a stage whose lane never runs on the hot host takes no load off it — skip that stage.
        if (t.region === 'host' && lane && lane.length && !lane.includes(t.key)) { outside.push(stage); continue; }
        let current: number | null; try { current = d.stageCap?.(stage) ?? null; } catch { current = null; }
        let queue: number | null; try { queue = d.stageQueue?.(stage) ?? null; } catch { queue = null; }
        // GUARDIAN-INPUT-CUT-LANE (12-09 07:54 KST · 출처: the stage-slots snapshot was 28 min stale → stageCap null → «test ?→1 · impl ?→1»
        // for an hour): an unknown cap is never cut to the floor — the clamp does not invent a cap. An unknown queue = no verify → no clamp.
        if (current === null || queue === null) { unknown.push(stage); continue; }
        const floor = Math.max(1, d.stageFloor?.(stage) ?? 1);
        if (t.region === 'host') {
          // GUARDIAN-CLAMP-PER-HOST (12-09 19:46 KST · 출처: minim5 load 60/18 clamped the whole test stage 6→4 for an hour — msb1 and the
          // spots idle · lands/h fell): an overloaded host closes ITS room in the lane; the stage is cut only when every lane host is clamped.
          const id = knob(`guardian.clamp.${stage}.host.${t.key}`, 1, 0, [0, 1], queue);
          if (!id) continue;
          organs.writeHostClamp(d.stateRoot, { stage, host: t.key, untilMs, why, at, knob: id }, nowMs);
          const clamped = organs.activeHostClamps(d.stateRoot, nowMs)[stage] ?? [];
          const all = !!lane && lane.length > 0 && lane.every(h => clamped.includes(h));
          if (!all) { done.push(`${stage} 호스트 ${t.key} 닫음 (~${new Date(untilMs).toISOString().slice(11, 16)}Z · 단계 상한 ${current} 그대로)`); continue; }
        }
        if (current <= floor) { done.push(`${stage} 이미 하한 ${floor}`); continue; }   // already at the floor — nothing to cut here
        const to = Math.max(floor, current - gp('fire_input_cut_step'));
        const id = knob(`guardian.clamp.${stage}.cap`, current, to, [floor, current], queue);
        if (!id) continue;
        const c = organs.writeClamp(d.stateRoot, { stage, current, step: gp('fire_input_cut_step'), untilMs, why, at, floor, knob: id }, nowMs);
        try { d.clampInput?.(stage, at); } catch { /* the watch is observation · an unknown input reads as stale (clamp-clear) */ }
        done.push(`${stage} ${current}→${c.cap}${t.region === 'host' ? ' (레인 호스트 전부 과부하)' : ''} (~${c.until.slice(11, 16)}Z)`);
      }
      const off = [held.length ? held.join(' · ') : '', board.id ? `판 ${board.id}` : '', outside.length ? `${outside.join('·')} 줄 밖(${t.key})` : '', unknown.length ? `${unknown.join('·')} 상한·대기 모름(stage-slots 스냅샷 낡음)` : '',
        refused.length ? `손잡이 거절 ${refused.join(' · ')}` : ''].filter(Boolean).join(' · ');
      smart?.record({ action: 'input-cut', target: t.key, kind: t.region, ok: done.length > 0, line: [done.join(' · '), off].filter(Boolean).join(' · ') || 'every stage at its floor' });
      if (done.length) return { ok: true, line: `입력 줄이기 ${done.join(' · ')}${off ? ` · ${off}` : ''}` };
      return { ok: false, line: off ? `입력 줄이기 없음 — ${off}` : '모든 단계가 이미 바닥 — 줄일 입력 없음' };
    },
    // ladder ③ VM burst — inside the month cap and the per-day count · the lease graph starts/verifies/stops it · one child Elan
    // carries its life (vm-burst template) · the guardian reclaims it at TTL whatever the child did (swarm-child rows)
    'vm-burst': (t) => {
      const v = vm(); if (!v) return { ok: false, line: '임대 원장 없음(이 설치)' };
      const burst = require('../res-graphs/burst.js') as typeof import('../res-graphs/burst.js');
      const spendKit = require('../res-graphs/spend.js') as typeof import('../res-graphs/spend.js');
      const budget = spendKit.readResBudget(); const month = spendKit.monthSpend(v.leases as import('../res-graphs/burst.js').Lease[], d.now, budget);
      const ttlMin = gp('fire_vm_burst_ttl_min');
      const pick = organs.pickBurst({ catalog: v.catalog, leases: v.leases, hostRows: v.hostRows, spend: { estKrw: month.estKrw, capKrw: month.capKrw, usdKrw: month.usdKrw }, nowMs, requester: GUARDIAN_SEAT,
        policy: { ttlMin, perDayMax: gp('fire_vm_burst_per_day_max') } });
      if ('refused' in pick) { smart?.record({ action: 'vm-burst', target: t.key, kind: t.region, ok: false, line: pick.why }); return { ok: false, line: `VM 버스트 안 함(${pick.refused}) — ${pick.why}` }; }
      const lease = burst.requestLease(v.root, { host: pick.host, ttlMin, reason: `guardian ${t.fire ?? t.key} ${t.cause ?? ''}`.trim(), requester: GUARDIAN_SEAT, ratePerHourUsd: pick.rateUsd }, d.now);
      let spawn = 'no elan port';
      try { const r = d.spawnElan?.('vm-burst', `burst ${pick.host} lease ${lease.id} ttl ${ttlMin}m for ${t.key}`); if (r) spawn = r.line; } catch (e) { spawn = `spawn threw ${String(e).slice(0, 80)}`; }
      organs.recordChild(d.stateRoot, { id: `vm-burst:${lease.id}`, template: 'vm-burst', host: pick.host, lease: lease.id, startedAt: at, ttlMin, spawn });
      vm(true);
      smart?.record({ action: 'vm-burst', target: pick.host, kind: 'host', ok: true, line: `${lease.id} ₩${pick.costKrw} ${spawn}` });
      return { ok: true, line: `VM 버스트 ${pick.host} 임대 ${lease.id} · ${ttlMin}분 · ₩${pick.costKrw} 상한 안 · 자식 엘란 ${spawn}` };
    },
  };
  const actPorts: Record<string, (row: Row) => ActResult> = {
    // GUARDIAN-FULL-ELAN vm sub ports (kit/res-organs) — every effect has its undo (a hold expires · the overlay clears · the note)
    'flap-hold': (row) => {
      const v = vm(); if (!v) return { ok: false, line: '임대 원장 없음' };
      const why = row.status === 'start-failed' ? `start failed (${String(row.facts.reason)})` : `${String(row.facts.fails)} failed leases in ${String(row.facts.windowMin)}m`;
      const h = organs.writeHold(v.root, { host: row.id, untilMs: nowMs + gp('vm_flap_hold_min') * 60_000, why, by: GUARDIAN_SEAT, at }, nowMs);
      vm(true);
      smart?.record({ action: 'flap-hold', target: row.id, kind: 'vm-host', ok: true, line: `until ${h.until}` });
      return { ok: true, line: `hold ${row.id} until ${h.until.slice(11, 16)}Z — ${why}`, log: `flap-hold ${row.id}` };
    },
    'catalog-mark': (row) => {
      const v = vm(); if (!v) return { ok: false, line: '임대 원장 없음' };
      if (row.status === 'returned') { const ok = organs.clearAbsent(v.root, row.id); vm(true); return { ok, line: `${row.id} listed again — the catalog offers it`, log: `catalog-clear ${row.id}` }; }
      const a = organs.setAbsent(v.root, row.id, `cloud list (${String(row.facts.cloud)})`, at); vm(true);
      smart?.record({ action: 'catalog-mark', target: row.id, kind: 'vm-host', ok: true, line: `absent since ${a.since}` });
      return { ok: true, line: `${row.id} not leasable — absent from the cloud list since ${a.since}`, log: `catalog-mark ${row.id}` };
    },
    'lease-close': (row) => {
      const verdict = organs.closeVerdict(row);
      if (!verdict.ok) return { ok: false, line: verdict.why };
      const v = vm(); if (!v) return { ok: false, line: '임대 원장 없음' };
      const burst = require('../res-graphs/burst.js') as typeof import('../res-graphs/burst.js');
      let done = false;
      try {
        done = burst.withLeaseLock(v.root, 'guardian', () => {
          const l = burst.loadLeases(v.root).find(x => x.id === row.id);
          if (!l || l.state !== 'draining') return false;
          burst.updateLease(v.root, row.id, { state: 'stopped', stoppedAt: at, note: verdict.note });
          burst.receipt(v.root, { kind: 'lease-auto-closed', lease: row.id, host: row.facts.host, by: GUARDIAN_SEAT, undo: verdict.undo }, d.now);
          try { burst.revokePermit(v.root, String(row.facts.host)); burst.unregisterBurstHost(v.root, String(row.facts.host)); } catch { /* no permit / room line */ }
          return true;
        });
      } catch { done = false; }
      vm(true);
      smart?.record({ action: 'lease-close', target: row.id, kind: 'vm-lease', ok: done, line: verdict.note });
      return done ? { ok: true, line: verdict.note, log: `lease-close ${row.id}` } : { ok: false, line: 'lease lock busy or the lease moved — next spawn' };
    },
    'swarm-reclaim': (row) => {
      const v = vm(); if (!v) return { ok: false, line: '임대 원장 없음' };
      const burst = require('../res-graphs/burst.js') as typeof import('../res-graphs/burst.js');
      let line: string;
      try { const l = burst.markRequesterDone(v.root, String(row.facts.lease), d.now); line = `${l.id} ${l.state} (TTL ${String(row.facts.ttlMin)}m 지남 → 반납)`; }
      catch (e) { return { ok: false, line: `반납 실패 ${String(e).slice(0, 80)}` }; }
      organs.markReclaimed(d.stateRoot, row.id, line, at); vm(true);
      smart?.record({ action: 'swarm-reclaim', target: row.id, kind: 'swarm-child', ok: true, line });
      return { ok: true, line, log: `swarm-reclaim ${row.id}` };
    },
    // GUARDIAN-KPI-ACT — one host's review cap +step inside its own bound (the plan) · the port writes POOL-CAPS
    // ELAN-GAP-GUARDIAN (brain named baseline-converge 6×/24h): the brain pick runs the host-baseline sub now — a
    // sweep on this pulse converges the row's item (retry_min sent marks gate a too-soon re-fix; rights.yaml still denies).
    ...(d.converge ? { 'host-converge': (row: Row): ActResult => {
      const spec = def.subs.find(s => s.kind === 'state-converge' && s.stateConverge);
      if (!spec) return { ok: false, line: 'state-converge 서브 정의 없음(agent.yaml)' };
      const sc = require('../loop-agent/v3/state-converge.js') as typeof import('../loop-agent/v3/state-converge.js');
      const pre = `converge:${spec.id}:`;
      // a brain pick is the action that moves the breached KPI — drop this row's retry mark so the sweep can fix it now
      const sent = Object.fromEntries(Object.entries({ ...state.sent, ...mine }).filter(([k]) => k.startsWith(pre) && k !== `${pre}retry:${row.id}`).map(([k, v]) => [k.slice(pre.length), v]));
      let r: ReturnType<typeof sc.runStateConverge>;
      try { r = sc.runStateConverge(spec.stateConverge!, { ...d.converge!(), at, nowMs, stateRoot: d.stateRoot, sent, mark: (k, v) => { mine[`${pre}${k}`] = v; }, post: (k, to, b) => d.post(k, to, b), ladder: (det, obs, o) => ladder(spec.id, det, obs, o) }); }
      catch (e) { return { ok: false, line: `수렴 실행 실패 ${String(e).slice(0, 120)}` }; }
      convergeRows = r.results.filter(x => x.status !== 'ok' && x.status !== 'converged' && x.status !== 'pending-restart')
        .map(x => ({ kind: 'baseline-drift', id: `${x.target}:${x.item}`, owner: null, status: x.status === 'denied' || x.status === 'no-fix' ? x.status : 'drift', facts: { status: x.status, why: x.why.slice(0, 300) } }));
      const after = convergeRowOf(row.id.split(':')[0] ?? '', row.id.split(':')[1] ?? '');
      const ok = !after || after.status === 'denied' || after.status === 'no-fix';
      smart?.record({ action: 'host-converge', target: row.id, kind: 'baseline-drift', ok, line: r.kpi.value.slice(0, 200), why: String(row.facts.why) });
      return { ok: true, line: `기준선 재수렴 — ${r.kpi.value}`, log: `host-converge ${row.id}` };
    } } : {}),
    ...(d.setReviewHostCap ? { 'review-cap-raise': (row: Row): ActResult => {
      const v = review(); const plan = v?.plan.raises.find(x => x.host === row.id);
      if (!v || !plan) return { ok: false, line: `${row.id} 계획 없음` };
      let r: { ok: boolean; line: string };
      try { r = d.setReviewHostCap!(plan.host, plan.from, plan.to, v.inputs.policy); } catch (e) { r = { ok: false, line: `raise threw ${String(e).slice(0, 80)}` }; }
      if (r.ok) reviewDone.push(`${plan.host} ${plan.from}→${plan.to}`);
      smart?.record({ action: 'review-cap-raise', target: plan.host, kind: 'review-host', ok: r.ok, line: r.line.slice(0, 200), why: String(row.facts.why) });
      return { ok: r.ok, line: r.line, log: `review-cap-raise ${plan.host} ${r.ok ? `${plan.from}→${plan.to}` : 'failed'}` };
    } } : {}),
    ...(d.registerGraph ? { 'register-graph': (row: Row): ActResult => {
      const file = typeof row.facts.file === 'string' ? row.facts.file : null;
      if (!file) return { ok: false, line: `${row.id} 선언 파일 없음` };
      let r: { ok: boolean; line: string };
      try { r = d.registerGraph!(file); } catch (e) { r = { ok: false, line: `register threw ${String(e).slice(0, 80)}` }; }
      smart?.record({ action: 'register-graph', target: row.id, kind: 'supervised-graph', ok: r.ok, line: r.line.slice(0, 200) });
      if (r.ok) supervisedRows = (supervisedRows ?? []).map(x => (x.id === row.id ? { ...x, status: 'registered' } : x));   // the rows re-read after an act
      return { ok: r.ok, line: r.line, log: `register-graph ${row.id} ${r.ok ? 'ok' : 'failed'}` };
    } } : {}),
    'route-away': (row) => {
      const source = hostLedger();
      if (source.status === 'ledger-unobservable') return { ok: false, line: source.status, log: `route-away ${row.id} · ${source.status}` };
      awayRoute = pickHost(H().view.probes.filter(probe => {
        if (probe.host === row.id) return false;
        if (source.status !== 'read') return source.status === 'ledger-absent';
        const host = hostRowOf(source.actors, probe.host);
        return !!host?.registered && host.health === 'ready' && host.state === 'active'
          && !source.actors.some(actor => actor.id === `${host.kind}:${host.host}` && actor.declaredState === 'off');
      }));
      const absent = source.status === 'ledger-absent';
      if (absent) awayRoute.why += ' · ledger-absent';
      H().ports.writeRoute({ ...awayRoute, at });
      const routeTo = awayRoute.host;
      const line = routeTo ? `new work → ${routeTo}` : 'no other host to route to';
      return { ok: !!routeTo, line: absent ? `${line} · ledger-absent` : line, ...(absent ? { log: `route-away ${row.id} · ledger-absent` } : {}) };
    },
    'refresh-fuel': () => {
      let refreshed: { ok: boolean; line: string };
      try { d.refreshFuel(); refreshed = { ok: true, line: 'eln usage status-cache' }; } catch (e) { refreshed = { ok: false, line: `refresh failed — ${(e instanceof Error ? e.message : String(e)).slice(0, 100)}` }; /* keep the old numbers */ }
      world = [...world.filter(e => e.kind !== 'account'), ...annotateRoutes(accountEntries(d.fuelSnapshot(), nowMs, resetWakeMs()), routes)];
      const stale = judgeFuel(world).stale;
      smart?.record({ action: 'refresh-fuel', target: 'llm-usage', kind: 'fuel', ok: refreshed.ok && !stale, line: refreshed.ok && stale ? 'refreshed but still stale' : refreshed.line });
      return { ...refreshed, ...(refreshed.ok ? { log: 'refresh' } : {}) };
    },
    // KEYS-PROACTIVE-REFRESH: the CLI's own refresh → verified on disk (last_refresh moved) · a home this install cannot refresh has no port
    ...(d.refreshKey ? { 'refresh-key': (row: Row): ActResult => {
      const c = creds.find(x => credentialId(x) === row.id)!;
      let r: KeyRefreshResult;
      try { r = d.refreshKey!(c.home!); } catch (e) { r = { ok: false, before: { lastRefresh: c.lastRefresh, expiresAt: c.expiresAt }, after: { lastRefresh: c.lastRefresh, expiresAt: c.expiresAt }, line: `refresh threw (${String(e).slice(0, 80)})` }; }
      const ok = r.ok && refreshAdvanced(r);
      smart?.record({ action: 'refresh-key', target: row.id, kind: 'credential', ok, line: r.line.slice(0, 200), why: String(row.facts.refreshDue) });
      if (ok) {
        creds = creds.map(x => (x === c ? { ...x, expiresAt: r.after.expiresAt, lastRefresh: r.after.lastRefresh } : x));
        world = [...world.filter(e => e.kind !== 'credential'), ...credentialEntries(creds, nowMs)];
      }
      // GUARDIAN-ORGANS-FOUR-4 — the key-renew action leaves a fire-receipt in the shared kit/fire ledger
      // (the same ledger runFire writes): one receipt per CLI self-refresh attempt, fail-soft on IO.
      try {
        const fsmod = require('node:fs') as typeof import('node:fs');
        const p = require('node:path') as typeof import('node:path');
        const fire = require('../kit/fire/index.js') as typeof import('../kit/fire/index.js');
        const receiptsPath = fire.fireReceiptsPath(d.stateRoot, 'guardian');
        fsmod.mkdirSync(p.dirname(receiptsPath), { recursive: true });
        fsmod.appendFileSync(receiptsPath, `${JSON.stringify({ at: d.now.toISOString(), agent: 'guardian', sub: 'fire', action: 'refresh-key', target: row.id, ok, by: 'self-refresh', line: r.line.slice(0, 200) })}\n`);
      } catch { /* observation only — the pulse never fails on a receipt */ }
      return { ok, line: r.line, log: `refresh ${row.id} ${ok ? 'ok' : 'failed'}` };
    } } : {}),
    // REMOTE-CRED-MIRROR-FRESH: push the owner's access mirrors → re-probe the host → normal only when the disk says so
    ...(d.mirrorPush && d.remoteProbe ? { 'mirror-push': (row: Row): ActResult => {
      const before = remote?.get(row.id);
      if (before && (before.expiryRejections.length || before.consumerIssues.length)) {
        // Record the outage before a successful push makes this detector normal.
        ladder('keys', 'remote-mirror-fresh', [{ subject: row.id, normal: false, why: before.why }],
          { complete: false, ownCard: true });
      }
      let r: { ok: boolean; line: string };
      try { r = d.mirrorPush!(row.id); } catch (e) { r = { ok: false, line: `mirror push threw (${String(e).slice(0, 80)})` }; }
      const after = judgeHost(row.id); remote?.set(row.id, after);
      const ok = r.ok && (after.mirror === 'ok' || after.mirror === 'config-missing');
      try { debug.log('guardian.keys', 'mirror-push-receipt', { host: row.id, ok, accountExpiries: after.accountExpiries }); } catch { /* diagnostics only */ }
      smart?.record({ action: 'mirror-push', target: row.id, kind: 'credential', ok, line: `${r.line.slice(0, 120)} → ${after.why.slice(0, 80)}`, why: String(row.facts.why) });
      return { ok, line: `${r.line.slice(0, 120)} → ${after.why}`, log: `mirror-push ${row.id} ${ok ? 'ok' : 'failed'}` };
    } } : {}),
    // REMOTE-CRED-MIRROR-FRESH: an expired static lease makes the remote key resolver fail closed (every turn) → renew it
    ...(d.leaseRenew && d.remoteProbe ? { 'lease-renew': (row: Row): ActResult => {
      const names = (row.facts.deadLeases as readonly string[] | undefined) ?? [];
      let r: { ok: boolean; line: string };
      try { r = d.leaseRenew!(row.id, names); } catch (e) { r = { ok: false, line: `lease renew threw (${String(e).slice(0, 80)})` }; }
      if (row.kind === 'watched-lease') { // proven by HQ's own ledger: this computer's disk is not read
        const now = watched()?.find(w => w.host === row.id), ok = r.ok && !!now && !now.ending.length;
        smart?.record({ action: 'lease-renew', target: row.id, kind: 'credential', ok, line: `${names.join(',')} ${r.line.slice(0, 100)}`, why: String(row.facts.why) });
        return { ok, line: `${names.join(',')} ${r.line.slice(0, 120)}`, log: `lease-renew ${row.id} ${ok ? 'ok' : 'failed'}` };
      }
      const after = judgeHost(row.id); remote?.set(row.id, after);
      const ok = r.ok && after.lease === 'ok';
      smart?.record({ action: 'lease-renew', target: row.id, kind: 'credential', ok, line: `${names.join(',')} ${r.line.slice(0, 100)}`, why: String(row.facts.why) });
      return { ok, line: `${names.join(',')} ${r.line.slice(0, 120)} → ${after.why}`, log: `lease-renew ${row.id} ${ok ? 'ok' : 'failed'}` };
    } } : {}),
  };
  // GUARDIAN-FULL-ELAN: every OK act of this pulse is stamped `${action}:${target}` (the resident self-check's «acted» — acting = not stuck)
  const actedNow: Record<string, string> = {};
  for (const [k, f] of Object.entries(actPorts)) actPorts[k] = (row) => { const r = f(row); if (r.ok) actedNow[`${k}:${row.id}`] = at; return r; };
  for (const [k, f] of Object.entries(firePorts)) firePorts[k] = (t, args) => { const r = f(t, args); if (r.ok) actedNow[`${k}:${t.region}:${t.key}`] = at; return r; };
  // GUARDIAN-STATE-STALE-CREDITS: the age of the ONE llm-state fact vs llm/accounts.yaml levels.state_max_age_min → raise /
  // resolve the `guardian-llm-state-stale` incident (owner RUN-DOCTOR). Read after the pass, so a pass that just wrote is fresh.
  const stateWatch = (cause: string | null): { stale: boolean; ageMin: number | null; maxMin: number; outcome: string } | null => {
    if (!d.stateWatchIo) return null;
    try {
      const dec = require('../kit/resource-facts/llm-decide.js') as typeof import('../kit/resource-facts/llm-decide.js');
      const acc = require('../kit/resource-facts/llm-accounts.js') as typeof import('../kit/resource-facts/llm-accounts.js');
      const w = require('../kit/resource-facts/llm-state-watch.js') as typeof import('../kit/resource-facts/llm-state-watch.js');
      dec.resetLlmDecisionCache();
      const st = dec.latestState(dec.readLlmPolicyEvents(nowMs).events);
      const maxMin = acc.loadLlmAccountPack().pack?.levels.stateMaxAgeMin;
      if (maxMin === undefined) return null;
      const v = w.judgeStateAge(st?.at ?? null, maxMin, nowMs);
      if (v.stale) { try { (require('../debug/log.js') as typeof import('../debug/log.js')).debug.log('guardian.fuel', 'state-stale', { at: v.at, ageMin: v.ageMin, maxMin, by: 'pulse', cause }, { level: 'error' }); } catch { /* */ } }
      const outcome = w.watchStateAge(d.stateWatchIo!(), v, { by: GUARDIAN_SEAT, cause, resolveOnFresh: true, now: new Date(nowMs) });
      return { stale: v.stale, ageMin: v.ageMin, maxMin, outcome };
    } catch { return null; }
  };
  const runPorts: Record<string, () => RunResult | null> = {
    'scale-proposal': () => {
      const h = H();
      const pol = d.policy ? (() => { try { return d.policy!(); } catch { return undefined; } })() : undefined;
      const fuel = (() => { try { return judgeFuel(world); } catch { return { low: [], exhausted: [] }; } })();
      // Source: PR #40385 lease-versus-fuel contract (at least one low/exhausted account sets fuelLow)
      const fuelLow = fuel.low.length + fuel.exhausted.length > 0;
      const cutWindow = (() => { try { return d.cutWindow?.() ?? false; } catch { return false; } })();
      const view = { ...h.view, ...(pol ? { policy: pol } : {}), cutWindow, fuelLow };
      const r = runGuardian(view, h.ports, new Set(['scale']));
      const plan = planGuardian(view);
      proposedRoute = plan.route;
      return { facts: { maxRatio: r.kpi.maxRatio, overloaded: r.kpi.overloaded, route: proposedRoute.host,
        ...(plan.idlePressure.length ? { idlePressure: plan.idlePressure } : {}) }, log: [...r.proposals, ...r.escalations] };
    },
    reap: () => {
      const h = H();
      const pol = d.policy ? (() => { try { return d.policy!(); } catch { return undefined; } })() : undefined;
      const view = pol ? { ...h.view, policy: pol } : h.view;
      const before = planGuardian(view).reap; const r = runGuardian(view, h.ports, new Set(['sanitize']));
      const n = Object.values(r.reaped).reduce((a, b) => a + b, 0);
      reapRows = [...h.view.procs.keys()].filter(host => h.view.procs.get(host) !== null).map(host => {
        const cands = before.get(host)?.length ?? 0; const killed = r.reaped[host] ?? 0; const skipped = r.skipped[host] ?? 0; const left = Math.max(0, cands - killed);
        if (cands) smart?.record({ action: 'reap', target: host, kind: 'host', ok: killed > 0 || skipped === 0, line: `killed ${killed} · skipped ${skipped} of ${cands}`, ...(killed === 0 && skipped ? { cause: `exact-PID reap skipped ${skipped} (changed/gone)` } : {}) });
        return { kind: 'reap-host', id: host, owner: null, status: left ? 'orphans' : 'ok', facts: { cands, killed, skipped, left } };
      });
      return { facts: { n, byHost: Object.entries(r.reaped).map(([k, v]) => `${k} ${v}`).join(' '), left: r.kpi.orphansOver2h - n }, log: n ? [`reaped ${n}`] : [] };
    },
    // GUARDIAN-LOAD-ACT-BODY — a host over the act line for sustain_min: drain → certain-orphan reap (exact PID) → OP card for the
    // rest → release on recovery (kit/host-load-relief · graphs/policies/host-load-relief.yaml) · one host-load-host row per probed host
    'host-load-relief': () => {
      if (!d.hostLoadRelief) return null;
      let r: import('../kit/host-load-relief/index.js').ReliefResult | null;
      // the stage allocator's view (lane hosts · cap · floor) — a drained host that is its whole lane cuts the stage to its floor
      const lanes = { hosts: (s: string) => d.stageHosts?.(s) ?? null, cap: (s: string) => d.stageCap?.(s) ?? null, floor: (s: string) => d.stageFloor?.(s) ?? null };
      try { r = d.hostLoadRelief(probes, (key, body) => d.post(key, 'OP', body), lanes); }
      catch (e) { reliefWhy = `host-load-relief threw ${String(e instanceof Error ? e.message : e).slice(0, 160)}`; reliefRows = null; return { facts: { error: reliefWhy, sustained: 0, reaped: 0, drained: 0 }, log: [reliefWhy] }; }
      if (!r) return null;
      reliefRows = r.hosts.map(h => ({ kind: 'host-load-host', id: h.host, owner: null, status: h.status, facts: { ratio: h.ratio, drained: h.drained, reaped: h.reaped.length, human: h.human, acted: h.acted, why: h.why } }));
      for (const h of r.hosts) {
        if (!h.acted) continue;
        actedNow[`host-load-relief:${h.host}`] = at;
        smart?.record({ action: 'host-load-relief', target: h.host, kind: 'host', ok: true, line: h.why.slice(0, 200) });
      }
      const sustained = r.hosts.filter(h => h.status === 'sustained');
      reliefWhy = sustained.length ? sustained.map(h => `${h.host} ${h.why}`).join(' · ').slice(0, 300)
        : `act line not crossed long enough — ${r.hosts.filter(h => h.status === 'over').map(h => `${h.host} ${h.ratio}`).join(' ') || 'no host over'}${r.enabled ? '' : ' · repair off'}`;
      return { facts: {
        sustained: sustained.length, drained: r.hosts.filter(h => h.drained).length, reaped: r.hosts.reduce((a, h) => a + h.reaped.length, 0),
        human: r.hosts.reduce((a, h) => a + h.human, 0), byHost: sustained.map(h => `${h.host} ${h.ratio}`).join(' '), enabled: r.enabled,
      }, log: r.hosts.filter(h => h.acted).map(h => `host-load-relief ${h.host} ${h.why}`.slice(0, 200)) };
    },
    // HAND-WORKTREE-AGE-HYGIENE — harvest every host's last hand tree pass, start the next, hold / release its world row
    'hand-wt-age': () => {
      if (!d.handDisk) return null;
      let got: readonly import('../kit/reap/hand-wt-age.js').HandDiskRow[] | null; try { got = d.handDisk(); } catch { got = null; }
      if (!got) return null;
      handDiskRows = got.map(r => ({ kind: 'hand-disk-host', id: r.host, owner: null, status: r.status, facts: { ...r.facts, change: r.change, holdSince: r.hold?.since ?? null } }));
      // A held host is a capacity state, not a failed acting attempt; retain it in the world row above.
      for (const r of got) if (r.status !== 'held' && (r.facts.removed || r.change !== 'none')) smart?.record({ action: 'hand-wt-age', target: r.host, kind: 'host', ok: true, line: `${r.status} free ${r.facts.freeMbNow ?? '?'}MB · removed ${r.facts.removed} · salvaged ${r.facts.salvaged}` });
      const mb = (b: number) => Math.round(b / 2 ** 20);
      return { facts: {
        hosts: got.length, held: got.filter(r => r.status === 'held').map(r => r.host).join(' '), heldN: got.filter(r => r.status === 'held').length,
        freedMb: got.reduce((a, r) => a + mb(r.facts.freedBytes), 0), removed: got.reduce((a, r) => a + r.facts.removed, 0),
        byHost: got.map(r => `${r.host} ${r.facts.freeMbNow ?? '?'}MB${r.facts.removed ? `(-${r.facts.removed})` : ''}`).join(' '),
      }, log: got.filter(r => r.change !== 'none' && r.change !== 'kept').map(r => `${r.change} ${r.host}`) };
    },
    // LLM-PHASE-BY-GUARDIAN — levels ⊕ phase ⊕ floor overrides ⊕ CEO card (fuel-phase-run.ts) · no phase ports = not run
    'phase-set': () => {
      if (!phasePorts) return null;
      // GUARDIAN-STATE-STALE-CREDITS (대표 12-02 P0): a failed pass is a red KPI with its error and a log row (12-02 it threw for
      // 5 h behind a green KPI) · the stall watch runs on every pass, success or failure (llm-state-watch.ts).
      let facts: { value: string; ok: boolean | null }; let log: string[]; let cause: string | null = null;
      try {
        const ph = (require('./fuel-phase-run.js') as typeof import('./fuel-phase-run.js')).runFuelPhase(phasePorts);
        facts = { value: ph.kpi.value, ok: ph.kpi.ok }; log = [...ph.actions];
      } catch (e) {
        cause = String(e).slice(0, 200);
        facts = { value: `phase pass failed — ${cause}`, ok: false }; log = [`phase-failed ${cause.slice(0, 80)}`];
        try { (require('../debug/log.js') as typeof import('../debug/log.js')).debug.log('guardian.fuel', 'phase-failed', { error: cause }, { level: 'error' }); } catch { /* */ }
      }
      const st = stateWatch(cause);
      if (st) { facts = { value: `${facts.value}${st.stale ? ` · ⚠ llm-state ${st.ageMin ?? '?'}m old (> ${st.maxMin}) — incident ${st.outcome}` : ''}`, ok: st.stale ? false : facts.ok }; if (st.outcome !== 'fresh') log.push(`state-watch ${st.outcome}`); }
      return { facts, log };
    },
  };
  const cardPorts: Record<string, (row: Row, act: ActResult | null) => { ref: string | null; log?: string }> = {
    // GUARDIAN-KPI-ACT — ONE bus status line for the raises of this pulse (the card's mark ⊕ every_min = the dedupe window)
    ...(d.busStatus ? { 'review-rebalance-status': (row: Row) => {
      const key = `guardian-review-rebalance:${at.slice(0, 16)}`;
      const body = (require('../kit/review-host-caps/index.js') as typeof import('../kit/review-host-caps/index.js'))
        .rebalanceStatusLine({ waitP50: typeof row.facts.waitP50 === 'number' ? row.facts.waitP50 : null, target: Number(row.facts.target), done: reviewDone });
      let id: number | string | null; try { id = d.busStatus!(key, body); } catch { id = null; }
      return id === null ? { ref: null } : { ref: `bus:${key}`, log: `review-rebalance-status ${reviewDone.length}` };
    } } : {}),
    // not refreshed: ONE relogin card (decisions ledger · mail when the ledger is not reachable)
    'relogin-card': (row, act) => {
      const ref = `guardian-key-relogin:${row.id}:${at}`;
      const owner = (() => { try { const co = require('../nexus/config/secrets/cred-owner.js') as typeof import('../nexus/config/secrets/cred-owner.js'); return co.readCredentialOwner(co.CODEX_CREDENTIAL_SLOT)?.ownerHost ?? null; } catch { return null; } })();
      const card = reloginCard(row.id, String(row.facts.home), String(row.facts.refreshDue), act?.line ?? '', owner ?? (require('node:os') as typeof import('node:os')).hostname().split('.')[0]!);
      const raised = (() => { try { return d.raiseKeyCard?.({ ...card, refs: [ref] }, ref) ?? null; } catch { return null; } })();
      const via = raised ?? (d.post(ref, 'OP', `[수호자·열쇠지기 · 재로그인 필요] ${card.title} — ${card.scqa.s} ${card.scqa.c} ${card.scqa.a}`) !== null ? `mail:${ref}` : null);
      return via ? { ref: raised ? `decision:${raised}` : via, log: `relogin-card ${row.id}` } : { ref: null };
    },
  };
  const runSub = (s: GuardianSub): ReturnType<SubAgentRunner> => {
    if (s.kind === 'kpi-rollup') {
      if (!s.kpiRollup) return { kpi: { value: `${s.id}: agent.yaml kpi_rollup 없음`, ok: null }, actions: [] };
      const kpi = runKpiRollup(s.kpiRollup, { stateRoot: d.stateRoot, now: d.now, rows: world, installedSha: () => d.installedSha?.() ?? null });
      // ELAN-IMMUNE-T0-WIRE: a sub holding the `requeue` right patrols the lane queue (observe → recall → Treg → requeue → receipt)
      if (!s.rights.includes('requeue')) return { kpi, actions: [] };
      const actions: string[] = [];
      try {
        const rows = (require('../kit/immune/body-captains.js') as typeof import('../kit/immune/body-captains.js'))
          .runBodyCaptains({ stateRoot: d.stateRoot, now: d.now, census: census() });
        debug.log('guardian.immune', 'body-captains', { rows });
        actions.push(...rows.map(r => `body-captain ${r.kind}: ${r.observed ?? '?'} observed, ${r.failures.length} failures${r.incomplete ? ' (incomplete)' : ''}`));
      } catch (e) { debug.log('guardian.immune', 'body-captains-failed', { error: String(e) }, { level: 'error' }); }
      try {
        const coverage = (require('../kit/immune/catalog-patrol.js') as typeof import('../kit/immune/catalog-patrol.js')).runCatalogPatrol({
          stateRoot: d.stateRoot, now: d.now, by: GUARDIAN_SEAT,
          post: (key, to, body) => d.post(key, to, body),
        });
        debug.log('guardian.immune', 'catalog-coverage', coverage);
        actions.push(...coverage.handedOff.map(id => `catalog-gap ${id}`));
      } catch (e) { debug.log('guardian.immune', 'catalog-coverage-failed', { error: String(e).slice(0, 200) }, { level: 'error' }); }
      let q: import('../kit/immune/queue-patrol.js').QueueImmuneResult | undefined;
      try {
        q = (require('../kit/immune/queue-patrol.js') as typeof import('../kit/immune/queue-patrol.js')).runQueueImmunePatrol({
          stateRoot: d.stateRoot, now: d.now, by: GUARDIAN_SEAT, supervisor: l0,
          alert: (key, owner, body) => d.post(key, owner, body),
        });
        if (q.recovered.length || q.refused.length) debug.log('guardian.immune', 'queue-patrol', { recovered: q.recovered, refused: q.refused });
        actions.push(...q.recovered.map(pr => `requeue ${pr}`), ...q.refused.map(r => `requeue-refused ${r.pr} ${r.reason}`));
      } catch (e) { debug.log('guardian.immune', 'queue-patrol-failed', { error: String(e).slice(0, 200) }, { level: 'error' }); }
      try {
        // ELAN-IMMUNE-HEAL-TKILLER: ownerless long runners on this host (immune-killer.yaml) — Treg ⊕ the macrophage kill door ⊕ receipt
        const reap = require('../kit/reap/index.js') as typeof import('../kit/reap/index.js');
        const host = (require('node:os') as typeof import('node:os')).hostname().split('.')[0]!.toLowerCase();
        // GUARDIAN-ORPHAN-SWEEP: this host ⊕ every reachable hand · gate host (d.orphanSweepHosts · resource facts) — orphan kill ⊕ bun census
        let remote: readonly string[] = [];
        try { remote = d.orphanSweepHosts?.() ?? []; } catch { remote = []; }
        const sw = (require('../kit/immune/t-killer.js') as typeof import('../kit/immune/t-killer.js')).runHostOrphanSweep({
          stateRoot: d.stateRoot, now: d.now, by: GUARDIAN_SEAT, local: host, hosts: remote, self: new Set([process.pid, process.ppid]),
          procs: (h) => reap.listProcs(h), registry: (h) => h === host ? reap.readLocalRegistry(d.stateRoot) : reap.remoteRegistry(h),
          kill: (h, c) => reap.withReapLock(d.stateRoot, () => reap.killExact(h, c)), audit: row => reap.auditReap(d.stateRoot, row),
          alert: (key, body) => { d.post(key, l0, body); },
        });
        for (const tk of sw.results) {
          if (tk.decision && (tk.decision.plans.length || tk.decision.stops.length)) debug.log('guardian.immune', 't-killer', { host: tk.host, killed: tk.killed, refused: tk.decision.refused, stops: tk.decision.stops.length });
          if (tk.census) debug.log('guardian.immune', 'host-census', { host: tk.host, count: tk.census.count, prev: tk.census.prev, alarm: tk.census.alarm });
          actions.push(...tk.killed.map(pid => `t-killer ${tk.host} ${pid}`));
        }
        actions.push(...sw.alarms.map(() => 'orphan-census-alarm'));
      } catch (e) { debug.log('guardian.immune', 't-killer-failed', { error: String(e).slice(0, 200) }, { level: 'error' }); }
      try {
        const rs = (require('../kit/immune/repair-stall.js') as typeof import('../kit/immune/repair-stall.js')).runRepairLaneStallPatrol({
          stateRoot: d.stateRoot, now: d.now, by: GUARDIAN_SEAT, alert: (to, body, key) => { d.post(key, to, body); },
        });
        if (rs.stalled) {
          debug.log('guardian.immune', 'repair-lane-stall', { pendingWakes: rs.pendingWakes, silentMin: rs.silentMin, alerted: rs.alerted, triggers: rs.triggers });
          if (rs.alerted) actions.push('repair-stall-alert');
        }
      } catch (e) { debug.log('guardian.immune', 'repair-stall-failed', { error: String(e).slice(0, 200) }, { level: 'error' }); }
      try {
        const bl = require('../kit/elan-stem/body-lineage-live.js') as typeof import('../kit/elan-stem/body-lineage-live.js');
        const qp = require('../kit/immune/queue-patrol.js') as typeof import('../kit/immune/queue-patrol.js');
        const c = census();
        const kindMap: Record<string, import('../kit/elan-stem/bodies.js').BodyKind> = {
          capsule: 'capsule', 'ta-pod': 'ta-pod', 'hand-tab': 'hand-tab', hand: 'hand-tab', 'seat-tab': 'hand-tab',
          'harness-child': 'harness-child', subagent: 'subagent',
        };
        // POST-LAND-CORE-51893: drop retired corpses the census re-injects (reset-failed · reuse-max are never reused) and
        // observe unknown cleanliness honestly (`reset: 'none'`) — the cycle's reset runner decides, never a synthetic success.
        const retiredIds = (() => { try { return bl.readRetiredBodyIds(d.stateRoot); } catch { return new Set<string>(); } })();
        const observed = c?.profiles
          .filter((w): w is typeof w & { host: string } => Boolean(kindMap[w.body] && w.host && !retiredIds.has(w.id)))
          .map(w => ({
            id: w.id, kind: kindMap[w.body]!, host: w.host,
            status: (w.state === 'idle' ? 'idle' : 'busy') as 'busy' | 'idle',
            reset: (w.state === 'idle' ? 'success' : 'none') as 'success' | 'none',
            reuse_count: 0, contaminated: false, orphan_minutes: 0, worktree: false, credentials: false,
          })) ?? [];
        // POST-LAND-CORE-51893: the demand carries THIS cycle's antigens, counted BEFORE the patrol runs — not the previous
        // cycle's result (q) — so the planner's assumed order (differentiate → patrol) holds within one cycle.
        const antigens = qp.countPrePatrolAntigens({ stateRoot: d.stateRoot, now: d.now });
        const hsc = bl.runBodyLineageCycle({
          stateRoot: d.stateRoot, now: d.now, supervisor: 'OP',
          demand: { queue: 0, stale: 0, review: 0, must_fix: 0, antigens, zero_since: nowMs },
          ...(observed.length ? { observed } : {}),
          ...(d.stemResetStep ? { resetStep: (body: { id: string; kind: string; host: string }, step: string) => d.stemResetStep!({ id: body.id, kind: body.kind, host: body.host }, step) } : {}),
          alert: (to, body, key) => d.post(key, to, body),
        });
        if (hsc.differentiated.length || hsc.retired.length || hsc.tregStops) {
          debug.log('guardian.immune', 'hsc-body-lineage', {
            differentiated: hsc.differentiated.length, retired: hsc.retired.length, tregStops: hsc.tregStops,
          });
          actions.push(`hsc-lineage: diff=${hsc.differentiated.length} retire=${hsc.retired.length} treg=${hsc.tregStops}`);
        }
      } catch (e) { debug.log('guardian.immune', 'hsc-body-lineage-failed', { error: String(e).slice(0, 200) }, { level: 'error' }); }
      return { kpi, actions };
    }
    if (s.kind === 'resource-check' && s.resourceCheck) return runResourceCheck(s.resourceCheck, {
      at, nowMs, policies: def.policies, rows, sent: state.sent, mark: (k, v) => { mine[k] = v; }, post: (k, to, b) => d.post(k, to, b),
      act: (a, r) => actPorts[a]?.(r), run: a => runPorts[a]?.(), card: (a, r, x) => cardPorts[a]?.(r, x), ladder: (det, obs, o) => ladder(s.id, det, obs, o),
    });
    if (s.kind === 'state-converge' && s.stateConverge) {
      if (!d.converge) return { kpi: { value: `${s.id}: 수렴 포트 없음 (이 우주)`, ok: null }, actions: [] };
      const sc = require('../loop-agent/v3/state-converge.js') as typeof import('../loop-agent/v3/state-converge.js');
      const pre = `converge:${s.id}:`; const sent = Object.fromEntries(Object.entries(state.sent).filter(([k]) => k.startsWith(pre)).map(([k, v]) => [k.slice(pre.length), v]));
      const r = sc.runStateConverge(s.stateConverge, { ...d.converge(), at, nowMs, stateRoot: d.stateRoot, sent, mark: (k, v) => { mine[`${pre}${k}`] = v; }, post: (k, to, b) => d.post(k, to, b), ladder: (det, obs, o) => ladder(s.id, det, obs, o) });
      // ELAN-GAP-GUARDIAN: keep the actionable rows (drift · fix-failed — not ok/converged/pending-restart, not unreachable hosts)
      convergeRows = r.results.filter(x => x.status !== 'ok' && x.status !== 'converged' && x.status !== 'pending-restart')
        .map(x => ({ kind: 'baseline-drift', id: `${x.target}:${x.item}`, owner: null, status: x.status === 'denied' || x.status === 'no-fix' ? x.status : 'drift', facts: { status: x.status, why: x.why.slice(0, 300) } }));
      return { kpi: r.kpi, actions: [...r.actions] };
    }
    // GUARDIAN-TO-ELAN: the shared fire kind (kit/fire) on the world rows ⊕ this body's action ports (route-away …)
    if (s.kind === 'fire' && s.fire) {
      const f = (require('../kit/fire/index.js') as typeof import('../kit/fire/index.js')).runFire(s.fire, {
        stateRoot: d.stateRoot, agent: GUARDIAN_ID, sub: s.id, now: d.now, post: (k, to, b) => d.post(k, to, b),
        exec: d.fireExec,
        rows: (kind) => {
          if (kind === 'lane-host') return laneHosts()?.map(host => ({ id: host.host, facts: { health: host.health } })) ?? null;
          if (kind === 'spot-worker') {
            const root = d.resRoot?.();
            if (!root) return null;
            const fleet = JSON.parse(readFileSync(join(root, 'spot-workers', 'fleet.json'), 'utf8')) as import('../res-graphs/spot-workers.js').SpotFleet;
            if (!Array.isArray(fleet?.workers)) return null;
            return fleet.workers.map(worker => ({ id: worker.host, facts: { state: worker.state, stateAt: worker.stateAt } }));
          }
          return rows(kind);
        },
        act: (port, t, args) => firePorts[port]?.(t, args ?? {}) ?? actPorts[port]?.({ kind: t.region, id: t.key, owner: null, status: 'fired', facts: {} }),
      });
      return { kpi: f.kpi, actions: [...f.actions] };
    }
    return { kpi: { value: `${s.id}: sub kind ${s.kind ?? '—'} 없음 (agent.yaml subs[].kind)`, ok: null }, actions: [] };
  };
  // GUARDIAN-FULL-ELAN ③ brain picks: the resident organs' picks of the last pulse (kit/elan-resident/pulse · the shared closed
  // table = this body's own action × current target) run first, through the same ports — a pick on a row that healed is a no-op
  // GUARDIAN-SUPER-ELAN: the world rows are read once per pulse — the brain's picks of the last turn (below) act on this reading
  // ELAN-GAP-GUARDIAN: deferred until the subs have written baseline-drift rows, so a host-converge pick can re-run that row.
  let worldGot: ReturnType<NonNullable<PulseDeps['world']>> | null = null;
  const worldRead = (): ReturnType<NonNullable<PulseDeps['world']>> | null => {
    if (!d.world) return null;
    if (!worldGot) {
      try { worldGot = d.world({ probes, leases: (vm()?.leases ?? []).map(l => ({ host: l.host, state: l.state, requestedAt: l.requestedAt, ...(l.stoppedAt ? { stoppedAt: l.stoppedAt } : {}) })) }); }
      catch (e) { worldGot = { error: String(e).slice(0, 160) }; }
    }
    return worldGot;
  };
  const ranPicks: string[] = [];
  const pickResults: Record<string, { ok: boolean; line: string }> = {};
  const runBrainPicks = (): void => {
    if (d.onlySub) return;
    try {
      const { takePulseElanPicks } = require('../kit/elan-resident/pulse.js') as typeof import('../kit/elan-resident/pulse.js');
      const fireSpec = def.subs.find(x => x.kind === 'fire')?.fire ?? null;
      const kindOf: Record<string, string> = { 'flap-hold': 'vm-host', 'catalog-mark': 'vm-host', 'lease-close': 'vm-lease', 'swarm-reclaim': 'swarm-child', 'review-cap-raise': 'review-host', 'host-converge': 'baseline-drift' };
      for (const p of takePulseElanPicks(d.stateRoot, GUARDIAN_ID, nowMs, gp('elan_pick_max_age_min'))) {
        let r: ActResult | undefined;
        if ((WORLD_ACTION_IDS as readonly string[]).includes(p.action) && d.worldAct) {
          const current = worldRead();
          if (p.action === 'account-lease' && (!current || 'error' in current ||
              spentLeases(current.input, current.policy).some(l => l.host === p.target))) continue;
          r = d.worldAct(p.action, p.target, p.why);
          try { d.worldLedger?.().append({ at, action: p.action, target: p.target, ok: r.ok, line: r.line.slice(0, 200), via: 'brain' }); } catch { /* the ledger is observation */ }
          if (r.ok) actedNow[`${p.action}:${p.target}`] = at;
        }
        else if (p.action === 'assign-proposal') r = { ok: d.post(`guardian-elan-assign:${at.slice(0, 13)}`, 'DSP', `[수호자 · 엘란 두뇌 → DSP] ${p.why} — 준비 칸을 쉬는 손(새 VM 손 포함)에 배정`) !== null, line: 'DSP 배정 요청' };
        else if (firePorts[p.action]) { const i = p.target.indexOf(':'); r = firePorts[p.action]!({ region: p.target.slice(0, i), key: p.target.slice(i + 1), fire: 'elan-brain', cause: 'elan' }, fireSpec?.actions[p.action]?.args ?? {}); }
        else if (actPorts[p.action] && kindOf[p.action]) { const row = rows(kindOf[p.action]!)?.find(x => x.id === p.target); r = row ? actPorts[p.action]!(row) : { ok: false, line: `${p.target} 없음(이미 정상)` }; }
        ranPicks.push(`${p.action} ${p.target} → ${r ? `${r.ok ? 'ok' : 'no'} ${r.line.slice(0, 80)}` : '포트 없음'}`);
        pickResults[`${p.action}:${p.target}`] = r ? { ok: r.ok, line: r.line.slice(0, 200) } : { ok: false, line: '포트 없음' };
      }
      if (ranPicks.length) mem.appendCase({ at, kind: 'elan-pick', subject: `brain ${ranPicks.length}`, why: ranPicks.join(' · ').slice(0, 400), decidedBy: GUARDIAN_SEAT, supervisedBy: GUARDIAN_SUPERVISOR });
    } catch { /* picks are an extra · the rules ran anyway */ }
  };
  const runners: Partial<Record<SubAgentId, SubAgentRunner>> = Object.fromEntries(def.subs.map(s => [s.id, (): SubAgentResult => {
    const st = clock();
    try { return runSub(s); } finally { subMs[s.id] = clock() - st; }
  }]));
  // GUARDIAN-V4 child: this process IS one sub — run it, merge its own marks, hand the result back; a throw exits non-zero
  // (the body harvests it as a failure of this sub alone)
  if (d.onlySub) {
    const spec = def.subs.find(s => s.id === d.onlySub);
    let subResult: SubAgentResult;
    try { subResult = spec ? runSub(spec) : { kpi: { value: `${d.onlySub}: agent.yaml subs 에 없음`, ok: false }, actions: [] }; }
    finally { (heavy as { close(): void } | null)?.close(); }
    const fresh = mem.readState(); fresh.sent = { ...fresh.sent, ...mine, ...phaseMarks }; mem.writeState(fresh);
    if (smart) smart.finish(null);
    return { ...report([d.onlySub], [], (awayRoute as ReturnType<typeof pickHost> | null)?.host ?? null), kpi: [], cases: mergeLadder(ladders), subResult, def: def.source };
  }
  const launch = (() => { try { return d.subLaunch?.() ?? null; } catch { return null; } })();
  const localLedger = memorySpawnLedger(mem);
  const resLedger = d.primaryLedger ? resilientLedger(d.primaryLedger(), localLedger, d.queue?.() ?? fileQueue(d.stateRoot)) : null;
  if (resLedger) { try { resLedger.reconcile(); } catch { /* retry next pulse if still degraded */ } }
  const ledger: SpawnLedger = resLedger ?? localLedger;
  let ran: KpiRow[] = []; let reaped: string[] = []; let subIncidents: string[] = [];
  const jobs: PulseJobKpi[] = [];
  try {
    if (launch) {
      // GUARDIAN-V4 detached: harvest what earlier children left, relaunch / incident, launch the due — never wait on a sub
      const t = subTick(launch.dir, { due: [], argvFor: launch.argvFor, budgetMs: launch.budgetMs, retryMax: launch.retryMax, nowMs });
      const running = new Set(readLeases(launch.dir).map(l => l.agent));
      const pending = due.filter(x => !running.has(x.spec.id));
      for (const { spec: { id } } of tick.walk(pending, count => d.beat(count), id => running.has(id))) {
        const argv = launch.argvFor(id);
        if (!argv) continue;
        t.launched.push(launchSub(launch.dir, { agent: id, line: id, argv, budgetMs: launch.budgetMs, nowMs }));
        running.add(id);
      }
      ran = t.harvested.filter(h => h.ok || !t.launched.some(l => l.agent === h.agent)).map(h => {
        const spec = def.subs.find(s => s.id === h.agent);
        return { agent: h.agent, name: spec?.name ?? h.agent, kpi: spec?.kpi ?? '', value: h.result.kpi.value, ok: h.result.kpi.ok, lastSpawn: at, why: `${h.end} #${h.attempt} ${h.ms}ms` };
      });
      for (const h of t.harvested) {
        if (!h.ok && t.launched.some(l => l.agent === h.agent)) continue;
        jobs.push({
          id: h.agent, mode: 'detached',
          status: h.end === 'budget' ? 'budget' : h.ok ? 'ok' : 'failed',
          attempt: h.attempt, ms: h.ms, ok: h.result.kpi.ok, value: h.result.kpi.value,
        });
      }
      for (const l of readLeases(launch.dir)) {
        const prevRow = prev?.kpi.find(k => k.agent === l.agent);
        jobs.push({
          id: l.agent, mode: 'detached', status: 'running', attempt: l.attempt,
          ms: Math.max(0, nowMs - l.startedMs), ok: prevRow?.ok ?? null, value: prevRow?.value ?? null,
        });
      }
      for (const l of t.launched) mine[`spawn:${l.agent}`] = at;
      subIncidents = t.incidents.map(String);
      for (const a of subIncidents) d.post(`guardian-sub-incident:${a}:${at.slice(0, 13)}`, l0, `[수호자 · 서브 사건] ${a} — 재시도 ${launch.retryMax}회 뒤에도 실패(예외·예산 초과) · 본체와 다른 서브는 계속 돈다 (GUARDIAN-V4)`);
    } else {
      ({ ran, reaped } = runSubAgents({ due: tick.walk(due, count => d.beat(count)), runners, ledger, now: d.now, resource: (spec) => ((spec as GuardianSub).resource === 'hosts' ? `hosts:${((rf) => rf.sanitizeHosts(rf.resourceFacts().hosts))(require('../kit/resource-facts/index.js') as typeof import('../kit/resource-facts/index.js')).join(',')}` : 'local') }));
    }
  } finally { (heavy as { close(): void } | null)?.close(); }
  if (!launch) {
    for (const r of ran) {
      mine[`spawn:${r.agent}`] = at;
      jobs.push({ id: r.agent, mode: 'inline', status: r.ok === false ? 'failed' : 'ok', attempt: 1, ms: subMs[r.agent] ?? null, ok: r.ok, value: r.value });
    }
  }
  for (const id of deferred) {
    const prevRow = prev?.kpi.find(k => k.agent === id);
    jobs.push({ id, mode: 'deferred', status: 'deferred', attempt: 0, ms: null, ok: prevRow?.ok ?? null, value: prevRow?.value ?? null });
  }
  // ③b 임대관 — ALLOCATION-BUDGET leases past their TTL go back (LLM 0 · one ledger lock · fail-open)
  const reclaimed = (() => { try { return d.reclaimAllocations?.() ?? []; } catch { return []; } })();
  if (reclaimed.length) mem.appendCase({ at, kind: 'reap', subject: `alloc ${reclaimed.length}`, why: `TTL 지난 할당 회수: ${reclaimed.slice(0, 8).join(' ')}`, decidedBy: GUARDIAN_SEAT, supervisedBy: GUARDIAN_SUPERVISOR });
  // ③c 연료관 — OR-BALANCE-ALERT (0.4.3 P1): reconcile hq-or-balance-low from uses.yaml alerts.openrouter_balance (fail-soft)
  try {
    reconcileOpenRouterBalanceIncident({
      stateRoot: d.stateRoot,
      now: d.now,
      snap: d.fuelSnapshot(),
      post: (k, to, b) => d.post(k, to, b),
    });
  } catch { /* fail-soft: never block pulse on alert reconciliation */ }
  // ③d GUARDIAN-HAND-SLA-ENV — answer env-reason ✋ from guardian's own facts directly, else hand off past SLA via loopHands (0 OP beacon)
  let envHands: GuardianEnvHandsReport | undefined;
  if (d.envHandsStore) {
    try {
      const store = d.envHandsStore();
      if (store) {
        const approvals = (() => { try { return d.approvalFacts?.() ?? []; } catch { return []; } })();
        const table = (() => { try { return d.handRoutesTable?.(); } catch { return undefined; } })();
        const parentOf = (() => { try { return d.parentOf?.() ?? null; } catch { return null; } })();
        envHands = reconcileGuardianEnvHands(store, {
          nowMs,
          facts: { world, routes, approvals },
          ...(table ? { table } : {}),
          parentOf,
        });
        if (envHands.closedCount > 0) {
          mem.appendCase({
            at,
            kind: envHands.answered.length > 0 ? 'hand-answer' : 'hand-escalate',
            subject: `env-hand ${envHands.closedCount}`,
            why: envHands.line,
            decidedBy: GUARDIAN_SEAT,
            supervisedBy: GUARDIAN_SUPERVISOR,
          });
        }
      }
    } catch { /* fail-open: the next pulse or TUI tick reconciles the remaining open hands */ }
  }
  kpi = [...kpi.filter(k => !ran.some(r => r.agent === k.agent)), ...ran];
  if (d.hqCpuBudget) {
    try {
      const cpu = d.hqCpuBudget((key, owner, body) => d.post(key, owner, body));
      if (cpu) {
        kpi = [...kpi.filter(row => row.agent !== 'hq-cpu-budget'), {
          agent: 'hq-cpu-budget', name: 'HQ CPU', kpi: 'hq_cpu_s_per_h{category}',
          value: cpu.lines.join(' · ') || cpu.status, ok: cpu.status === 'measured' ? cpu.breached.length === 0 : null,
          lastSpawn: at, why: cpu.status,
        }];
        debug.log('guardian.hq-cpu-budget', cpu.status, { categories: cpu.lines.length, cards: cpu.cards.length });
      }
    } catch (error) {
      kpi = [...kpi.filter(row => row.agent !== 'hq-cpu-budget'), { agent: 'hq-cpu-budget', name: 'HQ CPU', kpi: 'hq_cpu_s_per_h{category}', value: `unobservable: ${String(error)}`, ok: null, lastSpawn: at, why: 'sampling failed; retry next pulse' }];
      debug.log('guardian.hq-cpu-budget', 'sampling-failed', { error: String(error) }, { level: 'error' });
    }
  }
  runBrainPicks(); // ELAN-GAP-GUARDIAN: picks see this pulse's baseline-drift rows, then a pick can re-converge them before the facet is read
  // ③e ELAN-INTELLIGENCE-CONTRACT — KPI → organs (agent.yaml elan.contract.organs): the ladder already ran a breached KPI's organ
  // (GUARDIAN-KPI-ACT · stamped in actedNow = the contract's action record) · every row that can be acted on is a brain choice
  // (organChoices) · a breach with no such row = declined[organ] with the rows' reasons (a missing-organ record — never silence).
  const organChoices: Array<{ action: string; target: string; why: string }> = [];
  const declined: Record<string, string> = {};
  const agentHome = join(d.stateRoot, 'loop-agents', GUARDIAN_ID);
  const { contractKpiReadings } = require('../loop-agent/v3/listed.js') as typeof import('../loop-agent/v3/listed.js');
  try {
    const contract = def.compiled?.elan?.contract ?? null;
    const { kpiBreached } = require('../kit/elan-resident/contract.js') as typeof import('../kit/elan-resident/contract.js');
    for (const [kpiName, list] of Object.entries(contract?.organs ?? {})) for (const organ of list) {
      const sensor = ORGAN_ROWS[organ]; const k = def.kpis.find(x => x.name === kpiName);
      if (!sensor || !k) continue;
      // ELAN-GAP-GUARDIAN: host_baseline_drift has no from: file — the sweep's leftover drift rows are the reading.
      const nDrift = k.name === 'host_baseline_drift' ? driftCount() : null;
      const knownDrift: Record<string, number> = nDrift === null ? {} : { host_baseline_drift: nDrift };
      const [reading] = contractKpiReadings([k], agentHome, nowMs, gp('elan_kpi_max_age_min'), knownDrift);
      if (!reading || kpiBreached(reading) !== true || reading.reading?.kind !== 'value') continue;
      const seen = rows(sensor.kind);
      if (seen === null) { declined[organ] = `${sensor.kind} 감지 포트 없음(이 설치)`; continue; }
      const cands = seen.filter(r => r.status === sensor.status);
      for (const c of cands) organChoices.push({ action: organ, target: c.id, why: `${kpiName} ${reading.reading.value} > ${k.target} · ${String(c.facts.why)}` });
      if (Object.keys(actedNow).some(x => x.startsWith(`${organ}:`))) continue;
      declined[organ] = cands.length ? `${cands.length} 후보가 있으나 이번 맥박에 안 돎(쿨다운·사다리 재시도 대기)` : `올릴 호스트 없음 — ${seen.map(r => `${r.id} ${String(r.facts.why)}`).join(' · ').slice(0, 300) || `${sensor.kind} 행 없음`}`;
    }
    // Graph organs (elan.contract.graph_organs): a procedure graph acts and writes its organ file — its acts and declines join this pulse.
    // A graph run is reported once: the run times already read live in organs/seen.json (the act is stamped on the first pulse that sees it).
    const seenPath = join(agentHome, 'organs', 'seen.json');
    const seen = (() => { try { return JSON.parse(readFileSync(seenPath, 'utf8')) as Record<string, string>; } catch { return {}; } })();
    const g = (require('../kit/elan-resident/contract.js') as typeof import('../kit/elan-resident/contract.js')).readGraphOrgans(contract?.graphOrgans, agentHome, nowMs, gp('elan_kpi_max_age_min'), seen);
    for (const k of Object.keys(g.acted)) actedNow[k] = at;
    if (Object.keys(contract?.graphOrgans ?? {}).length) { mkdirSync(dirname(seenPath), { recursive: true }); writeFileSync(seenPath, JSON.stringify(g.seen)); }
    for (const [organ, why] of Object.entries(g.declined)) declined[organ] ??= why;
    // GUARDIAN-LOAD-ACT-BODY: the relief organ that did not act this pulse says why (a decline · never silence)
    if (!Object.keys(actedNow).some(x => x.startsWith('host-load-relief:'))) declined['host-load-relief'] ??= reliefWhy ?? 'host-load-relief did not run this pulse (macrophage not due)';
  } catch (e) { declined['contract-organs'] = `organ pass threw ${String(e).slice(0, 120)}`; }
  // ④ final load-switch decision: the body writes the route the 임대관 proposed (RES policy = thresholds; money = OP)
  const route = (awayRoute ?? proposedRoute) as ReturnType<typeof pickHost> | null;
  if (route && !awayRoute && heavy) (heavy as { ports: GuardianPorts }).ports.writeRoute({ ...route, at });
  const fresh = mem.readState(); fresh.sent = { ...fresh.sent, ...mine, ...phaseMarks }; mem.writeState(fresh);
  try { for (const h of d.hqLoadRelief?.((key, body) => d.post(key, 'OP', body))?.hosts ?? []) if (h.acted || h.status === 'sustained') debug.log('guardian.hq-load-relief', h.status, { ...h }); }
  catch (e) { debug.log('guardian.hq-load-relief', 'failed', { error: String(e).slice(0, 300) }, { level: 'warn' }); }
  const hqLoadPolicy = d.hqLoadSample ? liveHqLoadPolicy() : null;
  const hqSample = (() => {
    try { return hqLoadPolicy ? d.hqLoadSample?.() : null; }
    catch { return null; }
  })();
  const hqLoad = hqSample && hqLoadPolicy ? recordHqLoad(hqLoadPolicy, hqSample, prev?.hqLoad) : undefined;
  try {
    const delegation = reconcileGuardianDelegations({ stateRoot: d.stateRoot, now: d.now });
    for (const takeover of delegation.takeovers) {
      mem.appendCase({
        at,
        kind: 'elan-organ',
        subject: takeover.prescriptionId,
        why: takeover.missingOrgan.why,
        decidedBy: GUARDIAN_SEAT,
        supervisedBy: GUARDIAN_SUPERVISOR,
      });
    }
  } catch { /* fail-open: delegation policy unreadable never blocks pulse */ }
  const elapsedMs = clock() - t0;
  const limitSec = gp('pulse_budget_sec');
  // Source: ms-per-sec unit conversion (내부 문서 `LOOP-AGENT-V4`)
  const MS_PER_SEC = 1000;
  const budget: PulseBudgetKpi = {
    limitSec,
    usedSec: Math.round((elapsedMs / MS_PER_SEC) * MS_PER_SEC) / MS_PER_SEC,
    withinBudget: elapsedMs <= limitSec * MS_PER_SEC,
    deferred: [...deferred],
  };
  let idleOk = false;
  try {
    const idle = d.idleCapacity?.(d.post); idleOk = idle?.ok ?? false;
    if (idle) for (const [name, value] of Object.entries(idle.kpis)) {
      kpi = kpi.filter(k => k.agent !== name);
      kpi.push({ agent: name, name, kpi: name, value: String(value ?? 'unmeasured'), ok: idle.verdicts[name as keyof typeof idle.verdicts], lastSpawn: at, why: idle.actions.join(', ') });
    }
  } catch (e) { debug.log('guardian.idle-capacity', 'failed', { error: String(e) }); }
  // GUARDIAN-REVIEWS-EVERY-MACHINE-2H: the acting pulse (level is L1 or live here) keeps the samples and reviews once per window
  // The review callback handles the review implementations independently.
  if (body) try { d.machineReview?.(observations, d.post); }
  catch (e) { debug.log('guardian.machine-review', 'failed', { error: String(e) }); }
  try { d.bodyRooms?.(); } catch (e) { debug.log('guardian.body-room', 'failed', { error: String(e) }); }
  try { d.roomFlow?.(); } catch (e) { debug.log('guardian.room-flow', 'failed', { error: String(e) }); }
  writePulseSnapshot(d.stateRoot, { at, world, kpi, ...(hqLoad ? { hqLoad } : {}), budget, jobs });
  // GUARDIAN-V3-SMART: reflect → learn → knowhow · KPI history · retro (sub actions are judged when they return)
  const cases = mergeLadder(ladders);
  let smartReport: GuardianSmartReport | undefined;
  const un = (() => { try { return (require('../kit/case-ledger/index.js') as typeof import('../kit/case-ledger/index.js')).unnormalizedCases(d.stateRoot, d.now)?.open ?? null; } catch { return null; } })();
  if (smart) smartReport = smart.finish(un);
  const breaches = (un ?? 1) + (idleOk ? 0 : 1) + kpi.filter(k => k.ok !== true).length;
  recordGuardianKpi(d.stateRoot, d.now, breaches, breaches === 0);
  d.beat(changes.length + ran.length + reaped.length);
  // GUARDIAN-SUPER-ELAN-OBSERVE-COGNIZE-HEAL: the required world rows (desk · spot graph · hosts · accounts · clamps) join the facet —
  // their bad rows are brain choices (the policy's doors) · an unreadable / stale family is a contradiction (never a silent 0) · a clamp
  // that made its stage's queue grow while the lane was not overloaded is undone now (no brain turn) · every act is judged later.
  // GUARDIAN-SITUATION-BOARD-HEAL: the board's laddered targets (`door:target`) stay «still offered» while blocked — a ladder act is
  // judged healed only when its row left the board (never because it is not a world-table choice).
  let boardHeld = new Set<string>();
  // … and while the board is blind (a resource family or the board itself unread) its recent ladder targets stay unjudged
  let boardDefer = new Set<string>();
  const worldFacet = (): (ReturnType<typeof import('../kit/res-organs/world-rows.js').worldRows> & { undone: string[]; outcomes: string[] }) | null => {
    if (!d.world) return null;
    const wr = require('../kit/res-organs/world-rows.js') as typeof import('../kit/res-organs/world-rows.js');
    const got = worldRead()!;
    if ('error' in got) return { rows: [], choices: [], harmfulClamps: [], incidents: [`world-unreadable: ${got.error}`], demand: 1, lines: [`세계 표 — 못 읽음 (${got.error})`], undone: [], outcomes: [] };
    const res = wr.worldRows(got.input, got.policy);
    const undone: string[] = [];
    for (const stage of res.harmfulClamps) {
      const r = d.worldAct?.('clamp-clear', stage, 'harmful clamp — queue grew while the lane was not overloaded') ?? { ok: false, line: 'no port' };
      undone.push(`${stage} ${r.ok ? '되돌림' : `못 되돌림 ${r.line}`}`);
      try { d.worldLedger?.().append({ at, action: 'clamp-clear', target: stage, ok: r.ok, line: r.line.slice(0, 200), via: 'auto' }); } catch { /* observation */ }
      if (r.ok) actedNow[`clamp-clear:${stage}`] = at;
    }
    let outcomes: string[] = []; let learnedNow: string[] = [];
    // WORLD-REFLEX-DEMOTE: a target that struck out stays «still offered» while it is held — its row leaving because the ladder
    // quarantined it is not a heal (never a lesson · never a promotion)
    const priorOutcomes = (() => { try { return d.worldLedger?.().outcomes?.() ?? []; } catch { return []; } })();
    const struck = wr.reflexStrikes(priorOutcomes);
    const heldKey = (a: string, t: string): boolean => (struck.get(`${a}:${t}`) ?? 0) >= got.policy.learn.demoteAfter;
    try {
      const judged = d.worldLedger?.().judge((a, t) => heldKey(a, t) || boardHeld.has(`${a}:${t}`) || res.choices.some(c => c.action === a && c.target === t), got.policy.outcomeAfterMin, (a, t) => boardDefer.has(`${a}:${t}`)) ?? [];
      outcomes = judged.map(o => `${o.action} ${o.target} ${o.outcome}`);
      learnedNow = d.worldLearn?.(judged, got.policy.learn.promoteAfter) ?? [];
    } catch { outcomes = []; }
    // memory → reflex: a learned action on its row runs now (no brain turn) — the reinjected incident heals a pulse earlier
    const allOutcomes = (() => { try { return d.worldLedger?.().outcomes?.() ?? priorOutcomes; } catch { return priorOutcomes; } })();
    const hostRows = Array.isArray(got.input.hosts) ? got.input.hosts as readonly import('../kit/res-organs/world-rows.js').HostView[] : [];
    const history = (() => { try { return d.worldLedger?.().acts?.(); } catch { return undefined; } })();
    const recentActs = history ?? [];
    const fuel = patrolAccounts(d, got.input, got.policy, history);
    const selfCheck = (require('../kit/resource-facts/llm-account-self-check.js') as typeof import('../kit/resource-facts/llm-account-self-check.js')).runGuardianSupplyAccountSelfCheck({
      nowMs,
      stateRoot: d.stateRoot,
      accounts: got.input.accounts,
      outcomeAfterMin: got.policy.outcomeAfterMin,
      recentActs: () => d.worldLedger?.().acts?.(),
      refreshUsage: () => {
        d.refreshFuel();
        const snap = d.fuelSnapshot();
        if (snap) {
          return {
            ts: snap.ts,
            accounts: snap.accounts.map(a => ({
              provider: (a.provider === 'openai-codex' ? 'codex' : a.provider) as import('../statusline/sources/llm-usage.js').LlmUsageAccount['provider'],
              account: a.account,
              usedPercent: a.usedPercent,
              ...(a.leftUsd !== undefined ? { leftUsd: a.leftUsd } : {}),
              status: a.status,
            })),
          };
        }
        const { llmUsageCachePath, readLlmUsageSnapshot } = require('../statusline/sources/llm-usage.js') as typeof import('../statusline/sources/llm-usage.js');
        return readLlmUsageSnapshot(llmUsageCachePath(d.stateRoot));
      },
      dispatchLease: d.worldAct ? (target, account, why) => d.worldAct!('account-lease', target, why, { account, detectedAt: at }) : undefined,
      appendAct: row => { d.worldLedger?.().append(row); },
    });
    const remaining = res.choices.filter(c => c.action !== 'account-lease' || (!fuel.handled.has(c.target) && !selfCheck.handled.has(c.target)));
    const reflex = wr.reflexLadder(remaining, d.worldReflexes?.() ?? new Set<string>(), allOutcomes, got.policy.learn, new Set(hostRows.map(h => h.host)), new Set(hostRows.filter(h => h.spot).map(h => h.host)));
    const reflexed: string[] = [];
    // the ladder's end: a struck-out target is quarantined (retire_after → retired) at once · one incident line each (OP)
    const stepIncidents: string[] = [];
    for (const h of reflex.held) {
      const step = h.step === 'retire' ? 'spot-retire' : 'host-quarantine';
      // one ladder step per target per outcome window — a failed / slow door is judged before it is tried again (no storm)
      if (recentActs.some(a => a.action === step && a.target === h.choice.target && a.line.startsWith('[reflex-demote]') && nowMs - Date.parse(a.at) < got.policy.outcomeAfterMin * 60_000)) continue;
      stepIncidents.push(`reflex-demoted: ${h.choice.action} ${h.choice.target} ${h.strikes}회 연속 실패 → ${h.step === 'retire' ? '퇴역' : '격리'} (OP)`);
      const r = d.worldAct?.(step, h.choice.target, `[reflex-demote] ${h.choice.action} ${h.strikes}회 연속 실패`) ?? { ok: false, line: 'no port' };
      reflexed.push(`${step} ${h.choice.target} ${r.ok ? 'ok' : 'no'} (강등 ${h.choice.action} ×${h.strikes})`);
      try { d.worldLedger?.().append({ at, action: step, target: h.choice.target, ok: r.ok, line: `[reflex-demote] ${r.line}`.slice(0, 200), via: 'auto' }); } catch { /* observation */ }
      if (r.ok) actedNow[`${step}:${h.choice.target}`] = at;
    }
    for (const c of reflex.now) {
      const r = d.worldAct?.(c.action, c.target, `[reflex] ${c.why}`) ?? { ok: false, line: 'no port' };
      reflexed.push(`${c.action} ${c.target} ${r.ok ? 'ok' : 'no'}`);
      try { d.worldLedger?.().append({ at, action: c.action, target: c.target, ok: r.ok, line: `[reflex] ${r.line}`.slice(0, 200), via: 'auto' }); } catch { /* observation */ }
      if (r.ok) actedNow[`${c.action}:${c.target}`] = at;
    }
    const lines = [...fuel.lines, ...selfCheck.lines, ...res.lines, ...(undone.length ? [`세계 표 · clamp 자동 되돌림 ${undone.join(' · ')}`] : []), ...(reflexed.length ? [`세계 표 · 반사(배운 행동) ${reflexed.join(' · ')}`] : []),
      ...(outcomes.length ? [`세계 표 · 지난 행동 결과 ${outcomes.join(' · ').slice(0, 160)}${learnedNow.length ? ` · 배움 ${learnedNow.join('·')}` : ''}`] : [])];
    if (reflex.demoted.length) lines.push(`세계 표 · 반사 강등(최근 ${got.policy.learn.demoteAfter}회 모두 실패) ${reflex.demoted.join('·')}`);
    return { ...res, choices: reflex.brain, incidents: [...res.incidents, ...fuel.incidents, ...stepIncidents], lines, undone, outcomes };
  };
  // GUARDIAN-SITUATION-BOARD-HEAL (대표 12-19 08:5x «전체 상황 조망을 못 본다 · 리터럴을 모른다 · 상황별로 수리해 레인에 넣을 줄 모른다»):
  // the board (kit/res-organs/situation-board) over this pulse's world host rows — every resource's lifecycle state · age · reason ·
  // the rule (source:key = value) that blocks it — is the FIRST fact of the brain turn (the judge keeps 12 fact lines). A blocked row
  // past act_after_min runs its class ladder: the door once («[ladder]» act row) → remeasure → still blocked / no door = one OP line.
  type SituationPass = { input: import('../kit/res-organs/situation-board.js').BoardInput; board: import('../kit/res-organs/situation-board.js').Board; policy: import('../kit/res-organs/situation-board.js').BoardPolicy; error: null }
    | { board: null; policy: null; error: string };
  const situationPass = (): SituationPass | null => {
    if (!d.situation) return null;
    const sbm = require('../kit/res-organs/situation-board.js') as typeof import('../kit/res-organs/situation-board.js');
    const wr = require('../kit/res-organs/world-rows.js') as typeof import('../kit/res-organs/world-rows.js');
    const got = worldRead();
    const hosts = got && 'input' in got ? wr.readingOf(got.input.hosts) as import('../kit/res-organs/world-rows.js').HostView[] | null : null;
    let r: ReturnType<NonNullable<PulseDeps['situation']>>;
    try { r = d.situation(hosts); } catch (e) { r = { error: String(e).slice(0, 160) }; }
    const acts = (): import('../kit/res-organs/world-rows.js').ActRow[] => { try { return d.worldLedger?.().acts?.() ?? []; } catch { return []; } };
    // unread is unread (CHECKLIST 6 · 11): the board itself unreadable = the first fact says so · no ladder · last ladder targets unjudged
    if ('error' in r) { boardDefer = sbm.deferredLadderKeys(acts()); return { board: null, policy: null, error: r.error }; }
    const board = sbm.situationBoard(r.input, r.policy);
    try { d.situationSeen?.(board.seen, at); } catch { /* the memory is a cache */ }
    boardHeld = new Set(board.due.flatMap(x => { const c = r.policy.classes.find(k => k.id === x.cls); return c?.door ? [`${c.door}:${x.target}`] : []; }));
    if (board.blind) boardDefer = sbm.deferredLadderKeys(acts());
    // Detect immediately, even before the board's repair delay. Only the existing ladder may act.
    const targets = board.rows.filter(row => row.axis === 'dr' && row.reason && !row.expected).map(row => row.target);
    if (targets.length) {
      const signature: AntigenSignature = { zone: 'ledger', antigen: 'dr.readiness', cause: 'blocked', target: 'standby' };
      debug.log('guardian.immune', 'dr-readiness', { signature, targets, observedAt: at });
      const line = `Immune alert ${signatureKey(signature)} — ${targets.join(', ')} · ${at}`;
      return { board: { ...board, lines: [...board.lines, line] }, input: r.input, policy: r.policy, error: null };
    }
    return { board, input: r.input, policy: r.policy, error: null };
  };
  const runLadder = (sb: SituationPass): string[] => {
    if (sb.error !== null) return [];
    const sbm = require('../kit/res-organs/situation-board.js') as typeof import('../kit/res-organs/situation-board.js');
    const acts = (() => { try { return d.worldLedger?.().acts?.() ?? []; } catch { return []; } })();
    const out: string[] = []; const up: string[] = [];
    const repairs = new Set<string>();
    for (const r of sb.board.due) {
      const step = sbm.ladderStep(r, sb.policy, acts, nowMs);
      if (step.kind === 'dr') { repairs.add(step.item.id); continue; }
      if (step.kind === 'wait') { out.push(`${step.door} ${step.target} 재측정 대기 ${step.leftMin}분`); continue; }
      if (step.kind === 'escalate') { up.push(step.line); continue; }
      const res = d.worldAct?.(step.door, step.target, step.why) ?? { ok: false, line: 'no port' };
      try { d.worldLedger?.().append({ at, action: step.door, target: step.target, ok: res.ok, line: `${sbm.LADDER_MARK} ${r.cls} ${res.line}`.slice(0, 200), via: 'auto' }); } catch { /* observation */ }
      if (res.ok) actedNow[`${step.door}:${step.target}`] = at;
      out.push(`${step.door} ${step.target} ${res.ok ? 'ok' : `no ${res.line.slice(0, 60)}`}`);
    }
    // Reconcile pending attempts even when the new receipt cleared the RED row.
    for (const item of sb.policy.dr) {
      if (!item.repairGraph) continue;
      const sample = sb.input.dr.find(x => x.id === item.id);
      const observed = !!sample?.at && sample.status !== 'unreachable';
      try {
        const { repairDr } = require('../kit/res-organs/dr-repair.js') as typeof import('../kit/res-organs/dr-repair.js');
        const repair = repairDr(d.stateRoot, d.now, sb.policy, item, observed ? sample! : { id: item.id, at: null, ok: null }, observed && repairs.has(item.id));
        if (!repair) continue;
        out.push(repair.line);
        if (repair.card) d.post(repair.card, GUARDIAN_SUPERVISOR, `[Guardian DR] ${item.label} failed ${sb.policy.drCardAfter} repairs. ${repair.line}. Inspect the trigger and its ledger.`);
      } catch (e) { out.push(`DR repair ${item.id} unavailable: ${String(e).slice(0, 120)}`); }
    }
    // everything the guardian cannot repair itself = ONE line to its L0 per hour (the mail-flood rule · the hour key dedupes)
    if (up.length) {
      const id = d.post(sbm.boardDigestKey(nowMs), GUARDIAN_SUPERVISOR, sbm.boardDigest(up));
      out.push(`OP 한 통 ${up.length}건${id ? ` #${id}` : ' (이번 시간 이미 보냄)'}`);
    }
    out.push(...sbm.returnedLines(sb.board, acts, nowMs, sb.policy.remeasureMin * 3));
    return out;
  };
  // GUARDIAN-FULL-ELAN: the facet the resident organs read after the pulse (self-check: subs green while the world says otherwise)
  const elan = (() => {
    try {
      const base = organs.resourceFacet({ hands: hands(), supply: supply()?.[0] ?? null, vmHosts: vm()?.hostRows ?? null, vmLeases: rows('vm-lease'), swarm: rows('swarm-child'), idleAlarmMin: gp('hand_idle_alarm_min') });
      // ELAN-INTELLIGENCE-CONTRACT: every declared KPI but the card's own (obs.kpi) and the contract's own file — a value or why not
      const measured = probes.filter(p => p.reachable && p.load1 !== null && !!p.ncpu);
      const own: Record<string, number | { unobservable: string }> = {
        host_load_per_cpu: measured.length ? Math.round(Math.max(...measured.map(p => p.load1! / p.ncpu!)) * 100) / 100 : { unobservable: `이번 맥박 load·ncpu 잰 호스트 0 (probe ${probes.length})` },
      };
      if (typeof un === 'number') own.unnormalized_cases = un;
      // ELAN-GAP-GUARDIAN: host_baseline_drift has no from: file — the sweep's leftover rows are the reading (0 = converged).
      const nOwnDrift = driftCount();
      if (nOwnDrift !== null) own.host_baseline_drift = nOwnDrift;
      const kpis = contractKpiReadings(def.kpis.filter(k => !CONTRACT_SELF_KPIS.has(k.name)), agentHome, nowMs, gp('elan_kpi_max_age_min'), own);
      const sb = situationPass();
      const w = worldFacet();
      const ladder = sb ? runLadder(sb) : [];
      const facet: GuardianElanFacet = w
        ? { ...base, demand: base.demand + w.demand, demandLine: `${base.demandLine} · 세계 ${w.demand}`, choices: [...base.choices, ...w.choices], organChoices, kpis, declined, pickResults, ...(w.incidents.length ? { contradiction: `world-rows: ${w.incidents.join(' · ')}` } : {}) }
        : { ...base, organChoices, kpis, declined, pickResults };
      const known = kpi.filter(k => k.ok !== null);
      return { value: known.length ? known.filter(k => k.ok === false).length : null, ...(!known.length ? { unobservable: 'No sub-agent KPIs are observable' } : {}), facts: [...(sb ? [[...(sb.error !== null ? (require('../kit/res-organs/situation-board.js') as typeof import('../kit/res-organs/situation-board.js')).unreadableBoardLines(sb.error) : sb.board.lines), ...ladder.map(l => `- 사다리: ${l}`)].join('\n')] : []), ...(w?.lines ?? []), ...kpi.map(k => `${k.agent} ${k.ok === false ? '✗' : k.ok ? '✓' : '?'} ${k.value}`.slice(0, 160))], facet, acted: actedNow, ranPicks, ...(sb ? { situation: sb.error !== null ? { lines: [], due: [], ladder, literals: [], error: sb.error } : { lines: sb.board.lines, due: sb.board.due.map(r => `${r.axis} ${r.target} ${r.cls} ${r.ageMin}분`), ladder, literals: sb.board.literals } } : {}), ...(w ? { world: { rows: w.rows.filter(r => r.status !== 'ok').map(r => `${r.kind} ${r.id} ${r.status}`), choices: w.choices.map(c => `${c.action} ${c.target}`), incidents: w.incidents, undone: w.undone, outcomes: w.outcomes } } : {}) };
    } catch { return undefined; }
  })();
  return { ...report(ran.map(r => `${r.agent}(${r.why})`), reaped, route?.host ?? null), cases, ...(deferred.length ? { deferred } : {}), elapsedMs, subMs, budget, jobs, ...(subIncidents.length ? { subIncidents } : {}), ...(smartReport ? { smart: smartReport } : {}), ...(envHands ? { envHands } : {}), ...(elan ? { elan } : {}), def: def.source };
}

/** Live supervisors: the trigger registry (graph-backed loops · the registry refires and cards) ⊕ watcher heartbeats. */
export function liveSupervisors(stateRoot: string, now: Date): SupervisorIn[] {
  const out: SupervisorIn[] = [];
  let retired: ReadonlySet<string> | null = null; // a retired (absorbed) trigger is history — neither its row nor its old beat is a supervisor
  try {
    const tr = require('../loops/trigger-registry.js') as typeof import('../loops/trigger-registry.js');
    const db = tr.openTriggerRegistry(stateRoot);
    try {
      const outcomes = tr.listOutcomes(db);
      retired = tr.retiredTriggerIds(db);
      for (const t of tr.listLiveTriggers(db)) {
        out.push({ id: t.graphId, owner: t.owner ?? null, everyMin: t.cron ? null : (t.condition?.maxWaitMin ?? null), lastAt: t.lastAt, lastStatus: t.lastStatus,
          badSince: outcomes.get(t.graphId)?.bad ? outcomes.get(t.graphId)!.badSince : null, via: 'trigger' });
      }
    } finally { db.close(); }
  } catch { /* registry unreadable → no trigger rows this pulse */ }
  try {
    const hb = require('../kit/heartbeat/index.js') as typeof import('../kit/heartbeat/index.js');
    // BEAT-OWNER (12-07: «beat:judge-butler DEAD 724 min, no owner»): a beat names the loop its trigger runs — that trigger's owner
    // (agent.yaml wake owner · JUD for judge-butler) owns the beat too; a beat with no trigger row stays ownerless (the gap is real)
    const triggerOwner = new Map(out.filter(r => r.via === 'trigger' && r.owner).map(r => [r.id, r.owner] as const));
    for (const v of hb.judgeWatchers(hb.readBeats(), now, () => null, { retired })) out.push({ id: `beat:${v.name}`, owner: triggerOwner.get(v.name) ?? null, everyMin: v.everyMin, lastAt: new Date(now.getTime() - v.ageMin * 60_000).toISOString(), lastStatus: v.status, badSince: null, via: 'beat', watcherStatus: v.status });
  } catch { /* no beats */ }
  return out;
}

/** The package root this guardian runs from (its graphs/ declarations · src/guardian-agent → ../..). */
const guardianPackageRoot = (): string => (require('node:path') as typeof import('node:path')).resolve(import.meta.dir, '../..');

/** The subs that only read the servers' state. Every other child may stop, delete, drain or buy something, so it measures for itself. */
const READS_ONLY: readonly SubAgentId[] = ['pulse', 'fuel', 'keys', 'post'];

export function livePulseDeps(now: Date = new Date(), onlySub?: SubAgentId): PulseDeps & { close(): void } {
  const stateRoot = effectiveInstanceRoot();
  const { fileMemory } = require('../judge-butler/memory.js') as typeof import('../judge-butler/memory.js');
  const memory = fileMemory(stateRoot, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
  let store: import('../msg/msg-store.js').MsgStore | null = null;
  // Worker mail can arrive after the pulse has released its store.
  let closed = false;
  const closeStore = () => { store?.close(); store = null; };
  const msg = () => { if (!store) { const m = require('../msg/msg-store.js') as typeof import('../msg/msg-store.js'); store = m.openMsgStore(m.defaultMsgStorePath()); } return store; };
  // GUARDIAN-KPI-ACT — ONE guardian → OP bus status door (the 30-min digest door) · LLM-WINDOW-RESET-EVENT rides it too
  const liveBusStatus = (key: string, body: string): number | string | null => {
    const { appendOnce } = require('../msg/hand-raise-ladder.js') as typeof import('../msg/hand-raise-ladder.js');
    const port = (require('../kit/bus-post/index.js') as typeof import('../kit/bus-post/index.js')).liveBusNoticePort(GUARDIAN_ID, GUARDIAN_SEAT, (k: string, to: string, b: string, kind = 'status'): number | null => {
      try { const w = appendOnce(msg(), k, () => ({ from: GUARDIAN_SEAT, to, body: b, kind, intent: 'info', refs: [k] })); return w.fresh ? w.mail.id : 0; } catch { return null; }
    }, { stateRoot, mailHas: (k) => { try { return msg().findByProvenanceKey(k) !== null; } catch { return false; } } });
    return port(key, GUARDIAN_SUPERVISOR, body, 'status');
  };
  // GUARDIAN-PULSE-BUDGET: this pulse's probes, taken once — the heavy view reuses them and every per-host ssh sweep skips the
  // hosts they found unreachable (12-06: 13 retired spot rows × 3 sweeps × ConnectTimeout = 218 s + 90 s of a 600 s node budget)
  let probed: HostProbe[] | null = null;
  let worldNow: { input: import('../kit/res-organs/world-rows.js').WorldInput; policy: import('../kit/res-organs/world-rows.js').WorldRowsPolicy } | null = null;   // GUARDIAN-SUPER-ELAN: this pulse's world rows (the doors read their vars)
  const sweepHosts = (hosts: readonly string[]): string[] => (require('../kit/resource-facts/route.js') as typeof import('../kit/resource-facts/route.js')).reachableForSweep(hosts, probed).hosts;
  return {
    stateRoot, now, memory, ...(onlySub ? { onlySub } : {}),
    // vaccines first (immune.yaml vaccines[] · sim-replay proven) so a first sighting recalls an armed memory
    treatmentEvents: () => [...(require('../kit/immune/vaccine.js') as typeof import('../kit/immune/vaccine.js')).readVaccineEvents(), ...readQueueTreatmentEvents(stateRoot), ...(require('../kit/immune/t-killer.js') as typeof import('../kit/immune/t-killer.js')).readHostTreatmentEvents(stateRoot)],
    hqLoadSample: () => {
      const hq = declaredHqHost();
      return hq && hq === hqLocalHostName() ? localHqLoadSample(hq, Date.now()) : null;
    },
    hqCpuBudget: (post) => {
      const hq = declaredHqHost();
      if (!hq || hq !== hqLocalHostName()) return null;
      return (require('../kit/hq-cpu-budget/index.js') as typeof import('../kit/hq-cpu-budget/index.js')).sampleCpuBudget({ stateRoot, now, post });
    },
    probes: () => {
      if (!probed && !onlySub) {
        (require('../kit/nexus-pulse/index.js') as typeof import('../kit/nexus-pulse/index.js')).probeNexusPulse(stateRoot, now);
      }
      // VM-ROLES 12-02: approved paid VMs include reserved fixed VMs for facts only (their load reaches the world rows → real lane room).
      // CLOUD-HQ-FORMAL: the probe set is the facts' capacity hosts — no office host list (facts unreadable → the code defaults).
      const rf = require('../kit/resource-facts/index.js') as typeof import('../kit/resource-facts/index.js');
      const { probeLeaseHosts, reuseLeaseProbes, shareLeaseProbes } = require('../kit/resource-facts/availability-pulse.js') as typeof import('../kit/resource-facts/availability-pulse.js');
      // SPOT-RECLAIM-DETECT-LAG: the lease probes are recorded the moment they are taken (not later in hostHealth)
      if (!probed) {
        const file = join(stateRoot, 'loop-agents', GUARDIAN_ID, 'pulse-probes.json');
        const facts = rf.resourceFacts().hosts;
        if (onlySub) probed = READS_ONLY.includes(onlySub) ? reuseLeaseProbes(facts, file, gp('probe_reuse_max_min')) : probeLeaseHosts(facts);
        else {
          probed = shareLeaseProbes(facts, file);
          (require('../kit/host-liveness/observations.js') as typeof import('../kit/host-liveness/observations.js')).recordLeaseProbes(probed, now);
        }
      }
      return probed;
    },
    hostLoadRelief: (probes, card, lanes) => {
      const live = require('../kit/host-load-relief/live.js') as typeof import('../kit/host-load-relief/live.js');
      // the RES root unreadable → the organ does not run this pulse (the pulse step records the error · the next pulse retries) — never
      // a drain that silently skips the RES hold while new leases keep landing on the host
      const resRootDir = (() => { try { const { resRoot } = require('../res-graphs/burst.js') as typeof import('../res-graphs/burst.js'); const { seatStateRoot } = require('../loop-agent/bodies/run-lifecycle-shared.js') as typeof import('../loop-agent/bodies/run-lifecycle-shared.js'); return resRoot(seatStateRoot()); } catch (e) { throw new Error(`RES root unreadable — ${String(e instanceof Error ? e.message : e).slice(0, 120)}`); } })();
      const me = (require('node:os') as typeof import('node:os')).hostname().split('.')[0]!.toLowerCase();
      return live.runHostLoadReliefLive({ stateRoot, resRoot: resRootDir, hosts: probes, nowMs: now.getTime(), localHost: me, self: new Map([[me, new Set([process.pid, process.ppid])]]), post: card, ...(lanes ? { lanes } : {}) });
    },
    hqLoadRelief: (card) => {
      const hq = declaredHqHost();
      if (onlySub || !hq || hq !== hqLocalHostName()) return null;
      return (require('../kit/host-load-relief/hq.js') as typeof import('../kit/host-load-relief/hq.js')).runHqLoadReliefLive({ stateRoot, host: hq, nowMs: now.getTime(), post: card });
    },
    maintWindow: (probes) => (require('../kit/maint-window/live.js') as typeof import('../kit/maint-window/live.js')).tickMaintWindowLive(stateRoot, now, probes),
    hostFacts: (probes, card) => (require('../kit/resource-facts/availability-pulse.js') as typeof import('../kit/resource-facts/availability-pulse.js')).liveHostAvailabilityPulse(probes, now, stateRoot, card),
    // HOST-HEALTH-ONE-WRITER-GUARDIAN: the lease probes are observations too (no second ssh) · then the one writer judges every
    // observer's rows (desk push · sweep · self-probe) and writes registry health through writeHost(GUARDIAN) with an Rx row.
    serverAlarms: (before, world, when) => (require('../event-rules/inside.js') as typeof import('../event-rules/inside.js')).serversLooked(before, world, when),
    hostHealth: (probes, post) => {
      const ob = require('../kit/host-liveness/observations.js') as typeof import('../kit/host-liveness/observations.js');
      // the lease probe rows were already recorded at probe time (recordLeaseProbes · SPOT-RECLAIM-DETECT-LAG)
      const r = ob.liveHostHealthTick(now);
      try { debug.log('guardian.host-health', 'tick', { recovery: r.recoverySteps, probed: r.probed.join(','), applied: r.applied.map(t => `${t.host}→${t.to}`).join(','), failed: r.failed.map(t => `${t.host}→${t.to}`).join(','), held: r.held.length, commonFailure: r.commonFailure,
        downRed: (r.downAging ?? []).filter(a => a.red).map(a => `${a.host}:${a.downMin ?? '?'}m:${a.class ?? '-'}`).join(',') }, { level: (r.downAging ?? []).some(a => a.red) ? 'warn' : 'info' }); } catch { /* observe only */ }
      // HOST-SELF-HEAL-ACT (대표 12-18 01:4x · 02:0x): the guardian repairs the down hosts itself — reup over the LAN path → RES with a due
      // → past the due the guardian acts (reup · route-away) → OP card naming what it cannot do · acting level only · never throws
      if (post && (r.downAging ?? []).length) {
        try {
          const ha = require('../kit/host-liveness/host-heal-act.js') as typeof import('../kit/host-liveness/host-heal-act.js');
          void ha.liveHostHealAct({ now, downAging: r.downAging ?? [], post, probes, stateRoot }).then(heal => {
            const acted = heal.filter(h => h.step);
            if (acted.length) debug.log('guardian.host-heal', 'tick', { acted: acted.map(h => `${h.host}:${h.step}:${h.ok ? 'ok' : 'failed'}`).join(','), held: heal.filter(h => !h.step).map(h => `${h.host}:${h.why.slice(0, 60)}`).join(' | ') }, { level: acted.some(h => !h.ok) ? 'warn' : 'info' });
          }).catch(e => debug.log('guardian.host-heal', 'failed', { error: String(e).slice(0, 200) }, { level: 'warn' }));
        } catch (e) { try { debug.log('guardian.host-heal', 'failed', { error: String(e).slice(0, 200) }, { level: 'warn' }); } catch { /* observe only */ } }
      }
      return r.applied.length;
    },
    hostProposals: (post) => {
      const hp = require('../resource-ledger/host-proposals.js') as typeof import('../resource-ledger/host-proposals.js');
      const r = hp.liveConsumeProposals(now, { reply: (key, to, body) => post(key, to, body) });   // null = not delivered → retried
      try { if (r?.answered.length) debug.log('guardian.host-proposals', 'answered', { pending: r.pending, answered: r.answered.map(a => `${a.proposal.host}:${a.proposal.op}:${a.verdict}`).join(',') }); } catch { /* observe only */ }
      return r?.answered.filter(a => a.verdict === 'applied').length ?? 0;
    },
    hostProposalsOverdue: (post) => {
      const hp = require('../resource-ledger/host-proposals.js') as typeof import('../resource-ledger/host-proposals.js');
      const rl = require('../resource-ledger/resource-ledger.js') as typeof import('../resource-ledger/resource-ledger.js');
      const policy = hp.tryProposalPolicy();
      if (!policy) return 0;
      const late = hp.overduePriority(rl.readResourceLedger(rl.resourceLedgerPath()), policy, now);
      for (const x of late) {
        const key = hp.proposalKey(x); const line = `${x.host} ${x.op} ${JSON.stringify(x.change)} (${x.at}) — 수호자 미처리 또는 회신 실패 ${policy.priorityAlarmMin}분 초과`;
        post(`${key}:overdue:${x.by}`, x.by, `[수호자 · 우선 제안 지연 경보] ${line} · 수호자 레벨이 shadow/off 이거나 처리 패스가 실패 중 — eln world host proposals 로 확인`);
        post(`${key}:overdue:sup`, GUARDIAN_SUPERVISOR, `[수호자 · 우선 제안 지연 경보] ${x.by} 제안 ${line}`);
      }
      return late.length;
    },
    // GUARDIAN-ORPHAN-SWEEP: the t-killer's remote hosts = the macrophage's reachable sweep set minus this host
    orphanSweepHosts: () => {
      const rf = require('../kit/resource-facts/index.js') as typeof import('../kit/resource-facts/index.js');
      const { hostname } = require('node:os') as typeof import('node:os');
      const me = new Set([hostname().split('.')[0]!.toLowerCase()]);
      try { const n = (require('../hq/hq.js') as typeof import('../hq/hq.js')).hqLocalHostName(); if (n) me.add(n); } catch { /* OS hostname */ }
      return sweepHosts(rf.sanitizeHosts(rf.resourceFacts().hosts)).filter(h => !me.has(h));
    },
    // HAND-WORKTREE-AGE-HYGIENE: every sanitized host (the macrophage's own host set · a reserved host too — it must come back)
    handDisk: () => {
      const rf = require('../kit/resource-facts/index.js') as typeof import('../kit/resource-facts/index.js');
      const { handDiskRow, loadHandWtAgePolicy } = require('../kit/reap/hand-wt-age.js') as typeof import('../kit/reap/hand-wt-age.js');
      const policy = loadHandWtAgePolicy();
      return rf.resourceFacts({ fresh: true }).hosts.filter(h => !h.paid).map(h => handDiskRow(h.host, {
        schema: 'hand-wt-age-answer/1', root: '', freeMbNow: h.diskFreeMb ?? null, last: null, running: false, started: false,
      }, null, policy, now.toISOString()));
    },
    fuelSnapshot: () => {
      try {
        const u = require('../statusline/sources/llm-usage.js') as typeof import('../statusline/sources/llm-usage.js');
        const { readFileSync } = require('node:fs') as typeof import('node:fs');
        return u.parseLlmUsageSnapshot(readFileSync(u.llmUsageCachePath(), 'utf8')) as UsageSnapshot | null;
      } catch { return null; }
    },
    credentials: () => liveCredentials(),
    // KEYS-PROACTIVE-REFRESH: the CLI's own refresh, bounded, in a child (`eln loop guardian key-refresh --home <dir> --json`)
    refreshKey: (home) => {
      // the child is bounded by key_refresh_timeout_sec (agent.yaml); this spawn waits that plus the child's own start-up
      const r = require('node:child_process').spawnSync(process.execPath, [process.argv[1]!, 'loop', 'guardian', 'key-refresh', '--home', home, '--json'], { encoding: 'utf8', timeout: (gp('key_refresh_timeout_sec') + gp('key_refresh_timeout_sec')) * 1000 }) as { stdout?: string; status: number | null; error?: Error };
      try { return JSON.parse(String(r.stdout ?? '').trim().split('\n').pop() ?? '') as KeyRefreshResult; }
      catch { const m = codexHomeMeta(home); const t = { lastRefresh: m?.lastRefresh ?? null, expiresAt: m?.expiresAt ?? null }; return { ok: false, before: t, after: t, line: `key-refresh child rc=${r.status ?? '?'}${r.error ? ` ${r.error.message.slice(0, 60)}` : ''}` }; }
    },
    raiseKeyCard: (card, ref) => {
      try { const m = require('../decisions/decision-ledger.js') as typeof import('../decisions/decision-ledger.js'); return new m.DecisionLedger({ stateDir: stateRoot }).raiseOnce({ ...card, options: [...card.options], refs: [...card.refs], raisedBy: { ...card.raisedBy } } as Parameters<InstanceType<typeof m.DecisionLedger>['raiseOnce']>[0], ref).id; }
      catch { return null; }
    },
    // GUARDIAN-PULSE-BUDGET: the exposure scan reads 24 h of logs.db (61 s under load 88 on 12-06) — it runs at most every
    // secret_scan_every_min; between runs the pulse reads the last result (coordinates ⊕ a 4-char prefix only · never a value)
    scanSecrets: () => {
      const path = join(stateRoot, 'loop-agents', GUARDIAN_ID, 'secret-scan.json');
      return (require('../kit/guard/secret-exposure-scan.js') as typeof import('../kit/guard/secret-exposure-scan.js')).cachedScan(path, now.getTime(), gp('secret_scan_every_min') * 60_000, () => {
        try { return (require('../kit/guard/secret-exposure-scan.js') as typeof import('../kit/guard/secret-exposure-scan.js')).scanSecretExposures({ publish: false }).candidates; }
        catch { return null; }
      });
    },
    refreshFuel: () => { require('node:child_process').spawnSync(process.execPath, [process.argv[1]!, 'usage', 'status-cache'], { stdio: 'ignore', timeout: 75_000 }); },
    // REMOTE-CRED-MIRROR-FRESH: remote tab hosts = the els host ledger · probe = ssh metadata only · push/renew = the owner's own CLI
    accountTag: (home) => (require('../kit/credential-keeper/remote-mirror.js') as typeof import('../kit/credential-keeper/remote-mirror.js')).codexAccountTag(home),
    remoteHosts: () => (require('../kit/credential-keeper/remote-mirror.js') as typeof import('../kit/credential-keeper/remote-mirror.js')).remoteTabHosts(stateRoot),
    remoteProbe: (host) => (require('../kit/credential-keeper/remote-mirror.js') as typeof import('../kit/credential-keeper/remote-mirror.js')).remoteMirrorProbe(host, gp('remote_cred_probe_timeout_sec')),
    watchedLeases: (seen, renewBeforeH) => (require('../kit/credential-keeper/lease-watch.js') as typeof import('../kit/credential-keeper/lease-watch.js')).liveWatchedLeases(stateRoot, seen, now.getTime(), renewBeforeH),
    mirrorPush: (host) => {
      const r = require('node:child_process').spawnSync(process.execPath, [process.argv[1]!, 'agent-mission', 'mirror', 'push', host], { encoding: 'utf8', timeout: gp('remote_cred_push_timeout_sec') * 1000 }) as { status: number | null; stdout?: string; stderr?: string };
      const last = `${String(r.stdout ?? '')}\n${String(r.stderr ?? '')}`.trim().split('\n').filter(Boolean).pop() ?? '';
      return { ok: r.status === 0, line: `mirror push rc=${r.status ?? '?'} ${last.slice(0, 160)}` };
    },
    leaseRenew: (host, envNames) => {
      if (!envNames.length) return { ok: false, line: 'no lease named' };
      const r = require('node:child_process').spawnSync(process.execPath, [process.argv[1]!, 'secret', 'lease', envNames.join(','), '--to', host, '--ttl', `${gp('remote_lease_ttl_h')}h`, '--json'], { encoding: 'utf8', timeout: gp('remote_cred_push_timeout_sec') * 1000 }) as { status: number | null; stdout?: string };
      // the JSON carries ok/reason per item only (values are never printed by the CLI)
      const rows = (() => { try { return JSON.parse(String(r.stdout ?? '').trim().split('\n').pop() ?? '[]') as Array<{ ok?: boolean; reason?: string; id?: string }>; } catch { return []; } })();
      const bad = rows.filter(x => x.ok !== true);
      return { ok: r.status === 0 && rows.length > 0 && !bad.length, line: `lease renew rc=${r.status ?? '?'}${bad.length ? ` refused ${bad.map(x => `${x.id ?? '?'}:${x.reason ?? '?'}`).join(',')}` : ''}` };
    },
    supervisors: () => liveSupervisors(stateRoot, now),
    installedSha: () => { try { const { installJsonCommit } = require('../land-graph/rail-watch.js') as typeof import('../land-graph/rail-watch.js'); return installJsonCommit((require('../cli/self-update.js') as typeof import('../cli/self-update.js')).defaultInstallRoot()); } catch { return null; } },
    fuelRoutes: () => liveFuelRoutes(now),
    reclaimAllocations: () => (require('../allocation/alloc.js') as typeof import('../allocation/alloc.js')).reclaimExpired({ by: 'loop:guardian', now: () => now }),
    post: (key, to, body) => {
      try { const { appendOnce } = require('../msg/hand-raise-ladder.js') as typeof import('../msg/hand-raise-ladder.js'); const w = appendOnce(msg(), key, () => ({ from: GUARDIAN_SEAT, to, body, kind: 'request', intent: 'decision', refs: [key] })); return w.fresh ? w.mail.id : 0; }
      catch { return null; }
      finally { if (closed) closeStore(); }
    },
    heavy: () => { const { guardianLive } = require('./live.js') as typeof import('./live.js'); return guardianLive(now, probed ?? undefined); },
    beat: (saw) => { try { (require('../kit/heartbeat/index.js') as typeof import('../kit/heartbeat/index.js')).beatSafe({ name: 'guardian-pulse', saw, everyMin: 2, last: new Date().toISOString() }); } catch { /* fail-open */ } },
    // CREDIT-PACE-METERING: the live body must hand the 연료관 its phase ports — without this line (lost in the #40510 main
    // merge) no level/phase was ever evaluated live: «no guardian state yet» at 100 % with credits burning.
    // LLM-WINDOW-RESET-EVENT: the reset line rides the same guardian → OP bus door as the status lines (no telegram — no money)
    fuelPhase: (sent, mark) => ({ ...liveFuelPhasePorts(stateRoot, memory, now, sent, mark), announce: (key: string, body: string) => { try { liveBusStatus(key, body); } catch { /* fail-open */ } } }),
    publishAllocation: () => {
      const r = (require('../loop-agent/v3/guardian-alloc-kind.js') as typeof import('../loop-agent/v3/guardian-alloc-kind.js')).publishLiveLlmAllocation(stateRoot, now);
      try { debug.log('guardian.alloc', r.ok ? 'published' : 'publish-failed', r.ok ? { seq: r.snapshot.seq, revision: r.snapshot.revision, mix: r.snapshot.reviewRouting.mix } : { error: r.error }, { level: r.ok ? 'info' : 'warn' }); } catch { /* observation only */ }
    },
    stateWatchIo: () => (require('../kit/resource-facts/llm-state-watch.js') as typeof import('../kit/resource-facts/llm-state-watch.js')).liveStateWatchIo(stateRoot, GUARDIAN_SEAT),
    // STATE-CONVERGE: self = local python3 · a federation host = ssh BatchMode python3 · hosts = the els host ledger
    converge: () => {
      const sc = require('../loop-agent/v3/state-converge.js') as typeof import('../loop-agent/v3/state-converge.js');
      return { exec: sc.liveConvergeExec, ledgerHosts: () => (require('../kit/credential-keeper/remote-mirror.js') as typeof import('../kit/credential-keeper/remote-mirror.js')).remoteTabHosts(stateRoot),
        // self's real name = the HQ host of the resource facts (host-baseline.yaml carries only the `hq` label · no host name in YAML)
        selfHost: () => (require('../kit/resource-facts/index.js') as typeof import('../kit/resource-facts/index.js')).hqHosts()[0] ?? null };
    },
    // GUARDIAN-HAND-SLA-ENV: reuse the already-managed lazy MsgStore so every live pulse directly closes fact-answerable
    // env ✋ and hands off remaining overdue env ✋ via hand-routes.yaml loopHands.
    envHandsStore: () => { try { return msg(); } catch { return null; } },
    approvalFacts: () => liveApprovalFacts(stateRoot),
    parentOf: () => {
      try {
        const { loadFederationLadder } = require('../msg/hand-raise-ladder.js') as typeof import('../msg/hand-raise-ladder.js');
        return loadFederationLadder().parentOf;
      } catch { return null; }
    },
    // GUARDIAN-FULL-ELAN — the RES lease ledger · the live cloud lists (eln secret creds, bounded) · child Elans · the
    // consumer-read stage caps (the worker census comes from the pulse CLI, read once before the pulse — els is async)
    fireExec: (argv) => {
      const { liveDoorExec } = require('../kit/res-organs/world-rows-live.js') as typeof import('../kit/res-organs/world-rows-live.js');
      const result = liveDoorExec(argv, { timeoutSec: 0, detach: true });
      return { ok: result.status === 0, line: result.out };
    },
    resRoot: () => { const { resRoot } = require('../res-graphs/burst.js') as typeof import('../res-graphs/burst.js'); const { seatStateRoot } = require('../loop-agent/bodies/run-lifecycle-shared.js') as typeof import('../loop-agent/bodies/run-lifecycle-shared.js'); return resRoot(seatStateRoot()); },
    cloudStates: (hosts) => { const { seatStateRoot } = require('../loop-agent/bodies/run-lifecycle-shared.js') as typeof import('../loop-agent/bodies/run-lifecycle-shared.js'); return (require('../kit/res-organs/live.js') as typeof import('../kit/res-organs/live.js')).liveCloudStates(seatStateRoot(), hosts, gp('vm_cloud_list_timeout_sec') * 1000); },
    spawnElan: (template, goal) => {
      try {
        const { spawnElanous } = require('../instance/spawn-elanous.js') as typeof import('../instance/spawn-elanous.js');
        const child = spawnElanous(['elan', 'run', template, '--goal', goal], { ...(process.argv[1] ? { bin: process.argv[1] } : {}), detached: true, stdio: 'ignore', env: { ...process.env, ELANOUS_TRACK: GUARDIAN_SEAT } });
        child.on('error', () => { /* the pid check reports it */ });
        if (child.pid === undefined || child.pid === null) return { ok: false, line: 'spawn gave no pid' };
        child.unref();
        return { ok: true, line: `pid ${child.pid}` };
      } catch (e) { return { ok: false, line: `spawn failed ${String(e).slice(0, 80)}` }; }
    },
    stageCap: (stage) => {
      const sl = require('../kit/stage-slots/live.js') as typeof import('../kit/stage-slots/live.js');
      const r = stage === 'test' ? sl.liveTestSlots({ stateRoot }) : stage === 'impl' ? sl.liveImplSlots({ stateRoot }) : null;
      return r ? r.cap : null;
    },
    stageQueue: (stage) => (require('../kit/res-organs/world-rows-live.js') as typeof import('../kit/res-organs/world-rows-live.js')).stageReading(stateRoot, stage, now.getTime()).queue,
    stageFloor: (stage) => { const sl = require('../kit/stage-slots/live.js') as typeof import('../kit/stage-slots/live.js'); const st = sl.liveStageSlotsPolicy().stages[stage as 'test']; return st ? st.floor : null; },
    stageHosts: (stage) => {
      const sl = require('../kit/stage-slots/live.js') as typeof import('../kit/stage-slots/live.js');
      const r = stage === 'test' ? sl.liveTestSlots({ stateRoot }) : stage === 'impl' ? sl.liveImplSlots({ stateRoot }) : null;
      return r && r.hostOrder.length ? r.hostOrder : null;
    },
    subLaunch: () => gp('sub_detached') === 1 ? {
      dir: join(stateRoot, 'loop-agents', GUARDIAN_ID, 'subs'),
      argvFor: (agent) => [process.execPath, process.argv[1]!, 'loop', 'guardian', 'sub', agent],
      budgetMs: gp('sub_tick_budget_sec') * 1000,
      retryMax: gp('sub_retry_max'),
    } : null,
    // GUARDIAN-KPI-ACT — review_slot_wait_p50 → per-host review caps · the status line rides the same bus door as the 30-min digest
    reviewHostCaps: () => (require('../kit/review-host-caps/live.js') as typeof import('../kit/review-host-caps/live.js')).liveReviewHostCapsInputs(stateRoot),
    setReviewHostCap: (host, from, to, policy) => (require('../kit/review-host-caps/live.js') as typeof import('../kit/review-host-caps/live.js')).liveSetReviewHostCap(host, from, to, policy),
    busStatus: (key, body) => liveBusStatus(key, body),
    // GUARDIAN-KPI-ACT — the guardian's own supervised graphs that never got a registry row (their KPI reads «?» until they fire)
    supervisedGraphs: (supervises) => (require('../kit/supervised-graphs/index.js') as typeof import('../kit/supervised-graphs/index.js')).liveSupervisedGraphs(guardianPackageRoot(), stateRoot, supervises),
    registerGraph: (file) => (require('../kit/supervised-graphs/index.js') as typeof import('../kit/supervised-graphs/index.js')).liveRegisterSupervised(guardianPackageRoot(), stateRoot, file),
    policy: () => resolveGuardianPolicy(() => {
      const config = (require('../user-config.js') as typeof import('../user-config.js')).getUserConfig().raw as { res?: { policy?: { guardian?: Record<string, unknown> } } };
      return config.res?.policy?.guardian ?? null;
    }),
    cutWindow: () => {
      try { return !!(require('../res-graphs/burst.js') as typeof import('../res-graphs/burst.js')).loadReservation(stateRoot)?.active; } catch { return false; }
    },
    queue: () => fileQueue(stateRoot),
    // GUARDIAN-SUPER-ELAN-OBSERVE-COGNIZE-HEAL — the required world rows ⊕ their doors (graphs/policies/guardian-world-rows.yaml)
    bodyRooms: () => (require('../kit/fleet-conductor/body-room.js') as typeof import('../kit/fleet-conductor/body-room.js')).recordBodyRooms(stateRoot, now),
    roomFlow: () => {
      const r = require('../kit/fleet-conductor/room-limits.js') as typeof import('../kit/fleet-conductor/room-limits.js');
      const min = (key: string) => gp(key) * 60_000;   // not-policy: minutes to milliseconds
      return r.guardianRoomTick(stateRoot, now, { lateMs: min('room_late_min'), settleMs: min('room_settle_min'), restMs: min('room_rest_min'), freshMs: min('room_fresh_min'), moneyMs: min('land_cost_every_min'), idsMax: 1, repairsMax: gp('room_repairs_max') }, {   // not-policy: a repair names no goals
        money: () => r.liveUsdPerLand(now),
        repair: (code, evidence, doctor) => {   // another key for RUN-DOCTOR: the repair that did not help is not opened a third time
          const key = `${code}${doctor ? ':after-repairs' : ''}`;
          (require('../kit/failure-inbox/index.js') as typeof import('../kit/failure-inbox/index.js')).recordFailure(doctor ? `The repairs did not open the seats that «${code}» keeps shut` : `Goals wait for a seat that «${code}» keeps shut`,
            { kind: 'loop', by: doctor ? 'RUN-DOCTOR' : 'GUARDIAN', ref: `fleet-room:${key}`, signature: key, evidence }, stateRoot, +now);
        },
      });
    },
    machineReview: (probes, post) => {
      const { runMachineReview } = require('../guardian/machine-review.js') as typeof import('../guardian/machine-review.js');
      const { startDiskLook } = require('../guardian/disk-look.js') as typeof import('../guardian/disk-look.js');
      runMachineReview(stateRoot, now, probes, { post, lookAtDisks: hosts => startDiskLook(stateRoot, now, hosts) });
    },
    idleCapacity: post => {
      const { runIdleCapacity } = require('../kit/res-organs/idle-capacity.js') as typeof import('../kit/res-organs/idle-capacity.js');
      return runIdleCapacity(stateRoot, now, { post, clearReady: h => {
        const { writeHost } = require('../resource-ledger/host-registry.js') as typeof import('../resource-ledger/host-registry.js');
        return writeHost({ op: 'set', host: h.host, by: 'GUARDIAN', health: 'ready', reason: 'Idle-capacity re-probe verified ready' },
          { now, guard: row => row?.state === 'active' && row.health === 'degraded' && row.registryHealthRevision === h.registryHealthRevision }).result === 'applied';
      }, reprobe: () => {
        const { openTriggerRegistry, requestFire } = require('../loops/trigger-registry.js') as typeof import('../loops/trigger-registry.js');
        const db = openTriggerRegistry(stateRoot);
        try { return !!requestFire(db, 'host-readiness', now, 'guardian: degraded with fresh readiness'); } finally { db.close(); }
      } });
    },
    world: (i) => {
      const wl = require('../kit/res-organs/world-rows-live.js') as typeof import('../kit/res-organs/world-rows-live.js');
      let policy: import('../kit/res-organs/world-rows.js').WorldRowsPolicy;
      try { policy = wl.loadWorldRowsPolicy(); } catch (e) { return { error: e instanceof Error ? e.message : String(e) }; }
      const resRootDir = (() => { try { const { resRoot } = require('../res-graphs/burst.js') as typeof import('../res-graphs/burst.js'); const { seatStateRoot } = require('../loop-agent/bodies/run-lifecycle-shared.js') as typeof import('../loop-agent/bodies/run-lifecycle-shared.js'); return resRoot(seatStateRoot()); } catch { return null; } })();
      const drift = (() => { try { const j = JSON.parse(readFileSync(join(stateRoot, 'loop-agents', GUARDIAN_ID, 'host-registry.json'), 'utf8')) as { kpi?: { drift?: number } }; return typeof j.kpi?.drift === 'number' ? j.kpi.drift : null; } catch { return null; } })();
      const usage = (() => {
        try { const u = require('../statusline/sources/llm-usage.js') as typeof import('../statusline/sources/llm-usage.js'); return u.parseLlmUsageSnapshot(readFileSync(u.llmUsageCachePath(), 'utf8')); } catch { return null; }
      })();
      const input = wl.liveWorldInput({ stateRoot, resRoot: resRootDir, nowMs: now.getTime(), hostLoadMax: gp('host_load_per_cpu_max'), registryDrift: drift, tickGraphs: policy.pipeline.ticks.map(t => t.graph), repoGit: policy.worktrees.repoGit, hosts: { probes: i.probes, leases: i.leases }, usage });
      worldNow = { input, policy };
      return worldNow;
    },
    worldAct: (action, target, why, replacement) => {
      const wl = require('../kit/res-organs/world-rows-live.js') as typeof import('../kit/res-organs/world-rows-live.js');
      const wr = require('../kit/res-organs/world-rows.js') as typeof import('../kit/res-organs/world-rows.js');
      if (action === 'clamp-clear') {
        const path = organs.stageClampPath(stateRoot); const before = organs.readClamps(stateRoot);
        if (!before.some(c => c.stage === target)) return { ok: false, line: `clamp ${target} 없음(이미 풀림)` };
        writeFileSync(path, JSON.stringify(before.filter(c => c.stage !== target)));
        return { ok: true, line: `clamp ${target} 지움 — ${why.slice(0, 80)} (소비자는 다음 읽기에 원래 값)` };
      }
      if (!worldNow) return { ok: false, line: '세계 표 없음(이번 맥박)' };
      const door = worldNow.policy.doors[action];
      if (action === 'host-revive' && !wr.worldRows(worldNow.input, worldNow.policy).choices.some(c => c.action === action && c.target === target)) {
        return { ok: false, line: 'Host is no longer a recovery target' };
      }
      if (!door && action !== 'suspect' && action !== 'host-revive') return { ok: false, line: `문 없음 ${action}` };   // suspect = its hypotheses (the child reads them)
      const acc = 'leases' in worldNow.input.accounts ? worldNow.input.accounts : null;
      const lease = acc?.leases.find(l => l.host === target && l.provider === 'codex') ?? null;
      const best = acc ? wr.healthiestAccount(acc.usage, 'codex', worldNow.policy.accountSwitchMaxPct, action === 'account-lease' ? lease?.account ?? null : null) : null;
      // SPOT-ONBOARD-ONE-DEFINITION: spot-onboard needs no codex account (a spot is a relay host · onboard.done) — only account-lease does
      const account = action === 'account-lease' ? (best?.account ?? '') : '';
      // {onboard_check} is filled by the door process itself (world-door · onboard.done) — every door run reads the one definition
      if (replacement && account !== replacement.account) return { ok: false, line: 'Lease candidate changed' };
      const vars = { ...replacement, target, why: why.replace(/\s+/gu, ' ').slice(0, 120), account, provider: 'codex', repo: guardianPackageRoot() };
      if (action === 'account-lease' && !account) return { ok: false, line: `${action} ${target}: 옮길 건강한 codex 계정 없음` };
      // the door runs as its own process (`eln loop guardian world-door`) — ssh / onboarding never hold the pulse · its result row lands in
      // world-actions.jsonl · the outcome is judged later against the table (healed = the row left)
      const l = wl.liveDoorExec(['eln', 'loop', 'guardian', 'world-door', action, '--vars', JSON.stringify(vars)], { timeoutSec: 0, detach: true });
      return { ok: l.status === 0, line: `${action} ${target}${account ? ` (${account})` : ''}: 문 실행 ${l.out}`.slice(0, 300) };
    },
    worldLedger: () => {
      const wl = require('../kit/res-organs/world-rows-live.js') as typeof import('../kit/res-organs/world-rows-live.js');
      return { append: (row) => wl.appendAct(stateRoot, row), judge: (still, afterMin, defer) => wl.judgeActs(stateRoot, still, now.getTime(), afterMin, defer), outcomes: () => wl.readActs(stateRoot, 4000).outcomes, acts: () => wl.readActs(stateRoot, 4000).acts };
    },
    worldLearn: (outcomes, promoteAfter) => (require('../kit/res-organs/world-rows-live.js') as typeof import('../kit/res-organs/world-rows-live.js')).learnFromOutcomes(stateRoot, outcomes, promoteAfter, now),
    worldReflexes: () => (require('../kit/res-organs/world-rows-live.js') as typeof import('../kit/res-organs/world-rows-live.js')).learnedReflexes(stateRoot),
    situation: (hosts) => {
      const sl = require('../kit/res-organs/situation-board-live.js') as typeof import('../kit/res-organs/situation-board-live.js');
      let policy: import('../kit/res-organs/situation-board.js').BoardPolicy;
      try { policy = sl.loadBoardPolicy(); } catch (e) { return { error: e instanceof Error ? e.message : String(e) }; }
      const resRootDir = (() => { try { const { resRoot } = require('../res-graphs/burst.js') as typeof import('../res-graphs/burst.js'); const { seatStateRoot } = require('../loop-agent/bodies/run-lifecycle-shared.js') as typeof import('../loop-agent/bodies/run-lifecycle-shared.js'); return resRoot(seatStateRoot()); } catch { return null; } })();
      return { input: sl.liveBoardInput({ stateRoot, resRoot: resRootDir, nowMs: now.getTime(), hosts, policy }), policy };
    },
    situationSeen: (seen, at) => (require('../kit/res-organs/situation-board-live.js') as typeof import('../kit/res-organs/situation-board-live.js')).writeBoardSeen(stateRoot, seen, at),
    clampInput: (stage, at) => {
      const wl = require('../kit/res-organs/world-rows-live.js') as typeof import('../kit/res-organs/world-rows-live.js');
      const r = wl.stageReading(stateRoot, stage, now.getTime());
      wl.recordClampWatch(stateRoot, { stage, at, inputAgeMin: r.ageMin, queueAt: r.queue });
    },
    close: () => { closed = true; closeStore(); },
  };
}
