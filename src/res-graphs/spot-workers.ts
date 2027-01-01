import { loadVmPolicy } from './vm-lease.js';
import { outstandingRecovery, recoveryRetirementHold, type RecoveryRun } from './recovery-pending.js';
import { jointKpi, formatJointKpi, publishJointAlarms } from '../kit/fleet-spot-kpi/index.js';
import { appendSpotEvent, onboardProgress, withOnboardSlot } from './spot-onboard-observe.js';
import { loadVmLeases } from './vm-lease.js';
import { valueOffer, valueOrder, valueTable, lostWorkHours, type OfferValue } from './spot-value.js';
import { costOrder, type CostOrder } from '../kit/flow-council/cost-order.js';
/**
 * GUARDIAN-SPOT-WORKERS (0.4.5 P0 · 대표 12-04 05:46 «클라우드에서도 언제든지 종료될 수 있는 VM 싸게 파는 것처럼 느슨한 연합이 리질리언스를
 * 키울 수 있도록») — node bodies of the guardian spot graphs over graphs/policies/guardian-spot-workers.yaml:
 *
 *   guardian-spot-workers (graphs/triggers/guardian-spot-workers.yaml · 10 min)
 *     facts   (code)      fleet ledger ⊕ vm-autoscale pressure/candidates ⊕ month VM spend ⊕ load of ready spot workers ⊕ leases
 *     guard   (code)      launch: sustained pressure ⊕ on-demand pool exhausted ⊕ fleet < max ⊕ cooldown ⊕ mass-preemption hold ⊕ budget
 *                         retire: idle ≥ idle_min · past max_life_h and no lease (busy or idle) · ready but absent from the world
 *                                 registry (zombie) · gone/drained · stuck in join/onboard
 *     decide  (decision)  Jev closed choice launch | retire | keep (kit/jev-decide site guardian.spot-workers) · Jev away → rule
 *     launch  (code)      offers in order: price (live spot price · spike vs on-demand) ⊕ budget → spot-actuator launch · exit 4 (no
 *                         stock) → next offer · spot out → retry on later demand · meter row (cloud-meter.jsonl · source guardian-spot)
 *     join    (code)      spot-actuator join: tailnet (fresh identity) ⊕ mesh keys ⊕ notice watcher ⊕ HQ ssh alias
 *     onboard (verify)    the existing door: detect → sanitize → catchup → auth → smoke (one real pregate PASS) → ready pool
 *                         (resource-onboard-verify-first — a spot worker takes no work before this PASS)
 *     retire  (code)      spot-actuator terminate (owner mark only) · out of the ready pool · meter stop row · cost on the ledger
 *     report  (code)      last.json (the graph goal)
 *   guardian-spot-watch (graphs/triggers/guardian-spot-watch.yaml · 1 min)
 *     watch   (code)      each live spot worker: the watcher's notice file (ssh) ⊕ the cloud state → the «going away» world fact
 *                         {RES graph-state}/going-away/<host>.json (shape agreed with UNIFIED-FLEET-POOL · readGoingAwayFacts) ·
 *                         the worker → draining (out of the ready pool at once) · a gone host → gone ⊕ meter stop row
 *     verify  (verify)    every draining worker has its fact on disk
 *   guardian-spot-end-orders (graphs/triggers/guardian-spot-end-orders.yaml · 1 min)
 *     orders  (code)      ordered · saving · held rows → bounded handoff and terminate, on its own lock and policy-sized parallel lane
 *
 * 세 얼굴: 관측 = spot-workers/{fleet.json,facts.json,candidates.json,decision.json,events.jsonl,last.json,end-orders-last.json} ⊕ going-away/*.json /
 *          판단 근거 = the policy ⊕ guards ⊕ Jev probabilities / 수복과 인계 = drain by fact · retire by owner mark · incident GUARDIAN (card OP).
 */
import { terminateTree } from '../shell-primitive/terminate-tree.js';
import { SPAWN_SYNC_MAX_BUFFER } from '../util/spawn-sync-output.js';
import { spawn, spawnSync } from 'node:child_process';
import { isIPv4 } from 'node:net';
import type { InProcessHandler } from '../graph-runner/in-process-registry.js';
import { acquireLockAsync, withFileLockSync } from '../storage/file-lock.js';
import { spawnElanous, spawnElanousSync } from '../instance/spawn-elanous';
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, fstatSync, renameSync, rmSync, statSync, watch, writeFileSync } from 'node:fs';
import { cpus, homedir, loadavg } from 'node:os';
import { spotOnboardBlock } from '../kit/onboard-done/index.js';
import { serverAddresses } from '../kit/host-readiness/server-address.js';
import { liveRoleCtx, liveSsh, liveWriteRows, originTipEpoch, sweepReadiness, type SshPort } from '../kit/host-readiness/live.js';
import { watchValue } from './supply-watch.js';
import { bundle, ready as valueReady, recordSupply, refuseFixed, supply, type Bridge } from './supply-value.js';
import { refreshMainCopy } from '../kit/host-readiness/main-copy.js';
import { liveReadinessGate, loadReadinessPolicy, readinessBlocks, readinessReplaceOf, SERVER_BUN_REPLACE } from '../kit/host-readiness/index.js';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { parse as parseYaml } from 'yaml';
import { publishCapabilityDemand } from '../kit/stage-capacity/capability-demand.js';
import { reservedPregates } from '../resource-opt/pregate-reservations.js';
import { FINAL_HARVEST_WAIT_MS, acceptSpotSignal, drainSpotJobs, endPark, endStaleLeave, spotDrain } from '../worker/spot-park.js';
import { hostPath } from '../worker/host-layout.js';
import { isolatedLimit } from '../kit/compute-grant/spot-risk.js';
import { invalidateOpsValues, opsCacheDir, opsNumber, resolveVmCap, withOpsValues } from '../kit/ops-values/reader.js';
import { loadLeasesStrict, markReady, resRoot, unregisterBurstHost, type Lease } from './burst.js';
import { SPOT_NO_KEY } from '../secret/static-lease.js';
import { liveRelayPolicy } from '../llm/brain-relay/policy.js';
import { loadLandChecksPolicy, memFloorGb } from '../land-graph/land-checks-remote.js';
import { latestRoom } from '../kit/gate-desk/capacity.js';
import { monthSpend, readResBudget } from './spend.js';
import { readSpotAsk } from './kpi-capacity.js';
import type { Job } from '../kit/gate-desk/index.js';
import type { CapRow, RequestRow, ResponseRow } from '../kit/gate-desk/capacity.js';
import { openEnded } from '../kit/fleet-conductor/ended-batches.js';
import { childResultOf, fleetCheckoutScript, parseBatchOut, remoteHomePath, shellQuote } from '../kit/fleet-conductor/index.js';
import { pregateLaneDir } from '../kit/receipt/index.js';
import { DEFAULT_HQ_REPO_SEGMENTS, DEFAULT_SEAT_STATE_SEGMENTS } from '../kit/resource-facts/defaults.js';
import { GUARDIAN_SPOT_NOTE, policyPath, resourceFacts } from '../kit/resource-facts/facts.js';
import { unreadMinutes, workingHosts } from '../kit/elan-organ/captain-working.js';
import { placeableGoals, proofRequestPath, waitingCells, repairDepth, type SpotProofRequest } from '../kit/fleet-conductor/spot-proof.js';
import { hostsFor, newWorkHold, PURPOSE_ROLE, isRoutePurpose, servesPurpose } from '../kit/resource-facts/route.js';
import { hostRoom } from '../kit/stage-slots/index.js';
import { liveLaneHosts, liveStageSlotsPolicy, withGuardianHeadroom } from '../kit/stage-slots/live.js';
import type { HostFact, SpotProfile } from '../kit/resource-facts/types.js';
import { deskHostSlots } from '../kit/gate-desk/host-slots.js';
import { spotTailnetIdentity } from '../kit/resource-facts/spot-tailnet.js';
import { meshPeersFromWorld, parseWorkerMeshPolicy, WORKER_MESH_POLICY_PATH } from './worker-mesh.js';
import { reconcileWarm, reserveWarm, warmPolicy, type WarmInput, type WarmState } from './warm-pool-keeper.js';
import { noteRound, readHeldRounds, restsNow, writeHeldRounds } from './spot-held-rounds.js';
import { loadOnboardLedger, preparationSteps, type StepStop, type OnboardOutcome, type OnboardRegister, type OnboardSafety } from './onboard-door.js';
import { kitJevAsk, monthSpendUsd, type JevAsk } from './vm-autoscale.js';
import { MAX_HOST_CAP, resolveGateRemoteSettings } from '../self-implement/gate-remote.js';
import { getUserConfig } from '../user-config/read.js';
import { kstDay, loadVmRosterPolicy, parseWorkSignal } from './vm-roster.js';
import { leaseReclaimHosts } from '../kit/host-liveness/observations.js';
import { decideWorldEvents, readResourceLedgerShared, resourceLedgerPath } from '../resource-ledger/resource-ledger.js';
import { foldWorld } from '../resource-ledger/world-registry.js';
import { spotWorkReviewRows } from './spot-work-review.js';
import { writeHost } from '../resource-ledger/host-registry.js';
import { checkBeforeRetire, disposable, keepBeforeDelete, keepDoors } from './spot-retire-guard.js';
import { liveRealWork, prepareMachine, type RealWork } from './machine-prepare.js';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { OpsValueStore } from '../kit/ops-values/store.js';
import { askForRepairs, notePreparation } from './stuck-preparation.js';
import type { ReadyPort } from '../kit/spot-ready/index.js';
import { knobOf } from '../kit/resource-facts/cap-knobs.js';
import { fixedBudget, type FixedHost } from './fixed-vm-budget.js';
import { gitAt } from '../git-fs/smart-run.js';
import type { WorldOnDemandReviewEvent } from '../resource-ledger/world-ledger-events.js';
import { startedHere } from '../version/node-script.js';
import { readLargeJson } from '../kit/large-json.js';

export { meshPeersFromWorld } from './worker-mesh.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..', '..');
export const spotPolicyPath = (repo = REPO_ROOT): string => join(repo, WORKER_MESH_POLICY_PATH);
export const DEFAULT_SPOT_ACTUATOR = join(REPO_ROOT, 'scripts', 'res', 'spot-actuator.sh');
/** The code that prepares a new machine. A build that changes none of it repairs no preparation failure. */
const PREP_FILES = [
  join('scripts', 'res', 'spot-actuator.sh'), join('scripts', 'res', 'spot-source.sh'), join('scripts', 'res', 'spot-logins.sh'),
  join('graphs', 'units', 'spot-ready.yaml'), join('src', 'res-graphs', 'machine-prepare.ts'),
  join('src', 'kit', 'spot-ready', 'index.ts'), join('src', 'res-graphs', 'onboard-door.ts'), join('src', 'kit', 'remote-hand', 'cloud-vm-ready.ts'),
];
let prepRead: string | undefined;
export const prepId = (root?: string): string => {
  const read = (base: string) => createHash('sha256').update(PREP_FILES.map(f => readFileSync(join(base, f), 'utf8')).join('\0')).digest('hex').slice(0, 12);
  if (root) return read(root);
  return prepRead ??= read(REPO_ROOT);
};
const DEFAULT_RES_ACTUATOR = join(HERE, '..', '..', 'scripts', 'res', 'res-actuator.sh');

// ── policy ──────────────────────────────────────────────────────────────────────────────────────────────────────────
export interface SpotOffer {
  id: string; provider: 'aws' | 'gcp' | 'azure'; market: 'spot' | 'on-demand'; region: string; zone: string; type: string;
  imageFamily: string; subnet: string | null; maxHourlyUsd: number; memGb?: number; ncpu?: number; /** Boot disk of a machine from this image; none = the provider's size. Never below the image's own size. */ diskGb?: number;
  /** Disk sizes the actuator asks the provider for. Absent = the size of the image, which for the fixed golden image is too small to work on. */
  rootGb?: number; dataGb?: number;
}

export type CapacityMarket = 'local' | 'spot' | 'fixed';
export interface PinnedWriterCapacity {
  readonly host: string;
  readonly market: CapacityMarket;
  readonly availableSlots: number;
  /** A writer group already assigned here cannot be split onto another host. */
  readonly pinnedWriterGroup?: string;
}

/** Pure admission: keep one writer group together, preferring local capacity, then spot, then fixed fallback. */
export function selectCapacityForWriterGroup(
  candidates: readonly PinnedWriterCapacity[], writerGroup: string, requiredSlots: number,
): PinnedWriterCapacity | null {
  if (!writerGroup.trim()) throw new Error('writer group is required');
  // source: 내부 문서 `CONDUCTOR` — a pinned writer group is one indivisible capacity request.
  if (!Number.isInteger(requiredSlots) || requiredSlots < 1) throw new Error('required slots must be a positive integer');
  const pinned = candidates.filter(c => c.pinnedWriterGroup === writerGroup);
  const pool = pinned.length ? pinned : candidates.filter(c => c.pinnedWriterGroup === undefined);
  const rank: Record<CapacityMarket, number> = { local: 0, spot: 1, fixed: 2 };
  return pool.filter(c => c.availableSlots >= requiredSlots)
    .sort((a, b) => rank[a.market] - rank[b.market] || b.availableSlots - a.availableSlots || a.host.localeCompare(b.host))[0] ?? null;
}

export type SpotPhase = 'hq_on_cloud' | 'hq_local';
export interface DecisionCard { key: string; title: string; category: string; s: string; c: string; pendingQuestion: string; options: string[]; recommend: string; why: string }
export interface StepdownStep { step: number; onDemandWorkersMax: number; spotFloor: number; spotMax: number }
export interface StepdownPlan { approvedBy: string; steps: StepdownStep[]; kpi: { landedRatioMin: number; waitRiseMax: number; stages: string[]; flatH: number; localLoadPerCpuMax: number }; drain: { quietChecks: number; maxWaitMin: number } }
type Transport = 'tailnet' | 'gateway';
export interface SpotPolicy {
  force: { saveMin: number; rebuyPauseMin: number; concurrency: number };
  gateway?: { share?: { percent: number; max_live: number }; store?: 'gcs' | 's3'; boot?: 'baked' | 'fetched'; transport: Transport; hosts: Record<string, Transport>; admin: string; isolated_group: string; egress: Rec; group: string; family: string; prefixes: Rec };
  retireCheck: { heldTries: number; stallNoticeMin: number; maxCheckpointMb: number; timeoutS: number; leftoverH: number; testLeftoverH: number; againMin: number; unreadTries: number; overloadNoticeMin: number; unreadNoticeMin: number; heldNoticeMin: number };
  watch: { reclaimFailures: number; concurrency: number; deadlineS: number; writeReserveS: number; listWaitS: number; leavingAskS: number };
  launchWhen: { autoscaleDir: string; requireOnDemandPoolExhausted: boolean; maxFactAgeMin: number; placeCountMaxAgeMin: number; hostS: number; factsS: number };
  /** demand → how many spot workers (the guardian's stage-slots · stages in priority order · only stages that are on count) */
  demand: { deskCheckKinds: string[]; deskWaitsNoMachine?: string[]; relayStatusTimeoutMs: number; relayHqLoadPerCpuMax: number; waitPerSlotTarget: number; slotsPerWorker: number; drainTargetMin: number; gateTime: { windowH: number; fallbackMin: number }; stages: Array<{ stage: string; on: boolean; blocked: string[] }>; deskAskMaxAgeMin: number;
    /** SPOT-WANT-FROM-QUEUE-DEPTH: read the desk's queue-depth need (reason.needSlots) instead of its step-capped ask · absent = false */
    reservationLeadMin: number; reservationGraceMin: number; deskNeedFromQueue: boolean; warmReserveMax?: number };
  /** the federation phase (대표 12-04 07:11): HQ on a paid cloud VM (the HQ-move special case) vs HQ back on a local host */
  phases: Record<SpotPhase, { minWorkers: number; spotFirst: boolean }>;
  /** 대표 decision cards raised once when the phase turns hq_local (stop the cloud HQ · delete replaced disks) */
  hqLocalCards: DecisionCard[];
  /** the approved step-down (대표 12-04 07:15): on-demand workers out, spot by demand, KPI-gated steps · null = no plan */
  stepdown: StepdownPlan | null;
  /** the 30-min status line to the coordinator (spot count · $/h vs on-demand · landed/h vs before) */
  report: { from: string; to: string; everyMin: number; landedBaselineH: number };
  /** leave = what an ordinary end of a spot needs, whatever brought it up. Absent (older fixture policies) = one waiting goal holds every spot. */
  fleet: { leave?: { idleH: number; lifeH: number; perH: number; keep: number }; minWorkers: number; floorDailyCapUsd: number; maxWorkers: number; idleLoadPerCpuMax: number; idleMin: number; retireStepMax: number; replaceDailyMax: number; quarantineRunningMin: number; maxLifeH: number; joinTimeoutMin: number; firstWork: { warnMin: number; ttlMin: number } | null; unusedTtlMin: number; zombieBusyLoadPerCpu: number; zombieRespectPlaced: boolean; idleWhenUnplaced: boolean; joinGraceMin: number };
  scaleUp: { stepMax: number; scaleSlotsMax: number; failureBackoffMin: number; providerStop: { failures: number; firstTries: number; holdH: number; knownGoodH: number } };
  massPreemption: { count: number; hostCount: number; windowMin: number; holdMin: number };
  /** first = the provider bought before the others; beyond onlyAbove live spots it is the only one bought. null = by loss, price and score alone. */
  spot: { maxPrice: number | 'on_demand'; spreadPools: number; pausedProviders: SpotOffer['provider'][]; first: { provider: SpotOffer['provider']; onlyAbove: number } | null };
  price: { historyH: number; spikeRatio: number; onDemandFallback: boolean; zoneCooloffH: number; poolCooloffH: number; poolShut: { count: number; windowH: number } };
  budget: { monthlyKrw: number; krwPerUsd: number; horizonH: number; burstFile: string | null; stageDailyCapUsd: number };
  offers: SpotOffer[];
  drillOffer: SpotOffer;
  /** same-shape spot for an on-demand host being replaced (대표 12-04 07:02) — launched by id, never by demand */
  replaceOffers: SpotOffer[];
  providers: { joinKeySecret: string; tailnetTag: string; sshKey: string; aptPackages: string[]; repoSubdir: string; joinBucket: string; joinRegion: string; source: { fullEveryH: number; keepDays: number; urlS: number }; aws: { node: { architectures: Record<'x64' | 'arm64', { version: string; url: string; sha256: string }>; target: string; apt: string[] }; keyName: string; securityGroup: string; user: string; diskGb: number }; gcp: { project: string; impersonate: string; user: string; diskGb: number; /** boot disk in one region, instead of `diskGb` */ regionDiskGb: Record<string, number>; spotAccount: 'none' | 'default' } };
  /** worker mesh = the world registry's healthy, non-HQ hosts holding any of these roles (no host literal in the policy) */
  meshPeerRoles: string[];
  /** SPOT-IMPLEMENT-ROLE: `hand` in registerRoles is written only after one real fleet capsule PASSed on a worker of the same image
   *  family (proof file) and the brain key is leased to the host (`eln secret lease` ids) — resource-onboard-verify-first */
  onboard: { packRetryMin: number; packLateH: number; againS: number; workS: number; concurrency: number; takesNewMin: number; ledgerWaitMin: number; eventRows: number; stepTimeoutS: Record<string, number>; relayRetryMin: number; registerTries: number; gateRamHeadroomGb?: number; smokeTests: string[]; taskBudgetS: TaskBudgetS; registerRoles: string[]; relayReviewRole?: string | null; registerTags: string[]; billingTag: boolean; hand: { role: string; proofDir: string; secretLeases: string[]; relayLeases: string[] } | null; catchupSourceDir: string | null;
    /** RESOURCE-READINESS-CONTRACT: the commit identity catch-up sets on a worker that has none (git_identity readiness check) */
    gitIdentity?: { name: string; email: string } | null };
  drillTasks: string[][];
  goingAway: { dir: string; keepAfterGoneMin: number; goneGraceS: number };
  decide: { jevSite: string; ruleFallback: boolean };
  incident: { owner: string; coordinator: string; severity: string };
}
type Rec = Record<string, unknown>;
const fail = (m: string): never => { throw new Error(`guardian-spot-workers policy: ${m}`); };
const rec = (v: unknown, w: string): Rec => (v && typeof v === 'object' && !Array.isArray(v) ? v as Rec : fail(`${w} must be a mapping`));
const num = (o: Rec, k: string, w: string, pos = false): number => {
  const v = o[k]; return typeof v === 'number' && Number.isFinite(v) && v >= 0 && (!pos || v > 0) ? v : fail(`${w}.${k} must be a ${pos ? 'positive' : 'non-negative'} number`);
};
const str = (o: Rec, k: string, w: string): string => { const v = o[k]; return typeof v === 'string' && v ? v : fail(`${w}.${k} must be a non-empty string`); };
const strList = (v: unknown, w: string): string[] => (Array.isArray(v) && v.length > 0 && v.every(x => typeof x === 'string' && x) ? v as string[] : fail(`${w} must be a non-empty string list`));
const bool = (o: Rec, k: string, w: string): boolean => { const v = o[k]; return typeof v === 'boolean' ? v : fail(`${w}.${k} must be a boolean`); };
function offerOf(v: unknown, w: string): SpotOffer {
  let o = rec(v, w);
  if (o.provider === 'azure') {
    const p = loadVmPolicy().providers.azure; const type = str(o, 'type', w);
    if (p?.adapter !== 'azure-cli' || !p.sizes[type]) fail('Azure shape missing');
    if (p?.adapter === 'azure-cli') o = { ...o, region: p.location, zone: p.location, image_family: p.images.linux, max_hourly_usd: p.sizes[type]!.linux.regular };
  }
  const provider = str(o, 'provider', w); const market = str(o, 'market', w);
  if (provider !== 'aws' && provider !== 'gcp' && provider !== 'azure') fail(`${w}.provider must be aws|gcp|azure`);
  if (market !== 'spot' && market !== 'on-demand') fail(`${w}.market must be spot|on-demand`);
  const disk = (k: 'root_gb' | 'data_gb') => { if (o[k] === undefined) return undefined; const n = num(o, k, w, true); return Number.isInteger(n) ? n : fail(`${w}.${k} must be a whole number of GB`); };
  const rootGb = disk('root_gb'), dataGb = disk('data_gb');
  // The actuator maps sizes to volumes on AWS only: a size it would silently ignore is a policy error.
  if ((rootGb ?? dataGb) !== undefined && provider !== 'aws') fail(`${w}: disk sizes are supported for aws only`);
  if (provider === 'aws' && typeof o.subnet !== 'string') fail(`${w}.subnet is required for aws`);
  return { id: str(o, 'id', w), provider: provider as SpotOffer['provider'], market: market as SpotOffer['market'], region: str(o, 'region', w), zone: str(o, 'zone', w),
    memGb: o.mem_gb === undefined ? undefined : num(o, 'mem_gb', w, true), ...(o.disk_gb === undefined ? {} : { diskGb: num(o, 'disk_gb', w, true) }),
    ncpu: o.ncpu === undefined ? undefined : num(o, 'ncpu', w, true),
    ...(rootGb === undefined ? {} : { rootGb }), ...(dataGb === undefined ? {} : { dataGb }),
    type: str(o, 'type', w), imageFamily: str(o, 'image_family', w), subnet: typeof o.subnet === 'string' ? o.subnet : null, maxHourlyUsd: num(o, 'max_hourly_usd', w, true) };
}
function parsePausedProviders(raw: unknown): SpotOffer['provider'][] {
  if (raw === undefined) return [];
  if (typeof raw !== 'string') return fail('spot.paused_providers must be a string');
  const members = raw.split(',').map(s => s.trim()).filter(Boolean);
  if (members.length === 0) fail('spot.paused_providers must be a non-empty string');
  if (new Set(members).size !== members.length) fail('spot.paused_providers must not repeat providers');
  if (members.includes('none')) {
    if (members.length > 1) fail('spot.paused_providers: none cannot be combined with providers');
    return [];
  }
  for (const m of members) {
    if (m !== 'aws' && m !== 'gcp' && m !== 'azure') fail(`spot.paused_providers: invalid provider ${m}`);
  }
  return members as SpotOffer['provider'][];
}
export function parseSpotBidPolicy(doc: unknown): SpotPolicy['spot'] {
  const d = rec(doc, 'root');
  const spot = rec(d.spot, 'spot');
  const bid = spot.max_price;
  const spreadPools = num(spot, 'spread_pools', 'spot', true);
  if (!Number.isInteger(spreadPools) || spreadPools < 3) fail('spot.spread_pools requires at least three pools');
  const ratio = Number(bid);
  if (bid !== 'on_demand' && (!(ratio > 0) || !Number.isFinite(ratio) || !['number', 'string'].includes(typeof bid)))
    throw Error('spot.max_price must be on_demand or a positive ratio');
  const first = spot.first === undefined || spot.first === null ? null : rec(spot.first, 'spot.first');
  if (first && !['aws', 'gcp', 'azure'].includes(String(first.provider))) fail('spot.first.provider must be aws|gcp|azure');
  return { maxPrice: bid === 'on_demand' ? bid : Math.min(1, ratio), spreadPools, pausedProviders: parsePausedProviders(spot.paused_providers),
    first: first && { provider: first.provider as SpotOffer['provider'], onlyAbove: num(first, 'only_above', 'spot.first') } };
}

/** Strict loader — a missing or malformed field throws (the graph fails; it never launches on guessed numbers). */
export function parseSpotPolicy(text: string, path = spotPolicyPath(), opts: { stateRoot?: string; now?: number | Date } = {}): SpotPolicy {
  const d = rec(withOpsValues('guardian-spot-workers.yaml', parseYaml(text), opts), 'root');   // CAPACITY-OPS-VALUES: watch · demand overlay
  if (d.schema !== 1) fail('schema must be 1');
  if (d.on_demand_requires_justification !== true) fail('on_demand_requires_justification must be true');
  if (d.modules !== undefined) {
    const base = dirname(path);
    for (const file of strList(d.modules, 'modules')) {
      if (!/^(?:[\w-]+\/)*[\w-]+\.yaml$/.test(file)) fail(`invalid module path: ${file}`);
      // CAPACITY-OPS-VALUES: a module's registered values (fleet.max_workers · scale_up.step_max) carry the ledger overlay
      const part = rec(withOpsValues(file, parseYaml(readFileSync(join(base, file), 'utf8')), opts), file);
      if ('modules' in part) fail(`${file}: nested modules are not allowed`);
      for (const [key, value] of Object.entries(part)) {
        if (key in d) fail(`${file}: duplicate section ${key}`);
        d[key] = value;
      }
    }
  }
  const lw = rec(d.launch_when, 'launch_when'); const fl = rec(d.fleet, 'fleet'); const idle = rec(fl.idle, 'fleet.idle'); const leave = fl.leave === undefined ? null : rec(fl.leave, 'fleet.leave');
  const su = rec(d.scale_up, 'scale_up'); const rc = rec(d.retire_check, 'retire_check');
  const force = d.force === undefined ? { save_min: 10, rebuy_pause_min: 60, concurrency: 4 } : rec(d.force, 'force');
  const maxWorkers = Math.floor(num(fl, 'max_workers', 'fleet'));
  const mp = rec(d.mass_preemption, 'mass_preemption'); const pr = rec(d.price, 'price'); const b = rec(d.budget, 'budget');
  const monthlyKrw = num({ ...b, monthly_krw: resolveVmCap(b.monthly_krw, opts.stateRoot) }, 'monthly_krw', 'budget', true);
  const krwPerUsd = num(b, 'krw_per_usd', 'budget', true);
  const daily = monthlyKrw / krwPerUsd / Math.max(1, num(b, 'daily_divisor', 'budget', true));
  // SPOT-DAILY-CAP-LEDGER: a person may set the day's cap on its own. The month's ceiling still bounds it, and its pace check comes first.
  const stageDaily = Math.min(num(b, 'stage_daily_cap_usd', 'budget') || daily, monthlyKrw / krwPerUsd);
  const pv = rec(d.providers, 'providers'); const aws = rec(pv.aws, 'providers.aws'); const gcp = rec(pv.gcp, 'providers.gcp');
  const { joinKeySecret, tailnetTag } = spotTailnetIdentity(pv);
  const pin = rec(aws.node, 'providers.aws.node');
  const architectures = Object.fromEntries(['x64', 'arm64'].map(arch => {
    const where = `providers.aws.node.architectures.${arch}`;
    const r = rec(rec(pin.architectures, 'node.architectures')[arch], where);
    const p = { version: str(r, 'version', where), url: str(r, 'url', where), sha256: str(r, 'sha256', where) };
    if (!/^v\d+\.\d+\.\d+$/.test(p.version) || !/^[a-f0-9]{64}$/.test(p.sha256)
      || p.url !== `https://nodejs.org/dist/${p.version}/node-${p.version}-linux-${arch}.tar.xz`) fail(`invalid ${where} pin`);
    return [arch, p];
  })) as SpotPolicy['providers']['aws']['node']['architectures'];
  const node = { architectures, apt: strList(pin.apt, 'providers.aws.node.apt'), target: str(pin, 'target', 'providers.aws.node') };
  if (!/^\/(?:[\w-]+\/)+node$/.test(node.target)) fail('invalid providers.aws.node target');
  const ob = rec(d.onboard, 'onboard');
  const dm = rec(d.demand, 'demand'); const rp = rec(d.report, 'report'); const ph = rec(d.phases, 'phases');
  const warmReserveMax = dm.warm_reserve_max === undefined ? 4 : num(dm, 'warm_reserve_max', 'demand');
  if (!Number.isInteger(warmReserveMax) || warmReserveMax > 12) fail('demand.warm_reserve_max must be an integer from 0 to 12');
  const phaseOf = (k: SpotPhase) => { const r = rec(ph[k], `phases.${k}`); return { minWorkers: num(r, 'min_workers', `phases.${k}`), spotFirst: bool(r, 'spot_first', `phases.${k}`) }; };
  const cards = (Array.isArray(ph.on_hq_local_cards) ? ph.on_hq_local_cards as unknown[] : []).map((x, i) => {
    const r = rec(x, `phases.on_hq_local_cards[${i}]`); const w = `phases.on_hq_local_cards[${i}]`;
    return { key: str(r, 'key', w), title: str(r, 'title', w), category: str(r, 'category', w), s: str(r, 's', w), c: str(r, 'c', w), pendingQuestion: str(r, 'pending_question', w),
      options: strList(r.options, `${w}.options`), recommend: str(r, 'recommend', w), why: str(r, 'why', w) };
  });
  if (!Array.isArray(dm.stages) || dm.stages.length === 0) fail('demand.stages must be a non-empty list');
  const stages = (dm.stages as unknown[]).map((x, i) => { const r = rec(x, `demand.stages[${i}]`); const bl = r.blocked === undefined ? ['host-room'] : r.blocked;
    if (!Array.isArray(bl) || bl.length === 0 || !bl.every(b => typeof b === 'string' && b)) fail(`demand.stages[${i}].blocked must be a non-empty list of strings`);
    return { stage: str(r, 'stage', `demand.stages[${i}]`), on: bool(r, 'on', `demand.stages[${i}]`), blocked: bl as string[] }; });
  const ga = rec(d.going_away, 'going_away'); const de = rec(d.decide, 'decide'); const inc = rec(d.incident, 'incident');
  if (!Array.isArray(d.offers) || d.offers.length === 0) fail('offers must be a non-empty list');
  const offers = (d.offers as unknown[]).map((o, i) => offerOf(o, `offers[${i}]`));
  if (new Set(offers.map(o => o.id)).size !== offers.length) fail('offers ids must be unique');
  const gateway = d.gateway === undefined ? undefined : rec(d.gateway, 'gateway');
  if (gateway && ![gateway.transport, ...Object.values(rec(gateway.hosts, 'gateway.hosts'))]
    .every(t => t === 'tailnet' || t === 'gateway')) fail('transport must be tailnet or gateway');
  if (gateway && !['gcs', 's3'].includes(String(gateway.store ?? 'gcs'))) fail('gateway.store must be gcs or s3');
  if (gateway && !['baked', 'fetched'].includes(String(gateway.boot ?? 'baked'))) fail('gateway.boot must be baked or fetched');
  if (gateway?.share !== undefined) {
    const share = rec(gateway.share, 'gateway.share');
    if (num(share, 'percent', 'gateway.share') > 100 || !Number.isInteger(num(share, 'max_live', 'gateway.share'))) fail('gateway.share needs percent 0..100 and a whole max_live');
  }
  const mesh = parseWorkerMeshPolicy(d.mesh_peers);
  const watch = rec(d.watch, 'watch');
  const reclaimFailures = num(watch, 'reclaim_failures', 'watch', true);
  if (!Number.isSafeInteger(reclaimFailures) || reclaimFailures < 2) fail('watch.reclaim_failures must require multiple probes');
  const concurrency = num(watch, 'concurrency', 'watch', true);
  const deadlineS = num(watch, 'deadline_s', 'watch', true);
  const writeReserveS = num(watch, 'write_reserve_s', 'watch', true);
  if (!Number.isSafeInteger(concurrency)) fail('watch.concurrency must be a positive integer');
  if (writeReserveS >= deadlineS) fail('watch.write_reserve_s must be less than watch.deadline_s');
  const orderConcurrency = num(force, 'concurrency', 'force', true);
  if (!Number.isSafeInteger(orderConcurrency)) fail('force.concurrency must be a positive integer');
  return {
    force: { saveMin: num(force, 'save_min', 'force', true), rebuyPauseMin: num(force, 'rebuy_pause_min', 'force', true), concurrency: orderConcurrency },
    gateway: gateway as SpotPolicy['gateway'],
    retireCheck: { heldTries: num(rc, 'held_tries', 'retire_check', true), stallNoticeMin: num(rc, 'stall_notice_min', 'retire_check', true), maxCheckpointMb: num(rc, 'max_checkpoint_mb', 'retire_check', true), timeoutS: num(rc, 'timeout_s', 'retire_check', true), leftoverH: num(rc, 'leftover_h', 'retire_check', true), testLeftoverH: num(rc, 'test_leftover_h', 'retire_check', true), againMin: num(rc, 'again_min', 'retire_check', true), heldNoticeMin: num(rc, 'held_notice_min', 'retire_check', true), unreadTries: num(rc, 'unread_tries', 'retire_check', true), overloadNoticeMin: num(rc, 'overload_notice_min', 'retire_check', true), unreadNoticeMin: num(rc, 'unread_notice_min', 'retire_check', true) },
    watch: { reclaimFailures, concurrency, deadlineS, writeReserveS, listWaitS: num(watch, 'list_wait_s', 'watch', true), leavingAskS: num(watch, 'leaving_ask_s', 'watch', true) },
    launchWhen: { autoscaleDir: str(lw, 'autoscale_dir', 'launch_when'), requireOnDemandPoolExhausted: bool(lw, 'require_on_demand_pool_exhausted', 'launch_when'), placeCountMaxAgeMin: num(lw, 'place_count_max_age_min', 'launch_when', true), maxFactAgeMin: num(lw, 'max_fact_age_min', 'launch_when', true),
      hostS: num(lw, 'host_s', 'launch_when', true), factsS: num(lw, 'facts_s', 'launch_when', true) },
    fleet: { ...(leave ? { leave: { idleH: num(leave, 'idle_h', 'fleet.leave', true), lifeH: num(leave, 'life_h', 'fleet.leave', true), perH: num(leave, 'per_h', 'fleet.leave', true), keep: num(leave, 'keep', 'fleet.leave') } } : {}),
      minWorkers: num(fl, 'min_workers', 'fleet'), floorDailyCapUsd: daily, maxWorkers, idleLoadPerCpuMax: num(idle, 'load_per_cpu_max', 'fleet.idle'),
      retireStepMax: Math.min(maxWorkers, Math.max(1, Math.floor(num(idle, 'retire_step_max', 'fleet.idle', true)))),
      idleMin: num(idle, 'idle_min', 'fleet.idle', true), replaceDailyMax: num(fl, 'replace_daily_max', 'fleet'), quarantineRunningMin: num(fl, 'quarantine_running_min', 'fleet', true), maxLifeH: num(fl, 'max_life_h', 'fleet', true), joinTimeoutMin: num(fl, 'join_timeout_min', 'fleet', true),
      firstWork: fl.first_work === undefined ? null : { warnMin: num(rec(fl.first_work, 'fleet.first_work'), 'warn_min', 'fleet.first_work', true), ttlMin: num(rec(fl.first_work, 'fleet.first_work'), 'ttl_min', 'fleet.first_work', true) },
      unusedTtlMin: Math.min(num(fl, 'max_life_h', 'fleet', true) * 60, Math.max(num(idle, 'idle_min', 'fleet.idle', true),
        fl.zombie === undefined ? Infinity : num(rec(fl.zombie, 'fleet.zombie'), 'unused_ttl_min', 'fleet.zombie', true))),
      // fleet.zombie absent (older fixture policies) = the idle line and placed batches respected — never a looser zombie kill
      zombieBusyLoadPerCpu: fl.zombie === undefined ? num(idle, 'load_per_cpu_max', 'fleet.idle') : num(rec(fl.zombie, 'fleet.zombie'), 'busy_load_per_cpu', 'fleet.zombie'),
      zombieRespectPlaced: fl.zombie === undefined ? true : bool(rec(fl.zombie, 'fleet.zombie'), 'respect_placed_batches', 'fleet.zombie'),
      // SPOT-IDLE-NO-PLACEMENT: absent = false (older fixture policies keep the load-only idle clock)
      idleWhenUnplaced: idle.when_unplaced === undefined ? false : bool(idle, 'when_unplaced', 'fleet.idle'),
      // SPOT-JOIN-GRACE: absent = 0 (older fixture policies keep the immediate idle clock)
      joinGraceMin: idle.join_grace_min === undefined ? 0 : num(idle, 'join_grace_min', 'fleet.idle') },
    scaleUp: { stepMax: Math.min(maxWorkers, Math.max(1, Math.floor(num(su, 'step_max', 'scale_up', true)))), scaleSlotsMax: Math.floor(num(su, 'scale_slots_max', 'scale_up')), failureBackoffMin: num(su, 'failure_backoff_min', 'scale_up', true),
      providerStop: { failures: num(rec(su.provider_stop, 'scale_up.provider_stop'), 'failures', 'scale_up.provider_stop', true), firstTries: num(rec(su.provider_stop, 'scale_up.provider_stop'), 'first_tries', 'scale_up.provider_stop', true), holdH: num(rec(su.provider_stop, 'scale_up.provider_stop'), 'hold_h', 'scale_up.provider_stop', true), knownGoodH: num(rec(su.provider_stop, 'scale_up.provider_stop'), 'known_good_h', 'scale_up.provider_stop', true) } },
    demand: { warmReserveMax, relayHqLoadPerCpuMax: num(dm, 'relay_hq_load_per_cpu_max', 'demand', true), relayStatusTimeoutMs: Math.max(1, Math.floor(num(dm, 'relay_status_timeout_ms', 'demand', true))),
      waitPerSlotTarget: num(dm, 'wait_per_slot_target', 'demand'), slotsPerWorker: Math.max(1, Math.floor(num(dm, 'slots_per_worker', 'demand', true))), drainTargetMin: num(dm, 'drain_target_min', 'demand', true),
      gateTime: { windowH: num(rec(dm.gate_time, 'demand.gate_time'), 'window_h', 'demand.gate_time', true), fallbackMin: num(rec(dm.gate_time, 'demand.gate_time'), 'fallback_min', 'demand.gate_time', true) }, stages,
      reservationLeadMin: Math.min(num(lw, 'max_fact_age_min', 'launch_when', true), num(dm, 'reservation_lead_min', 'demand', true)),
      reservationGraceMin: Math.min(num(lw, 'max_fact_age_min', 'launch_when', true), num(dm, 'reservation_grace_min', 'demand', true)),
      deskAskMaxAgeMin: num(dm, 'desk_ask_max_age_min', 'demand', true),
      deskCheckKinds: Array.isArray(dm.desk_check_kinds) ? dm.desk_check_kinds.map(String) : [],
      deskWaitsNoMachine: Array.isArray(dm.desk_waits_no_machine) ? dm.desk_waits_no_machine.map(String) : [],
      deskNeedFromQueue: dm.desk_need_from_queue === undefined ? false : bool(dm, 'desk_need_from_queue', 'demand') },
    phases: { hq_on_cloud: phaseOf('hq_on_cloud'), hq_local: phaseOf('hq_local') }, hqLocalCards: cards,
    stepdown: d.stepdown === undefined || d.stepdown === null ? null : (() => {
      const sd = rec(d.stepdown, 'stepdown'); const k = rec(sd.kpi, 'stepdown.kpi'); const dr = rec(sd.drain, 'stepdown.drain');
      if (!Array.isArray(sd.steps) || sd.steps.length === 0) fail('stepdown.steps must be a non-empty list');
      const steps = (sd.steps as unknown[]).map((x, i) => { const r = rec(x, `stepdown.steps[${i}]`); const w = `stepdown.steps[${i}]`;
        return { step: num(r, 'step', w), onDemandWorkersMax: num(r, 'on_demand_workers_max', w), spotFloor: num(r, 'spot_floor', w), spotMax: num(r, 'spot_max', w) }; });
      return { approvedBy: str(sd, 'approved_by', 'stepdown'), steps,
        kpi: { landedRatioMin: num(k, 'landed_ratio_min', 'stepdown.kpi'), waitRiseMax: num(k, 'wait_rise_max', 'stepdown.kpi', true), stages: strList(k.stages, 'stepdown.kpi.stages'), flatH: num(k, 'flat_h', 'stepdown.kpi', true), localLoadPerCpuMax: num(k, 'local_load_per_cpu_max', 'stepdown.kpi', true) },
        drain: { quietChecks: num(dr, 'quiet_checks', 'stepdown.drain', true), maxWaitMin: num(dr, 'max_wait_min', 'stepdown.drain', true) } };
    })(),
    report: { from: str(rp, 'from', 'report'), to: str(rp, 'to', 'report'), everyMin: num(rp, 'every_min', 'report', true), landedBaselineH: num(rp, 'landed_baseline_h', 'report', true) },
    massPreemption: { count: num(mp, 'count', 'mass_preemption', true), hostCount: num(mp, 'host_count', 'mass_preemption', true), windowMin: num(mp, 'window_min', 'mass_preemption', true), holdMin: num(mp, 'hold_min', 'mass_preemption') },
    spot: parseSpotBidPolicy(d),
    price: { historyH: Math.min(2160, Math.max(1, num(pr, 'history_h', 'price', true))), spikeRatio: num(pr, 'spike_ratio', 'price', true), onDemandFallback: bool(pr, 'on_demand_fallback', 'price'), zoneCooloffH: num(pr, 'zone_cooloff_h', 'price', true), poolCooloffH: num(pr, 'pool_cooloff_h', 'price', true),
      poolShut: { count: num(rec(pr.pool_shut, 'price.pool_shut'), 'count', 'price.pool_shut', true), windowH: num(rec(pr.pool_shut, 'price.pool_shut'), 'window_h', 'price.pool_shut', true) } },
    budget: { monthlyKrw, krwPerUsd, horizonH: num(b, 'horizon_h', 'budget'), stageDailyCapUsd: stageDaily,
      burstFile: b.burst_file === undefined ? null : str(b, 'burst_file', 'budget') },
    offers, drillOffer: offerOf(d.drill_offer, 'drill_offer'),
    replaceOffers: (Array.isArray(d.replace_offers) ? d.replace_offers as unknown[] : []).map((o, i) => offerOf(o, `replace_offers[${i}]`)),
    providers: { joinKeySecret, tailnetTag, sshKey: str(pv, 'ssh_key', 'providers'), aptPackages: pv.apt_packages === undefined ? [] : strList(pv.apt_packages, 'providers.apt_packages'), repoSubdir: str(pv, 'repo_subdir', 'providers'), joinBucket: str(pv, 'join_bucket', 'providers'), joinRegion: str(pv, 'join_region', 'providers'),
      source: { fullEveryH: num(rec(pv.source, 'providers.source'), 'full_every_h', 'providers.source'), keepDays: num(rec(pv.source, 'providers.source'), 'keep_days', 'providers.source'), urlS: num(rec(pv.source, 'providers.source'), 'url_s', 'providers.source') }, aws: { node, keyName: str(aws, 'key_name', 'providers.aws'), securityGroup: str(aws, 'security_group', 'providers.aws'), user: str(aws, 'user', 'providers.aws'), diskGb: num(aws, 'disk_gb', 'providers.aws', true) },
      gcp: { project: str(gcp, 'project', 'providers.gcp'), impersonate: str(gcp, 'impersonate', 'providers.gcp'), user: str(gcp, 'user', 'providers.gcp'), diskGb: num(gcp, 'disk_gb', 'providers.gcp', true),
        regionDiskGb: Object.fromEntries(Object.entries((gcp.regions ?? {}) as Rec).map(([r, v]) => [r, num(rec(v, `providers.gcp.regions.${r}`), 'disk_gb', `providers.gcp.regions.${r}`, true)])),
        spotAccount: gcp.spot_account === 'default' ? 'default' : (gcp.spot_account ?? 'none') === 'none' ? 'none' : fail('providers.gcp.spot_account must be none or default') } },
    meshPeerRoles: [...mesh.world_roles],
    onboard: { concurrency: Math.min(64, Math.max(1, Math.floor(num(ob, 'concurrency', 'onboard', true)))), takesNewMin: num(ob, 'takes_new_min', 'onboard', true), ledgerWaitMin: num(ob, 'ledger_wait_min', 'onboard', true),
      eventRows: Math.min(100_000, Math.max(100, Math.floor(num(ob, 'event_rows', 'onboard', true)))),
      stepTimeoutS: Object.fromEntries(['detect', 'sanitize', 'catchup', 'auth'].map(step => [step,
        Math.min(1800, Math.max(1, num(rec(ob.step_timeout_s, 'onboard.step_timeout_s'), step, 'onboard.step_timeout_s', true)))])),
      relayRetryMin: Math.min(num(lw, 'max_fact_age_min', 'launch_when', true), Math.max(1, num(ob, 'relay_retry_min', 'onboard'))),
      gateRamHeadroomGb: num(ob, 'gate_ram_headroom_gb', 'onboard'), registerTries: num(ob, 'register_tries', 'onboard', true), smokeTests: strList(ob.smoke_tests, 'onboard.smoke_tests'), taskBudgetS: taskBudgetOf(rec(ob.task_budget_s, 'onboard.task_budget_s')), registerRoles: strList(ob.register_roles, 'onboard.register_roles'),
      relayReviewRole: ob.relay_review_role === undefined ? null : str(ob, 'relay_review_role', 'onboard'),
      registerTags: ob.register_tags === undefined ? [] : strList(ob.register_tags, 'onboard.register_tags'),
      billingTag: ob.billing_tag === undefined ? false : bool(ob, 'billing_tag', 'onboard'),
      packRetryMin: num(ob, 'pack_retry_min', 'onboard'), packLateH: num(ob, 'pack_late_h', 'onboard'), againS: num(ob, 'again_s', 'onboard'), workS: num(ob, 'work_s', 'onboard'),
      catchupSourceDir: ob.catchup_source_dir === undefined ? null : str(ob, 'catchup_source_dir', 'onboard'),
      gitIdentity: (() => {
        const g = ob.git_identity as { name?: unknown; email?: unknown } | undefined;
        if (g === undefined) return null;
        const ok = (v: unknown, re: RegExp): v is string => typeof v === 'string' && re.test(v);
        if (!ok(g.name, /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/u) || !ok(g.email, /^[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+$/u)) throw new Error('spot policy: onboard.git_identity needs a plain name and email');
        return { name: g.name, email: g.email };
      })(),
      hand: ob.hand === undefined ? null : ((h) => ({ role: str(h, 'role', 'onboard.hand'), proofDir: str(h, 'proof_dir', 'onboard.hand'), secretLeases: Array.isArray(h.secret_leases) && !h.secret_leases.length ? [] : strList(h.secret_leases, 'onboard.hand.secret_leases'),
        relayLeases: h.relay_leases === undefined ? [] : strList(h.relay_leases, 'onboard.hand.relay_leases') }))(rec(ob.hand, 'onboard.hand')) },
    drillTasks: Array.isArray(d.drill_tasks) && d.drill_tasks.length ? (d.drill_tasks as unknown[]).map((t, i) => strList(t, `drill_tasks[${i}]`)) : fail('drill_tasks must be a non-empty list of test lists'),
    goingAway: { dir: str(ga, 'dir', 'going_away'), keepAfterGoneMin: num(ga, 'keep_after_gone_min', 'going_away'), goneGraceS: num(ga, 'gone_grace_s', 'going_away') },
    decide: { jevSite: str(de, 'jev_site', 'decide'), ruleFallback: bool(de, 'rule_fallback', 'decide') },
    incident: { owner: str(inc, 'owner', 'incident'), coordinator: str(inc, 'coordinator', 'incident'), severity: str(inc, 'severity', 'incident') },
  };
}
/** The worker checkout a golden image carries: `~/<HQ root segment (registry default)>/<providers.repo_subdir>`. */
export function workerRepoDir(pol: SpotPolicy): string { return `~/${DEFAULT_SEAT_STATE_SEGMENTS[0]}/${pol.providers.repoSubdir}`; }
export function loadSpotPolicy(path = spotPolicyPath(), stateRoot?: string, now?: number | Date): SpotPolicy {
  return parseSpotPolicy(readFileSync(path, 'utf8'), path, { stateRoot, now });
}

/** The actuator's offer JSON (camelCase · provider plumbing folded in). */
/** The real-task clock (policy onboard.task_budget_s): the actuator's per-phase timeouts and the caller's wait come from one row. */
export interface TaskBudgetS { fetch: number; install: number; test: number; margin: number }
function taskBudgetOf(b: Rec): TaskBudgetS {
  return { fetch: num(b, 'fetch', 'onboard.task_budget_s', true), install: num(b, 'install', 'onboard.task_budget_s', true),
    test: num(b, 'test', 'onboard.task_budget_s', true), margin: num(b, 'margin', 'onboard.task_budget_s', true) };
}
/** Pure: how long the guardian waits for one smoke/task run — every phase the actuator may spend ⊕ the margin. */
export function taskTimeoutMs(pol: Pick<SpotPolicy, 'onboard'>): number {
  const b = pol.onboard.taskBudgetS;
  return (b.fetch + b.install + b.test + b.margin) * 1000;
}
// 출처: spot-actuator.sh waits — launch ≤ 150 s source + 105 s join key + 130 s API + 300 s running · join ≤ 5 min ssh + tailnet · terminate ≤ 60 s
const SPOT_STEP_TIMEOUT_MS: Readonly<Record<string, number>> = { quota: 120_000, source: 600_000, price: 60_000, launch: 780_000, join: 900_000, notice: 20_000, cloud: 60_000, terminate: 450_000, simulate: 30_000, list: 60_000 };
/** How long the guardian waits for one actuator step — smoke/task from the policy budget, the rest from the actuator's own waits. */
export function spotStepTimeoutMs(step: string, pol: Pick<SpotPolicy, 'onboard'>): number {
  const budget = pol.onboard.stepTimeoutS[step === 'version' ? 'catchup' : step];
  return step === 'smoke' || step === 'task' ? taskTimeoutMs(pol) : budget !== undefined ? budget * 1000 : SPOT_STEP_TIMEOUT_MS[step] ?? 120_000;
}
/** The smoke/task actuator argument: repo ⊕ tests ⊕ the phase budgets the script must obey. */
export function taskArg(pol: SpotPolicy, tests: readonly string[]): Record<string, unknown> {
  const b = pol.onboard.taskBudgetS;
  return { repoDir: workerRepoDir(pol), tests: [...tests], budget: { fetchS: b.fetch, installS: b.install, testS: b.test } };
}
function spotBid(o: SpotOffer, pol: SpotPolicy, rates: Record<string, number | null>): number | undefined {
  if (o.provider !== 'aws' || o.market !== 'spot' || pol.spot.maxPrice === 'on_demand') return undefined;
  // Round down to a thousandth of a dollar. An unknown rate fails admission under a ratio.
  return Math.floor((rates[o.type] ?? 0) * pol.spot.maxPrice * 1000) / 1000;
}

/** SPOT-AGY-RELAY: the one HQ address and port a spot's firewall lets through · nothing while spots get no key or no relay serves. */
function hqRelayAddress(): { hqRelay?: string } {
  if (!liveRelayPolicy().policy.spotKey) return {};
  const { liveRelayPinFacts } = require('../llm/brain-relay/serve-facts.js') as typeof import('../llm/brain-relay/serve-facts.js');
  const { url } = liveRelayPinFacts();
  return url ? { hqRelay: new URL(url).host } : {};
}

/** SPOT-DIRECT-TO-HQ: HQ's one public address as the tailnet sees it · null when there is none or more than one, so nothing is changed on a guess. */
export function publicAddress(addrs: readonly string[]): string | null {
  const own = /^(0|10|127|169\.254|172\.(1[6-9]|2\d|3[01])|192\.168|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])|198\.1[89]|22[4-9]|2[3-5]\d)\./u;
  const all = [...new Set(addrs.map(a => a.replace(/:\d+$/u, '')).filter(a => isIPv4(a) && !own.test(a)))];
  return all.length === 1 ? all[0]! : null;
}

/** HQ's own public address as its tailnet client reads it now. */
function readHqAddress(): string | null {
  const said = spawnSync('tailscale', ['status', '--self', '--peers=false', '--json'], { encoding: 'utf8', timeout: 10_000 }); // not-policy: one local read
  try { return publicAddress((JSON.parse(said.stdout) as { Self?: { Addrs?: string[] } }).Self?.Addrs ?? []); } catch { return null; }
}

// Ubuntu 24.04 (noble) package versions, shared by launch and catch-up. Missing pins fail before launch.
const SPOT_APT_PINS: Readonly<Record<string, string>> = {
  ripgrep: '14.1.0-1', zsh: '5.9-6ubuntu2', bubblewrap: '0.9.0-1ubuntu0.3',
  libatomic1: '14.2.0-4ubuntu2~24.04.2', 'xz-utils': '5.6.1+really5.4.5-1ubuntu0.4',
  'build-essential': '12.10ubuntu1', python3: '3.12.3-0ubuntu2.1', git: '1:2.43.0-1ubuntu7.5',
  curl: '8.5.0-2ubuntu10.17', 'openssh-client': '1:9.6p1-3ubuntu13.20', gh: '2.45.0-1ubuntu0.3',
};
export function spotAptPackages(names: readonly string[]): string[] {
  return names.map(name => {
    const version = Object.hasOwn(SPOT_APT_PINS, name) ? SPOT_APT_PINS[name] : undefined;
    if (!version || !/^[0-9][a-zA-Z0-9.+:~\-]*$/.test(version)) throw new Error(`missing exact spot apt pin: ${name}`);
    return `${name}=${version}`;
  });
}

export function offerArg(o: SpotOffer, pol: SpotPolicy, maxPriceUsd?: number): Record<string, unknown> {
  const azure = loadVmPolicy().providers.azure;
  const p = o.provider === 'aws' ? pol.providers.aws : o.provider === 'azure' && azure?.adapter === 'azure-cli' ? azure.admin : pol.providers.gcp;
  const golden = (require('../kit/remote-hand/cloud-vm-ready.js') as typeof import('../kit/remote-hand/cloud-vm-ready.js')).loadCloudVmHandReadyPolicy().goldenImagePackages;
  const relay = (require('../kit/compute-grant/policy.js') as typeof import('../kit/compute-grant/policy.js')).loadGrantPolicy().redeem.defaultRelay;
  return { ...o, ...(o.provider === 'azure' ? { azure } : {}), egress: pol.gateway?.egress, relay, ...(o.provider === 'aws' ? { keyName: pol.providers.aws.keyName, securityGroup: pol.providers.aws.securityGroup, rootGb: o.diskGb ?? pol.providers.aws.diskGb }
    : { project: pol.providers.gcp.project, impersonate: pol.providers.gcp.impersonate, spotAccount: pol.providers.gcp.spotAccount, diskGb: o.diskGb ?? pol.providers.gcp.regionDiskGb[o.region] ?? pol.providers.gcp.diskGb }),
    node: pol.providers.aws.node, user: p.user, sshKey: pol.providers.sshKey,
    // The firewall closes the package mirrors after boot, so the boot installs everything the worker setup would install later
    // (12-22: the first spot that joined failed its setup on `gh`).
    aptPackages: spotAptPackages([...new Set([...pol.providers.aptPackages, ...pol.providers.aws.node.apt, ...golden])]),
    joinKeySecret: pol.providers.joinKeySecret, tailnetTag: pol.providers.tailnetTag,
    joinBucket: pol.providers.joinBucket, joinRegion: pol.providers.joinRegion, source: pol.providers.source, repoDir: workerRepoDir(pol), ...(maxPriceUsd !== undefined ? { maxPriceUsd: String(maxPriceUsd) } : {}) };
}

// ── the fleet ledger ────────────────────────────────────────────────────────────────────────────────────────────────
export type SpotState = 'launching' | 'joining' | 'onboarding' | 'ready' | 'draining' | 'gone' | 'failed' | 'retired';
export const LIVE_SPOT: readonly SpotState[] = ['launching', 'joining', 'onboarding', 'ready', 'draining'];
export interface SpotWorker {
  endOrder?: SpotEndOrder;
  deskRequestIds?: string[];
  transport?: Transport;
  /** a pull-road spot that took the whole history up to `hqSha` at boot: its jobs bring only what is newer */
  holdsSource?: true;
  lastHeartbeat?: number;
  tailnetDeletePending?: boolean;
  bridge?: Bridge;
  /** false = another door joins and prepares this machine itself; every other new one is guardian-spot-prepare's. */
  handed?: boolean;
  fixed?: boolean;
  stage?: string; burstDraining?: true; parkJobs?: string[]; supplyExpiresAt?: string; deleteAsked?: true;
  host: string; offerId: string; provider: SpotOffer['provider']; market: SpotOffer['market']; region: string; zone: string; type: string;
  instanceId: string | null; publicIp: string | null; tailnetIp: string | null; hourlyUsd: number;
  /** HQ's address its firewall admits over UDP now · absent or empty = none · `asking` = sent and not answered, so it may admit one · `old` =
   *  its firewall program knows no such rule. */
  hqDirect?: string;
  /** the version HQ had at the launch: the worker's source and pack are of that time */
  hqSha?: string;
  state: SpotState; launchedAt: string; stateAt: string; why?: string; failureAt?: string;
  /** The failure's own reason: `why` may be written over later. */
  failureWhy?: string;
  /** The cloud refused to end it then. */
  retireFailedAt?: string;
  /** What prepared it: the machine image, and the preparation code of the installed build. */
  imageFamily?: string; prepId?: string; quota?: { pool: string; units: number; also?: Array<{ pool: string; units: number }> };
  /** Last ready interval, retained after preemption/retirement for outstanding desk needs. */
  readyAt?: string; leftReadyAt?: string;
  /** First successful onboarding completion; never reset by later ready windows. */
  onboardedAt?: string;
  terminationCode?: string; lostWorkHours?: number;
  notice?: GoingAwayFact; endedAt?: string; costUsd?: number;
  /** first window this ready worker was seen idle (no load · no lease) — cleared when busy */
  idleSince?: string;
  /** Consecutive observations without leases, conductor batches or desk jobs. */
  zeroWorkSince?: string;
  /** First sample that saw work since this worker turned ready · the tick that named why there was none yet. */
  firstWorkAt?: string; firstWorkLateAt?: string; firstWorkRepairAt?: string;
  /** Expansion clock, independent of the load-based retirement clock. */
  lastBusyAt?: string;
  lastDeskObservationAt?: string;
  deskUnmeasured?: true;
  /** Consecutive running observations during one explicit off declaration. */
  quarantineRunning?: { offAt: string; since: string; seenAt: string };
  /** An initiated retirement owns cleanup, even if the cloud instance has disappeared. */
  quarantineRetiring?: true;
  /** When it began to leave because it was not ready, while work waited. */
  replacedAt?: string;
  /** the world-registry roles written at onboarding (SPOT-IMPLEMENT-ROLE: hand only after the image's capsule proof) ⊕ cpus seen */
  handHeld?: string | null;
  /** Why this machine serves checks only · no code writes it now; a machine from the time of the lending pool keeps it to its end */
  checksOnly?: string;
  relayRetryAt?: string;
  roles?: string[]; ncpu?: number; ramGiB?: number;
  /** how often its preparation ended with «later» */ prepareLaters?: number;
}
export type SpotEndOrderState = 'ordered' | 'saving' | 'held' | 'ended' | 'cancelled';
/** The order ledger carries only the name and measured size of work that stayed behind; checkpoint bodies never enter it. */
export interface SpotEndLeftBehind { folder?: string; commit?: string; file?: string; size?: number }
export interface SpotEndOrder {
  at: string; by: string; reason: string; now: boolean; state: SpotEndOrderState;
  downTo?: number; lastAttemptAt?: string; cloudAskedAt?: string; hold?: string; leftBehind?: SpotEndLeftBehind[]; endedAt?: string;
}
export type ReclaimTimeSource = 'cloud' | 'notice' | 'seen';
export interface ResolvedReclaimTime { t: string; seenAt: string; source: ReclaimTimeSource }
export interface SpotPreemption { host: string; at?: string; t?: string; seenAt?: string; source: string; timeSource?: ReclaimTimeSource }
export interface SpotFleet { workers: SpotWorker[]; preemptions: SpotPreemption[]; lastLaunchAt: string | null; massHoldUntil?: string | null }
export const emptyFleet = (): SpotFleet => ({ workers: [], preemptions: [], lastLaunchAt: null, massHoldUntil: null });
const supplyExpired = (w: SpotWorker, now: Date) => !!w.supplyExpiresAt && Date.parse(w.supplyExpiresAt) <= +now;
const supplyRetirable = (w: SpotWorker, now: Date) => !!w.supplyExpiresAt && (w.state === 'failed' || supplyExpired(w, now) && !!w.parkJobs);
const FIXED_STAYS = 'Fixed machine: deleting it needs a yes';
/** May this row be ended? A spot may, and one whose launch answer was lost, which nobody ever used. Any other fixed one only on the value a person sets. */
const mayEnd = (w: SpotWorker, stateRoot?: string) => disposable(w) || launchLost(w) || !!w.tailnetDeletePending || opsNumber('machine-lifecycle.yaml#replace_deletes', stateRoot) === 1;
/** One question per machine. A question that could not be sent is asked again on the next pass. */
function askToDelete(d: SpotDeps, w: SpotWorker, why = 'is no longer needed'): void {
  if (w.deleteAsked || !d.askOp) return;
  try {
    d.askOp('machine:' + w.host, `delete: ${w.host} (${w.type}) ${why} — deleting it needs a yes`);
    w.deleteAsked = true;
  } catch (error) { event(d, { kind: 'ask-failed', host: w.host, why: String(error).slice(0, 200) }); }
}
// A machine the cloud ended, with only its tailnet name left, is no worker (12-23: three of them stopped every launch).
const live = (w: SpotWorker): boolean => LIVE_SPOT.includes(w.state) && !w.tailnetDeletePending;

/** The «going away» world fact — shape agreed with UNIFIED-FLEET-POOL (src/worker/fleet-pool-live.ts readGoingAwayFacts). */
export interface GoingAwayFact {
  schema: 1; host: string; reason: 'spot-preempt' | 'maintenance' | 'budget' | 'manual'; source: string;
  noticeAt: string; goneBy: string; provider: string; writer: 'guardian.spot-watch';
}
const minutesBetween = (a: Date, b: Date): number => (a.getTime() - b.getTime()) / 60_000;
const parseTs = (s: string | null | undefined): Date | null => { if (!s) return null; const d = new Date(s); return Number.isNaN(d.getTime()) ? null : d; };
/** Policy-derived hold/cooloff calculations always read the actual reclaim time `t` (legacy `at` only when `t` is absent), never `seenAt`. */
export const preemptionTime = (p: Pick<SpotPreemption, 't' | 'at'>): Date | null => parseTs(p.t ?? p.at);
const CLOUD_TIME_KEYS = ['reclaimedAt', 'transitionTime', 'transitionAt', 'transitionedAt', 'stateTransitionAt', 'lastStopTimestamp', 'terminatedAt', 'stoppedAt', 'goneAt', 'noticeAt'] as const;
/** Extract actual reclaim/transition time from a cloud describe payload, falling back to `seenAt` with `source='seen'` when absent. */
export function resolveCloudReclaimTime(cloud: Record<string, unknown>, seenAt: Date): ResolvedReclaimTime {
  const seenIso = seenAt.toISOString();
  for (const key of CLOUD_TIME_KEYS) {
    const v = cloud[key];
    const ts = typeof v === 'string' ? parseTs(v) : null;
    if (ts) return { t: ts.toISOString(), seenAt: seenIso, source: 'cloud' };
  }
  for (const key of ['reason', 'stateReason'] as const) {
    const raw = typeof cloud[key] === 'string' ? cloud[key] : '';
    const m = raw.match(/\((\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:\s*GMT|Z|[+-]\d{2}:?\d{2})?)\)/u);
    const ts = m ? parseTs(m[1]) : null;
    if (ts) return { t: ts.toISOString(), seenAt: seenIso, source: 'cloud' };
  }
  return { t: seenIso, seenAt: seenIso, source: 'seen' };
}

/** The notice file a worker's watcher wrote (or a sim/cloud notice) → the world fact · null = no notice / unreadable. */
export function noticeToFact(stdout: string, w: Pick<SpotWorker, 'host' | 'provider'>): GoingAwayFact | null {
  const line = stdout.trim().split('\n').filter(Boolean).at(-1);
  if (!line) return null;
  try {
    const n = JSON.parse(line) as Partial<GoingAwayFact> & { notice?: null };
    if (n.schema !== 1 || n.host !== w.host || !parseTs(n.noticeAt) || !parseTs(n.goneBy)) return null;
    const reason = n.reason === 'maintenance' ? 'maintenance' : 'spot-preempt';
    return { schema: 1, host: w.host, reason, source: String(n.source ?? 'watcher'), noticeAt: n.noticeAt!, goneBy: n.goneBy!, provider: w.provider, writer: 'guardian.spot-watch' };
  } catch { return null; }
}

/** One atomic write per host (tmp ⊕ rename) — the pool never reads a torn file. */
export function writeGoingAway(dir: string, fact: GoingAwayFact): string {
  mkdirSync(dir, { recursive: true });
  const p = join(dir, `${fact.host}.json`); const t = `${p}.${process.pid}.tmp`;
  writeFileSync(t, `${JSON.stringify(fact)}\n`); renameSync(t, p); return p;
}
/** Facts past goneBy + keep are removed (the host is gone; the pool already judges it by census). Returns removed hosts. */
export function pruneGoingAway(dir: string, keepAfterGoneMin: number, now: Date): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const f of readdirSync(dir).filter(x => x.endsWith('.json'))) {
    try {
      const g = parseTs((JSON.parse(readFileSync(join(dir, f), 'utf8')) as GoingAwayFact).goneBy);
      if (g && minutesBetween(now, g) > keepAfterGoneMin) { rmSync(join(dir, f), { force: true }); out.push(f.replace(/\.json$/, '')); }
    } catch { /* unreadable → the pool counts it; left for a person */ }
  }
  return out;
}

// ── guard ───────────────────────────────────────────────────────────────────────────────────────────────────────────
export interface SpotFacts {
  warmReserve?: { placedLastHour: number; firstGoalMin: number; workers: number; lastPlacement: string; bytesRead?: number; skippedRows?: number };
  refusalIds?: string[];
  refusalPurposes?: Record<string, string>;
  refusedDemand?: string[];
  warm?: WarmState;
  capabilityDemand?: ReturnType<typeof publishCapabilityDemand>;
  batchCompletedAt?: Record<string, string>;
  failedJoinAt?: Record<string, string>;
  provenImages?: string[];
  at: string;
  /** vm-autoscale candidates.json: pressure and the on-demand start candidates of this window · null = missing/stale */
  autoscale: { at: string; pressureOn: boolean; sustained: boolean; why: string; onDemandStartAllowed: boolean } | null;
  monthSpendUsd: number;
  fixedHourlyUsd?: number;
  fixedMonthUsd?: number;
  /** servers without a price, and what each is counted at per hour */
  fixedCostBreaches?: string[];
  fixedGuessUsd?: number | null;
  /** load per core of each ready spot worker (ssh signal) · null = unreadable */
  load: Record<string, number | null>;
  leases: Lease[];
  /** demand → workers wanted (stage-slots) · null = no stage-slots file */
  demand?: SpotDemand | null;
  /** $/h of the on-demand VMs running now (vm-roster snapshot) · null = unknown → no launch on a guessed pace */
  runRateUsd?: number | null;
  /** hours left in the KST month */
  hoursLeft?: number;
  /** spot spend this month so far (ended rows' cost ⊕ live rows' hours × $/h) */
  spotMonthUsd?: number;
  /** hq_on_cloud = the registry's HQ host is a paid cloud VM · hq_local = it is a local machine · null = unknown (→ hq_on_cloud) */
  phase?: SpotPhase | null;
  /** the step-down step in force (stepdown.json) · null = no plan running */
  step?: StepdownStep | null;
  /** SPOT-LIFE-RETIRE-BUSY: the world registry's active hosts — a ready spot absent from it is a zombie · null/absent = unread (no zombie call) */
  worldHosts?: string[] | null;
  /** SPOT-READINESS-REPLACE: spot hosts whose readiness lifecycle says «replace» (not-ready past replace_after_min · reclaim health) →
   *  why · null/absent = unread (no readiness retire) */
  readinessReplace?: Record<string, string> | null;
  /** SPOT-ZOMBIE-BUSY: fleet-conductor batches in state placed per host · null/absent = unread (a zombie is then judged by load only) */
  placed?: Record<string, number> | null;
  /** SPOT-IDLE-NO-PLACEMENT: gate-desk jobs running per host · null/absent = unread (retirement can still use load) */
  desk?: Record<string, number> | null;
  deskCompletedAt?: Record<string, string>;
  deskQueued?: number;
  /** Waiting checks a spot can take (policy demand.desk_check_kinds) · absent = unread */
  deskChecksQueued?: number;
  /** Those of them that the desk did not leave waiting for a cause no machine cures (policy demand.desk_waits_no_machine) · absent = unread */
  deskChecksForRoom?: number;
  /** Goals each server would still take now (the placing door's answer) · a server without a known answer is absent · null/absent = unread */
  seats?: Record<string, number> | null;
  /** Ready spots whose hand-work marks could not be read this tick · each is held as working */
  handUnread?: string[];
}
export interface SpotCandidate { action: 'launch' | 'retire'; host: string | null; allowed: boolean; deny?: string; why: string; quarantine?: true; lost?: true; idle?: true; ttl?: { instanceId: string; observedAt: string; cause: string } }

const liveSpendUsd = (fleet: SpotFleet, h: number): number => fleet.workers.filter(live).reduce((a, w) => a + w.hourlyUsd * h, 0);
export const budgetUsd = (pol: SpotPolicy): number => pol.budget.monthlyKrw / pol.budget.krwPerUsd;
const liveHourly = (fleet: SpotFleet): number => fleet.workers.filter(live).reduce((a, w) => a + w.hourlyUsd, 0);
/** Cost accrued since the start of the current KST day, including terminated leases. */
/** Hours left in the KST day of `now` — the stage daily cap projects the live run rate to the day's end, not a further 24 h on top
 *  of what the day already spent (12-09: $8.8 spent ⊕ 2 live × 24 h = $15 > $12 refused every spot offer while the desk starved). */
export function kstDayHoursLeft(now: Date): number {
  const end = Math.floor((now.getTime() + 9 * 3_600_000) / 86_400_000) * 86_400_000 + 86_400_000 - 9 * 3_600_000;
  return Math.max(0, (end - now.getTime()) / 3_600_000);
}
export function spotDaySpendUsd(fleet: SpotFleet, now: Date): number {
  const dayStart = Math.floor((now.getTime() + 9 * 3_600_000) / 86_400_000) * 86_400_000 - 9 * 3_600_000;
  return fleet.workers.reduce((sum, worker) => {
    const start = Date.parse(worker.launchedAt);
    const end = worker.endedAt ? Date.parse(worker.endedAt) : now.getTime();
    if (!Number.isFinite(start) || !Number.isFinite(end) || !Number.isFinite(worker.hourlyUsd)) return sum;
    return sum + Math.max(0, Math.min(end, now.getTime()) - Math.max(start, dayStart)) / 3_600_000 * worker.hourlyUsd;
  }, 0);
}

/** The day's spend plus what runs to the day's end, against the daily cap. An explicit request lives only its own hours. */
function stageDailyDeny(fleet: SpotFleet, pol: SpotPolicy, now: Date, hourlyUsd: number, hours = Infinity): string | null {
  const left = kstDayHoursLeft(now);
  return spotDaySpendUsd(fleet, now) + liveHourly(fleet) * left + hourlyUsd * Math.min(hours, left) > pol.budget.stageDailyCapUsd
    ? `stage daily budget cap $${pol.budget.stageDailyCapUsd}` : null;
}

export type StageSlots = { at?: string; stages?: Record<string, { lane?: { roomAll: number }; cap?: number; requestedCap?: number; localRoom?: number; fleetRoom?: number; localUnknown?: true; queueDepth?: number; room?: number; waitP50Min?: number | null; signalAgeMin?: number; blocked?: string | null; kpi?: { waitPerSlot?: number | null } }> } | null;
/** Free relay sessions at HQ. `directSlots` = slots on targets that actually receive a direct login or lease, so only those need no relay. */
export type RelayRoom = { slots: number; reason?: string; directSlots?: number; health?: Record<string, number | null>; hqOverloaded?: boolean };
/** Load is an observation; granted relay sessions bound the machines to buy. Placement has its own load guard. */
export function relayRoomOf(i: { loadPerCpu: number; loadMax: number; directSlots?: number; relay: { slots: number; reason?: string } }): RelayRoom {
  const directSlots = Number.isSafeInteger(i.directSlots) ? Math.max(0, i.directSlots!) : 0;
  return { ...i.relay, hqOverloaded: i.loadPerCpu >= i.loadMax, ...(directSlots ? { directSlots } : {}) };
}
interface ForecastRow { stage: string; forecast: number; servable: number; workers: number; reason?: string; hqOverloaded?: boolean }
export interface SpotDemand { measuredStages?: string[]; waiting?: number; reservedWorkers?: number; snapshotUnreadable?: boolean; localRoomReported?: true; fleetWant?: number; plan?: ForecastRow[]; repairs?: number; repairWorkers?: number; extra: number; why: string; stageLocal?: true; hold?: true; tscDemand?: true; minMemGb?: number; desk?: DeskAsk }
type StandingAsk = { requestIds: string[]; slots: number; held: number; at: string };

/** The conductor's successful placements, deduplicated by goal, and the measured median launch-to-first-work. */
export function observeWarmReserve(dir: string | undefined, fleet: SpotFleet, pol: SpotPolicy, now: Date, freeSeats: number): SpotFacts['warmReserve'] {
  if (!dir || !Number.isFinite(freeSeats) || freeSeats <= 0) return undefined;
  const path = join(dir, 'events.jsonl');
  const recentWorkers = fleet.workers.filter(w => w.market === 'spot' && Number.isFinite(Date.parse(w.launchedAt)))
    .sort((a, b) => Date.parse(b.launchedAt) - Date.parse(a.launchedAt)).slice(0, 20);
  const cutoff = Math.min(+now - 3_600_000, ...recentWorkers.map(w => Date.parse(w.launchedAt)));
  const goals = new Set<string>(); let latest = 0, skippedRows = 0, validRows = 0, bytesRead = 0;
  const placedAt = new Map<string, number[]>();
  let stop = false;
  const consume = (line: string) => {
    if (!line) return;
    try {
      const row = JSON.parse(line) as { kind?: string; ts?: string; host?: string; goals?: unknown; recovered?: boolean };
      if (!row || typeof row !== 'object') { skippedRows++; return; }
      const at = Date.parse(row.ts ?? '');
      if (!Number.isFinite(at)) { skippedRows++; return; }
      validRows++;
      if (at < cutoff) stop = true;
      if (row.kind !== 'placed' || at > +now || !Array.isArray(row.goals)) return;
      if (row.host && row.goals.length) placedAt.set(row.host, [...placedAt.get(row.host) ?? [], at]);
      if (!row.recovered && at > +now - 3_600_000) {
        for (const id of row.goals) if (typeof id === 'string' && id) goals.add(id);
        latest = Math.max(latest, at);
      }
    } catch { skippedRows++; }
  };
  let fd: number | undefined;
  try {
    fd = openSync(path, 'r');
    let pos = fstatSync(fd).size, carry = Buffer.alloc(0);
    const cap = 64 * 1024 * 1024, block = 64 * 1024;
    while (pos > 0 && bytesRead < cap && !stop) {
      const size = Math.min(block, pos, cap - bytesRead), chunk = Buffer.alloc(size);
      if (readSync(fd, chunk, 0, size, pos - size) !== size) throw new Error('short event read');
      pos -= size; bytesRead += size;
      const data = Buffer.concat([chunk, carry]);
      let end = data.length;
      for (let i = data.length - 1; i >= 0; i--) {
        if (data[i] !== 10) continue;
        consume(data.subarray(i + 1, end).toString('utf8')); end = i;
      }
      carry = data.subarray(0, end);
      if (pos === 0 && carry.length) consume(carry.toString('utf8'));
    }
  } catch { return undefined; } finally { if (fd !== undefined) closeSync(fd); }
  if (!validRows) return undefined;
  const samples = recentWorkers.flatMap(w => {
    const start = Date.parse(w.launchedAt);
    const end = (placedAt.get(w.host) ?? []).filter(at => at >= start).sort((a, b) => a - b)[0];
    return w.market === 'spot' && Number.isFinite(start) && end !== undefined ? [(end - start) / 60_000] : [];
  }).sort((a, b) => a - b);
  const middle = Math.floor(samples.length / 2);
  const firstGoalMin = samples.length ? samples.length % 2 ? samples[middle]! : (samples[middle - 1]! + samples[middle]!) / 2 : 15;
  const workers = Math.min(pol.demand.warmReserveMax ?? 4, Math.ceil(goals.size / 60 * firstGoalMin / pol.demand.slotsPerWorker));
  return { placedLastHour: goals.size, firstGoalMin, workers, lastPlacement: new Date(latest || +now).toISOString(), bytesRead, skippedRows };
}
type DeskAsk = { standing?: StandingAsk; workers: number; why: string; tscDemand?: true; sustained?: true;
  /** SPOT-WANT-FROM-QUEUE-DEPTH r1: the oldest queue-depth ask counted — its need already subtracted the room/running of then; spots
   *  that turned ready after it are NOT added on top (else every new ready spot lifts the target again for the ask's 45 min) */
  needAskedAt?: string };
/**
 * GUARDIAN-SCALE-ON-DESK-REQUEST (12-09 P0 · the gate desk asked «scale-up test-run +4» every 20–30 min for 14 h, the lease pool
 * answered «빈 후보 호스트 없음» and spot demand stayed 0 — the desk's ask never reached the spot fleet): the desk's latest scale-up
 * request per lane that the lease pool did not fill (refused · expired · partial · still unanswered) and is younger than
 * demand.desk_ask_max_age_min becomes spot demand — ⌈unfilled slots ÷ slots_per_worker⌉ workers on top of the READY spots (a launch
 * in flight already counts toward it). Every guard (max_workers · budget pace · stage daily cap · quota · idle rule) still decides.
 * 세 얼굴: 관측 = {stateRoot}/gate-desk/capacity.jsonl ⊕ facts.json demand.desk / 판단 근거 = the request's reason ⊕ its response /
 * 수복과 인계 = the desk stops asking once its wait is back under target, the ask ages out, idle spots retire after idle_min.
 * GUARDIAN-SCALE-DESK-SUSTAINED (12-15 02:22–10:2x KST: test-run 568 queued · oldest 174 min · the lease pool refused every ask and the
 * RESOURCE-LADDER guard denied every spot launch «local pressure not observed sustained» — it read only the gate hosts' CPU (26%), which
 * never rises for a lane whose jobs those hosts cannot run): a desk scale-up is born only after the lane stayed over its wait target for
 * scale_up_after_min (L0 pressure, sustained by construction); once the lease pool answered it unfilled (refused · expired · partial ·
 * past its TTL unanswered — L1 tried) it is that observed sustained local pressure → `sustained`, the ladder's step to spot.
 */
export function deskAsk(rows: readonly CapRow[], now: Date, pol: SpotPolicy): DeskAsk | null {
  const answers = new Map(rows.filter((r): r is ResponseRow => r.type === 'response').map(r => [r.requestId, r]));
  const latest = new Map<string, RequestRow>();
  for (const r of rows) if (r.type === 'request' && r.kind === 'scale-up') latest.set(r.lane, r);
  // SPOT-DESK-SUSTAINED-HISTORY (12-16 19:x KST: 0 spot · pregate 4 + test-run 12 queued · room 0 — the desk re-asks every ~10 min,
  // the guardian refuses 1–5 min later, and the spot tick kept landing on the NEW ask still waiting for its answer → «not sustained»
  // every time, while the asks before it in the same lane were refused in a row): a lane whose earlier scale-up inside
  // desk_ask_max_age_min the lease pool left unfilled has already tried L1 — the waiting re-ask does not reset that.
  // The lane's LAST settled earlier ask decides (time order): unfilled → L1 tried · filled (approved / partial in full) → reset.
  const settled = new Map<string, { t: number; unfilled: boolean }>();
  for (const r of rows) {
    if (r.type !== 'request' || r.kind !== 'scale-up' || latest.get(r.lane) === r) continue;
    const at = parseTs(r.at);
    if (!at || at > now || minutesBetween(now, at) > pol.demand.deskAskMaxAgeMin) continue;
    const a = answers.get(r.id);
    const ttlOver = (parseTs(r.expiresAt)?.getTime() ?? Infinity) <= now.getTime();
    if (!a && !ttlOver) continue; // still open: not settled either way
    const unfilled = !a || (a.decision !== 'approved' && (a.decision !== 'partial' || a.grantedSlots < r.slots));
    const prior = settled.get(r.lane);
    if (!prior || at.getTime() >= prior.t) settled.set(r.lane, { t: at.getTime(), unfilled });
  }
  const triedL1 = new Set([...settled].filter(([, v]) => v.unfilled).map(([lane]) => lane));
  let slots = 0; const why: string[] = [];
  let standing: StandingAsk | undefined;
  let needAskedAt: string | undefined;
  let tscDemand: true | undefined;
  let sustained: true | undefined;
  for (const [lane, req] of latest) {
    const at = parseTs(req.at);
    if (!at || at > now || minutesBetween(now, at) > pol.demand.deskAskMaxAgeMin) continue;
    const a = answers.get(req.id);
    // SPOT-WANT-FROM-QUEUE-DEPTH (12-17 12:3x live: userns queue 151 · target 15 min · the desk's ask is capped at step_max_slots 4 →
    // ⌈4 ÷ 3⌉ = 2 spots while its own need read 15+): with demand.desk_need_from_queue the ask counts the desk's queue-depth need
    // (reason.needSlots = phase-capped shortfall after free room) — what drains the lane inside its wait target. max_workers · budget
    // pace · stage daily cap · quota still bound it; idle_min still retires what the queue no longer needs.
    const need = pol.demand.deskNeedFromQueue && Number.isFinite(req.reason?.needSlots) ? Math.ceil(req.reason.needSlots) : 0;
    const noCandidate = a?.decision === 'refused' && a.lane === lane && a.requestKind === 'scale-up'
      && (a.noCandidateNeed !== undefined || pol.demand.deskNeedFromQueue && a.why.startsWith('빈 후보 호스트 없음'));
    if (noCandidate) {
      const answered = parseTs(a.at);
      if (!answered || answered < at || answered > now || !(Number.isFinite(req.reason?.needSlots) && req.reason.needSlots > 0)) continue;
      standing ??= { requestIds: [], slots: 0, at: req.at,
        held: Object.values(latestRoom(rows)?.lanes ?? {}).flat().reduce((sum, entry) => sum + entry.slots, 0) };
      standing.requestIds.push(req.id);
      standing.slots += Math.ceil(req.reason.needSlots);
      if (req.at < standing.at) standing.at = req.at;
    }
    const wanted = noCandidate ? Math.ceil(req.reason.needSlots) : Math.max(req.slots, need);
    // approved = the lease pool filled this ask — the desk re-asks with its fresh need if the lane is still short (no residual here)
    const granted = !a ? 0 : a.decision === 'approved' ? wanted : a.decision === 'partial' ? a.grantedSlots : 0;
    const unfilled = Math.max(0, wanted - granted);
    if (unfilled <= 0) continue;
    slots += unfilled;
    if ((noCandidate || wanted > req.slots) && (!needAskedAt || at.getTime() < parseTs(needAskedAt)!.getTime())) needAskedAt = req.at;
    const ttlOver = (parseTs(req.expiresAt)?.getTime() ?? Infinity) <= now.getTime();
    if (a || ttlOver || triedL1.has(lane)) sustained = true;
    if (lane === 'pregate' || lane === 'land') tscDemand = true;
    why.push(`${lane} +${unfilled}${wanted > req.slots ? ` (need ${need} > ask ${req.slots})` : ''} (queue ${req.reason?.queued ?? '?'} · room ${req.reason?.room ?? '?'} · ${a ? `${a.decision}: ${a.why.slice(0, 60)}` : triedL1.has(lane) ? 'unanswered · earlier ask unfilled' : 'unanswered'})`);
  }
  return slots > 0 ? { ...(standing ? { standing } : {}), workers: Math.ceil(slots / pol.demand.slotsPerWorker), why: `desk ask ${why.join(' · ')}`, ...(tscDemand ? { tscDemand } : {}), ...(sustained ? { sustained } : {}), ...(needAskedAt ? { needAskedAt } : {}) } : null;
}
/** The desk's approval, read again in the middle of a round. The desk asks again every ten minutes and a round takes about five, so the same
 *  shortage often comes back under a new id while prices are read; that stopped the whole round with 0 spots (12-23 09:52). A newer ask of the
 *  same lane that still waits for its answer stands on the refusal the round began with (`began` = its request ids), with its own id and need.
 *  A filled one ends the need. */
function standingAgain(rows: readonly CapRow[], now: Date, pol: SpotPolicy, began: readonly string[]): StandingAsk | undefined {
  const last = new Map<string, RequestRow>(), basis = new Map<string, string>();
  for (const r of rows) if (r.type === 'request' && r.kind === 'scale-up') { last.set(r.lane, r); if (began.includes(r.id)) basis.set(r.lane, r.id); }
  const answers = new Map(rows.flatMap(r => r.type === 'response' ? [[r.requestId, r] as const] : []));
  const carried = [...basis].flatMap(([lane, id]) => {
    const ask = last.get(lane)!, refusal = answers.get(id);
    return refusal && !answers.has(ask.id) ? [{ ...refusal, requestId: ask.id, at: ask.at }] : [];
  });
  return deskAsk([...rows, ...carried], now, pol)?.standing;
}
/** The desk ask rides on the stage demand (never replaces it) · a stage hold does not mute a desk that is starving now. */
export function withDeskAsk(demand: SpotDemand | null, ask: DeskAsk | null): SpotDemand | null {
  if (!ask) return demand;
  const base = demand ?? { extra: 0, why: 'no stage waiting on host room' };
  return { ...base, why: `${base.why} · ${ask.why}`, desk: ask, ...(ask.tscDemand ? { tscDemand: true } : {}) };
}
/**
 * Demand → workers wanted, coupled to gate time (대표 12-04 07:02 «타입 검사 게이팅이 줄어들면 더 줄여주세요»): for each «on» stage blocked by
 * host room with wait/slot above target, the queued work beyond target = (wait/slot − target) × cap items, each taking gate_min on a
 * slot; enough workers to drain it within drain_target_min = ⌈excess × gate_min ÷ (slots_per_worker × drain_target_min)⌉. A faster gate
 * (e.g. changed-tsc 25–40 s) shrinks the pool by itself — no fixed count.
 */
export function demandExtra(slots: StageSlots, pol: SpotPolicy, gateMin: number = pol.demand.gateTime.fallbackMin): SpotDemand | null {
  if (!slots?.stages) return null;
  // Terra #44281 r2: a lane host the facts do not know makes the local shortfall unknown — hold (no launch · no retire), never fall
  // back to the global-pressure path that would lease without knowing local room.
  const unknown = pol.demand.stages.filter(({ stage, on }) => on && slots.stages?.[stage]?.localUnknown).map(({ stage }) => stage);
  if (unknown.length) return { extra: 0, why: `local room unknown (${unknown.join(',')}: lane host missing from resource facts) — hold · ledger spot-workers/fleet.json`, stageLocal: true, hold: true };
  const hasLocal = pol.demand.stages.some(({ stage, on }) => on && typeof slots.stages?.[stage]?.localRoom === 'number');
  const local = pol.demand.stages.flatMap(({ stage, on }) => {
    const st = slots.stages?.[stage];
    if (!on || !st || typeof st.localRoom !== 'number' || !Number.isFinite(st.localRoom) || st.localRoom < 0 || typeof st.cap !== 'number' || !Number.isFinite(st.cap) || st.cap < 0) return [];
    if (st.blocked === 'no-signal' || typeof st.signalAgeMin !== 'number' || !Number.isFinite(st.signalAgeMin) || st.signalAgeMin < 0 || st.signalAgeMin > pol.launchWhen.maxFactAgeMin || typeof st.kpi?.waitPerSlot !== 'number' || !Number.isFinite(st.kpi.waitPerSlot) || st.kpi.waitPerSlot < 0) return [];
    // Terra #44281 r1: a held cap with nothing waiting is not demand — only a stage with work in its queue asks for spot.
    if (st.kpi.waitPerSlot <= 0 || (typeof st.queueDepth === 'number' && st.queueDepth <= 0)) return [];
    const cap = typeof st.requestedCap === 'number' && Number.isFinite(st.requestedCap) ? Math.max(st.cap, st.requestedCap) : st.cap;
    return [{ stage, cap, room: st.localRoom, pressure: st.kpi?.waitPerSlot ?? 0, queueDepth: st.queueDepth, waitP50Min: st.waitP50Min, signalAgeMin: st.signalAgeMin }];
  }).sort((a, b) => b.pressure - a.pressure);
  if (local.length) {
    const top = local[0];
    return { extra: Math.max(0, Math.ceil(top.cap - top.room)), why: `${top.stage} cap ${top.cap} · local room ${top.room} · wait/slot ${top.pressure} · queue ${top.queueDepth ?? 'unknown'} · waitP50 ${top.waitP50Min ?? 'unknown'} · signal age ${top.signalAgeMin ?? 'unknown'}m · ledger spot-workers/fleet.json`, stageLocal: true, ...(local.some(x => ['land', 'gate', 'tsc'].includes(x.stage) && x.cap > x.room) ? { tscDemand: true as const } : {}) };
  }
  if (hasLocal) return { extra: 0, why: 'stage signal missing or stale · ledger spot-workers/fleet.json', stageLocal: true };
  let extra = 0; let tscDemand = false; const why: string[] = [];
  for (const { stage, on, blocked } of pol.demand.stages) {
    const st = slots.stages[stage]; const w = st?.kpi?.waitPerSlot;
    if (!st || typeof w !== 'number') continue;
    if (!on) { if (w > pol.demand.waitPerSlotTarget) why.push(`${stage} ${w}/slot (off)`); continue; }
    // a stage counts only when its block is one more hosts relieve (policy demand.stages[].blocked · default host-room)
    if (w <= pol.demand.waitPerSlotTarget || !st.blocked || !blocked.includes(st.blocked)) continue;
    const excess = (w - pol.demand.waitPerSlotTarget) * Math.max(1, st.cap ?? 1);
    const add = Math.ceil((excess * gateMin) / (pol.demand.slotsPerWorker * pol.demand.drainTargetMin));
    extra += add; if (add > 0 && ['land', 'gate', 'tsc'].includes(stage)) tscDemand = true; why.push(`${stage} ${w}/slot × cap ${st.cap ?? 1} · gate ${gateMin}분 → +${add}`);
  }
  return { extra, why: why.join(' · ') || 'no stage waiting on host room', ...(tscDemand ? { tscDemand: true as const } : {}) };
}
/**
 * KPI-TARGET-CAPACITY-AUTOSCALE (대표 12-04 17:25): the hourly capacity controller (src/res-graphs/kpi-capacity.ts) may ask for a worker
 * count while the federation is behind its target and a stage waits for host room. The ask only raises the demand — every guard here
 * (max_workers · budget pace · idle rule · offers' max $/h) still decides. An expired ask is ignored.
 */
export function withCapacityAsk(demand: SpotDemand | null, ask: ReturnType<typeof readSpotAsk>): SpotDemand | null {
  if (!ask || demand?.stageLocal) return demand;
  const base = demand ?? { extra: 0, why: 'no stage waiting on host room' };
  return ask.extra > base.extra ? { ...base, tscDemand: true, extra: ask.extra, ...(ask.minMemGb ? { minMemGb: ask.minMemGb } : {}), why: `${base.why} · capacity ask ${ask.extra} (${ask.why} · until ${ask.until.slice(11, 16)}Z)` } : base;
}
/** Mean minutes of the light pregates that went green inside the window (receipt SUMMARY.json files) · none → null. */
export function gateMinutes(summaries: Array<{ mtimeMs: number; minutes: unknown }>, windowH: number, now: Date): number | null {
  const m = summaries.filter(x => now.getTime() - x.mtimeMs <= windowH * 3_600_000 && typeof x.minutes === 'number' && x.minutes > 0).map(x => x.minutes as number);
  return m.length ? Math.round((m.reduce((a, b) => a + b, 0) / m.length) * 100) / 100 : null;
}
/** The month at today's pace: spent (on-demand samples ⊕ spot) ⊕ (on-demand run rate ⊕ live spot ⊕ add) × hours left · null = run rate unknown. */
export function paceUsd(facts: SpotFacts, fleet: SpotFleet, addHourly = 0): number | null {
  if (facts.runRateUsd === null || facts.runRateUsd === undefined || facts.hoursLeft === undefined) return null;
  return facts.monthSpendUsd + (facts.spotMonthUsd ?? 0) + (facts.runRateUsd + liveHourly(fleet) + addHourly) * facts.hoursLeft;
}
/** The policy as the phase reads it: the floor and spot-first come from the phase (the HQ-move special case vs local HQ). */
export function phasePolicy(pol: SpotPolicy, phase: SpotPhase | null | undefined, step?: StepdownStep | null): SpotPolicy {
  const p = pol.phases[phase ?? 'hq_on_cloud'];
  // the step-down plan rules the HQ-move phase only; once the HQ is home the phase (local first) rules
  const s = phase !== 'hq_local' ? step ?? null : null;
  return { ...pol, fleet: { ...pol.fleet, minWorkers: s ? s.spotFloor : p.minWorkers, maxWorkers: s ? Math.min(pol.fleet.maxWorkers, s.spotMax) : pol.fleet.maxWorkers },
    launchWhen: { ...pol.launchWhen, requireOnDemandPoolExhausted: !p.spotFirst } };
}

// ── the step-down (대표 12-04 07:15 · each on-demand stop of the plan pre-approved · stop, never delete) ───────────────
export interface StepdownLedger {
  startedAt: string; step: number; stepAt: string;
  /** KPI at the step start: landed/h baseline and the stage wait p50 */
  base: { landedPerH: number | null; waitP50: number | null };
  draining: Record<string, { since: string; quiet: number }>;
  stopped: Array<{ host: string; at: string; usdH: number | null; step: number }>;
  holds: Array<{ at: string; step: number; why: string }>;
}
export interface OnDemandVm { type?: string; host: string; guardianHost?: string; status: string; hourlyUsd: number | null; inMap: boolean; protect: boolean; provider: string }
const vmHost = (v: { host: string; guardianHost?: string }) => v.guardianHost ?? v.host;
/** On-demand workers the plan may stop: running · in the host table · not protected · not the HQ · not spot · not azure (windows proofs).
 *  HOST-CLASS-FROM-LEDGER: «spot» = a host the guardian's own spot fleet launched (`spotHosts` · fleet.json) — never a name shape. */
export function onDemandWorkers(vms: readonly OnDemandVm[], hqHosts: readonly string[], spotHosts: ReadonlySet<string> = new Set()): OnDemandVm[] {
  return vms.filter(v => v.status === 'running' && v.inMap && !v.protect && v.provider !== 'azure' && !hqHosts.includes(v.host) && !spotHosts.has(v.host))
    .sort((a, b) => (b.hourlyUsd ?? 0) - (a.hourlyUsd ?? 0));
}
/** Pure (대표 07:17 «시계만으로는 한 단계도 안 간다»): the next step only when the current one has held ≥ flat_h AND landings/h ≥ ratio ×
 *  base AND the gate wait has not risen AND the local hosts still have room (mean load/cpu ≤ max). Otherwise stay or hold. */
export function stepDecision(plan: StepdownPlan, led: StepdownLedger, now: Date, kpi: { landedLastH: number | null; landedPerH: number | null; waitP50: number | null; localLoad?: number | null }):
  { choice: 'advance' | 'hold' | 'stay'; to: number; why: string } {
  const next = plan.steps.find(s => s.step === led.step + 1);
  const held = minutesBetween(now, parseTs(led.stepAt) ?? now) / 60;
  if (!next) return { choice: 'stay', to: led.step, why: `last step ${led.step}` };
  if (held < plan.kpi.flatH) return { choice: 'stay', to: led.step, why: `step ${led.step} held ${held.toFixed(1)}/${plan.kpi.flatH}h` };
  const ratio = kpi.landedLastH !== null && led.base.landedPerH ? kpi.landedLastH / led.base.landedPerH : null;
  const rise = kpi.waitP50 !== null && led.base.waitP50 ? kpi.waitP50 / led.base.waitP50 : null;
  if (ratio === null) return { choice: 'hold', to: led.step, why: 'landings unreadable — hold' };
  if (ratio < plan.kpi.landedRatioMin) return { choice: 'hold', to: led.step, why: `landed ${kpi.landedLastH}/h < ${plan.kpi.landedRatioMin} × base ${led.base.landedPerH}/h — hold` };
  if (rise !== null && rise > plan.kpi.waitRiseMax) return { choice: 'hold', to: led.step, why: `gate wait p50 ${kpi.waitP50} > ${plan.kpi.waitRiseMax} × base ${led.base.waitP50} — hold` };
  if (kpi.localLoad === null || kpi.localLoad === undefined) return { choice: 'hold', to: led.step, why: 'local load unreadable — hold' };
  if (kpi.localLoad > plan.kpi.localLoadPerCpuMax) return { choice: 'hold', to: led.step, why: `local load/cpu ${kpi.localLoad} > ${plan.kpi.localLoadPerCpuMax} — local hosts full, hold` };
  return { choice: 'advance', to: next.step, why: `landed ${kpi.landedLastH}/h (base ${led.base.landedPerH}) · wait ${kpi.waitP50 ?? '?'} (base ${led.base.waitP50 ?? '?'}) · local ${kpi.localLoad}` };
}
/** Hours left in the KST month of `now`. */
export function hoursLeftInMonth(now: Date): number {
  const k = new Date(now.getTime() + 9 * 3_600_000);
  const end = Date.UTC(k.getUTCFullYear(), k.getUTCMonth() + 1, 1) - 9 * 3_600_000;
  return Math.max(0, (end - now.getTime()) / 3_600_000);
}
/** BURST-UNTIL: the open burst window — a runtime fact OP writes ({RES graph-state}/spot-workers/<budget.burst_file> = {until, by, why}),
 *  never a date literal in policy (RESOURCE-FACTS-RATCHET) · missing / unreadable / not a time = no window. */
export function readBurstUntil(root: string, pol: SpotPolicy): string | null {
  if (!pol.budget.burstFile) return null;
  const j = readJson<{ until?: unknown } | null>(join(root, 'spot-workers', pol.budget.burstFile), null);
  const t = typeof j?.until === 'string' ? Date.parse(j.until) : NaN;
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}
/** BURST-UNTIL (대표 12-06 13:3x «12-15 호주 출장 전 최대한 비용 집행»): the pace horizon — while a burst window is open the live run rate
 *  is assumed to last only until its end (scale-in follows), not to month end · no window / past it = the month's hours left. */
export function paceHours(now: Date, burstUntil: string | null): number {
  const month = hoursLeftInMonth(now);
  const until = burstUntil ? Date.parse(burstUntil) : NaN;
  return Number.isFinite(until) && until > now.getTime() ? Math.min(month, (until - now.getTime()) / 3_600_000) : month;
}
/** Spot spend this KST month: ended rows' costUsd ⊕ live rows' hours so far × $/h. */
export function monthWorkers(fleet: SpotFleet, now: Date) {
  const month = kstDay(now).slice(0, 7);
  return fleet.workers.filter(w => kstDay(new Date(w.launchedAt)).slice(0, 7) === month);
}
export function spotMonthUsd(fleet: SpotFleet, now: Date): number {
  return monthWorkers(fleet, now).reduce((a, w) => a + (live(w) ? w.hourlyUsd * Math.max(0, minutesBetween(now, parseTs(w.launchedAt) ?? now)) / 60 : (w.costUsd ?? 0)), 0);
}

export function activeLease(leases: readonly Lease[], host: string, now: Date): Lease | null {
  return leases.find(l => l.host === host && ['requested', 'active', 'draining'].includes(l.state) && (l.state === 'requested' || !l.endsAt || (parseTs(l.endsAt) ?? now) >= now)) ?? null;
}

/** Mass preemption: ≥ count notices inside window_min → hold spot launches for hold_min (mutates fleet.massHoldUntil). */
export function massHold(fleet: SpotFleet, pol: SpotPolicy, now: Date, mustInclude?: (host: string) => boolean): string | null {
  // A global spot hold only when the cloud takes back DIFFERENT pools (type @ zone) together — the whole region is short. One pool
  // reclaimed at once (08:03 live: two r8g.2xlarge in 2c) is that pool's problem: the launch ranks its zone last (zone_cooloff_h)
  // and the placement score steers to spare capacity. Derived from the preemption rows (no stored clock to go stale).
  const pool = new Map(fleet.workers.map(w => [w.host, `${w.type}@${w.zone}`]));
  const rows = fleet.preemptions.map(p => ({ t: preemptionTime(p), host: p.host, pool: pool.get(p.host) ?? p.host })).filter((r): r is { t: Date; host: string; pool: string } => !!r.t).sort((a, b) => a.t.getTime() - b.t.getTime());
  let until: Date | null = null; let n = 0;
  for (const r of rows) {
    const win = rows.filter(x => x.t <= r.t && minutesBetween(r.t, x.t) <= pol.massPreemption.windowMin);
    const pools = new Set(win.map(x => x.pool));
    if (mustInclude && !win.some(x => mustInclude(x.host))) continue;   // massHoldScopes: only a window holding an unknown-scope row
    if (pools.size >= pol.massPreemption.count || new Set(win.map(x => x.host)).size >= pol.massPreemption.hostCount) { const u = new Date(r.t.getTime() + pol.massPreemption.holdMin * 60_000); if (!until || u > until) { until = u; n = pools.size; } }
  }
  if (until && until > now) { fleet.massHoldUntil = until.toISOString(); return `mass preemption (${n} pools in ${pol.massPreemption.windowMin}분) — spot held to ${fleet.massHoldUntil}`; }
  return null;
}

/** SPOT-PREEMPT-HOLD-PER-PROVIDER (12-17 02:06Z live: two AWS ap-northeast-2 pools reclaimed → the global hold also skipped every GCP
 *  offer for 60 min · fleet 0 · test-run userns room 0). The same rule as massHold, judged per provider/region: a reclaim wave in one
 *  cloud region holds that region's spot offers only — the others stay open to replace the lost capacity. A preemption whose worker
 *  row is gone (unknown scope) holds every scope (fail closed). Returns scope → hold reason. */
export function massHoldScopes(fleet: SpotFleet, pol: SpotPolicy, now: Date): Map<string, string> {
  const scopeOf = new Map(fleet.workers.map(w => [w.host, `${w.provider}/${w.region}`]));
  const byScope = new Map<string, SpotPreemption[]>();
  for (const p of fleet.preemptions) { const k = scopeOf.get(p.host) ?? '*'; byScope.set(k, [...(byScope.get(k) ?? []), p]); }
  const out = new Map<string, string>();
  // Terra/neon #47257 r1 must: an unknown-scope reclaim may belong to any region — a window that holds one is judged the old global
  // way over ALL rows (known 1 + unknown 1 = 2 pools → '*'), never as two half-buckets that each stay under the count (fail-open).
  // r1b: only a window that itself holds an unknown row — rows live 24 h, so an old unknown outside the wave must not turn a later
  // «AWS 2 pools» wave back into a global hold
  if (byScope.has('*')) {
    const why = massHold({ ...fleet, massHoldUntil: null }, pol, now, host => !scopeOf.has(host));
    if (why) { out.set('*', `${why} · all scopes (unknown pool in the window)`); return out; }
  }
  for (const [scope, preemptions] of byScope) {
    if (scope === '*') continue;
    const why = massHold({ ...fleet, preemptions, massHoldUntil: null }, pol, now);
    if (why) out.set(scope, `${why} · ${scope}`);
  }
  return out;
}
function globalHoldUntil(fleet: SpotFleet, pol: SpotPolicy, now: Date): string | null {
  const snapshot = { ...fleet, massHoldUntil: null as string | null };
  const known = new Set(fleet.workers.map(w => w.host));
  massHold(snapshot, pol, now, host => !known.has(host));
  return snapshot.massHoldUntil;
}
/** Why it failed. A later step may write its own text over `why` (a retirement does). */
const failureWhy = (w: Pick<SpotWorker, 'why' | 'failureWhy'>): string => w.failureWhy ?? w.why ?? '';
/** A failure reason without what differs per machine: host names, addresses, ids. */
export const failureKey = (w: Pick<SpotWorker, 'host' | 'offerId' | 'instanceId' | 'zone' | 'why' | 'failureWhy'>): string => [w.host, w.offerId, w.instanceId, w.zone].reduce<string>((s, id) => id ? s.replaceAll(id, '') : s, failureWhy(w)).replace(/\/home\/\S+|\b(?:\d{1,3}\.){3}\d{1,3}\b|\b(?:i-)?[0-9a-f]{8,}\b/g, '').replace(/\s+/g, ' ').trim().slice(0, 160);
const STOCK_MISS = 'stock miss:';
/** One image is one kind of machine: ARM and x86 have their own. A row from before the image was noted counts for its whole provider. */
const kindOf = (o: Pick<SpotOffer, 'provider'> & { imageFamily?: string }) => o.imageFamily ? `${o.provider}/${o.imageFamily}` : o.provider;
/** The HQ ledger's one lock did not come free: nothing about the machine or its cloud failed. */
const HQ_LEDGER_BUSY = /acquireLockSync: timed out/;
const stockPool = (o: Pick<SpotOffer, 'provider' | 'market' | 'type' | 'zone'>) => `${o.provider}/${o.market}/${o.type}/${o.zone}`;
const accountRefused = (why: string) => /^(launch failed|quota):/.test(why)
  && /quota|maxspotinstancecountexceeded|limit ?exceeded|unauthori[sz]ed|not authori[sz]ed|access ?denied|denied|forbidden|permission|opt-?in ?required|pending ?verification|credential/i.test(why);

/**
 * What a failed launch closes, and why: `*` = no first work while no work is waiting (or waiting work is unknown) ·
 * its own pool (type in a zone) = ONE failure of a kind that is known to work (ONE-FAILURE-ONE-POOL): the rest keeps launching ·
 * a kind (`<provider>/<image>`) = a failed launch, join or onboarding of that kind · a pool = that machine type was out of stock in that zone.
 * 12-22: GCP failed again and again for one reason, and each failure held AWS for 20 min too.
 * 12-23: x86 on AWS failed four times for one reason, and ARM machines that got ready in between kept ending the run.
 * A stopped kind is tried again once when a build with other preparation code is installed, else after a wait that doubles once.
 */
export function failureHolds(fleet: Pick<SpotFleet, 'workers'>, pol: Pick<SpotPolicy, 'scaleUp'>, now: Date, prep = prepId(), facts: Pick<SpotFacts, 'deskQueued' | 'demand'> | null = null): Map<string, string> {
  const { failureBackoffMin: backoff, providerStop } = pol.scaleUp;
  const out = new Map<string, string>(), byKind = new Map<string, SpotWorker[]>();
  const failedAt = (w: SpotWorker) => parseTs(w.failureAt ?? (w.state === 'failed' ? w.stateAt : undefined));
  const open = (at: Date | null, min: number) => !!at && minutesBetween(now, at) < min;
  for (const w of fleet.workers) {
    const at = failedAt(w);
    // Out of stock says nothing about whether a machine there works, so it neither adds to a run of failures nor ends one:
    // ending one would let a provider that always fails for one reason escape the stop whenever a stock miss falls in between.
    if (failureWhy(w).startsWith(LAUNCH_LOST)) continue;   // our own lost note says nothing about the machine either
    if (failureWhy(w).startsWith(STOCK_MISS)) { if (open(at, backoff)) out.set(stockPool(w), `out of stock (${backoff}분)`); continue; }
    if (HQ_LEDGER_BUSY.test(failureWhy(w))) continue; // like a stock miss it neither adds to a run of failures nor ends one
    if (at && failureWhy(w).startsWith(NO_FIRST_WORK)) { if (open(at, backoff) && restsLaunches(NO_FIRST_WORK, facts)) out.set('*', `failed launch backoff (${backoff}분) · ${NO_FIRST_WORK}`); continue; }
    const kind = kindOf(w);
    byKind.set(kind, [...(byKind.get(kind) ?? []), w]);
  }
  for (const [kind, own] of byKind) {
    const rows = kind === own[0]!.provider ? own : [...own, ...(byKind.get(own[0]!.provider) ?? [])];
    // Newest first. A worker that reached ready, or another reason, ends the run.
    const ended = rows.filter(w => failedAt(w) || w.readyAt).sort((a, b) => Date.parse(b.launchedAt) - Date.parse(a.launchedAt));
    const last = ended[0], recent = rows.map(failedAt).filter(at => open(at, backoff)).length > 0;
    const other = ended.findIndex(w => !failedAt(w) || failureKey(w) !== failureKey(last!)), run = other < 0 ? ended.length : other;
    const at = last ? failedAt(last) : null, trying = rows.filter(w => ['launching', 'joining', 'onboarding'].includes(w.state));
    const waitMin = providerStop.holdH * 60 * Math.min(2, 2 ** (run - providerStop.failures)), repaired = !!last?.prepId && last.prepId !== prep;
    if (last && run >= providerStop.failures && !repaired && open(at, waitMin)) out.set(kind, `stopped: ${run} failures in a row for one reason · next try when its preparation is repaired, or ${new Date(+at! + waitMin * 60_000).toISOString()} · ${failureKey(last)}`);
    // A kind that got a machine ready lately works: one failure of a machine closes the pool it happened in, not every machine of the kind.
    // A start the cloud account itself refused (quota, rights) would be refused in the next pool too: it holds the kind. A lost connection says
    // nothing about the account and closes its pool alone.
    else if (run < providerStop.failures && !rows.some(w => open(failedAt(w), backoff) && accountRefused(failureWhy(w))) && rows.some(w => w.readyAt && open(parseTs(w.readyAt), providerStop.knownGoodH * 60))) {
      for (const w of rows) if (open(failedAt(w), backoff)) out.set(stockPool(w), `failed launch backoff (${backoff}분)`);
    }
    else if (recent) out.set(kind, `failed launch backoff (${backoff}분)`);
    // After a failure the next machine is a trial: no second one there until it is ready, also within one tick.
    else if (at && trying.length) out.set(kind, 'one try at a time after a failure');
    // Nothing known about it yet: no more at once than first_tries.
    else if (!last && trying.length >= providerStop.firstTries) out.set(kind, `${trying.length} first tries running`);
  }
  return out;
}
const failureHold = (o: SpotOffer, holds: ReadonlyMap<string, string>) => holds.get('*') ?? holds.get(kindOf(o)) ?? holds.get(o.provider) ?? holds.get(stockPool(o));

/** The hold reason for one offer under per-scope holds (null = open). */
export function offerHold(o: Pick<SpotOffer, 'provider' | 'region'>, scopes: ReadonlyMap<string, string>): string | null {
  return scopes.get('*') ?? scopes.get(`${o.provider}/${o.region}`) ?? null;
}

// Keep occupied and in-flight reservations
// first, then reuse spare ready workers without changing registration or hand proof.
function warmClaim(w: SpotWorker, stage: string, facts: SpotFacts) {
  return w.market === 'spot' && !w.fixed && (facts.warm?.held[w.host] === stage ||
    (w.stage === stage && ['launching', 'joining', 'onboarding'].includes(w.state)));
}
/** Keep existing commitments (including a warming proof worker). Reassignment needs current capability. */
function canServe(w: SpotWorker, stage: string, facts: SpotFacts, pol: SpotPolicy): boolean {
  if (stage === 'high-risk' || w.stage === 'high-risk' || stage.startsWith('warm/')) return false;
  const roles = w.roles ?? [];
  const hand = pol.onboard.hand;
  if (stage === 'impl') {
    const family = offerById(pol, w.offerId)?.imageFamily;
    return !!hand && roles.includes(hand.role) && !!family && !!facts.provenImages?.includes(family);
  }
  if (stage === 'review') return roles.includes(PURPOSE_ROLE.review) || (!!hand && roles.includes(hand.role));
  if (stage === 'test') return roles.includes(PURPOSE_ROLE['test-run']);
  return roles.includes(PURPOSE_ROLE.pregate);
}
/** Goals that only miss a machine, when this one may implement. The relay's free sessions limit how many it takes now, not whether it is needed. */
const goalsForIt = (w: SpotWorker, facts: SpotFacts | null, pol: SpotPolicy): number =>
  facts && canServe(w, 'impl', facts, pol) ? facts.demand?.plan?.find(r => r.stage === 'impl')?.forecast ?? 0 : 0;
function stageReservations(fleet: SpotFleet, facts: SpotFacts, pol: SpotPolicy, now: Date) {
  const remaining = new Map(facts.demand?.plan?.map(r => [r.stage, r.workers]));
  const reserved = new Map<SpotWorker, string>();
  const spare: SpotWorker[] = [];
  let occupied = 0;
  const claim = (w: SpotWorker, stage = w.stage) => {
    if (stage?.startsWith('warm/') && !warmClaim(w, stage, facts)) return false;
    const need = stage && remaining.get(stage);
    if (!stage || !need) return false;
    remaining.set(stage, need - 1);
    reserved.set(w, stage);
    return true;
  };
  for (const w of fleet.workers.filter(live)) {
    if (!disposable(w)) continue;
    if (w.parkJobs) { occupied++; continue; }
    if (facts.warm?.held[w.host] && claim(w, facts.warm.held[w.host])) continue;
    const free = w.state === 'ready' && !w.quarantineRetiring && w.stage !== 'drill'
      && !activeLease(facts.leases, w.host, now) && !facts.placed?.[w.host] && !facts.desk?.[w.host]
      && ((facts.load[w.host] ?? Infinity) < pol.fleet.idleLoadPerCpuMax ||
        (pol.fleet.idleWhenUnplaced && facts.placed != null && facts.desk != null));
    if (free) spare.push(w);
    else if (!claim(w)) occupied++;
  }
  const canReuse = (w: SpotWorker, stage: string) => canServe(w, stage, facts, pol);
  // A dedicated high-risk worker keeps its own reservation, but cannot be reassigned.
  const surplus = spare.filter(w => !(w.stage && (w.stage === 'high-risk' || canReuse(w, w.stage)) && claim(w)));
  for (const [stage, need] of remaining) {
    for (let i = 0; i < need; i++) {
      const index = surplus.findIndex(w => canReuse(w, stage));
      if (index < 0) break;
      claim(surplus.splice(index, 1)[0]!, stage);
    }
  }
  // Unmatched idle workers cannot fill any remaining slot. Count them only until the gap closes.
  const incompatible = new Set([...remaining.values()].some(n => n > 0) ? surplus : []);
  return { reserved, occupied: occupied + incompatible.size, incompatible, unmet: remaining };
}

/** Was this worker ready when an outstanding desk need measured available room? */
function readyAtAsk(w: SpotWorker, askedAt: Date | null, inclusive = true): boolean {
  if (!askedAt) return w.state === 'ready';
  const start = parseTs(w.readyAt ?? (w.state === 'ready' ? w.stateAt : undefined));
  const end = parseTs(w.leftReadyAt);
  return !!start && (inclusive ? start <= askedAt : start < askedAt) && (w.state === 'ready' || !!end && end > askedAt);
}

function spotTarget(count: number, facts: SpotFacts, pol: SpotPolicy, pressureTarget: number, ready: number): number {
  const repair = Math.min(pol.fleet.maxWorkers, facts.demand?.repairWorkers ?? 0);
  const desk = facts.demand?.desk ? Math.min(pol.fleet.maxWorkers, ready + facts.demand.desk.workers) : 0;
  if (facts.demand?.stageLocal) return Math.max(repair, desk, facts.demand.hold ? count : Math.min(pol.fleet.maxWorkers, Math.floor(facts.demand.extra)));
  return Math.min(pol.fleet.maxWorkers, Math.max(repair, pol.fleet.minWorkers, Math.floor(facts.demand?.extra ?? 0), desk, pressureTarget));
}

/** THE-SAME-DEMAND-BUYS-NOTHING-AFTER-AN-END (1 Jan): the plan counts goals and adds every busy spot on top, so 14 goals bought machines while 56 seats
 *  were free, and would have bought back a spot right after its end. What is missing = the goals that find no free seat, less the machines on their
 *  way, and what the other stages still lack. Seats left over stand for spots in reserve. */
function machinesMissing(fleet: SpotFleet, facts: SpotFacts, pol: SpotPolicy, unmet: ReadonlyMap<string, number>, reserve: number): number {
  const width = pol.demand.slotsPerWorker, goals = facts.demand?.plan?.find(r => r.stage === 'impl')?.forecast ?? 0;
  const coming = fleet.workers.filter(w => live(w) && disposable(w) && w.stage === 'impl' && ['launching', 'joining', 'onboarding'].includes(w.state)).length;
  const left = Object.values(facts.seats ?? {}).reduce((n, free) => n + free, 0) - goals;
  const others = [...unmet].reduce((n, [stage, need]) => n + (stage === 'impl' ? 0 : Math.max(0, need)), 0);
  return others + Math.max(0, Math.ceil(-left / width) - coming) + Math.max(0, reserve - Math.floor(Math.max(0, left) / width));
}

/** The stage numbers count every queued check; 236 waited on 1 January and 1 of them for a machine. The plan keeps the machines for those that wait
 *  for room, and for the checks booked ahead. An unread desk changes nothing. */
function checksForRoomOnly(demand: SpotDemand & { plan: ForecastRow[] }, facts: SpotFacts, pol: SpotPolicy): SpotDemand & { plan: ForecastRow[] } {
  if (!pol.fleet.leave || facts.deskChecksForRoom === undefined || facts.deskChecksForRoom === facts.deskChecksQueued) return demand;
  let left = machinesForQueue(facts, pol);
  const plan = demand.plan.flatMap(row => {
    if (row.stage !== 'test' && row.stage !== 'pregate') return [row];
    const workers = Math.min(row.workers, Math.max(left, row.stage === 'pregate' ? demand.reservedWorkers ?? 0 : 0));
    left = Math.max(0, left - workers);
    return workers === row.workers ? [row] : workers ? [{ ...row, workers, reason: `${facts.deskChecksForRoom} of ${facts.deskChecksQueued} waiting checks wait for a machine` }] : [];
  });
  return { ...demand, plan, extra: plan.reduce((n, row) => n + row.workers, 0), why: `${demand.why} · ${facts.deskChecksForRoom} of ${facts.deskChecksQueued} checks wait for a machine` };
}

export function scaleUpInspection(fleet: SpotFleet, facts: SpotFacts, pol: SpotPolicy, now: Date,
  allocation = facts.demand?.plan && stageReservations(fleet, facts, pol, now)) {
  const observedAt = parseTs(facts.autoscale?.at);
  const autoscale = observedAt !== null && observedAt <= now && minutesBetween(now, observedAt) <= pol.launchWhen.maxFactAgeMin
    ? facts.autoscale : null;
  // a desk ask the lease pool left unfilled is observed sustained local pressure too (GUARDIAN-SCALE-DESK-SUSTAINED · deskAsk)
  const sustainedPressure = !!facts.warmReserve?.workers || !!facts.demand?.fleetWant || !!facts.demand?.plan?.some(r => r.workers > 0) || (autoscale?.pressureOn === true && autoscale.sustained === true) || facts.demand?.desk?.sustained === true;
  // the desk need's baseline: ready spots as of the ask (a queue-depth need already counted their room) — later ones fill the need
  const askedAt = parseTs(facts.demand?.desk?.needAskedAt);
  const readyBase = fleet.workers.filter(w => disposable(w) && readyAtAsk(w, askedAt)).length;
  const count = fleet.workers.filter(w => live(w) && disposable(w)).length;
  const pressure = autoscale?.pressureOn && autoscale.sustained && !(pol.launchWhen.requireOnDemandPoolExhausted && autoscale.onDemandStartAllowed);
  // Queue-only snapshots can use global pressure. A local room report (including unknown) owns the shortfall.
  const pressureTarget = pressure && !facts.demand?.snapshotUnreadable && !facts.demand?.localRoomReported ? count + 1 : 0;
  const baseTarget = Math.max(facts.demand?.fleetWant ?? 0, pressureTarget);
  const baseWant = allocation && facts.demand ? Math.min(pol.fleet.maxWorkers,
    Math.max(pol.fleet.minWorkers, baseTarget, facts.demand.extra + allocation.occupied))
    : spotTarget(count, facts, pol, pressureTarget, readyBase);
  const recent = parseTs(facts.warmReserve?.lastPlacement);
  const warmEligible = !!recent && recent <= now && minutesBetween(now, recent) < pol.fleet.idleMin;
  // Count the ready or in-flight impl seats already outside the work plan before buying reserve.
  const idleImpl = fleet.workers.filter(w => live(w) && disposable(w) && !allocation?.reserved.has(w)
    && (w.state === 'ready' ? canServe(w, 'impl', facts, pol) && facts.placed != null && facts.desk != null
      && !activeLease(facts.leases, w.host, now) && !facts.placed[w.host] && !facts.desk[w.host]
      : w.stage === 'impl' && ['launching', 'joining', 'onboarding'].includes(w.state))).length;
  const reserve = warmEligible ? Math.max(0, (facts.warmReserve?.workers ?? 0) - idleImpl) : 0;
  const wanted = reserve ? Math.min(pol.fleet.maxWorkers, Math.max(baseWant, count) + reserve) : baseWant;
  const need = allocation && pol.fleet.leave && facts.seats ? machinesMissing(fleet, facts, pol, allocation.unmet, reserve) : Infinity;
  const want = Math.min(wanted, Math.max(pol.fleet.minWorkers, baseTarget, count + need));
  const fleetTarget = reserve ? want : baseTarget;
  const recentLaunches = fleet.workers.filter(w => {
    const at = parseTs(w.launchedAt);
    return w.stage !== 'drill' && at && at <= now && minutesBetween(now, at) < 60 && (w.instanceId || w.state === 'launching');
  }).length;
  const launchLimit = want + pol.scaleUp.stepMax;
  const pace = paceUsd(facts, fleet);
  const cap = budgetUsd(pol);
  const reason = recentLaunches > launchLimit ? `runaway: launches last hour ${recentLaunches} > ${launchLimit} (want + step_max)`
    : pace !== null && pace > cap ? `runaway: budget pace $${pace.toFixed(0)} > $${cap.toFixed(0)}` : null;
  return { want, fleetTarget, recentLaunches, launchLimit, reason, autoscale, sustainedPressure };
}

type WorkSample = Pick<SpotFacts, 'at' | 'placed' | 'desk' | 'leases' | 'failedJoinAt'>;

function lastLeaseEnd(leases: Lease[], host: string, now: Date): Date | undefined {
  let latest: Date | undefined;
  for (const lease of leases) {
    if (lease.host !== host) continue;
    const end = parseTs(lease.stoppedAt ?? lease.endsAt);
    if (end && end <= now && (!latest || end > latest)) latest = end;
  }
  return latest;
}

/** SPOT-JOIN-GRACE (12-21 05:18Z: aws6's replacement went ready 05:13 and was the «newest worker without work» the budget shrink
 *  retired 5 min later — placement was 0 fleet-wide for a readiness incident, not for the host). A worker that turned ready less
 *  than fleet.idle.join_grace_min ago is protected from idle and budget shrink: an empty first window says nothing about demand. Pure. */
export function inJoinGrace(w: Pick<SpotWorker, 'state' | 'stateAt'>, pol: Pick<SpotPolicy, 'fleet'>, now: Date): boolean {
  const at = parseTs(w.stateAt);
  return w.state === 'ready' && pol.fleet.joinGraceMin > 0 && !!at && minutesBetween(now, at) < pol.fleet.joinGraceMin;
}

function noWork(w: SpotWorker, f: WorkSample, at: Date): boolean {
  return f.placed != null && f.desk != null && (f.placed[w.host] ?? 0) === 0 && (f.desk[w.host] ?? 0) === 0
    && !activeLease(f.leases, w.host, at);
}

const NO_FIRST_WORK = 'no first work';
const LAUNCH_LOST = 'the launch result was not written';
/** A machine whose launch answer was lost. Nobody ever used it, so it goes back whatever market it was bought on. */
const launchLost = (w: SpotWorker): boolean => w.state === 'failed' && !w.endedAt && failureWhy(w).startsWith(LAUNCH_LOST);
/** The cloud would not end it a moment ago. It is asked again after the backoff, and no round waits for it until then. */
const endRefused = (w: SpotWorker, pol: Pick<SpotPolicy, 'scaleUp'>, now: Date): boolean => {
  const at = parseTs(w.retireFailedAt);
  return !!at && minutesBetween(now, at) < pol.scaleUp.failureBackoffMin;
};
/** SPOT-FIRST-WORK (12-20~22: 46 of 168 spots waited over 30 min for their first work, or left without any). Minutes a ready spot has been
 *  watched without ever getting work, or null when it had some or the watch has a hole in it. Pure. */
export function firstWorkWait(w: SpotWorker, f: WorkSample, p: Pick<SpotPolicy, 'launchWhen'>, now: Date): number | null {
  const at = parseTs(f.at), ready = parseTs(w.stateAt), since = parseTs(w.zeroWorkSince);
  if (w.market !== 'spot' || w.state !== 'ready' || w.firstWorkAt || !at || !ready || !since || at < ready || at > now
    || minutesBetween(now, at) > p.launchWhen.maxFactAgeMin || w.lastDeskObservationAt !== f.at || !noWork(w, f, at)
    || since < ready || minutesBetween(since, ready) > p.launchWhen.maxFactAgeMin) return null;
  return minutesBetween(at, ready);
}
/** Work that is ready to run and has no place yet. */
const waitingWork = (f: Pick<SpotFacts, 'deskQueued' | 'demand'>) => ({ demand: f.demand?.plan?.reduce((n, r) => n + Math.max(0, r.servable), 0) ?? 0, desk: f.deskQueued ?? 0 });
/** No work anywhere: the next spot would wait the same way, so launches rest for failure_backoff_min. Work that waits is a placement fault and holds none. */
function restsLaunches(cause: string | undefined, f: Pick<SpotFacts, 'deskQueued' | 'demand'> | null): boolean {
  const left = cause === NO_FIRST_WORK && f ? waitingWork(f) : null;
  return cause === NO_FIRST_WORK && !(left && (left.demand || left.desk));
}
/** The first thing that keeps work away from this spot, named from the facts the guardian already reads. */
export function firstWorkGap(w: SpotWorker, f: Pick<SpotFacts, 'worldHosts' | 'deskQueued' | 'demand'>): string {
  const roles = w.roles ?? [];
  if (Array.isArray(f.worldHosts) && !f.worldHosts.includes(w.host)) return 'not in the world registry';
  if (!roles.length) return 'no role registered';
  if (w.handHeld) return `hand role held (${w.handHeld}) · roles ${roles.join(',')}`;
  const waiting = waitingWork(f);
  return waiting.demand || waiting.desk ? `work waits (demand ${waiting.demand} · desk ${waiting.desk}) but none was placed here · roles ${roles.join(',')}` : 'no work is waiting';
}

function expiredSpot(w: SpotWorker, f: WorkSample, p: SpotPolicy, now: Date): string | undefined {
  const at = parseTs(f.at);
  const launched = parseTs(w.launchedAt);
  const ready = parseTs(w.stateAt);
  if (w.market !== 'spot' || w.state !== 'ready' || !w.instanceId || !at || !launched || !ready || ready < launched
    || at < ready || at > now || minutesBetween(now, at) > p.launchWhen.maxFactAgeMin
    || w.lastDeskObservationAt !== f.at || !noWork(w, f, at)) return;
  const wait = p.fleet.firstWork && firstWorkWait(w, f, p, now);
  if (wait != null && wait >= p.fleet.firstWork!.ttlMin) return NO_FIRST_WORK;
  const expired = (since: Date) => minutesBetween(at, since) >= p.fleet.unusedTtlMin;
  // An old onboarding incident cannot bypass a fresh idle window after work.
  const since = parseTs(w.zeroWorkSince);
  if (!since || since < ready || !expired(since)) return;
  const incident = parseTs(f.failedJoinAt?.[w.host]);
  if (incident && incident >= launched && expired(incident)) return 'failed onboarding';
  return 'zero work';
}

/** Record each sample once. An unread or missed sample breaks the observed idle window. */
function observeExpansionWork(fleet: SpotFleet, facts: SpotFacts, policy: SpotPolicy, now: Date): boolean {
  const at = parseTs(facts.at);
  if (!at || at > now || minutesBetween(now, at) > policy.launchWhen.maxFactAgeMin) return false;
  let changed = false;
  for (const worker of fleet.workers) {
    if (worker.state !== 'ready') continue;
    const readyAt = parseTs(worker.stateAt);
    const previous = parseTs(worker.lastDeskObservationAt);
    if ((readyAt && at < readyAt) || (previous && at <= previous)) continue;
    if (!noWork(worker, facts, at)) delete worker.zeroWorkSince;
    else if (!previous || !worker.zeroWorkSince || (readyAt && previous < readyAt)
      || minutesBetween(at, previous) > policy.launchWhen.maxFactAgeMin) worker.zeroWorkSince = facts.at;
    const finished = parseTs(facts.batchCompletedAt?.[worker.host]);
    if (worker.zeroWorkSince && finished && finished <= at && finished > (parseTs(worker.zeroWorkSince) ?? at)) {
      worker.zeroWorkSince = finished.toISOString();
    }
    worker.lastDeskObservationAt = facts.at;
    changed = true;
    if (facts.desk == null) {
      worker.deskUnmeasured = true;
      continue;
    }
    const busy = (facts.placed?.[worker.host] ?? 0) > 0 || (facts.desk[worker.host] ?? 0) > 0 || activeLease(facts.leases, worker.host, at);
    if (busy || worker.deskUnmeasured || !previous || (readyAt && previous < readyAt)
      || minutesBetween(at, previous) > policy.launchWhen.maxFactAgeMin) {
      worker.lastBusyAt = facts.at;
    } else {
      const ended = [
        parseTs(facts.deskCompletedAt?.[worker.host]),
        lastLeaseEnd(facts.leases, worker.host, at),
      ];
      for (const completed of ended) {
        if (completed && completed <= at && completed > (parseTs(worker.lastBusyAt) ?? previous)) {
          worker.lastBusyAt = completed.toISOString();
        }
      }
    }
    const did = [parseTs(facts.deskCompletedAt?.[worker.host]), parseTs(facts.batchCompletedAt?.[worker.host]), lastLeaseEnd(facts.leases, worker.host, at)];
    if (busy || did.some(t => t && readyAt && t >= readyAt)) worker.firstWorkAt ??= facts.at;
    // Include desk jobs and leases completed between samples.
    if (worker.zeroWorkSince && worker.lastBusyAt && worker.lastBusyAt > worker.zeroWorkSince) worker.zeroWorkSince = worker.lastBusyAt;
    delete worker.deskUnmeasured;
  }
  return changed;
}

function idleForExpansion(worker: SpotWorker, facts: SpotFacts, policy: SpotPolicy, now: Date): boolean {
  if (worker.state !== 'ready' || facts.desk == null || worker.deskUnmeasured || (facts.deskQueued ?? 0) > 0
    || (facts.desk[worker.host] ?? 0) > 0 || activeLease(facts.leases, worker.host, now)) return false;
  const at = parseTs(facts.at);
  const since = parseTs(worker.lastBusyAt);
  return !!at && !!since && worker.lastDeskObservationAt === facts.at && at <= now
    && minutesBetween(now, at) <= policy.launchWhen.maxFactAgeMin && minutesBetween(at, since) >= policy.fleet.idleMin;
}

/** Waiting goals that find no free seat on any server beside `except`. Unread seats = all of them. */
const unseatedGoals = (facts: SpotFacts, except: ReadonlySet<string> = new Set()): number => {
  const goals = facts.demand?.plan?.find(r => r.stage === 'impl')?.forecast ?? 0;
  return Math.max(0, goals - Object.entries(facts.seats ?? {}).reduce((n, [host, free]) => n + (except.has(host) ? 0 : free), 0));
};

/** A-WAITING-GOAL-HOLDS-ONLY-THE-SPOTS-IT-NEEDS (1 Jan 11:43: 7,484 times «demand protects spot supply»; 14 goals waited, 56 seats were free and no
 *  spot could go). Waiting work takes the free seats first and then the idle spots, the last used first: those stay. What is left goes slowly
 *  (fleet.leave): idle_h without work, life_h old, per_h in an hour, never below `keep`. Every way out asks here, so no older and faster line
 *  (idle_min, max_life_h, the month's budget, no first work) empties the pool. Three faces: observe = the guard-deny row names the reason · judge =
 *  seats, work and clocks in facts.json · heal = one still on its way out comes back when it is needed (returnParked). */
function leaveHold(w: SpotWorker, fleet: Pick<SpotFleet, 'workers'>, facts: SpotFacts, pol: SpotPolicy, now: Date): string | undefined {
  const line = pol.fleet.leave!, hours = (at?: string) => minutesBetween(now, parseTs(at) ?? now) / 60;
  const early = (x: SpotWorker): string | undefined => !noWork(x, facts, now) ? 'Work runs here'
    : hours(x.zeroWorkSince) < line.idleH ? `${hours(x.zeroWorkSince).toFixed(1)} h without work; it leaves after ${line.idleH}`
    : hours(x.launchedAt) < line.lifeH ? `${hours(x.launchedAt).toFixed(1)} h old; it stays ${line.lifeH}` : undefined;
  const mine = early(w);
  if (mine) return mine;
  const ready = fleet.workers.filter(x => disposable(x) && x.state === 'ready' && !x.endedAt);
  const { reserved } = facts.demand?.plan ? stageReservations({ workers: ready } as SpotFleet, facts, pol, now) : { reserved: new Map<SpotWorker, string>() };
  // Goals are counted in seats below; the other stages keep the machines their plan asks for.
  const kept = (x: SpotWorker) => !!facts.warm?.held[x.host] || (reserved.get(x) ?? 'impl') !== 'impl';
  if (kept(w)) return `Kept for waiting work (${reserved.get(w) ?? facts.warm?.held[w.host]})`;
  const idle = ready.filter(x => !early(x) && !kept(x)).sort((a, b) => a.zeroWorkSince!.localeCompare(b.zeroWorkSince!) || a.launchedAt.localeCompare(b.launchedAt));
  const hands = idle.filter(x => canServe(x, 'impl', facts, pol)), need = unseatedGoals(facts, new Set(hands.map(x => x.host))), stay = new Set<SpotWorker>();
  let goals = need;
  for (const x of [...hands].reverse()) {
    const free = facts.seats?.[x.host] ?? pol.demand.slotsPerWorker;
    if (goals > 0 && free > 0) { stay.add(x); goals -= free; }
  }
  if ((goals > 0 || need > 0 && !facts.seats) && hands.includes(w) || stay.has(w)) return `${need} goals wait and find no other free seat`;
  const forChecks = ready.filter(x => takesChecks(x) && noWork(x, facts, now));
  let checks = machinesForQueue(facts, pol) - forChecks.filter(x => !idle.includes(x) || stay.has(x)).length;
  for (const x of [...idle].reverse()) if (checks > 0 && takesChecks(x) && !stay.has(x)) { stay.add(x); checks--; }
  if (stay.has(w)) return `${facts.deskChecksForRoom ?? facts.deskChecksQueued} checks wait for a machine`;
  const gone = fleet.workers.filter(x => disposable(x) && x.state !== 'ready' && x.state !== 'gone' && !x.notice && x.leftReadyAt && hours(x.leftReadyAt) < 1).length;   // not-policy: per_h counts one hour
  const room = Math.min(line.perH - gone, ready.length - line.keep);
  return idle.filter(x => !stay.has(x)).slice(0, Math.max(0, room)).includes(w) ? undefined
    : ready.length <= line.keep ? `${ready.length} spots are left; ${line.keep} stay` : `${gone} left in the last hour; at most ${line.perH} go, the longest idle first`;
}

/** Queued work is demand even before placement; expiry is not evidence that demand vanished. */
export function retirementDemandHold(w: SpotWorker, facts: SpotFacts | null, pol: SpotPolicy, now: Date, fleet: Pick<SpotFleet, 'workers'>): string | undefined {
  if (!disposable(w) || (w.state !== 'ready' && !w.burstDraining)) return;
  // One that is at fault goes as before; the slow way out is for a sound spot. So is one that waits for no demand reading.
  const slow = pol.fleet.leave && facts && w.state === 'ready' && facts.readinessReplace?.[w.host] === undefined
    && !(Array.isArray(facts.worldHosts) && facts.worldHosts.length && !facts.worldHosts.includes(w.host));
  // Demand that never reached this spot does not keep it.
  if (!slow && facts && expiredSpot(w, facts, pol, now) === NO_FIRST_WORK) return;
  // Taken out of the registry, it gets no more work, so waiting demand is no reason to keep it (12-23: one such spot ran on for an hour).
  if (facts && Array.isArray(facts.worldHosts) && facts.worldHosts.length && w.state === 'ready' && !facts.worldHosts.includes(w.host)
    && (parseTs(w.stateAt) ?? now) < (parseTs(facts.at) ?? new Date(0)) && noWork(w, facts, now)) return;
  const plan = facts?.demand?.plan;
  if (!plan) return w.stage ? 'Demand observation is unavailable' : slow ? leaveHold(w, fleet, facts!, pol, now) : undefined;
  const at = parseTs(facts!.at);
  if (!at || at > now || minutesBetween(now, at) > pol.launchWhen.maxFactAgeMin) return 'Demand observation is stale';
  const rows = w.stage ? plan.filter(r => r.stage === w.stage) : plan;
  if (rows.some(r => !Number.isFinite(r.servable) || r.servable < 0)) return 'Demand observation is invalid';
  const servable = rows.reduce((sum, r) => sum + r.servable, 0);
  if (w.state === 'draining') return;   // it takes no new work: returnParked has already taken back the ones this demand needs
  if (slow) return leaveHold(w, fleet, facts!, pol, now);
  if (servable > 0) return `Servable demand ${servable} (${w.stage ?? 'unassigned'})`;
  const old = minutesBetween(now, parseTs(w.launchedAt) ?? now) >= pol.fleet.maxLifeH * 60;
  const goals = !old && w.state === 'ready' ? goalsForIt(w, facts, pol) : 0;
  if (goals > 0) return `${goals} goals wait for a machine that may implement`;
}

/** A spot the readiness contract says to replace does none of the work that waits, so that work is no reason to keep it (12-24: a full disk stood
 *  under «Servable demand 45» for hours). Only after idle_min without work: a short «degraded» goes back to work by itself. */
export const replaceDue = (w: SpotWorker, facts: SpotFacts | null, pol: SpotPolicy, now: Date): boolean => !!facts && disposable(w) && w.transport !== 'gateway'
  && facts.readinessReplace?.[w.host] !== undefined && noWork(w, facts, now)
  && (!!w.replacedAt || w.state === 'ready' && !!w.zeroWorkSince && minutesBetween(now, parseTs(w.zeroWorkSince) ?? now) >= pol.fleet.idleMin);

/** While a new machine is still on its way, the idle ones stay: they leave when it is ready, or when its join time ran out. */
const newOnItsWay = (fleet: Pick<SpotFleet, 'workers'>): boolean =>
  fleet.workers.some(w => disposable(w) && live(w) && ['launching', 'joining', 'onboarding'].includes(w.state));

/** Candidates and guards, with observation clocks persisted on the fleet ledger. */
export function guardSpot(fleet: SpotFleet, facts: SpotFacts, pol: SpotPolicy, now: Date, order?: CostOrder,
  recovery?: { root: string; runs: ReadonlyMap<string, RecoveryRun> }): SpotCandidate[] {
  observeExpansionWork(fleet, facts, pol, now);
  const out: SpotCandidate[] = [];
  const a0 = facts.autoscale;
  const count = fleet.workers.filter(w => live(w) && disposable(w)).length;
  const allocation = facts.demand?.plan && stageReservations(fleet, facts, pol, now);
  const inspection = scaleUpInspection(fleet, facts, pol, now, allocation);
  const target = inspection.want;
  if (allocation) for (const [worker, stage] of allocation.reserved) worker.stage = stage;
  let liveN = count;
  const free = fleet.workers.filter(w => disposable(w) && w.state === 'ready' && takesChecks(w) && noWork(w, facts, now)).length;
  // WAITING-CHECKS-KEEP-OLD-SPOTS: 12-24 11:18-11:48 the plan had no pregate row (the desk's ask was not repeated) while 68-85 checks waited, and
  // only the plan held a spot past its life: four left. The line itself keeps the machines it needs, whatever the plan says.
  let oldLeft = facts.deskChecksQueued ? Math.max(0, free - machinesForQueue(facts, pol)) : Infinity;
  let idleLeft = newOnItsWay(fleet) ? 0 : Math.min(pol.fleet.retireStepMax, facts.deskChecksQueued ? Math.max(0, free - machinesForQueue(facts, pol)) : Infinity);
  // budget pace breach → shrink above the floor: the newest ready worker without a lease goes (the floor is the approved pilot,
  // held by its own daily cap — the lever under it is the on-demand VMs, which the report names)
  const assigned = (host: string) => (facts.placed?.[host] ?? 0) > 0 || (facts.desk?.[host] ?? 0) > 0;
  const pace = paceUsd(facts, fleet);
  if (pace !== null && pace > budgetUsd(pol) && count > pol.fleet.minWorkers) {
    const newest = fleet.workers.filter(w => disposable(w) && w.state === 'ready' && !inJoinGrace(w, pol, now) && noWork(w, facts, now) && !retirementDemandHold(w, facts, pol, now, fleet)).sort((x, y) => y.launchedAt.localeCompare(x.launchedAt))[0];
    if (newest) { out.push({ action: 'retire', host: newest.host, allowed: true, why: `budget pace $${pace.toFixed(0)} > $${budgetUsd(pol).toFixed(0)} (월 ${pol.budget.monthlyKrw}원) — shrink` }); liveN -= 1; }
  }
  let replaceLeft = pol.fleet.replaceDailyMax - fleet.workers.filter(w => w.replacedAt && minutesBetween(now, parseTs(w.replacedAt) ?? now) < 24 * 60).length;   // not-policy: hours in a day
  // retire side first: a ledger row that must end
  for (const w of fleet.workers) {
    if (!disposable(w) && !supplyRetirable(w, now)) continue;
    if (w.state === 'failed' && !w.endedAt && !endRefused(w, pol, now)
      && (!recovery || !recoveryRetirementHold(recovery.root, recovery.runs, w, now, Array.isArray(facts.leases) && noWork(w, facts, now))))
      out.push({ action: 'retire', host: w.host, allowed: true, why: 'failed launch or verification needs cleanup' });
    if (!live(w) || w.quarantineRetiring) continue;
    // Seen at work, it reaches no way out below, and the rows there say what is in flight.
    const demandHold = pol.fleet.leave && w.state === 'ready' && (assigned(w.host) || activeLease(facts.leases, w.host, now)) ? undefined : retirementDemandHold(w, facts, pol, now, fleet);
    if (demandHold && !(replaceDue(w, facts, pol, now) && (w.replacedAt || replaceLeft-- > 0))) {
      out.push({ action: 'retire', host: w.host, allowed: false, why: 'Demand protects spot supply', deny: demandHold });
      continue;
    }
    const age = minutesBetween(now, parseTs(w.launchedAt) ?? now);
    const lease = activeLease(facts.leases, w.host, now);
    if (w.state === 'draining') {
      const goneBy = parseTs(w.notice?.goneBy);
      if (w.parkJobs && !noWork(w, facts, now)) continue;
      const stopped = drainStopped(w, pol, now);
      if ((w.burstDraining || stopped) && (lease || assigned(w.host))) continue;
      // Its time is over, so its end may follow a launch as an idle one's does, for no longer than idle_min
      // (12-23 18:10 to 18:40: four passes in a row went to ending one such spot each; none was launched, with 144 checks waiting).
      if (w.burstDraining || stopped || (goneBy && goneBy <= now)) out.push({ action: 'retire', host: w.host, allowed: true,
        ...(goneBy && goneBy <= now && minutesBetween(now, goneBy) < pol.fleet.idleMin ? { idle: true as const } : {}), why: stopped ? 'its shutdown stopped half way: it goes on' : `drained (goneBy ${w.notice?.goneBy ?? 'now'})` });
      continue;
    }
    // SPOT-READINESS-REPLACE (대표 12-21 09:2x «스팟 VM 행동 교정»): a spot the readiness contract says to replace is out of every lane
    // already — it is returned now (never repaired in place · a fixed VM repairs instead) and the launch side refills the demand.
    const replace = w.transport === 'gateway' ? undefined : facts.readinessReplace?.[w.host];
    if (replace !== undefined && w.state === 'ready' && !lease && (!replace.startsWith(SERVER_BUN_REPLACE) || noWork(w, facts, now))) {
      delete w.idleSince; liveN -= 1;
      out.push({ action: 'retire', host: w.host, allowed: true, why: `readiness replace (${replace}) — return and replace` });
      continue;
    }
    if (w.state !== 'ready') {
      if (minutesBetween(now, parseTs(w.stateAt) ?? now) >= pol.fleet.joinTimeoutMin) out.push({ action: 'retire', host: w.host, allowed: true, why: `stuck ${w.state} ≥ ${pol.fleet.joinTimeoutMin}분` });
      continue;
    }
    const lpc = facts.load[w.host];
    // SPOT-IDLE-NO-PLACEMENT (12-11 23:57 live: 7 spots launched 23:18 got 0 conductor batches ⊕ 0 desk jobs, yet every tick read them
    // «busy» — rail self-update · nexus build · bun install · unattended-upgrade lift the work signal to load 1 — so the idle clock never
    // started and they would have billed until max_life_h). With fleet.idle.when_unplaced, a spot with no lease, no placed batch and
    // no running desk job is idle whatever its load. Both ledgers must be READ — an unread one leaves the load-only rule (fail closed).
    const unplaced = pol.fleet.idleWhenUnplaced && !lease && facts.placed !== null && facts.placed !== undefined && facts.desk !== null && facts.desk !== undefined
      && (facts.placed[w.host] ?? 0) === 0 && (facts.desk[w.host] ?? 0) === 0;
    if (facts.demand?.plan && (assigned(w.host) || lease)) { delete w.idleSince; continue; }
    const idle = !assigned(w.host) && ((lpc !== null && lpc !== undefined && lpc < pol.fleet.idleLoadPerCpuMax && !lease && (facts.desk?.[w.host] ?? 0) === 0) || unplaced);
    const old = age >= pol.fleet.maxLifeH * 60;
    if (out.some(c => c.allowed && c.host === w.host)) continue;
    const cause = !old && facts.warm?.held[w.host] ? undefined : expiredSpot(w, facts, pol, now);
    if (cause && w.instanceId) {
      liveN--;
      out.push({ action: 'retire', host: w.host, allowed: true, ttl: { instanceId: w.instanceId, observedAt: facts.at, cause },
        why: cause === NO_FIRST_WORK ? `${cause} in ${pol.fleet.firstWork!.ttlMin} min · ${firstWorkGap(w, facts)}`
          : `${cause} for at least ${pol.fleet.unusedTtlMin} min · no lease, batch or desk job` });
      continue;
    }
    if (old && (facts.placed == null || facts.desk == null)) {
      delete w.idleSince;
      const deny = [facts.placed == null && 'placed unread', facts.desk == null && 'desk unread'].filter(Boolean).join(' · ');
      out.push({ action: 'retire', host: w.host, allowed: false, why: 'maximum lifetime reached', deny });
      continue;
    }
    const working = (facts.placed?.[w.host] ?? 0) > 0 || (facts.desk?.[w.host] ?? 0) > 0;
    let zombie = w.transport !== 'gateway' && Array.isArray(facts.worldHosts) && !facts.worldHosts.includes(w.host);
    // SPOT-ZOMBIE-BUSY: absent from the registry but still working (load · desk jobs · a placed conductor batch) → not a zombie to kill;
    // a guard-deny row names it (the registry fell behind — a transport-failure reflex under load), max_life_h still ends it
    if (zombie && !old) {
      // Terra #45364 must-fix: quiet must be OBSERVED — an unread load sample or an unread conductor ledger holds the kill (max_life_h still ends it)
      const placedUnread = pol.fleet.zombieRespectPlaced && (facts.placed === null || facts.placed === undefined);
      const loadUnread = lpc === null || lpc === undefined;
      const placed = pol.fleet.zombieRespectPlaced ? facts.placed?.[w.host] ?? 0 : 0;
      const busyLoad = !loadUnread && lpc >= pol.fleet.zombieBusyLoadPerCpu;
      if (placed > 0 || busyLoad || placedUnread || loadUnread) {
        zombie = false;
        const why = [placed > 0 ? `placed ${placed}` : '', busyLoad ? `load/cpu ${lpc!.toFixed(2)}` : '', placedUnread ? 'conductor ledger unread' : '', loadUnread ? 'load unread' : ''].filter(Boolean).join(' · ');
        out.push({ action: 'retire', host: w.host, allowed: false, deny: `zombie but ${placed > 0 || busyLoad ? 'busy' : 'unobserved'} (${why}) — kept`, why: 'absent from the world registry' });
        delete w.idleSince;
        continue;
      }
    }
    if (working) {
      delete w.idleSince;
      if (old || zombie) out.push({ action: 'retire', host: w.host, allowed: false, why: 'work in flight', deny: 'waiting for batch or desk job' });
      continue;
    }
    if (!lease && old && !zombie && takesChecks(w)) {
      if (oldLeft <= 0) {
        out.push({ action: 'retire', host: w.host, allowed: false, why: 'maximum lifetime reached', deny: `${facts.deskChecksQueued} checks wait for a machine` });
        continue;
      }
      oldLeft -= 1; idleLeft = Math.min(idleLeft, oldLeft);
    }
    if (!lease && (old || zombie)) {
      delete w.idleSince; liveN -= 1;
      out.push({ action: 'retire', host: w.host, allowed: true, why: zombie ? `zombie · ready in the fleet ledger · absent from the world registry · age ${Math.round(age / 60)}h`
        : `life ${Math.round(age / 60)}h ≥ ${pol.fleet.maxLifeH}h · no lease${idle ? ' · idle' : ' · busy'}` });
      continue;
    }
    if (!idle) { delete w.idleSince; continue; }
    // Join grace protects a new worker from retirement. Keep observing quiet time
    // during grace so an expired reservation does not start a second full wait.
    w.idleSince ??= now.toISOString();
    const completed = parseTs(facts.deskCompletedAt?.[w.host]);
    if (completed && completed > (parseTs(w.idleSince) ?? now)) w.idleSince = completed.toISOString();
    const batchCompleted = parseTs(facts.batchCompletedAt?.[w.host]);
    if (batchCompleted && batchCompleted <= now && batchCompleted > (parseTs(w.idleSince) ?? now)) w.idleSince = batchCompleted.toISOString();
    if (inJoinGrace(w, pol, now)) continue;
    const idleFor = minutesBetween(now, parseTs(w.idleSince) ?? now);
    const cut = order?.drain.includes(w.host) && !lease && lpc != null && lpc < pol.fleet.idleLoadPerCpuMax;
    if ((cut ? liveN > pol.fleet.minWorkers : (idleFor >= pol.fleet.idleMin || facts.warm?.retire.includes(w.host)) && liveN > target) && !allocation?.reserved.has(w) && idleLeft > 0) { idleLeft--; liveN -= 1; out.push({ action: 'retire', host: w.host, allowed: true, idle: true, why: `idle ${Math.round(idleFor)}/${pol.fleet.idleMin} min${unplaced && !(lpc !== null && lpc !== undefined && lpc < pol.fleet.idleLoadPerCpuMax) ? ' (no batch · no desk job)' : ''} · live ${count} · want ${target}` }); }
  }
  // A reserved worker already covers part of the plan. Only unreserved idle capacity blocks expansion.
  // It covers one machine of the shortfall each, not the whole request.
  const idleSpots = count >= pol.fleet.minWorkers ? fleet.workers.filter(w => disposable(w) && !allocation?.reserved.has(w) && !allocation?.incompatible.has(w) && idleForExpansion(w, facts, pol, now)) : [];
  const idleSpot = idleSpots.length >= inspection.want - count ? idleSpots[0] : undefined;
  const why = `spot ${count} → want ${target} (floor ${pol.fleet.minWorkers}${facts.demand ? ` · demand ${facts.demand.extra}: ${facts.demand.why}` : ''}${a0 ? ` · autoscale ${a0.why}` : ''})`;
  let deny = inspection.reason;
  if (deny) { out.push({ action: 'launch', host: null, allowed: false, deny, why }); return out; }
  if (count >= inspection.want) {
    // nothing more wanted — say why autoscale pressure did not turn into a spot worker
    deny = !inspection.autoscale ? (pol.fleet.minWorkers === 0 && !facts.demand ? 'autoscale facts missing/stale' : null)
      : !inspection.autoscale.pressureOn ? null
      : !inspection.autoscale.sustained ? 'pressure not sustained'
      : pol.launchWhen.requireOnDemandPoolExhausted && inspection.autoscale.onDemandStartAllowed ? 'the on-demand start pool can still start a VM'
      : count >= pol.fleet.maxWorkers ? `fleet full ${count}/${pol.fleet.maxWorkers}` : null;
    if (deny) out.push({ action: 'launch', host: null, allowed: false, deny, why });
    return out;
  }
  // The approved cloud pilot has its own cap. Demand-driven expansion needs fresh, sustained local pressure.
  const fillingPilotFloor = (!facts.demand?.stageLocal || !!allocation) && count < pol.fleet.minWorkers;
  if (!fillingPilotFloor && !inspection.sustainedPressure && count >= (facts.demand?.repairWorkers ?? 0)) {
    out.push({ action: 'launch', host: null, allowed: false, deny: 'local pressure not observed sustained', why });
    return out;
  }
  const holds = failureHolds(fleet, pol, now, undefined, facts);
  const cooling = holds.get('*') ?? (pol.offers.every(o => failureHold(o, holds)) ? [...holds].map(([scope, held]) => `${scope}: ${held}`).join('; ') : undefined);
  const spent = facts.monthSpendUsd + (facts.spotMonthUsd ?? 0) + liveSpendUsd(fleet, pol.budget.horizonH);
  const cheapest = Math.min(...pol.offers.map(o => o.maxHourlyUsd));
  const floorDay = (liveHourly(fleet) + cheapest) * 24;
  deny = cooling ? cooling
    : spent >= budgetUsd(pol) ? `budget: $${spent.toFixed(0)} ≥ $${budgetUsd(pol).toFixed(0)} (월 ${pol.budget.monthlyKrw}원)`
    : pace === null && count >= pol.fleet.minWorkers ? 'budget pace unknown (vm-roster snapshot) — no launch on a guessed pace'
    : count < pol.fleet.minWorkers ? (floorDay > pol.fleet.floorDailyCapUsd ? `floor cap: $${floorDay.toFixed(2)}/day > $${pol.fleet.floorDailyCapUsd}/day` : null)
    : idleSpot ? `spot ${idleSpot.host} idle (${Math.floor(minutesBetween(parseTs(facts.at)!, parseTs(idleSpot.lastBusyAt)!))}/${pol.fleet.idleMin}분 · no desk job or lease) — no add above the floor`
    : null;
  out.push(deny ? { action: 'launch', host: null, allowed: false, deny, why } : { action: 'launch', host: null, allowed: true, why });
  return out;
}

/** The rule proposal: a due retire first (money · a gone host), else an allowed launch, else keep. */
export function ruleSpot(c: readonly SpotCandidate[]): { choice: 'launch' | 'retire' | 'keep'; host: string | null; why: string } {
  const r = c.find(x => x.action === 'retire' && x.allowed); if (r) return { choice: 'retire', host: r.host, why: r.why };
  const l = c.find(x => x.action === 'launch' && x.allowed); if (l) return { choice: 'launch', host: null, why: l.why };
  return { choice: 'keep', host: null, why: 'no allowed candidate' };
}

/** Desk slot count per offer, computed by deskHostSlots (same formula the gate desk uses). */
export function offerDeskSlots(offers: readonly SpotOffer[], now: Date = new Date()): Record<string, number> {
  const settings = (() => {
    try { return resolveGateRemoteSettings(getUserConfig().gateRemote); }
    catch { return resolveGateRemoteSettings(undefined); }
  })();
  const facts: HostFact[] = offers.map((o) => ({
    host: o.id,
    source: 'ledger',
    state: 'active',
    hq: false,
    paid: true,
    paidApproved: true,
    health: 'healthy',
    priority: 40,
    note: null,
    preemptible: o.market === 'spot',
    roles: [],
    tags: [],
    ncpu: o.ncpu ?? MAX_HOST_CAP,
    ...(o.memGb !== undefined ? { spotProfile: { tailnetIp: null, ramGiB: o.memGb } } : {}),
  }));
  const { capOf } = deskHostSlots(settings, now.getTime(), undefined, facts);
  return Object.fromEntries(offers.map(o => [o.id, capOf(o.id)]));
}

/** Does this launch buy desk slots? A named stage answers alone; without one, the demand it was opened for does. */
export const buysDeskSlots = (stage: string | undefined, demand: SpotFacts['demand']): boolean =>
  stage ? stage === 'test' || stage === 'pregate' : !!(demand?.tscDemand || demand?.desk);

/** SPOT-RECLAIM-BY-POOL: how often the cloud took workers back, per machine type and zone: reclaims of the last pool_cooloff_h for each hour
 *  lived there. A reclaim weighs less the older it is and nothing at the end, so a pool comes back by itself.
 *  -1 = at least an hour lived there and none lost: a pool that has shown it lasts goes before one nobody tried (not in the map). */
export function poolLoss(fleet: Pick<SpotFleet, 'workers' | 'preemptions'>, pol: Pick<SpotPolicy, 'price'>, now: Date): Record<string, number> {
  const window = pol.price.poolCooloffH * 60, hour = 60;
  const taken = new Map(fleet.preemptions.filter(p => !p.source.startsWith('sim')).map(p => [p.host, preemptionTime(p)]));
  const pools = new Map<string, { weight: number; lived: number }>();
  for (const w of fleet.workers) {
    const start = parseTs(w.launchedAt);
    if (w.market !== 'spot' || !w.instanceId || !start) continue;
    const lost = taken.get(w.host), end = lost ?? parseTs(w.endedAt) ?? now, age = minutesBetween(now, end);
    if (age >= window) continue;
    const row = pools.get(`${w.type}/${w.zone}`) ?? { weight: 0, lived: 0 };
    row.lived += Math.max(0, minutesBetween(end, start)) / hour;
    if (lost) row.weight += 1 - Math.max(0, age) / window;
    pools.set(`${w.type}/${w.zone}`, row);
  }
  return Object.fromEntries([...pools].filter(([, r]) => r.weight > 0 || r.lived >= 1).map(([k, r]) => [k, r.weight > 0 ? r.weight / (1 + r.lived) : -1]));
}

/** SPOT-POOL-SHUT: machine type and zone the cloud took `count` workers back from inside the last `window_h`: it has no room there now, so even
 *  its better kind (64 GB before 32) does not put it first. It opens by itself when the oldest of them leaves the window. */
export function shutPools(fleet: Pick<SpotFleet, 'workers' | 'preemptions'>, pol: Pick<SpotPolicy, 'price'>, now: Date): Set<string> {
  const { count, windowH } = pol.price.poolShut, rows = new Map(fleet.workers.map(w => [w.host, w])), lost = new Map<string, Set<string>>();
  for (const p of fleet.preemptions) {
    const w = rows.get(p.host), at = preemptionTime(p);
    if (!w || !at || w.market !== 'spot' || p.source.startsWith('sim') || minutesBetween(now, at) >= windowH * 60) continue;
    const pool = `${w.type}/${w.zone}`;
    lost.set(pool, (lost.get(pool) ?? new Set()).add(p.host));
  }
  return new Set([...lost].filter(([, hosts]) => hosts.size >= count).map(([pool]) => pool));
}

/** Offers in policy order, judged: price (live spot price · cap · spike vs on-demand) ⊕ budget ⊕ mass hold. */
export function rankOffers(pol: SpotPolicy, input: { prices: Record<string, number | null>; onDemand: Record<string, number | null>; hold: string | null; spentUsd: number;
  /** per provider/region holds (massHoldScopes) — when given, a spot offer is held only by its own scope (and `hold` is not read) */
  heldScopes?: ReadonlyMap<string, string>;
  /** failureHolds: a provider or one offer that just failed */
  failed?: ReadonlyMap<string, string>;
  /** live spot workers per zone · zones preempted within price.zone_cooloff_h (12-04 live: both pilots in 2c went together) */
  spread?: { zones: Set<string>; types: Set<string>; pools: Set<string> };
  liveByZone?: Record<string, number>; preemptedZones?: ReadonlySet<string>;
  /** poolLoss: a spot pool with a recent reclaim goes after every usable spot pool without one, a pool that lasted goes first; none is ever skipped */
  poolLoss?: Record<string, number>;
  /** shutPools: after every other usable spot pool, whatever the kind; still used when nothing else is left */
  shut?: ReadonlySet<string>;
  /** the cloud's spot placement score per offer id (1–10 · higher = more spare capacity) · absent = unknown (ranks after known) */
  values?: Record<string, OfferValue>; scores?: Record<string, number | null>; tscFloorGb?: number;
  /** Launching for desk work: slots per offer id (offerDeskSlots). An offer without a slot is skipped, the rest rank by price per slot. */
  deskSlots?: Record<string, number> }):
  { usable: Array<{ offer: SpotOffer; hourlyUsd: number }>; skipped: Array<{ id: string; why: string }> } {
  const usable: Array<{ offer: SpotOffer; hourlyUsd: number }> = []; const skipped: Array<{ id: string; why: string }> = [];
  for (const o of pol.offers) {
    if (o.market === 'spot' && pol.spot.pausedProviders?.includes(o.provider)) { skipped.push({ id: o.id, why: `paused provider (${o.provider})` }); continue; }
    if (o.market === 'on-demand' && !pol.price.onDemandFallback) { skipped.push({ id: o.id, why: 'on-demand fallback off' }); continue; }
    const slots = input.deskSlots?.[o.id];
    if (slots !== undefined && slots <= 0) { skipped.push({ id: o.id, why: 'desk slots 0 (cannot run gate/tsc)' }); continue; }
    const heldWhy = o.market !== 'spot' ? null : input.heldScopes ? offerHold(o, input.heldScopes) : input.hold;
    if (heldWhy) { skipped.push({ id: o.id, why: heldWhy }); continue; }
    const failedWhy = input.failed && failureHold(o, input.failed);
    if (failedWhy) { skipped.push({ id: o.id, why: failedWhy }); continue; }
    const od = input.onDemand[o.type] ?? null;
    // the price we may be charged: spot = the live price, or for gcp the spot row of the rates table · on-demand = the table rate
    const price = o.market === 'spot' ? (input.prices[o.id] ?? null) : od;
    if (price === null || !Number.isFinite(price) || price <= 0) { skipped.push({ id: o.id, why: 'price unknown (spot price history · OP/cloud-rates.tsv) — never invented' }); continue; }
    const bid = spotBid(o, pol, input.onDemand);
    if (bid !== undefined && (!Number.isFinite(bid) || bid <= price)) {
      skipped.push({ id: o.id, why: 'spot bid needs a known on-demand rate and headroom above the quote' }); continue;
    }
    if (price > o.maxHourlyUsd) { skipped.push({ id: o.id, why: `price $${price}/h > cap $${o.maxHourlyUsd}` }); continue; }
    if (o.market === 'spot' && od !== null && price > od * pol.price.spikeRatio) { skipped.push({ id: o.id, why: `spike: $${price} > ${pol.price.spikeRatio} × on-demand $${od}` }); continue; }
    if (input.spentUsd + price * pol.budget.horizonH > budgetUsd(pol)) { skipped.push({ id: o.id, why: `budget: $${(input.spentUsd + price * pol.budget.horizonH).toFixed(0)} > $${budgetUsd(pol).toFixed(0)}` }); continue; }
    usable.push({ offer: o, hourlyUsd: price });
  }
  // spot first, then on-demand (the fallback). Among spot: a zone not preempted lately first, then the zone holding fewer live
  // workers (spread — one zone's reclaim takes one worker, not the fleet), then policy order (stable sort).
  const later = (o: SpotOffer) => Number(o.market === 'spot' && !!pol.spot.first && o.provider !== pol.spot.first.provider);
  const lossOf = (o: SpotOffer) => (o.market === 'spot' ? input.poolLoss?.[`${o.type}/${o.zone}`] ?? 0 : 0);
  const shut = (o: SpotOffer) => Number(o.market === 'spot' && (input.shut?.has(`${o.type}/${o.zone}`) ?? false));
  const cool = (o: SpotOffer) => Number(o.market === 'spot' && (input.preemptedZones?.has(o.zone) ?? false));
  const held = (o: SpotOffer) => (o.market === 'spot' ? input.liveByZone?.[o.zone] ?? 0 : 0);
  const score = (o: SpotOffer) => (o.market === 'spot' ? input.scores?.[o.id] ?? 0 : 0);
  const below = (o: SpotOffer) => input.tscFloorGb === undefined ? 0 : Number((o.memGb ?? 0) < input.tscFloorGb);
  // Spread each bundle across distinct capacity pools before reusing the highest score.
  const spread = input.spread;
  const reuse = (o: SpotOffer) => {
    if (!spread || o.market !== 'spot' || spread.pools.size >= pol.spot.spreadPools) return 0;
    // Order by pool reuse, zone reuse, then type reuse. Keep other providers as fallback within an AWS bundle.
    if (o.provider !== 'aws') return spread.pools.size ? 8 : 0;
    return Number(spread.pools.has(o.type + '/' + o.zone)) * 4 + Number(spread.zones.has(o.zone)) * 2 + Number(spread.types.has(o.type));
  };
  // Desk work buys slots: a 64 GB offer has four at about the price of a 32 GB one with one. Today's quote decides for every offer;
  // the measured history (valueOrder) only separates offers whose slot price is equal.
  const bySlot = (o: SpotOffer, usd: number) => input.deskSlots ? usd / (input.deskSlots[o.id] ?? 1) : 0;
  usable.sort((a, b) => shut(a.offer) - shut(b.offer) || below(a.offer) - below(b.offer) || Number(a.offer.market === 'on-demand') - Number(b.offer.market === 'on-demand')
    || later(a.offer) - later(b.offer) || lossOf(a.offer) - lossOf(b.offer) || reuse(a.offer) - reuse(b.offer)
    || cool(a.offer) - cool(b.offer) || held(a.offer) - held(b.offer) || bySlot(a.offer, a.hourlyUsd) - bySlot(b.offer, b.hourlyUsd)
    || valueOrder(input.values?.[a.offer.id], input.values?.[b.offer.id]) || score(b.offer) - score(a.offer) || a.hourlyUsd - b.hourlyUsd);
  return { usable, skipped };
}

/** cloud-rates.tsv → on-demand $/h per type (linux). */
export function onDemandRates(ratesTsv: string, kind = 'vm'): Record<string, number> {
  const out: Record<string, number> = {};
  for (const l of ratesTsv.split('\n')) { const c = l.split('\t'); if (c[0] === kind && c[3] === 'linux' && Number(c[4]) > 0) out[c[1]] = Number(c[4]); }
  return out;
}

// ── graph nodes ─────────────────────────────────────────────────────────────────────────────────────────────────────
type ActResult = { status: number | null; stdout: string; stderr: string };
export interface SpotDeps {
  readyClock?(): Date; // Completion clock: live onboarding can outlast the graph tick by minutes.
  stateRoot?: string;
  supplyExpiresAt?: string;
  supplyBudgetUsd?: number;
  warmEnabled?: boolean;
  /** When a commit was made (epoch seconds) · null = unknown · absent = a new machine takes HQ's own version */
  commitAt?(sha: string): number | null;
  now: Date; root: string; seatState: string; policy: SpotPolicy;
  worldLedgerPath?: string;
  readiness?: { ssh: SshPort; policyFile?: string; tipEpoch?: number; role?: import('../kit/host-readiness/live.js').RoleCtx };
  /** scripts/res/spot-actuator.sh <step> <host> <offer-json> */
  /** performance.now() from which a watch counts its deadline (0 = the start of the process); default = when it is called */
  watchStartedMs?: number;
  /** The handoff of a reclaimed host's jobs (default: the parking ledger's own). */
  drainJobs?: typeof drainSpotJobs;
  spotAsync?(step: string, host: string, offer: Record<string, unknown> | null, signal?: AbortSignal): Promise<ActResult>;
  resAsync?(step: string, host: string, tag: string): Promise<ActResult>;
  spot(step: string, host: string, offer: Record<string, unknown> | null): ActResult;
  /** scripts/res/res-actuator.sh <step> <host> <tag> (signal · the onboarding door) */
  res(step: string, host: string, tag: string): ActResult;
  leases(): Lease[];
  jev: JevAsk;
  incident: { raise(input: { key: string; owner: string; coordinator: string; severity: string; detail: string; by: string; refs: string[] }, now: Date): string } | null;
  /** OP/cloud-meter.jsonl append (one JSON row) */
  meter(row: Record<string, unknown>): void;
  ratesTsv(): string;
  rosterSampleMin(): number;
  /** the onboarding door (default: onboardHost over `res`) */
  onboard?(host: string): OnboardOutcome;
  onboardSafety?: Pick<OnboardSafety, 'sourceTree' | 'registryHealth'>;
  /** One small real piece of each kind of work, asked of a new machine · absent = not asked (a world without guests). */
  tryWork?: RealWork;
  /** Where a repair is asked for. Absent = nobody is asked. */ failureRoot?: string;
  /** SPOT-CATCHUP-TO-HQ: the HQ's installed eln commit (install.json) · null = unknown (catch-up only checks that eln runs) */
  hqSha?(): string | null;
  /** Servers that keep HQ's version and are not rented: they make the pack for new workers. «reserved:<name>» = kept for other work, asked last. */
  packMakers?(): string[];
  /** Every kind of machine has its pack of this version: the makers said so. */
  packsDone?(want: string): boolean;
  /** What the makers wrote last (spot-pack.sh ensure). */
  packsSaid?(): string;
  /** Runs on by itself; the round does not wait for it. */
  makePacks?(hosts: readonly string[], args: ReturnType<typeof packArgs>): void;
  /** The preparation graph looks at its trigger now, not when the next pass over every trigger reaches it (12-23 14:44: four machines waited 2.5 min). */
  startPrepare?(): void;
  /** Reads a machine's load into the world registry; false = it could not be read or written. */
  measureLoad?(host: string): boolean;
  /** SPOT-GATE-MIRROR: the remote pregate's mirror path (`gateRemote.mirror` · gate-remote) the catch-up prepares · null = skip */
  gateMirror?(): string | null;
  /** SPOT-SOURCE-FROM-HQ: the HQ repository whose origin/main a new worker gets through the bucket before its source tree is judged. */
  hqRepo?(): string;
  /** the world registry row of a spot host (resource-facts policy.json hosts.<host>) — pregate facts and the fleet pool read it */
  facts: { register(host: string, row: Record<string, unknown>): void; retire(host: string): void;
    /** SPOT-WORK-KINDS-EXPAND: set the declared tags of a guardian spot row (only rows noted «guardian-spot») · true = changed */
    retag?(host: string, tags: readonly string[], stripGate?: boolean, profile?: SpotProfile): boolean };
  replacementStage?: string;
  bridge?: Bridge;
  fixed?: boolean;
  machineScale?: import('./machine-scale.js').ScalePorts;
  /** HQ's own repository: what of a machine's work it holds, and where it keeps the rest. Absent = the bundle files alone. */
  keepWork?: import('./spot-retire-guard.js').KeepDoors;
  /** 'asked' = a fixed machine stays until a person answers. */
  lifecycleIdle?(host: string): Promise<'asked' | 'retired' | void>;
  removeTailnet?(host: string): Promise<void>;
  /** new host name (sims pass a fixed one) */
  newHost?(offer: SpotOffer): string;
  /** the worker mesh whose public keys a new spot worker trusts (default: none) */
  meshPeers?(): string[];
  /** The address spots may reach straight over UDP · '' = none (switched off) · null = unreadable, leave what is set. */
  hqDirect?(): string | null;
  /** The only spots that may have it: `all`, or names with commas between · absent = all. */
  hqDirectSpots?(): string;
  conductorDir?: string;
  launchHosts?(): string[];
  /** the guardian's stage-slots (demand) · null = none */
  handSnapshot?: string;
  stageSlots?(): StageSlots;
  relayRoom?(): Promise<RelayRoom>;
  /** Current host slot ledger and host capacity observations for a brain lane. */
  brainHosts?(stage: string): import('../kit/stage-slots/index.js').LaneHost[];
  /** Goals each server would still take now · a server without a fresh answer is absent */
  goalSeats?(): Record<string, number>;
  /** SPOT-NO-SHARED-HQ-KEY: why this host gets no HQ key · null or absent = it may */
  keyRefusal?(host: string): string | null;
  /** the spot's own relay key is not due for renewal, read at HQ · absent = ask the renewal each time */
  keyFresh?(host: string): Promise<boolean>;
  /** SPOT-AGY-RELAY: take back every key leased to a spot that has been returned */
  releaseKeys?(signal?: AbortSignal): Promise<string[]>;
  /** SPOT-RELAY-KIT: the brain relay as one spot host sees it · absent = no relay readiness check (sims of other cells) */
  relay?: SpotRelayKit;
  /** GUARDIAN-SCALE-ON-DESK-REQUEST: the gate desk's capacity ledger rows ({stateRoot}/gate-desk/capacity.jsonl) · absent = no desk */
  deskRows?(): CapRow[];
  askOp?(key: string, detail: string): void;
  /** SPOT-IDLE-BY-DESK-JOBS (12-09): running gate-desk jobs per host — a spot running desk work is busy whatever its load sample says
   *  (pr-facts jobs are gh / network bound: load ≈ 0 while the desk queue holds 332 → «idle spot» denied every scale-up) · absent = load only */
  deskRunning?(): Record<string, number>;
  /** Why the desk left each queued check waiting in its last pass · null = no pass lately */
  deskWaits?(): ReadonlyMap<string, string> | null;
  deskJobs?(): readonly (Pick<Job, 'status' | 'host' | 'runner' | 'endedAt' | 'updatedAt'> & Partial<Pick<Job, 'kind' | 'params' | 'key' | 'result'>>)[];
  /** $/h of the on-demand VMs running now · null = unknown */
  runRateUsd?(exclude?: ReadonlySet<string>, now?: Date): number | null;
  /** mean gate minutes of recent green pregates · null = none in the window */
  gateMinutes?(): number | null;
  /** the vm-roster snapshot rows (on-demand VMs) · the registry's HQ hosts */
  onDemandVms?(): OnDemandVm[] | null;
  hqHosts?(): string[];
  /** hosts the world registry marks reserved */
  reservedHosts?(): string[];
  /** Admission check for new workers, including names absent from the registry. */
  newWorkHold?(host: string): string | null;
  /** world registry: mark a host reserved (no new work) */
  reserveHost?(host: string, note: string): void;
  /** stop an on-demand VM of the approved plan (keep-on label off ⊕ cloud-vm.sh stop · meter rows) · true = stopped */
  stopOnDemand?(host: string, reason: string): boolean;
  /** pregate receipt dirs (GREEN ⊕ RED · name `<pr>-<sha>-<host>` · mtime) — jobs per spot host */
  receiptDirs?(): Array<{ name: string; mtimeMs: number }>;
  /** mean load/cpu of the healthy local (unpaid, non-HQ) hosts — world registry load1 ÷ ncpu · null = unmeasured */
  localLoad?(): number | null;
  /** stage wait p50 now (stage-slots) for the KPI stages · null = unreadable */
  waitP50?(stages: string[]): number | null;
  /** the registry's HQ host: paid cloud VM? · null = no HQ row */
  hqPaid?(): boolean | null;
  /** SPOT-LIFE-RETIRE-BUSY: the world registry's active host names · null = unreadable (no zombie call) */
  worldHosts?(): string[] | null;
  readinessReplace?(): Record<string, string> | null;
  /** SPOT-ZOMBIE-BUSY: fleet-conductor batches in state placed per host (conductor ledger) · null = unreadable */
  placedBatches?(completed?: Record<string, string>): Record<string, number> | null;
  /** The runs of a server that HQ closed at least retire_check.test_leftover_h ago, oldest first. Throws when the record cannot be read. */
  closedRuns?(host: string): string[];
  /** raise one 대표 decision card · true = raised */
  raiseCard?(card: DecisionCard): boolean;
  /** landed PRs on main in the last `hours` · null = unreadable */
  landed?(hours: number): number | null;
  /** one status line to the coordinator (mail) · true = posted */
  post?(from: string, to: string, body: string): boolean;
  /** SPOT-IMPLEMENT-ROLE: lease static keys (`eln secret lease <id> --to <host>`) to one of the guardian's live spot hosts · absent = none */
  lease?(host: string, ids: readonly string[]): Promise<{ ok: boolean; detail: string }>;
  /** SPOT-IMPLEMENT-ROLE: a fleet batch's `eln fleet batch --json` output on the host (`<remote_work>/<batch>/batch.out`) · null = none */
  readBatch?(host: string, batchId: string): string | null;
  /** SPOT-SHIP-VIA-HQ: the goals of that batch the HQ fleet conductor shipped to a PR (a preemptible capsule never opens its own — its
   *  «done ⊕ PR» is the conductor ledger's row: status done ⊕ ship.pr) · absent = none */
  shippedBatch?(host: string, batchId: string): HandProof['envelopes'];
}
type Out = Record<string, unknown> & { outcome: string };
const dirOf = (d: Pick<SpotDeps, 'root'>): string => join(d.root, 'spot-workers');
const goingAwayDir = (d: SpotDeps): string => join(d.root, d.policy.goingAway.dir);
function readJson<T>(p: string, fb: T): T { if (!existsSync(p)) return fb; try { return readLargeJson<T>(p); } catch { return fb; } }
function writeJson(p: string, v: unknown): void { mkdirSync(dirname(p), { recursive: true }); const t = `${p}.${process.pid}.tmp`; writeFileSync(t, `${JSON.stringify(v, null, 1)}\n`); renameSync(t, p); }
function event(d: SpotDeps, row: Record<string, unknown>): void {
  appendSpotEvent(join(dirOf(d), 'events.jsonl'), { ts: d.now.toISOString(), ...row }, d.policy.onboard.eventRows);
}

function stageBudgetCard(d: SpotDeps, why: string): void {
  const key = `stage-budget-${kstDay(d.now)}`;
  const path = join(dirOf(d), 'cards-raised.json');
  const done = readJson<Record<string, string>>(path, {});
  if (done[key]) return;
  const card: DecisionCard = { key, title: '스팟 단계 공급 예산 결정', category: 'budget', s: why,
    c: '병목 단계 공급이 예산 상한에 도달해 신규 임대를 중지했습니다.', pendingQuestion: '예산을 조정하거나 대기할까요?',
    options: ['대기', '예산 조정'], recommend: '대기', why: '승인된 상한을 넘지 않습니다.' };
  if (d.raiseCard?.(card)) {
    done[key] = d.now.toISOString();
    writeJson(path, done);
    event(d, { kind: 'budget-card', key, why });
  }
}
const readFleet = (root: string): SpotFleet => ({ ...emptyFleet(), ...readJson<Partial<SpotFleet>>(join(root, 'spot-workers', 'fleet.json'), {}) });
/** What each worker row looked like when this process read it — a save writes back only the rows it changed. */
const baseline = new WeakMap<SpotFleet, Map<string, string>>();
/** BODY-LEASE: the cloud ended this host's machine after `since` (the watch writes endedAt from the cloud's own answer or a finished retirement). */
export const spotEndedSince = (root: string, host: string, since: string): boolean => readFleet(root).workers
  .some(w => w.host === host && !LIVE_SPOT.includes(w.state) && !!w.endedAt && Date.parse(w.endedAt) > Date.parse(since));
export const loadFleet = (root: string): SpotFleet => {
  const f = readFleet(root);
  baseline.set(f, new Map(f.workers.map(w => [w.host, JSON.stringify(w)])));
  return f;
};
const sleepMs = (ms: number): void => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };
/**
 * Two graphs (watch every minute · workers every 10 min) and a person's drill write one ledger. A save never writes a stale copy:
 * under a short O_EXCL lock it re-reads the file and merges — the rows this process changed (by host), the preemptions (union),
 * the launch clock and the mass hold (latest). Cloud calls happen outside the lock. A lock older than 30 s is a dead holder's.
 */
const LOCK_HELD = 'spot fleet ledger lock held > 20 s';
export function withFleetLock<T>(d: Pick<SpotDeps, 'root'>, fn: () => T, waitMs = 20_000): T {
  mkdirSync(dirOf(d), { recursive: true });
  const lock = join(dirOf(d), 'fleet.lock');
  const deadline = performance.now() + waitMs;
  for (let attempted = false; ; attempted = true) {
    if (attempted && performance.now() >= deadline) throw new Error(LOCK_HELD);
    try { closeSync(openSync(lock, 'wx')); break; }
    catch {
      if (performance.now() >= deadline) throw new Error(LOCK_HELD);
      try { if (Date.now() - statSync(lock).mtimeMs > 30_000) { rmSync(lock, { force: true }); continue; } } catch { continue; }
      sleepMs(50);
    }
  }
  const began = performance.now();
  try { return fn(); } finally {
    rmSync(lock, { force: true });
    // Whoever keeps the ledger this long makes others give up; the row names it.
    const ms = Math.round(performance.now() - began);
    if (ms > 5_000) appendFileSync(join(dirOf(d), 'events.jsonl'), `${JSON.stringify({ ts: new Date().toISOString(), kind: 'fleet-lock-held', by: process.argv[2] ?? 'unknown', pid: process.pid, ms })}\n`); // a quarter of the wait above
  }
}

/** SPOT-REGISTER-WAITS: a machine that passed every step is not thrown away because the ledger was busy (12-23 14:30: one was). The write is
 *  tried again, without stopping the machines this process prepares beside it. */
async function whenLedgerFree<T>(d: Pick<SpotDeps, 'policy'>, write: (waitMs: number) => T): Promise<T> {
  for (const until = performance.now() + d.policy.onboard.ledgerWaitMin * 60_000; ;) {
    try { return write(100); } catch (error) { if (!String(error).includes(LOCK_HELD) || performance.now() >= until) throw error; }
    // why: another process holds the ledger; most hold it for under a second
    await Bun.sleep(1_000);
  }
}

/** SPOT-LAUNCH-RESULT-LOST: what the cloud answered to a launch is written however long another writer keeps the ledger, up to the time a
 *  launch may take. Losing it leaves a machine that costs money and that nobody uses (12-23 10:21). After that `settleLaunches` finds it. */
function saveLaunch(d: Pick<SpotDeps, 'root' | 'now' | 'policy'>, f: SpotFleet): void {
  for (const until = performance.now() + spotStepTimeoutMs('launch', d.policy); ;) {
    try { saveFleet(d, f); return; } catch (error) { if (!String(error).includes(LOCK_HELD) || performance.now() >= until) throw error; }
  }
}
export function saveFleet(d: Pick<SpotDeps, 'root' | 'now'>, f: SpotFleet): void {
  withFleetLock(d, () => saveFleetLocked(d, f));
}

function saveFleetLocked(d: Pick<SpotDeps, 'root' | 'now'>, f: SpotFleet): void {
  const base = baseline.get(f) ?? new Map<string, string>();
  const disk = readFleet(d.root);
  for (const w of f.workers) {
    if (base.get(w.host) === JSON.stringify(w)) continue;   // untouched here — the disk row (maybe newer) stands
    const i = disk.workers.findIndex(x => x.host === w.host);
    if (i < 0) { disk.workers.push(w); continue; }
    // SPOT-END-ORDER-SURVIVES: a round that read this row before a seat ordered the end writes the whole row back later. It never
    // touched the order, so the order on disk stands (12-27 14:36: three orders were gone a minute after they were given).
    const before = base.get(w.host), order = disk.workers[i]!.endOrder;
    // No earlier look = the row was read under this very lock, so it is the newest one.
    const touched = before === undefined || JSON.stringify((JSON.parse(before) as SpotWorker).endOrder) !== JSON.stringify(w.endOrder);
    disk.workers[i] = touched || JSON.stringify(order) === JSON.stringify(w.endOrder) ? w : { ...w, endOrder: order };
  }
  const keyOf = (p: SpotPreemption) => `${p.host}|${p.t ?? p.at ?? ''}`;
  const seen = new Set(disk.preemptions.map(keyOf));
  for (const p of f.preemptions) if (!seen.has(keyOf(p))) disk.preemptions.push(p);
  disk.preemptions = disk.preemptions.filter(p => minutesBetween(d.now, preemptionTime(p) ?? d.now) <= 24 * 60);
  const later = (a: string | null | undefined, b: string | null | undefined): string | null => (!a ? b ?? null : !b ? a : (Date.parse(a) >= Date.parse(b) ? a : b));
  disk.lastLaunchAt = later(disk.lastLaunchAt, f.lastLaunchAt);
  disk.massHoldUntil = f.massHoldUntil ?? null;
  writeJson(join(dirOf(d), 'fleet.json'), disk);
  writePoolBodies(d, disk);
  baseline.set(f, new Map(f.workers.map(w => [w.host, JSON.stringify(w)])));
}

const FORCE_SEATS = new Set(['OP', 'DIRECTOR', 'GUARDIAN', 'CROWN']);
export interface SpotEndRequest { hosts?: readonly string[]; downTo?: number; by: string; reason: string; now?: boolean; plan?: boolean; cancel?: string }
export interface SpotEndPlanRow { host: string; runningWork: number; unsaved: string[]; hourlyUsd: number; state: SpotState; reason: string }
export interface SpotEndResult { outcome: 'ok' | 'refused' | 'plan'; changed: boolean; hosts: string[]; rows: SpotEndPlanRow[]; refused?: Record<string, string>; endOrders?: Array<SpotEndOrder & { host: string }> }
function spotEndFacts(root: string): Pick<SpotFacts, 'placed' | 'desk' | 'load'> {
  return readJson<SpotFacts>(join(root, 'spot-workers', 'facts.json'), { load: {}, placed: {}, desk: {} } as SpotFacts);
}
function spotEndPlan(root: string, hosts: readonly string[], reason: string): SpotEndPlanRow[] {
  const fleet = readFleet(root), facts = spotEndFacts(root);
  return hosts.flatMap(host => {
    const w = fleet.workers.find(x => x.host === host && !x.endedAt);
    if (!w) return [];
    const runningWork = (facts.placed?.[host] ?? 0) + (facts.desk?.[host] ?? 0);
    const idle = runningWork === 0 && (w.state === 'ready' || w.state === 'draining');
    const held = readJson<{ left?: string[] } | null>(join(root, 'spot-workers', 'checkpoints', host + '.held.json'), null);
    return [{ host, runningWork, unsaved: held?.left ?? [], hourlyUsd: w.hourlyUsd, state: w.state, reason: idle ? reason : `${reason} · running work ${runningWork}` }];
  });
}
/** Person-facing order door. It writes endOrder on the existing fleet row under the same lock as launch/retire. */
export function requestSpotEnd(root: string, _policy: SpotPolicy, request: SpotEndRequest, now = new Date()): SpotEndResult {
  const by = request.by.trim().toUpperCase();
  if (!request.cancel && !FORCE_SEATS.has(by)) return { outcome: 'refused', changed: false, hosts: [], rows: [], refused: { seat: `seat ${request.by} cannot end spot machines` } };
  if (!request.cancel && !request.reason.trim()) return { outcome: 'refused', changed: false, hosts: [], rows: [], refused: { reason: 'reason is required' } };
  let hosts = [...(request.hosts ?? [])], refused: Record<string, string> = {};
  withFleetLock({ root }, () => {
    const fleet = readFleet(root), facts = spotEndFacts(root);
    const active = fleet.workers.filter(w => !w.endedAt && LIVE_SPOT.includes(w.state) && disposable(w));
    if (request.downTo !== undefined) {
      if (!Number.isSafeInteger(request.downTo) || request.downTo < 0) { refused.downTo = '--down-to must be a non-negative integer'; hosts = []; return; }
      // An open order is already leaving. Count it toward the reduction and never pick it again, so
      // repeating the same command is idempotent and a later command orders only the new difference.
      const leaving = active.filter(w => w.endOrder && ['ordered', 'saving', 'held'].includes(w.endOrder.state));
      const surplus = Math.max(0, active.length - leaving.length - request.downTo);
      const work = (w: SpotWorker) => (facts.placed?.[w.host] ?? 0) + (facts.desk?.[w.host] ?? 0);
      const leavingHosts = new Set(leaving.map(w => w.host));
      hosts = active.filter(w => !leavingHosts.has(w.host))
        .sort((a, b) => Number(work(a) > 0) - Number(work(b) > 0) || work(a) - work(b) || b.hourlyUsd - a.hourlyUsd || a.host.localeCompare(b.host))
        .slice(0, surplus).map(w => w.host);
    }
    for (const host of hosts) {
      const row = fleet.workers.find(w => w.host === host && !w.endedAt);
      if (!row) { refused[host] = 'unknown host'; continue; }
      if (!disposable(row)) { refused[host] = 'fixed or reserved machine: a person must use the fixed-machine lifecycle door'; continue; }
      const sharper = request.now === true && !row.endOrder?.now && row.endOrder?.state !== 'ended';
      if (row.endOrder && row.endOrder.state !== 'cancelled' && !sharper) refused[host] = 'already ordered';
    }
  });
  const rows = spotEndPlan(root, hosts.filter(h => !refused[h]), request.reason);
  if (request.plan) return { outcome: 'plan', changed: false, hosts: rows.map(r => r.host), rows, ...(Object.keys(refused).length ? { refused } : {}) };
  if (request.cancel) {
    const cancelHost = request.cancel;
    const result = withFleetLock({ root }, () => {
      const fleet = readFleet(root), row = fleet.workers.find(w => w.host === cancelHost && !w.endedAt);
      if (!row?.endOrder) return { ok: false, why: 'no end order' };
      if (row.endOrder.state !== 'ordered') return { ok: false, why: 'the machine already hands over its work and takes no new work' };
      delete row.endOrder; saveFleetLocked({ root, now }, fleet); return { ok: true };
    });
    const cancelWhy = 'why' in result && typeof result.why === 'string' ? result.why : 'cancel refused';
    return result.ok ? { outcome: 'ok', changed: true, hosts: [cancelHost], rows: [] } : { outcome: 'refused', changed: false, hosts: [], rows: [], refused: { [cancelHost]: cancelWhy } };
  }
  const orders: Array<SpotEndOrder & { host: string }> = [];
  withFleetLock({ root }, () => {
    const fleet = readFleet(root);
    for (const row of fleet.workers) {
      if (!rows.some(v => v.host === row.host) || refused[row.host]) continue;
      const order: SpotEndOrder & { host: string } = { host: row.host, at: now.toISOString(), by, reason: request.reason.trim(), now: request.now === true, state: 'ordered', ...(request.downTo === undefined ? {} : { downTo: request.downTo }) };
      row.endOrder = order; orders.push(order);
    }
    saveFleetLocked({ root, now }, fleet);
  });
  return { outcome: orders.length ? 'ok' : Object.keys(refused).length ? 'refused' : 'ok', changed: orders.length > 0, hosts: orders.map(o => o.host), rows,
    ...(orders.length ? { endOrders: orders } : {}), ...(Object.keys(refused).length ? { refused } : {}) };
}
export function listSpotEndOrders(root: string): Array<SpotEndOrder & { host: string }> {
  return readFleet(root).workers.flatMap(w => w.endOrder ? [{ ...w.endOrder, host: w.host }] : []);
}
/** The fleet pool's join rows (graphs/policies/fleet-pool.yaml preempt.join_file = this dir's pool-bodies.yaml): one preemptible
 *  child-harness body per READY spot worker — written with the ledger, so an onboard PASS adds it and a drain/retire removes it. */
export const POOL_BODIES_FILE = 'pool-bodies.yaml';
export function poolBodies(f: SpotFleet): Array<{ id: string; kind: 'child-harness'; host: string; universe: 'prod'; preemptible: true }> {
  return f.workers.filter(w => disposable(w) && w.state === 'ready').map(w => ({ id: `${w.host}/child-harness`, kind: 'child-harness' as const, host: w.host, universe: 'prod' as const, preemptible: true as const }));
}
function writePoolBodies(d: Pick<SpotDeps, 'root'>, f: SpotFleet): void {
  const tmp = join(dirOf(d), `${POOL_BODIES_FILE}.tmp`);
  writeFileSync(tmp, `# written by the guardian (spot-workers.ts writePoolBodies) — ready spot workers as preemptible fleet bodies\n${JSON.stringify({ join: poolBodies(f) }, null, 2)}\n`);
  renameSync(tmp, join(dirOf(d), POOL_BODIES_FILE));
}
/** Pure: jobs a spot host ran since it was launched — pregate receipts (GREEN ⊕ RED dir names end with -<host>). */
export function jobsByHost(receiptDirs: readonly { name: string; mtimeMs: number }[], workers: readonly SpotWorker[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const w of workers) {
    const since = Date.parse(w.launchedAt);
    out[w.host] = receiptDirs.filter(r => r.name.endsWith(`-${w.host}`) && r.mtimeMs >= since).length;
  }
  return out;
}
const lastJson = (r: ActResult): Rec => { try { return JSON.parse(r.stdout.trim().split('\n').filter(Boolean).at(-1) ?? '{}') as Rec; } catch { return {}; } };
const tailOf = (r: ActResult): string => (r.stderr || r.stdout).trim().split('\n').filter(Boolean).at(-1)?.slice(0, 200) ?? `exit ${r.status}`;
/** Where a row's machine is, by the row itself: the offer of that name may have left the policy or moved to another place since. */
const rowOffer = (pol: SpotPolicy, w: SpotWorker): SpotOffer => ({ ...(o => o?.provider === w.provider ? o : {})(offerById(pol, w.offerId)),
  id: w.offerId, provider: w.provider, region: w.region, zone: w.zone, type: w.type, market: w.market }) as SpotOffer;
export const offerById = (pol: SpotPolicy, id: string): SpotOffer | undefined => [...pol.offers, pol.drillOffer, ...pol.replaceOffers].find(o => o.id === id);
/** A failed step says why in its last line; what it did before stands at the front. Both stay when the text is too long. */
const bothEnds = (text: string): string => text.length <= 300 ? text : `${text.slice(0, 90)} … ${text.trimEnd().slice(-207)}`; // not-policy: length of one ledger field
const setState = (w: SpotWorker, s: SpotState, now: Date, why?: string): void => {
  if (w.state === 'ready' && s !== 'ready') {
    w.readyAt ??= w.stateAt;
    w.leftReadyAt = now.toISOString();
  } else if (s === 'ready' && w.state !== 'ready') {
    w.readyAt = now.toISOString();
    delete w.leftReadyAt;
  }
  w.state = s; w.stateAt = now.toISOString();
  if (why) w.why = bothEnds(why);
};
const kstStamp = (d: Date): string => kstDay(d).slice(5).replace('-', '') + new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hour12: false }).format(d).replace(':', '');
export const spotHostName = (o: SpotOffer, now: Date, salt = Math.random().toString(36).slice(2, 6)): string => `${o.market === 'spot' ? 'spot' : 'fixed'}-${o.provider}-${kstStamp(now)}-${salt}`;

function meterRow(d: SpotDeps, w: SpotWorker, action: 'start' | 'stop', reason: string): void {
  d.meter({ ts: d.now.toISOString(), host: w.host, provider: w.provider, instanceId: w.instanceId ?? '', instanceType: w.type, action, result: 'confirmed',
    hourlyUsd: w.hourlyUsd, market: w.market, reason, source: 'guardian-spot' });
}
function closeCost(w: SpotWorker, now: Date): void {
  if (w.endedAt) return;
  w.endedAt = now.toISOString();
  w.costUsd = Math.round(w.hourlyUsd * Math.max(0, minutesBetween(now, parseTs(w.launchedAt) ?? now)) / 60 * 10000) / 10000;
}

function reviewOnDemand(d: SpotDeps, fleet: SpotFleet, sampled: Map<string, number>) {
  let budget: ReturnType<typeof fixedBudget> | undefined;
  if (!d.worldLedgerPath) return { onDemandReviews: 0, budget };
  const day = kstDay(d.now);
  const at = d.now.toISOString();
  const burstWorkers = new Set(fleet.workers.filter(w => live(w) && disposable(w)).map(w => w.host));
  // Older fixed VM rows lack an explicit schedule. The fresh roster identifies running
  // fixed machines by host table membership, including those temporarily under a manual-start lease.
  const roster = readJson<{ ts: string; vms: OnDemandVm[] } | null>(join(d.root, 'vm-roster', 'snapshot.json'), null);
  const observedAt = parseTs(roster?.ts);
  const age = observedAt ? minutesBetween(d.now, observedAt) : Infinity;
  const rosterFresh = !!roster && age >= 0 && age <= d.policy.launchWhen.maxFactAgeMin;
  // A stale or unreadable roster is not an empty fleet. Keep the last fresh observation so a stopped fixed VM stays stopped.
  const remembered = readJson<{ ts?: string; vms?: OnDemandVm[] } | null>(join(dirOf(d), 'on-demand-roster.json'), null);
  const carried = remembered?.vms?.filter((v): v is OnDemandVm => !!v && typeof v === 'object' && typeof v.host === 'string' && typeof v.status === 'string') ?? [];
  const fresh = rosterFresh ? roster.vms ?? [] : carried;
  if (rosterFresh) writeJson(join(dirOf(d), 'on-demand-roster.json'), { ts: roster.ts, vms: fresh });
  const fixed = new Set(fresh.filter(v => v.status === 'running' && v.inMap && !v.protect).map(vmHost));
  const rates = onDemandRates(d.ratesTsv());

  let reviewed = 0;
  const written = decideWorldEvents(d.worldLedgerPath, events => {
    const seenToday = new Set(events.flatMap(e => e.event === 'world-on-demand-review' && e.day === day ? [e.host] : []));
    const hosts = new Map<string, FixedHost & { fixedVm: boolean; excluded: boolean }>();
    for (const actor of foldWorld(events, d.now).actors) {
      if (actor.kind !== 'host' && actor.kind !== 'vm') continue;
      const host = actor.host ?? actor.id.replace(/^(host|vm):/u, '');
      // The fixed VM declaration and its host observation may share a host key.
      const fields = { ...actor.meta, ...(actor.wake === 'always' && actor.meta.alwaysOn === undefined ? { alwaysOn: true } : {}) };
      const inactive = actor.declaredState === 'off' || ['retired', 'removed'].includes(String(actor.meta.registryState))
        || actor.meta.preemptible === true || actor.meta.market === 'spot';
      const prior = hosts.get(host);
      hosts.set(host, {
        createdAt: prior?.createdAt ?? actor.createdAt,
        inactive: prior?.inactive === true || inactive || burstWorkers.has(host),
        meta: { ...prior?.meta, ...fields },
        fixedVm: prior?.fixedVm === true || actor.kind === 'vm' || actor.meta.paid === true || fixed.has(host),
        excluded: prior?.excluded === true || inactive || actor.meta.kind === 'service',
      });
    }

    const reviews: WorldOnDemandReviewEvent[] = [];
    for (const [host, { meta, fixedVm, excluded }] of hosts) {
      if (!host || !fixedVm || excluded || burstWorkers.has(host) || seenToday.has(host)) continue;
      if (meta.alwaysOn !== true && (meta.alwaysOn === false || !fixed.has(host))) continue;
      const evidence = meta.justification as Partial<NonNullable<WorldOnDemandReviewEvent['justification']>> | undefined;
      const { workKind, spotUnfitReason, reviewDate } = evidence ?? {};
      const parsed = typeof reviewDate === 'string' && /^\d{4}-\d{2}-\d{2}$/u.test(reviewDate) ? parseTs(reviewDate) : null;
      const justification = typeof workKind === 'string' && workKind.trim()
        && typeof spotUnfitReason === 'string' && spotUnfitReason.trim()
        && parsed?.toISOString().slice(0, 10) === reviewDate && reviewDate
        ? { workKind, spotUnfitReason, reviewDate } : null;
      const keep = justification !== null && justification.reviewDate > day;
      reviews.push({ event: 'world-on-demand-review', at, by: d.policy.report.from, host, day,
        decision: keep ? 'keep' : 'drain-proposal', justification,
        reason: keep ? 'Measured spot-unfit justification current'
          : justification ? 'Justification review date due or expired; OP approval required' : 'Justification missing or incomplete; OP approval required' });
    }
    const seen = new Map(fresh.map(v => [vmHost(v), v]));
    if (!rosterFresh) {
      // The last snapshot can omit a host the ledger still prices. Absence is not a new status.
      for (const e of [...events].reverse()) {
        if (e.event !== 'guardian-fixed-vm' || seen.has(e.host) || e.decision === 'end') continue;
        seen.set(e.host, { host: e.host, status: 'running', type: e.instanceType ?? undefined, hourlyUsd: e.hourlyUsd, inMap: true, protect: false, provider: 'ledger' });
      }
    }
    const rosterAt = rosterFresh ? at : remembered?.ts && parseTs(remembered.ts) ? remembered.ts : null;
    budget = fixedBudget(events, hosts, seen, rates, sampled, d.now, d.policy.report.from, { fresh: rosterFresh, at: rosterAt });
    reviewed = reviews.length;
    const existingKinds = new Set(events.flatMap(e => e.event === 'world-spot-work-review' && e.day === day ? [e.workKind] : []));
    const hostClasses = new Map<string, 'spot' | 'fixed' | 'local' | 'unknown'>();
    for (const [host, value] of hosts) {
      const tags = Array.isArray(value.meta.tags) ? value.meta.tags : [];
      hostClasses.set(host, value.meta.preemptible === true || value.meta.market === 'spot' || tags.includes('billing:spot')
        ? 'spot' : value.fixedVm ? 'fixed' : value.meta.paid === false ? 'local' : 'unknown');
    }
    for (const w of fleet.workers) hostClasses.set(w.host, w.market === 'spot' ? 'spot' : 'fixed');
    const fixedOnly = [...events, ...reviews].flatMap(e => e.event === 'world-on-demand-review' && e.day === day && e.decision === 'keep' && e.justification
      ? [{ workKind: e.justification.workKind.slice(0, 1000), reason: e.justification.spotUnfitReason.slice(0, 1000), reviewDate: e.justification.reviewDate }] : []);
    const workRows = existingKinds.size === 6 ? [] : spotWorkReviewRows({ at, day, by: d.policy.report.from,
      conductorDir: d.conductorDir, stateRoot: d.stateRoot, hosts: hostClasses, fixedOnly }).filter(row => !existingKinds.has(row.workKind));
    return [...reviews, ...budget.rows, ...workRows];
  });
  // One job per server without a price, on the day it is first seen. Its cost is guessed meanwhile, so nothing waits for the answer.
  const guess = budget?.facts.fixedGuessUsd;
  if (written) for (const row of budget?.rows ?? []) if (row.decision === 'unknown-cost-breach')
    d.post?.(d.policy.report.from, d.policy.report.to, `Price missing: ${row.host} (${row.instanceType ?? 'type unknown'}). ${guess ? `Counted at $${guess}/h, the dearest fixed server we know.` : 'No fixed price is known at all.'} Add its type to cloud-rates.tsv.`);
  return { onDemandReviews: written ? reviewed : 0, budget };
}

// Forecast in job slots. A desk ask and its stage snapshot describe the same shortage.
// Debit relay room once in policy order, before rounding to whole workers.
function handDemand(d: Pick<SpotDeps, 'handSnapshot' | 'now' | 'policy'>) {
  if (!d.handSnapshot) return null;
  const snap = readJson<{ at: string; desired: number; handHosts: string[] | null } | null>(d.handSnapshot, null);
  const at = parseTs(snap?.at);
  if (!snap || !at || at > d.now || minutesBetween(d.now, at) > d.policy.launchWhen.maxFactAgeMin ||
      !Array.isArray(snap.handHosts) || !snap.handHosts.every(h => typeof h === 'string') || !Number.isSafeInteger(snap.desired)) return null;
  return { hosts: snap.handHosts, gap: Math.max(0, snap.desired - snap.handHosts.length) };
}

/** Goals each server would still take now, as the placing door wrote it into the server's own row (kit/fleet-conductor/body-room). The lease ledger read
 *  here at first holds no capacity any more: it answered «no seat» for every server (1 Jan 15:21). No answer at all = unread. */
function goalSeats(d: SpotDeps): Record<string, number> | null {
  try {
    const seats = d.goalSeats?.();
    if (seats && Object.keys(seats).length) return seats;
    if (seats) event(d, { kind: 'goal-seats-unread', why: 'no server has a fresh answer of the placing door' });
  } catch (error) { event(d, { kind: 'goal-seats-unread', why: String(error).slice(0, 200) }); }
  return null;
}

function fullBrainSpots(d: SpotDeps, fleet: SpotFleet, stage: string): number {
  let hosts: ReturnType<NonNullable<SpotDeps['brainHosts']>> = [];
  let placed: Record<string, number> | null = null;
  try { hosts = d.brainHosts?.(stage) ?? []; } catch { /* missing observations must not buy */ }
  try { placed = placedWork(d); } catch { /* unknown */ }
  const byHost = new Map(hosts.map(h => [h.host, h]));
  return new Set(fleet.workers.filter(w => {
    if (!live(w) || w.stage !== stage) return false;
    const host = byHost.get(w.host);
    const bodies = Math.max(host?.active ?? 0, placed?.[w.host] ?? 0);
    const cap = host?.capacity;
    return typeof cap === 'number' && Number.isFinite(cap) && cap > 0 && bodies >= cap;
  }).map(w => w.host)).size;
}

async function forecastStages(d: SpotDeps, slots: StageSlots, rows: readonly CapRow[], base: SpotDemand | null, fleet: SpotFleet, gateMin: number, capacity: ReturnType<typeof readSpotAsk>, reservedSlots: number, hands: number, blocked: readonly string[]): Promise<SpotDemand & { plan: ForecastRow[] }> {
  // Desk and repair reads have independent freshness and admission checks.
  const snapshotUnreadable = !slots?.stages || !Object.keys(slots.stages).length;
  if (snapshotUnreadable) {
    event(d, { kind: 'forecast-unreadable', why: 'No fresh stage snapshot' });
    if (capacity?.stage) capacity = null; // A tagged capacity ask still needs a readable stage snapshot.
  }
  const pol = d.policy;
  const width = pol.demand.slotsPerWorker;
  const plan: ForecastRow[] = [];
  const measuredStages: string[] = [];
  let room: RelayRoom | undefined;

  for (const { stage, on } of pol.demand.stages) {
    if (!on || blocked.includes(stage)) continue;
    const st = slots?.stages?.[stage];
    const brain = stage === 'impl' || stage === 'review';
    const fresh = st && !st.localUnknown && st.blocked !== 'no-signal' &&
      (st.signalAgeMin === undefined || (st.signalAgeMin >= 0 && st.signalAgeMin <= pol.launchWhen.maxFactAgeMin));
    const lane = fresh ? demandExtra({ stages: { [stage]: st } }, pol, gateMin) : null;
    // FLEET-DEMAND-ONE-COUNT (12-22 13:29 «impl 0/3817»): the fleet conductor's own count is the implementation demand. The hand queue is
    // the same board counted again (837 cells twice · 1,646 held by a coordinator), so it is read only where no conductor runs.
    const fleetCount = stage === 'impl' && !!d.conductorDir;
    let forecast = fleetCount ? 0 : (lane?.extra ?? 0) * width;
    if (!fleetCount && fresh && typeof st.queueDepth === 'number') {
      const queueOnly = (stage === 'test' || stage === 'pregate') && st.localRoom !== undefined && st.kpi?.waitPerSlot == null;
      if (brain || queueOnly) forecast = Math.max(0, st.queueDepth - (st.localRoom ?? 0));
      else if (st.localRoom === undefined && st.kpi?.waitPerSlot === undefined) forecast = st.queueDepth;
      else forecast = Math.min(forecast, st.queueDepth);
    }
    const askSlots = capacity?.stage === stage && !st?.localUnknown ? Math.max(0, capacity.extra) * width : 0;
    // Queue and convergence describe the same hand lane. The conductor ask overlaps its repair queue.
    // Add the two lanes before charging the shared relay, preserving the repair proof limit.
    // The conductor ledger is independent of the hand KPI. Subtract only local ta-launch room.
    const local = st?.fleetRoom ?? st?.localRoom;
    // The conductor's `placeable` already means «only a machine is missing». Without a fresh one, count its ledger and subtract local room.
    // It counts once a round, and a round takes 31 to 51 min. Taken for old after 25, 77 waiting goals read as none and a machine made for
    // them went back 9 min after it was ready (12-23).
    const counted = fleetCount ? placeableGoals(d.conductorDir!, d.now, pol.launchWhen.placeCountMaxAgeMin) : null;
    const repairs = counted?.repairs ?? base?.repairs ?? 0;
    const waiting = counted ? counted.waiting : stage === 'impl' && !st?.localUnknown && local !== undefined && Number.isFinite(local) && local >= 0
      ? Math.max(0, (base?.waiting ?? 0) - local) : 0;
    const handSlots = stage === 'impl' && !fleetCount ? Math.max(forecast, hands) : 0;
    forecast = fleetCount ? waiting + repairs : stage === 'impl' ? handSlots + Math.max(askSlots, waiting + repairs) : Math.max(forecast, askSlots);
    const deskLane = stage === 'test' ? 'test-run' : stage;
    if (!brain && rows.length) {
      const ask = deskAsk(rows.filter(r => r.type !== 'request' || r.lane === deskLane), d.now, pol);
      if (ask && (ask.sustained || lane?.extra)) {
        const askedAt = ask.needAskedAt ?? [...rows].reverse().find(r => r.type === 'request' && r.lane === deskLane && r.kind === 'scale-up')?.at;
        const ready = fleet.workers.filter(w => w.stage === stage && disposable(w) && askedAt && readyAtAsk(w, parseTs(askedAt), false)).length;
        forecast = Math.max(forecast, (ready + ask.workers) * width);
      }
    }
    // Scheduled pregates share the lane with live requests. A repeat tick must not add the ready pool again.
    if (stage === 'pregate') forecast = Math.max(forecast, reservedSlots);
    // The positive-only plan omits a measured zero as well as unknowns.
    if (fresh && Number.isFinite(forecast) && (Number.isFinite(st.queueDepth) || Number.isFinite(st.kpi?.waitPerSlot))) measuredStages.push(stage);
    if (!Number.isFinite(forecast) || forecast <= 0) continue;
    let servable = forecast;
    let freeSeats = 0;
    let reason: string | undefined;
    if (brain) {
      if (!room) {
        try { room = await d.relayRoom?.(); } catch { /* unavailable */ }
      }
      room ??= { slots: 0, reason: 'Relay unavailable' };
      // Only targets that actually receive a direct login can run without HQ relay; the rest are bounded by relay sessions.
      const direct = stage === 'impl' && Number.isSafeInteger(room.directSlots) ? Math.max(0, room.directSlots!) : 0;
      const available = Number.isSafeInteger(room.slots) ? Math.max(0, room.slots) : 0;
      const reviewerRoom = st?.room ?? available;
      const upstream = stage === 'review' ? Math.min(available, Number.isSafeInteger(reviewerRoom) ? Math.max(0, reviewerRoom) : 0) : available;
      freeSeats = direct + upstream;
      servable = Math.min(forecast, freeSeats);
      if (servable < forecast) reason = room.reason ?? (upstream < available ? 'Reviewer capacity' : 'Relay capacity');
      room = { ...room, slots: available };
    }
    let workers = Math.ceil(servable / width);
    if (stage === 'impl' && repairs) {
      // Keep the proof worker limit for repair-only demand, even when fresh placeable has repairs without ledger repairs.
      const hosts = d.launchHosts?.() ?? [];
      const eligible = fleet.workers.some(w => w.transport !== 'gateway' && w.market === 'spot' && w.state === 'ready' && !w.quarantineRetiring && hosts.includes(w.host));
      const repairCap = base?.repairWorkers && base.repairWorkers > 0
        ? base.repairWorkers
        : (eligible ? Math.min(pol.fleet.maxWorkers, Math.ceil(repairs / width)) : 1);
      const fleetLimit = repairCap * width;
      workers = Math.min(workers, Math.ceil((handSlots + waiting + fleetLimit) / width));
    }
    if (brain && room) {
      const direct = stage === 'impl' && Number.isSafeInteger(room.directSlots) ? Math.max(0, room.directSlots!) : 0;
      room.slots -= Math.min(Math.max(0, servable - direct), workers * width);
    }
    if (brain) {
      const full = fullBrainSpots(d, fleet, stage);
      workers += full;
      const budget = stageDailyDeny(fleet, pol, d.now, Math.min(...pol.offers.map(o => o.maxHourlyUsd)));
      const limit = budget ?? (workers > pol.fleet.maxWorkers ? `Fleet limit ${pol.fleet.maxWorkers}` : reason ?? (servable < forecast ? 'Free seats' : 'Waiting work'));
      reason = `${limit}: ${freeSeats} free seats, ${forecast} waiting, ${full} full spots, want ${workers}`;
    }
    plan.push({ stage, forecast, servable, workers, reason, ...(brain && room ? { hqOverloaded: room.hqOverloaded } : {}), ...(stage === 'impl' && room?.health ? { relay: room.health } : {}) });
  }
  if (pol.gateway?.admin && pol.gateway.isolated_group) {
    const r = await actuateSpot(d, 'demand', '-', { transport: 'gateway', gateway: pol.gateway });
    let pending;
    try { pending = JSON.parse(r.stdout).workers; } catch { /* unavailable */ }
    if (r.status || !Number.isSafeInteger(pending) || pending < 0) event(d, { kind: 'gateway-demand-unavailable' });
    else if (pending) {
      const workers = Math.min(pending, isolatedLimit(+d.now, d.stateRoot));
      plan.unshift({ stage: 'high-risk', forecast: pending, servable: workers, workers });
    }
  }
  // nodeAct writes an absolute fleet target, including live workers. Never add it to stage reservations.
  const fleetWant = capacity && !capacity.stage && Number.isSafeInteger(capacity.extra) && capacity.extra > 0 ? capacity.extra : 0;
  const reservedWorkers = reservedSlots ? Math.ceil(reservedSlots / width) : undefined;
  return { stageLocal: true, localRoomReported: base?.stageLocal, measuredStages, plan, reservedWorkers, snapshotUnreadable, fleetWant, desk: base?.desk, extra: plan.reduce((n, r) => n + r.workers, 0),
    why: [...plan.map(r => `${r.stage} ${r.servable}/${r.forecast}`), ...(fleetWant ? [`KPI fleet target ${fleetWant}`] : [])].join(' · ') || 'No servable demand',
    tscDemand: base?.tscDemand || (plan.some(r => ['land', 'pregate', 'tsc'].includes(r.stage)) ? true : undefined),
    minMemGb: base?.minMemGb };
}

// Share the same fresh pane census with idle detection and the final drain check.
function placedWork(d: SpotDeps, completed?: Record<string, string>) {
  const batches = d.placedBatches?.(completed);
  if (!batches) return null;
  const placed = { ...batches };
  for (const host of handDemand(d)?.hosts ?? []) placed[host] = (placed[host] ?? 0) + 1;
  return placed;
}

function readSpotWork(d: SpotDeps) {
  let deskRead: Record<string, number> | null = null;
  const deskCompletedAt: Record<string, string> = {};
  let deskQueued: number | undefined, deskChecksQueued: number | undefined, deskChecksForRoom: number | undefined;
  let jobs: ReturnType<NonNullable<SpotDeps['deskJobs']>> = [];
  const booked = new Set<string>();
  try {
    if (d.deskJobs) {
      jobs = d.deskJobs();
      const running: Record<string, number> = {};
      deskQueued = deskChecksQueued = deskChecksForRoom = 0;
      let waits: ReadonlyMap<string, string> | null = null;
      try { waits = d.deskWaits?.() ?? null; } catch (error) { event(d, { kind: 'desk-waits-unread', why: String(error).slice(0, 200) }); }   // unread = every one counts
      const noMachine = (key?: string) => !!key && (d.policy.demand.deskWaitsNoMachine ?? []).some(text => waits?.get(key)?.startsWith(text));
      for (const job of jobs) {
        if (job.status === 'queued') { deskQueued++; if (job.kind !== undefined && d.policy.demand.deskCheckKinds.includes(job.kind)) deskChecksQueued++; }
        if (job.status === 'queued' && job.kind !== undefined && d.policy.demand.deskCheckKinds.includes(job.kind) && !noMachine(job.key)) deskChecksForRoom++;
        if (job.kind === 'pregate-light' && job.params?.head && ['queued', 'running', 'done'].includes(job.status))
          booked.add(job.params.pr + '/' + job.params.head.toLowerCase());
        // SPOT-IDLE-DESK-EXEC-HOST (12-17 11:0x live): `host` is where the job EXECUTES (the spot) · `runner.host` is the desk machine
        // that launched it. Reading runner first booked every spot job under the desk host, so a spot running sim-scene/e4 read
        // «no desk job» → idle-retired mid-run (02:01Z: 11 retired · test-run userns room 0 · 113 queued).
        const host = job.host ?? job.runner?.host;
        if (!host) continue;
        if (job.status === 'running') running[host] = (running[host] ?? 0) + 1;
        const ended = parseTs(job.endedAt ?? (job.status === 'done' ? job.updatedAt : undefined));
        if (ended && ended <= d.now && ended > (parseTs(deskCompletedAt[host]) ?? new Date(0))) {
          deskCompletedAt[host] = ended.toISOString();
        }
      }
      deskRead = running;
    } else {
      deskRead = d.deskRunning?.() ?? null;
    }
  } catch { deskRead = null; }
  const latest = new Map<string, { at: string; outcome: string }>();
  for (const row of loadOnboardLedger(d.root)) {
    const at = parseTs(row.at);
    if (at && at <= d.now && at >= (parseTs(latest.get(row.host)?.at) ?? new Date(0))) latest.set(row.host, row);
  }
  const failedJoinAt = Object.fromEntries([...latest].filter(([, r]) => r.outcome === 'incident').map(([host, r]) => [host, r.at]));
  const batchCompletedAt: Record<string, string> = {};
  return { failedJoinAt, batchCompletedAt, leases: d.leases(), desk: deskRead, deskCompletedAt, deskQueued, deskChecksQueued, deskChecksForRoom, booked, jobs,
    placed: (() => { try { return placedWork(d, batchCompletedAt); } catch { return null; } })() };
}

/** SPOT-FACTS-IN-A-MINUTE: no machine holds the round. Work still open at `until` goes on by itself, and the round goes on with what it has. */
async function byThen(d: SpotDeps, until: number, what: string, work: Promise<unknown>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  // why: the longest one round waits for machines to answer
  const late = new Promise<true>(resolve => { timer = setTimeout(resolve, Math.max(0, until - performance.now()), true); });
  const over = await Promise.race([work.then(() => false), late]).finally(() => clearTimeout(timer));
  if (over) { work.catch(() => { /* its own event says so, or the next round asks again */ }); event(d, { kind: 'facts-late', what }); }
}

export async function nodeFacts(d: SpotDeps, scale = false): Promise<Out> {
  const until = performance.now() + d.policy.launchWhen.factsS * 1000;
  const fleet = loadFleet(d.root);
  const cand = readJson<{ ts?: string; candidates?: Array<{ action: string; allowed: boolean }>; pressure?: { on: boolean; sustained: boolean; why: string } } | null>(
    join(d.root, d.policy.launchWhen.autoscaleDir, 'candidates.json'), null);
  const autoscale = cand?.ts && cand.pressure ? { at: cand.ts, pressureOn: cand.pressure.on, sustained: cand.pressure.sustained, why: cand.pressure.why,
    onDemandStartAllowed: (cand.candidates ?? []).some(c => c.action === 'start' && c.allowed) } : null;
  const samples = existsSync(join(d.root, 'vm-roster', 'samples.jsonl')) ? readFileSync(join(d.root, 'vm-roster', 'samples.jsonl'), 'utf8') : '';
  const load: Record<string, number | null> = {}, byHand: Record<string, number | null> = {}, answered: string[] = [];
  let rosterPol: ReturnType<typeof loadVmRosterPolicy> | null = null;
  await Promise.all(fleet.workers.filter(w => w.state === 'ready').map(async w => {
    if (w.transport === 'gateway') {
      const r = await actuateSpot(d, 'heartbeat', w.host, transportArgs(d.policy, w));
      const status = lastJson(r);
      load[w.host] = r.status === 0 && status.ready === true && typeof status.load === 'number' ? status.load : null;
      if (load[w.host] !== null) answered.push(w.host);
      return;
    }
    const r = d.resAsync ? await d.resAsync('signal', w.host, 'spot-workers') : d.res('signal', w.host, 'spot-workers');
    const lines = r.stdout.split('\n'); const l1 = Number(lines[0]?.split(/\s+/)[0]); const n = Number(lines[1]);
    load[w.host] = r.status === 0 && Number.isFinite(l1) && n > 0 ? l1 / n : null;
    if (load[w.host] !== null) answered.push(w.host);
    const marks = r.status === 0 ? /^hand-work (\d+)$/m.exec(r.stdout)?.[1] : undefined;
    byHand[w.host] = marks === undefined ? null : Number(marks);
    try { rosterPol ??= loadVmRosterPolicy(); const s = parseWorkSignal(r.stdout, rosterPol); if (s?.busy && load[w.host] !== null) load[w.host] = Math.max(load[w.host]!, 1); } catch { /* load only */ }
  }));
  returnToRegistry(d, answered);
  await byThen(d, until, 'hq-direct', admitHqDirect(d, fleet, answered));
  // SPOT-IDLE-BY-DESK-JOBS: a ready spot running desk jobs is busy (load ≥ 1) — the idle rule must not read an I/O-bound job as idle
  const { booked, jobs, ...work } = readSpotWork(d);
  // A check started by hand on the spot is work like any desk job. A spot whose marks could not be read is held as working and named in the
  // facts: «not read» is not «no work» (max_life_h still ends it).
  const handUnread = Object.keys(byHand).filter(host => byHand[host] === null);
  for (const [host, n] of Object.entries(byHand)) if (n !== 0) {
    if (work.desk) work.desk[host] = (work.desk[host] ?? 0) + (n ?? 1);
    // With the desk unread the load alone decides, so it must carry the same fact: unread marks = no load reading, live marks = busy.
    load[host] = n === null ? null : load[host] === null ? null : Math.max(load[host]!, 1);
  }
  const deskRead = work.desk;
  for (const host of Object.keys(load)) if ((deskRead?.[host] ?? 0) > 0 && load[host] !== null) load[host] = Math.max(load[host]!, 1);
  let slots: StageSlots = null;
  let measuredGateMin: number | null | undefined;
  let rows: readonly CapRow[] = [];
  try { measuredGateMin = d.gateMinutes?.(); } catch { /* policy fallback */ }
  const gateMin = measuredGateMin ?? d.policy.demand.gateTime.fallbackMin;
  try { rows = d.deskRows?.() ?? []; } catch { /* no desk signal */ }
  try {
    slots = structuredClone(d.stageSlots?.() ?? null);
    if (slots?.stages && Object.values(slots.stages).some(row => !row || typeof row !== 'object')) slots = null;
    if (slots?.at) {
      const age = minutesBetween(d.now, parseTs(slots.at) ?? new Date(0));
      if (age < 0 || age > d.policy.launchWhen.maxFactAgeMin) slots = null;
    }
  } catch { slots = null; }
  if (slots?.at) {
    const at = parseTs(slots.at);
    const age = at ? minutesBetween(d.now, at) : Infinity;
    for (const stage of Object.values(slots.stages ?? {})) {
      if (typeof stage.signalAgeMin === 'number') stage.signalAgeMin += age;
    }
  }
  const capacity = readSpotAsk(d.root, d.now);
  const sampled = new Map<string, number>();
  const spent = monthSpendUsd(samples, d.rosterSampleMin(), d.now, new Set(monthWorkers(fleet, d.now).map(w => w.host)), sampled);
  const { onDemandReviews, budget } = reviewOnDemand(d, fleet, sampled);
  const other = d.runRateUsd?.(budget?.active, d.now);
  // The pace adds every live machine of the fleet list by itself, so a fixed server that stands there is not added here once more
  // (1 Jan: 12220634 was in both, 414 USD too much on the month).
  const listed = new Set(fleet.workers.filter(live).map(w => w.host));
  const fixedRate = [...budget?.hourly ?? []].reduce((sum, [host, usd]) => sum + (listed.has(host) ? 0 : usd), 0);
  // A server without a price is in fixedHourlyUsd at our dearest known price. Only a fleet with no known price at all has no pace.
  const runRateUsd = other == null || (budget?.facts.fixedCostBreaches.length && !budget.facts.fixedGuessUsd) ? null : other + fixedRate;
  const facts: SpotFacts = { at: d.now.toISOString(), autoscale, monthSpendUsd: spent + (budget?.missingUsd ?? 0),
    ...budget?.facts, load, ...work, ...(handUnread.length ? { handUnread } : {}),
    demand: withDeskAsk(withCapacityAsk(demandExtra(slots, d.policy, gateMin), capacity), deskAsk(rows, d.now, d.policy)), runRateUsd, hoursLeft: paceHours(d.now, readBurstUntil(d.root, d.policy)), spotMonthUsd: spotMonthUsd(fleet, d.now),
    phase: (() => { const h = d.hqPaid?.(); return h === undefined || h === null ? null : h ? 'hq_on_cloud' : 'hq_local'; })(),
    step: (() => { const l = readJson<StepdownLedger | null>(join(dirOf(d), 'stepdown.json'), null); return l && d.policy.stepdown ? d.policy.stepdown.steps.find(s => s.step === l.step) ?? null : null; })(),
    worldHosts: (() => { try { return d.worldHosts?.() ?? null; } catch { return null; } })(),
    readinessReplace: (() => { try { return d.readinessReplace?.() ?? null; } catch { return null; } })(),
    seats: goalSeats(d),
  };
  const dm = d.policy.demand;
  const { pending, unread } = reservedPregates(d.root, d.now, dm.reservationLeadMin, dm.reservationGraceMin, booked);
  if (unread.length) event(d, { kind: 'reservation-unread', unread });
  let reservedSlots = 0;
  // Match forecastStages: unknown room holds only the lane supplying this forecast.
  const pregate = slots?.stages?.pregate;
  const roomLane = pregate?.localUnknown || pregate?.localRoom !== undefined ? pregate : slots?.stages?.land;
  if (pending && !roomLane?.localUnknown && dm.stages.some(s => s.on && s.stage === 'pregate')) {
    // Absolute target, shared with desk and stage demand. Never add the ready pool again on a later tick.
    const { loadCapacityPolicy } = await import('../kit/gate-desk/live.js');
    const capacity = loadCapacityPolicy();
    const minutes = measuredGateMin ?? capacity.estDefaultMin['pregate-light'];
    const target = capacity.targetWaitMin['pregate-light'];
    const local = Math.max(0, roomLane?.localRoom ?? 0);
    const need = Math.ceil(pending * minutes / target) - local;
    if (Number.isFinite(need) && need > 0) reservedSlots = Math.min(need, d.policy.fleet.maxWorkers * dm.slotsPerWorker);
  }
  await byThen(d, until, 'keys', renewSpotKeys(d));
  const repair = await reconcileRepair(d);
  if (repair) {
    const base = facts.demand ?? { extra: 0, why: 'no stage demand' };
    facts.demand = { ...base, ...repair, why: `${base.why} · fleet repairs ${repair.repairs} → ${repair.repairWorkers} spot(s)` };
  }
  const hands = handDemand(d)?.gap ?? 0;
  const asked = (lane: string) => {
    const ask = deskAsk(rows.filter(r => r.type !== 'request' || r.lane === lane), d.now, d.policy);
    return ask?.standing?.slots ?? (ask?.workers ?? 0) * dm.slotsPerWorker;
  };
  const asks = { pregate: asked('pregate'), test: asked('test-run') };
  facts.capabilityDemand = publishCapabilityDemand(d, { slots, hands, pending, gateMin, jobs, asks });
  // The machine lifecycle fallback also reads this cloned snapshot directly.
  for (const source of facts.capabilityDemand.blocked) if (slots?.stages) delete slots.stages[source];
  if (d.stageSlots || reservedSlots) {
    const demand = checksForRoomOnly(await forecastStages(d, slots, rows, facts.demand ?? null, fleet, gateMin, capacity, reservedSlots, hands, facts.capabilityDemand.blocked), facts, d.policy);
    const families = new Set(fleet.workers.filter(w => w.state === 'ready')
      .map(w => offerById(d.policy, w.offerId)?.imageFamily).filter((f): f is string => !!f));
    facts.provenImages = [...families].filter(f => readHandProof(d, f)?.imageFamily === f);
    facts.demand = demand;
    for (const row of demand.plan) event(d, { kind: 'spot-forecast', ...row, ...(row.stage === 'impl' ? { hands } : {}) });
  }
  if (d.conductorDir && (d.policy.demand.warmReserveMax ?? 4) > 0) {
    let seats = 0;
    try { seats = (await d.relayRoom?.())?.slots ?? 0; } catch { /* unknown room cannot authorize a purchase */ }
    facts.warmReserve = observeWarmReserve(d.conductorDir, fleet, d.policy, d.now, seats);
    if (facts.warmReserve) event(d, { kind: 'warm-reserve-observed', ...facts.warmReserve, freeSeats: seats });
  }
  const warm = readJson<WarmState | null>(join(dirOf(d), 'warm.json'), null);
  if (warm?.expires && (d.warmEnabled ?? warmPolicy(d.stateRoot).enabled) === true) reserveWarm(facts, warm, +d.now);
  if (rows.length && scale) {
    const { activeRefusals } = await import('../kit/gate-desk/live.js');
    const latest = new Map(rows.flatMap(r => r.type === 'request' && r.kind === 'scale-up' ? [[r.lane, r.id] as const] : []));
    const streaks = activeRefusals(rows, +d.now);
    facts.refusalIds = streaks.map(s => s.requestId);
    facts.refusalPurposes = Object.fromEntries(streaks.map(s => [s.purpose, s.requestId]));
    facts.refusedDemand = streaks.filter(s => latest.get(s.lane) === s.requestId).map(s => s.requestId);
  }
  writeJson(join(dirOf(d), 'facts.json'), facts);
  if (scale && d.machineScale)
    (await import('./machine-scale.js')).queueScale(d.machineScale.stateRoot, slots, facts);
  return { outcome: 'ok', workers: fleet.workers.filter(live).length, pressure: autoscale?.pressureOn ?? null, onDemandReviews };
}

/** Read explicit off transitions from the host registry ledger. Discovery and inferred off do not authorize termination. */
function spotOffDeclarations(d: SpotDeps, fleet: SpotFleet): Map<string, string> {
  const ids = new Map(fleet.workers.filter(w => live(w) && w.market === 'spot').flatMap(w =>
    [`host:${w.host}`, `vm:${w.host}`].map(id => [id, w.host] as const)));
  if (!d.worldLedgerPath || !ids.size) return new Map();
  const off = new Map<string, { host: string; at: string }>();
  for (const e of readResourceLedgerShared(d.worldLedgerPath)) {
    if (e.event !== 'world-actor' || e.actor.mode !== 'owner' || !e.actor.declaredState) continue;
    const host = ids.get(e.actor.id);
    if (!host || (e.actor.kind !== 'host' && e.actor.kind !== 'vm') || (e.actor.host && e.actor.host !== host)) continue;
    if (e.actor.declaredState === 'off') {
      if (!off.has(e.actor.id)) off.set(e.actor.id, { host, at: e.at });
    } else off.delete(e.actor.id);
  }
  return new Map([...off.values()].map(({ host, at }) => [host, at]));
}

function dueQuarantine(d: SpotDeps, fleet: SpotFleet): SpotWorker[] {
  if (!fleet.workers.some(w => live(w) && (w.quarantineRunning || w.quarantineRetiring))) return [];
  const off = spotOffDeclarations(d, fleet);
  const rounds = readHeldRounds(dirOf(d));
  return fleet.workers.filter(w => {
    if (!live(w) || !disposable(w) || restsNow(rounds, w.host, d.now, d.policy.retireCheck)) return false;
    if (w.quarantineRetiring) return true;
    const observed = w.quarantineRunning;
    if (!observed || off.get(w.host) !== observed.offAt) return false;
    const since = parseTs(observed.since);
    const seen = parseTs(observed.seenAt);
    return !!since && !!seen && minutesBetween(seen, since) >= d.policy.fleet.quarantineRunningMin
      && minutesBetween(d.now, seen) >= 0 && minutesBetween(d.now, seen) <= d.policy.launchWhen.maxFactAgeMin;
  });
}

// The desk signs leased slots. Charge whole spot workers against the remaining ACCEL slots,
// including launches in flight. Pin the target to the ready fleet at request time across retries.
function standingPolicy(d: SpotDeps, facts: SpotFacts, fleet: SpotFleet, policy: SpotPolicy) {
  const ask = facts.demand?.desk?.standing;
  if (!ask) return { policy };
  const budget = readResBudget(undefined, d.machineScale?.stateRoot);
  const cap = policy.scaleUp.scaleSlotsMax;
  if (!budget || !Number.isSafeInteger(ask.held) || ask.held < 0)
    return { policy, deny: 'standing policy unknown' };
  const per = policy.demand.slotsPerWorker;
  // Fixed servers are not spots: seven of them used up this ceiling and no spot was launched for 50 minutes (12-22).
  const base = fleet.workers.filter(w => disposable(w) && w.state === 'ready' && Date.parse(w.stateAt) <= Date.parse(ask.at)).length;
  // SPOT-STANDING-CLAMP (12-21 18:1x KST: desk need 27 + 3 ready = 36 > 27 denied every launch for 1.5 h · 217 userns jobs ran 0):
  // an ask over the ceiling is trimmed to the workers the ceiling still holds — deny only when not one more worker fits.
  // SPOT-CEILING-HELD-FIXED: desk-leased fixed servers (ask.held) do not consume the spot ceiling.
  const wanted = base + Math.ceil(ask.slots / per);
  const target = Math.min(wanted, Math.floor(cap / per));
  if (target <= base) return { policy, deny: `scale_slots_max: ${wanted * per} > ${cap}` };
  // Roster and lease estimates overlap. Use the higher observation and add the separate spot ledger.
  facts.monthSpendUsd = Math.max(facts.monthSpendUsd, monthSpend(facts.leases, d.now, budget).estUsd);
  const usd = Math.min(budgetUsd(policy), budget.monthlyCapKrw / budget.usdKrw);
  return { policy: { ...policy, offers: policy.offers.filter(o => o.market === 'spot'),
    budget: { ...policy.budget, monthlyKrw: usd * policy.budget.krwPerUsd },
    fleet: { ...policy.fleet, maxWorkers: Math.min(policy.fleet.maxWorkers, target) } } };
}

function standingDenied(d: SpotDeps, ask: StandingAsk, why: string): void {
  const reason = why.includes('scale_slots_max') ? 'slots' : 'budget';
  const key = `guardian-spot-${reason}-${kstDay(d.now)}`;
  d.askOp?.(key, `[Guardian] Spot expansion paused for ${ask.requestIds.join(', ')} (need ${ask.slots} slots). ${why}. Please review the limit.`);
  event(d, { kind: 'standing-deny', key, why, ...ask });
}

/** STOPPED-SHUTDOWN-GOES-ON: the machine lifecycle takes a spot out of work, waits for it to be empty, and may run out of time. The spot is then «draining»
 *  under nobody's rule: 12-28 21:28 to 12-29 16:30 one stood empty and paid for. After join_timeout_min it is an ordinary shutdown again. */
export const drainStopped = (w: SpotWorker, pol: SpotPolicy, now: Date): boolean => disposable(w) && w.state === 'draining' && w.why === 'Machine lifecycle'
  && !w.burstDraining && !w.notice && !w.endedAt && minutesBetween(now, parseTs(w.stateAt) ?? now) >= pol.fleet.joinTimeoutMin;
const DEMAND_FELL = 'Stage demand fell', BURST_RETIREMENT = 'Burst retirement';
/** QUEUED-CHECKS-KEEP-SPOTS: 12-23 20:10-21:49, 16 spots were taken out as surplus while the desk's own line of light checks grew to 163. The
 *  stage numbers the plan is made from did not show it, and the desk's ask was not repeated. The line itself is read here: it keeps this many. */
const machinesForQueue = (facts: SpotFacts, policy: SpotPolicy): number => Math.ceil(((policy.fleet.leave ? facts.deskChecksForRoom : undefined) ?? facts.deskChecksQueued ?? 0) / policy.demand.slotsPerWorker);
const takesChecks = (w: SpotWorker): boolean => !!w.roles?.some(role => role === 'gate' || role === 'test');
/** BUSY-SPOT-IS-NOT-SURPLUS: demand came back while a machine was on its way out. It is still running and paid for, so it works again before
 *  another is bought, also one the machine lifecycle was ending. One that never did any work, one the cloud takes back, one past its lease or its life, and one over the day's money go on leaving. */
function returnParked(d: SpotDeps, fleet: SpotFleet, facts: SpotFacts, policy: SpotPolicy): void {
  // A draining burst worker cannot satisfy demand until it has actually returned.
  const available = { ...fleet, workers: fleet.workers.filter(w => !(w.state === 'draining' && w.burstDraining && w.why === BURST_RETIREMENT)) };
  const { unmet } = stageReservations(available, facts, policy, d.now);
  let forQueue = machinesForQueue(facts, policy) - fleet.workers.filter(w => w.state === 'ready' && takesChecks(w) && noWork(w, facts, d.now)).length;
  let waiting = policy.fleet.leave ? unseatedGoals(facts) : Infinity;
  for (const w of fleet.workers) {
    if (w.state !== 'draining' || (w.why !== DEMAND_FELL && w.why !== BURST_RETIREMENT) || !w.burstDraining || w.notice || w.endedAt || !w.instanceId || !w.roles?.length || w.quarantineRetiring
      || !live(w) || w.why === BURST_RETIREMENT && !w.firstWorkAt || supplyExpired(w, d.now) || minutesBetween(d.now, parseTs(w.launchedAt) ?? d.now) >= policy.fleet.maxLifeH * 60) continue;
    const signal = spotDrain(d.stateRoot!, w.host)?.signal;
    if (signal && signal !== 'park') continue;
    const stage = [...unmet].find(([stage, need]) => need > 0 && (stage !== 'impl' || waiting > 0) && canServe(w, stage, facts, policy))?.[0], goals = waiting > 0 ? goalsForIt(w, facts, policy) : 0;
    const queue = !stage && !goals && forQueue > 0 && takesChecks(w);
    if (!stage && !goals && !queue) continue;
    const over = stageDailyDeny(fleet, policy, d.now, 0);   // its own hours are in the day's sum already
    if (over) { event(d, { kind: 'stage-return-held', host: w.host, why: over }); continue; }
    registerSpotRow(d, w, w.roles, w.ncpu ?? null);
    endPark(d.stateRoot!, w.host);
    if (stage) unmet.set(stage, unmet.get(stage)! - 1);
    if (takesChecks(w)) forQueue--;
    waiting -= policy.demand.slotsPerWorker;
    delete w.burstDraining; delete w.parkJobs; delete w.idleSince;
    setState(w, 'ready', d.now, 'Demand came back');
    event(d, { kind: 'stage-return', host: w.host, stage: w.stage, for: stage ?? (queue ? 'waiting checks' : 'impl'), goals });
  }
}
// Reserve running bodies first. A missing stage signal or an unread work ledger cannot authorize scale-in.
function parkSurplus(d: SpotDeps, fleet: SpotFleet, facts: SpotFacts, policy: SpotPolicy) {
  const at = parseTs(facts.at);
  if (!d.stateRoot || !d.deskJobs || !facts.placed || !facts.desk ||
      !at || at > d.now || minutesBetween(d.now, at) > policy.launchWhen.maxFactAgeMin) return;
  // KEPT-SPOT-WORKS-AGAIN: a spot that was to leave and stayed is told «leave» no longer, or it takes no goal as long as it lives.
  for (const w of fleet.workers) if (w.state === 'ready' && !w.endedAt && !w.notice && !w.quarantineRetiring && !w.replacedAt
    && endStaleLeave(d.stateRoot, w.host, +d.now, policy.retireCheck.againMin * 60_000)) event(d, { kind: 'stage-return', host: w.host, stage: w.stage, for: 'it stayed: nobody has tried to return it since' });
  returnParked(d, fleet, facts, policy);
  const allocation = stageReservations(fleet, facts, policy, d.now);
  const { fleetTarget } = scaleUpInspection(fleet, facts, policy, d.now, allocation);
  // A fixed one past its date keeps its place and its work until a person says yes. An idle one is asked about here.
  const pool = fleet.workers.filter(w => (disposable(w) || supplyExpired(w, d.now) && mayEnd(w, d.stateRoot)) && live(w) && w.state !== 'draining');
  for (const w of fleet.workers) if (w.state === 'ready' && supplyExpired(w, d.now) && !mayEnd(w, d.stateRoot) && noWork(w, facts, d.now)) askToDelete(d, w);
  // A machine at work beside the plan is no surplus: scale-up counts it on top of the demand, and so does this (12-23 20:01 and 20:10: 16
  // spots, each with checks running, were taken out because the line of waiting checks had just emptied).
  const working = pool.filter(w => !allocation.reserved.has(w) && !noWork(w, facts, d.now)).length;
  let excess = newOnItsWay(fleet) ? 0 : pool.length - Math.max(policy.fleet.minWorkers, fleetTarget, (facts.demand?.extra ?? 0) + working + machinesForQueue(facts, policy));
  for (const w of pool) {
    const expired = supplyExpired(w, d.now);
    if (!expired && excess <= 0) continue;
    if (w.state !== 'ready' || !expired && (allocation.reserved.has(w) || facts.warm?.held[w.host] ||
        !w.stage || !facts.demand?.measuredStages?.includes(w.stage))) continue;
    if (!expired && (!noWork(w, facts, d.now) || inJoinGrace(w, policy, d.now) || (policy.fleet.leave ? leaveHold(w, fleet, facts, policy, d.now) : goalsForIt(w, facts, policy) > 0)
      || minutesBetween(d.now, parseTs(w.idleSince) ?? d.now) < policy.fleet.idleMin)) continue;
    // Fence placement before taking the final inventory. finish() publishes to HQ under the attempt lock.
    acceptSpotSignal(d.stateRoot, w.host, 'park', d.now.toISOString(), +d.now,
      () => unregisterBurstHost(d.root, w.host), () => {});
    w.parkJobs = d.deskJobs().flatMap(j => j.status === 'running' && j.host === w.host && j.key ? [j.key] : []);
    w.burstDraining = true;
    setState(w, 'draining', d.now, expired ? 'Supply lease expired' : DEMAND_FELL);
    event(d, { kind: 'stage-park', host: w.host, stage: w.stage, jobs: w.parkJobs });
    excess--;
  }
}

/** A desk ask written after the facts were read is met in this round, not the next one. */
function withNewestAsk(d: SpotDeps, facts: SpotFacts | null): SpotFacts | null {
  if (!facts || facts.demand?.desk || !d.deskRows) return facts;
  try { return { ...facts, demand: withDeskAsk(facts.demand ?? null, deskAsk(d.deskRows(), d.readyClock?.() ?? d.now, d.policy)) }; } catch { return facts; }
}

export function nodeGuard(d: SpotDeps): Out {
  const facts = withNewestAsk(d, readJson<SpotFacts | null>(join(dirOf(d), 'facts.json'), null));
  if (!facts) return { outcome: 'none', why: 'no facts' };
  const candidates = withFleetLock(d, (): SpotCandidate[] => {
    const fleet = loadFleet(d.root);
    const quarantined = dueQuarantine(d, fleet);
    const policy = phasePolicy(d.policy, facts.phase, facts.step);
    if (quarantined.length) {
      if (observeExpansionWork(fleet, facts, policy, d.now)) saveFleetLocked(d, fleet);
      return quarantined.map(w => ({ action: 'retire', host: w.host, allowed: true, quarantine: true,
        why: `declared off and observed running for at least ${d.policy.fleet.quarantineRunningMin} min` }));
    }
    // SPOT-LAUNCH-RESULT-LOST: such a machine works for nobody, so this round ends it whatever else waits.
    const recovery = { root: d.stateRoot ?? d.root, runs: outstandingRecovery(d.stateRoot ?? d.root) };
    const lost = fleet.workers.filter(w => launchLost(w) && !endRefused(w, policy, d.now)
      && !recoveryRetirementHold(recovery.root, recovery.runs, w, d.now, Array.isArray(facts.leases) && noWork(w, facts, d.now)));
    if (lost.length) return lost.map(w => ({ action: 'retire', host: w.host, allowed: true, lost: true, why: failureWhy(w) }));
    const scope = standingPolicy(d, facts, fleet, policy);
    parkSurplus(d, fleet, facts, scope.policy);
    const candidates = guardSpot(fleet, facts, scope.policy, d.now, costOrder(d.stateRoot,d.now), recovery);
    const first = scope.policy.fleet.firstWork;
    if (first) for (const w of fleet.workers) {
      const waited = firstWorkWait(w, facts, scope.policy, d.now);
      if (waited === null || waited < first.warnMin) continue;
      if (!w.firstWorkLateAt) event(d, { kind: 'first-work-late', host: w.host, stage: w.stage, waitedMin: Math.round(waited), retireAtMin: first.ttlMin, hourlyUsd: w.hourlyUsd, why: firstWorkGap(w, facts) });
      w.firstWorkLateAt ??= d.now.toISOString();
      // Its own clock: work may arrive after a warning that found none. It stops when the row is really out; until then every tick tries again.
      const waiting = waitingWork(facts);
      if (w.firstWorkRepairAt || !waiting.demand && !waiting.desk) continue;
      // IDLE-SPOT-WHILE-WORK-WAITS: placement is broken, not the demand. Publish the row again so both placers see this spot now, and ask for the repair by its cause.
      const why = firstWorkGap(w, facts);
      let again = 'no role to publish';
      if (w.roles?.length) try { registerSpotRow(d, w, w.roles, w.ncpu ?? null); w.firstWorkRepairAt = d.now.toISOString(); again = 'row published again'; } catch (e) { again = `row not published: ${String(e).slice(0, 120)}`; }
      event(d, { kind: 'idle-while-work-waits', host: w.host, demand: waiting.demand, desk: waiting.desk, why, again });
      d.incident?.raise({ key: `spot-idle-while-work-waits:${why.split(/ \(| ·/)[0]}`, owner: d.policy.incident.owner, coordinator: d.policy.incident.coordinator, severity: d.policy.incident.severity,
        detail: `${w.host} was ready for ${Math.round(waited)} min without work while ${waiting.demand} jobs could run and ${waiting.desk} waited at the desk. Cause: ${why}. ${again}. Repair the placement; launches go on.`, by: 'guardian-spot-workers', refs: ['src/res-graphs/spot-workers.ts'] }, d.now);
    }
    const rounds = readHeldRounds(dirOf(d));
    for (const c of candidates) if (c.action === 'retire' && c.allowed && c.host && fleet.workers.some(w => w.host === c.host && w.state === 'ready' && !w.endedAt)) {
      const rest = restsNow(rounds, c.host, d.now, d.policy.retireCheck);
      if (rest) { c.allowed = false; c.deny = rest; }
    }
    const launch = candidates.find(c => c.action === 'launch');
    if (launch) {
      const stage = facts.demand?.plan?.find(row => fleet.workers.filter(w => live(w) && w.stage === row.stage).length < row.workers)?.stage
        ?? (facts.warmReserve?.workers ? 'impl' : undefined);
      const value = supply(d, fleet, bundle(stage ?? (facts.demand?.tscDemand ? 'tsc' : undefined)), false);
      const deny = scope.deny || launch.deny || value.deny;
      if (deny) { launch.allowed = false; launch.deny = deny; }
      recordSupply(d, value, { stage, demand: facts.demand }, deny ? 'hold' : 'spot', deny || launch.why);
    }
    saveFleetLocked(d, fleet);
    if (scope.deny) {
      return [...candidates.filter(c => c.action !== 'launch'), { action: 'launch', host: null, allowed: false, deny: scope.deny, why: 'standing approval' }];
    }
    return candidates;
  });
  writeJson(join(dirOf(d), 'candidates.json'), { ts: d.now.toISOString(), candidates });
  for (const c of candidates) if (c.deny) {
    event(d, { kind: 'guard-deny', action: c.action, host: c.host, deny: c.deny, why: c.why });
    if (facts.demand?.desk?.standing && c.action === 'launch' && /budget|scale_slots_max|standing policy/i.test(c.deny))
      standingDenied(d, facts.demand.desk.standing, c.deny);
    else if (facts.demand?.stageLocal && c.action === 'launch' && /budget/i.test(c.deny)) stageBudgetCard(d, c.deny);
  }
  if (facts.demand?.desk?.standing && ruleSpot(candidates).choice === 'launch') {
    writeJson(join(dirOf(d), 'decision.json'), { ts: d.now.toISOString(), choice: 'launch', host: null, decidedBy: 'standing', ...facts.demand.desk.standing });
    return { outcome: 'standing' };
  }
  return { outcome: candidates.some(c => c.allowed) ? 'candidates' : 'none', allowed: candidates.filter(c => c.allowed).map(c => `${c.action}:${c.host ?? '-'}`) };
}

export async function nodeDecide(d: SpotDeps): Promise<Out> {
  const c = readJson<{ ts: string; candidates: SpotCandidate[] } | null>(join(dirOf(d), 'candidates.json'), null);
  if (!c || minutesBetween(d.now, new Date(c.ts)) > d.policy.launchWhen.maxFactAgeMin) return { outcome: 'keep', why: 'no fresh candidates' };
  // A new machine is asked for before an idle one leaves (12-23 16:10: five left and none came, with 137 checks and 79 goals waiting).
  const both = c.candidates.some(x => x.action === 'launch' && x.allowed) && c.candidates.some(x => x.idle && x.allowed);
  if (both) c.candidates = c.candidates.filter(x => !x.idle);
  // SPOT-HELD-LEAVER-LETS-A-NEW-ONE-COME: one still held by its last work or its disk was asked again every round and none came (12-24 11:49-12:09, 22 of 24).
  // After a round of leaving, the new machine has the next one.
  const goes = c.candidates.filter(x => x.action === 'retire' && x.allowed), leaving = new Set(loadFleet(d.root).workers.filter(w => w.state === 'draining').map(w => w.host));
  const turn = goes.length > 0 && c.candidates.some(x => x.action === 'launch' && x.allowed) && goes.every(x => !!x.host && leaving.has(x.host) && !x.lost && !x.ttl && !x.quarantine)
    && readJson<{ choice?: string } | null>(join(dirOf(d), 'decision.json'), null)?.choice === 'retire';
  if (turn) c.candidates = c.candidates.filter(x => !goes.includes(x));
  const rule = ruleSpot(c.candidates);
  let decision: { choice: 'launch' | 'retire' | 'keep'; host: string | null; decidedBy: string; confidence: number | null; why: string };
  const quarantine = c.candidates.find(x => x.quarantine && x.allowed);
  if (quarantine) decision = { choice: 'retire', host: quarantine.host, decidedBy: 'quarantine-policy', confidence: null, why: quarantine.why };
  else if (c.candidates.some(x => x.allowed && x.lost)) decision = { ...ruleSpot(c.candidates.filter(x => x.lost)), decidedBy: 'lost-launch-policy', confidence: null };
  else if (c.candidates.some(x => x.allowed && x.ttl)) decision = { ...ruleSpot(c.candidates.filter(x => x.ttl)), decidedBy: 'unused-spot-policy', confidence: null };
  else if ((both || turn) && rule.choice === 'launch') decision = { ...rule, decidedBy: 'launch-first', confidence: null };
  else if (rule.choice === 'keep') decision = { ...rule, decidedBy: 'no-candidate', confidence: null };
  else {
    const allowed = { launch: c.candidates.some(x => x.action === 'launch' && x.allowed), retire: c.candidates.find(x => x.action === 'retire' && x.allowed)?.host ?? null };
    const r = await d.jev({ facts: c.candidates, allowed, rule });
    if (!r.ok) decision = d.policy.decide.ruleFallback ? { ...rule, decidedBy: 'rule-fallback', confidence: null, why: `Jev ${r.reason} → rule: ${rule.why}` }
      : { choice: 'keep', host: null, decidedBy: 'rule-fallback', confidence: null, why: `Jev ${r.reason} · fallback off` };
    else {
      let word: string | null = null; let p = 0;
      for (const [w, v] of Object.entries(r.probabilities)) if (Number.isFinite(v) && v > p) { word = w; p = v; }
      // Two allowed actions split the answer. Work that waits goes first; the retire keeps its own turn (12-22 16:10: 0.69 < 0.7 → neither, demand 27).
      if ((!word || p < r.threshold) && allowed.launch && allowed.retire) decision = { choice: 'launch', host: null, decidedBy: 'launch-first', confidence: p, why: `Jev top ${word ?? '-'} ${p.toFixed(2)} < ${r.threshold}, both allowed` };
      else if (!word || p < r.threshold) decision = { choice: 'keep', host: null, decidedBy: 'jev-low-confidence', confidence: p, why: `Jev top ${word ?? '-'} ${p.toFixed(2)} < ${r.threshold}` };
      else if (word === 'launch' && allowed.launch) decision = { choice: 'launch', host: null, decidedBy: 'jev', confidence: p, why: `Jev launch ${p.toFixed(2)}` };
      else if (word === 'retire' && allowed.retire) decision = { choice: 'retire', host: allowed.retire, decidedBy: 'jev', confidence: p, why: `Jev retire ${allowed.retire} ${p.toFixed(2)}` };
      else decision = { choice: 'keep', host: null, decidedBy: word === 'keep' ? 'jev' : 'jev-not-allowed', confidence: p, why: `Jev ${word} ${p.toFixed(2)}` };
    }
  }
  writeJson(join(dirOf(d), 'decision.json'), { ts: d.now.toISOString(), ...decision, rule });
  event(d, { kind: 'decision', ...decision });
  return { outcome: decision.choice, host: decision.host, decidedBy: decision.decidedBy };
}

function turnkeyData(base: string | null) {
  const { bootstrapPolicy, spotUserData } = require('../kit/compute-grant/spot-bootstrap.js') as typeof import('../kit/compute-grant/spot-bootstrap.js');
  const p = bootstrapPolicy();
  return p.publicKey ? { userData: spotUserData(base ?? '', p) } : {};
}

/** An ordinary worker image keeps its own family; its mirror carries the repository's name, as on every other spot. */
function fetchedBoot(pol: SpotPolicy, w: SpotWorker): Rec {
  if (pol.gateway?.boot !== 'fetched') return {};
  const { loadSourceTreePolicy } = require('../kit/remote-hand/cloud-vm-ready.js') as typeof import('../kit/remote-hand/cloud-vm-ready.js');
  return { origin: loadSourceTreePolicy().origin, family: w.imageFamily };
}

export function transportArgs(pol: SpotPolicy, w: SpotWorker): Rec {
  // Only a tailnet spot can reach HQ's address; a gateway spot has no private route and its firewall takes none.
  if (w.transport !== 'gateway') return { transport: 'tailnet', ...(w.market === 'spot' ? hqRelayAddress() : {}) };
  const { loadGrantPolicy } = require('../kit/compute-grant/policy.js') as typeof import('../kit/compute-grant/policy.js');
  return { transport: w.transport, instanceId: w.instanceId, gateway: { ...pol.gateway,
    ...(w.stage === 'high-risk' ? { isolated: true, group: pol.gateway?.isolated_group,
      prefixes: { relay: pol.gateway?.prefixes.relay, gcs: pol.gateway?.prefixes.gcs, s3: pol.gateway?.prefixes.s3 } } : {}),
    ...fetchedBoot(pol, w),
    ...turnkeyData(loadGrantPolicy().redeem.defaultRelay),
    url: loadGrantPolicy().redeem.defaultRelay, roles: w.roles, waitS: Math.min(pol.fleet.joinTimeoutMin * 60, SPOT_STEP_TIMEOUT_MS.join! / 1000) } };
}

const actuateSpot = async (d: SpotDeps, step: string, host: string, args: Rec | null, signal?: AbortSignal): Promise<ActResult> =>
  d.spotAsync ? d.spotAsync(step, host, args, signal) : d.spot(step, host, args);

export interface SupplyRequest { regular: boolean; ttlMin: number; ramGiB: number; budgetUsd: number; reason: string; requester: string; localRefusals?: unknown[] }
/** Explicit lifecycle requests alone may buy fixed capacity. Automatic callers retain the burst guard. */
export async function nodeLaunch(d: SpotDeps, only?: SpotOffer, request?: SupplyRequest): Promise<Out> {
  const launchStarted = performance.now();
  const refusals: unknown[] = [...request?.localRefusals ?? []];
  let result: Out = { outcome: 'none', why: 'No suitable supply' };
  try {
    if (!request) {
      const endedByOrder = loadFleet(d.root).workers.filter(w => w.endOrder?.state === 'ended' && w.endOrder.endedAt
        && +d.now - Date.parse(w.endOrder.endedAt) < d.policy.force.rebuyPauseMin * 60_000);
      // Keep the anti-churn pause for the replacement of an explicitly ended pool member, while allowing
      // an independent, newly observed shortage to launch immediately.
      const facts = readJson<SpotFacts | null>(join(dirOf(d), 'facts.json'), null);
      const liveWorkers = loadFleet(d.root).workers.filter(w => LIVE_SPOT.includes(w.state) && disposable(w));
      const unrelatedDemand = !!facts?.demand && ((facts.demand.extra ?? 0) > 0 || (facts.demand.fleetWant ?? 0) > liveWorkers.length
        || (facts.demand.desk?.workers ?? 0) > 0 || facts.demand.plan?.some(row => liveWorkers.filter(w => w.stage === row.stage).length < row.workers));
      if (endedByOrder.length && !unrelatedDemand) return result = { outcome: 'none', why: `paused after an order by ${endedByOrder.map(w => w.endOrder?.by).filter(Boolean).join(', ')} · ${d.policy.force.rebuyPauseMin} min`, pausedAfterOrder: endedByOrder.map(w => w.host) };
      return result = await launchSupply(d, only, undefined, launchStarted);
    }
    const caps = loadVmPolicy().caps;
    if (!request.reason.trim() || !request.requester.trim() || !Number.isFinite(request.ttlMin) || request.ttlMin <= 0 || request.ttlMin > caps.maxTtlMin
      || !Number.isFinite(request.ramGiB) || request.ramGiB <= 0 || !Number.isFinite(request.budgetUsd) || request.budgetUsd <= 0) throw Error('Invalid supply request');
    const facts = readJson<SpotFacts | null>(join(dirOf(d), 'facts.json'), null);
    if (!facts || !Number.isFinite(Date.parse(facts.at)) || +d.now - Date.parse(facts.at) < 0 || +d.now - Date.parse(facts.at) > d.policy.launchWhen.maxFactAgeMin * 60_000) throw Error('Fresh supply facts required');
    // An image no demand offer uses yet is only tried by hand.
    const used = new Set(d.policy.offers.map(o => o.imageFamily));
    const all = [...d.policy.offers, ...d.policy.replaceOffers].filter(o => (o.memGb ?? 0) >= request.ramGiB && used.has(o.imageFamily));
    const collected = await collectOfferValues(d, all);
    const prices = Object.fromEntries(Object.entries(collected.values).map(([id, v]) => [id, v.usd]));
    const scores = Object.fromEntries(Object.entries(collected.values).map(([id, v]) => [id, v.placement ?? null]));
    const onDemand = onDemandRates(d.ratesTsv()), table = onDemandRates(d.ratesTsv(), 'vm-spot');
    for (const o of all) if (o.provider === 'gcp' && prices[o.id] == null) prices[o.id] = table[o.type] ?? null;
    for (const o of all.filter(o => o.provider === 'azure')) { const p = loadVmPolicy().providers.azure; if (p?.adapter === 'azure-cli') onDemand[o.type] = p.sizes[o.type]?.linux.regular ?? 0; }
    const fleet = loadFleet(d.root);
    const ranked = rankOffers({ ...d.policy, offers: all }, { prices, scores, onDemand, hold: null, poolLoss: poolLoss(fleet, d.policy, d.now), shut: shutPools(fleet, d.policy, d.now), heldScopes: massHoldScopes(fleet, d.policy, d.now), failed: failureHolds(fleet, d.policy, d.now, undefined, facts), spentUsd: facts.monthSpendUsd + (facts.spotMonthUsd ?? 0) + liveSpendUsd(fleet, d.policy.budget.horizonH) });
    refusals.push(...ranked.skipped);
    const order = ['aws', 'gcp', 'azure']; // Provider order is loaded below from the supply policy.
    const configured = (parseYaml(readFileSync(join(HERE, '../../graphs/policies/res-vm-providers.yaml'), 'utf8')) as { supply: { fixed_order: string[] } }).supply.fixed_order;
    if (configured.length !== order.length || new Set(configured).size !== order.length || configured.some(p => !order.includes(p))) throw Error('Invalid fixed provider order');
    const offers = [...ranked.usable.filter(x => x.offer.market === 'spot'), ...(request.regular ? ranked.usable.filter(x => x.offer.market === 'on-demand')
      .sort((a, b) => configured.indexOf(a.offer.provider) - configured.indexOf(b.offer.provider)) : [])];
    for (const { offer, hourlyUsd } of offers) {
      if (offer.market === 'spot' && d.policy.spot.pausedProviders.includes(offer.provider)) {
        refusals.push({ id: offer.id, why: `paused provider (${offer.provider})` });
        continue;
      }
      if (hourlyUsd * request.ttlMin / 60 > Math.min(request.budgetUsd, caps.budgetUsdPerLease)) { refusals.push({ id: offer.id, why: 'Lease budget exceeded' }); continue; }
      const pace = paceUsd(facts, loadFleet(d.root), hourlyUsd);
      if (pace === null || pace > budgetUsd(d.policy)) { refusals.push({ id: offer.id, why: 'Budget pace unavailable or exceeded' }); continue; }
      const cap = stageDailyDeny(loadFleet(d.root), d.policy, d.now, hourlyUsd, request.ttlMin / 60);
      if (cap) { refusals.push({ id: offer.id, why: cap }); result = { outcome: 'none', why: cap }; continue; }
      const fixed = offer.market === 'on-demand';
      // A regular lease authorizes the purchase only while a matching HEAL is active.
      // Revalidate the selected bridge under the reservation lock in launchSupply.
      const bridge = fixed ? supply(d, loadFleet(d.root), 'gate', true).bridge : undefined;
      result = await launchSupply({ ...d, fixed, bridge, supplyBudgetUsd: Math.min(request.budgetUsd, caps.budgetUsdPerLease), replacementStage: 'supply-request', supplyExpiresAt: new Date(+d.now + request.ttlMin * 60_000).toISOString(),
        newHost: o => `${fixed ? 'fixed' : 'spot'}-${o.provider}-${crypto.randomUUID().slice(0, 8)}` }, offer, collected.sources, launchStarted);
      if (result.outcome === 'ok') {
        break;
      }
      refusals.push({ id: offer.id, outcome: result.outcome, tried: result.tried, why: result.why });
      // Unknown failures may have created resources: leave their row for cleanup, never purchase another VM.
      if (result.outcome === 'fail' && !(result.tried as string[] | undefined)?.every(x => x.endsWith(':6'))) break;
    }
    return result;
  } finally { event(d, { kind: 'supply-decision', requester: request?.requester ?? 'GUARDIAN', regular: request?.regular === true,
    result, refusals: request ? refusals : result.tried ?? [] }); }
}

function quoteMaxAgeMin(): number {
  const raw = rec(parseYaml(readFileSync(spotPolicyPath(), 'utf8')), 'root');
  return num(rec(raw.price, 'price'), 'cache_max_age_min', 'price', true);
}

type CachedOfferValue = OfferValue & { policyKey?: string; priceAt?: string; scoreAt?: string };
type ValueSources = { reused: string[]; requested: string[] };

const readCachedOfferValues = (path: string): Record<string, CachedOfferValue> => {
  const raw = readJson<unknown>(path, {});
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, CachedOfferValue> : {};
};

/** Quotes are trusted only for the exact policy, offer and individual observation time. */
async function collectOfferValues(d: SpotDeps, offers = d.policy.offers, force = false, includeAzure = false): Promise<{ values: Record<string, OfferValue>; sources: ValueSources }> {
  const path = join(dirOf(d), 'offer-values.json');
  const cached = readCachedOfferValues(path);
  const fleet = loadFleet(d.root);
  const maxAgeMin = quoteMaxAgeMin();
  let leases: ReturnType<typeof loadVmLeases> = [];
  try { leases = loadVmLeases(d.root); } catch { /* history remains unknown */ }
  const observations = [...fleet.workers.filter(w => w.onboardedAt || w.endedAt), ...leases.filter(l => l.priority === 'spot' && l.os === 'linux').map(l => ({
    provider: l.provider, zone: l.location, type: l.size, market: 'spot', launchedAt: l.billingFrom ?? l.requestedAt,
    onboardedAt: l.startedAt, endedAt: l.stoppedAt, reclaims: l.evictions, lostWorkHours: l.evictions ? undefined : 0,
  }))];
  const sources: ValueSources = { reused: [], requested: [] };
  const vm = parseYaml(readFileSync(join(dirname(spotPolicyPath()), 'res-vm-providers.yaml'), 'utf8')).providers.azure;
  const catalog = [...offers.filter(o => o.market === 'spot').map(o => ({ ...o, args: offerArg(o, d.policy) })),
    ...(includeAzure ? Object.keys(vm.sizes) : []).map(type => ({ id: `azure/${vm.location}/${type}`, provider: 'azure', region: vm.location, zone: vm.location, type,
      args: { provider: 'azure', region: vm.location, zone: vm.location, type, market: 'spot' } }))];
  const rows = await Promise.all(catalog.map(async o => {
    const policyKey = createHash('sha256').update(JSON.stringify({ policy: d.policy, maxAgeMin, offer: o })).digest('hex');
    const old = cached[o.id];
    const fresh = (at: unknown) => {
      const age = typeof at === 'string' ? +d.now - Date.parse(at) : NaN;
      return !force && old?.policyKey === policyKey && Number.isFinite(age) && age >= 0 && age < maxAgeMin * 60_000;
    };
    let usd = old?.usd ?? null, placement = old?.placement ?? null, evictionRate = old?.evictionRate ?? null;
    let priceAt = old?.priceAt, scoreAt = old?.scoreAt;
    if (fresh(priceAt) && typeof usd === 'number' && Number.isFinite(usd) && usd > 0) sources.reused.push(`${o.id}:price`);
    else {
      sources.requested.push(`${o.id}:price`); usd = null; evictionRate = null; priceAt = undefined;
      try {
        const r = await actuateSpot(d, 'price', '-', o.args);
        const q = r.status === 0 ? lastJson(r) : {};
        if (typeof q.usd === 'number' && Number.isFinite(q.usd) && q.usd > 0) { usd = q.usd; priceAt = d.now.toISOString(); }
        if (typeof q.evictionRate === 'number' && q.evictionRate >= 0 && q.evictionRate <= 1) evictionRate = q.evictionRate;
      } catch { /* unavailable is unknown */ }
    }
    if (o.provider === 'aws') {
      if (fresh(scoreAt) && typeof placement === 'number' && Number.isFinite(placement) && placement >= 1 && placement <= 10) sources.reused.push(`${o.id}:score`);
      else {
        sources.requested.push(`${o.id}:score`); placement = null; scoreAt = undefined;
        try {
          const r = await actuateSpot(d, 'score', '-', o.args);
          const q = r.status === 0 ? lastJson(r) : {};
          if (typeof q.score === 'number' && Number.isFinite(q.score) && q.score >= 1 && q.score <= 10) { placement = q.score; scoreAt = d.now.toISOString(); }
        } catch { /* unavailable is unknown */ }
      }
    }
    const value: CachedOfferValue = { ...valueOffer({ id: o.id, provider: o.provider, region: o.region, zone: o.zone, type: o.type },
      { usd, placement, evictionRate, observedAt: priceAt }, observations, d.now, d.policy.price.historyH), policyKey, priceAt, scoreAt };
    return [o.id, value] as const;
  }));
  const values = Object.fromEntries(rows);
  // Merge under the fleet lock so concurrent launches for different offers do not erase each other's records.
  withFleetLock(d, () => writeJson(path, { ...readCachedOfferValues(path), ...values }));
  sources.reused.sort(); sources.requested.sort();
  event(d, { kind: 'offer-values', owner: 'GUARDIAN', readiness: 'HEAL', at: d.now.toISOString(), values, ...sources });
  return { values, sources };
}

/** Reserve a budgeted wave before sending parallel requests. Retry stock misses on unused offers only. */
async function launchSupply(d: SpotDeps, only?: SpotOffer, priorSources?: ValueSources, launchStarted = performance.now()): Promise<Out> {
  const result = await reserveAndLaunch(d, only, priorSources, launchStarted);
  if (result.outcome !== 'ok') {
    const facts = readJson<SpotFacts | null>(join(dirOf(d), 'facts.json'), null);
    const fleet = loadFleet(d.root);
    const stage = d.replacementStage ?? facts?.demand?.plan?.find(row =>
      fleet.workers.filter(w => live(w) && w.stage === row.stage).length < row.workers)?.stage;
    const role = d.bridge?.role ?? bundle(stage ?? (facts?.demand?.tscDemand ? 'tsc' : undefined));
    const value = supply(d, fleet, role, only?.market === 'on-demand');
    recordSupply(d, value, { stage, offer: only?.id, demand: facts?.demand, tried: result.tried },
      value.local.some(h => h.status === 'idle') ? 'local' : 'hold', String(result.why ?? result.outcome));
  }
  return result;
}

async function reserveAndLaunch(d: SpotDeps, only?: SpotOffer, priorSources?: ValueSources, launchStarted = performance.now()): Promise<Out> {
  const written = readJson<SpotFacts | null>(join(dirOf(d), 'facts.json'), null);
  const facts = only ? written : withNewestAsk(d, written);
  if (!facts || (!only && minutesBetween(d.now, parseTs(facts.at) ?? new Date(0)) > d.policy.launchWhen.maxFactAgeMin)) {
    return { outcome: 'none', why: 'no fresh launch facts' };
  }
  const policy = phasePolicy(d.policy, facts.phase, facts.step);
  const order = costOrder(d.stateRoot,d.now);
  const stage = d.replacementStage ?? facts.demand?.plan?.[0]?.stage ?? (facts.warmReserve?.workers ? 'impl' : undefined);
  // The council's idle hosts cover only as many machines as they can stand in for; the rest is launched. An explicit request for one
  // machine already tried local room, so only a blocked type stops it.
  const cover = order?.usable ?? { impl: [], pregate: [] };
  const covering = only ? [] : [...new Set(stage === 'impl' || !stage && facts.demand?.fleetWant ? cover.impl : stage === 'test' || stage === 'pregate' ? cover.pregate : [...cover.impl, ...cover.pregate])];
  if (only?.market === 'spot' && order?.blocked.includes(only.type)) return { outcome: 'none', why: `Flow council holds ${only.type} after a short spot life` };
  if (only?.market === 'spot' && d.policy.spot.pausedProviders.includes(only.provider)) return { outcome: 'none', why: `paused provider (${only.provider})` };
  const ask = only ? undefined : facts.demand?.desk?.standing;
  const scope = ask ? standingPolicy(d, facts, loadFleet(d.root), policy) : { policy };
  if (scope.deny) return { outcome: 'none', why: scope.deny };
  const initialBudget = d.policy.budget;
  const initialSpot = d.policy.spot;
  // A fixed purchase needs an explicit machine lifecycle request. Pressure, floor and
  // retry waves cannot consume a fixed offer, even after a policy refresh under lock.
  if (only?.market === 'on-demand' && !d.fixed) return { outcome: 'none', why: 'Fixed approval required' };
  const burst = (p: SpotPolicy) => ({ ...p, offers: p.offers.filter(o => o.market === 'spot') });
  let pol = only ? { ...policy, offers: [only] } : burst(scope.policy);
  const slots = !only && facts.demand?.tscDemand ? loadLandChecksPolicy().slots : null;
  if (!only && facts.demand?.tscDemand && !slots) return { outcome: 'none', why: 'tsc memory floor unavailable' };
  // HOST-KIND-MEM-RESERVE: a new spot is gate-only until its image's capsule proof — the floor an offer must clear is the gate-spot one.
  const tscFloorGb = slots ? Math.max(memFloorGb('tsc', slots, 'gate-spot'), facts.demand?.minMemGb ?? 0) : undefined;
  const initialFleet = only ? loadFleet(d.root) : withFleetLock(d, () => {
    const fleet = loadFleet(d.root);
    if (observeExpansionWork(fleet, facts, pol, d.now)) saveFleetLocked(d, fleet);
    return fleet;
  });
  const initial = only ? null : guardSpot(initialFleet, facts, pol, d.now).find(c => c.action === 'launch');
  if (!only && !initial?.allowed) {
    if (initial?.deny) event(d, { kind: 'guard-deny', action: 'launch', deny: initial.deny, why: initial.why });
    return { outcome: 'none', why: initial?.deny ?? 'no allowed scale-up candidate' };
  }
  const quotaSnapshot = new Set(initialFleet.workers.filter(w => live(w) && w.state !== 'launching').map(w => w.host));
  // The room is asked while the prices come, not after them (12-23: 23 s more). One question for each kind of machine, six at a time, and
  // none for a machine that cannot be chosen now: a stopped cloud, a rest after a failure or a reclaim, a type the council holds.
  const held = massHoldScopes(initialFleet, pol, d.now), failed = failureHolds(initialFleet, pol, d.now, undefined, facts);
  const choosable = (o: SpotOffer) => o.market === 'on-demand' ? pol.price.onDemandFallback
    : !pol.spot.pausedProviders.includes(o.provider) && !order?.blocked.includes(o.type) && !offerHold(o, held) && !failureHold(o, failed);
  const quotaByShape = new Map<string, Promise<Rec>>(), lanes: Array<Promise<unknown>> = Array.from({ length: 6 }, () => Promise.resolve());
  if (!only || only.market === 'spot') for (const o of pol.offers) {
    const key = [o.provider, o.region, o.market, o.type].join('/');
    if (!choosable(o) || quotaByShape.has(key)) continue;
    const lane = quotaByShape.size % lanes.length;
    const asked = lanes[lane]!.then(() => actuateSpot(d, 'quota', '-', offerArg(o, pol))).then(r => r.status === 0 ? lastJson(r) : {});
    quotaByShape.set(key, asked);
    lanes[lane] = asked.catch(() => { /* its reader says it; the next question goes on */ });
  }
  const { values, sources } = only?.market === 'on-demand' ? { values: {} as Record<string, OfferValue>, sources: { reused: [] as string[], requested: [] as string[] } } : await collectOfferValues(d, pol.offers);
  if (priorSources) {
    sources.reused = [...new Set([...priorSources.reused, ...sources.reused])].filter(x => !priorSources.requested.includes(x)).sort();
    sources.requested = [...new Set([...priorSources.requested, ...sources.requested])].sort();
  }
  const prices = Object.fromEntries(Object.entries(values).map(([id, v]) => [id, v.usd]));
  const scores = Object.fromEntries(Object.entries(values).map(([id, v]) => [id, v.placement ?? null]));
  const rates = d.ratesTsv();
  const gSpot = onDemandRates(rates, 'vm-spot');
  for (const o of pol.offers) if (o.provider === 'gcp' && prices[o.id] == null) prices[o.id] = gSpot[o.type] ?? null;

  // CPU quota is shared across AZs. Fetch each shape once and charge all wave reservations to its pool.
  type QuotaRoom = { pool: string; available: number; units: number };
  const quotas = new Map<string, QuotaRoom[]>();
  const quotaRow = ([cpu, ...also]: QuotaRoom[]) => ({ pool: cpu!.pool, units: cpu!.units, ...(also.length ? { also: also.map(({ pool, units }) => ({ pool, units })) } : {}) });
  const isRoom = (v: unknown): v is QuotaRoom => {
    const { pool, available, units } = (v ?? {}) as Rec;
    return typeof pool === 'string' && !!pool && typeof available === 'number' && Number.isFinite(available) && available >= 0
      && typeof units === 'number' && Number.isInteger(units) && units > 0;
  };
  const onDemand = onDemandRates(rates);
  for (const o of pol.offers.filter(o => o.provider === 'azure')) { const p = loadVmPolicy().providers.azure; if (p?.adapter === 'azure-cli') onDemand[o.type] = p.sizes[o.type]?.linux.regular ?? 0; }
  if (!only || only.market === 'spot') await Promise.all(pol.offers.map(async offer => {
    if (offer.market === 'spot' && prices[offer.id] === null) return;
    if (offer.market === 'on-demand' && !pol.price.onDemandFallback) return;
    // The CPU pool first, then every other limit the machine takes from (disk, machine count). One unreadable row = headroom unknown.
    const asked = quotaByShape.get([offer.provider, offer.region, offer.market, offer.type].join('/'));
    if (!asked || !choosable(offer)) return;
    const said = await asked, rooms = [said, ...(Array.isArray(said.also) ? said.also : [])];
    if (rooms.every(isRoom)) quotas.set(offer.id, rooms.map(({ pool, available, units }) => ({ pool, available, units })));
  }));

  const startOn = launchSha(d);
  const hosts: string[] = [];
  const tried: string[] = [];
  const outOfStock = new Set<string>();
  const loggedSkips = new Set<string>();
  let room: number | undefined;
  let blocked: string | undefined, failedWhy: string | undefined;
  let standingDenial: string | undefined;
  const began = [...ask?.requestIds ?? []];
  let failure = false;
  // What a cloud refused this tick: the machines, and the kinds that are not asked again whatever its words were.
  const refusedHosts = new Set<string>(), refusedKinds = new Map<string, string>();
  for (;;) {
    const reservation = withFleetLock(d, () => {
      const fleet = loadFleet(d.root);
      if (d.supplyExpiresAt && fleet.workers.filter(w => w.supplyExpiresAt && !w.endedAt).length >= loadVmPolicy().caps.maxLive) {
        blocked = 'Supply lease cap'; return { fleet, wave: [] };
      }
      // Desk leases can settle during price and quota probes. Recheck before each paid wave.
      if (ask && d.deskRows) {
        let current: StandingAsk | undefined;
        try { current = standingAgain(d.deskRows(), d.readyClock?.() ?? d.now, d.policy, began); } catch { /* retry next tick */ }
        if (!current) {
          blocked = 'the desk needs no more';
          event(d, { kind: 'guard-deny', action: 'launch', deny: blocked, requestIds: ask.requestIds });
          return { fleet, wave: [] };
        }
        Object.assign(ask, current);   // go on with what the desk needs now
      }
      if (only) {
        if (initialBudget !== d.policy.budget || initialSpot !== d.policy.spot) {
          pol = { ...phasePolicy(d.policy, facts.phase, facts.step), offers: [only] };
        }
        if (only.market === 'spot' && pol.spot.pausedProviders.includes(only.provider)) {
          blocked = `paused provider (${only.provider})`;
          return { fleet, wave: [] };
        }
      }
      if (ask || (!only && (initialBudget !== d.policy.budget || initialSpot !== d.policy.spot))) {
        const updated = standingPolicy(d, facts, fleet, phasePolicy(d.policy, facts.phase, facts.step));
        if (updated.deny) {
          blocked = updated.deny;
          if (ask) standingDenial = updated.deny;
          return { fleet, wave: [] };
        }
        pol = burst(updated.policy);
      }
      const count = fleet.workers.filter(w => live(w) && disposable(w)).length;
      const allocation = facts.demand?.plan && stageReservations(fleet, facts, pol, d.now);
      const inspection = scaleUpInspection(fleet, facts, pol, d.now, allocation);
      const launch = only ? null : guardSpot(fleet, facts, pol, d.now).find(c => c.action === 'launch');
      blocked = launch?.deny;
      if (!only && !launch?.allowed) {
        if (blocked) event(d, { kind: 'guard-deny', action: 'launch', deny: blocked, why: launch?.why });
        return { fleet, wave: [] };
      }
      // A live spot is already part of the count.
      const covered = covering.filter(h => !fleet.workers.some(w => w.host === h && live(w) && disposable(w))).length;
      if (covered && inspection.want - count <= covered) {
        blocked = `${covered} idle paid host(s) cover the request`;
        event(d, { kind: 'guard-deny', action: 'launch', deny: blocked, why: launch?.why });
        return { fleet, wave: [] };
      }
      room ??= only ? 1 : Math.min(inspection.want - count - covered, inspection.launchLimit - inspection.recentLaunches);
      const heldScopes = only ? new Map<string, string>() : massHoldScopes(fleet, pol, d.now);
      fleet.massHoldUntil = heldScopes.has('*') ? globalHoldUntil(fleet, pol, d.now) : null;
      const liveByZone: Record<string, number> = {};
      for (const w of fleet.workers.filter(live)) liveByZone[w.zone] = (liveByZone[w.zone] ?? 0) + 1;
      const zoneOf = new Map(fleet.workers.map(w => [w.host, w.zone]));
      const preemptedZones = new Set(fleet.preemptions.filter(p => !p.source.startsWith('sim') && minutesBetween(d.now, preemptionTime(p) ?? d.now) <= pol.price.zoneCooloffH * 60)
        .map(p => zoneOf.get(p.host)).filter((z): z is string => !!z));
      const quotaUsed = new Map<string, number>();
      const reserve = (rows: ReadonlyArray<{ pool: string; units: number }>) => { for (const q of rows) quotaUsed.set(q.pool, (quotaUsed.get(q.pool) ?? 0) + q.units); };
      for (const w of fleet.workers.filter(w => (live(w) || (w.state === 'failed' && !w.endedAt)) && !quotaSnapshot.has(w.host))) {
        if (w.quota) reserve([w.quota, ...(w.quota.also ?? [])]);
      }
      const spread = { zones: new Set<string>(), types: new Set<string>(), pools: new Set<string>() };
      for (const w of fleet.workers) {
        if (w.provider !== 'aws' || w.market !== 'spot' || !hosts.includes(w.host)) continue;
        spread.zones.add(w.zone);
        spread.types.add(w.type);
        spread.pools.add(w.type + '/' + w.zone);
      }
      const wave: Array<{ w: SpotWorker; offer: SpotOffer }> = [];
      // A durable repair queue authorizes only its own shortfall, never an unrelated unsustained spike.
      const floor = facts.demand?.stageLocal && !allocation ? 0 : pol.fleet.minWorkers;
      const launchTarget = inspection.sustainedPressure ? inspection.want
        : Math.min(inspection.want, Math.max(floor, facts.demand?.repairWorkers ?? 0));
      // An idle spot covers one machine of the shortfall, as in guardSpot; only the rest is bought.
      const idleNow = () => fleet.workers.filter(w => disposable(w) && !allocation?.reserved.has(w) && !allocation?.incompatible.has(w) && idleForExpansion(w, facts, pol, d.now)).length;
      const limit = only ? room : Math.min(room, launchTarget - count, inspection.launchLimit - inspection.recentLaunches);
      // A spot kept ready for implementation work needs an image with that proof, or it has no role and can never register (12-23 16:00).
      const provenForHands = (o: SpotOffer): boolean => !pol.onboard.hand || !!(o.imageFamily && readHandProof(d, o.imageFamily));
      for (let i = 0; i < limit; i++) {
        const spent = facts.monthSpendUsd + (facts.spotMonthUsd ?? 0) + liveSpendUsd(fleet, pol.budget.horizonH);
        const short = facts.demand?.plan?.filter(row => fleet.workers.filter(w => live(w) && w.stage === row.stage &&
          (!row.stage.startsWith('warm/') || warmClaim(w, row.stage, facts))).length < row.workers);
        const stage = only ? d.replacementStage ?? 'drill' : short?.[0]?.stage
          ?? (facts.warmReserve?.workers && count + i < inspection.fleetTarget ? 'impl' : undefined);
        if (!only && facts.demand?.plan && !stage && !(count + i < pol.fleet.minWorkers) && count + i >= inspection.fleetTarget) break;
        const isolated = stage === 'high-risk';
        if (isolated && (!pol.gateway?.isolated_group || d.fixed ||
          fleet.workers.filter(w => w.stage === stage && !w.endedAt).length >= isolatedLimit(+d.now, d.stateRoot))) {
          blocked = 'Isolated pool unavailable or capped';
          break;
        }
        // Only desk work is measured in desk slots; other stages keep the plain price order.
        const deskSlots = !only && buysDeskSlots(stage, facts.demand) ? offerDeskSlots(pol.offers, d.now) : undefined;
        const ranked = rankOffers({ ...pol, offers: pol.offers.filter(o =>
          (!isolated || (o.market === 'spot' && o.provider === 'aws')) &&
          (!(stage === 'impl' && facts.warmReserve?.workers && !short?.some(row => row.stage === 'impl')) || provenForHands(o)) &&
          (only || isolated || !pol.spot.first || count + i < pol.spot.first.onlyAbove || o.provider === pol.spot.first.provider) && !(o.market === 'spot' && order?.blocked.includes(o.type)) && !outOfStock.has(o.id) && ((only && d.replacementStage) || !facts.demand?.stageLocal || o.market === 'spot')) },
          { prices, onDemand, hold: null, heldScopes, ...(only ? {} : { failed: new Map([...failureHolds(fleet, pol, d.now, undefined, facts), ...refusedKinds]) }), spentUsd: spent, spread, liveByZone, preemptedZones, poolLoss: poolLoss(fleet, pol, d.now), shut: shutPools(fleet, pol, d.now), scores, values, tscFloorGb, ...(deskSlots ? { deskSlots } : {}) });
        for (const skip of ranked.skipped) {
          const key = JSON.stringify(skip);
          if (!loggedSkips.has(key)) { loggedSkips.add(key); event(d, { kind: 'offer-skip', ...skip }); }
        }
        const floor = !only && count + i < pol.fleet.minWorkers;
        let budgetSkip = ranked.skipped.find(s => s.why.startsWith('budget:'))?.why;
        const role = d.bridge?.role ?? bundle(stage ?? (facts.demand?.tscDemand ? 'tsc' : undefined));
        const spot = supply(d, fleet, role, false);
        let bridge: Bridge | undefined;
        const usable = ranked.usable.find(({ offer, hourlyUsd }) => {
          const fixed = offer.market === 'on-demand';
          const decision = fixed ? supply(d, fleet, role, true) : spot;
          bridge = decision.bridge;
          const denyValue = decision.deny || (fixed && (!d.fixed || !bridge || bridge.host !== d.bridge?.host || bridge.eta !== d.bridge.eta)
            ? 'Fixed capacity requires an approved scale-out bridge' : '');
          if (denyValue) {
            if (blocked !== denyValue) recordSupply(d, decision, { stage, offer: offer.id }, 'hold', denyValue);
            blocked = denyValue;
            return false;
          }
          if (only && fixed) return d.supplyBudgetUsd === undefined || !!d.supplyExpiresAt && hourlyUsd * Math.max(0, Date.parse(d.supplyExpiresAt) - +d.now) / 3_600_000 <= d.supplyBudgetUsd;
          if (only && d.supplyBudgetUsd !== undefined && (!d.supplyExpiresAt || hourlyUsd * Math.max(0, Date.parse(d.supplyExpiresAt) - +d.now) / 3_600_000 > d.supplyBudgetUsd)) return false;
          // A fallback cannot fill the spot floor. Do not buy it repeatedly while waiting for real spot stock.
          if (offer.market === 'on-demand' && fleet.workers.filter(live).length >= launchTarget) return false;
          const quota = quotas.get(offer.id);
          const full = quota?.find(q => (quotaUsed.get(q.pool) ?? 0) + q.units > q.available);
          if (!quota || full) {
            const why = full ? `quota: ${full.pool} has insufficient ${full === quota![0] ? 'vCPU ' : ''}room` : 'quota: cloud headroom unknown';
            if (!loggedSkips.has(offer.id)) { loggedSkips.add(offer.id); event(d, { kind: 'offer-skip', id: offer.id, why }); }
            return false;
          }
          if (only) return true;
          const nextPace = paceUsd(facts, fleet, hourlyUsd);
          const deny = nextPace === null ? 'budget pace unknown'
            : nextPace > budgetUsd(pol) ? `budget pace: $${nextPace.toFixed(2)} > $${budgetUsd(pol).toFixed(2)}`
            : stageDailyDeny(fleet, pol, d.now, hourlyUsd) ? stageDailyDeny(fleet, pol, d.now, hourlyUsd)
            : floor && (liveHourly(fleet) + hourlyUsd) * 24 > pol.fleet.floorDailyCapUsd ? 'floor daily budget cap'
            : !floor && idleNow() >= launchTarget - fleet.workers.filter(w => live(w) && disposable(w)).length ? 'ready worker idle'
            : null;
          const key = `${offer.id}/${deny}`;
          if (deny && /budget/i.test(deny) && deny !== 'budget pace unknown') budgetSkip = deny;
          if (deny && !loggedSkips.has(key)) { loggedSkips.add(key); event(d, { kind: 'offer-skip', id: offer.id, why: deny }); }
          return deny === null;
        });
        if (!usable) { standingDenial = budgetSkip; blocked = budgetSkip ?? blocked; break; }
        const { offer, hourlyUsd } = usable;
        const host = d.newHost?.(offer) ?? spotHostName(offer, d.now, crypto.randomUUID().slice(0, 8));
        if (d.fixed && fleet.workers.some(w => w.host === host)) throw Error('Fixed name already reserved');
        const holdReason = (d.newWorkHold ?? newWorkHold)(host);
        if (holdReason) { blocked = `newWorkHold on ${host}: ${holdReason}`; event(d, { kind: 'launch-held', host, why: holdReason }); break; }
        const quota = quotas.get(offer.id);
        if (quota) reserve(quota);
        const w: SpotWorker = { bridge, ...(d.supplyExpiresAt ? { supplyExpiresAt: d.supplyExpiresAt } : {}), ...(d.fixed ? { fixed: true } : {}), stage, host, offerId: offer.id, provider: offer.provider, market: offer.market, region: offer.region, zone: offer.zone, type: offer.type, imageFamily: offer.imageFamily, prepId: prepId(),
          instanceId: null, publicIp: null, tailnetIp: null, hourlyUsd, ...(quota?.length ? { quota: quotaRow(quota) } : {}), state: 'launching', launchedAt: d.now.toISOString(), stateAt: d.now.toISOString(), hqSha: startOn ?? undefined };
        if (!d.fixed && offer.market === 'spot' && pol.gateway) {
          const shared = pullRoadTurn(fleet, pol, w, d.now);
          w.transport = isolated ? 'gateway' : makesWork(stage, pol) ? 'tailnet' : pol.gateway.hosts[host] ?? (shared ? 'gateway' : pol.gateway.transport);
          if (w.transport === 'gateway' && pol.gateway.boot === 'fetched') w.holdsSource = true;
          if (w.transport === 'gateway') w.roles = isolated ? ['pregate', 'review', 'test-shard'] : stage && stage !== 'drill' && !PULL_SHARE_STAGES.includes(stage) ? [stage] : pol.onboard.registerRoles.filter(role => !makesWork(role, pol));
        }
        if (!only && facts.demand?.desk && facts.refusedDemand?.length && d.deskRows) {
          const { activeRefusals } = require('../kit/gate-desk/live.js') as typeof import('../kit/gate-desk/live.js');
          const roles = w.roles ?? pol.onboard.registerRoles;
          const tags = spotRowTags(pol, w.market, w.provider);
          w.deskRequestIds = activeRefusals(d.deskRows(), +d.now).filter(s => facts.refusedDemand!.includes(s.requestId)
            && isRoutePurpose(s.lane) && servesPurpose(roles, s.lane)
            && (s.purpose.startsWith('lane:') || tags.includes(s.purpose))).map(s => s.requestId);
        }
        if (offer.provider === 'aws' && offer.market === 'spot') {
          spread.zones.add(offer.zone);
          spread.types.add(offer.type);
          spread.pools.add(offer.type + '/' + offer.zone);
        }
        recordSupply(d, { ...spot, bridge }, { stage, offer: offer.id, demand: facts.demand },
          bridge ? 'fixed' : 'spot', bridge ? 'HEAL bridge reserved' : 'No idle capable local', host);
        wave.push({ w, offer });
        fleet.workers.push(w);
        liveByZone[w.zone] = (liveByZone[w.zone] ?? 0) + 1;
      }
      if (wave.length) saveFleetLocked(d, fleet);
      return { fleet, wave };
    });
    const { fleet, wave } = reservation;
    if (ask && standingDenial) { standingDenied(d, ask, standingDenial); standingDenial = undefined; }
    if (facts.demand?.stageLocal && standingDenial) {
      event(d, { kind: 'guard-deny', action: 'launch', deny: standingDenial, why: facts.demand.why });
      stageBudgetCard(d, standingDenial);
      standingDenial = undefined;
    }
    if (!wave.length) break;
    const peers = d.meshPeers?.() ?? [];
    await Promise.all(wave.map(async ({ w, offer }) => {
      const servable = facts.demand?.plan?.find(row => row.stage === w.stage)?.servable ?? 0;
      const maxPriceUsd = spotBid(offer, pol, onDemand);
      const secondsBeforeCreate = (performance.now() - launchStarted) / 1000;
      const r = await actuateSpot(d, 'launch', w.host, { ...offerArg(offer, pol, maxPriceUsd), ...(d.hqRepo ? { hqRepo: d.hqRepo() } : {}), ...packTarget(pol, startOn), packsRefused: refusedPacks(d, startOn), fixed: w.fixed, ...transportArgs(pol, w), meshPeers: peers })
        .catch(error => ({ status: null, stdout: '', stderr: String(error) }));
      const j = lastJson(r);
      if (r.status === 0 && typeof j.instanceId === 'string' && j.instanceId) {
        w.instanceId = j.instanceId;
        w.publicIp = typeof j.publicIp === 'string' ? j.publicIp : null;
        setState(w, 'joining', d.now, `launched ${offer.id} $${w.hourlyUsd}/h`);
        w.handed = !only;
        fleet.lastLaunchAt = d.now.toISOString();
        saveLaunch(d, fleet);
        // Its preparation starts now, while the others are still being launched or refused.
        if (!only) { writeJson(join(dirOf(d), 'prepare-wanted.json'), { host: w.host, at: (d.readyClock?.() ?? d.now).toISOString() }); d.startPrepare?.(); }
        meterRow(d, w, 'start', `spot launch ${offer.id}`);
        if (j.relays === 'list') event(d, { kind: 'spot-relays-listed', host: w.host, why: 'the published relay map could not be read; the policy names were used and may be retired' });
        event(d, { kind: 'launch', stage: w.stage, servable, ...(ask ? { decidedBy: 'standing', ...ask } : {}), host: w.host, offer: offer.id, market: offer.market, hourlyUsd: w.hourlyUsd, secondsBeforeCreate, valuesReused: sources.reused, valuesRequested: sources.requested,
          ...(offer.provider === 'aws' && offer.market === 'spot' ? { maxPriceUsd: maxPriceUsd ?? 'on_demand', score: scores[offer.id] } : {}), instanceId: w.instanceId });
        hosts.push(w.host);
        return;
      }
      const stock = r.status === 4;
      setState(w, 'failed', d.now, `${stock ? 'stock miss:' : 'launch failed:'} ${offer.id} exit ${r.status}: ${tailOf(r)}`);
      if (stock) {
        outOfStock.add(offer.id);
        closeCost(w, d.now); w.costUsd = 0;
      } else {
        w.failureAt = d.now.toISOString();
        // The provider rejected creation, so nothing exists: its kind is held for this tick and the next wave asks another cloud. Any other failure may have left a machine: stop here.
        if (r.status === 6 && !only) { closeCost(w, d.now); w.costUsd = 0; refusedHosts.add(w.host); refusedKinds.set(kindOf(w), 'the cloud refused a start this tick'); }
        else { if (r.status === 6) { closeCost(w, d.now); w.costUsd = 0; } failure = true; failedWhy ??= `launch of ${offer.id} failed: ${tailOf(r)}`; }
      }
      saveLaunch(d, fleet);
      tried.push(`${offer.id}:${r.status}`);
      event(d, { kind: 'launch-fail', stage: w.stage, servable, hourlyUsd: w.hourlyUsd, secondsBeforeCreate, valuesReused: sources.reused, valuesRequested: sources.requested, host: w.host, offer: offer.id, exit: r.status, tail: tailOf(r) });
    }));
    room = (room ?? 0) - wave.filter(({ w }) => !w.why?.startsWith('stock miss:') && !refusedHosts.has(w.host)).length;
    if (failure || room <= 0 || wave.every(({ w }) => w.state === 'joining')) break;
  }
  if (!hosts.length && blocked && /bridge/i.test(blocked)) refuseFixed(d, blocked);
  if (hosts.length) {
    try { await collectOfferValues(d, pol.offers, true, true); }
    catch (error) { event(d, { kind: 'offer-values-refresh-fail', why: String(error) }); }
    return { outcome: 'ok', host: hosts[0], hosts, tried };
  }
  return { outcome: failure || refusedHosts.size ? 'fail' : 'none', tried, why: failedWhy ?? blocked ?? 'no usable capacity within price, budget and quota' };
}

const AWS_RECLAIM_STATES = new Set(['terminated', 'shutting-down', 'stopping', 'stopped', 'suspended']);

export function isAwsSpotReclaimReason(reason: unknown): reason is string {
  if (typeof reason !== 'string') return false;
  const r = reason.trim();
  return r === 'Server.SpotInstanceTermination' || r === 'no-capacity' || r.startsWith('instance-terminated-');
}

type AwsReclaimHit = {
  status: 'reclaimed';
  fact: GoingAwayFact;
  preemption: SpotPreemption;
  terminationCode?: string;
  gone: boolean;
};

type AwsReclaimProbe =
  | AwsReclaimHit
  | { status: 'not-reclaimed'; state: string; reason: string }
  | { status: 'error'; exit: number; detail: string };

const isJoinOrOnboardFailure = (w: SpotWorker): boolean =>
  w.provider === 'aws' && w.market === 'spot' && !w.onboardedAt && !w.notice
  && !w.why?.startsWith('stock miss:') && !w.why?.startsWith('launch failed:')
  && (w.state === 'joining' || w.state === 'onboarding'
    || (w.state === 'failed' && (!!w.instanceId || !!w.why?.startsWith('join:') || !!w.why?.startsWith('onboard ') || w.why === 'retire: stuck onboarding')));

async function probeAwsSpotReclaim(d: SpotDeps, w: SpotWorker): Promise<AwsReclaimProbe> {
  const offer = offerById(d.policy, w.offerId)
    ?? ({ id: w.offerId, provider: w.provider, region: w.region, zone: w.zone, type: w.type, market: w.market } as SpotOffer);
  let cloud: ActResult;
  try {
    cloud = await actuateSpot(d, 'cloud', w.host, { ...offerArg(offer, d.policy), ...transportArgs(d.policy, w) });
  } catch (error) {
    return { status: 'error', exit: 1, detail: error instanceof Error ? error.message : String(error) };
  }
  const c = lastJson(cloud);
  const st = cloud.status === 0 ? String(c.state ?? '') : '';
  if (!st) return { status: 'error', exit: cloud.status ?? 1, detail: tailOf(cloud) || 'empty cloud state' };
  const reason = String(c.reason ?? '').trim();
  if (!AWS_RECLAIM_STATES.has(st) || !isAwsSpotReclaimReason(reason)) {
    return { status: 'not-reclaimed', state: st, reason };
  }
  const rec = resolveCloudReclaimTime(c, d.now);
  const source = `cloud-api:${st}:${reason}`;
  const fact: GoingAwayFact = {
    schema: 1, host: w.host, reason: 'spot-preempt', source,
    noticeAt: rec.t,
    goneBy: new Date(d.now.getTime() + d.policy.goingAway.goneGraceS * 1000).toISOString(),
    provider: w.provider, writer: 'guardian.spot-watch',
  };
  const preemption: SpotPreemption = {
    host: w.host, at: rec.t, t: rec.t, seenAt: rec.seenAt,
    source: rec.source === 'seen' ? 'seen' : fact.source, timeSource: rec.source,
  };
  return {
    status: 'reclaimed',
    fact,
    preemption,
    terminationCode: reason.startsWith('instance-terminated-') ? reason : undefined,
    gone: /gone|terminated/.test(st),
  };
}

function applyAwsSpotReclaim(
  d: SpotDeps,
  fleet: SpotFleet,
  w: SpotWorker,
  hit: AwsReclaimHit,
  opts: { targetState?: 'gone' | 'draining'; closeNow?: boolean } = {},
): boolean {
  if (w.notice && w.state === 'gone') return false;
  w.notice = hit.fact;
  const pKey = (p: SpotPreemption) => `${p.host}|${p.t ?? p.at ?? ''}`;
  if (!fleet.preemptions.some(p => pKey(p) === pKey(hit.preemption))) fleet.preemptions.push(hit.preemption);
  if (hit.terminationCode) w.terminationCode = hit.terminationCode;
  delete w.failureAt;
  const nextState = opts.targetState ?? (hit.gone ? 'gone' : 'draining');
  setState(w, nextState, d.now, hit.fact.source);
  if (opts.closeNow && nextState === 'gone' && !w.endedAt) {
    meterRow(d, w, 'stop', `spot ${hit.fact.source}`);
    closeCost(w, d.now);
  }
  unregisterBurstHost(d.root, w.host);
  try { d.facts.retire(w.host); } catch { /* going-away still closes it */ }
  return true;
}

export async function nodeJoin(d: SpotDeps, host?: string): Promise<Out> {
  const fleet = loadFleet(d.root);
  const workers = fleet.workers.filter(w => w.state === 'joining' && (!host || w.host === host));
  if (!workers.length) return { outcome: 'fail', why: 'no joining worker' };
  const results = await Promise.all(workers.map(async w => {
    const offer = offerById(d.policy, w.offerId);
    const r = offer ? await actuateSpot(d, 'join', w.host, { ...offerArg(offer, d.policy), ...transportArgs(d.policy, w), pollS: opsNumber('spot-checkpoint.yaml#capsule.interruption.poll_s'),
      sessionMemMaxPct: opsNumber('guardian-spot-workers.yaml#onboard.session_mem_max_pct') })
      : { status: 2, stdout: '', stderr: `offer ${w.offerId} left the policy` };
    const j = lastJson(r);
    const gateway = w.transport === 'gateway';
    if (r.status !== 0 || (gateway ? j.ready !== true || typeof j.heartbeat !== 'number' : typeof j.tailnetIp !== 'string' || !j.tailnetIp)) {
      if (w.provider === 'aws' && w.market === 'spot' && !w.notice) {
        const probe = await probeAwsSpotReclaim(d, w);
        if (probe.status === 'reclaimed') {
          const applied = withFleetLock(d, () => {
            const disk = readFleet(d.root);
            const row = disk.workers.find(x => x.host === w.host);
            if (!row || row.notice || row.state !== 'joining') return false;
            const changed = applyAwsSpotReclaim(d, disk, row, probe, { closeNow: true });
            if (changed) saveFleetLocked(d, disk);
            return changed;
          });
          if (applied) event(d, { kind: 'going-away', host: w.host, source: probe.fact.source, goneBy: probe.fact.goneBy });
          return { outcome: 'fail', host: w.host, error: probe.fact.source, reclaimed: true };
        }
        if (probe.status === 'error') {
          event(d, { kind: 'cloud-reclaim-probe-failed', host: w.host, exit: probe.exit, tail: probe.detail });
        }
      }
      w.failureAt = d.now.toISOString();
      setState(w, 'failed', d.now, `join: ${tailOf(r)}`);
      saveFleet(d, fleet);
      event(d, { kind: 'join-fail', host: w.host, tail: tailOf(r) });
      return { outcome: 'fail', host: w.host, error: tailOf(r) };
    }
    if (d.conductorDir && /^[a-z0-9._-]+$/i.test(w.host)) rmSync(join(d.conductorDir, '../../spot-park', w.host + '.json'), { force: true });
    w.tailnetIp = gateway ? null : String(j.tailnetIp);
    if (gateway) w.lastHeartbeat = Number(j.heartbeat);
    setState(w, 'onboarding', d.now); saveFleet(d, fleet);
    event(d, { kind: 'join', host: w.host, tailnetIp: w.tailnetIp });
    return { outcome: 'ok', host: w.host, tailnetIp: w.tailnetIp };
  }));
  return host || results.length === 1 ? results[0]! : { outcome: results.some(r => r.outcome === 'ok') ? 'ok' : 'fail', results };
}

/** The existing door (resource-onboard-verify-first): a spot worker is usable only after sanitize ⊕ one real task PASS. */
// ── SPOT-IMPLEMENT-ROLE (대표 12-04 22:17 «spot 을 구현 역할로도») ────────────────────────────────────────────────────────────
// One leased, single-use request bridges the guardian and the conductor. Never grant hand on smoke alone.
/** A spot's own key is short-lived. While the spot works, also while it drains, it gets the next one before this one ends; the facts
 *  node asks on every tick, whatever the demand. A reclaim notice ends the key, so nothing is renewed after one. */
export async function renewSpotKeys(d: SpotDeps): Promise<void> {
  const role = d.policy.onboard.hand?.role;
  if (!d.relay || !d.keyRefusal || !role) return;
  // 12-23: ten spots took 30 s each, one after another, and nine of the ten keys were not due.
  await Promise.all(loadFleet(d.root).workers.map(async w => {
    if (w.market !== 'spot' || w.transport === 'gateway' || w.endedAt || w.notice || !['ready', 'draining'].includes(w.state) || !w.roles?.includes(role) || d.keyRefusal!(w.host)) return;
    if (await d.keyFresh?.(w.host).catch(() => false)) return;
    const r = await d.relay!.renew(w.host).catch((e: unknown) => ({ ok: false, detail: String(e) }));
    if (!r.ok) event(d, { kind: 'relay-lease', host: w.host, ok: false, detail: r.detail.slice(0, 200) });
  }));
}

const NO_PROOF = 'no fleet capsule PASS yet on image';
async function reconcileRepair(d: SpotDeps) {
  const dir = d.conductorDir;
  const hand = d.policy.onboard.hand;
  if (!dir || !hand || !d.policy.onboard.registerRoles.includes(hand.role)) return null;
  const implEnabled = d.policy.demand.stages.some(s => s.stage === 'impl' && s.on);
  let demand: { waiting: number; repairs: number; repairWorkers: number } | null = null;
  try {
    const fc = require('../kit/fleet-conductor/graph-nodes.js') as typeof import('../kit/fleet-conductor/graph-nodes.js');
    const ledger = fc.readLedger({ dir });
    const policy = fc.loadFleetConductorPolicy();
    const repairs = repairDepth(ledger, policy);
    const waiting = waitingCells(ledger, policy);
    const path = proofRequestPath(dir);
    const req = readJson<SpotProofRequest | null>(path, null);
    const ready = loadFleet(d.root).workers.filter(w => w.transport !== 'gateway' && w.market === 'spot' && w.state === 'ready' && !w.quarantineRetiring && !w.checksOnly);
    // A relay outage outlives repair demand. Older rows have no hold field, so revalidate
    // their full gate once if the family already has proof.
    const due = (w: SpotWorker) => !w.relayRetryAt || Date.parse(w.relayRetryAt) <= +d.now;
    const checked = new Set<string>();
    // Spots that were ready before their image had its proof wait on that alone, so the proof lets them in too.
    // Its own time: the key renewals before it had used the round's 45 s, so 17 proven spots stayed shut for three rounds (12-23 21:38 to 21:58).
    const admitHeld = () => byThen(d, performance.now() + d.policy.launchWhen.factsS * 1000, 'relay-check', Promise.all(ready.map(async w => {
      const hasHand = w.roles?.includes(hand.role) === true;
      const reviewRole = d.policy.onboard.relayReviewRole;
      const needsReview = !!reviewRole && !w.roles?.includes(reviewRole);
      if (checked.has(w.host) || (hasHand && !needsReview) || !due(w)
        || (!hasHand && w.handHeld !== undefined && !w.handHeld?.startsWith('relay:') && !w.handHeld?.startsWith(NO_PROOF))) return;
      const offer = offerById(d.policy, w.offerId);
      if (!offer || !readHandProof(d, offer.imageFamily)) return;
      checked.add(w.host);
      const gate = await handGate(d, w, offer);
      if (commitHandGate(d, w, gate)) event(d, { kind: 'hand-retry', host: w.host, held: gate.held });
    })));
    if (d.relay && hand.relayLeases.length) await admitHeld();
    if (!implEnabled || (!repairs && !waiting && !req)) return null;
    if (repairs || waiting) demand = { waiting, repairs, repairWorkers: repairs ? 1 : 0 };
    const hosts = d.launchHosts?.() ?? [];
    const eligible = ready.some(w => hosts.includes(w.host));
    // Before the first PASS, warm just one. After it, use the existing slot and fleet bounds.
    if (demand && eligible) demand.repairWorkers = Math.min(d.policy.fleet.maxWorkers, Math.ceil(repairs / d.policy.demand.slotsPerWorker));
    const pending = ready.find(w => w.host === req?.host && w.launchedAt === req.launchedAt);
    const batch = req && Object.values(ledger.batches).find(b => b.proofRequest === req.at && b.host === req.host);
    if (pending && batch) {
      if (batch.state === 'placed' || batch.goals.some(id => ledger.goals[id]?.status === 'ship')) return demand;
      if (batch.state === 'harvested' && batch.goals.length === 1) {
        const result = await nodeHand(d, 'hand-proof', pending.host, batch.id, batch.goals[0]);
        if (result.outcome === 'ok' || result.proof) {
          writeJson(path, null);
          checked.add(pending.host);
          if (d.relay && hand.relayLeases.length) await admitHeld();
          return demand;
        }
      }
    }
    // Each image earns its own first PASS. A working hand of another image must not keep this one from asking for its proof.
    const idle = ready.filter(w => !w.roles?.includes(hand.role) && due(w) && !checked.has(w.host));
    // The newest first: an old spot may have lost its way to the relay, and it must not stand in front of one that answers.
    const unproved = idle.filter(w => { const o = offerById(d.policy, w.offerId); return o && !readHandProof(d, o.imageFamily); })
      .sort((a, b) => Date.parse(b.launchedAt) - Date.parse(a.launchedAt));
    if ((!repairs && !waiting) || (eligible && !unproved.length)) {
      if (req) writeJson(path, null);
      return demand;
    }
    if (req && pending && !batch && Date.parse(req.expires) > +d.now) return demand;
    const proven = eligible ? undefined : idle.find(w => !unproved.includes(w) && offerById(d.policy, w.offerId));
    if (proven) {
      const gate = await handGate(d, proven, offerById(d.policy, proven.offerId));
      commitHandGate(d, proven, gate);
      event(d, { kind: 'hand-retry', host: proven.host, held: gate.held });
      if (!gate.held) {
        if (req) writeJson(path, null);
        return demand;
      }
    }
    // The question has its own time. Machine loads and keys can use up the round's (12-23 17:37: 68 s of 45), and then no image was ever asked for.
    const asking = performance.now() + d.policy.launchWhen.factsS * 1000;
    for (const worker of unproved) {
      if (performance.now() > asking) break;
      if ((await nodeHand(d, 'hand-lease', worker.host)).outcome !== 'ok') continue;
      const request: SpotProofRequest = { host: worker.host, launchedAt: worker.launchedAt, at: d.now.toISOString(),
        expires: new Date(+d.now + d.policy.launchWhen.placeCountMaxAgeMin * 60_000).toISOString() };   // the conductor's next round has to see it
      writeJson(path, request);
      event(d, { kind: 'hand-proof-request', ...request, repairs, waiting });
      break;
    }
    return demand;
  } catch (e) {
    event(d, { kind: 'hand-proof-held', why: String(e) });
    return demand;
  }
}

function recordHold(d: SpotDeps, row: SpotWorker, held: string | null) {
  row.handHeld = held;
  if (held?.startsWith('relay:')) row.relayRetryAt = new Date(+d.now + d.policy.onboard.relayRetryMin * 60_000).toISOString();
  else delete row.relayRetryAt;
}

function commitHandGate(d: SpotDeps, worker: SpotWorker, gate: { roles: string[]; held: string | null }) {
  return withFleetLock(d, () => {
    const fleet = readFleet(d.root);
    const current = fleet.workers.find(w => w.host === worker.host && w.launchedAt === worker.launchedAt);
    if (!current || current.state !== 'ready' || current.quarantineRetiring) return false;
    if (!gate.held) registerSpotRow(d, current, gate.roles, current.ncpu ?? null);
    else if (current.roles?.includes(d.policy.onboard.hand!.role)) return false;
    recordHold(d, current, gate.held);
    saveFleetLocked(d, fleet);
    return true;
  });
}

/** The capsule proof of one image family: a real fleet capsule PASSed end to end on a spot worker built from it. */
export interface HandProof { imageFamily: string; host: string; batch: string; at: string; envelopes: Array<{ id: string; state: string; pr: number | null }> }
const proofPath = (d: Pick<SpotDeps, 'root' | 'policy'>, family: string): string | null =>
  d.policy.onboard.hand ? join(d.root, 'spot-workers', d.policy.onboard.hand.proofDir, `${family.replace(/[^A-Za-z0-9._-]/g, '-')}.json`) : null;
/** The proof of an image family · null = none yet. */
export function readHandProof(d: Pick<SpotDeps, 'root' | 'policy'>, family: string): HandProof | null {
  const p = proofPath(d, family); return p ? readJson<HandProof | null>(p, null) : null;
}
function spotGateRamFloor(policy: SpotPolicy): number {
  const slots = loadLandChecksPolicy().slots;
  const headroom = policy.onboard.gateRamHeadroomGb;
  return slots && headroom !== undefined ? memFloorGb('tsc', slots) + headroom : Infinity;
}

function spotGateAllowed(w: SpotWorker, offer: SpotOffer | undefined, floor: number): boolean {
  // Ready rows written before detection was persisted use the offer's nominal RAM.
  return w.market !== 'spot' || (w.ramGiB ?? offer?.memGb ?? 0) >= floor;
}

/** SPOT-RELAY-KIT (12-21 01:58: `eln mission run --agent acp-hq-relay` on a fresh spot died «ELANOUS_BRAIN_RELAY_URL is not set» — the kit
 *  never wrote the URL). The relay readiness fact of one spot: ok · missing-url (no address on HQ or on the spot) · no-token · unreachable (both are there and HQ did not answer,
 *  or HQ could not write its address onto the spot: a lost connection is not a missing address). */
export type RelayFact = 'ok' | 'missing-url' | 'no-token' | 'unreachable' | 'no-notice';
export interface SpotRelayKit {
  /** HQ's advertised relay (<state>/brain-relay/url of the serving relay) · url null = none serving, with why */
  hqUrl(): { url: string | null; why: string };
  /** write the URL — only the URL — to <state>/brain-relay/url on the spot */
  writeUrl(host: string, url: string): Promise<{ ok: boolean; detail: string }>;
  /** renew the host's brain-relay token lease (fleet-conductor mission_door.lease_argv · the guardian's lease door for a spot) */
  renew(host: string): Promise<{ ok: boolean; detail: string }>;
  /** `eln brain relay status` ON the spot with no env: it must answer · missing names the half it lacks */
  status(host: string): Promise<{ ok: boolean; missing?: 'url' | 'token'; detail: string }>;
  /** SPOT-NOTICE-PATH: the spot's own reclaim watcher sends HQ a «test» signal (12-21~22: 25 reclaims, none reached HQ as a notice) */
  notice?(host: string): Promise<{ ok: boolean; detail: string }>;
}
/** The readiness of the relay on one spot, first failing step wins: HQ serves (url) → the kit file written → token renewed → status answers. */
export async function relayReadiness(kit: SpotRelayKit, host: string): Promise<{ relay: RelayFact; why: string }> {
  const guard = async <T>(f: () => Promise<T>, fail: (e: string) => T): Promise<T> => { try { return await f(); } catch (e) { return fail(String((e as Error)?.message ?? e)); } };
  const hq = kit.hqUrl();
  if (!hq.url) return { relay: 'missing-url', why: hq.why };
  const wrote = await guard(() => kit.writeUrl(host, hq.url!), detail => ({ ok: false, detail }));
  if (!wrote.ok) return { relay: 'unreachable', why: `relay url not written on ${host}: ${wrote.detail}`.slice(0, 200) };
  const renewed = await guard(() => kit.renew(host), detail => ({ ok: false, detail }));
  if (!renewed.ok) return { relay: 'no-token', why: `brain-relay lease: ${renewed.detail}`.slice(0, 200) };
  const st = await guard(() => kit.status(host), detail => ({ ok: false, detail } as Awaited<ReturnType<SpotRelayKit['status']>>));
  if (st.ok) {
    const sent = kit.notice ? await guard(() => kit.notice!(host), detail => ({ ok: false, detail })) : { ok: true, detail: '' };
    if (!sent.ok) return { relay: 'no-notice', why: `a reclaim notice from ${host} does not reach HQ: ${sent.detail}`.slice(0, 200) };
    return { relay: 'ok', why: 'relay status answered on the spot' };
  }
  return { relay: st.missing === 'token' ? 'no-token' : st.missing === 'url' ? 'missing-url' : 'unreachable', why: `relay status did not answer on ${host}: ${st.detail}`.slice(0, 200) };
}

/** SPOT-DELETE-ASKS-THE-DISK: HQ cannot ask a gateway spot what only its disk holds, so nothing that makes work runs on one: no implement
 *  body or captain. Checks and reviews leave their answer with HQ. */
const makesWork = (roleOrStage: string | undefined, pol: SpotPolicy): boolean =>
  roleOrStage !== undefined && ['impl', 'fleet-goal', pol.onboard.hand?.role].includes(roleOrStage);

/** What the pull road gets a share of: servers for tests and checks. A server bought for one of them takes both, as on the other road. */
const PULL_SHARE_STAGES = ['test', 'pregate', 'tsc'];

/** PULL-ROAD-SHARE: does this new AWS spot take the pull road? Of the living test and check spots at most `percent` (at least one when it is
 *  above 0) and at most `max_live` do. After a start on that road that failed, the other road is used for the rest of the hold time. */
export function pullRoadTurn(fleet: Pick<SpotFleet, 'workers'>, pol: Pick<SpotPolicy, 'gateway' | 'scaleUp'>, next: Pick<SpotWorker, 'provider' | 'market' | 'stage'>, now: Date): boolean {
  const g = pol.gateway, { percent, max_live } = g?.share ?? { percent: 0, max_live: 0 };
  const ours = (w: Pick<SpotWorker, 'provider' | 'market' | 'stage'>) => w.provider === 'aws' && w.market === 'spot' && !!w.stage && PULL_SHARE_STAGES.includes(w.stage);
  if (!g?.admin || !g.group || !percent || !ours(next)) return false;
  const rows = fleet.workers.filter(ours), pulled = rows.filter(w => w.transport === 'gateway');
  const failedAt = (w: SpotWorker) => parseTs(w.failureAt ?? (w.state === 'failed' ? w.stateAt : undefined));
  if (pulled.some(w => { const at = failedAt(w); return !!at && minutesBetween(now, at) < pol.scaleUp.providerStop.holdH * 60; })) return false;
  const living = (all: SpotWorker[]) => all.filter(w => !w.endedAt && w.state !== 'failed').length;
  return living(pulled) < Math.min(max_live, Math.ceil((living(rows) + 1) * percent / 100));
}

/** The roles this worker gets now: `hand` only with its image's proof AND the key lease done AND the relay answering (else held · with why). */
async function handGate(d: SpotDeps, w: SpotWorker, offer: SpotOffer | undefined): Promise<{ roles: string[]; held: string | null; relay?: RelayFact }> {
  const h = d.policy.onboard.hand;
  const ramGiB = w.ramGiB ?? loadOnboardLedger(d.root).reverse().find(row => row.host === w.host && row.outcome === 'registered')?.detection?.ramGiB;
  const all = spotGateAllowed({ ...w, ramGiB }, offer, spotGateRamFloor(d.policy))
    ? d.policy.onboard.registerRoles : d.policy.onboard.registerRoles.filter(role => role !== 'gate');
  if (!h || !all.includes(h.role)) return { roles: [...all], held: null };
  const without = all.filter(r => r !== h.role);
  if (w.checksOnly) return { roles: without, held: `checks only: ${w.checksOnly}` };
  if (w.transport === 'gateway') return { roles: without, held: 'gateway spot: HQ cannot ask what only its disk holds' };
  const refused = d.keyRefusal?.(w.host);
  if (refused) return { roles: without, held: refused };
  const family = offer?.imageFamily ?? null;
  if (!family || !readHandProof(d, family)) return { roles: without, held: `${NO_PROOF} ${family ?? '?'} (spot-workers hand-proof)` };
  if (!d.lease) return { roles: without, held: 'no lease port' };
  const l = h.secretLeases.length ? await d.lease(w.host, h.secretLeases) : { ok: true, detail: '' };
  if (!l.ok) return { roles: without, held: `secret lease: ${l.detail.slice(0, 160)}` };
  const relay = await prepareRelay(d, w.host, h.relayLeases);
  if (relay.held) return { roles: without, ...relay };
  // It could not think or hand in a commit before: an answering relay alone does not open it again.
  const again = /^relay: (think|commit) · /u.exec(w.handHeld ?? '') ? await d.tryWork?.think(w.host) ?? await d.tryWork?.commit(w.host) : null;
  const reviewRole = d.policy.onboard.relayReviewRole;
  const roles = relay.relay === 'ok' && w.market === 'spot' && reviewRole && !all.includes(reviewRole)
    ? [...all, reviewRole] : [...all];
  return again ? { roles: without, held: `relay: think · ${again}` } : { roles, ...relay };
}

/** Both the proof capsule and a promoted hand need an answering relay. */
async function prepareRelay(d: SpotDeps, host: string, ids: readonly string[]) {
  if (!d.relay || !ids.length) {
    await relayLease(d, host, ids);
    return { held: null };
  }
  // Only a spot is taken back by the cloud, and HQ takes that signal from spots only. A fixed server was refused here for good (12-23 43c7fb74).
  const spot = loadFleet(d.root).workers.find(w => w.host === host && !w.endedAt)?.market === 'spot';
  const r = await relayReadiness(spot ? d.relay : { ...d.relay, notice: undefined }, host);
  event(d, { kind: 'relay-ready', host, relay: r.relay, why: r.why });
  return { relay: r.relay, held: r.relay === 'ok' ? null : `relay: ${r.relay} · ${r.why}` };
}
/** HQ-ACP-RELAY (WORKER-UNIFY §20): the relay token onto a hand host — best effort. A failure never holds the hand role: the capsule
 *  then names «no brain-relay token» and thinks with its fallback brain (the keys above). The event says which. */
async function relayLease(d: SpotDeps, host: string, ids: readonly string[]): Promise<void> {
  if (!ids.length || !d.lease) return;
  const r = await d.lease(host, [...ids]).catch((e: unknown) => ({ ok: false, detail: String((e as Error)?.message ?? e) }));
  event(d, { kind: 'relay-lease', host, ok: r.ok, detail: r.detail.slice(0, 200) });
}
/** SPOT-WORK-KINDS-EXPAND · pure: the declared tags of a guardian spot row — onboard.register_tags ⊕ (billing_tag) the billing axis
 *  from the worker's market (an on-demand fallback worker is billing:ondemand, never billing:spot) ⊕ HOST-CLASS-FROM-LEDGER the
 *  `cloud:` axis from the worker's own offer provider (the ledger names the provider — no reader infers it from the host name). */
export function spotRowTags(pol: SpotPolicy, market: SpotOffer['market'], provider?: SpotOffer['provider']): string[] {
  return [...pol.onboard.registerTags, ...(pol.onboard.billingTag ? [market === 'spot' ? 'billing:spot' : 'billing:ondemand'] : []),
    ...(provider ? [`cloud:${provider}`] : [])];
}
/** SPOT-WORK-KINDS-EXPAND: the ready rows follow the policy tags on every watch tick — removing a tag from the YAML removes it from
 *  the live rows within a minute (a revert needs no re-registration). Hosts whose row changed. */
export function syncSpotRowTags(d: Pick<SpotDeps, 'root' | 'policy' | 'facts'>): string[] {
  const retag = d.facts?.retag; // a port without retag (sims · older wiring) = no sync
  if (!retag) return [];
  const changed: string[] = [];
  const floor = spotGateRamFloor(d.policy);
  const legacyRam = new Map(loadOnboardLedger(d.root).filter(row => row.outcome === 'registered')
    .map(row => [row.host, row.detection?.ramGiB]));
  for (const w of loadFleet(d.root).workers.filter(x => disposable(x) && x.transport !== 'gateway' && x.state === 'ready')) {
    const ramGiB = w.ramGiB ?? legacyRam.get(w.host);
    const stripGate = !spotGateAllowed({ ...w, ramGiB }, offerById(d.policy, w.offerId), floor);
    try { if (retag(w.host, spotRowTags(d.policy, w.market, w.provider), stripGate, { tailnetIp: w.tailnetIp, ramGiB })) changed.push(w.host); } catch { /* next tick */ }
  }
  return changed;
}
/** SPOT-HOSTCAP-FROM-POLICY: an onboarded spot's gate-remote slot cap comes from policy demand.slots_per_worker, bounded by RAM. */
export function spotOnboardSlotsCap(policy: Pick<SpotPolicy, 'demand'>, ramGiB: number | null | undefined, slotLimits?: { reserveGb: number; gateGb: number }): number {
  const target = Math.max(1, Math.min(MAX_HOST_CAP, Math.floor(policy.demand.slotsPerWorker)));
  if (typeof ramGiB !== 'number' || !Number.isFinite(ramGiB) || ramGiB <= 0) return Math.min(target, 2);
  const { reserveGb, gateGb } = slotLimits ?? (() => {
    try {
      const s = loadLandChecksPolicy().slots;
      if (s) return { reserveGb: s.memReserveGateSpotGb ?? s.memReserveGb, gateGb: s.memGb.gates ?? s.memGb.tsc };
    } catch { /* fall through */ }
    return { reserveGb: 8, gateGb: 4 };
  })();
  const byRam = Math.max(1, Math.floor(Math.max(0, ramGiB - reserveGb) / gateGb));
  return Math.max(1, Math.min(target, byRam, MAX_HOST_CAP));
}

function registerSpotRow(d: SpotDeps, w: SpotWorker, roles: string[], ncpu: number | null): void {
  const spot = disposable(w);
  const tags = !spot ? spotRowTags(d.policy, w.market, w.provider).filter(t => !t.startsWith('role:') || roles.includes(t.slice(5)))
    : spotRowTags(d.policy, w.market, w.provider);
  d.facts.register(w.host, { roles, paid: true, paidApproved: true, preemptible: spot, ...(spot ? { spotProfile: { tailnetIp: w.tailnetIp, ramGiB: w.ramGiB } } : {}), ...(ncpu !== null ? { ncpu } : {}), ...(tags.length ? { tags: [...tags] } : {}), priority: 40,
    note: `${GUARDIAN_SPOT_NOTE} ${w.market} ${w.offerId} ${w.instanceId ?? ''} · $${w.hourlyUsd}/h · ${spot ? 'disposable (going-away facts)' : 'fixed'}` });
  w.roles = roles; if (ncpu !== null) w.ncpu = ncpu;
  if (w.deskRequestIds?.length && d.deskRows) {
    const { activeRefusals } = require('../kit/gate-desk/live.js') as typeof import('../kit/gate-desk/live.js');
    const matching = activeRefusals(d.deskRows(), +d.now).filter(s => isRoutePurpose(s.lane) && servesPurpose(roles, s.lane)
      && (s.purpose.startsWith('lane:') || tags.includes(s.purpose))).map(s => s.requestId);
    w.deskRequestIds = w.deskRequestIds.filter(id => matching.includes(id));
  }
}
/** Pure: a batch output → the proof envelopes (done ⊕ a PR) · empty = no PASS. */
export function passedEnvelopes(batchOut: string): HandProof['envelopes'] {
  const b = parseBatchOut(batchOut);
  if (!b) return [];
  return b.envelopes.filter(e => e.state === 'done').map(e => {
    const url = /\/pull\/(\d+)\b/.exec(e.summary);
    return { id: e.id, state: e.state, pr: childResultOf(e.summary)?.pr ?? (url ? Number(url[1]) : null) };
  }).filter(e => e.pr !== null);
}
/** hand-lease <host> — the brain keys onto one ready spot worker (before its proof capsule) · hand-proof <host> <batch> — a PASS on it
 *  writes the image's proof and gives the host the hand role (lease first). Only rows of the guardian's own fleet, never a host name. */
export async function nodeHand(d: SpotDeps, step: 'hand-lease' | 'hand-proof', host: string, batchId?: string, goalId?: string): Promise<Out> {
  const h = d.policy.onboard.hand;
  if (!h) return { outcome: 'error', error: 'onboard.hand not in the policy' };
  const fleet = loadFleet(d.root);
  const w = fleet.workers.find(x => x.host === host && x.state === 'ready');
  if (!w) return { outcome: 'error', error: `${host} is not a ready spot worker of the guardian's fleet` };
  if (w.transport === 'gateway') return { outcome: 'error', error: 'Gateway workers cannot receive secrets' };
  if (!d.lease) return { outcome: 'error', error: 'no lease port' };
  const refused = d.keyRefusal?.(host);
  if (refused) return { outcome: 'held', handHeld: refused };
  if (step === 'hand-lease') {
    const l = h.secretLeases.length ? await d.lease(host, h.secretLeases) : { ok: true, detail: '' };
    event(d, { kind: 'hand-lease', host, ok: l.ok, detail: l.detail.slice(0, 200) });
    if (l.ok) {
      const relay = await prepareRelay(d, host, h.relayLeases);
      if (relay.held) {
        commitHandGate(d, w, { roles: w.roles ?? [], held: relay.held });
        return { outcome: 'held', handHeld: relay.held };
      }
    }
    return { outcome: l.ok ? 'ok' : 'fail', detail: l.detail };
  }
  if (!batchId || !/^[A-Za-z0-9._-]+$/.test(batchId)) return { outcome: 'error', error: 'batch id required' };
  const out = d.readBatch?.(host, batchId) ?? null;
  const own = out ? passedEnvelopes(out) : [];
  const shipped = (d.shippedBatch?.(host, batchId) ?? []).filter(e => !own.some(o => o.id === e.id));
  const passed = [...own, ...shipped].filter(e => goalId === undefined || e.id === goalId);
  // A goal answered with «split it» ran no body: that says nothing about the image. The next goal is asked for.
  const split = !passed.length && out !== null && parseBatchOut(out)?.envelopes.some(e => (goalId === undefined || e.id === goalId) && /: split into \d+ pieces?\b/u.test(e.summary));
  if (split) { event(d, { kind: 'hand-proof', host, batch: batchId, ok: null, why: 'the goal was split, so no body ran' }); return { outcome: 'again', why: 'the goal was split, so no body ran on this image' }; }
  if (!passed.length) { event(d, { kind: 'hand-proof', host, batch: batchId, ok: false }); return { outcome: 'fail', why: out ? 'no done envelope with a PR (and no HQ-shipped PR)' : 'no batch output' }; }
  const offer = offerById(d.policy, w.offerId);
  if (!offer) return { outcome: 'error', error: `unknown offer ${w.offerId}` };
  const proof: HandProof = { imageFamily: offer.imageFamily, host, batch: batchId, at: d.now.toISOString(), envelopes: passed };
  writeJson(proofPath(d, offer.imageFamily)!, proof);
  const gate = await handGate(d, w, offer);
  if (!commitHandGate(d, w, gate)) return { outcome: 'held', why: 'worker no longer ready' };
  event(d, { kind: 'hand-proof', host, batch: batchId, ok: true, imageFamily: offer.imageFamily, prs: passed.map(e => e.pr), roles: gate.roles, ...(gate.relay ? { relay: gate.relay } : {}), ...(gate.held ? { handHeld: gate.held } : {}) });
  return { outcome: gate.held ? 'held' : 'ok', proof, roles: gate.roles, ...(gate.held ? { handHeld: gate.held } : {}) };
}

/** The version a new worker is brought to, and the checkout it is built from. */
const packTarget = (pol: SpotPolicy, hqSha: string | null) => hqSha && /^[0-9a-f]{40}$/.test(hqSha) && pol.onboard.catchupSourceDir
  ? { wantSha: hqSha, sourceDir: pol.onboard.catchupSourceDir } : {};
const packsFile = (d: SpotDeps) => join(dirOf(d), 'packs.json');
interface PackAsk { want?: string; at?: string; hosts?: string[]; done?: boolean; ready?: string }
/** The version a new worker starts on: HQ's, or the last one that has its packs while HQ's are still being made. Building it on the worker took
 *  10 to 20 minutes, and 12-23 had an install every hour. A version newer than HQ's (HQ went back) or too old for new work is never used. */
export function launchSha(d: SpotDeps): string | null {
  const hq = d.hqSha?.() ?? null, ready = readJson<PackAsk | null>(packsFile(d), null)?.ready;
  if (!hq || !ready || ready === hq || !d.commitAt) return hq;
  const [mine, now] = [d.commitAt(ready), d.commitAt(hq)];
  return mine === null || now === null || mine > now || now - mine > warmPolicy(d.stateRoot).stale_hours * 3600 ? hq : ready;
}
/** The kinds of machine whose newest pack is older than `hours` and not of HQ's version: a new machine of that kind builds everything itself. */
export function latePackKinds(said: string, want: string | null, now: Date, hours: number): { kind: string; hours: number }[] {
  const rows = new Map([...said.matchAll(/^kind (\S+) (\S+) ([0-9a-f]{40})$/gm)].map(m =>
    [m[1]!, { at: Date.parse(/(Z|[+-]\d\d:\d\d)$/.test(m[2]!) ? m[2]! : `${m[2]}Z`), commit: m[3]! }]));
  return [...rows].map(([kind, r]) => ({ kind, commit: r.commit, hours: Math.floor((+now - r.at) / 3_600_000) }))
    .filter(r => want && r.commit !== want && r.hours >= hours).map(r => ({ kind: r.kind, hours: r.hours }));
}
const refusedPacksFile = (d: SpotDeps) => join(dirOf(d), 'packs-refused.json');
/** The kinds of machine on which this version's pack did not run. */
export function refusedPacks(d: SpotDeps, want: string | null): string[] {
  const row = readJson<{ want?: string; boxes?: string[] } | null>(refusedPacksFile(d), null);
  return want && row?.want === want ? row.boxes ?? [] : [];
}
const packArgs = (pol: SpotPolicy, hqSha: string | null) => ({ ...packTarget(pol, hqSha), joinBucket: pol.providers.joinBucket, joinRegion: pol.providers.joinRegion, source: pol.providers.source });

// Exact versions used by spot catch-up; a new readiness module must have an explicit pin.
const SPOT_NATIVE_PINS: Readonly<Record<string, string>> = { 'node-pty': '1.1.0', bufferutil: '4.1.0' };
export function spotNativePackages(native: readonly string[]): string[] {
  return native.map(name => {
    const version = Object.hasOwn(SPOT_NATIVE_PINS, name) ? SPOT_NATIVE_PINS[name] : undefined;
    if (!version || !/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`missing exact spot native pin: ${name}`);
    return `${name}@${version}`;
  });
}

/** Catch-up always installs the readiness packages, even without a target commit. */
export function catchupArg(pol: SpotPolicy, hqSha: string | null, gateMirror: string | null = null) {
  const { repoPaths: paths, native } = loadReadinessPolicy();
  const nativePackages = spotNativePackages(native);
  const target = packTarget(pol, hqSha);
  const { loadFleetConductorPolicy } = require('../kit/fleet-conductor/graph-nodes.js') as typeof import('../kit/fleet-conductor/graph-nodes.js');
  const policy = loadFleetConductorPolicy();
  // Repeated catchup must leave an existing fleet checkout alone.
  const checkoutScript = `test -e ${remoteHomePath(policy.placement.remoteRepo)}/.git || {\n${fleetCheckoutScript(policy)}\n}`;
  const repoPaths = [...new Set([...paths, policy.placement.remoteRepo.replace(/^~\//, '')])];
  return { ...target, checkoutScript, aptPackages: spotAptPackages(pol.providers.aptPackages), workDir: hostPath('work', { owner: 'fleet' }), ...(gateMirror ? { gateMirror, verifyPush: true } : {}), repoPaths, nativePackages,
    ...(pol.onboard.gitIdentity ? { gitIdentity: pol.onboard.gitIdentity } : {}) };
}

export function retryMachineOnboarding(d: SpotDeps, worker: SpotWorker) {
  withFleetLock(d, () => {
    const fleet = readFleet(d.root);
    const row = fleet.workers.find(w => w.host === worker.host);
    if (!row || row.instanceId !== worker.instanceId || row.endedAt || row.quarantineRetiring ||
        row.notice || !['ready', 'failed', 'onboarding'].includes(row.state) || failedInspectionHold(d, row)) throw Error('Worker changed or held for inspection');
    setState(row, 'onboarding', d.now); row.handed = false;
    saveFleetLocked(d, fleet);
  });
}

export async function nodeOnboard(d: SpotDeps, host?: string): Promise<Out> {
  const fleet = loadFleet(d.root);
  const workers = fleet.workers.filter(w => w.state === 'onboarding' && (!host || w.host === host));
  if (!workers.length) return { outcome: 'fail', why: 'no onboarding worker' };
  const outcomes = await Promise.all(workers.map(async w => {
    if (w.transport !== 'gateway') return onboardSpotWorker(d, w.host);
    // Gateway seats live in the fleet ledger only. Publishing to SSH placement would trigger SSH HEAL and secret leases.
    const probe = await actuateSpot(d, 'heartbeat', w.host, transportArgs(d.policy, w));
    const status = lastJson(probe);
    const ok = probe.status === 0 && status.ready === true && typeof status.heartbeat === 'number';
    const lost = commitOnboarding(d, w.host, row => {
      if (ok) row.lastHeartbeat = Number(status.heartbeat);
      else row.failureAt = d.now.toISOString();
      if (ok) row.onboardedAt ??= (d.readyClock?.() ?? d.now).toISOString();
      setState(row, ok ? 'ready' : 'failed', d.now, ok ? 'gateway heartbeat' : 'gateway unavailable');
    });
    event(d, { kind: 'gateway-onboard', host: w.host, ok, lost });
    return ok && !lost ? { outcome: 'registered' as const, host: w.host, handHeld: undefined }
      : { outcome: 'incident' as const, host: w.host, step: 'heartbeat' };
  }));
  await reconcileRepair(d);
  const current = loadFleet(d.root);
  const results = outcomes.map(result => result.outcome === 'registered'
    ? { outcome: result.handHeld?.startsWith('relay: think · ') ? 'fail' : 'ok', host: result.host, roles: current.workers.find(w => w.host === result.host)?.roles,
        ...(result.handHeld ? { handHeld: result.handHeld } : {}) }
    : { outcome: 'fail', host: result.host, step: result.step, ...('reason' in result ? { why: result.reason } : {}) });
  if (host) return results[0]!;
  const cleanup = current.workers.some(w => w.state === 'failed' && !w.endedAt);
  return { outcome: cleanup || results.some(r => r.outcome === 'fail') ? 'fail' : 'ok', results };
}

/** SPOT-ONBOARD-CATCHUP-TIMEOUT (첫 조각 · 12-17 01:06Z live: seven spots joined, then no onboard / onboard-fail row for 55 min —
 *  the onboard node hit its 30 min timeout inside the steps and was killed, so nothing said WHICH step hung). Each onboarding step
 *  writes a start row and an end row (rc · wall ms · stderr tail) as it happens, stamped with the wall clock (`at`) — the run's
 *  `ts` is the node's start. A start with no end = the step that hung. Pure over its emit and clock. */
export function withStepEvents(actuate: (step: string, host: string, tag: string) => Promise<ActResult>,
  emit: (row: Record<string, unknown>) => void, clock: () => number = Date.now): (step: string, host: string, tag: string) => Promise<ActResult> {
  // r1: a row that cannot be written never stops or masks the step · a stderr tail never carries a token-like run
  let emitFailures = 0;
  const safeEmit = (row: Record<string, unknown>) => {
    try { emit(row); } catch {
      const marker = { ...row, kind: 'onboard-step-emit-failed', count: ++emitFailures };
      try { emit(marker); } catch { /* stderr is independent of the event file */ }
      console.error(JSON.stringify(marker));
    }
  };
  const tailOf = (text: string) => text.slice(-160).replace(/[A-Za-z0-9_\-+/=]{24,}/gu, '«redacted»');
  return async (step, host, tag) => {
    const t0 = clock(), attempt = crypto.randomUUID();
    safeEmit({ kind: 'onboard-step', attempt, host, step, phase: 'start', at: new Date(t0).toISOString() });
    try {
      const r = await actuate(step, host, tag);
      const t1 = clock();
      safeEmit({ kind: 'onboard-step', attempt, host, step, phase: 'end', at: new Date(t1).toISOString(), rc: r.status, ms: t1 - t0, ...(r.status !== 0 ? { err: tailOf(r.stderr) } : {}) });
      return r;
    } catch (error) {
      const t1 = clock();
      safeEmit({ kind: 'onboard-step', attempt, host, step, phase: 'end', at: new Date(t1).toISOString(), rc: null, ms: t1 - t0, err: tailOf(String(error)) });
      throw error;
    }
  };
}

/** The worker takes source from the bucket at boot and prepares its local mirror without a GitHub login. */
async function sourceStep(d: SpotDeps, host: string, tag: string, named: (head: string) => void): Promise<ActResult> {
  if (!d.hqRepo || !d.gateMirror) return { status: 1, stdout: '', stderr: 'HQ source bundle unavailable' };
  let gateMirror: string | null;
  try { gateMirror = d.gateMirror(); }
  catch (error) { return { status: 1, stdout: '', stderr: `gate mirror config unreadable: ${error instanceof Error ? error.message : String(error)}` }; }
  if (!gateMirror) return { status: 1, stdout: '', stderr: 'HQ source mirror unavailable' };
  const { loadSourceTreePolicy } = require('../kit/remote-hand/cloud-vm-ready.js') as typeof import('../kit/remote-hand/cloud-vm-ready.js');
  const sent = await actuateSpot(d, 'source', host, { gateMirror, repoDir: workerRepoDir(d.policy), hqRepo: d.hqRepo(), origin: loadSourceTreePolicy().origin });
  if (sent.status !== 0) return sent;
  const head = lastJson(sent).main;
  if (typeof head !== 'string' || !/^[a-f0-9]{40}$/.test(head)) return { status: 1, stdout: '', stderr: 'source-head-invalid' };
  named(head);
  return d.resAsync ? d.resAsync('sanitize', host, tag) : d.res('sanitize', host, tag);
}

/** SPOT-GATE-MIRROR: an unreadable gate-remote config is an onboarding failure (never «caught up» without the pregate mirror). */
export async function catchupStep(d: SpotDeps, host: string): Promise<ActResult> {
  let mirror: string | null;
  try { mirror = d.gateMirror ? d.gateMirror() : null; }
  catch (error) { return { status: 1, stdout: '', stderr: `gate mirror config unreadable: ${error instanceof Error ? error.message : String(error)}` }; }
  // SPOT-GATE-MIRROR-SEED: the worker's golden checkout seeds an empty gate mirror (spot-actuator version) — main only, once
  const args = catchupArg(d.policy, d.hqSha?.() ?? null, mirror);
  const startSha = loadFleet(d.root).workers.find(w => w.host === host && !w.endedAt)?.hqSha;
  const done = await actuateSpot(d, 'version', host, { ...args, ...(startSha ? { startSha } : {}), ...(mirror ? { repoDir: workerRepoDir(d.policy) } : {}) });
  const { pack, built, packRefused, behind } = done.status === 0 ? lastJson(done) : {};
  const { wantSha } = args as { wantSha?: string };
  // A worker launched before HQ's last install brought the pack of that older version: it says nothing about the one HQ has now.
  if (wantSha && (!startSha || startSha === wantSha) && typeof packRefused === 'string') writeJson(refusedPacksFile(d), { want: wantSha, boxes: [...new Set([...refusedPacks(d, wantSha), packRefused])] });
  if (pack !== undefined) event(d, { kind: 'spot-pack-taken', host, pack, built, ...(behind ? { behind } : {}) });
  return done;
}

/** SPOT-CATCHUP-FROM-BUNDLE: soon after HQ has a new version, a fixed server of each kind that has it too makes the pack for new workers. They
 *  get the version some minutes after HQ, so it is asked again until every kind has its pack. A spot makes none: its firewall closes the bucket. */
export function startSpotPacks(d: SpotDeps): boolean {
  const { wantSha } = packTarget(d.policy, d.hqSha?.() ?? null) as { wantSha?: string };
  if (!wantSha || !d.packMakers || !d.makePacks) return false;
  const file = packsFile(d);
  const last = readJson<PackAsk | null>(file, null);
  if (last?.want === wantSha) {
    if (last.done) return false;
    if (d.packsDone?.(wantSha)) {
      // A kind that only a reserved server can make may come later. The others are ready now; that one is asked again.
      const later = /^later (.+)$/m.exec(d.packsSaid?.() ?? '')?.[1];
      if (last.ready !== wantSha || !later) {
        writeJson(file, { ...last, ready: wantSha, ...(later ? {} : { done: true }) });
        event(d, { kind: 'spot-packs-ready', want: wantSha, ...(later ? { later } : {}) }); return false;
      }
    }
    if (minutesBetween(d.now, parseTs(last.at) ?? d.now) < d.policy.onboard.packRetryMin) return false;
  }
  const hosts = d.packMakers();
  if (!hosts.length) return false;
  const ready = last?.ready ?? (last?.done ? last.want : undefined);
  writeJson(file, { want: wantSha, at: d.now.toISOString(), hosts, ...(ready ? { ready } : {}) });
  d.makePacks(hosts, packArgs(d.policy, wantSha));
  event(d, { kind: 'spot-packs-started', want: wantSha, hosts });
  return true;
}

/** CLI dispatch uses the guardian ledger so an untracked hostname keeps the generic onboarding path. */
export async function onboardManagedSpot(root: string, host: string, input: { requester: string; reason: string }): Promise<OnboardOutcome | undefined> {
  const fleet = loadFleet(root);
  const worker = fleet.workers.find(w => w.host === host.trim().toLowerCase());
  if (!worker) return undefined;
  return onboardSpotWorker({ ...liveDeps(), root }, worker.host, input);
}

async function onboardSpotWorker(d: SpotDeps, host: string,
  input?: { requester: string; reason: string }): Promise<OnboardOutcome & { handHeld?: string }> {
  const incident = (reason: string): OnboardOutcome => ({ outcome: 'incident', host, step: 'detect', rc: 1, reason });
  if (!/^[a-z0-9][a-z0-9._-]{0,62}$/.test(host)) return incident('invalid spot host');
  let lock;
  try { lock = await acquireLockAsync(join(dirOf(d), `onboard-${host}.lock`), { breakDeadHolder: true }); }
  catch (error) { return incident(`spot onboarding lock: ${String(error)}`); }
  try {
    const fleet = loadFleet(d.root);
    const worker = fleet.workers.find(w => w.host === host);
    if (worker?.state !== 'onboarding') return incident(`spot worker is ${worker?.state ?? 'absent'}; expected onboarding`);
    if (worker.transport === 'gateway') return incident('Use the gateway heartbeat onboarding node');
    const stamp = () => { commitOnboarding(d, host, row => { row.stateAt = (d.readyClock?.() ?? new Date()).toISOString(); }); };
    // The wait for a slot is not the worker's: while its process lives, the wait never makes it «stuck». A process that ends stops saying so.
    const waiting = setInterval(stamp, d.policy.fleet.joinTimeoutMin * 60_000 / 3);
    return await withOnboardSlot(dirOf(d), d.policy.onboard.concurrency, async () => {
      clearInterval(waiting);
      const current = loadFleet(d.root).workers.find(row => row.host === host);
      if (current?.state !== 'onboarding') return incident('Worker changed while waiting for an onboarding slot');
      stamp();   // its own clock starts with its preparation
      return onboardLockedSpot(d, current, input);
    }).finally(() => clearInterval(waiting));
  } finally { lock.release(); }
}

/**
 * The onboarding row's last write. nodeWatch takes the fleet lock, not the per-host onboarding lock, so a preemption seen during the
 * long smoke may already have turned the row draining/gone. Under the fleet lock this re-reads the disk row and applies the change
 * only while it is still «onboarding» — else returns the state that won (a preemption is never overwritten).
 */
export function commitOnboarding(d: Pick<SpotDeps, 'root' | 'now'>, host: string, apply: (row: SpotWorker, fleet: SpotFleet) => void, waitMs?: number): string | null {
  return withFleetLock(d, () => {
    const disk = readFleet(d.root);
    const row = disk.workers.find(x => x.host === host);
    if (row?.quarantineRetiring) return 'retiring';
    if (row?.state !== 'onboarding') return row?.state ?? 'absent';
    apply(row, disk);
    saveFleetLocked(d, disk);
    return null;
  }, waitMs);
}

async function onboardLockedSpot(d: SpotDeps, w: SpotWorker,
  input = { requester: 'guardian-spot', reason: `spot worker ${w.offerId}` }): Promise<OnboardOutcome & { handHeld?: string }> {
  const offer = offerById(d.policy, w.offerId);
  let sourceHead: string | undefined;
  const actuate = withStepEvents(async (step: string, host: string, tag: string): Promise<ActResult> =>
    step === 'catchup' ? catchupStep(d, host)
      : step === 'sanitize' ? sourceStep(d, host, tag, head => { sourceHead = head; })
      : step === 'auth' ? actuateSpot(d, 'auth', host, { repoDir: workerRepoDir(d.policy), fixed: w.fixed === true })
      : step === 'smoke' ? actuateSpot(d, 'smoke', host, { ...(offer ? offerArg(offer, d.policy) : {}), ...taskArg(d.policy, d.policy.onboard.smokeTests) })
      : d.resAsync ? d.resAsync(step, host, tag) : d.res(step, host, tag), row => event(d, row));
  let held: string | null = null, gate: { roles: string[]; held: string | null } | undefined;
  // Start the new health revision under lock, sweep outside it, then recheck preemption before publishing.
  const commit = async (detection: { cpus: number; os: string; ramGiB: number }, register: OnboardRegister, only?: readonly string[]) => {
    w.ramGiB = detection.ramGiB;
    gate ??= await handGate(d, w, offer);   // the lease ssh runs before the lock (a lock holder never waits on the network)
    held ??= gate.held;
    const roles = only ? gate.roles.filter(r => only.includes(r)) : gate.roles;
    const prepare = Boolean(d.readiness && d.worldLedgerPath);
    if (d.readiness && d.worldLedgerPath) {
      const lost = await whenLedgerFree(d, wait => commitOnboarding(d, w.host, () => {
        registerSpotRow(d, w, roles, detection.cpus);
        const error = register(true);
        if (error) throw new Error(error);
      }, wait));
      if (lost) throw new Error(`worker turned ${lost}`);
      const ledgerPath = d.worldLedgerPath;
      const policy = loadReadinessPolicy();
      const hosts = resourceFacts({ ledgerPath, policyFile: d.readiness.policyFile, fresh: true, allowFallback: false }).hosts
        .filter(f => f.host === w.host && f.registryHealth === 'ready');
      const report = await sweepReadiness({ policy, done: liveReadinessGate().done, hosts,
        tipEpoch: d.readiness.tipEpoch ?? originTipEpoch(policy), role: d.readiness.role ?? liveRoleCtx(), addresses: serverAddresses(d.root), ssh: d.readiness.ssh, now: () => new Date(),
        // The source it was made from can be hours old. A new worker is also asked whether its folders are whole, and only main is mended here.
        moment: 'start', apply: async (action, fact) => action === 'main-copy' && !!d.readiness?.ssh && refreshMainCopy(fact.host, d.readiness.ssh, policy.sweep.probeTimeoutS * 1000, d.hqRepo?.()),
        writeRows: rows => liveWriteRows(rows, ledgerPath) });
      const probe = report.results[0];
      event(d, { kind: 'onboard-readiness', host: w.host, outcome: probe?.outcome ?? 'skipped',
        why: probe?.why, written: report.written, writeFailed: report.writeFailed });
    }
    const error = await whenLedgerFree(d, wait => withFleetLock(d, () => {
      const disk = readFleet(d.root);
      const row = disk.workers.find(x => x.host === w.host);
      if (row?.quarantineRetiring) return 'spot worker is retiring from quarantine';
      if (row?.state !== 'onboarding') return `spot worker turned ${row?.state ?? 'absent'} during onboarding`;
      if (!prepare) registerSpotRow(d, w, roles, detection.cpus);
      if (d.readiness && d.worldLedgerPath) {
        const fact = resourceFacts({ ledgerPath: d.worldLedgerPath, policyFile: d.readiness.policyFile, fresh: true, allowFallback: false }).hosts.find(f => f.host === w.host);
        const why = spotOnboardBlock(fact);
        if (why) return why;
        if (fact && w.roles?.includes('hand')) {
          const rg = liveReadinessGate();
          const handWhy = readinessBlocks(fact, 'hand-placement', rg.policy, rg.done, rg.contract);
          if (handWhy) {
            held = handWhy;
            registerSpotRow(d, w, w.roles.filter(r => r !== 'hand'), detection.cpus);
          }
        }
      }
      const failed = register();
      if (failed) { if (!HQ_LEDGER_BUSY.test(failed)) try { d.facts.retire(w.host); } catch { /* the failed ready row keeps it out */ } return failed; }
      if (d.worldLedgerPath && disposable(w)) {
        const slots = spotOnboardSlotsCap(d.policy, detection.ramGiB);
        const plan = writeHost({
          host: w.host, op: 'add', kind: 'vm', by: 'GUARDIAN',
          capacity: { slots },
          reason: `spot onboard slots from policy (slots_per_worker=${d.policy.demand.slotsPerWorker}, ramGiB=${detection.ramGiB})`,
        }, { ledgerPath: d.worldLedgerPath, now: d.now });
        if (plan.result !== 'applied' && plan.result !== 'noop') return plan.why;
      }
      recordHold(d, row, held);
      row.ramGiB = detection.ramGiB;
      row.roles = w.roles; if (w.ncpu !== undefined) row.ncpu = w.ncpu;
      if (row.stage && row.stage !== 'drill') row.idleSince = d.now.toISOString();
      row.onboardedAt ??= (d.readyClock?.() ?? d.now).toISOString();
      setState(row, 'ready', d.now, `onboarded ${detection.os}/${detection.cpus}c/${detection.ramGiB}G`);
      saveFleetLocked(d, disk);
      return null;
    }, wait));
    if (error) throw new Error(error);
  };
  // SPOT-REGISTER-AGAIN (12-23): a prepared machine was given back because the HQ ledger was busy. Only the registration runs again.
  const publish: typeof commit = async (detection, register) => {
    for (let left = d.policy.onboard.registerTries - 1; ; left -= 1) try { return await commit(detection, register); } catch (e) {
      if (left <= 0 || !HQ_LEDGER_BUSY.test(String(e))) throw e;
      event(d, { kind: 'onboard-register-again', host: w.host, left, why: String(e).slice(0, 200) });
    }
  };
  let o: OnboardOutcome;
  if (d.onboard) {
    o = d.onboard(w.host);
    if (o.outcome === 'registered') {
      try { await publish(o.detection, () => null); }
      catch (e) { o = { outcome: 'incident', host: w.host, step: 'register', rc: 1, reason: e instanceof Error ? e.message : String(e) }; }
    }
  } else {
    let only: readonly string[] = [], last: StepStop | null = null;
    const publish: typeof commit = async (detection, register, roles) => {
      for (let left = d.policy.onboard.registerTries - 1; ; left -= 1) try { return await commit(detection, register, roles); } catch (e) {
        if (left <= 0 || !HQ_LEDGER_BUSY.test(String(e))) throw e;
        event(d, { kind: 'onboard-register-again', host: w.host, left, why: String(e).slice(0, 200) });
      }
    };
    const p = preparationSteps(d.root, w.host, input, {
      actuate, now: d.now, smokePr: 'spot-task', spot: true, commitRegister: (detection, register) => publish(detection, register, only),
      registryLedgerPath: d.worldLedgerPath, ...d.onboardSafety,
      sourceTree: d.onboardSafety?.sourceTree ?? ((host: string) => {
        if (!sourceHead) throw new Error('source-head-missing');
        const { sanitizeSourceTreeAsync } = require('../kit/remote-hand/cloud-vm-ready.js') as typeof import('../kit/remote-hand/cloud-vm-ready.js');
        return sanitizeSourceTreeAsync(host, 'linux', undefined, undefined, sourceHead);
      }),
    });
    const step = (ask: () => Promise<StepStop | null>): ReadyPort => async (_, roles) => {
      only = roles;
      const stop = await ask();
      if (!stop) return null;
      last = stop;
      const took = await reclaimedMeanwhile(d, w);
      return took ? `reclaimed by the cloud (${took.fact.source}) · ${stop.reason}` : stop.reason;
    };
    const real = (what: keyof RealWork, before?: () => Promise<string | null>): ReadyPort => async () => {
      const why = await before?.() ?? await d.tryWork?.[what](w.host) ?? null;
      if (why) { last = { step: 'smoke', rc: 1, reason: why }; if (what !== 'store') held = `relay: ${what} · ${why}`; } else if (what === 'think') held = null;
      const took = why ? await reclaimedMeanwhile(d, w) : null;
      return took ? `reclaimed by the cloud (${took.fact.source}) · ${why}` : why;
    };
    const hand = d.policy.onboard.hand?.role;
    const end = await prepareMachine(d.root, { host: w.host, kind: w.fixed ? 'fixed' : 'spot', laters: w.prepareLaters ?? 0,
      roles: d.policy.onboard.registerRoles }, {
      now: () => performance.now(),
      steps: { detect: step(p.detect), source: step(p.source), versions: step(p.versions), logins: step(p.logins), check: step(p.check),
        // The hand's own conditions first: without its key and an answering relay there is nothing to ask.
        think: async (ask, roles) => {
          w.ramGiB = p.detected()?.ramGiB; gate = await handGate(d, w, offer);
          if (gate.held) { held = gate.held; return gate.held; }
          return gate.roles.includes(hand ?? '') ? real('think')(ask, roles) : null;
        },
        commit: async (ask, roles) => gate?.roles.includes(hand ?? '') ? real('commit')(ask, roles) : null,
        store: real('store'), register: step(p.register) },
      repair: async (_, stop) => {
        if (stop.code === 'not-measured') p.readmit();
        // why: a machine that did not answer, or a ledger another process holds, is asked again a little later
        if (stop.code === 'no-answer' || stop.code === 'ledger-busy') await Bun.sleep(d.policy.onboard.againS * 1000);
      },
      record: row => {
        event(d, { kind: 'spot-ready', ...row });
        notePreparation(dirOf(d), { ...row, kind: kindOf(w), prep: prepId(), at: (d.readyClock?.() ?? d.now).toISOString() });
      },
    });
    const stop = last ?? { step: 'register', rc: 1, reason: end.why } as StepStop;
    if (end.exit === 'later') {
      // A ledger that is still held is why it comes back later: then the count waits too.
      try { commitOnboarding(d, w.host, row => { row.prepareLaters = (row.prepareLaters ?? 0) + 1; }, 1_000); } catch { /* counted the next time */ }
      event(d, { kind: 'onboard-later', host: w.host, step: stop.step, reason: end.why });
      return { outcome: 'incident', host: w.host, step: stop.step, rc: stop.rc, reason: end.why };
    }
    o = end.exit === 'lost' ? p.incident(stop) : p.done();
  }
  if (o.outcome !== 'registered') {
    const failure = o;
    // Only the ledger was busy: the row stays «onboarding» and the next prepare run finishes it.
    if (failure.reason.includes(LOCK_HELD)) { event(d, { kind: 'onboard-later', host: w.host, step: o.step, reason: LOCK_HELD }); return o; }
    const took = await reclaimedMeanwhile(d, w);
    if (took) o = { ...failure, reason: `reclaimed by the cloud during ${failure.step} (${took.fact.source}) · ${failure.reason}` };
    const won = commitOnboarding(d, w.host, (row, fleet) => {
      // The machine was taken, nothing about the setup failed: no failure wait, and the zone's preemption record counts it.
      // A retried preparation still carries the time of its earlier failure; the machine is gone, so that wait goes with it.
      if (took) { delete row.failureAt; applyReclaim(d, fleet, row, took); return; }
      if (failure.step === 'register' && (d.readiness || HQ_LEDGER_BUSY.test(failure.reason))) {
        try { d.facts.retire(w.host); } catch (error) { event(d, { kind: 'onboard-retire-error', host: w.host, why: String(error) }); }
      }
      row.failureAt = d.now.toISOString();
      setState(row, 'failed', d.now, `onboard ${failure.step} exit ${failure.rc}: ${failure.reason}`);
    });
    event(d, { kind: 'onboard-fail', host: w.host, step: o.step, rc: o.rc, reason: bothEnds(o.reason), ...(took ? { reclaimed: true } : {}), ...(won ? { kept: won } : {}) });
    return o;
  }
  event(d, { kind: 'onboard', host: w.host, steps: o.steps.map(s => s.step), roles: w.roles, ...(held ? { handHeld: held } : {}) });
  return { ...o, ...(held ? { handHeld: held } : {}) };
}

export async function parkBeforeRelease(root: string, host: string, now: number, drain: typeof drainSpotJobs = drainSpotJobs, waitMs?: number) {
  acceptSpotSignal(root, host, 'interrupt', new Date(now).toISOString(), now, () => {}, () => {}, true);
  return drain(root, host, now, undefined, waitMs);
}

export function withdrawMachine(d: SpotDeps, worker: SpotWorker) {
  withFleetLock(d, () => {
    const fleet = readFleet(d.root);
    const row = fleet.workers.find(w => w.host === worker.host && !w.endedAt);
    if (!row || row.instanceId !== worker.instanceId) throw Error('Worker changed');
    if (row.state === 'draining' && row.why === 'Machine lifecycle') return; // resumed drain
    if (row.state !== 'ready') throw Error('Worker changed: state=' + row.state);
    setState(row, 'draining', d.now, 'Machine lifecycle');
    saveFleetLocked(d, fleet);
  });
  d.facts.retire(worker.host);
  unregisterBurstHost(d.root, worker.host);
}

/** A fixed server that was powered off with its disk kept (./wind-down.ts): it no longer bills by the hour and no pass looks at it. */
export function closePoweredOff(d: SpotDeps, worker: SpotWorker): void {
  withFleetLock(d, () => {
    const fleet = readFleet(d.root);
    const row = fleet.workers.find(w => w.host === worker.host && w.instanceId === worker.instanceId && w.fixed && !w.endedAt);
    if (!row) return;
    meterRow(d, row, 'stop', 'powered off, disk kept'); closeCost(row, d.now); setState(row, 'retired', d.now, 'powered off, disk kept');
    saveFleetLocked(d, fleet);
  });
  d.facts.retire(worker.host);
  unregisterBurstHost(d.root, worker.host);
}

/** A fixed machine whose hand-over stopped half way and left it «draining» (aws9, 12-22 06:34, still at work 27 hours later). */
export const drainCutShort = (w?: SpotWorker): boolean => !!w && !disposable(w) && w.state === 'draining' && w.why === 'Machine lifecycle';
/** It goes back to work when it works, else a person is asked once. It is never drained further from here. */
export function settleCutShort(d: SpotDeps, worker: SpotWorker, working: boolean): void {
  withFleetLock(d, () => {
    const fleet = readFleet(d.root);
    const row = fleet.workers.find(w => w.host === worker.host && !w.endedAt);
    if (!row || row.instanceId !== worker.instanceId || !drainCutShort(row)) return;
    if (working) {
      // The withdrawal took its capacity row away too: without it the machine is «ready» and still gets no work.
      if (row.roles?.length) registerSpotRow(d, row, row.roles, row.ncpu ?? null);
      setState(row, 'ready', d.now, 'Hand-over was cut short; still at work'); delete row.deleteAsked;
    }
    else askToDelete(d, row, 'stopped half way through a hand-over and does no work now');
    saveFleetLocked(d, fleet);
    event(d, { kind: 'drain-cut-short', host: row.host, state: row.state });
  });
}

/** SPOT-DIRECT-TO-HQ: each answering tailnet spot carries the address HQ has now, or none while the switch is off. */
async function admitHqDirect(d: SpotDeps, fleet: SpotFleet, answered: readonly string[]): Promise<void> {
  const address = d.hqDirect?.() ?? null;
  const named = (d.hqDirectSpots?.() ?? 'all').split(',').map(x => x.trim());
  // An address nobody could read changes nothing for a named spot. A spot no longer named loses its rule either way.
  const wanted = (host: string): string | null => named.includes('all') || named.includes(host) ? address : '';
  const due = fleet.workers.filter(w => answered.includes(w.host) && w.transport !== 'gateway' && w.market === 'spot' && w.state === 'ready' && w.hqDirect !== 'old' && ![w.hqDirect ?? '', null].includes(wanted(w.host)));
  if (!due.length) return;
  // Only this field, on the row as it is now: the machine may have been put down while the ssh ran.
  const note = (hosts: readonly string[], value: string): void => withFleetLock(d, () => {
    const disk = readFleet(d.root), rows = disk.workers.filter(x => hosts.includes(x.host));
    for (const row of rows) row.hqDirect = value;
    if (rows.length) writeJson(join(dirOf(d), 'fleet.json'), disk);
  });
  // Said before it is sent: an answer that is lost must never read as «this spot admits nothing» when the switch is turned off.
  note(due.map(w => w.host), 'asking');
  await Promise.all(due.map(async w => {
    const want = wanted(w.host) ?? '';
    const r = await actuateSpot(d, 'direct', w.host, { hqDirect: want });
    const direct = r.status === 0 ? lastJson(r).direct : undefined;
    event(d, { kind: 'hq-direct', host: w.host, address: want, result: direct ?? 'failed' });
    if (direct === 'set' || direct === 'old') note([w.host], direct === 'set' ? want : 'old');   // else the next pass asks again
  }));
}

/** ANSWERING-SPOT-IS-NOT-RETIRED: the guardian's reflex takes a silent spot out of the registry, and nothing put one back that answered again: on
 *  12-23 people did, up to 20 minutes later. A ready machine that answers this pass goes back, to «onboarding», so the readiness check decides
 *  before it gets work. Only the reflex's own row is undone: what a person or the end of the machine wrote stays. */
const byReflex = (reason: unknown): boolean => typeof reason === 'string' && reason.startsWith('[reflex');
function returnToRegistry(d: SpotDeps, answered: readonly string[]): void {
  if (!d.worldLedgerPath || !answered.length) return;
  try {
    for (const a of foldWorld(readResourceLedgerShared(d.worldLedgerPath), d.now).actors) {
      const host = a.host ?? a.id.replace(/^(host|vm):/u, '');
      if ((a.kind !== 'host' && a.kind !== 'vm') || !answered.includes(host) || a.meta.registryState !== 'retired' || !byReflex(a.meta.registryReason)) continue;
      const plan = writeHost({ host, op: 'restore', by: 'loop:guardian', reason: 'it answers again; the reflex had retired it' },
        { ledgerPath: d.worldLedgerPath, now: d.now, guard: (row, reason) => row?.state === 'retired' && byReflex(reason) });
      event(d, { kind: 'registry-return', host, result: plan.result, why: plan.why });
    }
  } catch (error) { event(d, { kind: 'registry-return-fail', error: String(error) }); }
}

/** The machine is gone: every reader of the world registry must stop offering it in this same action, not at the next sweep. */
function withdrawFromRegistry(d: SpotDeps, w: SpotWorker): void {
  if (!d.worldLedgerPath) return;
  try {
    const plan = writeHost({ host: w.host, op: 'retire', kind: 'vm', by: 'loop:guardian', reason: `spot terminated (${w.why ?? w.state})` }, { ledgerPath: d.worldLedgerPath });
    if (!['applied', 'noop'].includes(plan.result)) throw Error(plan.why);
  } catch (error) { event(d, { kind: 'registry-retire-fail', host: w.host, error: String(error) }); }
}

/** SPOT-LAUNCH-APART: every machine the launch graph handed over, each on its own — join, onboard, or end it with its reason. The fleet is
 *  read again while it runs, so one launched meanwhile starts at once and a slow one holds nobody back. */
export async function nodePrepare(d: SpotDeps, pollMs = 2000): Promise<Out> {
  const began = performance.now(), running = new Map<string, Promise<void>>(), seen = new Set<string>(), results: Out[] = [];
  const one = async (host: string): Promise<void> => {
    const at = () => ({ ...d, now: d.readyClock?.() ?? d.now }), started = performance.now();
    const row = () => loadFleet(d.root).workers.find(w => w.host === host);
    let out: Out;
    try {
      out = row()?.state === 'joining' ? await nodeJoin(at(), host) : { outcome: 'ok' };
      if (out.outcome === 'ok') out = await nodeOnboard(at(), host);
    } catch (error) {
      const why = `prepare: ${String(error).slice(0, 200)}`;
      out = { outcome: 'fail', why };
      if (!why.includes(LOCK_HELD)) withFleetLock(d, () => {
        const fleet = readFleet(d.root), w = fleet.workers.find(x => x.host === host && !x.endedAt && ['joining', 'onboarding'].includes(x.state));
        if (!w) return;
        w.failureAt = at().now.toISOString(); setState(w, 'failed', at().now, why); saveFleetLocked(d, fleet);
      });
    }
    // Every placer refuses a machine whose load nobody has read. The guardian's next round reads it, and until then a finished machine stood
    // with nothing for 4 to 8 minutes (12-23 10:05Z ready, refused 98 times as «stale or missing facts», first check 10:13Z).
    if (d.measureLoad && row()?.state === 'ready') {
      let read = false;
      for (let left = 3; !read && left > 0; left--) {   // not-policy: tries, a second apart
        try { read = d.measureLoad(host); } catch { /* tried again, then the guardian's round reads it */ }
        // why: the ledger is held by another process for under a second at a time
        if (!read && left > 1) await Bun.sleep(1_000);
      }
      event(at(), { kind: 'spot-load-read', host, ok: read });
    }
    const w = row();
    if (w?.state === 'failed' && !w.endedAt) await nodeRetire(at(), host).catch(error => event(d, { kind: 'retire-fail', host, tail: String(error).slice(0, 200) }));
    const result = { ...out, host, ready: row()?.state === 'ready', tookS: Math.round((performance.now() - started) / 1000) };
    results.push(result);
    event(at(), { kind: 'prepared', ...result });
    running.delete(host);
  };
  while (true) {
    if (performance.now() - began < d.policy.onboard.takesNewMin * 60_000) for (const w of loadFleet(d.root).workers) {
      if (w.handed === false || w.fixed || w.endedAt || seen.has(w.host) || (w.state !== 'joining' && w.state !== 'onboarding')) continue;
      seen.add(w.host); running.set(w.host, one(w.host));
    }
    // The next look at the fleet: when one is finished, or after pollMs for a machine launched meanwhile.
    if (!running.size) break;
    await Promise.race([Bun.sleep(pollMs), ...running.values()]); // Rescan when a host finishes or the polling interval elapses.
  }
  // One that failed elsewhere, or could not be ended then: it does no work and nobody has to weigh it against a purchase (12-24 04:37: one stood paid for
  // over half an hour, because buying went first round after round).
  for (const w of loadFleet(d.root).workers) if (w.state === 'failed' && !w.endedAt && !seen.has(w.host) && !endRefused(w, d.policy, d.now))
    await nodeRetire({ ...d, now: d.readyClock?.() ?? d.now }, w.host).catch(error => event(d, { kind: 'retire-fail', host: w.host, tail: String(error).slice(0, 200) }));
  // The busy ledger outlasted this run: the next one starts now, not at the graph's half hour.
  const later = results.find(r => loadFleet(d.root).workers.some(w => w.host === r.host && w.state === 'onboarding' && !w.endedAt));
  if (later) writeJson(join(dirOf(d), 'prepare-wanted.json'), { host: later.host, at: (d.readyClock?.() ?? d.now).toISOString() });
  writeJson(join(dirOf(d), 'prepare-last.json'), { at: (d.readyClock?.() ?? d.now).toISOString(), results });
  if (!results.length) return { outcome: 'none' };
  if (d.failureRoot) try { const said = await askForRepairs(dirOf(d), d.failureRoot, +(d.readyClock?.() ?? d.now)); if (said.asked.length || said.answered.length) event(d, { kind: 'prepare-repair', ...said }); }
  catch (error) { event(d, { kind: 'prepare-repair-unsaid', why: String(error).slice(0, 200) }); }   // the next round asks again
  return { outcome: results.every(r => r.ready && r.outcome === 'ok') ? 'ok' : 'fail', results };
}

/** Asked before any door deletes a machine (./spot-retire-guard.ts): null = its disk holds nothing that is only there. */
export async function askTheDisk(d: SpotDeps, host: string): Promise<string | null> {
  if (!d.readiness) return null;   // a world without guests
  return keepBeforeDelete({ ssh: d.readiness.ssh, now: d.now, dir: join(dirOf(d), 'checkpoints'), doors: d.keepWork, limit: { ...d.policy.retireCheck, closedRuns: () => d.closedRuns?.(host) ?? [] },
    usdPerHour: loadFleet(d.root).workers.find(w => w.host === host && !w.endedAt)?.hourlyUsd, event: row => event(d, row),
    ask: (key, text) => d.askOp?.(key, text),
    agreed: h => {
      const f = resourceFacts({ ledgerPath: d.worldLedgerPath, policyFile: d.readiness!.policyFile, fresh: true, allowFallback: false });
      return knobOf([...f.hosts, ...(f.retiredHosts ?? [])].find(x => x.host === h), 'delete_files_read') === 1;
    } }, host);
}
/** The lifecycle drained a disposable machine and its disk still holds work: from here the spot guard asks again and ends it. */
export function drainUntilKept(d: SpotDeps, host: string): void {
  withFleetLock(d, () => {
    const fleet = readFleet(d.root), row = fleet.workers.find(w => w.host === host && !w.endedAt && disposable(w) && w.state === 'draining');
    if (!row || row.burstDraining) return;
    row.burstDraining = true; saveFleetLocked(d, fleet);
  });
}

/** A hold only protects the named failed spot, and never extends past the audited deadline. */
function failedInspectionHold(d: SpotDeps, w: SpotWorker): boolean {
  if (w.state !== 'failed' || w.endedAt || !disposable(w)) return false;
  const store = OpsValueStore.open(d.stateRoot ?? elanousStateRoot(), { readonly: true });
  if (!store) return false;
  try {
    const row = store.get('guardian-spot-workers.yaml#failed_hold.host');
    const until = row?.until ? Date.parse(row.until) : NaN;
    const setAt = row?.setAt ? Date.parse(row.setAt) : NaN;
    return row?.value === w.host && Number.isFinite(until) && Number.isFinite(setAt)
      && until > +d.now && until > setAt && until - setAt <= 60 * 60_000;
  } finally { store.close(); }
}

/** retire — the decided host, else every failed/stuck row that may still hold a cloud instance. Owner mark only (actuator). */
/** asked = the caller put the disk question itself, while the machine still had its network name. */
export interface NodeRetireOptions { force?: boolean; forceSaveMin?: number; endOrder?: SpotEndOrder }
export async function nodeRetire(d: SpotDeps, hostArg?: string, asked = false, options: NodeRetireOptions = {}): Promise<Out> {
  const forced = options.force === true;
  const fleet = loadFleet(d.root);
  const dec = readJson<{ host?: string | null; choice?: string; decidedBy?: string; why?: string } | null>(join(dirOf(d), 'decision.json'), null);
  const facts = readJson<SpotFacts | null>(join(dirOf(d), 'facts.json'), null);
  const plan = facts?.demand?.plan;
  const quarantine = !hostArg && dec?.choice === 'retire' && dec.decidedBy === 'quarantine-policy';
  const want = new Set<string>([hostArg ?? (!quarantine && dec?.choice === 'retire' ? dec.host ?? '' : '')].filter(Boolean));
  // An explicit retry must not terminate an already confirmed instance a second time.
  for (const w of fleet.workers) if (w.endedAt && !w.tailnetDeletePending) want.delete(w.host);
  const quarantineDue = new Map(quarantine ? dueQuarantine(d, fleet).map(w => [w.host, w.quarantineRunning]) : []);
  for (const host of quarantineDue.keys()) want.add(host);
  if (!hostArg) for (const w of fleet.workers) if (w.tailnetDeletePending || w.state === 'failed' && !w.endedAt && !endRefused(w, d.policy, d.now)) want.add(w.host);
  // SPOT-RETIRE-ALL-DUE (12-11 · GUARDIAN-SPOT-FORECAST-OWNS-ALL): a retire decision ends EVERY retire the guard allowed this tick
  // (idle ≥ idle_min above want · drained · stuck · life) — one per 10-min tick left 5 idle spots billing 50 min after their idle clock.
  // The guard already counted each one against want (liveN), so the floor is never crossed. A lifecycle request targets one worker.
  const reasons = new Map<string, string>();
  if (dec?.host && dec.why) reasons.set(dec.host, dec.why);
  const ttl = new Map<string, NonNullable<SpotCandidate['ttl']>>();
  if (!hostArg && !quarantine && dec?.choice === 'retire') {
    const c = readJson<{ candidates?: SpotCandidate[] } | null>(join(dirOf(d), 'candidates.json'), null);
    if (dec.decidedBy === 'unused-spot-policy') want.delete(dec.host ?? '');
    const buys = c?.candidates?.some(x => x.action === 'launch' && x.allowed);
    for (const x of c?.candidates ?? []) if (x.action === 'retire' && x.allowed && x.host && !(buys && x.idle)) {
      if (dec.decidedBy === 'unused-spot-policy' && !x.ttl) continue;
      want.add(x.host);
      reasons.set(x.host, x.why);
      if (x.ttl) ttl.set(x.host, x.ttl);
    }
  }
  // An explicit machine-lifecycle request owns fixed retirement. Never replay a spot decision against one.
  if (!hostArg) for (const w of fleet.workers) {
    if (!disposable(w) && !supplyRetirable(w, d.now) && !launchLost(w) && want.delete(w.host)) event(d, { kind: 'guard-deny', host: w.host, deny: 'Not a disposable spot worker' });
  }
  // Recheck before either lifecycle dispatch or direct termination: a saved decision can outlive its demand snapshot.
  for (const w of fleet.workers) if (want.has(w.host) && !quarantine && !forced) {
    const deny = replaceDue(w, facts, d.policy, d.now) ? null : retirementDemandHold(w, facts, d.policy, d.now, fleet);
    if (deny) { want.delete(w.host); event(d, { kind: 'guard-deny', action: 'retire', host: w.host, deny }); }
  }
  const work = ttl.size ? readSpotWork(d) : undefined;
  const held: string[] = [], lifecycleDone: string[] = [], heldBy = new Map<string, string>();
  const begun = performance.now();
  if (!hostArg && d.lifecycleIdle && !quarantine && !forced) for (const w of fleet.workers) {
    if (!want.has(w.host) || w.state !== 'ready' || w.transport === 'gateway') continue;
    want.delete(w.host); // A held idle worker must never fall through to direct termination.
    // One takes up to four minutes with the question to its disk, and this step ends at ten: the rest go on the next round.
    if (performance.now() - begun > 300_000) { held.push(w.host); event(d, { kind: 'drain-held', host: w.host, why: 'Next round' }); continue; }   // not-policy: half of the step's own limit
    const replaced = (at?: string) => withFleetLock(d, () => {
      const disk = readFleet(d.root), row = disk.workers.find(x => x.host === w.host && x.instanceId === w.instanceId && (at || x.state === 'ready' && !x.endedAt));
      if (row) { if (at) row.replacedAt = at; else delete row.replacedAt; saveFleetLocked(d, disk); }
    });
    const swaps = replaceDue(w, facts, d.policy, d.now);
    if (swaps) replaced(d.now.toISOString());
    try {
      if (await d.lifecycleIdle(w.host) === 'asked') { event(d, { kind: 'drain-held', host: w.host, why: FIXED_STAYS }); continue; }
      if (loadFleet(d.root).workers.some(x => x.host === w.host && !x.endedAt && x.state === 'draining' && x.burstDraining)) { held.push(w.host); continue; }
      lifecycleDone.push(w.host);
      // The lifecycle ends the machine by its host name only, so the reason is written here, once it has taken the machine.
      if (restsLaunches(ttl.get(w.host)?.cause, facts)) withFleetLock(d, () => {
        const disk = readFleet(d.root), row = disk.workers.find(x => x.host === w.host && x.instanceId === w.instanceId);
        if (row) { row.failureAt = d.now.toISOString(); row.failureWhy = NO_FIRST_WORK; saveFleetLocked(d, disk); }
      });
    }
    catch { if (swaps) replaced(); held.push(w.host); heldBy.set(w.host, 'Idle lifecycle held'); event(d, { kind: 'drain-held', host: w.host, why: 'Idle lifecycle held' }); }
  }
  if (!want.size && (lifecycleDone.length || held.length)) return { outcome: held.length ? 'fail' : 'ok', done: lifecycleDone, held, heldBy: Object.fromEntries(heldBy) };
  // Claim before terminate: under the fleet lock take each wanted row's latest state (an onboarding commit may have written ready
  // since the read above) and turn a still-onboarding row failed — the onboarding commit re-checks under the same lock and then
  // publishes nothing, so a host being terminated never ends ready.
  withFleetLock(d, () => {
    const disk = readFleet(d.root);
    for (const w of fleet.workers.filter(x => want.has(x.host))) {
      const row = disk.workers.find(x => x.host === w.host);
      if (!row || row.instanceId !== w.instanceId || (!hostArg && !disposable(row) && !supplyRetirable(row, d.now) && !launchLost(row))) {
        want.delete(w.host);
        event(d, { kind: 'guard-deny', host: w.host, deny: 'Worker identity or billing changed' });
        continue;
      }
      if (row.endedAt && !row.tailnetDeletePending) { want.delete(w.host); continue; }
      if (!forced && failedInspectionHold(d, row)) {
        want.delete(w.host);
        held.push(w.host); heldBy.set(w.host, 'Failed spot inspection hold');
        event(d, { kind: 'drain-held', host: w.host, why: 'Failed spot inspection hold' });
        continue;
      }
      // Re-read the recovery ledger and work snapshot at the final fleet claim, even for an explicit lifecycle request.
      const recoveryRoot = d.stateRoot ?? d.root;
      const currentFacts = readJson<SpotFacts | null>(join(dirOf(d), 'facts.json'), null);
      const pendingRuns = outstandingRecovery(recoveryRoot);
      let workClear = !!currentFacts && Array.isArray(currentFacts.leases) && noWork(row, currentFacts, d.now);
      if (pendingRuns.has(row.host)) {
        try {
          const live = readSpotWork(d);
          workClear = workClear && Array.isArray(live.leases) && noWork(row, { ...currentFacts!, ...live }, d.now);
        } catch { workClear = false; }
      }
      if (recoveryRetirementHold(recoveryRoot, pendingRuns, row, d.now, workClear)) {
        want.delete(w.host);
        event(d, { kind: 'guard-deny', action: 'retire', host: w.host, deny: 'Recovery pending, deadline not reached, or work unknown or active' });
        continue;
      }
      // The last door before a machine and its disk are deleted for good: whoever asked, a fixed one needs a person's yes.
      if (!mayEnd(row, d.stateRoot)) {
        want.delete(w.host);
        event(d, { kind: 'guard-deny', action: 'retire', host: w.host, deny: FIXED_STAYS });
        askToDelete(d, row);
        continue;
      }
      const demandHold = !forced && !quarantine && !replaceDue(row, facts, d.policy, d.now) && retirementDemandHold(row, readJson<SpotFacts | null>(join(dirOf(d), 'facts.json'), null), d.policy, d.now, disk);
      if (demandHold) {
        want.delete(w.host);
        event(d, { kind: 'guard-deny', action: 'retire', host: w.host, deny: demandHold });
        continue;
      }
      if (!quarantine && replaceDue(row, facts, d.policy, d.now)) row.replacedAt ??= d.now.toISOString();
      const due = ttl.get(w.host);
      const observed = due?.observedAt;
      const ended = due && work && lastLeaseEnd(work.leases, w.host, d.now);
      const leaseChanged = ended && observed && ended > new Date(observed);
      if (leaseChanged && row?.state === 'ready' && row.instanceId === due.instanceId && row.lastDeskObservationAt === observed) {
        row.zeroWorkSince = ended.toISOString();
      }
      if (!forced && due && (!row || !work || row.instanceId !== due.instanceId || !observed
        || expiredSpot(row, { ...work, at: observed }, d.policy, d.now) !== due.cause
        || (work.batchCompletedAt[w.host] ?? '') > observed
        || (work.deskCompletedAt[w.host] ?? '') > observed
        || leaseChanged)) {
        want.delete(w.host);
        event(d, { kind: 'guard-deny', host: w.host, deny: 'TTL evidence changed before termination' });
        continue;
      }
      if (quarantineDue.has(w.host)) {
        const observed = quarantineDue.get(w.host);
        const sameWindow = observed && row?.quarantineRunning?.offAt === observed.offAt && row.quarantineRunning.since === observed.since;
        if (!row || !live(row) || (!row.quarantineRetiring && !sameWindow)) {
          want.delete(w.host);
          continue;
        }
        row.quarantineRetiring = true;
      }
      if (drainStopped(row, d.policy, d.now)) row.burstDraining = true; // from here every check of an ordinary shutdown is asked again
      if ((plan || row.parkJobs || row.transport === 'gateway') && !hostArg && !quarantine && !forced && (row.state === 'ready' || row.burstDraining)) {
        try {
          const placed = placedWork(d);
          const jobs = d.deskJobs?.();
          const waiting = row.parkJobs?.some(key => {
            const job = jobs?.find(j => j.key === key);
            if (!job || job.host !== w.host) return !job;
            if (job.status === 'done') return !job.result?.receiptPath || !existsSync(job.result.receiptPath);
            return job.result?.why === 'infra could not publish job receipt';
          });
          const busy = jobs ? jobs.some(j => j.status === 'running' && (j.host ?? j.runner?.host) === w.host)
            : (d.deskRunning?.()?.[w.host] ?? 0) > 0;
          if (waiting || ((row.parkJobs || d.placedBatches) && placed == null) || busy || placed?.[w.host] || activeLease(d.leases(), w.host, d.now)) {
            delete row.idleSince;
            want.delete(w.host);
            event(d, { kind: 'drain-held', host: w.host, why: 'Assigned work or unreadable placement' });
            continue;
          }
          d.facts.retire(w.host);
          unregisterBurstHost(d.root, w.host);
          row.burstDraining = true;
          setState(row, 'draining', d.now, BURST_RETIREMENT);
          event(d, { kind: 'drain', host: w.host, stage: row.stage, hourlyUsd: row.hourlyUsd, servable: plan?.find(r => r.stage === row.stage)?.servable ?? 0 });
        } catch {
          want.delete(w.host);
          event(d, { kind: 'drain-held', host: w.host, why: 'Could not verify or withdraw worker' });
          continue;
        }
      }
      if (restsLaunches(due?.cause, readJson<SpotFacts | null>(join(dirOf(d), 'facts.json'), null))) { row.failureAt = d.now.toISOString(); row.failureWhy = NO_FIRST_WORK; }
      if (row.state === 'onboarding' && !row.quarantineRetiring) { row.failureAt = d.now.toISOString(); setState(row, 'failed', d.now, 'retire: stuck onboarding'); }
      Object.assign(w, row);
    }
    saveFleetLocked(d, disk);
  });
  const done = lifecycleDone; const failed: string[] = [];
  // --now: the grace of policy force.save_min runs from the order. Until then a failed save or handover is tried again every round.
  const graceMin = options.forceSaveMin ?? d.policy.force.saveMin;
  const sinceOrder = options.endOrder ? minutesBetween(d.now, new Date(options.endOrder.at)) : 0;
  const graceOver = forced && options.endOrder?.now === true && sinceOrder >= graceMin;
  await Promise.all(fleet.workers.filter(w => want.has(w.host)).map(async w => {
    if (forced && disposable(w) && !w.tailnetDeletePending && (w.state === 'ready' || w.state === 'draining')) {
      try { d.facts.retire(w.host); unregisterBurstHost(d.root, w.host); setState(w, 'draining', d.now, 'forced spot end'); }
      catch { /* the lock/identity check below remains the authority */ }
    }
    if (d.stateRoot && disposable(w) && !w.tailnetDeletePending && (w.state === 'ready' || w.state === 'draining')) {
      try {
        if (await parkBeforeRelease(d.stateRoot, w.host, +d.now, d.drainJobs, graceOver ? FINAL_HARVEST_WAIT_MS : undefined) === false) throw Error('Pending handoff');
      } catch {
        if (!graceOver) {
          held.push(w.host); heldBy.set(w.host, 'Pending spot handoff');
          event(d, { kind: 'drain-held', host: w.host, why: 'Pending spot handoff' });
          return;
        }
        w.endOrder = { ...(w.endOrder ?? options.endOrder!), hold: 'Pending spot handoff', leftBehind: [{ file: 'running work whose handover did not finish' }] };
        event(d, { kind: 'spot-end-left-behind', host: w.host, reason: 'Pending spot handoff', leftBehind: w.endOrder.leftBehind });
      }
    }
    // A machine the cloud takes back goes the cloud's way; one that never became ready had no work.
    if (!asked && !w.tailnetDeletePending && w.transport !== 'gateway' && !w.notice && (w.state === 'ready' || w.state === 'draining' || w.state === 'failed' && !!w.readyAt)) {
      const save = askTheDisk(d, w.host);
      const why = forced && options.endOrder?.now ? await Promise.race([save, Bun.sleep(Math.max(1, graceMin - Math.max(0, sinceOrder)) * 60_000).then(() => 'force save deadline reached')]) : await save; // a last look of one minute once the grace is over
      if (why && !graceOver) { event(d, { kind: 'drain-held', host: w.host, why }); held.push(w.host); heldBy.set(w.host, why); return; }
      if (why && forced) {
        const held = readJson<{ left?: string[] } | null>(join(dirOf(d), 'checkpoints', w.host + '.held.json'), null);
        const leftBehind = (held?.left ?? []).map(entry => {
          const match = /^(.*) \((\d+) KB\)$/u.exec(entry);
          return match ? { file: match[1]!, size: Number(match[2]) * 1024 } : { file: entry };
        });
        w.endOrder = { ...(w.endOrder ?? options.endOrder!), state: 'saving', hold: why, lastAttemptAt: d.now.toISOString(), leftBehind: [...(w.endOrder?.leftBehind ?? []), ...leftBehind] };
        event(d, { kind: 'spot-end-left-behind', host: w.host, reason: why, leftBehind });
      }
    }
    let reason = w.quarantineRetiring ? 'quarantine autostop' : ttl.get(w.host)?.cause ?? reasons.get(w.host) ?? w.why ?? w.state;
    if (isJoinOrOnboardFailure(w)) {
      const probe = await probeAwsSpotReclaim(d, w);
      if (probe.status === 'reclaimed') {
        const applied = withFleetLock(d, () => {
          const disk = readFleet(d.root);
          const row = disk.workers.find(x => x.host === w.host);
          if (!row || row.notice) return false;
          const changed = applyAwsSpotReclaim(d, disk, row, probe, { targetState: 'gone' });
          if (changed) {
            saveFleetLocked(d, disk);
            Object.assign(w, row);
            delete w.failureAt;
            const pKey = (p: SpotPreemption) => `${p.host}|${p.t ?? p.at ?? ''}`;
            if (!fleet.preemptions.some(p => pKey(p) === pKey(probe.preemption))) fleet.preemptions.push(probe.preemption);
          }
          return changed;
        });
        if (applied) {
          reason = probe.fact.source;
          event(d, { kind: 'going-away', host: w.host, source: probe.fact.source, goneBy: probe.fact.goneBy });
        }
      } else if (probe.status === 'error') {
        event(d, { kind: 'cloud-reclaim-probe-failed', host: w.host, exit: probe.exit, tail: probe.detail });
      }
    }
    if (w.endOrder) { w.endOrder = { ...w.endOrder, state: 'saving', cloudAskedAt: d.now.toISOString(), lastAttemptAt: d.now.toISOString() }; }
    const r = await actuateSpot(d, 'terminate', w.host, { ...offerArg(rowOffer(d.policy, w), d.policy), ...transportArgs(d.policy, w), fixed: w.fixed });
    if (r.status !== 0) { failed.push(w.host); w.retireFailedAt = d.now.toISOString(); event(d, { kind: 'retire-fail', host: w.host, exit: r.status, tail: tailOf(r) }); return; }
    withdrawFromRegistry(d, w);
    unregisterBurstHost(d.root, w.host);
    try { d.facts.retire(w.host); } catch (error) {
      if (w.quarantineRetiring) {
        failed.push(w.host);
        event(d, { kind: 'retire-fail', host: w.host, reason, error: String(error) });
        return;
      }
    }
    if (w.state === 'ready' || w.state === 'draining') markReady(d.root, w.host, 'failed', `spot worker retired (${w.why ?? w.state})`, d.now);
    // a row the watch already closed (gone · its stop row written then) gets no second stop row (12-04 live: two stop rows per preempted spot)
    if ((w.state !== 'failed' || w.instanceId) && !w.endedAt) meterRow(d, w, 'stop', `spot retire (${reason})`);
    if (w.notice?.reason === 'spot-preempt') w.lostWorkHours ??= lostWorkHours(d.conductorDir, w.host, d.now.toISOString());
    closeCost(w, d.now);
    // Said before the name is removed: a removal that fails must not lose why the machine ended.
    if (w.state === 'launching' || w.state === 'joining' || w.state === 'onboarding') w.failureAt = d.now.toISOString();
    // Cloud termination is confirmed first; API failure keeps this row retryable, including already-gone VMs.
    if (w.transport !== 'gateway' && d.removeTailnet) {
      try { await d.removeTailnet(w.host); } catch (error) {
        w.tailnetDeletePending = true;
        setState(w, 'draining', d.now, 'Tailnet device deletion pending');
        failed.push(w.host);
        event(d, { kind: 'retire-fail', host: w.host, reason: 'tailnet-device-delete', error: String(error) });
        return;
      }
    }
    delete w.tailnetDeletePending;
    delete w.burstDraining;
    delete w.quarantineRetiring;
    if (w.state !== 'gone') setState(w, w.failureAt || w.state === 'failed' ? 'failed' : 'retired', d.now);
    done.push(w.host);
    if (w.endOrder) { w.endOrder = { ...w.endOrder, state: 'ended', endedAt: d.now.toISOString() }; }
    event(d, { kind: 'retire', stage: w.stage, servable: plan?.find(r => r.stage === w.stage)?.servable ?? 0, host: w.host, costUsd: w.costUsd, reason });
  }));
  saveFleet(d, fleet);
  const recoveryRoot = d.stateRoot ?? d.root;
  const recoveryRuns = outstandingRecovery(recoveryRoot);
  for (const host of done) {
    const run = recoveryRuns.get(host);
    const worker = fleet.workers.find(w => w.host === host);
    if (run && worker && Number.isFinite(Date.parse(run.at)) && Date.parse(worker.launchedAt) <= Date.parse(run.at)
      && Date.parse(run.at) <= d.now.getTime()) {
      appendFileSync(join(recoveryRoot, 'machine-lifecycle', 'ledger.jsonl'), JSON.stringify({ at: d.now.toISOString(), actor: 'GUARDIAN', old: run.old, fresh: host, step: 'cleanup', outcome: 'ok', fault: '', error: '' }) + '\n');
    }
  }
  // One that cannot leave keeps its place and its price: after this long it stands in the red rows by name, with what holds it.
  for (const w of loadFleet(d.root).workers) {
    const since = parseTs(w.leftReadyAt), min = since ? minutesBetween(d.now, since) : 0;
    if (!held.includes(w.host) || w.state !== 'draining' || w.endedAt || min < d.policy.retireCheck.heldNoticeMin) continue;
    d.incident?.raise({ key: `spot-leave-held:${w.host}`, owner: d.policy.incident.owner, coordinator: d.policy.incident.coordinator, severity: d.policy.incident.severity,
      detail: `${w.host} has been leaving for ${Math.round(min)} min and is held: ${heldBy.get(w.host) ?? 'its work is not done'}. It counts as a machine and costs $${w.hourlyUsd.toFixed(2)} an hour.`,
      by: 'guardian-spot-workers', refs: ['src/res-graphs/spot-workers.ts'] }, d.now);
  }
  if (failed.length) {
    d.incident?.raise({ key: `spot-retire:${failed.join(',')}`, owner: d.policy.incident.owner, coordinator: d.policy.incident.coordinator, severity: d.policy.incident.severity,
      detail: `[GUARDIAN-SPOT] terminate failed: ${failed.join(', ')} — the instance may still bill`, by: 'graph:guardian-spot-workers', refs: ['graphs/policies/guardian-spot-workers.yaml'] }, d.now);
    return { outcome: 'fail', done, failed, held, heldBy: { ...Object.fromEntries(heldBy), ...Object.fromEntries(failed.map(h => [h, 'the cloud did not end it'])) } };
  }
  return held.length ? { outcome: 'fail', done, held, heldBy: Object.fromEntries(heldBy) } : { outcome: 'ok', done };
}

/** Orders are a separate graph lane: a slow guest save cannot delay notice probes for other spots. */
export async function processSpotEndOrders(d: SpotDeps): Promise<Out> {
  mkdirSync(dirOf(d), { recursive: true });
  let lock;
  // Two attempts are intentional: the first can reclaim a dead holder, while a live holder only costs one
  // millisecond before this round leaves instead of waiting behind its save.
  try { lock = await acquireLockAsync(join(dirOf(d), 'spot-end-orders.lock'), { maxTries: 2, retryBusyMs: 1, breakDeadHolder: true }); }
  catch { return { outcome: 'none', skipped: 'already running' }; }
  try {
    const rows = loadFleet(d.root).workers.filter(w => w.endOrder && !w.endedAt && ['ordered', 'saving', 'held'].includes(w.endOrder.state));
    const done: string[] = [], held: string[] = [], heldBy: Record<string, string> = {};
    let cursor = 0;
    const one = async () => {
      for (;;) {
        const w = rows[cursor++];
        if (!w) return;
        const order = w.endOrder!;
        const stands = withFleetLock(d, () => {
          const fleet = readFleet(d.root), row = fleet.workers.find(x => x.host === w.host && x.endOrder && !x.endedAt);
          if (row?.endOrder && row.endOrder.state === 'ordered') { row.endOrder = { ...row.endOrder, state: 'saving', lastAttemptAt: d.now.toISOString() }; saveFleetLocked(d, fleet); }
          return !!row?.endOrder;
        });
        if (!stands) continue; // cancelled since this round read the ledger
        const out = await nodeRetire(d, w.host, false, { force: true, forceSaveMin: d.policy.force.saveMin, endOrder: order });
        if (out.outcome === 'ok' && (out.done as string[] | undefined)?.includes(w.host)) done.push(w.host);
        else {
          held.push(w.host);
          const reason = ((out.heldBy as Record<string, string> | undefined)?.[w.host])
            ?? ((out.failed as string[] | undefined)?.includes(w.host) ? 'the cloud did not end it' : 'work could not be saved');
          heldBy[w.host] = reason;
          withFleetLock(d, () => {
            const fleet = readFleet(d.root), row = fleet.workers.find(x => x.host === w.host && x.endOrder);
            if (row?.endOrder) { row.endOrder = { ...row.endOrder, state: 'held', hold: reason, lastAttemptAt: d.now.toISOString() }; saveFleetLocked(d, fleet); }
          });
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(d.policy.force.concurrency, rows.length) }, () => one()));
    if (held.length) {
      for (const host of held) {
        const row = loadFleet(d.root).workers.find(w => w.host === host);
        const at = row?.endOrder?.at ? minutesBetween(d.now, new Date(row.endOrder.at)) : 0;
        if (at >= 20) d.incident?.raise({ key: `spot-end-held:${host}`, owner: d.policy.incident.owner, coordinator: d.policy.incident.coordinator, severity: d.policy.incident.severity,
          detail: `${host} ordered by ${row?.endOrder?.by ?? 'seat'} is still ${row?.endOrder?.state ?? 'held'} after ${Math.round(at)} min: ${row?.endOrder?.hold ?? 'work is not saved'}. It costs $${row?.hourlyUsd.toFixed(2)}/h.`, by: 'guardian-spot-end-orders', refs: ['src/res-graphs/spot-workers.ts'] }, d.now);
      }
      const out = { outcome: done.length ? 'ok' : 'fail', done, held, heldBy };
      writeJson(join(dirOf(d), 'end-orders-last.json'), { at: d.now.toISOString(), ...out });
      return out;
    }
    const out = { outcome: done.length ? 'ok' : 'none', done };
    writeJson(join(dirOf(d), 'end-orders-last.json'), { at: d.now.toISOString(), ...out });
    return out;
  } finally { lock.release(); }
}

/** After every round that wanted to start or return a machine: one that is held rests, and a guardian that finishes nothing says so. */
function noteSpotRound(d: SpotDeps, out: Out, started: boolean): Out {
  const heldBy = (out.heldBy ?? {}) as Record<string, string>, ended = (out.done ?? []) as string[], limits = d.policy.retireCheck;
  const { next, stuck, stalled } = noteRound(readHeldRounds(dirOf(d)), { finished: started ? out.outcome === 'ok' : ended.length > 0, ended, held: heldBy }, d.now, limits);
  writeHeldRounds(dirOf(d), next);
  const raise = (key: string, detail: string) => d.incident?.raise({ key, owner: d.policy.incident.owner, coordinator: d.policy.incident.coordinator, severity: d.policy.incident.severity,
    detail, by: 'guardian-spot-workers', refs: ['src/res-graphs/spot-held-rounds.ts'] }, d.now);
  for (const host of stuck) raise(`spot-held:${host}`, `${host} could not be returned ${limits.heldTries} times in a row: ${heldBy[host]}. The guardian goes on with the others and tries it again every ${limits.againMin} min. Needed: end or move what holds it.`);
  if (stalled !== null) raise('spot-rounds-stalled', `No spot was started or returned for ${stalled} min although the guardian tried every round. Held: ${Object.entries(next.hosts).map(([h, v]) => `${h} (${v.why})`).join(', ') || 'no host, the starts fail'}.`);
  return out;
}

/** A cleaned-up machine whose tailnet name could not be removed. The retire node runs only when something is to be retired, so every tick
 *  tries again here. The cloud confirmed the end before the row got this mark. */
async function dropTailnetNames(d: SpotDeps): Promise<void> {
  const left = loadFleet(d.root).workers.filter(w => w.tailnetDeletePending);
  if (!d.removeTailnet || !left.length) return;
  const gone = new Set<string>();
  await Promise.all(left.map(async ({ host }) => {
    try { await d.removeTailnet!(host); gone.add(host); }
    catch (error) { event(d, { kind: 'retire-fail', host, reason: 'tailnet-device-delete', error: String(error) }); }
  }));
  withFleetLock(d, () => {
    const fleet = loadFleet(d.root);
    for (const w of fleet.workers) if (gone.has(w.host) && w.tailnetDeletePending) {
      delete w.tailnetDeletePending;
      setState(w, w.failureAt ? 'failed' : 'retired', d.now);
      event(d, { kind: 'retire', stage: w.stage, host: w.host, costUsd: w.costUsd, reason: 'Tailnet name removed on a later tick' });
    }
    saveFleetLocked(d, fleet);
  });
}

export function nodeReport(d: SpotDeps, path: string[]): Out {
  const fleet = loadFleet(d.root);
  const snapshot = readJson<SpotFacts | null>(join(dirOf(d), 'facts.json'), null);
  const observed = snapshot?.refusalIds;
  for (const [kind, why] of failureHolds(fleet, d.policy, d.now)) if (why.startsWith('stopped:'))
    d.incident?.raise({ key: `spot-provider-stopped:${kind}`, owner: d.policy.incident.owner, coordinator: d.policy.incident.coordinator, severity: d.policy.incident.severity, detail: `${kind} spots ${why}`, by: 'guardian-spot-workers', refs: [] }, d.now);
  const escalations = [];
  if (observed?.length && d.deskRows) {
    const { activeRefusals } = require('../kit/gate-desk/live.js') as typeof import('../kit/gate-desk/live.js');
    const { planRefusalEscalation } = require('../kit/capacity-door/live.js') as typeof import('../kit/capacity-door/live.js');
    const streaks = activeRefusals(d.deskRows(), +d.now).filter(s => observed.includes(s.requestId) || snapshot?.refusalPurposes?.[s.purpose]);
    const pending = new Set(fleet.workers.filter(w => ['launching', 'joining', 'onboarding'].includes(w.state))
      .flatMap(w => w.deskRequestIds ?? []));
    const ready = new Set<string>();
    for (const w of fleet.workers) if (w.state === 'ready' && w.deskRequestIds) {
      const tags = spotRowTags(d.policy, w.market, w.provider);
      for (const s of streaks) if ((w.deskRequestIds.includes(s.requestId) || w.deskRequestIds.includes(snapshot?.refusalPurposes?.[s.purpose] ?? s.requestId))
        && isRoutePurpose(s.lane) && servesPurpose(w.roles ?? [], s.lane)
        && (s.purpose.startsWith('lane:') || tags.includes(s.purpose))) ready.add(s.requestId);
    }
    const kpi = readJson<{ land?: { top?: { cls: string; n: number }[] } }>(join(d.root, 'kpi-capacity', 'facts.json'), {});
    for (const result of planRefusalEscalation(streaks.filter(s => ready.has(s.requestId) || (!pending.has(s.requestId) && !pending.has(snapshot?.refusalPurposes?.[s.purpose] ?? s.requestId))), ready, +d.now, Array.isArray(kpi.land?.top) ? kpi.land.top : [])) {
      if (result.card) d.askOp?.(result.card.key, result.card.detail);
      escalations.push(result);
    }
  }
  const onboarding = onboardProgress(join(dirOf(d), 'events.jsonl'), +d.now, step => spotStepTimeoutMs(step, d.policy));
  const offerValues = readJson<Record<string, OfferValue>>(join(dirOf(d), 'offer-values.json'), {});
  const line = { ts: d.now.toISOString(), path, escalations, onboarding, offerValues, comparison: valueTable(Object.values(offerValues)), live: fleet.workers.filter(live).map(w => `${w.host}:${w.state}`),
    spentUsd: Math.round(fleet.workers.reduce((a, w) => a + (w.costUsd ?? 0), 0) * 100) / 100 };
  writeJson(join(dirOf(d), 'last.json'), line);
  const fleetSpot = jointKpi(d.stateRoot ?? d.root, +d.now, d.root);
  publishJointAlarms(d.stateRoot ?? d.root, fleetSpot);
  return { outcome: 'ok', ...line };
}

/** How each kind of machine lasted, over every provider: one row per type and zone, the live ones counted up to now. */
export function poolLifetimes(fleet: Pick<SpotFleet, 'workers' | 'preemptions'>, now: Date) {
  const taken = new Set(fleet.preemptions.filter(p => !p.source.startsWith('sim')).map(p => p.host));
  const byPool: Record<string, { launched: number; reclaimed: number; live: number; livedMin: number[] }> = {};
  for (const w of fleet.workers) {
    const from = Date.parse(w.launchedAt), to = w.endedAt ? Date.parse(w.endedAt) : +now;
    if (w.market !== 'spot' || !w.instanceId || w.notice?.source.startsWith('sim') || !(to >= from)) continue;
    const row = byPool[`${w.provider} ${w.type}/${w.zone}`] ??= { launched: 0, reclaimed: 0, live: 0, livedMin: [] };
    row.launched++; row.reclaimed += Number(taken.has(w.host)); row.live += Number(!w.endedAt); row.livedMin.push(Math.round((to - from) / 60_000));
  }
  return byPool;
}

/** Completed AWS Spot lifetimes retained in the fleet ledger. Missing causes are not proof of zero price evictions. */
export function spotSurvival(fleet: SpotFleet) {
  const ended = fleet.workers.filter(w => w.provider === 'aws' && w.market === 'spot' && w.instanceId && w.endedAt && !w.notice?.source.startsWith('sim'));
  const hours = ended.map(w => (Date.parse(w.endedAt!) - Date.parse(w.launchedAt)) / 3_600_000)
    .filter(h => Number.isFinite(h) && h >= 0).sort((a, b) => a - b);
  const mid = Math.floor(hours.length / 2);
  return {
    survivalHoursP50: hours.length ? (hours[mid]! + hours[Math.floor((hours.length - 1) / 2)]!) / 2 : null,
    completed: hours.length,
    evictionsByPrice: ended.filter(w => w.terminationCode === 'instance-terminated-by-price').length,
    classified: ended.filter(w => w.terminationCode).length,
  };
}

/** The 30-min status (대표 12-04 06:41 «비용 절약 + 아웃풋 더»): spot count · spot $/h vs on-demand $/h · month pace vs budget ·
 *  landed/h now vs the baseline before · the on-demand stop candidates when the pace is over (stops are 대표's call — named, not done). */
export function nodeStatus(d: SpotDeps): Out {
  const fleet = loadFleet(d.root);
  const fleetSpot = jointKpi(d.stateRoot ?? d.root, +d.now, d.root);
  publishJointAlarms(d.stateRoot ?? d.root, fleetSpot);
  const facts = readJson<SpotFacts | null>(join(dirOf(d), 'facts.json'), null);
  const lv = fleet.workers.filter(w => live(w) && disposable(w));
  const spotH = lv.reduce((sum, w) => sum + w.hourlyUsd, 0);
  // The roster rate excludes all fleet rows. Split them here without changing total budget pace.
  const od = facts?.runRateUsd == null ? null : facts.runRateUsd + (liveHourly(fleet) - spotH);
  const pace = facts ? paceUsd(facts, fleet) : null;
  const budget = budgetUsd(d.policy);
  const now1 = d.landed?.(1) ?? null; const base = d.landed?.(d.policy.report.landedBaselineH) ?? null;
  const baseH = base === null ? null : Math.round((base / d.policy.report.landedBaselineH) * 10) / 10;
  const over = pace !== null && pace > budget;
  const scaleUp = facts ? scaleUpInspection(fleet, facts, phasePolicy(d.policy, facts.phase, facts.step), d.now) : null;
  const led = readJson<StepdownLedger | null>(join(dirOf(d), 'stepdown.json'), null);
  const gm = d.gateMinutes?.() ?? null;
  const prev = readJson<{ gateMin?: number | null } | null>(join(dirOf(d), 'status.json'), null)?.gateMin ?? null;
  const jobs = jobsByHost(d.receiptDirs?.() ?? [], lv);
  const busy = Object.fromEntries(lv.filter(w => w.state === 'ready').map(w => [w.host, facts?.load[w.host] ?? null]));
  const wait = d.waitP50?.(d.policy.stepdown?.kpi.stages ?? ['test', 'land']) ?? null;
  const waitPrev = readJson<{ waitP50?: number | null } | null>(join(dirOf(d), 'status.json'), null)?.waitP50 ?? null;
  const onboarding = onboardProgress(join(dirOf(d), 'events.jsonl'), +d.now, step => spotStepTimeoutMs(step, d.policy));
  const comparison = valueTable(Object.values(readJson<Record<string, OfferValue>>(join(dirOf(d), 'offer-values.json'), {})));
  const heldScopes = Object.fromEntries(massHoldScopes(fleet, d.policy, d.now));
  const endOrders = fleet.workers.flatMap(w => w.endOrder ? [{ host: w.host, ...w.endOrder }] : []);
  const packsLate = latePackKinds(d.packsSaid?.() ?? '', d.hqSha?.() ?? null, d.now, d.policy.onboard.packLateH);
  const status = { packsLate, comparison, fleetSpot, heldScopes, onboarding, awsSpot: spotSurvival(fleet), spotByPool: poolLifetimes(fleet, d.now), scaleUp, jobs, busy, waitP50: wait, waitPrevP50: waitPrev, gateMin: gm, gatePrevMin: prev, step: led?.step ?? null, stopped: led?.stopped.map(s => s.host) ?? [], ts: d.now.toISOString(), spot: lv.length, ready: lv.filter(w => w.state === 'ready').length, draining: lv.filter(w => w.state === 'draining').length,
    endOrders,
    fixedHourlyUsd: facts?.fixedHourlyUsd, fixedMonthUsd: facts?.fixedMonthUsd, fixedCostBreaches: facts?.fixedCostBreaches, fixedGuessUsd: facts?.fixedGuessUsd,
    spotUsdH: Math.round(spotH * 1000) / 1000, onDemandUsdH: od === null ? null : Math.round(od * 1000) / 1000, paceUsd: pace === null ? null : Math.round(pace), budgetUsd: Math.round(budget),
    landedLastH: now1, landedBaselinePerH: baseH, hold: heldScopes['*'] ? globalHoldUntil(fleet, d.policy, d.now) : null };
  writeJson(join(dirOf(d), 'status.json'), status);
  const stalled = onboarding.unfinished.filter(row => row.status === 'overdue');
  const body = formatJointKpi(fleetSpot) + "\n" + `[수호자 · 스팟 ${d.policy.report.everyMin}분] 스팟 ${status.spot}대(ready ${status.ready} · draining ${status.draining}) $${status.spotUsdH}/h`
    + (stalled.length ? ` · Onboarding overdue: ${stalled.map(row => `${row.host}/${row.step} ${Math.round(row.elapsedMs / 1000)}s`).join(', ')}` : '')
    + (packsLate.length ? ` · ⚠ No fresh pack: ${packsLate.map(p => `${p.kind} for ${p.hours} h`).join(', ')} (new machines of that kind build everything themselves)` : '')
    + (onboarding.emitFailures.length ? ` · Onboarding event write failures: ${onboarding.emitFailures.length}` : '')
    + (status.fixedCostBreaches?.length ? ` · 값 모르는 고정 서버 ${status.fixedCostBreaches.join(', ')} (대당 $${status.fixedGuessUsd ?? '?'}/h 로 어림)` : '')
    + ` · 온디맨드 $${status.onDemandUsdH ?? '?'}/h · 월말 페이스 $${status.paceUsd ?? '?'} / 예산 $${status.budgetUsd}${over ? ' ⚠ 초과 — 스팟 증설 중단 · 온디맨드 정지 후보는 👑 결정' : ''}`
    + (scaleUp ? ` · 증설 검사 1h ${scaleUp.recentLaunches}/${scaleUp.launchLimit}${scaleUp.reason ? ` ⚠ ${scaleUp.reason}` : ''}` : '')
    + ` · 착지 지난 1h ${now1 ?? '?'} / 이전 ${d.policy.report.landedBaselineH}h 평균 ${baseH ?? '?'}/h${Object.keys(heldScopes).length ? ` · Spot holds: ${Object.entries(heldScopes).map(([scope, why]) => `${scope}: ${why}`).join('; ')}` : ''}`
    + ` · 스팟별 ${lv.map(w => `${w.host.replace(/^spot-/, '')}: 작업 ${jobs[w.host] ?? 0}건 ${typeof busy[w.host] === 'number' ? (busy[w.host]! < d.policy.fleet.idleLoadPerCpuMax ? '유휴' : `바쁨 ${busy[w.host]!.toFixed(2)}`) : w.state}`).join(' · ') || '없음'}`
    + (endOrders.length ? ` · ordered ${endOrders.map(o => `${o.host}:${o.state}${o.hold ? `(${o.hold})` : ''}`).join(' · ')}` : '')
    + ` · 게이트 대기 p50 ${wait ?? '?'}(직전 ${waitPrev ?? '?'})${wait !== null && waitPrev !== null ? (wait > waitPrev ? ' ↑' : wait < waitPrev ? ' ↓' : ' →') : ''}`
    + ` · 로컬 load/cpu ${d.localLoad?.() ?? '?'} · 게이트 ${gm ?? '?'}분(직전 ${prev ?? '?'})${led ? ` · 단계 ${led.step}${led.stopped.length ? ` · 정지 ${led.stopped.map(s => `${s.host}(−$${s.usdH ?? '?'}/h)`).join(' ')}` : ''}${led.holds.length ? ` · 보류 ${led.holds.at(-1)!.why}` : ''}` : ''}`;
  // the HQ came home (hq_local): raise each 대표 card once (stop the cloud HQ after the handback is verified · delete the replaced
  // on-demand disks) — a card is a decision, never an action here
  const raised: string[] = [];
  if (facts?.phase === 'hq_local') {
    const done = readJson<Record<string, string>>(join(dirOf(d), 'cards-raised.json'), {});
    for (const c of d.policy.hqLocalCards) if (!done[c.key] && d.raiseCard?.(c)) { done[c.key] = d.now.toISOString(); raised.push(c.key); }
    if (raised.length) writeJson(join(dirOf(d), 'cards-raised.json'), done);
  }
  const posted = d.post?.(d.policy.report.from, d.policy.report.to, `${body}\n${comparison} · 국면 ${facts?.phase ?? '?'}${raised.length ? ` · CEO 카드 ${raised.join(',')}` : ''}`) ?? false;
  event(d, { kind: 'status', posted, ...status });
  return { outcome: 'ok', posted, body };
}

/** The step-down node (15 min): start the plan once (step 0 · KPI baseline), advance when due AND the KPI holds, keep the
 *  on-demand worker count at the step's max — reserve (no new work) → wait until quiet (work signal) → stop (never delete). */
export function nodeStepdown(d: SpotDeps): Out {
  const out = stepdownTick(d);
  // SPOT-STEPDOWN-NOOP-GOAL (12-06: 72/83 fires «goal not met» — the plan ended at hq_local and stepdown.json stopped moving):
  // the trigger's goal is this per-tick receipt, written on EVERY return path. stepdown.json stays «the plan in force» only.
  writeJson(join(dirOf(d), STEPDOWN_TICK_FILE), { at: d.now.toISOString(), outcome: out.outcome, why: out.why ?? null, step: out.step ?? null });
  return out;
}
/** The guardian-spot-stepdown graph goal (graphs/triggers/guardian-spot-stepdown.yaml · file-mtime). */
export const STEPDOWN_TICK_FILE = 'stepdown-tick.json';

function stepdownTick(d: SpotDeps): Out {
  const plan = d.policy.stepdown; if (!plan) return { outcome: 'none', why: 'no stepdown plan' };
  const facts = readJson<SpotFacts | null>(join(dirOf(d), 'facts.json'), null);
  if (facts?.phase === 'hq_local') return { outcome: 'none', why: 'HQ home — the plan ended (phase hq_local)' };
  const p = join(dirOf(d), 'stepdown.json');
  const base = (): StepdownLedger['base'] => {
    const b = d.landed?.(d.policy.report.landedBaselineH) ?? null;
    return { landedPerH: b === null ? null : Math.round((b / d.policy.report.landedBaselineH) * 10) / 10, waitP50: d.waitP50?.(plan.kpi.stages) ?? null };
  };
  let led = readJson<StepdownLedger | null>(p, null);
  if (!led) { led = { startedAt: d.now.toISOString(), step: 0, stepAt: d.now.toISOString(), base: base(), draining: {}, stopped: [], holds: [] }; event(d, { kind: 'stepdown-start', base: led.base }); }
  const dec = stepDecision(plan, led, d.now, { landedLastH: d.landed?.(1) ?? null, landedPerH: led.base.landedPerH, waitP50: d.waitP50?.(plan.kpi.stages) ?? null, localLoad: d.localLoad?.() ?? null });
  if (dec.choice === 'advance') { led.step = dec.to; led.stepAt = d.now.toISOString(); led.base = base(); event(d, { kind: 'stepdown-advance', to: dec.to, why: dec.why }); }
  if (dec.choice === 'hold' && led.holds.at(-1)?.why !== dec.why) { led.holds.push({ at: d.now.toISOString(), step: led.step, why: dec.why }); event(d, { kind: 'stepdown-hold', why: dec.why }); }
  const step = plan.steps.find(s => s.step === led!.step)!;
  // the on-demand workers over the step's max, most expensive first; draining ones keep their place
  const vms = d.onDemandVms?.() ?? null; const acts: string[] = [];
  if (vms) {
    const od = onDemandWorkers(vms, d.hqHosts?.() ?? [], new Set(readFleet(d.root).workers.map(w => w.host)));
    const over = Math.max(0, od.length - step.onDemandWorkersMax);
    // draining first, then the ones a person already reserved in the world registry (대표 07:17 named aws1), then the most expensive
    const res = d.reservedHosts?.() ?? [];
    const rank = (v: OnDemandVm) => (led!.draining[v.host] ? 0 : res.includes(v.host) ? 1 : 2);
    const pick = [...od].sort((a, b) => rank(a) - rank(b)).slice(0, over);
    for (const v of pick) {
      const dr = led.draining[v.host] ??= { since: d.now.toISOString(), quiet: 0 };
      if (dr.quiet === 0 && minutesBetween(d.now, parseTs(dr.since) ?? d.now) < 0.5) { d.reserveHost?.(v.host, `guardian stepdown step ${led.step} (${plan.approvedBy}) — 드레인 중 · 정지 예정 · 삭제는 CEO`); acts.push(`reserve ${v.host}`); }
      const sig = d.res('signal', v.host, 'spot-stepdown');
      let busy = true; try { busy = parseWorkSignal(sig.stdout, loadVmRosterPolicy())?.busy ?? true; } catch { /* unreadable = busy */ }
      dr.quiet = busy ? 0 : dr.quiet + 1;
      const waited = minutesBetween(d.now, parseTs(dr.since) ?? d.now);
      if (dr.quiet >= plan.drain.quietChecks || waited >= plan.drain.maxWaitMin) {
        if (d.stopOnDemand?.(v.host, `${plan.approvedBy} stepdown step ${led.step}${dr.quiet >= plan.drain.quietChecks ? '' : ` · drain cap ${plan.drain.maxWaitMin}분`}`)) {
          led.stopped.push({ host: v.host, at: d.now.toISOString(), usdH: v.hourlyUsd, step: led.step }); delete led.draining[v.host]; acts.push(`stop ${v.host} −$${v.hourlyUsd ?? '?'}/h`);
          event(d, { kind: 'stepdown-stop', host: v.host, usdH: v.hourlyUsd, step: led.step });
        } else acts.push(`stop ${v.host} failed`);
      } else acts.push(`drain ${v.host} quiet ${dr.quiet}/${plan.drain.quietChecks}`);
    }
  }
  writeJson(p, led);
  return { outcome: 'ok', step: led.step, decision: dec.choice, why: dec.why, acts };
}

/** FAILED-LAUNCH-COST: a launch that failed without an instance id keeps its row open, because the cloud may still have made the machine.
 *  Until it is closed, every budget counts it as billing. Once a join could no longer be pending, ask the cloud by the row itself (its offer
 *  may have left the policy): no machine → the row closes at its launch time with no cost. A machine or no answer → the row stays open.
 *  SPOT-LAUNCH-RESULT-LOST: a row that still says «launching» after twice the time a launch may take lost its answer. No machine → closed the
 *  same way. A machine → «failed», so the next round ends it; it does not wait out the join time as a spot that takes room and no work. */
async function settleLaunches(d: SpotDeps, fleet: SpotFleet, cutoff: number): Promise<() => void> {
  const lost = (w: SpotWorker) => w.state === 'launching' && !w.instanceId && !w.endedAt;
  const open = (w: SpotWorker) => w.state === 'failed' && !w.instanceId && !w.endedAt;
  const absent = new Set<string>(), alive = new Set<string>();
  const over = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const ask = async (w: SpotWorker) => {
    const min = open(w) ? d.policy.fleet.joinTimeoutMin : lost(w) ? spotStepTimeoutMs('launch', d.policy) * 2 / 60_000 : Infinity;
    if (minutesBetween(d.now, parseTs(w.stateAt) ?? d.now) < min) return;
    const r = await actuateSpot(d, 'cloud', w.host, offerArg(rowOffer(d.policy, w), d.policy), over.signal).catch(() => null);
    const state = r?.status === 0 && !over.signal.aborted ? lastJson(r).state : undefined;
    if (state === 'gone') absent.add(w.host); else if (state && lost(w)) alive.add(w.host);
  };
  // All at once, and only until the watch must write: a slow answer waits for the next round.
  try { await Promise.race([Promise.all(fleet.workers.map(ask)), new Promise<void>(done => { timer = setTimeout(done, Math.max(0, cutoff - performance.now())); })]); }
  finally { clearTimeout(timer); over.abort(); }
  if (!absent.size && !alive.size) return () => {};
  return () => withFleetLock(d, () => {
    const disk = readFleet(d.root);
    const rows = disk.workers.filter(w => absent.has(w.host) && (open(w) || lost(w))), found = disk.workers.filter(w => alive.has(w.host) && lost(w));
    for (const w of found) {
      setState(w, 'failed', d.now, `${LAUNCH_LOST} · its machine runs and goes back`);
      event(d, { kind: 'lost-launch-found', host: w.host, launchedAt: w.launchedAt });
    }
    for (const w of rows) {
      if (lost(w)) setState(w, 'failed', d.now, LAUNCH_LOST);
      w.endedAt = w.launchedAt; w.costUsd = 0;
      event(d, { kind: 'failed-launch-settled', host: w.host, why: 'the cloud has no such machine' });
    }
    if (rows.length + found.length) saveFleetLocked(d, disk);
  });
}

/** One worker the cloud takes back, applied to its fleet row (the caller holds the fleet lock): the going-away fact, the preemption
 *  record, out of the ready pool, and «gone» once the machine is. The watch and a failed onboarding write it the same way. */
function applyReclaim(d: SpotDeps, fleet: SpotFleet, w: SpotWorker,
  { fact, cloudGone, resolved }: { fact: GoingAwayFact; cloudGone: boolean; resolved: ResolvedReclaimTime | null }): { wrote: boolean; gone: boolean } {
  const did = { wrote: false, gone: false };
  if (w.state !== 'draining' || !w.notice) {
    writeGoingAway(goingAwayDir(d), fact); did.wrote = true;
    if ((d.stateRoot || d.conductorDir) && ['aws-instance-action', 'gcp-metadata'].includes(fact.source))
      acceptSpotSignal(d.stateRoot ?? resolve(d.conductorDir!, '../..'), w.host, 'interrupt', fact.goneBy, Date.parse(fact.noticeAt), () => {}, () => {});
    w.notice = fact;
    const rec = resolved ?? { t: fact.noticeAt, seenAt: d.now.toISOString(), source: 'notice' as const };
    // A machine we ended ourselves is no reclaim (12-23: ending three broken spots held every AWS launch for 20 min as «mass preemption»).
    if (!fact.source.endsWith(':instance-terminated-by-user')) fleet.preemptions.push({ host: w.host, at: rec.t, t: rec.t, seenAt: rec.seenAt, source: rec.source === 'seen' ? 'seen' : fact.source, timeSource: rec.source });
    unregisterBurstHost(d.root, w.host);    // no new pregate on it from this minute
    try { d.facts.retire(w.host); } catch { /* the going-away fact still drains it */ }
    if (w.state === 'ready') markReady(d.root, w.host, 'failed', `going away (${fact.source} · goneBy ${fact.goneBy})`, d.now);
    setState(w, 'draining', d.now, `notice ${fact.source}`);
    event(d, { kind: 'going-away', host: w.host, source: fact.source, goneBy: fact.goneBy, type: w.type, zone: w.zone, livedMin: Math.round(minutesBetween(d.now, parseTs(w.launchedAt) ?? d.now)) });
  }
  if (cloudGone && fact.source.startsWith('cloud-api:') && /gone|terminated/.test(fact.source)) {
    // SPOT-GONE-REQUEUES-WORK: a check-only spot has no key to send the two-minute notice, so the end is all HQ sees. Its running
    // jobs wait on a machine that never answers. The durable signal lets the watch's sweep, or the next desk pass, put them back in line.
    if (d.stateRoot || d.conductorDir) acceptSpotSignal(d.stateRoot ?? resolve(d.conductorDir!, '../..'), w.host, 'interrupt', fact.goneBy, +d.now, () => {}, () => {});
    w.lostWorkHours ??= lostWorkHours(d.conductorDir, w.host, resolved?.t ?? d.now.toISOString());
    const code = fact.source.split(':').at(-1);
    if (code?.startsWith('instance-terminated-')) w.terminationCode = code;
    meterRow(d, w, 'stop', `spot ${fact.source}`); closeCost(w, d.now); setState(w, 'gone', d.now, fact.source); did.gone = true;
  }
  return did;
}

const CLOUD_GONE = ['gone', 'terminated', 'shutting-down', 'stopping', 'stopped', 'suspended'];
function cloudFact(d: SpotDeps, w: SpotWorker, cloud: Record<string, unknown>): { fact: GoingAwayFact; cloudGone: true; resolved: ResolvedReclaimTime } | null {
  const state = String(cloud.state ?? '');
  if (!CLOUD_GONE.includes(state)) return null;
  const resolved = resolveCloudReclaimTime(cloud, d.now);
  return { cloudGone: true, resolved, fact: { schema: 1, host: w.host, reason: 'spot-preempt',
    source: `cloud-api:${state}${cloud.reason ? `:${String(cloud.reason)}` : ''}`,
    noticeAt: resolved.t, goneBy: new Date(d.now.getTime() + d.policy.goingAway.goneGraceS * 1000).toISOString(),
    provider: w.provider, writer: 'guardian.spot-watch' } };
}

/** SPOT-RECLAIM-DURING-ONBOARD: did the cloud take this spot back while it was being prepared? An unread state is «no»: the failure
 *  stays a failure. A machine our own account stopped («Client.…») was not reclaimed. */
async function reclaimedMeanwhile(d: SpotDeps, w: SpotWorker): Promise<ReturnType<typeof cloudFact>> {
  const offer = offerById(d.policy, w.offerId);
  if (w.market !== 'spot' || !offer) return null;
  const r = await actuateSpot(d, 'cloud', w.host, offerArg(offer, d.policy)).catch(() => null);
  const cloud = r?.status === 0 ? lastJson(r) : {};
  return /^Client\./u.test(String(cloud.reason ?? '')) ? null : cloudFact(d, w, cloud);
}

// ── guardian-spot-watch ─────────────────────────────────────────────────────────────────────────────────────────────
/** One question to each cloud: which of our machines run. A cloud that did not answer is not in `asked`, so its machines are asked one by one. */
async function askClouds(d: SpotDeps, workers: readonly SpotWorker[], signal: AbortSignal, seen: { asked: Set<string>; running: Set<string> }): Promise<void> {
  const clouds = new Map<string, SpotOffer>();
  for (const w of workers) { const offer = w.market === 'spot' && w.provider !== 'azure' ? offerById(d.policy, w.offerId) : null; if (offer) clouds.set(`${w.provider}/${w.region}`, offer); }
  await Promise.all([...clouds].map(async ([cloud, offer]) => {
    const r = await actuateSpot(d, 'list', '-', offerArg(offer, d.policy), signal).catch(() => null);
    const rows = r?.status === 0 ? lastJson(r).instances : null;
    if (!Array.isArray(rows)) return;
    for (const row of rows as Array<{ host?: string; state?: string }>) if (row.host && row.state === 'running') seen.running.add(row.host);
    seen.asked.add(cloud);
  }));
}

/** Settles when the signal ends. */
const signalEnd = (signal: AbortSignal) => new Promise<null>(done => signal.addEventListener('abort', () => done(null), { once: true }));

/** Every live spot worker: watcher notice (ssh) ⊕ cloud state → going-away fact ⊕ draining ⊕ out of the ready pool. */
export async function nodeWatch(d: SpotDeps, trigger: 'watch' | 'lease' = 'watch'): Promise<Out> {
  const { concurrency, deadlineS, writeReserveS, listWaitS } = d.policy.watch;
  // The step's own limit runs from the start of the process, and under load the program needs 10 s and more to load. A clock that
  // starts here let the step be killed with everything it had learned (12-23: 9 rounds in a row, three dead spots stayed «ready»).
  const begun = d.watchStartedMs ?? performance.now();
  const cutoff = begun + (deadlineS - writeReserveS) * 1000;
  const expired = new AbortController();
  // One we ended ourselves waits only for its network name: that the cloud no longer runs it is our doing, not a reclaim.
  const eligible = (w: SpotWorker) => live(w) && w.state !== 'launching' && !w.quarantineRetiring && !w.tailnetDeletePending;
  const snapshot = loadFleet(d.root);
  // First of all, before a ledger is read or another question goes out: which machines still run. It is the one answer that names a dead spot.
  const seen = { asked: new Set<string>(), running: new Set<string>() };
  const listing = trigger === 'watch' && performance.now() < cutoff ? askClouds(d, snapshot.workers.filter(eligible), expired.signal, seen) : undefined;
  // The questions go out beside the notices. What they say is written after the notices, so neither a slow cloud nor a held ledger delays one.
  const settling = trigger === 'watch' ? settleLaunches(d, snapshot, cutoff) : undefined;
  // Lease observations are independent of registry down transitions (mass failures can hold those).
  const urgent = d.worldLedgerPath
    ? leaseReclaimHosts(d.worldLedgerPath, d.now, d.policy.watch.reclaimFailures, trigger)
    : new Set<string>();
  const priority = (w: SpotWorker) => w.market === 'spot' && urgent.has(w.host);
  const workers = snapshot.workers.filter(w => eligible(w) && (trigger === 'watch' || priority(w)))
    .sort((a, b) => Number(priority(b)) - Number(priority(a)));
  // Its cloud answered and did not name it as running: it is asked about by itself, before anything else.
  const suspect = (w: SpotWorker) => w.market === 'spot' && seen.asked.has(`${w.provider}/${w.region}`) && !seen.running.has(w.host);
  if (trigger === 'lease' && !workers.length) return { outcome: 'quiet', wrote: [], gone: [], unmeasured: [] };
  const unmeasured = new Set<string>();
  const off = spotOffDeclarations(d, snapshot);
  const beats = new Map<string, { heartbeat: number; ready: boolean }>();
  const lost = new Set<string>();
  const observations = new Map<string, { fact: GoingAwayFact | null; cloudGone: boolean; running: boolean; resolved: ResolvedReclaimTime | null }>();
  let queue: SpotWorker[] = [];
  // Chosen at each turn: a list that comes late still puts the machines it does not name before all that wait.
  const next = () => queue.splice(Math.max(0, queue.findIndex(suspect)), 1)[0];
  const probe = async () => {
    while (!expired.signal.aborted && performance.now() < cutoff) {
      const w = next();
      if (!w) return;
      try {
        const offer = offerById(d.policy, w.offerId);
        const args = offer || w.transport === 'gateway' ? { ...(offer && offerArg(offer, d.policy)), ...transportArgs(d.policy, w) } : null;
        const readNotice = async () => {
          const n = await actuateSpot(d, 'notice', w.host, args, expired.signal);
          if (w.transport === 'gateway') {
            const status = lastJson(n);
            if (n.status === 0 && typeof status.ready === 'boolean') beats.set(w.host, { heartbeat: Number(status.heartbeat), ready: status.ready });
            return n.status === 0 && status.notice ? noticeToFact(JSON.stringify(status.notice), w) : null;
          }
          return n.status === 0 ? noticeToFact(n.stdout, w) : null;
        };
        const cloudFirst = w.transport !== 'gateway' && (priority(w) || suspect(w)) && !!args;
        const listed = seen.running.has(w.host);
        if (trigger === 'lease' && !args) { unmeasured.add(w.host); continue; }
        let fact = cloudFirst ? null : await readNotice();
        let resolved: ResolvedReclaimTime | null = fact ? { t: fact.noticeAt, seenAt: d.now.toISOString(), source: 'notice' } : null;
        let cloudGone = false;
        let running = listed;
        if (!fact && args && !listed && performance.now() < cutoff && !expired.signal.aborted) {
          const cloud = await actuateSpot(d, 'cloud', w.host, args, expired.signal);
          const c = lastJson(cloud);
          const st = cloud.status === 0 ? String(c.state ?? '') : '';
          if (!st) unmeasured.add(w.host);
          running = st === 'running';
          const took = st ? cloudFact(d, w, c) : null;
          if (took) ({ fact, cloudGone, resolved } = took);
        }
        // Keep the scheduled notice channel alive when a reachable worker still has a pending preemption.
        if (trigger === 'watch' && cloudFirst && !fact && !expired.signal.aborted && performance.now() < cutoff) {
          fact = await readNotice();
        }
        if (!expired.signal.aborted && performance.now() < cutoff) {
          observations.set(w.host, { fact, cloudGone, running, resolved });
          // Written as it is learned: another question that hangs, or a round cut short, takes nothing of it away.
          if (fact && trigger === 'watch') apply(true);
        }
      } catch {
        // A failed probe leaves this worker in skipped and can be retried next tick.
      }
    }
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<void>(resolve => {
    timer = setTimeout(resolve, Math.max(0, cutoff - performance.now()));
  });
  const dir = goingAwayDir(d);
  const wrote: string[] = []; const gone: string[] = [];
  let lockError: string | null = null;
  // Applied for each reclaim as it is learned, then once for all.
  const drain = d.drainJobs ?? drainSpotJobs;
  const handed = new Set<string>(), handoffs: Promise<void>[] = [];
  const apply = (observedOnly: boolean) => {
    lockError = null;
    const before = [wrote.length, gone.length] as const;
    // Other nodes can update the fleet while probes are in flight: re-read and apply under the fleet lock — the same lock an
    // onboarding commit holds while it publishes and writes ready, so a preemption and a PASS never interleave.
    try {
      withFleetLock(d, () => {
        const fleet = readFleet(d.root);
        for (const w of fleet.workers.filter(eligible)) {
          const observation = observations.get(w.host);
          if (observedOnly && !observation) continue;
          const offAt = off.get(w.host);
          const previous = w.quarantineRunning;
          if (offAt && observation?.running && w.market === 'spot') {
            const seenAt = d.now.toISOString();
            const since = previous?.offAt === offAt ? previous.since : seenAt;
            w.quarantineRunning = { offAt, since, seenAt };
            if (since === seenAt) event(d, { kind: 'quarantine-running', host: w.host, offAt, since });
          // A machine that was not asked, or whose cloud did not answer, keeps its clock: one blind round set the 30 minutes back to zero (12-23).
          } else if (!offAt || w.market !== 'spot' || observation && !unmeasured.has(w.host)) delete w.quarantineRunning;
          const beat = beats.get(w.host);
          if (w.transport === 'gateway' && w.state === 'ready' && !observation?.fact) {
            if (beat?.ready && Number.isFinite(beat.heartbeat)) w.lastHeartbeat = beat.heartbeat;
            const p = (require('../kit/compute-grant/policy.js') as typeof import('../kit/compute-grant/policy.js')).loadGrantPolicy().spot!;
            if (beat?.ready === false || +d.now - (w.lastHeartbeat ?? 0) >= p.heartbeat * p.misses) {
              w.failureAt = d.now.toISOString();
              setState(w, 'failed', d.now, 'gateway heartbeat lost');
              event(d, { kind: 'gateway-lost', host: w.host, lastHeartbeat: w.lastHeartbeat });
              lost.add(w.host);
            }
          }
          if (!observation) continue;
          const { fact, cloudGone, resolved } = observation;
          if (!fact) continue;
          const applied = applyReclaim(d, fleet, w, { fact, cloudGone, resolved });
          if (applied.wrote && !wrote.includes(w.host)) wrote.push(w.host);
          if (applied.gone) gone.push(w.host);
        }
        fleet.preemptions = fleet.preemptions.filter(p => minutesBetween(d.now, preemptionTime(p) ?? d.now) <= 24 * 60);
        saveFleetLocked(d, fleet);
      });
    } catch (e) {
      // the fleet lock was not had in time: nothing applied this tick — the probe result is still recorded and the next tick retries
      lockError = e instanceof Error ? e.message : String(e);
      [wrote.length, gone.length] = before;
      return;
    }
    // A worker that fell cannot join again: its machine is replaced, and its unfinished work goes back in line now, not at the deadline of each job.
    if (d.stateRoot || d.conductorDir) for (const host of lost) {
      if (handed.has(host)) continue;
      const root = d.stateRoot ?? resolve(d.conductorDir!, '../..');
      acceptSpotSignal(root, host, 'interrupt', d.now.toISOString(), +d.now, () => {}, () => {});
      handed.add(host);
      handoffs.push(drain(root, host, +d.now).then(() => {}, error => event(d, { kind: 'handoff-error', host, why: String(error).slice(0, 200) })));
    }
    // Never acquire job locks under the fleet lock. Retry unacknowledged notices on later sweeps.
    if (d.stateRoot || d.conductorDir) for (const [host, { fact }] of observations) {
      if (handed.has(host)) continue;
      if (!fact || !gone.includes(host) && !['aws-instance-action', 'gcp-metadata'].includes(fact.source)) continue;
      const root = d.stateRoot ?? resolve(d.conductorDir!, '../..');
      if (spotDrain(root, host)?.signal !== 'interrupt') continue;
      handed.add(host);
      // Beside the round: one host's slow or failed handoff keeps neither the next reclaim unwritten nor the next host's jobs waiting.
      handoffs.push(drain(root, host, +d.now).then(() => {}, error => event(d, { kind: 'handoff-error', host, why: String(error).slice(0, 200) })));
    }
  };
  const tookMs: Record<string, number> = { start: Math.round(performance.now() - begun) };
  const mark = (part: string) => { tookMs[part] = Math.round(performance.now() - begun); };
  try {
    if (trigger === 'watch' && performance.now() < cutoff) {
      // A cloud that does not answer costs only this wait: the others' answers are used, and its own machines are asked one by one.
      await Promise.race([deadline, signalEnd(AbortSignal.timeout(listWaitS * 1000)), listing]);
      mark('list');
    }
    queue = [...workers];
    await Promise.race([deadline, Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, probe))]);
  } finally {
    clearTimeout(timer);
    expired.abort();
  }
  mark('asked');

  const skipped = workers.filter(w => !observations.has(w.host)).map(w => w.host);
  for (const host of skipped) unmeasured.add(host);
  apply(trigger === 'lease');
  const pruned = pruneGoingAway(dir, d.policy.goingAway.keepAfterGoneMin, d.now);
  const unapplied = lockError ? workers.filter(w => observations.has(w.host)).map(w => w.host) : [];
  const result = { wrote, gone, pruned, unmeasured: [...unmeasured], skipped: [...skipped, ...unapplied] };
  mark('written');
  // A machine of ours that runs and has no open row: nobody would end it. Rows are written before the machine is asked for, so a new start is not one.
  const open = new Set([snapshot, loadFleet(d.root)].flatMap(f => f.workers.filter(w => !w.endedAt).map(w => w.host)));
  const strays = [...seen.running].filter(host => !open.has(host)).sort();
  for (const host of strays) d.incident?.raise({ key: `machine-without-row:${host}`, owner: d.policy.incident.owner, coordinator: d.policy.incident.coordinator, severity: d.policy.incident.severity,
    detail: `${host} runs at its cloud and has no open row in our list, so nobody ends it and it costs money. Look at what it does, then end it or give it a row.`, by: 'guardian-spot-watch', refs: ['src/res-graphs/spot-workers.ts'] }, d.now);
  const report = { ...result, tookMs, ...(strays.length ? { strays } : {}), ...(lockError ? { lockError } : {}) };
  if (trigger === 'lease') event(d, { kind: 'lease-watch', ...report });
  // How many rounds in a row had no time for the housekeeping below; 0 is written when it is done.
  const last = join(dirOf(d), 'watch-last.json');
  const save = (housekeepingMissed: number) => writeJson(last, { ts: d.now.toISOString(), ...report, housekeepingMissed });
  if (trigger === 'watch') save((readJson<{ housekeepingMissed?: number }>(last, {}).housekeepingMissed ?? 0) + 1);
  // What a handoff does not finish by the end of the round, the next round takes up again.
  const over = AbortSignal.timeout(Math.max(0, Math.floor(begun + deadlineS * 1000 - performance.now())));
  await Promise.race([signalEnd(over), Promise.all(handoffs)]);
  if (trigger === 'watch') {
    if (d.machineScale) {
      const current = loadFleet(d.root);
      let hosts: readonly import('../kit/resource-facts/types.js').HostFact[] = [];
      try {
        hosts = d.machineScale.world().hosts;
        watchValue(d, current, hosts, readSpotWork(d));
      } catch (error) { event(d, { kind: 'supply-watch-error', why: String(error) }); }
      for (const w of current.workers) {
        const b = w.bridge;
        if (!b || w.endedAt || w.state !== 'ready') continue;
        const restored = hosts.some(h => h.host === b.host && h.roles.includes(b.role) && valueReady(h, b.role, +d.now));
        if (!restored && Date.parse(b.expiry) > +d.now) continue;
        try {
          if (!d.lifecycleIdle) throw Error('HEAL drain unavailable');
          await d.lifecycleIdle(w.host);
          event(d, { kind: 'bridge-drain', host: w.host, restored, bridge: b });
        } catch (error) { event(d, { kind: 'drain-held', host: w.host, why: String(error) }); }
      }
    }
    // Housekeeping only with time left: it is never why a reclaim goes unseen.
    const left = AbortSignal.timeout(Math.max(0, Math.floor(cutoff - performance.now())));
    if (performance.now() < cutoff) try {
      // One release that hangs ends with the round; its record stays and the next round takes it.
      const released = await Promise.race([signalEnd(left), d.releaseKeys?.(left) ?? Promise.resolve([])]);
      for (const host of released ?? []) event(d, { kind: 'keys-released', host });
      if (released && !left.aborted) save(0);
    }
    catch (error) { event(d, { kind: 'keys-release-error', why: String(error).slice(0, 200) }); }
    // Its questions went out beside the notices and end by the cutoff.
    try { const write = await settling; if (!lockError) write?.(); }
    catch (error) { event(d, { kind: 'failed-launch-settle-error', why: String(error).slice(0, 200) }); }
  }
  if (lockError) return { outcome: 'fail', error: lockError, ...result };
  const retagged = trigger === 'lease' ? [] : syncSpotRowTags(d);
  if (retagged.length) event(d, { kind: 'retag', hosts: retagged });
  // A round that reached none of the machines knows nothing: it does not end as a quiet one (12-23: 4 of 9 rounds had, and all were «done»).
  if (workers.length && skipped.length === workers.length) return { outcome: 'blind', error: `no spot worker was asked in time (${JSON.stringify(tookMs)})`, ...result };
  return { outcome: wrote.length || gone.length ? 'notice' : 'quiet', ...result, ...(retagged.length ? { retagged } : {}) };
}

/** The guardian-spot-watch steps inside the graph runner's own process. As a second program each step loaded 3,186 modules again, and at HQ
 *  load 65 that took 15 to 31 s of the round's 40 (12-23). */
export const spotWatchStep = (step: 'watch' | 'watch-verify', policy?: SpotPolicy): InProcessHandler => async ctx => {
  const round = () => runSpotNode(step, liveDeps({ input: (ctx.graphInput ?? ctx.input) as NodeContext['input'], ...(policy ? { policy } : {}) }));
  let out = await round();
  // Nothing was measured: once more at once, with a clock of its own. A second blind round ends the run as failed.
  if (out.outcome === 'blind') out = { ...await round(), blindBefore: 1 };
  const { outcome, error, ...result } = out;
  return { ok: outcome !== 'error' && outcome !== 'blind', outcome: String(outcome), result, ...(error ? { error: String(error) } : {}) };
};

export function nodeWatchVerify(d: SpotDeps): Out {
  const fleet = loadFleet(d.root);
  const missing = fleet.workers.filter(w => w.state === 'draining' && !existsSync(join(goingAwayDir(d), `${w.host}.json`)) && parseTs(w.notice?.goneBy) && parseTs(w.notice?.goneBy)! > d.now).map(w => w.host);
  if (!missing.length) return { outcome: 'ok' };
  for (const w of fleet.workers.filter(x => missing.includes(x.host))) writeGoingAway(goingAwayDir(d), w.notice!);
  return { outcome: 'fail', rewrote: missing };
}

/** One atomic edit of the resource-facts policy file's `hosts` map (the guardian's spot rows only — callers check the note).
 *  The read-modify-write runs under the file's lock: per-host onboarding locks let two hosts publish at once. */
/** SPOT-WORK-KINDS-EXPAND: one guardian spot row's declared tags := tags (empty = the key removed) · a person's row is never touched ·
 *  no write when nothing changes (the watch calls it every tick). */
export function retagFactsRow(path: string, host: string, tags: readonly string[], stripGate = false, profile?: SpotProfile): boolean {
  const same = (r: Rec | undefined) => JSON.stringify(Array.isArray(r?.tags) ? r!.tags : []) === JSON.stringify([...tags])
    && (!profile || JSON.stringify(r?.spotProfile) === JSON.stringify(profile))
    && !(stripGate && Array.isArray(r?.roles) && r.roles.includes('gate'));
  const own = (r: Rec | undefined) => !!r && String(r.note ?? '').startsWith(GUARDIAN_SPOT_NOTE);
  const peek = (readJson<Rec>(path, {}).hosts ?? {}) as Record<string, Rec | undefined>;
  if (!own(peek[host]) || same(peek[host])) return false;
  let changed = false;
  editFactsPolicy(path, (hosts) => {
    const r = hosts[host] as Rec | undefined;
    if (!own(r) || same(r)) return;
    if (stripGate && Array.isArray(r!.roles)) r!.roles = r!.roles.filter(role => role !== 'gate');
    if (profile) r!.spotProfile = profile;
    if (tags.length) r!.tags = [...tags]; else delete r!.tags;
    changed = true;
  });
  return changed;
}
export function editFactsPolicy(path: string, edit: (hosts: Record<string, unknown>) => void): void {
  mkdirSync(dirname(path), { recursive: true });
  withFileLockSync(`${path}.lock`, () => {
    const doc = readJson<Rec>(path, {});
    const hosts = (doc.hosts && typeof doc.hosts === 'object' ? doc.hosts : {}) as Record<string, unknown>;
    edit(hosts); doc.hosts = hosts; writeJson(path, doc);
  }, { breakDeadHolder: true });
}

// ── live wiring ─────────────────────────────────────────────────────────────────────────────────────────────────────
const runAsync = (bin: string, args: string[], timeout: number, signal?: AbortSignal): Promise<ActResult> => new Promise(resolve => {
  if (signal?.aborted) { resolve({ status: null, stdout: '', stderr: 'cancelled before start' }); return; }
  let stopped = false, stdout = '', stderr = '';
  const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  let stopping: ReturnType<typeof terminateTree> | undefined;
  const stop = () => {
    stopped = true;
    stopping ??= terminateTree(child, { group: false, descendants: true, firstSignal: 'SIGKILL' });
  };
  const collect = (text: string, chunk: Buffer) => {
    const next = text + chunk.toString();
    if (next.length > SPAWN_SYNC_MAX_BUFFER) stop();
    return next.slice(-SPAWN_SYNC_MAX_BUFFER);
  };
  child.stdout.on('data', chunk => { stdout = collect(stdout, chunk); });
  child.stderr.on('data', chunk => { stderr = collect(stderr, chunk); });
  child.on('error', error => { stderr = error.message; });
  child.on('close', async status => {
    clearTimeout(timer); signal?.removeEventListener('abort', stop);
    await stopping;
    resolve({ status: stopped ? null : status, stdout,
      stderr: stopped ? `budget-kill: ${args[0]} stopped after deadline, cancellation or output limit` : stderr });
  });
  // why: the limit of one machine call
  const timer = setTimeout(stop, timeout); timer.unref();
  signal?.addEventListener('abort', stop, { once: true });
  if (signal?.aborted) stop();
});
/** policy — the policy this wiring runs under (default: the checked-in file); the step clocks come from it. */
interface NodeContext { input?: { vars?: { stateRoot?: string; seatState?: string } }; policy?: SpotPolicy }
const hqRepoDir = () => join(homedir(), ...DEFAULT_HQ_REPO_SEGMENTS);
export function liveDeps(ctx: NodeContext = {}): SpotDeps {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { seatStateRoot } = require('../seat/seat-identity.js') as typeof import('../seat/seat-identity.js');
  const seatState = ctx.input?.vars?.seatState ?? process.env.ELANOUS_SEAT_STATE ?? seatStateRoot();
  const root = resRoot(seatState);
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const stateRoot = ctx.input?.vars?.stateRoot ?? process.env.ELANOUS_STATE_DIR ?? (require('../instance/resolve.js') as typeof import('../instance/resolve.js')).effectiveInstanceRoot();
  const policy = ctx.policy ?? loadSpotPolicy(undefined, stateRoot);
  const run = (bin: string, args: string[], timeout: number): ActResult => {
    const r = spawnSync(bin, args, { encoding: 'utf8', timeout });
    return { status: r.status, stdout: String(r.stdout ?? ''), stderr: String(r.stderr ?? (r.error ? String(r.error) : '')) };
  };
  const handSnapshot = (require('../kit/hand-spawn/converge-tick.js') as typeof import('../kit/hand-spawn/converge-tick.js')).convergeSnapshotPath(stateRoot);
  const t = (step: string) => spotStepTimeoutMs(step, policy);
  return {
    machineScale: { stateRoot, world: () => resourceFacts({ ledgerPath: resourceLedgerPath(stateRoot), fresh: true, allowFallback: false }) },
    lifecycleIdle: async host => (await import('./machine-trigger.js')).retireIdle(host, stateRoot, seatState),
    removeTailnet: async host => {
      const { liveTailnet, removeTailnetHost } = await import('./tailnet.js');
      await removeTailnetHost(await liveTailnet(), host);
    },
    handSnapshot,
    conductorDir: join(stateRoot, 'loop-agents', 'fleet-conductor'),
    launchHosts: () => hostsFor('ta-launch', { facts: resourceFacts({ fresh: true }) }),
    readyClock: () => new Date(), now: new Date(), root, seatState, stateRoot, policy, worldLedgerPath: resourceLedgerPath(stateRoot), readiness: { ssh: liveSsh },
    hqRepo: hqRepoDir, keepWork: keepDoors(hqRepoDir),
    failureRoot: elanousStateRoot(),
    tryWork: liveRealWork({ ssh: liveSsh, hqRepo: hqRepoDir, repoDir: workerRepoDir(policy), timeoutMs: policy.onboard.workS * 1000,
      brain: () => { const relay = liveRelayPolicy().policy; return relay.enabled ? relay.order[0] ?? null : null; } }),
    gateMirror: () => resolveGateRemoteSettings(getUserConfig().gateRemote).mirror,   // throws → the catch-up step fails (no silent skip)
    hqSha: () => {
      // the installed eln of this HQ (~/.local/share/elanous/install.json commit) — the commit every spot worker catches up to
      try { const c = (JSON.parse(readFileSync(join(homedir(), '.local', 'share', 'elanous', 'install.json'), 'utf8')) as { commit?: unknown }).commit; return typeof c === 'string' ? c : null; } catch { return null; }
    },
    packMakers: () => {
      try {
        const own = resourceFacts().hosts.filter(h => !h.hq && !h.preemptible && h.paid);
        // Reserved ones come last, and only those that are test servers otherwise: the standby machines of HQ have no role and are left alone.
        return [...own.filter(h => h.health === 'healthy').map(h => h.host),
          ...own.filter(h => h.health === 'reserved' && h.preemptible === false && h.roles.includes('test')).map(h => `reserved:${h.host}`)];
      } catch { return []; }
    },
    packsSaid: () => { try { return readFileSync(join(dirOf({ root }), 'packs.log'), 'utf8'); } catch { return ''; } },
    packsDone: want => { try { return readFileSync(join(dirOf({ root }), 'packs.log'), 'utf8').trimEnd().endsWith(`all ${want}`); } catch { return false; } },
    makePacks: (hosts, a) => {
      const log = openSync(join(dirOf({ root }), 'packs.log'), 'w');
      const { wantSha, sourceDir } = a as { wantSha: string; sourceDir: string };
      try {
        spawn('bash', [resolve(HERE, '../../scripts/res/spot-pack.sh'), 'ensure', a.joinBucket, a.joinRegion, wantSha, sourceDir, String(a.source.urlS), String(a.source.keepDays), ...hosts],
          { detached: true, stdio: ['ignore', log, log] }).unref();
      } finally { closeSync(log); }
      // TESTS-BRING-THEIR-POSTGRES: the image for database tests goes into the same bucket, once for each digest. Without it a new server says «not measured here».
      const images = openSync(join(dirOf({ root }), 'test-database.log'), 'w');
      try {
        spawn('bash', [resolve(HERE, '../../scripts/res/spot-test-database.sh'), 'put', a.joinBucket, a.joinRegion], { detached: true, stdio: ['ignore', images, images] }).on('error', () => undefined).unref();
      } finally { closeSync(images); }
    },
    measureLoad: host => {
      const { measureHostLoad } = require('../kit/fleet-conductor/graph-nodes.js') as typeof import('../kit/fleet-conductor/graph-nodes.js');
      return measureHostLoad(host) && !!resourceFacts().hosts.find(f => f.host === host)?.loadAt;   // the ledger may have refused the write
    },
    startPrepare: () => spawnElanous(['loop', 'trigger', 'tick', '--only', 'guardian-spot-prepare'], { stateDir: stateRoot, detached: true, stdio: 'ignore' }).on('error', () => undefined).unref(),
    spot: (step, host, offer) => run(process.env.ELANOUS_SPOT_ACTUATOR || DEFAULT_SPOT_ACTUATOR, [step, host, JSON.stringify(offer ?? {})], t(step)),
    spotAsync: (step, host, offer, signal) => runAsync(process.env.ELANOUS_SPOT_ACTUATOR || DEFAULT_SPOT_ACTUATOR, [step, host, JSON.stringify(offer ?? {})], t(step), signal),
    resAsync: (step, host, tag) => runAsync(process.env.ELANOUS_RES_ACTUATOR || DEFAULT_RES_ACTUATOR, [step, host, tag], step === 'signal' ? policy.launchWhen.hostS * 1000 : t(step)),
    res: (step, host, tag) => run(process.env.ELANOUS_RES_ACTUATOR || DEFAULT_RES_ACTUATOR, [step, host, tag], step === 'signal' ? policy.launchWhen.hostS * 1000 : t(step)),
    leases: () => loadLeasesStrict(root),
    meshPeers: () => meshPeersFromWorld(policy.meshPeerRoles),
    hqDirect: () => {
      if (policy.gateway?.egress.hq_direct !== true) return '';
      return readHqAddress();
    },
    hqDirectSpots: () => String(policy.gateway?.egress.hq_direct_spots ?? 'none'),
    askOp: (key, detail) => {
      const op = require('../kit/op-phase/live.js') as typeof import('../kit/op-phase/live.js');
      op.raiseCard(stateRoot, key, 'OP', 'GUARDIAN', detail, new Date());
    },
    deskRows: () => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { capacityLedgerPath, readCapRows } = require('../kit/gate-desk/live.js') as typeof import('../kit/gate-desk/live.js');
      return readCapRows(capacityLedgerPath(stateRoot));
    },
    deskJobs: () => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { liveDeskStore } = require('../kit/gate-desk/live.js') as typeof import('../kit/gate-desk/live.js');
      return liveDeskStore(stateRoot).list();
    },
    deskWaits: () => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { deskRoot } = require('../kit/gate-desk/live.js') as typeof import('../kit/gate-desk/live.js');
      const last = readJson<{ at?: string; waiting?: { key: string; why: string }[] } | null>(join(deskRoot(stateRoot), 'last-dispatch.json'), null);
      const at = parseTs(last?.at);
      return !at || !last?.waiting || minutesBetween(new Date(), at) > policy.launchWhen.maxFactAgeMin ? null : new Map(last.waiting.map(x => [x.key, x.why]));
    },
    relayRoom: async () => {
      const relay = async (): Promise<{ slots: number; reason?: string }> => {
        const { liveRelayFree, liveRelayPinFacts } = await import('../llm/brain-relay/serve-facts.js');
        const { url, backend, why } = liveRelayPinFacts();
        if (!url || !backend) return { slots: 0, reason: why };
        // SPOT-AGY-RELAY: only the backends a spot's own key opens are room for a spot.
        const own = liveRelayPolicy().policy.spotKey?.backends;
        if (!own) return { slots: 0, reason: 'Spots have no brain key (hq_relay.spot_key is off)' };
        const { hqRelayToken } = await import('../llm/brain-relay/serve.js');
        const token = await hqRelayToken();
        if (!token) return { slots: 0, reason: 'Relay credentials unavailable' };
        const { BRAIN_RELAY_PATH } = await import('../llm/brain-relay/server.js');
        const res = await fetch(new URL(BRAIN_RELAY_PATH + '/status', url), { redirect: 'error',
          headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(policy.demand.relayStatusTimeoutMs) });
        if (!res.ok) return { slots: 0, reason: 'Relay status unavailable' };
        const status = await res.json() as { enabled: boolean; slots: ReturnType<import('../llm/brain-relay/admission.js').RelayAdmission['snapshot']> };
        return { slots: status.enabled ? liveRelayFree(status.slots.filter(s => own.includes(s.backend))) : 0 };
      };
      const { liveRelayHealth } = await import('../llm/brain-relay/serve-facts.js');
      const loadPerCpu = loadavg()[0]! / cpus().length;
      const health = { loadPerCpu: Math.round(loadPerCpu * 100) / 100, ...liveRelayHealth(Date.now() - policy.launchWhen.maxFactAgeMin * 60_000) };
      // New spots receive only brain-relay (issueHqKeys), never codex_mirror, so existing B-MISSION spots give 0 direct slots to new demand.
      return { ...relayRoomOf({ loadPerCpu, loadMax: policy.demand.relayHqLoadPerCpuMax,
        directSlots: 0, relay: await relay().catch(() => ({ slots: 0, reason: 'Relay status unavailable' })) }), health };
    },
    goalSeats: () => {
      const { bodyRoomMaxAgeMin, freeSeats } = require('../kit/fleet-conductor/body-room.js') as typeof import('../kit/fleet-conductor/body-room.js');
      return freeSeats(resourceFacts({ ledgerPath: resourceLedgerPath(stateRoot), fresh: true, allowFallback: false }).hosts, Date.now(), bodyRoomMaxAgeMin(stateRoot));
    },
    brainHosts: stage => liveLaneHosts(stage === 'impl' ? 'ta-launch' : 'review', Date.now(), policy.launchWhen.maxFactAgeMin, resourceLedgerPath(stateRoot)),
    stageSlots: () => {
      const snapshot = readJson<StageSlots>(join(stateRoot, 'loop-agents', 'guardian', 'stage-slots.json'), null);
      if (!snapshot?.at || !snapshot.stages) return null;
      const stagePolicy = withGuardianHeadroom(liveStageSlotsPolicy());
      const hosts = new Map(resourceFacts().hosts.map(h => [h.host, h]));
      for (const stage of ['land', 'test', 'impl'] as const) {
        const entry = snapshot.stages[stage];
        const lane = stagePolicy.stages[stage]?.remoteLane;
        if (!entry || !lane) continue;
        const laneHosts = liveLaneHosts(lane.routePurpose, Date.now(), stagePolicy.snapshotMaxAgeMin);
        if (laneHosts.some(h => !hosts.has(h.host))) { entry.localUnknown = true; continue; }
        if (stage === 'impl') {
          const fleetHosts = liveLaneHosts('ta-launch', Date.now(), stagePolicy.snapshotMaxAgeMin);
          if (fleetHosts.some(h => !hosts.has(h.host))) { entry.localUnknown = true; continue; }
          entry.fleetRoom = fleetHosts.filter(h => hosts.get(h.host)?.paid === false).reduce((sum, h) => sum + hostRoom(h, lane), 0);
        }
        entry.localRoom = laneHosts.filter(h => hosts.get(h.host)?.paid === false).reduce((sum, h) => sum + hostRoom(h, lane), 0);
      }
      return snapshot;
    },
    runRateUsd: (exclude, now = new Date()) => {
      // the on-demand VMs running now (vm-roster snapshot · every provider the roster probes) — a stale snapshot = unknown
      const snap = readJson<{ ts?: string; vms?: Array<{ host: string; guardianHost?: string; status: string; hourlyUsd: number | null }> } | null>(join(root, 'vm-roster', 'snapshot.json'), null);
      if (!snap?.ts || minutesBetween(now, new Date(snap.ts)) > policy.launchWhen.maxFactAgeMin) return null;
      // HOST-CLASS-FROM-LEDGER: the spot fleet's own workers (fleet.json) are not on-demand spend — never judged by the name
      const spots = new Set(readFleet(root).workers.map(w => w.host));
      return (snap.vms ?? []).filter(v => v.status === 'running' && !exclude?.has(vmHost(v)) && !spots.has(vmHost(v))).reduce((a, v) => a + (v.hourlyUsd ?? 0), 0);
    },
    gateMinutes: () => {
      const dir = pregateLaneDir('PREGATE-GREEN', seatState); const rows: Array<{ mtimeMs: number; minutes: unknown }> = [];
      try {
        const cut = Date.now() - policy.demand.gateTime.windowH * 3_600_000;
        for (const e of readdirSync(dir)) {
          const f = join(dir, e, 'SUMMARY.json');
          try { const st = statSync(f); if (st.mtimeMs < cut) continue; rows.push({ mtimeMs: st.mtimeMs, minutes: (JSON.parse(readFileSync(f, 'utf8')) as { minutes?: unknown }).minutes }); } catch { /* not a receipt */ }
        }
      } catch { return null; }
      return gateMinutes(rows, policy.demand.gateTime.windowH, new Date());
    },
    onDemandVms: () => readJson<{ vms?: OnDemandVm[] } | null>(join(root, 'vm-roster', 'snapshot.json'), null)?.vms ?? null,
    reservedHosts: () => { try { return resourceFacts().hosts.filter(x => x.health === 'reserved').map(x => x.host); } catch { return []; } },
    newWorkHold,
    hqHosts: () => { try { return resourceFacts().hosts.filter(x => x.hq).map(x => x.host); } catch { return []; } },
    reserveHost: (host, note) => editFactsPolicy(policyPath(), (hosts) => { const r = ((hosts[host] ??= {}) as Rec); r.health = 'reserved'; r.note = `${note} · 이전: ${String(r.note ?? '')}`.slice(0, 600); }),
    stopOnDemand: (host, reason) => run(process.env.ELANOUS_SPOT_ACTUATOR || DEFAULT_SPOT_ACTUATOR, ['od-stop', host, JSON.stringify({ reason, seatState })], 600_000).status === 0,
    waitP50: (stages) => {
      const s = readJson<{ stages?: Record<string, { kpi?: { waitP50?: number | null } }> } | null>(join(stateRoot, 'loop-agents', 'guardian', 'stage-slots.json'), null);
      const v = stages.map(k => s?.stages?.[k]?.kpi?.waitP50).filter((x): x is number => typeof x === 'number');
      return v.length ? Math.max(...v) : null;
    },
    receiptDirs: () => {
      const out: Array<{ name: string; mtimeMs: number }> = [];
      for (const k of ['PREGATE-GREEN', 'PREGATE-RED'] as const) {
        const dir = pregateLaneDir(k, seatState);
        try { for (const e of readdirSync(dir)) { try { out.push({ name: e, mtimeMs: statSync(join(dir, e)).mtimeMs }); } catch { /* raced */ } } } catch { /* none */ }
      }
      return out;
    },
    localLoad: () => {
      try {
        const v = resourceFacts().hosts.filter(h => !h.paid && !h.hq && h.health === 'healthy' && typeof h.load1 === 'number' && h.ncpu).map(h => (h.load1 as number) / (h.ncpu as number));
        return v.length ? Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 100) / 100 : null;
      } catch { return null; }
    },
    hqPaid: () => { try { const h = resourceFacts().hosts.find(x => x.hq); return h ? h.paid : null; } catch { return null; } },
    worldHosts: () => { try { return resourceFacts().hosts.map(h => h.host); } catch { return null; } },
    readinessReplace: () => { try { const g = liveReadinessGate(); return readinessReplaceOf(resourceFacts({ allowFallback: false }).hosts, g.done, g.contract ?? null, Date.now()); } catch { return null; } },
    placedBatches: completed => placedOn(stateRoot, completed),
    closedRuns: host => closedRunsOf(stateRoot, host, new Date(), policy.retireCheck.testLeftoverH),
    raiseCard: (c) => spawnElanousSync(['decisions', 'raise', '--title', c.title, '--category', c.category, '--s', c.s, '--c', c.c, '--pending-question', c.pendingQuestion,
      ...c.options.flatMap(o => ['--option', o]), '--recommend', c.recommend, '--why', c.why, '--no-xcheck', 'guardian card from policy (phase hq_local)', '--agent', 'GUARDIAN'],
    { executable: 'eln', encoding: 'utf8', timeout: 60_000 }).status === 0,
    post: (from, to, body) => spawnElanousSync(['msg', 'post', '--from', from, '--to', to, '--kind', 'info', '--body', body], { executable: 'eln', encoding: 'utf8', timeout: 60_000 }).status === 0,
    landed: (hours) => {
      // first-parent merges on origin/main of the HQ checkout (<seat-state>/../<providers.repo_subdir> · git, never the GitHub API)
      const r = spawnSync('git', ['-C', join(dirname(seatState), policy.providers.repoSubdir), 'log', '--first-parent', '--oneline', `--since=${hours} hours ago`, 'origin/main'], { encoding: 'utf8', timeout: 30_000 });
      return r.status === 0 ? r.stdout.split('\n').filter(Boolean).length : null;
    },
    jev: kitJevAsk(policy.decide.jevSite),
    incident: (() => {
      try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const k = require('../kit/incident/index.js') as typeof import('../kit/incident/index.js');
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const lv = require('../kit/incident/live.js') as typeof import('../kit/incident/live.js');
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { effectiveInstanceRoot } = require('../instance/resolve.js') as typeof import('../instance/resolve.js');
        const io = lv.liveIncidentIo(process.env.ELANOUS_STATE_DIR ?? effectiveInstanceRoot(), lv.msgStoreMail('GUARDIAN'));
        return io ? { raise: (input, now) => k.raise(io, input, now).outcome } : null;
      } catch { return null; }
    })(),
    meter: (row) => { const p = join(seatState, 'OP', 'cloud-meter.jsonl'); mkdirSync(dirname(p), { recursive: true }); appendFileSync(p, `${JSON.stringify(row)}\n`); },
    ratesTsv: () => { try { return readFileSync(join(seatState, 'OP', 'cloud-rates.tsv'), 'utf8'); } catch { return ''; } },
    rosterSampleMin: () => loadVmRosterPolicy().sampleMin,
    // SPOT-IMPLEMENT-ROLE: the static-key lease door (src/secret/static-lease.ts — tailnet identity ⊕ stdin only · value never printed).
    // Its allowlist here = this one host, which the callers (onboard · hand-lease · hand-proof) already found in the guardian's own fleet.
    lease: (host, ids) => issueHqKeys(root, host, ids),
    releaseKeys: async signal => (await import('../llm/brain-relay/spot-key.js')).releaseReturnedSpots(loadFleet(root), {}, signal),
    keyRefusal: host => hqKeyRefusal(root, host),
    keyFresh: async host => (await import('../secret/static-lease.js')).spotLeaseFresh('brain-relay', host),
    relay: liveRelayKit(root, stateRoot, policy),
    commitAt: sha => {
      const r = /^[0-9a-f]{40}$/.test(sha) ? gitAt(hqRepoDir(), { timeoutMs: 30_000 })(['show', '-s', '--format=%ct', sha]) : null; // not-policy: one local git read
      return r?.status === 0 && Number(r.stdout) > 0 ? Number(r.stdout) : null;
    },
    shippedBatch: (host, batchId) => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const fc = require('../kit/fleet-conductor/graph-nodes.js') as typeof import('../kit/fleet-conductor/graph-nodes.js');
      try { return fc.shippedOf(fc.readLedger({ dir: join(stateRoot, 'loop-agents', 'fleet-conductor') }), host, batchId); } catch { return []; }
    },
    readBatch: (host, batchId) => {
      if (!/^[A-Za-z0-9._-]+$/.test(host) || !/^[A-Za-z0-9._-]+$/.test(batchId)) return null;
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { loadFleetConductorPolicy } = require('../kit/fleet-conductor/graph-nodes.js') as typeof import('../kit/fleet-conductor/graph-nodes.js');
      const pl = loadFleetConductorPolicy().placement;
      const r = spawnSync(pl.sshArgv[0]!, [...pl.sshArgv.slice(1), host, `cat ${pl.remoteWork}/${batchId}/batch.out`], { encoding: 'utf8', timeout: pl.readTimeoutSec * 1000 });
      return r.status === 0 && String(r.stdout ?? '').trim() ? String(r.stdout) : null;
    },
    facts: {
      register: (host, row) => editFactsPolicy(policyPath(), (hosts) => { hosts[host] = row; }),
      // only the guardian's own rows (note «guardian-spot …») — a person's host row is never touched
      retire: (host) => editFactsPolicy(policyPath(), (hosts) => { if (String((hosts[host] as Rec | undefined)?.note ?? '').startsWith(GUARDIAN_SPOT_NOTE)) delete hosts[host]; }),
      retag: (host, tags, stripGate, profile) => retagFactsRow(policyPath(), host, tags, stripGate, profile),
    },
  };
}

/** One unreadable record of a captain keeps every idle spot, so after a while somebody is told which one it is. */
function tellUnread(stateRoot: string, record: string, minutes: number): void {
  if (minutes < loadSpotPolicy(undefined, stateRoot).retireCheck.unreadNoticeMin) return;
  const op = require('../kit/op-phase/live.js') as typeof import('../kit/op-phase/live.js');
  op.raiseCard(stateRoot, `captain-record:${record}`, 'OP', 'GUARDIAN', `[Guardian] No spot is returned as idle: the working record ${record} could not be read for ${minutes} min. Please find its captain and let it write the record again, or remove the record once that captain has ended.`, new Date());
}

/** What the conductor's own record says it has closed on a server. A run it calls lost may still work, so it is not among them. */
export function closedRunsOf(stateRoot: string, host: string, now: Date, afterH: number): string[] {
  const led = JSON.parse(readFileSync(join(stateRoot, 'loop-agents', 'fleet-conductor', 'ledger.json'), 'utf8')) as { batches?: Record<string, { state?: string; host?: string; finishedAt?: string; splitPending?: unknown }> };
  return Object.entries(led.batches ?? {}).flatMap(([id, b]) => b.host === host && (b.state === 'harvested' || b.state === 'refused') && !b.splitPending
    && +now - Date.parse(b.finishedAt ?? '') >= afterH * 3600_000 ? [{ id, at: b.finishedAt! }] : []).sort((a, b) => a.at < b.at ? -1 : 1).map(x => x.id);
}

/** Work that is running on each server: the conductor's placed batches and the bodies a captain placed itself. null = not known, and nobody is idle then. */
export function placedOn(stateRoot: string, completed?: Record<string, string>, unread = (record: string, minutes: number) => tellUnread(stateRoot, record, minutes)): Record<string, number> | null {
  // SPOT-ZOMBIE-BUSY: the conductor's own ledger (pipeline-check reads the same file) — a batch placed on a spot is work in flight
  const led = readJson<{ batches?: Record<string, { state?: string; host?: string; finishedAt?: string }> } | null>(join(stateRoot, 'loop-agents', 'fleet-conductor', 'ledger.json'), null);
  if (!led?.batches || typeof led.batches !== 'object' || Array.isArray(led.batches)) return null;
  const out: Record<string, number> = {};
  for (const b of Object.values(led.batches)) {
    if (!b.host) continue;
    if (b.state === 'placed') out[b.host] = (out[b.host] ?? 0) + 1;
    const end = parseTs(b.finishedAt);
    if (completed && end && end > (parseTs(completed[b.host]) ?? new Date(0))) completed[b.host] = end.toISOString();
  }
  // SPOT-IDLE-COUNTS-UNION: a captain (a union, a goal cell) places bodies itself, so its own files say where they work. One unread file = not known.
  const own = workingHosts(stateRoot);
  if (own.unreadable.length) { for (const name of own.unreadable) unread(name, unreadMinutes(stateRoot, name)); return null; }
  for (const [host, bodies] of Object.entries(own.hosts)) out[host] = (out[host] ?? 0) + bodies;
  return out;
}

/** SPOT-NO-SHARED-HQ-KEY: why this fleet row gets no HQ key · null = it may. A shared key opens every HQ relay door and cannot be revoked
 *  for one host alone. The lease door (src/secret/static-lease.ts) refuses too; this names the reason before any command runs. */
export function hqKeyRefusal(root: string, host: string): string | null {
  const market = loadFleet(root).workers.find(w => w.host === host && !w.endedAt)?.market;
  return market === 'on-demand' || market === 'spot' && liveRelayPolicy().policy.spotKey ? null : SPOT_NO_KEY;
}

const isSpot = (root: string, host: string) => loadFleet(root).workers.find(w => w.host === host && !w.endedAt)?.market === 'spot';
async function issueHqKeys(root: string, host: string, ids: readonly string[]): Promise<{ ok: boolean; detail: string }> {
  const { issueStaticLease } = await import('../secret/static-lease.js');
  const lines: string[] = [];
  // SPOT-AGY-RELAY: a spot gets its own relay key and never a copy of a vendor key.
  if (isSpot(root, host)) ids = ids.filter(id => id === 'brain-relay');
  for (const id of ids) {
    const r = await issueStaticLease({ id, to: host }, { policy: () => ({ allowedHosts: [host.toLowerCase()] }) });
    if (!r.ok) return { ok: false, detail: `${id}: ${r.reason} ${r.detail}` };
    lines.push(`${r.record.id}/${r.record.envName} ${r.action} until ${r.record.expiresAt} fp=${r.record.fingerprint8}`);
  }
  return { ok: true, detail: lines.join(' · ') };
}

/** SPOT-RELAY-KIT live port: the URL comes from the relay HQ is serving (world state, never a literal) · the token is the brain-relay lease
 *  (renewed by the fleet-conductor's mission_door.lease_argv; a rented host outside that allow-list gets its onboarding lease instead · a spot gets none, hqKeyRefusal) ·
 *  the spot's own `eln` writes the file and answers status — its exit code names the missing half (2 url · 3 token). */
/** The spot-side relay bootstrap writes only the advertised URL. It does not depend on the image's `eln` command being new enough
 * to have `brain relay set-url`; this is intentionally a tiny POSIX operation so a newly booted golden image can receive the URL
 * before the first relayed `think`. */
export function relayUrlWriteScript(url: string): string {
  if (!url) throw new Error('relay URL is required');
  const quoted = shellQuote(url);
  return `set -eu
state="${'${ELANOUS_STATE_DIR:-$HOME/.elanous}'}"
dir="$state/brain-relay"
mkdir -p "$dir"
tmp="$dir/.url.$$"
printf '%s\\n' ${quoted} > "$tmp"
mv -f "$tmp" "$dir/url"
test "$(cat "$dir/url")" = ${quoted}`;
}

export function liveRelayKit(root: string, stateRoot: string, policy: SpotPolicy): SpotRelayKit {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fc = require('../kit/fleet-conductor/graph-nodes.js') as typeof import('../kit/fleet-conductor/graph-nodes.js');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const facts = require('../llm/brain-relay/serve-facts.js') as typeof import('../llm/brain-relay/serve-facts.js');
  const SAFE = /^[A-Za-z0-9._-]+$/;
  const pathEnv = 'export PATH="$HOME/.local/share/elanous/bin:$HOME/.bun/bin:$PATH"';
  const ssh = async (host: string, script: string) => {
    const fp = fc.loadFleetConductorPolicy();
    const r = await runAsync(fp.placement.sshArgv[0]!, [...fp.placement.sshArgv.slice(1), host, `${pathEnv}\n${script}`], fp.placement.readTimeoutSec * 1000);
    // Bun prints the error after its source excerpt. Keep the end, not just the excerpt:
    // otherwise both a broken CLI and a lost SSH connection look like an unexplained no-answer.
    return { status: r.status, text: `${r.stderr}${r.stdout}`.trim().slice(-120) };
  };
  return {
    hqUrl: () => {
      let text: string | null = null;
      try { text = readFileSync(join(stateRoot, 'brain-relay', 'url'), 'utf8'); } catch { /* none serving */ }
      return facts.readRelayUrl(text, pid => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } });
    },
    writeUrl: async (host, url) => {
      if (!SAFE.test(host)) return { ok: false, detail: 'unsafe host' };
      const r = await ssh(host, relayUrlWriteScript(url));
      return { ok: r.status === 0, detail: r.text };
    },
    renew: async (host) => {
      if (!SAFE.test(host)) return { ok: false, detail: 'unsafe host' };
      const refused = hqKeyRefusal(root, host);
      if (refused) return { ok: false, detail: refused };
      const [bin, ...args] = fc.loadFleetConductorPolicy().missionDoor.leaseArgv;
      if ((await runAsync(bin!, args.map(a => (a === '{host}' ? host : a)), 60_000)).status === 0) return { ok: true, detail: 'renewed' };
      return issueHqKeys(root, host, policy.onboard.hand?.relayLeases ?? []);
    },
    status: async (host) => {
      if (!SAFE.test(host)) return { ok: false, detail: 'unsafe host' };
      const r = await ssh(host, 'eln brain relay status --json >/dev/null');
      return r.status === 0 ? { ok: true, detail: 'ok' } : { ok: false, ...(r.status === 2 ? { missing: 'url' as const } : r.status === 3 ? { missing: 'token' as const } : {}), detail: r.text };
    },
    notice: async (host) => {
      if (!SAFE.test(host)) return { ok: false, detail: 'unsafe host' };
      // A spot's key opens the brain only. HQ reads this spot's notice itself on every watch tick.
      if (isSpot(root, host)) return { ok: true, detail: 'read by the watch' };
      const r = await ssh(host, `timeout 20 bash ~/.elanous/spot/spot-notice-watch.sh ${host} test test`);
      return { ok: r.status === 0, detail: r.text || `exit ${r.status}` };
    },
  };
}

// Graph nodes run in separate processes. Watch the committed event stream only while admitting workers.
export function subscribeSpotBudget(stateRoot: string, policy: SpotPolicy, now?: number | Date | (() => number | Date)) {
  const dir = opsCacheDir(stateRoot);
  mkdirSync(dir, { recursive: true });
  const refresh = () => {
    try {
      invalidateOpsValues();
      const next = loadSpotPolicy(undefined, stateRoot, typeof now === 'function' ? now() : now);
      policy.budget = next.budget;
      policy.fleet.floorDailyCapUsd = next.fleet.floorDailyCapUsd;
      policy.spot = next.spot;
    } catch {
      policy.budget = { ...policy.budget, monthlyKrw: 0, stageDailyCapUsd: 0 };
      policy.fleet.floorDailyCapUsd = 0;
    }
  };
  const watcher = watch(dir, (_, file) => { if (!file || file === 'changes.jsonl' || file === 'cache.yaml') refresh(); });
  watcher.on('error', refresh);
  refresh();
  return () => watcher.close();
}

export async function runSpotNode(command: string, d: SpotDeps, path: string[] = []): Promise<Out> {
  switch (command) {
    case 'warm-keeper': {
      const policy = warmPolicy(d.stateRoot);
      const path = join(dirOf(d), 'warm.json');
      if ((d.warmEnabled ?? policy.enabled) !== true) {
        writeJson(path, { enabled: false });
        return { outcome: 'ok', enabled: false };
      }
      const input = readJson<WarmInput | null>(join(dirOf(d), 'warm-input.json'), null);
      if (!input) return { outcome: 'error', error: 'Missing GUARDIAN warm facts' };
      const work = { ...readSpotWork(d), at: d.now.toISOString() };
      return withFleetLock(d, () => {
        const state = reconcileWarm(policy, input, loadFleet(d.root).workers, d.root, +d.now,
          w => noWork(w, work, d.now), w => inJoinGrace(w, d.policy, d.now), readJson(path, undefined));
        writeJson(path, state);
        event(d, { kind: 'warm-pool', ...state, demandAt: input.at, requests: Object.values(input.demand).flatMap(d => d.requests),
          idleMinutes: input.idleMinutes, spotMinutes: input.spotMinutes });
        return { outcome: 'ok', ...state };
      });
    }
    case 'facts': return nodeFacts(d, true);
    case 'guard':
    case 'launch': {
      const stop = d.machineScale && subscribeSpotBudget(d.machineScale.stateRoot, d.policy, () => d.now);
      try { return command === 'guard' ? nodeGuard(d) : noteSpotRound(d, await nodeLaunch(d), true); }
      finally { stop?.(); }
    }
    case 'decide': return nodeDecide(d);
    case 'join': return nodeJoin(d);
    case 'onboard': return nodeOnboard(d);
    case 'prepare': return nodePrepare(d);
    case 'spot-end-orders': return processSpotEndOrders(d);
    case 'retire': return noteSpotRound(d, await nodeRetire(d), false);
    case 'report': await dropTailnetNames(d); return nodeReport(d, path);
    case 'status': return nodeStatus(d);
    case 'stepdown': return nodeStepdown(d);
    case 'watch': {
      const out = await nodeWatch(d);
      // Every minute, so the pack is under way before the first launch on a new version: at the end of a launch round it came after it.
      startSpotPacks(d);
      return out;
    }
    case 'watch-verify': return nodeWatchVerify(d);
    default: return { outcome: 'error', error: `unknown spot-workers node: ${command}` };
  }
}

/**
 * The live drill (대표 05:46 brief): ONE small spot worker from `drill_offer` → join → onboard (one real task PASS) → (the caller runs
 * fleet goals on it) → `drill-notice` writes a sim notice ON the worker → `watch` turns it into the world fact → GUARDIAN retirement.
 * Same node bodies as the graph; only the launch is forced (no pressure needed) and limited to the drill offer.
 */
export async function runDrill(step: string, d: SpotDeps, host?: string): Promise<Out> {
  if (host && ['drill-tasks', 'drill-notice'].includes(step) && loadFleet(d.root).workers.some(w => w.host === host && w.transport === 'gateway'))
    return { outcome: 'error', error: 'SSH drills unavailable for gateway workers' };
  switch (step) {
    case 'drill-launch': {
      await nodeFacts(d);   // month spend for the budget check
      // By id: one spot of any listed kind, to see whether an image or a machine kind works through. A fixed server is never bought here.
      // Several ids, with commas: the next one is asked for only when the cloud has none of the one before, so no machine was made.
      const ids = host?.split(','), picks = ids ? ids.map(id => [...d.policy.offers, ...d.policy.replaceOffers].find(o => o.id === id && o.market === 'spot')) : [d.policy.drillOffer];
      if (picks.some(p => !p)) return { outcome: 'error', error: `unknown offer ${host}` };
      // It takes 8 to 9 minutes and the join may wait 15: say each step as it goes, on the side of the answer.
      const started = Date.now(), say = (line: string) => { process.stderr.write(`${new Date().toISOString().slice(11, 19)} +${Math.round((Date.now() - started) / 1000)}s ${line}\n`); };
      let l: Out = { outcome: 'none' };
      for (const pick of picks) {
        say(`asking for ${pick!.id}`);
        l = await nodeLaunch(d, pick); say(`launch ${l.outcome} ${String(l.host ?? l.why ?? '')}`);
        if (!(l.tried as string[] | undefined)?.includes(`${pick!.id}:4`)) break;
      }
      if (l.outcome !== 'ok') return l;
      const j = await nodeJoin(d, String(l.host)); say(`join ${j.outcome} ${String(j.error ?? '')}`); if (j.outcome !== 'ok') return { ...j, launch: l };
      const o = await nodeOnboard(d, String(l.host)); say(`onboard ${o.outcome}`);
      if (loadFleet(d.root).workers.some(w => w.host === l.host && w.state === 'failed' && !w.endedAt)) await nodeRetire(d, String(l.host));
      return { ...o, launch: l, join: j };
    }
    case 'drill-tasks': {
      // the brief's «3 small goals» on the worker: each a real task (origin/main ⊕ bun install ⊕ focused tests) through the spot seam
      if (!host) return { outcome: 'error', error: 'host required' };
      const results = d.policy.drillTasks.map((tests, i) => {
        const t0 = Date.now(); const r = d.spot('task', host, taskArg(d.policy, tests));
        return { i: i + 1, tests, ok: r.status === 0, secs: Math.round((Date.now() - t0) / 1000), line: String(lastJson(r).task ?? tailOf(r)) };
      });
      event(d, { kind: 'drill-tasks', host, results });
      return { outcome: results.every(r => r.ok) ? 'ok' : 'fail', results };
    }
    case 'drill-notice': {
      if (!host) return { outcome: 'error', error: 'host required' };
      const s = d.spot('simulate', host, null);
      return { outcome: s.status === 0 ? 'ok' : 'fail', notice: s.stdout.trim().split('\n').at(-1), watch: await nodeWatch(d) };
    }
    case 'drill-retire': return { outcome: 'error', error: 'Manual retirement disabled. GUARDIAN owns machine lifecycle.' };
    default: return { outcome: 'error', error: `unknown drill step ${step}` };
  }
}

if (startedHere(import.meta)) void (async () => {
  try {
    const p = process.env.ELANOUS_GRAPH_CONTEXT;
    const ctx = p && existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) as NodeContext : {};
    const cmd = process.argv[2] ?? '';
    const d = { ...liveDeps(ctx), watchStartedMs: 0 };
    console.log(JSON.stringify(cmd.startsWith('drill-') ? await runDrill(cmd, d, process.argv[3])
      : cmd === 'hand-lease' || cmd === 'hand-proof' ? await nodeHand(d, cmd, process.argv[3] ?? '', process.argv[4])
      : await runSpotNode(cmd, d)));
    // The watch and the facts have written what they learned: a call that never returns must not keep its process, and its slot, open.
    if (cmd === 'watch' || cmd === 'facts') process.stdout.write('', () => process.exit());
  } catch (error) {
    console.log(JSON.stringify({ outcome: 'error', error: error instanceof Error ? error.message : String(error) }));
    process.exitCode = 1;
  }
})();
