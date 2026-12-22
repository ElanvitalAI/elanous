import { loadVmPolicy } from './vm-lease.js';
import { jointKpi, formatJointKpi, publishJointAlarms } from '../kit/fleet-spot-kpi/index.js';
import { appendSpotEvent, onboardProgress, withOnboardSlot } from './spot-onboard-observe.js';
import { loadVmLeases } from './vm-lease.js';
import { valueOffer, valueOrder, valueTable, lostWorkHours, type OfferValue } from './spot-value.js';
import { costOrder, type CostOrder } from '../kit/flow-council/cost-order.js';
/**
 * GUARDIAN-SPOT-WORKERS (0.4.5 P0 · 대표 12-04 05:46 «클라우드에서도 언제든지 종료될 수 있는 VM 싸게 파는 것처럼 느슨한 연합이 리질리언스를
 * 키울 수 있도록») — node bodies of two graphs over graphs/policies/guardian-spot-workers.yaml:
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
 *
 * 세 얼굴: 관측 = spot-workers/{fleet.json,facts.json,candidates.json,decision.json,events.jsonl,last.json} ⊕ going-away/*.json /
 *          판단 근거 = the policy ⊕ guards ⊕ Jev probabilities / 수복과 인계 = drain by fact · retire by owner mark · incident GUARDIAN (card OP).
 */
import { terminateTree } from '../shell-primitive/terminate-tree.js';
import { SPAWN_SYNC_MAX_BUFFER } from '../util/spawn-sync-output.js';
import { spawn, spawnSync } from 'node:child_process';
import { acquireLockAsync, withFileLockSync } from '../storage/file-lock.js';
import { spawnElanousSync } from '../instance/spawn-elanous';
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, watch, writeFileSync } from 'node:fs';
import { cpus, homedir, loadavg } from 'node:os';
import { spotOnboardBlock } from '../kit/onboard-done/index.js';
import { liveRoleCtx, liveSsh, liveWriteRows, originTipEpoch, sweepReadiness, type SshPort } from '../kit/host-readiness/live.js';
import { liveReadinessGate, loadReadinessPolicy, readinessReplaceOf } from '../kit/host-readiness/index.js';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { publishCapabilityDemand } from '../kit/stage-capacity/capability-demand.js';
import { reservedPregates } from '../resource-opt/pregate-reservations.js';
import { acceptSpotSignal, drainSpotJobs, spotDrain } from '../worker/spot-park.js';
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
import { childResultOf, fleetCheckoutScript, parseBatchOut, remoteHomePath, shellQuote } from '../kit/fleet-conductor/index.js';
import { pregateLaneDir } from '../kit/receipt/index.js';
import { DEFAULT_SEAT_STATE_SEGMENTS } from '../kit/resource-facts/defaults.js';
import { GUARDIAN_SPOT_NOTE, policyPath, resourceFacts } from '../kit/resource-facts/facts.js';
import { placeableGoals, proofRequestPath, waitingCells, repairDepth, type SpotProofRequest } from '../kit/fleet-conductor/spot-proof.js';
import { hostsFor, newWorkHold, PURPOSE_ROLE } from '../kit/resource-facts/route.js';
import { hostRoom } from '../kit/stage-slots/index.js';
import { liveLaneHosts, liveStageSlotsPolicy, withGuardianHeadroom } from '../kit/stage-slots/live.js';
import type { SpotProfile } from '../kit/resource-facts/types.js';
import { spotTailnetIdentity } from '../kit/resource-facts/spot-tailnet.js';
import { meshPeersFromWorld, parseWorkerMeshPolicy, WORKER_MESH_POLICY_PATH } from './worker-mesh.js';
import { reconcileWarm, reserveWarm, warmPolicy, type WarmInput, type WarmState } from './warm-pool-keeper.js';
import { loadOnboardLedger, onboardHostAsync, type OnboardDeps, type OnboardOutcome, type OnboardRegister } from './onboard-door.js';
import { kitJevAsk, monthSpendUsd, type JevAsk } from './vm-autoscale.js';
import { resolveGateRemoteSettings } from '../self-implement/gate-remote.js';
import { getUserConfig } from '../user-config/read.js';
import { kstDay, loadVmRosterPolicy, parseWorkSignal } from './vm-roster.js';
import { leaseReclaimHosts } from '../kit/host-liveness/observations.js';
import { readResourceLedgerShared, recordWorldEventsWith, resourceLedgerPath } from '../resource-ledger/resource-ledger.js';
import { foldWorld } from '../resource-ledger/world-registry.js';
import { writeHost } from '../resource-ledger/host-registry.js';
import { checkBeforeRetire } from './spot-retire-guard.js';
import type { WorldOnDemandReviewEvent } from '../resource-ledger/world-ledger-events.js';

export { meshPeersFromWorld } from './worker-mesh.js';

const HERE = dirname(fileURLToPath(import.meta.url));
export const spotPolicyPath = (repo = resolve(HERE, '..', '..')): string => join(repo, WORKER_MESH_POLICY_PATH);
const DEFAULT_SPOT_ACTUATOR = join(HERE, '..', '..', 'scripts', 'res', 'spot-actuator.sh');
const DEFAULT_RES_ACTUATOR = join(HERE, '..', '..', 'scripts', 'res', 'res-actuator.sh');

// ── policy ──────────────────────────────────────────────────────────────────────────────────────────────────────────
export interface SpotOffer {
  id: string; provider: 'aws' | 'gcp' | 'azure'; market: 'spot' | 'on-demand'; region: string; zone: string; type: string;
  imageFamily: string; subnet: string | null; maxHourlyUsd: number; memGb?: number;
}
export type SpotPhase = 'hq_on_cloud' | 'hq_local';
export interface DecisionCard { key: string; title: string; category: string; s: string; c: string; pendingQuestion: string; options: string[]; recommend: string; why: string }
export interface StepdownStep { step: number; onDemandWorkersMax: number; spotFloor: number; spotMax: number }
export interface StepdownPlan { approvedBy: string; steps: StepdownStep[]; kpi: { landedRatioMin: number; waitRiseMax: number; stages: string[]; flatH: number; localLoadPerCpuMax: number }; drain: { quietChecks: number; maxWaitMin: number } }
type Transport = 'tailnet' | 'gateway';
export interface SpotPolicy {
  gateway?: { transport: Transport; hosts: Record<string, Transport>; admin: string; isolated_group: string; egress: Rec; group: string; family: string; prefixes: Rec };
  retireCheck: { maxCheckpointMb: number; timeoutS: number; overloadNoticeMin: number };
  watch: { reclaimFailures: number; concurrency: number; deadlineS: number; writeReserveS: number };
  launchWhen: { autoscaleDir: string; requireOnDemandPoolExhausted: boolean; maxFactAgeMin: number };
  /** demand → how many spot workers (the guardian's stage-slots · stages in priority order · only stages that are on count) */
  demand: { relayStatusTimeoutMs: number; relayHqLoadPerCpuMax: number; waitPerSlotTarget: number; slotsPerWorker: number; drainTargetMin: number; gateTime: { windowH: number; fallbackMin: number }; stages: Array<{ stage: string; on: boolean; blocked: string[] }>; deskAskMaxAgeMin: number;
    /** SPOT-WANT-FROM-QUEUE-DEPTH: read the desk's queue-depth need (reason.needSlots) instead of its step-capped ask · absent = false */
    reservationLeadMin: number; reservationGraceMin: number; deskNeedFromQueue: boolean };
  /** the federation phase (대표 12-04 07:11): HQ on a paid cloud VM (the HQ-move special case) vs HQ back on a local host */
  phases: Record<SpotPhase, { minWorkers: number; spotFirst: boolean }>;
  /** 대표 decision cards raised once when the phase turns hq_local (stop the cloud HQ · delete replaced disks) */
  hqLocalCards: DecisionCard[];
  /** the approved step-down (대표 12-04 07:15): on-demand workers out, spot by demand, KPI-gated steps · null = no plan */
  stepdown: StepdownPlan | null;
  /** the 30-min status line to the coordinator (spot count · $/h vs on-demand · landed/h vs before) */
  report: { from: string; to: string; everyMin: number; landedBaselineH: number };
  fleet: { minWorkers: number; floorDailyCapUsd: number; maxWorkers: number; idleLoadPerCpuMax: number; idleMin: number; retireStepMax: number; quarantineRunningMin: number; maxLifeH: number; joinTimeoutMin: number; firstWork: { warnMin: number; ttlMin: number } | null; unusedTtlMin: number; zombieBusyLoadPerCpu: number; zombieRespectPlaced: boolean; idleWhenUnplaced: boolean; joinGraceMin: number };
  scaleUp: { stepMax: number; failureBackoffMin: number; providerStop: { failures: number; holdH: number } };
  massPreemption: { count: number; hostCount: number; windowMin: number; holdMin: number };
  spot: { maxPrice: number | 'on_demand'; spreadPools: number };
  price: { historyH: number; spikeRatio: number; onDemandFallback: boolean; zoneCooloffH: number };
  budget: { monthlyKrw: number; krwPerUsd: number; horizonH: number; burstFile: string | null; stageDailyCapUsd: number };
  offers: SpotOffer[];
  drillOffer: SpotOffer;
  /** same-shape spot for an on-demand host being replaced (대표 12-04 07:02) — launched by id, never by demand */
  replaceOffers: SpotOffer[];
  providers: { joinKeySecret: string; tailnetTag: string; sshKey: string; aptPackages: string[]; repoSubdir: string; joinBucket: string; joinRegion: string; aws: { node: { architectures: Record<'x64' | 'arm64', { version: string; url: string; sha256: string }>; target: string; apt: string[] }; keyName: string; securityGroup: string; user: string }; gcp: { project: string; impersonate: string; user: string; diskGb: number } };
  /** worker mesh = the world registry's healthy, non-HQ hosts holding any of these roles (no host literal in the policy) */
  meshPeerRoles: string[];
  /** SPOT-IMPLEMENT-ROLE: `hand` in registerRoles is written only after one real fleet capsule PASSed on a worker of the same image
   *  family (proof file) and the brain key is leased to the host (`eln secret lease` ids) — resource-onboard-verify-first */
  onboard: { concurrency: number; eventRows: number; stepTimeoutS: Record<string, number>; relayRetryMin: number; gateRamHeadroomGb?: number; smokeTests: string[]; taskBudgetS: TaskBudgetS; registerRoles: string[]; registerTags: string[]; billingTag: boolean; hand: { role: string; proofDir: string; secretLeases: string[]; relayLeases: string[] } | null; catchupSourceDir: string | null;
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
  if (provider === 'aws' && typeof o.subnet !== 'string') fail(`${w}.subnet is required for aws`);
  return { id: str(o, 'id', w), provider: provider as SpotOffer['provider'], market: market as SpotOffer['market'], region: str(o, 'region', w), zone: str(o, 'zone', w),
    memGb: o.mem_gb === undefined ? undefined : num(o, 'mem_gb', w, true), type: str(o, 'type', w), imageFamily: str(o, 'image_family', w), subnet: typeof o.subnet === 'string' ? o.subnet : null, maxHourlyUsd: num(o, 'max_hourly_usd', w, true) };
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
  return { maxPrice: bid === 'on_demand' ? bid : Math.min(1, ratio), spreadPools };
}

/** Strict loader — a missing or malformed field throws (the graph fails; it never launches on guessed numbers). */
export function parseSpotPolicy(text: string, path = spotPolicyPath(), opts: { stateRoot?: string } = {}): SpotPolicy {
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
  const lw = rec(d.launch_when, 'launch_when'); const fl = rec(d.fleet, 'fleet'); const idle = rec(fl.idle, 'fleet.idle');
  const su = rec(d.scale_up, 'scale_up'); const rc = rec(d.retire_check, 'retire_check');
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
  const mesh = parseWorkerMeshPolicy(d.mesh_peers);
  const watch = rec(d.watch, 'watch');
  const reclaimFailures = num(watch, 'reclaim_failures', 'watch', true);
  if (!Number.isSafeInteger(reclaimFailures) || reclaimFailures < 2) fail('watch.reclaim_failures must require multiple probes');
  const concurrency = num(watch, 'concurrency', 'watch', true);
  const deadlineS = num(watch, 'deadline_s', 'watch', true);
  const writeReserveS = num(watch, 'write_reserve_s', 'watch', true);
  if (!Number.isSafeInteger(concurrency)) fail('watch.concurrency must be a positive integer');
  if (writeReserveS >= deadlineS) fail('watch.write_reserve_s must be less than watch.deadline_s');
  return {
    gateway: gateway as SpotPolicy['gateway'],
    retireCheck: { maxCheckpointMb: num(rc, 'max_checkpoint_mb', 'retire_check', true), timeoutS: num(rc, 'timeout_s', 'retire_check', true), overloadNoticeMin: num(rc, 'overload_notice_min', 'retire_check', true) },
    watch: { reclaimFailures, concurrency, deadlineS, writeReserveS },
    launchWhen: { autoscaleDir: str(lw, 'autoscale_dir', 'launch_when'), requireOnDemandPoolExhausted: bool(lw, 'require_on_demand_pool_exhausted', 'launch_when'), maxFactAgeMin: num(lw, 'max_fact_age_min', 'launch_when', true) },
    fleet: { minWorkers: num(fl, 'min_workers', 'fleet'), floorDailyCapUsd: daily, maxWorkers, idleLoadPerCpuMax: num(idle, 'load_per_cpu_max', 'fleet.idle'),
      retireStepMax: Math.min(maxWorkers, Math.max(1, Math.floor(num(idle, 'retire_step_max', 'fleet.idle', true)))),
      idleMin: num(idle, 'idle_min', 'fleet.idle', true), quarantineRunningMin: num(fl, 'quarantine_running_min', 'fleet', true), maxLifeH: num(fl, 'max_life_h', 'fleet', true), joinTimeoutMin: num(fl, 'join_timeout_min', 'fleet', true),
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
    scaleUp: { stepMax: Math.min(maxWorkers, Math.max(1, Math.floor(num(su, 'step_max', 'scale_up', true)))), failureBackoffMin: num(su, 'failure_backoff_min', 'scale_up', true),
      providerStop: { failures: num(rec(su.provider_stop, 'scale_up.provider_stop'), 'failures', 'scale_up.provider_stop', true), holdH: num(rec(su.provider_stop, 'scale_up.provider_stop'), 'hold_h', 'scale_up.provider_stop', true) } },
    demand: { relayHqLoadPerCpuMax: num(dm, 'relay_hq_load_per_cpu_max', 'demand', true), relayStatusTimeoutMs: Math.max(1, Math.floor(num(dm, 'relay_status_timeout_ms', 'demand', true))),
      waitPerSlotTarget: num(dm, 'wait_per_slot_target', 'demand'), slotsPerWorker: Math.max(1, Math.floor(num(dm, 'slots_per_worker', 'demand', true))), drainTargetMin: num(dm, 'drain_target_min', 'demand', true),
      gateTime: { windowH: num(rec(dm.gate_time, 'demand.gate_time'), 'window_h', 'demand.gate_time', true), fallbackMin: num(rec(dm.gate_time, 'demand.gate_time'), 'fallback_min', 'demand.gate_time', true) }, stages,
      reservationLeadMin: Math.min(num(lw, 'max_fact_age_min', 'launch_when', true), num(dm, 'reservation_lead_min', 'demand', true)),
      reservationGraceMin: Math.min(num(lw, 'max_fact_age_min', 'launch_when', true), num(dm, 'reservation_grace_min', 'demand', true)),
      deskAskMaxAgeMin: num(dm, 'desk_ask_max_age_min', 'demand', true),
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
    price: { historyH: Math.min(2160, Math.max(1, num(pr, 'history_h', 'price', true))), spikeRatio: num(pr, 'spike_ratio', 'price', true), onDemandFallback: bool(pr, 'on_demand_fallback', 'price'), zoneCooloffH: num(pr, 'zone_cooloff_h', 'price', true) },
    budget: { monthlyKrw, krwPerUsd, horizonH: num(b, 'horizon_h', 'budget'), stageDailyCapUsd: stageDaily,
      burstFile: b.burst_file === undefined ? null : str(b, 'burst_file', 'budget') },
    offers, drillOffer: offerOf(d.drill_offer, 'drill_offer'),
    replaceOffers: (Array.isArray(d.replace_offers) ? d.replace_offers as unknown[] : []).map((o, i) => offerOf(o, `replace_offers[${i}]`)),
    providers: { joinKeySecret, tailnetTag, sshKey: str(pv, 'ssh_key', 'providers'), aptPackages: pv.apt_packages === undefined ? [] : strList(pv.apt_packages, 'providers.apt_packages'), repoSubdir: str(pv, 'repo_subdir', 'providers'), joinBucket: str(pv, 'join_bucket', 'providers'), joinRegion: str(pv, 'join_region', 'providers'), aws: { node, keyName: str(aws, 'key_name', 'providers.aws'), securityGroup: str(aws, 'security_group', 'providers.aws'), user: str(aws, 'user', 'providers.aws') },
      gcp: { project: str(gcp, 'project', 'providers.gcp'), impersonate: str(gcp, 'impersonate', 'providers.gcp'), user: str(gcp, 'user', 'providers.gcp'), diskGb: num(gcp, 'disk_gb', 'providers.gcp', true) } },
    meshPeerRoles: [...mesh.world_roles],
    onboard: { concurrency: Math.min(64, Math.max(1, Math.floor(num(ob, 'concurrency', 'onboard', true)))),
      eventRows: Math.min(100_000, Math.max(100, Math.floor(num(ob, 'event_rows', 'onboard', true)))),
      stepTimeoutS: Object.fromEntries(['detect', 'sanitize', 'catchup', 'auth'].map(step => [step,
        Math.min(1800, Math.max(1, num(rec(ob.step_timeout_s, 'onboard.step_timeout_s'), step, 'onboard.step_timeout_s', true)))])),
      relayRetryMin: Math.min(num(lw, 'max_fact_age_min', 'launch_when', true), Math.max(1, num(ob, 'relay_retry_min', 'onboard'))),
      gateRamHeadroomGb: num(ob, 'gate_ram_headroom_gb', 'onboard'), smokeTests: strList(ob.smoke_tests, 'onboard.smoke_tests'), taskBudgetS: taskBudgetOf(rec(ob.task_budget_s, 'onboard.task_budget_s')), registerRoles: strList(ob.register_roles, 'onboard.register_roles'),
      registerTags: ob.register_tags === undefined ? [] : strList(ob.register_tags, 'onboard.register_tags'),
      billingTag: ob.billing_tag === undefined ? false : bool(ob, 'billing_tag', 'onboard'),
      catchupSourceDir: ob.catchup_source_dir === undefined ? null : str(ob, 'catchup_source_dir', 'onboard'),
      gitIdentity: (() => {
        const g = ob.git_identity as { name?: unknown; email?: unknown } | undefined;
        if (g === undefined) return null;
        const ok = (v: unknown, re: RegExp): v is string => typeof v === 'string' && re.test(v);
        if (!ok(g.name, /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/u) || !ok(g.email, /^[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+$/u)) throw new Error('spot policy: onboard.git_identity needs a plain name and email');
        return { name: g.name, email: g.email };
      })(),
      hand: ob.hand === undefined ? null : ((h) => ({ role: str(h, 'role', 'onboard.hand'), proofDir: str(h, 'proof_dir', 'onboard.hand'), secretLeases: strList(h.secret_leases, 'onboard.hand.secret_leases'),
        relayLeases: h.relay_leases === undefined ? [] : strList(h.relay_leases, 'onboard.hand.relay_leases') }))(rec(ob.hand, 'onboard.hand')) },
    drillTasks: Array.isArray(d.drill_tasks) && d.drill_tasks.length ? (d.drill_tasks as unknown[]).map((t, i) => strList(t, `drill_tasks[${i}]`)) : fail('drill_tasks must be a non-empty list of test lists'),
    goingAway: { dir: str(ga, 'dir', 'going_away'), keepAfterGoneMin: num(ga, 'keep_after_gone_min', 'going_away'), goneGraceS: num(ga, 'gone_grace_s', 'going_away') },
    decide: { jevSite: str(de, 'jev_site', 'decide'), ruleFallback: bool(de, 'rule_fallback', 'decide') },
    incident: { owner: str(inc, 'owner', 'incident'), coordinator: str(inc, 'coordinator', 'incident'), severity: str(inc, 'severity', 'incident') },
  };
}
/** The worker checkout a golden image carries: `~/<HQ root segment (registry default)>/<providers.repo_subdir>`. */
export function workerRepoDir(pol: SpotPolicy): string { return `~/${DEFAULT_SEAT_STATE_SEGMENTS[0]}/${pol.providers.repoSubdir}`; }
export function loadSpotPolicy(path = spotPolicyPath(), stateRoot?: string): SpotPolicy {
  return parseSpotPolicy(readFileSync(path, 'utf8'), path, { stateRoot });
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
// 출처: spot-actuator.sh waits — launch ≤ 90 s API + 300 s running · join ≤ 5 min ssh + tailnet · terminate ≤ 60 s
const SPOT_STEP_TIMEOUT_MS: Readonly<Record<string, number>> = { quota: 120_000, price: 60_000, launch: 480_000, join: 900_000, notice: 20_000, cloud: 60_000, terminate: 450_000, simulate: 30_000, list: 60_000 };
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

export function offerArg(o: SpotOffer, pol: SpotPolicy, maxPriceUsd?: number): Record<string, unknown> {
  const azure = loadVmPolicy().providers.azure;
  const p = o.provider === 'aws' ? pol.providers.aws : o.provider === 'azure' && azure?.adapter === 'azure-cli' ? azure.admin : pol.providers.gcp;
  const golden = (require('../kit/remote-hand/cloud-vm-ready.js') as typeof import('../kit/remote-hand/cloud-vm-ready.js')).loadCloudVmHandReadyPolicy().goldenImagePackages;
  const relay = (require('../kit/compute-grant/policy.js') as typeof import('../kit/compute-grant/policy.js')).loadGrantPolicy().redeem.defaultRelay;
  return { ...o, ...(o.provider === 'azure' ? { azure } : {}), egress: pol.gateway?.egress, relay, ...(o.provider === 'aws' ? { keyName: pol.providers.aws.keyName, securityGroup: pol.providers.aws.securityGroup }
    : { project: pol.providers.gcp.project, impersonate: pol.providers.gcp.impersonate, diskGb: pol.providers.gcp.diskGb }),
    node: pol.providers.aws.node, user: p.user, sshKey: pol.providers.sshKey,
    // The firewall closes the package mirrors after boot, so the boot installs everything the worker setup would install later
    // (12-22: the first spot that joined failed its setup on `gh`).
    aptPackages: [...new Set([...pol.providers.aptPackages, ...pol.providers.aws.node.apt, ...golden])],
    joinKeySecret: pol.providers.joinKeySecret, tailnetTag: pol.providers.tailnetTag,
    joinBucket: pol.providers.joinBucket, joinRegion: pol.providers.joinRegion, repoDir: workerRepoDir(pol), ...(maxPriceUsd !== undefined ? { maxPriceUsd: String(maxPriceUsd) } : {}) };
}

// ── the fleet ledger ────────────────────────────────────────────────────────────────────────────────────────────────
export type SpotState = 'launching' | 'joining' | 'onboarding' | 'ready' | 'draining' | 'gone' | 'failed' | 'retired';
export const LIVE_SPOT: readonly SpotState[] = ['launching', 'joining', 'onboarding', 'ready', 'draining'];
export interface SpotWorker {
  deskRequestIds?: string[];
  transport?: Transport;
  lastHeartbeat?: number;
  tailnetDeletePending?: boolean;
  fixed?: boolean;
  stage?: string; burstDraining?: true; parkJobs?: string[]; supplyExpiresAt?: string;
  host: string; offerId: string; provider: SpotOffer['provider']; market: SpotOffer['market']; region: string; zone: string; type: string;
  instanceId: string | null; publicIp: string | null; tailnetIp: string | null; hourlyUsd: number;
  state: SpotState; launchedAt: string; stateAt: string; why?: string; failureAt?: string;
  /** The failure's own reason: `why` may be written over later. */
  failureWhy?: string; quota?: { pool: string; units: number };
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
  firstWorkAt?: string; firstWorkLateAt?: string;
  /** Expansion clock, independent of the load-based retirement clock. */
  lastBusyAt?: string;
  lastDeskObservationAt?: string;
  deskUnmeasured?: true;
  /** Consecutive running observations during one explicit off declaration. */
  quarantineRunning?: { offAt: string; since: string; seenAt: string };
  /** An initiated retirement owns cleanup, even if the cloud instance has disappeared. */
  quarantineRetiring?: true;
  /** the world-registry roles written at onboarding (SPOT-IMPLEMENT-ROLE: hand only after the image's capsule proof) ⊕ cpus seen */
  handHeld?: string | null;
  relayRetryAt?: string;
  roles?: string[]; ncpu?: number; ramGiB?: number;
}
export type ReclaimTimeSource = 'cloud' | 'notice' | 'seen';
export interface ResolvedReclaimTime { t: string; seenAt: string; source: ReclaimTimeSource }
export interface SpotPreemption { host: string; at?: string; t?: string; seenAt?: string; source: string; timeSource?: ReclaimTimeSource }
export interface SpotFleet { workers: SpotWorker[]; preemptions: SpotPreemption[]; lastLaunchAt: string | null; massHoldUntil?: string | null }
export const emptyFleet = (): SpotFleet => ({ workers: [], preemptions: [], lastLaunchAt: null, massHoldUntil: null });
// Older on-demand fallback rows have no fixed flag. Only confirmed spot workers are disposable.
const disposable = (w: SpotWorker): boolean => w.market === 'spot' && !w.fixed;
const supplyExpired = (w: SpotWorker, now: Date) => !!w.supplyExpiresAt && Date.parse(w.supplyExpiresAt) <= +now;
const supplyRetirable = (w: SpotWorker, now: Date) => !!w.supplyExpiresAt && (w.state === 'failed' || supplyExpired(w, now) && !!w.parkJobs);
const live = (w: SpotWorker): boolean => LIVE_SPOT.includes(w.state);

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
  refusalIds?: string[];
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
  /** Ready spots whose hand-work marks could not be read this tick · each is held as working */
  handUnread?: string[];
}
export interface SpotCandidate { action: 'launch' | 'retire'; host: string | null; allowed: boolean; deny?: string; why: string; quarantine?: true; ttl?: { instanceId: string; observedAt: string; cause: string } }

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
/** The HQ cannot hand work out. That stops a launch, and it says nothing about whether workers are needed: it never removes one. */
const HQ_OVERLOADED = 'HQ overloaded';
/** Free relay sessions at HQ. `direct` = a live spot was measured on its own login or lease, so implementation there needs no relay. */
export type RelayRoom = { slots: number; reason?: string; direct?: boolean; health?: Record<string, number | null> };
/** HQ's hard load line stops new relayed work only. Below it the relay's own free sessions decide. */
export function relayRoomOf(i: { loadPerCpu: number; loadMax: number; direct: boolean; relay: { slots: number; reason?: string } }): RelayRoom {
  return { ...(i.loadPerCpu >= i.loadMax ? { slots: 0, reason: HQ_OVERLOADED } : i.relay), direct: i.direct };
}
const overloadedDemand = (facts: SpotFacts | null) => facts?.demand?.plan?.find(r => r.reason === HQ_OVERLOADED && r.forecast > 0)?.forecast ?? 0;
interface ForecastRow { stage: string; forecast: number; servable: number; workers: number; reason?: string }
export interface SpotDemand { measuredStages?: string[]; waiting?: number; reservedWorkers?: number; snapshotUnreadable?: boolean; localRoomReported?: true; fleetWant?: number; plan?: ForecastRow[]; repairs?: number; repairWorkers?: number; extra: number; why: string; stageLocal?: true; hold?: true; tscDemand?: true; minMemGb?: number; desk?: DeskAsk }
type StandingAsk = { requestIds: string[]; slots: number; held: number; at: string };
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
export interface OnDemandVm { host: string; status: string; hourlyUsd: number | null; inMap: boolean; protect: boolean; provider: string }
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
function monthWorkers(fleet: SpotFleet, now: Date) {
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
const failureWhy = (w: SpotWorker): string => w.failureWhy ?? w.why ?? '';
/** A failure reason without what differs per machine: host names, addresses, ids. */
const failureKey = (w: SpotWorker): string => [w.host, w.offerId, w.instanceId, w.zone].reduce<string>((s, id) => id ? s.replaceAll(id, '') : s, failureWhy(w)).replace(/\/home\/\S+|\b(?:\d{1,3}\.){3}\d{1,3}\b|\b(?:i-)?[0-9a-f]{8,}\b/g, '').replace(/\s+/g, ' ').trim().slice(0, 160);
const STOCK_MISS = 'stock miss:';
const stockPool = (o: Pick<SpotOffer, 'provider' | 'market' | 'type' | 'zone'>) => `${o.provider}/${o.market}/${o.type}/${o.zone}`;
/**
 * What a failed launch closes, and why: `*` = a failure of our own (no first work: the next spot would wait the same way) ·
 * `<provider>` = a failed launch, join or onboarding there · a pool = that machine type was out of stock in that zone.
 * 12-22: GCP failed again and again for one reason, and each failure held AWS for 20 min too.
 */
export function failureHolds(fleet: Pick<SpotFleet, 'workers'>, pol: Pick<SpotPolicy, 'scaleUp'>, now: Date): Map<string, string> {
  const { failureBackoffMin: backoff, providerStop } = pol.scaleUp;
  const out = new Map<string, string>(), byProvider = new Map<string, SpotWorker[]>();
  const failedAt = (w: SpotWorker) => parseTs(w.failureAt ?? (w.state === 'failed' ? w.stateAt : undefined));
  const open = (at: Date | null, min: number) => !!at && minutesBetween(now, at) < min;
  for (const w of fleet.workers) {
    const at = failedAt(w);
    // Out of stock says nothing about whether a machine there works, so it neither adds to a run of failures nor ends one:
    // ending one would let a provider that always fails for one reason escape the stop whenever a stock miss falls in between.
    if (failureWhy(w).startsWith(STOCK_MISS)) { if (open(at, backoff)) out.set(stockPool(w), `out of stock (${backoff}분)`); continue; }
    if (at && failureWhy(w).startsWith(NO_FIRST_WORK)) { if (open(at, backoff)) out.set('*', `failed launch backoff (${backoff}분) · ${NO_FIRST_WORK}`); continue; }
    byProvider.set(w.provider, [...(byProvider.get(w.provider) ?? []), w]);
  }
  for (const [provider, rows] of byProvider) {
    // Newest first. A worker that reached ready, or another reason, ends the run.
    const ended = rows.filter(w => failedAt(w) || w.readyAt).sort((a, b) => Date.parse(b.launchedAt) - Date.parse(a.launchedAt));
    const last = ended[0], recent = rows.map(failedAt).filter(at => open(at, backoff)).length > 0;
    const other = ended.findIndex(w => !failedAt(w) || failureKey(w) !== failureKey(last!)), run = other < 0 ? ended.length : other;
    const at = last ? failedAt(last) : null, trying = rows.filter(w => ['launching', 'joining', 'onboarding'].includes(w.state));
    if (last && run >= providerStop.failures && open(at, providerStop.holdH * 60)) out.set(provider, `stopped: ${run} failures in a row for one reason · next try ${new Date(+at! + providerStop.holdH * 3_600_000).toISOString()} · ${failureKey(last)}`);
    else if (recent) out.set(provider, `failed launch backoff (${backoff}분)`);
    // After a failure the next machine is a trial: no second one there until it is ready, also within one tick.
    else if (at && trying.length) out.set(provider, 'one try at a time after a failure');
    // Nothing known about it yet: no more at once than the number of failures that would stop it.
    else if (!last && trying.length >= providerStop.failures) out.set(provider, `${trying.length} first tries running`);
  }
  return out;
}
const failureHold = (o: SpotOffer, holds: ReadonlyMap<string, string>) => holds.get('*') ?? holds.get(o.provider) ?? holds.get(stockPool(o));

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
  // Keep existing commitments (including a warming proof worker). Reassignment needs current capability.
  const canReuse = (w: SpotWorker, stage: string) => {
    if (stage === 'high-risk' || w.stage === 'high-risk' || stage.startsWith('warm/')) return false;
    const roles = w.roles ?? [];
    const hand = pol.onboard.hand;
    if (stage === 'impl') {
      const family = offerById(pol, w.offerId)?.imageFamily;
      return !!hand && roles.includes(hand.role) && !!family && facts.provenImages?.includes(family);
    }
    if (stage === 'review') return roles.includes(PURPOSE_ROLE.review) || (!!hand && roles.includes(hand.role));
    if (stage === 'test') return roles.includes(PURPOSE_ROLE['test-run']);
    return roles.includes(PURPOSE_ROLE.pregate);
  };
  const surplus = spare.filter(w => !claim(w));
  for (const [stage, need] of remaining) {
    for (let i = 0; i < need; i++) {
      const index = surplus.findIndex(w => canReuse(w, stage));
      if (index < 0) break;
      claim(surplus.splice(index, 1)[0]!, stage);
    }
  }
  // Unmatched idle workers cannot fill any remaining slot. Count them only until the gap closes.
  const incompatible = new Set([...remaining.values()].some(n => n > 0) ? surplus : []);
  return { reserved, occupied: occupied + incompatible.size, incompatible };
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

export function scaleUpInspection(fleet: SpotFleet, facts: SpotFacts, pol: SpotPolicy, now: Date,
  allocation = facts.demand?.plan && stageReservations(fleet, facts, pol, now)) {
  const observedAt = parseTs(facts.autoscale?.at);
  const autoscale = observedAt !== null && observedAt <= now && minutesBetween(now, observedAt) <= pol.launchWhen.maxFactAgeMin
    ? facts.autoscale : null;
  // a desk ask the lease pool left unfilled is observed sustained local pressure too (GUARDIAN-SCALE-DESK-SUSTAINED · deskAsk)
  const sustainedPressure = !!facts.demand?.fleetWant || !!facts.demand?.plan?.some(r => r.workers > 0) || (autoscale?.pressureOn === true && autoscale.sustained === true) || facts.demand?.desk?.sustained === true;
  // the desk need's baseline: ready spots as of the ask (a queue-depth need already counted their room) — later ones fill the need
  const askedAt = parseTs(facts.demand?.desk?.needAskedAt);
  const readyBase = fleet.workers.filter(w => disposable(w) && readyAtAsk(w, askedAt)).length;
  const count = fleet.workers.filter(w => live(w) && disposable(w)).length;
  const pressure = autoscale?.pressureOn && autoscale.sustained && !(pol.launchWhen.requireOnDemandPoolExhausted && autoscale.onDemandStartAllowed);
  // Queue-only snapshots can use global pressure. A local room report (including unknown) owns the shortfall.
  const pressureTarget = pressure && !facts.demand?.snapshotUnreadable && !facts.demand?.localRoomReported ? count + 1 : 0;
  const fleetTarget = Math.max(facts.demand?.fleetWant ?? 0, pressureTarget);
  const want = allocation && facts.demand ? Math.min(pol.fleet.maxWorkers,
    Math.max(pol.fleet.minWorkers, fleetTarget, facts.demand.extra + allocation.occupied))
    : spotTarget(count, facts, pol, pressureTarget, readyBase);
  const recentLaunches = fleet.workers.filter(w => {
    const at = parseTs(w.launchedAt);
    return at && at <= now && minutesBetween(now, at) < 60 && (w.instanceId || w.state === 'launching');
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
/** SPOT-FIRST-WORK (12-20~22: 46 of 168 spots waited over 30 min for their first work, or left without any). Minutes a ready spot has been
 *  watched without ever getting work, or null when it had some or the watch has a hole in it. Pure. */
export function firstWorkWait(w: SpotWorker, f: WorkSample, p: Pick<SpotPolicy, 'launchWhen'>, now: Date): number | null {
  const at = parseTs(f.at), ready = parseTs(w.stateAt), since = parseTs(w.zeroWorkSince);
  if (w.market !== 'spot' || w.state !== 'ready' || w.firstWorkAt || !at || !ready || !since || at < ready || at > now
    || minutesBetween(now, at) > p.launchWhen.maxFactAgeMin || w.lastDeskObservationAt !== f.at || !noWork(w, f, at)
    || since < ready || minutesBetween(since, ready) > p.launchWhen.maxFactAgeMin) return null;
  return minutesBetween(at, ready);
}
/** The first thing that keeps work away from this spot, named from the facts the guardian already reads. */
export function firstWorkGap(w: SpotWorker, f: Pick<SpotFacts, 'worldHosts' | 'deskQueued' | 'demand'>): string {
  const roles = w.roles ?? [];
  if (Array.isArray(f.worldHosts) && !f.worldHosts.includes(w.host)) return 'not in the world registry';
  if (!roles.length) return 'no role registered';
  if (w.handHeld) return `hand role held (${w.handHeld}) · roles ${roles.join(',')}`;
  const waiting = f.demand?.plan?.reduce((n, r) => n + Math.max(0, r.servable), 0) ?? 0;
  return waiting || f.deskQueued ? `work waits (demand ${waiting} · desk ${f.deskQueued ?? 0}) but none was placed here · roles ${roles.join(',')}` : 'no work is waiting';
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

/** Queued work is demand even before placement; expiry is not evidence that demand vanished. */
function retirementDemandHold(w: SpotWorker, facts: SpotFacts | null, pol: SpotPolicy, now: Date): string | undefined {
  if (!disposable(w) || (w.state !== 'ready' && !w.burstDraining)) return;
  // Demand that never reached this spot does not keep it.
  if (facts && expiredSpot(w, facts, pol, now) === NO_FIRST_WORK) return;
  const plan = facts?.demand?.plan;
  if (!plan) return w.stage ? 'Demand observation is unavailable' : undefined;
  const at = parseTs(facts!.at);
  if (!at || at > now || minutesBetween(now, at) > pol.launchWhen.maxFactAgeMin) return 'Demand observation is stale';
  const waiting = overloadedDemand(facts);
  if (waiting) return `HQ overloaded with ${waiting} waiting: neither launch nor retire`;
  const rows = w.stage ? plan.filter(r => r.stage === w.stage) : plan;
  if (rows.some(r => !Number.isFinite(r.servable) || r.servable < 0)) return 'Demand observation is invalid';
  const servable = rows.reduce((sum, r) => sum + r.servable, 0);
  if (servable > 0) return `Servable demand ${servable} (${w.stage ?? 'unassigned'})`;
}

/** Candidates and guards, with observation clocks persisted on the fleet ledger. */
export function guardSpot(fleet: SpotFleet, facts: SpotFacts, pol: SpotPolicy, now: Date, order?: CostOrder): SpotCandidate[] {
  observeExpansionWork(fleet, facts, pol, now);
  const out: SpotCandidate[] = [];
  const a0 = facts.autoscale;
  const count = fleet.workers.filter(w => live(w) && disposable(w)).length;
  const allocation = facts.demand?.plan && stageReservations(fleet, facts, pol, now);
  const inspection = scaleUpInspection(fleet, facts, pol, now, allocation);
  const target = inspection.want;
  if (allocation) for (const [worker, stage] of allocation.reserved) worker.stage = stage;
  let liveN = count;
  let idleLeft = pol.fleet.retireStepMax;
  // budget pace breach → shrink above the floor: the newest ready worker without a lease goes (the floor is the approved pilot,
  // held by its own daily cap — the lever under it is the on-demand VMs, which the report names)
  const assigned = (host: string) => (facts.placed?.[host] ?? 0) > 0 || (facts.desk?.[host] ?? 0) > 0;
  const pace = paceUsd(facts, fleet);
  if (pace !== null && pace > budgetUsd(pol) && count > pol.fleet.minWorkers) {
    const newest = fleet.workers.filter(w => disposable(w) && w.state === 'ready' && !inJoinGrace(w, pol, now) && noWork(w, facts, now) && !retirementDemandHold(w, facts, pol, now)).sort((x, y) => y.launchedAt.localeCompare(x.launchedAt))[0];
    if (newest) { out.push({ action: 'retire', host: newest.host, allowed: true, why: `budget pace $${pace.toFixed(0)} > $${budgetUsd(pol).toFixed(0)} (월 ${pol.budget.monthlyKrw}원) — shrink` }); liveN -= 1; }
  }
  // retire side first: a ledger row that must end
  for (const w of fleet.workers) {
    if (!disposable(w) && !supplyRetirable(w, now)) continue;
    if (w.state === 'failed' && !w.endedAt) out.push({ action: 'retire', host: w.host, allowed: true, why: 'failed launch or verification needs cleanup' });
    if (!live(w)) continue;
    const demandHold = retirementDemandHold(w, facts, pol, now);
    if (demandHold) {
      out.push({ action: 'retire', host: w.host, allowed: false, why: 'Demand protects spot supply', deny: demandHold });
      continue;
    }
    const age = minutesBetween(now, parseTs(w.launchedAt) ?? now);
    const lease = activeLease(facts.leases, w.host, now);
    if (w.state === 'draining') {
      const goneBy = parseTs(w.notice?.goneBy);
      if (w.parkJobs && !noWork(w, facts, now)) continue;
      if (w.burstDraining && (lease || assigned(w.host))) continue;
      if (w.burstDraining || (goneBy && goneBy <= now)) out.push({ action: 'retire', host: w.host, allowed: true, why: `drained (goneBy ${w.notice?.goneBy ?? 'now'})` });
      continue;
    }
    // SPOT-READINESS-REPLACE (대표 12-21 09:2x «스팟 VM 행동 교정»): a spot the readiness contract says to replace is out of every lane
    // already — it is returned now (never repaired in place · a fixed VM repairs instead) and the launch side refills the demand.
    const replace = w.transport === 'gateway' ? undefined : facts.readinessReplace?.[w.host];
    if (replace !== undefined && w.state === 'ready' && !lease) {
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
    if (inJoinGrace(w, pol, now)) continue;
    const idleFor = minutesBetween(now, parseTs(w.idleSince) ?? now);
    const cut = order?.drain.includes(w.host) && !lease && lpc != null && lpc < pol.fleet.idleLoadPerCpuMax;
    if ((cut ? liveN > pol.fleet.minWorkers : (idleFor >= pol.fleet.idleMin || facts.warm?.retire.includes(w.host)) && liveN > target) && !allocation?.reserved.has(w) && idleLeft > 0) { idleLeft--; liveN -= 1; out.push({ action: 'retire', host: w.host, allowed: true, why: `idle ${Math.round(idleFor)}/${pol.fleet.idleMin} min${unplaced && !(lpc !== null && lpc !== undefined && lpc < pol.fleet.idleLoadPerCpuMax) ? ' (no batch · no desk job)' : ''} · live ${count} · want ${target}` }); }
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
  const holds = failureHolds(fleet, pol, now);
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

/** Offers in policy order, judged: price (live spot price · cap · spike vs on-demand) ⊕ budget ⊕ mass hold. */
export function rankOffers(pol: SpotPolicy, input: { prices: Record<string, number | null>; onDemand: Record<string, number | null>; hold: string | null; spentUsd: number;
  /** per provider/region holds (massHoldScopes) — when given, a spot offer is held only by its own scope (and `hold` is not read) */
  heldScopes?: ReadonlyMap<string, string>;
  /** failureHolds: a provider or one offer that just failed */
  failed?: ReadonlyMap<string, string>;
  /** live spot workers per zone · zones preempted within price.zone_cooloff_h (12-04 live: both pilots in 2c went together) */
  spread?: { zones: Set<string>; types: Set<string>; pools: Set<string> };
  liveByZone?: Record<string, number>; preemptedZones?: ReadonlySet<string>;
  /** the cloud's spot placement score per offer id (1–10 · higher = more spare capacity) · absent = unknown (ranks after known) */
  values?: Record<string, OfferValue>; scores?: Record<string, number | null>; tscFloorGb?: number }):
  { usable: Array<{ offer: SpotOffer; hourlyUsd: number }>; skipped: Array<{ id: string; why: string }> } {
  const usable: Array<{ offer: SpotOffer; hourlyUsd: number }> = []; const skipped: Array<{ id: string; why: string }> = [];
  for (const o of pol.offers) {
    if (o.market === 'on-demand' && !pol.price.onDemandFallback) { skipped.push({ id: o.id, why: 'on-demand fallback off' }); continue; }
    const heldWhy = o.market !== 'spot' ? null : input.heldScopes ? offerHold(o, input.heldScopes) : input.hold;
    if (heldWhy) { skipped.push({ id: o.id, why: heldWhy }); continue; }
    const failedWhy = input.failed && failureHold(o, input.failed);
    if (failedWhy) { skipped.push({ id: o.id, why: failedWhy }); continue; }
    const od = input.onDemand[o.type] ?? null;
    // the price we may be charged: aws spot = the live price · gcp spot = no live API → the on-demand rate (upper bound) · on-demand = the table rate
    const price = o.market === 'spot' ? (input.prices[o.id] ?? (o.provider === 'gcp' ? od : null)) : od;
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
  usable.sort((a, b) => below(a.offer) - below(b.offer) || Number(a.offer.market === 'on-demand') - Number(b.offer.market === 'on-demand') || reuse(a.offer) - reuse(b.offer)
    || cool(a.offer) - cool(b.offer) || held(a.offer) - held(b.offer) || valueOrder(input.values?.[a.offer.id], input.values?.[b.offer.id]) || score(b.offer) - score(a.offer) || a.hourlyUsd - b.hourlyUsd);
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
  now: Date; root: string; seatState: string; policy: SpotPolicy;
  worldLedgerPath?: string;
  readiness?: { ssh: SshPort; policyFile?: string; tipEpoch?: number; role?: import('../kit/host-readiness/live.js').RoleCtx };
  /** scripts/res/spot-actuator.sh <step> <host> <offer-json> */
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
  onboardSafety?: Pick<OnboardDeps, 'sourceTree' | 'registryHealth'>;
  /** SPOT-CATCHUP-TO-HQ: the HQ's installed eln commit (install.json) · null = unknown (catch-up only checks that eln runs) */
  hqSha?(): string | null;
  /** SPOT-GATE-MIRROR: the remote pregate's mirror path (`gateRemote.mirror` · gate-remote) the catch-up prepares · null = skip */
  gateMirror?(): string | null;
  /** the world registry row of a spot host (resource-facts policy.json hosts.<host>) — pregate facts and the fleet pool read it */
  facts: { register(host: string, row: Record<string, unknown>): void; retire(host: string): void;
    /** SPOT-WORK-KINDS-EXPAND: set the declared tags of a guardian spot row (only rows noted «guardian-spot») · true = changed */
    retag?(host: string, tags: readonly string[], stripGate?: boolean, profile?: SpotProfile): boolean };
  replacementStage?: string;
  fixed?: boolean;
  machineScale?: import('./machine-scale.js').ScalePorts;
  lifecycleIdle?(host: string): Promise<void>;
  removeTailnet?(host: string): Promise<void>;
  /** new host name (sims pass a fixed one) */
  newHost?(offer: SpotOffer): string;
  /** the worker mesh whose public keys a new spot worker trusts (default: none) */
  meshPeers?(): string[];
  conductorDir?: string;
  launchHosts?(): string[];
  /** the guardian's stage-slots (demand) · null = none */
  handSnapshot?: string;
  stageSlots?(): StageSlots;
  relayRoom?(): Promise<RelayRoom>;
  /** SPOT-NO-SHARED-HQ-KEY: why this host gets no HQ key · null or absent = it may */
  keyRefusal?(host: string): string | null;
  /** SPOT-AGY-RELAY: take back every key leased to a spot that has been returned */
  releaseKeys?(): Promise<string[]>;
  /** SPOT-RELAY-KIT: the brain relay as one spot host sees it · absent = no relay readiness check (sims of other cells) */
  relay?: SpotRelayKit;
  /** GUARDIAN-SCALE-ON-DESK-REQUEST: the gate desk's capacity ledger rows ({stateRoot}/gate-desk/capacity.jsonl) · absent = no desk */
  deskRows?(): CapRow[];
  askOp?(key: string, detail: string): void;
  /** SPOT-IDLE-BY-DESK-JOBS (12-09): running gate-desk jobs per host — a spot running desk work is busy whatever its load sample says
   *  (pr-facts jobs are gh / network bound: load ≈ 0 while the desk queue holds 332 → «idle spot» denied every scale-up) · absent = load only */
  deskRunning?(): Record<string, number>;
  deskJobs?(): readonly (Pick<Job, 'status' | 'host' | 'runner' | 'endedAt' | 'updatedAt'> & Partial<Pick<Job, 'kind' | 'params' | 'key' | 'result'>>)[];
  /** $/h of the on-demand VMs running now · null = unknown */
  runRateUsd?(): number | null;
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
function readJson<T>(p: string, fb: T): T { if (!existsSync(p)) return fb; try { return JSON.parse(readFileSync(p, 'utf8')) as T; } catch { return fb; } }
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
function withFleetLock<T>(d: Pick<SpotDeps, 'root'>, fn: () => T): T {
  mkdirSync(dirOf(d), { recursive: true });
  const lock = join(dirOf(d), 'fleet.lock');
  const deadline = performance.now() + 20_000;
  for (let attempted = false; ; attempted = true) {
    if (attempted && performance.now() >= deadline) throw new Error('spot fleet ledger lock held > 20 s');
    try { closeSync(openSync(lock, 'wx')); break; }
    catch {
      if (performance.now() >= deadline) throw new Error('spot fleet ledger lock held > 20 s');
      try { if (Date.now() - statSync(lock).mtimeMs > 30_000) { rmSync(lock, { force: true }); continue; } } catch { continue; }
      sleepMs(50);
    }
  }
  try { return fn(); } finally { rmSync(lock, { force: true }); }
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
    if (i >= 0) disk.workers[i] = w; else disk.workers.push(w);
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
const offerById = (pol: SpotPolicy, id: string): SpotOffer | undefined => [...pol.offers, pol.drillOffer, ...pol.replaceOffers].find(o => o.id === id);
const setState = (w: SpotWorker, s: SpotState, now: Date, why?: string): void => {
  if (w.state === 'ready' && s !== 'ready') {
    w.readyAt ??= w.stateAt;
    w.leftReadyAt = now.toISOString();
  } else if (s === 'ready' && w.state !== 'ready') {
    w.readyAt = now.toISOString();
    delete w.leftReadyAt;
  }
  w.state = s; w.stateAt = now.toISOString();
  if (why) w.why = why.slice(0, 300);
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

function reviewOnDemand(d: SpotDeps, fleet: SpotFleet): number {
  if (!d.worldLedgerPath) return 0;
  const day = kstDay(d.now);
  const at = d.now.toISOString();
  const burstWorkers = new Set(fleet.workers.filter(live).map(w => w.host));
  // Older fixed VM rows lack an explicit schedule. The fresh roster identifies running
  // fixed machines by host table membership, including those temporarily under a manual-start lease.
  const roster = readJson<{ ts: string; vms: OnDemandVm[] } | null>(join(d.root, 'vm-roster', 'snapshot.json'), null);
  const observedAt = parseTs(roster?.ts);
  const age = observedAt ? minutesBetween(d.now, observedAt) : Infinity;
  const fixed = new Set(age >= 0 && age <= d.policy.launchWhen.maxFactAgeMin
    ? (roster?.vms ?? []).filter(v => v.status === 'running' && v.inMap && !v.protect).map(v => v.host) : []);

  return recordWorldEventsWith(d.worldLedgerPath, events => {
    const reviewed = new Set(events.flatMap(e => e.event === 'world-on-demand-review' && e.day === day ? [e.host] : []));
    const hosts = new Map<string, { meta: Rec; fixedVm: boolean; excluded: boolean }>();
    for (const actor of foldWorld(events, d.now).actors) {
      if (actor.kind !== 'host' && actor.kind !== 'vm') continue;
      const host = actor.host ?? actor.id.replace(/^(host|vm):/u, '');
      // The fixed VM declaration and its host observation may share a host key.
      const fields = { ...actor.meta, ...(actor.wake === 'always' && actor.meta.alwaysOn === undefined ? { alwaysOn: true } : {}) };
      const excluded = actor.declaredState === 'off' || ['retired', 'removed'].includes(String(actor.meta.registryState))
        || actor.meta.kind === 'service' || actor.meta.preemptible === true || actor.meta.market === 'spot';
      const prior = hosts.get(host);
      hosts.set(host, {
        meta: { ...prior?.meta, ...fields },
        fixedVm: prior?.fixedVm === true || actor.kind === 'vm' || actor.meta.paid === true || fixed.has(host),
        excluded: prior?.excluded === true || excluded,
      });
    }

    const reviews: WorldOnDemandReviewEvent[] = [];
    for (const [host, { meta, fixedVm, excluded }] of hosts) {
      if (!host || !fixedVm || excluded || burstWorkers.has(host) || reviewed.has(host)) continue;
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
    return reviews;
  }).length;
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
    const counted = fleetCount ? placeableGoals(d.conductorDir!, d.now, pol.launchWhen.maxFactAgeMin) : null;
    const repairs = counted?.repairs ?? base?.repairs ?? 0;
    const waiting = counted ? counted.waiting : stage === 'impl' && !st?.localUnknown && local !== undefined && Number.isFinite(local) && local >= 0
      ? Math.max(0, (base?.waiting ?? 0) - local) : 0;
    const handSlots = stage === 'impl' && !fleetCount ? Math.max(forecast, hands) : 0;
    forecast = stage === 'impl' ? handSlots + Math.max(askSlots, waiting + repairs) : Math.max(forecast, askSlots);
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
    let reason: string | undefined;
    if (brain) {
      if (!room) {
        try { room = await d.relayRoom?.(); } catch { /* unavailable */ }
      }
      room ??= { slots: 0, reason: 'Relay unavailable' };
      // A spot that runs on its own login or lease does not think through HQ: relay room does not bound it.
      const direct = stage === 'impl' && room.direct === true;
      const available = Number.isSafeInteger(room.slots) ? Math.max(0, room.slots) : 0;
      const reviewerRoom = st?.room ?? available;
      const upstream = stage === 'review' ? Math.min(available, Number.isSafeInteger(reviewerRoom) ? Math.max(0, reviewerRoom) : 0) : available;
      servable = direct ? forecast : Math.min(forecast, upstream);
      if (servable < forecast) reason = room.reason ?? (upstream < available ? 'Reviewer capacity' : 'Relay capacity');
      room = { ...room, slots: available };
    }
    let workers = Math.ceil(servable / width);
    if (stage === 'impl' && repairs) {
      // Keep the single proof worker limit for repair-only demand.
      const fleetLimit = (base?.repairWorkers ?? 0) * width;
      workers = Math.min(workers, Math.ceil((handSlots + waiting + fleetLimit) / width));
    }
    if (brain && room && !(stage === 'impl' && room.direct)) room.slots -= Math.min(servable, workers * width);
    plan.push({ stage, forecast, servable, workers, reason, ...(stage === 'impl' && room?.health ? { relay: room.health } : {}) });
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
  let deskQueued: number | undefined;
  let jobs: ReturnType<NonNullable<SpotDeps['deskJobs']>> = [];
  const booked = new Set<string>();
  try {
    if (d.deskJobs) {
      jobs = d.deskJobs();
      const running: Record<string, number> = {};
      deskQueued = 0;
      for (const job of jobs) {
        if (job.status === 'queued') deskQueued++;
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
  return { failedJoinAt, batchCompletedAt, leases: d.leases(), desk: deskRead, deskCompletedAt, deskQueued, booked, jobs,
    placed: (() => { try { return placedWork(d, batchCompletedAt); } catch { return null; } })() };
}

export async function nodeFacts(d: SpotDeps, scale = false): Promise<Out> {
  const fleet = loadFleet(d.root);
  const onDemandReviews = reviewOnDemand(d, fleet);
  const cand = readJson<{ ts?: string; candidates?: Array<{ action: string; allowed: boolean }>; pressure?: { on: boolean; sustained: boolean; why: string } } | null>(
    join(d.root, d.policy.launchWhen.autoscaleDir, 'candidates.json'), null);
  const autoscale = cand?.ts && cand.pressure ? { at: cand.ts, pressureOn: cand.pressure.on, sustained: cand.pressure.sustained, why: cand.pressure.why,
    onDemandStartAllowed: (cand.candidates ?? []).some(c => c.action === 'start' && c.allowed) } : null;
  const samples = existsSync(join(d.root, 'vm-roster', 'samples.jsonl')) ? readFileSync(join(d.root, 'vm-roster', 'samples.jsonl'), 'utf8') : '';
  const load: Record<string, number | null> = {}, byHand: Record<string, number | null> = {};
  let rosterPol: ReturnType<typeof loadVmRosterPolicy> | null = null;
  await Promise.all(fleet.workers.filter(w => w.state === 'ready').map(async w => {
    if (w.transport === 'gateway') {
      const r = await actuateSpot(d, 'heartbeat', w.host, transportArgs(d.policy, w));
      const status = lastJson(r);
      load[w.host] = r.status === 0 && status.ready === true && typeof status.load === 'number' ? status.load : null;
      return;
    }
    const r = d.resAsync ? await d.resAsync('signal', w.host, 'spot-workers') : d.res('signal', w.host, 'spot-workers');
    const lines = r.stdout.split('\n'); const l1 = Number(lines[0]?.split(/\s+/)[0]); const n = Number(lines[1]);
    load[w.host] = r.status === 0 && Number.isFinite(l1) && n > 0 ? l1 / n : null;
    const marks = r.status === 0 ? /^hand-work (\d+)$/m.exec(r.stdout)?.[1] : undefined;
    byHand[w.host] = marks === undefined ? null : Number(marks);
    try { rosterPol ??= loadVmRosterPolicy(); const s = parseWorkSignal(r.stdout, rosterPol); if (s?.busy && load[w.host] !== null) load[w.host] = Math.max(load[w.host]!, 1); } catch { /* load only */ }
  }));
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
  const facts: SpotFacts = { at: d.now.toISOString(), autoscale, monthSpendUsd: monthSpendUsd(samples, d.rosterSampleMin(), d.now, new Set(monthWorkers(fleet, d.now).map(w => w.host))), load, ...work, ...(handUnread.length ? { handUnread } : {}),
    demand: withDeskAsk(withCapacityAsk(demandExtra(slots, d.policy, gateMin), capacity), deskAsk(rows, d.now, d.policy)), runRateUsd: d.runRateUsd ? d.runRateUsd() : null, hoursLeft: paceHours(d.now, readBurstUntil(d.root, d.policy)), spotMonthUsd: spotMonthUsd(fleet, d.now),
    phase: (() => { const h = d.hqPaid?.(); return h === undefined || h === null ? null : h ? 'hq_on_cloud' : 'hq_local'; })(),
    step: (() => { const l = readJson<StepdownLedger | null>(join(dirOf(d), 'stepdown.json'), null); return l && d.policy.stepdown ? d.policy.stepdown.steps.find(s => s.step === l.step) ?? null : null; })(),
    worldHosts: (() => { try { return d.worldHosts?.() ?? null; } catch { return null; } })(),
    readinessReplace: (() => { try { return d.readinessReplace?.() ?? null; } catch { return null; } })(),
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
  await renewSpotKeys(d);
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
    const demand = await forecastStages(d, slots, rows, facts.demand ?? null, fleet, gateMin, capacity, reservedSlots, hands, facts.capabilityDemand.blocked);
    const families = new Set(fleet.workers.filter(w => w.state === 'ready')
      .map(w => offerById(d.policy, w.offerId)?.imageFamily).filter((f): f is string => !!f));
    facts.provenImages = [...families].filter(f => readHandProof(d, f)?.imageFamily === f);
    facts.demand = demand;
    for (const row of demand.plan) event(d, { kind: 'spot-forecast', ...row, ...(row.stage === 'impl' ? { hands } : {}) });
  }
  const warm = readJson<WarmState | null>(join(dirOf(d), 'warm.json'), null);
  if (warm?.expires && (d.warmEnabled ?? warmPolicy(d.stateRoot).enabled) === true) reserveWarm(facts, warm, +d.now);
  if (rows.length && scale) {
    const { activeRefusals } = await import('../kit/gate-desk/live.js');
    const latest = new Map(rows.flatMap(r => r.type === 'request' && r.kind === 'scale-up' ? [[r.lane, r.id] as const] : []));
    const streaks = activeRefusals(rows, +d.now);
    facts.refusalIds = streaks.map(s => s.requestId);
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
  return fleet.workers.filter(w => {
    if (!live(w) || !disposable(w)) return false;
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
  let cap: number | undefined;
  try {
    const agent = parseYaml(readFileSync(resolve(HERE, '../../graphs/loop-agents/gate-desk/agent.yaml'), 'utf8'));
    cap = agent.phase.knobs.scale_slots_max.ACCEL;
  } catch { /* unreadable approval fails closed */ }
  if (!budget || typeof cap !== 'number' || !Number.isSafeInteger(cap) || cap < 0 || !Number.isSafeInteger(ask.held) || ask.held < 0)
    return { policy, deny: 'standing policy unknown' };
  const per = policy.demand.slotsPerWorker;
  // Fixed servers are not spots: seven of them used up this ceiling and no spot was launched for 50 minutes (12-22).
  const base = fleet.workers.filter(w => disposable(w) && w.state === 'ready' && Date.parse(w.stateAt) <= Date.parse(ask.at)).length;
  // SPOT-STANDING-CLAMP (12-21 18:1x KST: desk need 27 + 3 ready = 36 > 27 denied every launch for 1.5 h · 217 userns jobs ran 0):
  // an ask over the ceiling is trimmed to the workers the ceiling still holds — deny only when not one more worker fits.
  const wanted = base + Math.ceil(ask.slots / per);
  const target = Math.min(wanted, Math.floor((cap - ask.held) / per));
  if (target <= base) return { policy, deny: `ACCEL scale_slots_max: ${ask.held + wanted * per} > ${cap}` };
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

// Reserve running bodies first. A missing stage signal or an unread work ledger cannot authorize scale-in.
function parkSurplus(d: SpotDeps, fleet: SpotFleet, facts: SpotFacts, policy: SpotPolicy) {
  const at = parseTs(facts.at);
  if (!d.stateRoot || !d.deskJobs || !facts.placed || !facts.desk ||
      !at || at > d.now || minutesBetween(d.now, at) > policy.launchWhen.maxFactAgeMin) return;
  const allocation = stageReservations(fleet, facts, policy, d.now);
  const { fleetTarget } = scaleUpInspection(fleet, facts, policy, d.now, allocation);
  const pool = fleet.workers.filter(w => (disposable(w) || supplyExpired(w, d.now)) && live(w) && w.state !== 'draining');
  let excess = overloadedDemand(facts) ? 0 : pool.length - Math.max(policy.fleet.minWorkers, fleetTarget, (facts.demand?.extra ?? 0));
  for (const w of pool) {
    const expired = supplyExpired(w, d.now);
    if (!expired && excess <= 0) continue;
    if (w.state !== 'ready' || !expired && (allocation.reserved.has(w) || facts.warm?.held[w.host] ||
        !w.stage || !facts.demand?.measuredStages?.includes(w.stage))) continue;
    if (!expired && inJoinGrace(w, policy, d.now) && noWork(w, facts, d.now)) continue;
    // Fence placement before taking the final inventory. finish() publishes to HQ under the attempt lock.
    acceptSpotSignal(d.stateRoot, w.host, 'park', d.now.toISOString(), +d.now,
      () => unregisterBurstHost(d.root, w.host), () => {});
    w.parkJobs = d.deskJobs().flatMap(j => j.status === 'running' && j.host === w.host && j.key ? [j.key] : []);
    w.burstDraining = true;
    setState(w, 'draining', d.now, expired ? 'Supply lease expired' : 'Stage demand fell');
    event(d, { kind: 'stage-park', host: w.host, stage: w.stage, jobs: w.parkJobs });
    excess--;
  }
}

/** Overload keeps every spot, so a long one costs money while nothing is placed: say so once per episode. */
function noticeLongOverload(d: SpotDeps, facts: SpotFacts): void {
  const path = join(dirOf(d), 'overload.json'), waiting = overloadedDemand(facts);
  const was = readJson<{ since?: string; noticed?: boolean } | null>(path, null), since = parseTs(was?.since ?? undefined);
  if (!waiting) { if (since) writeJson(path, {}); return; }
  const min = since ? minutesBetween(d.now, since) : 0, due = !was?.noticed && min >= d.policy.retireCheck.overloadNoticeMin;
  if (due) d.askOp?.(`spot-overload:${was!.since}`, `[Guardian] HQ has been overloaded for ${Math.round(min)} min with ${waiting} goals waiting. Spots are kept, and none is launched for them.`);
  writeJson(path, { since: (since ?? d.now).toISOString(), noticed: !!was?.noticed || due });
}

export function nodeGuard(d: SpotDeps): Out {
  const facts = readJson<SpotFacts | null>(join(dirOf(d), 'facts.json'), null);
  if (!facts) return { outcome: 'none', why: 'no facts' };
  noticeLongOverload(d, facts);
  const candidates = withFleetLock(d, (): SpotCandidate[] => {
    const fleet = loadFleet(d.root);
    const quarantined = dueQuarantine(d, fleet);
    const policy = phasePolicy(d.policy, facts.phase, facts.step);
    if (quarantined.length) {
      if (observeExpansionWork(fleet, facts, policy, d.now)) saveFleetLocked(d, fleet);
      return quarantined.map(w => ({ action: 'retire', host: w.host, allowed: true, quarantine: true,
        why: `declared off and observed running for at least ${d.policy.fleet.quarantineRunningMin} min` }));
    }
    const scope = standingPolicy(d, facts, fleet, policy);
    parkSurplus(d, fleet, facts, scope.policy);
    const candidates = guardSpot(fleet, facts, scope.policy, d.now, costOrder(d.stateRoot,d.now));
    const first = scope.policy.fleet.firstWork;
    if (first) for (const w of fleet.workers) {
      const waited = firstWorkWait(w, facts, scope.policy, d.now);
      if (waited === null || waited < first.warnMin || w.firstWorkLateAt) continue;
      w.firstWorkLateAt = d.now.toISOString();
      event(d, { kind: 'first-work-late', host: w.host, stage: w.stage, waitedMin: Math.round(waited), retireAtMin: first.ttlMin, hourlyUsd: w.hourlyUsd, why: firstWorkGap(w, facts) });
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
  const rule = ruleSpot(c.candidates);
  let decision: { choice: 'launch' | 'retire' | 'keep'; host: string | null; decidedBy: string; confidence: number | null; why: string };
  const quarantine = c.candidates.find(x => x.quarantine && x.allowed);
  if (quarantine) decision = { choice: 'retire', host: quarantine.host, decidedBy: 'quarantine-policy', confidence: null, why: quarantine.why };
  else if (c.candidates.some(x => x.allowed && x.ttl)) decision = { ...ruleSpot(c.candidates.filter(x => x.ttl)), decidedBy: 'unused-spot-policy', confidence: null };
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

export function transportArgs(pol: SpotPolicy, w: SpotWorker): Rec {
  // Only a tailnet spot can reach HQ's address; a gateway spot has no private route and its firewall takes none.
  if (w.transport !== 'gateway') return { transport: 'tailnet', ...(w.market === 'spot' ? hqRelayAddress() : {}) };
  const { loadGrantPolicy } = require('../kit/compute-grant/policy.js') as typeof import('../kit/compute-grant/policy.js');
  return { transport: w.transport, instanceId: w.instanceId, gateway: { ...pol.gateway,
    ...(w.stage === 'high-risk' ? { isolated: true, group: pol.gateway?.isolated_group,
      prefixes: { relay: pol.gateway?.prefixes.relay, gcs: pol.gateway?.prefixes.gcs } } : {}),
    ...turnkeyData(loadGrantPolicy().redeem.defaultRelay),
    url: loadGrantPolicy().redeem.defaultRelay, roles: w.roles, waitS: Math.min(pol.fleet.joinTimeoutMin * 60, SPOT_STEP_TIMEOUT_MS.join! / 1000) } };
}

const actuateSpot = async (d: SpotDeps, step: string, host: string, args: Rec | null, signal?: AbortSignal): Promise<ActResult> =>
  d.spotAsync ? d.spotAsync(step, host, args, signal) : d.spot(step, host, args);

export interface SupplyRequest { regular: boolean; ttlMin: number; ramGiB: number; budgetUsd: number; reason: string; requester: string; localRefusals?: unknown[] }
/** Explicit lifecycle requests alone may buy fixed capacity. Automatic callers retain the burst guard. */
export async function nodeLaunch(d: SpotDeps, only?: SpotOffer, request?: SupplyRequest): Promise<Out> {
  const refusals: unknown[] = [...request?.localRefusals ?? []];
  let result: Out = { outcome: 'none', why: 'No suitable supply' };
  try {
    if (!request) return result = await launchSupply(d, only);
    const caps = loadVmPolicy().caps;
    if (!request.reason.trim() || !request.requester.trim() || !Number.isFinite(request.ttlMin) || request.ttlMin <= 0 || request.ttlMin > caps.maxTtlMin
      || !Number.isFinite(request.ramGiB) || request.ramGiB <= 0 || !Number.isFinite(request.budgetUsd) || request.budgetUsd <= 0) throw Error('Invalid supply request');
    const facts = readJson<SpotFacts | null>(join(dirOf(d), 'facts.json'), null);
    if (!facts || !Number.isFinite(Date.parse(facts.at)) || +d.now - Date.parse(facts.at) < 0 || +d.now - Date.parse(facts.at) > d.policy.launchWhen.maxFactAgeMin * 60_000) throw Error('Fresh supply facts required');
    const all = [...d.policy.offers, ...d.policy.replaceOffers].filter(o => (o.memGb ?? 0) >= request.ramGiB);
    const prices: Record<string, number | null> = {}, scores: Record<string, number | null> = {};
    const onDemand = onDemandRates(d.ratesTsv()), table = onDemandRates(d.ratesTsv(), 'vm-spot');
    await Promise.all(all.filter(o => o.market === 'spot').map(async o => {
      prices[o.id] = o.provider === 'gcp' ? table[o.type] ?? null : lastJson(await actuateSpot(d, 'price', '-', offerArg(o, d.policy))).usd as number ?? null;
      scores[o.id] = lastJson(await actuateSpot(d, 'score', '-', offerArg(o, d.policy))).score as number ?? null;
    }));
    for (const o of all.filter(o => o.provider === 'azure')) { const p = loadVmPolicy().providers.azure; if (p?.adapter === 'azure-cli') onDemand[o.type] = p.sizes[o.type]?.linux.regular ?? 0; }
    const fleet = loadFleet(d.root);
    const ranked = rankOffers({ ...d.policy, offers: all }, { prices, scores, onDemand, hold: null, heldScopes: massHoldScopes(fleet, d.policy, d.now), failed: failureHolds(fleet, d.policy, d.now), spentUsd: facts.monthSpendUsd + (facts.spotMonthUsd ?? 0) + liveSpendUsd(fleet, d.policy.budget.horizonH) });
    refusals.push(...ranked.skipped);
    const order = ['aws', 'gcp', 'azure']; // Provider order is loaded below from the supply policy.
    const configured = (parseYaml(readFileSync(join(HERE, '../../graphs/policies/res-vm-providers.yaml'), 'utf8')) as { supply: { fixed_order: string[] } }).supply.fixed_order;
    if (configured.length !== order.length || new Set(configured).size !== order.length || configured.some(p => !order.includes(p))) throw Error('Invalid fixed provider order');
    const offers = [...ranked.usable.filter(x => x.offer.market === 'spot'), ...(request.regular ? ranked.usable.filter(x => x.offer.market === 'on-demand')
      .sort((a, b) => configured.indexOf(a.offer.provider) - configured.indexOf(b.offer.provider)) : [])];
    for (const { offer, hourlyUsd } of offers) {
      if (hourlyUsd * request.ttlMin / 60 > Math.min(request.budgetUsd, caps.budgetUsdPerLease)) { refusals.push({ id: offer.id, why: 'Lease budget exceeded' }); continue; }
      const pace = paceUsd(facts, loadFleet(d.root), hourlyUsd);
      if (pace === null || pace > budgetUsd(d.policy)) { refusals.push({ id: offer.id, why: 'Budget pace unavailable or exceeded' }); continue; }
      const cap = stageDailyDeny(loadFleet(d.root), d.policy, d.now, hourlyUsd, request.ttlMin / 60);
      if (cap) { refusals.push({ id: offer.id, why: cap }); result = { outcome: 'none', why: cap }; continue; }
      const fixed = offer.market === 'on-demand';
      result = await launchSupply({ ...d, fixed, supplyBudgetUsd: Math.min(request.budgetUsd, caps.budgetUsdPerLease), replacementStage: 'supply-request', supplyExpiresAt: new Date(+d.now + request.ttlMin * 60_000).toISOString(),
        newHost: o => `${fixed ? 'fixed' : 'spot'}-${o.provider}-${crypto.randomUUID().slice(0, 8)}` }, offer);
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

/** Called only after launch admission: the scheduled guardian never probes prices outside its approval envelope. */
async function collectOfferValues(d: SpotDeps, offers = d.policy.offers): Promise<Record<string, OfferValue>> {
  const fleet = loadFleet(d.root);
  // Azure remains owned by the lease adapter; its catalog participates in the same comparison without inventing a launch door.
  const vm = parseYaml(readFileSync(join(dirname(spotPolicyPath()), 'res-vm-providers.yaml'), 'utf8')).providers.azure;
  let leases: ReturnType<typeof loadVmLeases> = [];
  try { leases = loadVmLeases(d.root); } catch { /* Azure history stays unknown; other providers remain usable. */ }
  const observations = [...fleet.workers, ...leases.filter(l => l.priority === 'spot' && l.os === 'linux').map(l => ({
    provider: l.provider, zone: l.location, type: l.size, market: 'spot', launchedAt: l.billingFrom ?? l.requestedAt,
    onboardedAt: l.startedAt, endedAt: l.stoppedAt, reclaims: l.evictions, lostWorkHours: l.evictions ? undefined : 0,
  }))];
  const catalog = [...offers.filter(o => o.market === 'spot').map(o => ({ ...o, args: offerArg(o, d.policy) })),
    ...Object.keys(vm.sizes).map(type => ({ id: `azure/${vm.location}/${type}`, provider: 'azure', region: vm.location, zone: vm.location, type,
      args: { provider: 'azure', region: vm.location, zone: vm.location, type, market: 'spot' } }))];
  const values = Object.fromEntries(await Promise.all(catalog.map(async o => {
    let usd: number | null = null; let placement: number | null = null; let evictionRate: number | null = null;
    try {
      const r = await actuateSpot(d, 'price', '-', o.args);
      const q = r.status === 0 ? lastJson(r) : {};
      usd = typeof q.usd === 'number' ? q.usd : null;
      evictionRate = typeof q.evictionRate === 'number' && q.evictionRate >= 0 && q.evictionRate <= 1 ? q.evictionRate : null;
      if (o.provider === 'aws') {
        const r = await actuateSpot(d, 'score', '-', o.args);
        const q = r.status === 0 ? lastJson(r) : {};
        placement = typeof q.score === 'number' && q.score >= 1 && q.score <= 10 ? q.score : null;
      }
    } catch { /* one unavailable provider must not erase the others */ }
    return [o.id, valueOffer({ id: o.id, provider: o.provider, region: o.region, zone: o.zone, type: o.type }, { usd, placement, evictionRate, observedAt: d.now.toISOString() }, observations, d.now, d.policy.price.historyH)];
  })));
  writeJson(join(dirOf(d), 'offer-values.json'), values);
  event(d, { kind: 'offer-values', owner: 'GUARDIAN', readiness: 'HEAL', at: d.now.toISOString(), values });
  return values;
}

/** Reserve a budgeted wave before sending parallel requests. Retry stock misses on unused offers only. */
async function launchSupply(d: SpotDeps, only?: SpotOffer): Promise<Out> {
  const facts = readJson<SpotFacts | null>(join(dirOf(d), 'facts.json'), null);
  if (!facts || (!only && minutesBetween(d.now, parseTs(facts.at) ?? new Date(0)) > d.policy.launchWhen.maxFactAgeMin)) {
    return { outcome: 'none', why: 'no fresh launch facts' };
  }
  const policy = phasePolicy(d.policy, facts.phase, facts.step);
  const order = costOrder(d.stateRoot,d.now);
  const stage = d.replacementStage ?? facts.demand?.plan?.[0]?.stage;
  // The council's idle hosts cover only as many machines as they can stand in for; the rest is launched. An explicit request for one
  // machine already tried local room, so only a blocked type stops it.
  const cover = order?.usable ?? { impl: [], pregate: [] };
  const covering = only ? [] : [...new Set(stage === 'impl' || !stage && facts.demand?.fleetWant ? cover.impl : stage === 'test' || stage === 'pregate' ? cover.pregate : [...cover.impl, ...cover.pregate])];
  if (only?.market === 'spot' && order?.blocked.includes(only.type)) return { outcome: 'none', why: `Flow council holds ${only.type} after a short spot life` };
  const ask = only ? undefined : facts.demand?.desk?.standing;
  const scope = ask ? standingPolicy(d, facts, loadFleet(d.root), policy) : { policy };
  if (scope.deny) return { outcome: 'none', why: scope.deny };
  const initialBudget = d.policy.budget;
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
  const values: Record<string, OfferValue> = only?.market === 'on-demand' ? {} : await collectOfferValues(d, pol.offers);
  const prices = Object.fromEntries(Object.entries(values).map(([id, v]) => [id, v.usd]));
  const scores = Object.fromEntries(Object.entries(values).map(([id, v]) => [id, v.placement ?? null]));
  const rates = d.ratesTsv();
  const gSpot = onDemandRates(rates, 'vm-spot');
  for (const o of pol.offers) if (o.provider === 'gcp' && prices[o.id] == null) prices[o.id] = gSpot[o.type] ?? null;

  // CPU quota is shared across AZs. Fetch each shape once and charge all wave reservations to its pool.
  const quotaByShape = new Map<string, Promise<Rec>>();
  const quotas = new Map<string, { pool: string; available: number; units: number }>();
  const onDemand = onDemandRates(rates);
  for (const o of pol.offers.filter(o => o.provider === 'azure')) { const p = loadVmPolicy().providers.azure; if (p?.adapter === 'azure-cli') onDemand[o.type] = p.sizes[o.type]?.linux.regular ?? 0; }
  if (!only) await Promise.all(pol.offers.map(async offer => {
    if (offer.market === 'spot' && prices[offer.id] === null && (offer.provider === 'aws' || onDemand[offer.type] === undefined)) return;
    if (offer.market === 'on-demand' && !pol.price.onDemandFallback) return;
    const key = [offer.provider, offer.region, offer.market, offer.type].join('/');
    let probe = quotaByShape.get(key);
    if (!probe) {
      probe = actuateSpot(d, 'quota', '-', offerArg(offer, pol)).then(r => r.status === 0 ? lastJson(r) : {});
      quotaByShape.set(key, probe);
    }
    const { pool, available, units } = await probe;
    if (typeof pool === 'string' && pool && typeof available === 'number' && Number.isFinite(available) && available >= 0
      && typeof units === 'number' && Number.isInteger(units) && units > 0) quotas.set(offer.id, { pool, available, units });
  }));

  const hosts: string[] = [];
  const tried: string[] = [];
  const outOfStock = new Set<string>();
  const loggedSkips = new Set<string>();
  let room: number | undefined;
  let blocked: string | undefined;
  let standingDenial: string | undefined;
  let failure = false;
  for (;;) {
    const reservation = withFleetLock(d, () => {
      const fleet = loadFleet(d.root);
      if (d.supplyExpiresAt && fleet.workers.filter(w => w.supplyExpiresAt && !w.endedAt).length >= loadVmPolicy().caps.maxLive) {
        blocked = 'Supply lease cap'; return { fleet, wave: [] };
      }
      // Desk leases can settle during price and quota probes. Recheck before each paid wave.
      if (ask && d.deskRows) {
        let current: StandingAsk | undefined;
        try { current = deskAsk(d.deskRows(), d.now, d.policy)?.standing; } catch { /* retry next tick */ }
        if (!current || current.requestIds.length !== ask.requestIds.length
          || !current.requestIds.every(id => ask.requestIds.includes(id))) {
          blocked = 'Standing request changed or unavailable';
          event(d, { kind: 'guard-deny', action: 'launch', deny: blocked, requestIds: ask.requestIds });
          return { fleet, wave: [] };
        }
        ask.held = current.held;
      }
      if (ask || (!only && initialBudget !== d.policy.budget)) {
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
      room ??= only ? 1 : Math.min(inspection.want - count - covered, pol.scaleUp.stepMax, inspection.launchLimit - inspection.recentLaunches);
      const heldScopes = only ? new Map<string, string>() : massHoldScopes(fleet, pol, d.now);
      fleet.massHoldUntil = heldScopes.has('*') ? globalHoldUntil(fleet, pol, d.now) : null;
      const liveByZone: Record<string, number> = {};
      for (const w of fleet.workers.filter(live)) liveByZone[w.zone] = (liveByZone[w.zone] ?? 0) + 1;
      const zoneOf = new Map(fleet.workers.map(w => [w.host, w.zone]));
      const preemptedZones = new Set(fleet.preemptions.filter(p => !p.source.startsWith('sim') && minutesBetween(d.now, preemptionTime(p) ?? d.now) <= pol.price.zoneCooloffH * 60)
        .map(p => zoneOf.get(p.host)).filter((z): z is string => !!z));
      const quotaUsed = new Map<string, number>();
      for (const w of fleet.workers.filter(w => (live(w) || (w.state === 'failed' && !w.endedAt)) && !quotaSnapshot.has(w.host))) {
        if (w.quota) quotaUsed.set(w.quota.pool, (quotaUsed.get(w.quota.pool) ?? 0) + w.quota.units);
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
      for (let i = 0; i < limit; i++) {
        const spent = facts.monthSpendUsd + (facts.spotMonthUsd ?? 0) + liveSpendUsd(fleet, pol.budget.horizonH);
        const stage = only ? d.replacementStage ?? 'drill' : facts.demand?.plan?.find(row =>
          fleet.workers.filter(w => live(w) && w.stage === row.stage &&
            (!row.stage.startsWith('warm/') || warmClaim(w, row.stage, facts))).length < row.workers)?.stage;
        if (!only && facts.demand?.plan && !stage && !(count + i < pol.fleet.minWorkers) && count + i >= inspection.fleetTarget) break;
        const isolated = stage === 'high-risk';
        if (isolated && (!pol.gateway?.isolated_group || d.fixed ||
          fleet.workers.filter(w => w.stage === stage && !w.endedAt).length >= isolatedLimit(+d.now, d.stateRoot))) {
          blocked = 'Isolated pool unavailable or capped';
          break;
        }
        const ranked = rankOffers({ ...pol, offers: pol.offers.filter(o =>
          (!isolated || (o.market === 'spot' && o.provider === 'aws')) && !(o.market === 'spot' && order?.blocked.includes(o.type)) && !outOfStock.has(o.id) && ((only && d.replacementStage) || !facts.demand?.stageLocal || o.market === 'spot')) },
          { prices, onDemand, hold: null, heldScopes, ...(only ? {} : { failed: failureHolds(fleet, pol, d.now) }), spentUsd: spent, spread, liveByZone, preemptedZones, scores, values, tscFloorGb });
        for (const skip of ranked.skipped) {
          const key = JSON.stringify(skip);
          if (!loggedSkips.has(key)) { loggedSkips.add(key); event(d, { kind: 'offer-skip', ...skip }); }
        }
        const floor = !only && count + i < pol.fleet.minWorkers;
        let budgetSkip = ranked.skipped.find(s => s.why.startsWith('budget:'))?.why;
        const usable = ranked.usable.find(({ offer, hourlyUsd }) => {
          if (only) return d.supplyBudgetUsd === undefined || !!d.supplyExpiresAt && hourlyUsd * Math.max(0, Date.parse(d.supplyExpiresAt) - +d.now) / 3_600_000 <= d.supplyBudgetUsd;
          // A fallback cannot fill the spot floor. Do not buy it repeatedly while waiting for real spot stock.
          if (offer.market === 'on-demand' && fleet.workers.filter(live).length >= launchTarget) return false;
          const quota = quotas.get(offer.id);
          if (!quota || (quotaUsed.get(quota.pool) ?? 0) + quota.units > quota.available) {
            const why = quota ? `quota: ${quota.pool} has insufficient vCPU room` : 'quota: cloud headroom unknown';
            if (!loggedSkips.has(offer.id)) { loggedSkips.add(offer.id); event(d, { kind: 'offer-skip', id: offer.id, why }); }
            return false;
          }
          const nextPace = paceUsd(facts, fleet, hourlyUsd);
          const deny = nextPace === null ? 'budget pace unknown'
            : nextPace > budgetUsd(pol) ? `budget pace: $${nextPace.toFixed(2)} > $${budgetUsd(pol).toFixed(2)}`
            : facts.demand?.stageLocal && stageDailyDeny(fleet, pol, d.now, hourlyUsd) ? stageDailyDeny(fleet, pol, d.now, hourlyUsd)
            : floor && (liveHourly(fleet) + hourlyUsd) * 24 > pol.fleet.floorDailyCapUsd ? 'floor daily budget cap'
            : !floor && idleNow() >= launchTarget - fleet.workers.filter(w => live(w) && disposable(w)).length ? 'ready worker idle'
            : null;
          const key = `${offer.id}/${deny}`;
          if (deny && /budget/i.test(deny) && deny !== 'budget pace unknown') budgetSkip = deny;
          if (deny && !loggedSkips.has(key)) { loggedSkips.add(key); event(d, { kind: 'offer-skip', id: offer.id, why: deny }); }
          return deny === null;
        });
        if (!usable) { standingDenial = budgetSkip; break; }
        const { offer, hourlyUsd } = usable;
        const host = d.newHost?.(offer) ?? spotHostName(offer, d.now, crypto.randomUUID().slice(0, 8));
        if (d.fixed && fleet.workers.some(w => w.host === host)) throw Error('Fixed name already reserved');
        const holdReason = (d.newWorkHold ?? newWorkHold)(host);
        if (holdReason) { blocked = `newWorkHold on ${host}: ${holdReason}`; event(d, { kind: 'launch-held', host, why: holdReason }); break; }
        const quota = quotas.get(offer.id);
        if (quota) quotaUsed.set(quota.pool, (quotaUsed.get(quota.pool) ?? 0) + quota.units);
        const w: SpotWorker = { ...(d.supplyExpiresAt ? { supplyExpiresAt: d.supplyExpiresAt } : {}), ...(d.fixed ? { fixed: true } : {}), stage, host, offerId: offer.id, provider: offer.provider, market: offer.market, region: offer.region, zone: offer.zone, type: offer.type,
          instanceId: null, publicIp: null, tailnetIp: null, hourlyUsd, ...(quota ? { quota: { pool: quota.pool, units: quota.units } } : {}), state: 'launching', launchedAt: d.now.toISOString(), stateAt: d.now.toISOString() };
        if (!only && facts.demand?.desk && facts.refusedDemand?.length) w.deskRequestIds = facts.refusedDemand;
        if (!d.fixed && offer.market === 'spot' && pol.gateway) {
          w.transport = isolated ? 'gateway' : pol.gateway.hosts[host] ?? pol.gateway.transport;
          if (w.transport === 'gateway') w.roles = isolated ? ['pregate', 'review', 'test-shard', 'fleet-goal'] : stage && stage !== 'drill' ? [stage] : [...pol.onboard.registerRoles];
        }
        if (offer.provider === 'aws' && offer.market === 'spot') {
          spread.zones.add(offer.zone);
          spread.types.add(offer.type);
          spread.pools.add(offer.type + '/' + offer.zone);
        }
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
      const r = await actuateSpot(d, 'launch', w.host, { ...offerArg(offer, pol, maxPriceUsd), fixed: w.fixed, ...transportArgs(pol, w), meshPeers: peers })
        .catch(error => ({ status: null, stdout: '', stderr: String(error) }));
      const j = lastJson(r);
      if (r.status === 0 && typeof j.instanceId === 'string' && j.instanceId) {
        w.instanceId = j.instanceId;
        w.publicIp = typeof j.publicIp === 'string' ? j.publicIp : null;
        setState(w, 'joining', d.now, `launched ${offer.id} $${w.hourlyUsd}/h`);
        fleet.lastLaunchAt = d.now.toISOString();
        saveFleet(d, fleet);
        meterRow(d, w, 'start', `spot launch ${offer.id}`);
        if (j.relays === 'list') event(d, { kind: 'spot-relays-listed', host: w.host, why: 'the published relay map could not be read; the policy names were used and may be retired' });
        event(d, { kind: 'launch', stage: w.stage, servable, ...(ask ? { decidedBy: 'standing', ...ask } : {}), host: w.host, offer: offer.id, market: offer.market, hourlyUsd: w.hourlyUsd,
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
        if (r.status === 6) { closeCost(w, d.now); w.costUsd = 0; } // provider rejected creation
        w.failureAt = d.now.toISOString();
        failure = true;
      }
      saveFleet(d, fleet);
      tried.push(`${offer.id}:${r.status}`);
      event(d, { kind: 'launch-fail', stage: w.stage, servable, hourlyUsd: w.hourlyUsd, host: w.host, offer: offer.id, exit: r.status, tail: tailOf(r) });
    }));
    room = (room ?? 0) - wave.filter(({ w }) => !w.why?.startsWith('stock miss:')).length;
    if (failure || room <= 0 || wave.every(({ w }) => w.state === 'joining')) break;
  }
  if (hosts.length) return { outcome: 'ok', host: hosts[0], hosts, tried };
  return { outcome: failure ? 'fail' : 'none', tried, why: blocked ?? 'no usable capacity within price, budget and quota' };
}

export async function nodeJoin(d: SpotDeps, host?: string): Promise<Out> {
  const fleet = loadFleet(d.root);
  const workers = fleet.workers.filter(w => w.state === 'joining' && (!host || w.host === host));
  if (!workers.length) return { outcome: 'fail', why: 'no joining worker' };
  const results = await Promise.all(workers.map(async w => {
    const offer = offerById(d.policy, w.offerId);
    const r = offer ? await actuateSpot(d, 'join', w.host, { ...offerArg(offer, d.policy), ...transportArgs(d.policy, w), pollS: opsNumber('spot-checkpoint.yaml#capsule.interruption.poll_s') })
      : { status: 2, stdout: '', stderr: `offer ${w.offerId} left the policy` };
    const j = lastJson(r);
    const gateway = w.transport === 'gateway';
    if (r.status !== 0 || (gateway ? j.ready !== true || typeof j.heartbeat !== 'number' : typeof j.tailnetIp !== 'string' || !j.tailnetIp)) {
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
  for (const w of loadFleet(d.root).workers) {
    if (w.market !== 'spot' || w.transport === 'gateway' || w.endedAt || w.notice || !['ready', 'draining'].includes(w.state) || !w.roles?.includes(role) || d.keyRefusal(w.host)) continue;
    const r = await d.relay.renew(w.host).catch((e: unknown) => ({ ok: false, detail: String(e) }));
    if (!r.ok) event(d, { kind: 'relay-lease', host: w.host, ok: false, detail: r.detail.slice(0, 200) });
  }
}

async function reconcileRepair(d: SpotDeps) {
  const dir = d.conductorDir;
  const hand = d.policy.onboard.hand;
  if (!dir || !hand || !d.policy.onboard.registerRoles.includes(hand.role) ||
      !d.policy.demand.stages.some(s => s.stage === 'impl' && s.on)) return null;
  let demand: { waiting: number; repairs: number; repairWorkers: number } | null = null;
  try {
    const fc = require('../kit/fleet-conductor/graph-nodes.js') as typeof import('../kit/fleet-conductor/graph-nodes.js');
    const ledger = fc.readLedger({ dir });
    const policy = fc.loadFleetConductorPolicy();
    const repairs = repairDepth(ledger, policy);
    const waiting = waitingCells(ledger, policy);
    const path = proofRequestPath(dir);
    const req = readJson<SpotProofRequest | null>(path, null);
    const ready = loadFleet(d.root).workers.filter(w => w.transport !== 'gateway' && w.market === 'spot' && w.state === 'ready' && !w.quarantineRetiring);
    // A relay outage outlives repair demand. Older rows have no hold field, so revalidate
    // their full gate once if the family already has proof.
    const due = (w: SpotWorker) => !w.relayRetryAt || Date.parse(w.relayRetryAt) <= +d.now;
    const checked = new Set<string>();
    if (d.relay && hand.relayLeases.length) for (const w of ready) {
      if (w.roles?.includes(hand.role) || !due(w) || (w.handHeld !== undefined && !w.handHeld?.startsWith('relay:'))) continue;
      const offer = offerById(d.policy, w.offerId);
      if (!offer || !readHandProof(d, offer.imageFamily)) continue;
      checked.add(w.host);
      const gate = await handGate(d, w, offer);
      if (commitHandGate(d, w, gate)) event(d, { kind: 'hand-retry', host: w.host, held: gate.held });
    }
    if (!repairs && !waiting && !req) return null;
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
          return demand;
        }
      }
    }
    if ((!repairs && !waiting) || eligible) {
      if (req) writeJson(path, null);
      return demand;
    }
    if (req && pending && !batch && Date.parse(req.expires) > +d.now) return demand;
    const worker = ready.find(w => !w.roles?.includes(hand.role) && due(w) && !checked.has(w.host));
    if (!worker) return demand;
    const offer = offerById(d.policy, worker.offerId);
    if (!offer) return demand;
    if (readHandProof(d, offer.imageFamily)) {
      const gate = await handGate(d, worker, offer);
      commitHandGate(d, worker, gate);
      event(d, { kind: 'hand-retry', host: worker.host, held: gate.held });
      if (req) writeJson(path, null);
    } else if ((await nodeHand(d, 'hand-lease', worker.host)).outcome === 'ok') {
      const request: SpotProofRequest = { host: worker.host, launchedAt: worker.launchedAt, at: d.now.toISOString(),
        expires: new Date(+d.now + d.policy.launchWhen.maxFactAgeMin * 60_000).toISOString() };
      writeJson(path, request);
      event(d, { kind: 'hand-proof-request', ...request, repairs, waiting });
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
 *  never wrote the URL). The relay readiness fact of one spot: ok · missing-url · no-token. */
export type RelayFact = 'ok' | 'missing-url' | 'no-token' | 'no-notice';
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
  if (!wrote.ok) return { relay: 'missing-url', why: `relay url not written on ${host}: ${wrote.detail}`.slice(0, 200) };
  const renewed = await guard(() => kit.renew(host), detail => ({ ok: false, detail }));
  if (!renewed.ok) return { relay: 'no-token', why: `brain-relay lease: ${renewed.detail}`.slice(0, 200) };
  const st = await guard(() => kit.status(host), detail => ({ ok: false, detail } as Awaited<ReturnType<SpotRelayKit['status']>>));
  if (st.ok) {
    const sent = kit.notice ? await guard(() => kit.notice!(host), detail => ({ ok: false, detail })) : { ok: true, detail: '' };
    if (!sent.ok) return { relay: 'no-notice', why: `a reclaim notice from ${host} does not reach HQ: ${sent.detail}`.slice(0, 200) };
    return { relay: 'ok', why: 'relay status answered on the spot' };
  }
  return { relay: st.missing === 'token' ? 'no-token' : 'missing-url', why: `relay status did not answer on ${host}: ${st.detail}`.slice(0, 200) };
}

/** The roles this worker gets now: `hand` only with its image's proof AND the key lease done AND the relay answering (else held · with why). */
async function handGate(d: SpotDeps, w: SpotWorker, offer: SpotOffer | undefined): Promise<{ roles: string[]; held: string | null; relay?: RelayFact }> {
  const h = d.policy.onboard.hand;
  const ramGiB = w.ramGiB ?? loadOnboardLedger(d.root).reverse().find(row => row.host === w.host && row.outcome === 'registered')?.detection?.ramGiB;
  const all = spotGateAllowed({ ...w, ramGiB }, offer, spotGateRamFloor(d.policy))
    ? d.policy.onboard.registerRoles : d.policy.onboard.registerRoles.filter(role => role !== 'gate');
  if (!h || !all.includes(h.role)) return { roles: [...all], held: null };
  const without = all.filter(r => r !== h.role);
  const refused = d.keyRefusal?.(w.host);
  if (refused) return { roles: without, held: refused };
  const family = offer?.imageFamily ?? null;
  if (!family || !readHandProof(d, family)) return { roles: without, held: `no fleet capsule PASS yet on image ${family ?? '?'} (spot-workers hand-proof)` };
  if ('transport' in w && w.transport === 'gateway') return { roles: [...all], held: null };
  if (!d.lease) return { roles: without, held: 'no lease port' };
  const l = await d.lease(w.host, h.secretLeases);
  if (!l.ok) return { roles: without, held: `secret lease: ${l.detail.slice(0, 160)}` };
  const relay = await prepareRelay(d, w.host, h.relayLeases);
  return { roles: relay.held ? without : [...all], ...relay };
}

/** Both the proof capsule and a promoted hand need an answering relay. */
async function prepareRelay(d: SpotDeps, host: string, ids: readonly string[]) {
  if (!d.relay || !ids.length) {
    await relayLease(d, host, ids);
    return { held: null };
  }
  const r = await relayReadiness(d.relay, host);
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
function registerSpotRow(d: SpotDeps, w: SpotWorker, roles: string[], ncpu: number | null): void {
  const spot = disposable(w);
  const tags = !spot ? spotRowTags(d.policy, w.market, w.provider).filter(t => !t.startsWith('role:') || roles.includes(t.slice(5)))
    : spotRowTags(d.policy, w.market, w.provider);
  d.facts.register(w.host, { roles, paid: true, paidApproved: true, preemptible: spot, ...(spot ? { spotProfile: { tailnetIp: w.tailnetIp, ramGiB: w.ramGiB } } : {}), ...(ncpu !== null ? { ncpu } : {}), ...(tags.length ? { tags: [...tags] } : {}), priority: 40,
    note: `${GUARDIAN_SPOT_NOTE} ${w.market} ${w.offerId} ${w.instanceId ?? ''} · $${w.hourlyUsd}/h · ${spot ? 'disposable (going-away facts)' : 'fixed'}` });
  w.roles = roles; if (ncpu !== null) w.ncpu = ncpu;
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
    const l = await d.lease(host, h.secretLeases);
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

/** Catch-up always installs the readiness packages, even without a target commit. */
export function catchupArg(pol: SpotPolicy, hqSha: string | null, gateMirror: string | null = null) {
  const { repoPaths: paths, native } = loadReadinessPolicy();
  const { elanousOptionalIntegrations: ranges } = JSON.parse(readFileSync(resolve(HERE, '../../package.json'), 'utf8'));
  const nativePackages = native.map(name => Object.hasOwn(ranges, name) ? `${name}@${ranges[name]}` : name);
  const target = hqSha && /^[0-9a-f]{40}$/.test(hqSha) && pol.onboard.catchupSourceDir
    ? { wantSha: hqSha, sourceDir: pol.onboard.catchupSourceDir } : {};
  const { loadFleetConductorPolicy } = require('../kit/fleet-conductor/graph-nodes.js') as typeof import('../kit/fleet-conductor/graph-nodes.js');
  const policy = loadFleetConductorPolicy();
  // Repeated catchup must leave an existing fleet checkout alone.
  const checkoutScript = `test -e ${remoteHomePath(policy.placement.remoteRepo)}/.git || {\n${fleetCheckoutScript(policy)}\n}`;
  const repoPaths = [...new Set([...paths, policy.placement.remoteRepo.replace(/^~\//, '')])];
  return { ...target, checkoutScript, aptPackages: pol.providers.aptPackages, ...(gateMirror ? { gateMirror, verifyPush: true, workDir: hostPath('work', { owner: 'fleet' }) } : {}), repoPaths, nativePackages,
    ...(pol.onboard.gitIdentity ? { gitIdentity: pol.onboard.gitIdentity } : {}) };
}

export function retryMachineOnboarding(d: SpotDeps, worker: SpotWorker) {
  withFleetLock(d, () => {
    const fleet = readFleet(d.root);
    const row = fleet.workers.find(w => w.host === worker.host);
    if (!row || row.instanceId !== worker.instanceId || row.endedAt || row.quarantineRetiring ||
        row.notice || !['ready', 'failed', 'onboarding'].includes(row.state)) throw Error('Worker changed');
    setState(row, 'onboarding', d.now);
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
    ? { outcome: 'ok', host: result.host, roles: current.workers.find(w => w.host === result.host)?.roles,
        ...(result.handHeld ? { handHeld: result.handHeld } : {}) }
    : { outcome: 'fail', host: result.host, step: result.step });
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

/** SPOT-GATE-MIRROR: an unreadable gate-remote config is an onboarding failure (never «caught up» without the pregate mirror). */
export async function catchupStep(d: SpotDeps, host: string): Promise<ActResult> {
  let mirror: string | null;
  try { mirror = d.gateMirror ? d.gateMirror() : null; }
  catch (error) { return { status: 1, stdout: '', stderr: `gate mirror config unreadable: ${error instanceof Error ? error.message : String(error)}` }; }
  // SPOT-GATE-MIRROR-SEED: the worker's golden checkout seeds an empty gate mirror (spot-actuator version) — main only, once
  const args = catchupArg(d.policy, d.hqSha?.() ?? null, mirror);
  return actuateSpot(d, 'version', host, { ...args, ...(mirror ? { repoDir: workerRepoDir(d.policy) } : {}) });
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
    return await withOnboardSlot(dirOf(d), d.policy.onboard.concurrency, async () => {
      const current = loadFleet(d.root).workers.find(row => row.host === host);
      if (current?.state !== 'onboarding') return incident('Worker changed while waiting for an onboarding slot');
      return onboardLockedSpot(d, current, input);
    });
  } finally { lock.release(); }
}

/**
 * The onboarding row's last write. nodeWatch takes the fleet lock, not the per-host onboarding lock, so a preemption seen during the
 * long smoke may already have turned the row draining/gone. Under the fleet lock this re-reads the disk row and applies the change
 * only while it is still «onboarding» — else returns the state that won (a preemption is never overwritten).
 */
export function commitOnboarding(d: Pick<SpotDeps, 'root' | 'now'>, host: string, apply: (row: SpotWorker, fleet: SpotFleet) => void): string | null {
  return withFleetLock(d, () => {
    const disk = readFleet(d.root);
    const row = disk.workers.find(x => x.host === host);
    if (row?.quarantineRetiring) return 'retiring';
    if (row?.state !== 'onboarding') return row?.state ?? 'absent';
    apply(row, disk);
    saveFleetLocked(d, disk);
    return null;
  });
}

async function onboardLockedSpot(d: SpotDeps, w: SpotWorker,
  input = { requester: 'guardian-spot', reason: `spot worker ${w.offerId}` }): Promise<OnboardOutcome & { handHeld?: string }> {
  const offer = offerById(d.policy, w.offerId);
  const actuate = withStepEvents(async (step: string, host: string, tag: string): Promise<ActResult> =>
    step === 'catchup' ? catchupStep(d, host)
      : step === 'auth' ? actuateSpot(d, 'auth', host, { repoDir: workerRepoDir(d.policy) })
      : step === 'smoke' ? actuateSpot(d, 'smoke', host, { ...(offer ? offerArg(offer, d.policy) : {}), ...taskArg(d.policy, d.policy.onboard.smokeTests) })
      : d.resAsync ? d.resAsync(step, host, tag) : d.res(step, host, tag), row => event(d, row));
  let held: string | null = null;
  // Start the new health revision under lock, sweep outside it, then recheck preemption before publishing.
  const commit = async (detection: { cpus: number; os: string; ramGiB: number }, register: OnboardRegister) => {
    w.ramGiB = detection.ramGiB;
    const gate = await handGate(d, w, offer);   // the lease ssh runs before the lock (a lock holder never waits on the network)
    held = gate.held;
    const prepare = Boolean(d.readiness && d.worldLedgerPath);
    if (d.readiness && d.worldLedgerPath) {
      const lost = commitOnboarding(d, w.host, () => {
        registerSpotRow(d, w, gate.roles, detection.cpus);
        const error = register(true);
        if (error) throw new Error(error);
      });
      if (lost) throw new Error(`worker turned ${lost}`);
      const ledgerPath = d.worldLedgerPath;
      const policy = loadReadinessPolicy();
      const hosts = resourceFacts({ ledgerPath, policyFile: d.readiness.policyFile, fresh: true }).hosts
        .filter(f => f.host === w.host && f.registryHealth === 'ready');
      const report = await sweepReadiness({ policy, done: liveReadinessGate().done, hosts,
        tipEpoch: d.readiness.tipEpoch ?? originTipEpoch(policy), role: d.readiness.role ?? liveRoleCtx(), ssh: d.readiness.ssh, now: () => new Date(),
        writeRows: rows => liveWriteRows(rows, ledgerPath) });
      const probe = report.results[0];
      event(d, { kind: 'onboard-readiness', host: w.host, outcome: probe?.outcome ?? 'skipped',
        why: probe?.why, written: report.written, writeFailed: report.writeFailed });
    }
    const error = withFleetLock(d, () => {
      const disk = readFleet(d.root);
      const row = disk.workers.find(x => x.host === w.host);
      if (row?.quarantineRetiring) return 'spot worker is retiring from quarantine';
      if (row?.state !== 'onboarding') return `spot worker turned ${row?.state ?? 'absent'} during onboarding`;
      if (!prepare) registerSpotRow(d, w, gate.roles, detection.cpus);
      if (d.readiness && d.worldLedgerPath) {
        const fact = resourceFacts({ ledgerPath: d.worldLedgerPath, policyFile: d.readiness.policyFile, fresh: true }).hosts.find(f => f.host === w.host);
        const why = spotOnboardBlock(fact);
        if (why) return why;
      }
      const failed = register();
      if (failed) { try { d.facts.retire(w.host); } catch { /* the failed ready row keeps it out */ } return failed; }
      recordHold(d, row, gate.held);
      row.ramGiB = detection.ramGiB;
      row.roles = w.roles; if (w.ncpu !== undefined) row.ncpu = w.ncpu;
      if (row.stage && row.stage !== 'drill') row.idleSince = d.now.toISOString();
      row.onboardedAt ??= (d.readyClock?.() ?? d.now).toISOString();
      setState(row, 'ready', d.now, `onboarded ${detection.os}/${detection.cpus}c/${detection.ramGiB}G`);
      saveFleetLocked(d, disk);
      return null;
    });
    if (error) throw new Error(error);
  };
  let o: OnboardOutcome;
  if (d.onboard) {
    o = d.onboard(w.host);
    if (o.outcome === 'registered') {
      try { await commit(o.detection, () => null); }
      catch (e) { o = { outcome: 'incident', host: w.host, step: 'register', rc: 1, reason: e instanceof Error ? e.message : String(e) }; }
    }
  } else {
    o = await onboardHostAsync(d.root, w.host, input, {
      actuate, now: d.now, smokePr: 'spot-task', spot: true, commitRegister: commit,
      registryLedgerPath: d.worldLedgerPath, ...d.onboardSafety,
    });
  }
  if (o.outcome !== 'registered') {
    const failure = o;
    const took = await reclaimedMeanwhile(d, w);
    if (took) o = { ...failure, reason: `reclaimed by the cloud during ${failure.step} (${took.fact.source}) · ${failure.reason}` };
    const won = commitOnboarding(d, w.host, (row, fleet) => {
      // The machine was taken, nothing about the setup failed: no failure wait, and the zone's preemption record counts it.
      // A retried preparation still carries the time of its earlier failure; the machine is gone, so that wait goes with it.
      if (took) { delete row.failureAt; applyReclaim(d, fleet, row, took); return; }
      if (failure.step === 'register' && d.readiness) {
        try { d.facts.retire(w.host); } catch (error) { event(d, { kind: 'onboard-retire-error', host: w.host, why: String(error) }); }
      }
      row.failureAt = d.now.toISOString();
      setState(row, 'failed', d.now, `onboard ${failure.step} exit ${failure.rc}: ${failure.reason}`);
    });
    event(d, { kind: 'onboard-fail', host: w.host, step: o.step, rc: o.rc, reason: o.reason.slice(0, 300), ...(took ? { reclaimed: true } : {}), ...(won ? { kept: won } : {}) });
    return o;
  }
  event(d, { kind: 'onboard', host: w.host, steps: o.steps.map(s => s.step), roles: w.roles, ...(held ? { handHeld: held } : {}) });
  return { ...o, ...(held ? { handHeld: held } : {}) };
}

export async function parkBeforeRelease(root: string, host: string, now: number) {
  acceptSpotSignal(root, host, 'interrupt', new Date(now).toISOString(), now, () => {}, () => {}, true);
  return drainSpotJobs(root, host, now);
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

/** The machine is gone: every reader of the world registry must stop offering it in this same action, not at the next sweep. */
function withdrawFromRegistry(d: SpotDeps, w: SpotWorker): void {
  if (!d.worldLedgerPath) return;
  try {
    const plan = writeHost({ host: w.host, op: 'retire', kind: 'vm', by: 'loop:guardian', reason: `spot terminated (${w.why ?? w.state})` }, { ledgerPath: d.worldLedgerPath });
    if (!['applied', 'noop'].includes(plan.result)) throw Error(plan.why);
  } catch (error) { event(d, { kind: 'registry-retire-fail', host: w.host, error: String(error) }); }
}

/** retire — the decided host, else every failed/stuck row that may still hold a cloud instance. Owner mark only (actuator). */
export async function nodeRetire(d: SpotDeps, hostArg?: string): Promise<Out> {
  const fleet = loadFleet(d.root);
  const dec = readJson<{ host?: string | null; choice?: string; decidedBy?: string; why?: string } | null>(join(dirOf(d), 'decision.json'), null);
  const facts = readJson<SpotFacts | null>(join(dirOf(d), 'facts.json'), null);
  const plan = facts?.demand?.plan;
  const quarantine = !hostArg && dec?.choice === 'retire' && dec.decidedBy === 'quarantine-policy';
  const want = new Set<string>([hostArg ?? (!quarantine && dec?.choice === 'retire' ? dec.host ?? '' : '')].filter(Boolean));
  const quarantineDue = new Map(quarantine ? dueQuarantine(d, fleet).map(w => [w.host, w.quarantineRunning]) : []);
  for (const host of quarantineDue.keys()) want.add(host);
  if (!hostArg) for (const w of fleet.workers) if (w.tailnetDeletePending || w.state === 'failed' && !w.endedAt) want.add(w.host);
  // SPOT-RETIRE-ALL-DUE (12-11 · GUARDIAN-SPOT-FORECAST-OWNS-ALL): a retire decision ends EVERY retire the guard allowed this tick
  // (idle ≥ idle_min above want · drained · stuck · life) — one per 10-min tick left 5 idle spots billing 50 min after their idle clock.
  // The guard already counted each one against want (liveN), so the floor is never crossed. A lifecycle request targets one worker.
  const reasons = new Map<string, string>();
  if (dec?.host && dec.why) reasons.set(dec.host, dec.why);
  const ttl = new Map<string, NonNullable<SpotCandidate['ttl']>>();
  if (!hostArg && !quarantine && dec?.choice === 'retire') {
    const c = readJson<{ candidates?: SpotCandidate[] } | null>(join(dirOf(d), 'candidates.json'), null);
    if (dec.decidedBy === 'unused-spot-policy') want.delete(dec.host ?? '');
    for (const x of c?.candidates ?? []) if (x.action === 'retire' && x.allowed && x.host) {
      if (dec.decidedBy === 'unused-spot-policy' && !x.ttl) continue;
      want.add(x.host);
      reasons.set(x.host, x.why);
      if (x.ttl) ttl.set(x.host, x.ttl);
    }
  }
  // An explicit machine-lifecycle request owns fixed retirement. Never replay a spot decision against one.
  if (!hostArg) for (const w of fleet.workers) {
    if (!disposable(w) && !supplyRetirable(w, d.now) && want.delete(w.host)) event(d, { kind: 'guard-deny', host: w.host, deny: 'Not a disposable spot worker' });
  }
  // Recheck before either lifecycle dispatch or direct termination: a saved decision can outlive its demand snapshot.
  for (const w of fleet.workers) if (want.has(w.host) && !quarantine) {
    const deny = retirementDemandHold(w, facts, d.policy, d.now);
    if (deny) { want.delete(w.host); event(d, { kind: 'guard-deny', action: 'retire', host: w.host, deny }); }
  }
  const work = ttl.size ? readSpotWork(d) : undefined;
  const held: string[] = [], lifecycleDone: string[] = [];
  if (!hostArg && d.lifecycleIdle && !quarantine) for (const w of fleet.workers) {
    if (!want.has(w.host) || w.state !== 'ready' || w.transport === 'gateway') continue;
    want.delete(w.host); // A held idle worker must never fall through to direct termination.
    try { await d.lifecycleIdle(w.host); lifecycleDone.push(w.host); }
    catch { held.push(w.host); event(d, { kind: 'drain-held', host: w.host, why: 'Idle lifecycle held' }); }
  }
  if (!want.size && (lifecycleDone.length || held.length)) return { outcome: held.length ? 'fail' : 'ok', done: lifecycleDone, held };
  // Claim before terminate: under the fleet lock take each wanted row's latest state (an onboarding commit may have written ready
  // since the read above) and turn a still-onboarding row failed — the onboarding commit re-checks under the same lock and then
  // publishes nothing, so a host being terminated never ends ready.
  withFleetLock(d, () => {
    const disk = readFleet(d.root);
    for (const w of fleet.workers.filter(x => want.has(x.host))) {
      const row = disk.workers.find(x => x.host === w.host);
      if (!row || row.instanceId !== w.instanceId || (!hostArg && !disposable(row) && !supplyRetirable(row, d.now))) {
        want.delete(w.host);
        event(d, { kind: 'guard-deny', host: w.host, deny: 'Worker identity or billing changed' });
        continue;
      }
      const demandHold = !quarantine && retirementDemandHold(row, readJson<SpotFacts | null>(join(dirOf(d), 'facts.json'), null), d.policy, d.now);
      if (demandHold) {
        want.delete(w.host);
        event(d, { kind: 'guard-deny', action: 'retire', host: w.host, deny: demandHold });
        continue;
      }
      const due = ttl.get(w.host);
      const observed = due?.observedAt;
      const ended = due && work && lastLeaseEnd(work.leases, w.host, d.now);
      const leaseChanged = ended && observed && ended > new Date(observed);
      if (leaseChanged && row?.state === 'ready' && row.instanceId === due.instanceId && row.lastDeskObservationAt === observed) {
        row.zeroWorkSince = ended.toISOString();
      }
      if (due && (!row || !work || row.instanceId !== due.instanceId || !observed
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
      if ((plan || row.parkJobs || row.transport === 'gateway') && !hostArg && !quarantine && (row.state === 'ready' || row.burstDraining)) {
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
          setState(row, 'draining', d.now, 'Burst retirement');
          event(d, { kind: 'drain', host: w.host, stage: row.stage, hourlyUsd: row.hourlyUsd, servable: plan?.find(r => r.stage === row.stage)?.servable ?? 0 });
        } catch {
          want.delete(w.host);
          event(d, { kind: 'drain-held', host: w.host, why: 'Could not verify or withdraw worker' });
          continue;
        }
      }
      // The next spot would wait the same way: hold launches for failure_backoff_min.
      if (due?.cause === NO_FIRST_WORK) { row.failureAt = d.now.toISOString(); row.failureWhy = NO_FIRST_WORK; }
      if (row.state === 'onboarding' && !row.quarantineRetiring) { row.failureAt = d.now.toISOString(); setState(row, 'failed', d.now, 'retire: stuck onboarding'); }
      Object.assign(w, row);
    }
    saveFleetLocked(d, disk);
  });
  const done = lifecycleDone; const failed: string[] = [];
  await Promise.all(fleet.workers.filter(w => want.has(w.host)).map(async w => {
    if (d.stateRoot && disposable(w) && (w.state === 'ready' || w.state === 'draining')) {
      try {
        if (await parkBeforeRelease(d.stateRoot, w.host, +d.now) === false) throw Error('Pending handoff');
      } catch {
        held.push(w.host);
        event(d, { kind: 'drain-held', host: w.host, why: 'Pending spot handoff' });
        return;
      }
    }
    // The lifecycle request (hostArg) already moved its work and removed the tailnet device; a reclaimed machine is the cloud's.
    if (!hostArg && d.readiness && w.transport !== 'gateway' && !w.notice && (w.state === 'ready' || w.state === 'draining')) {
      const check = await checkBeforeRetire(d.readiness.ssh, w.host, join(dirOf(d), 'checkpoints', w.host), d.policy.retireCheck).catch(e => ({ hold: `checkpoint failed: ${String(e)}` }));
      if ('hold' in check) {
        event(d, { kind: 'drain-held', host: w.host, why: check.hold });
        // A quarantined machine is stopped anyway: it may never answer again, and it bills until it is gone.
        if (!w.quarantineRetiring) { held.push(w.host); return; }
      } else if (check.saved) event(d, { kind: 'checkpoint', host: w.host, trees: check.saved, files: check.files });
    }
    const offer = offerById(d.policy, w.offerId);
    const reason = w.quarantineRetiring ? 'quarantine autostop' : ttl.get(w.host)?.cause ?? reasons.get(w.host) ?? w.why ?? w.state;
    const r = offer ? await actuateSpot(d, 'terminate', w.host, { ...offerArg(offer, d.policy), ...transportArgs(d.policy, w), fixed: w.fixed }) : { status: 2, stdout: '', stderr: 'offer gone' };
    if (r.status !== 0) { failed.push(w.host); event(d, { kind: 'retire-fail', host: w.host, exit: r.status, tail: tailOf(r) }); return; }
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
    if (w.state === 'launching' || w.state === 'joining' || w.state === 'onboarding') w.failureAt = d.now.toISOString();
    if (w.state !== 'gone') setState(w, w.failureAt || w.state === 'failed' ? 'failed' : 'retired', d.now);
    done.push(w.host);
    event(d, { kind: 'retire', stage: w.stage, servable: plan?.find(r => r.stage === w.stage)?.servable ?? 0, host: w.host, costUsd: w.costUsd, reason });
  }));
  saveFleet(d, fleet);
  if (failed.length) {
    d.incident?.raise({ key: `spot-retire:${failed.join(',')}`, owner: d.policy.incident.owner, coordinator: d.policy.incident.coordinator, severity: d.policy.incident.severity,
      detail: `[GUARDIAN-SPOT] terminate failed: ${failed.join(', ')} — the instance may still bill`, by: 'graph:guardian-spot-workers', refs: ['graphs/policies/guardian-spot-workers.yaml'] }, d.now);
    return { outcome: 'fail', done, failed, held };
  }
  return held.length ? { outcome: 'fail', done, held } : { outcome: 'ok', done };
}

export function nodeReport(d: SpotDeps, path: string[]): Out {
  const fleet = loadFleet(d.root);
  const observed = readJson<SpotFacts | null>(join(dirOf(d), 'facts.json'), null)?.refusalIds;
  for (const [provider, why] of failureHolds(fleet, d.policy, d.now)) if (why.startsWith('stopped:'))
    d.incident?.raise({ key: `spot-provider-stopped:${provider}`, owner: d.policy.incident.owner, coordinator: d.policy.incident.coordinator, severity: d.policy.incident.severity, detail: `${provider} spots ${why}`, by: 'guardian-spot-workers', refs: [] }, d.now);
  const escalations = [];
  if (observed?.length && d.deskRows) {
    const { activeRefusals } = require('../kit/gate-desk/live.js') as typeof import('../kit/gate-desk/live.js');
    const { planRefusalEscalation } = require('../kit/capacity-door/live.js') as typeof import('../kit/capacity-door/live.js');
    const streaks = activeRefusals(d.deskRows(), +d.now).filter(s => observed.includes(s.requestId));
    const ready = new Set<string>();
    for (const w of fleet.workers) if (w.state === 'ready' && w.deskRequestIds) {
      const tags = spotRowTags(d.policy, w.market, w.provider);
      for (const s of streaks) if (w.deskRequestIds.includes(s.requestId)
        && (s.purpose.startsWith('lane:') || tags.includes(s.purpose))) ready.add(s.requestId);
    }
    const kpi = readJson<{ land?: { top?: { cls: string; n: number }[] } }>(join(d.root, 'kpi-capacity', 'facts.json'), {});
    for (const result of planRefusalEscalation(streaks, ready, +d.now, kpi.land?.top ?? [])) {
      if (result.card) d.askOp?.(result.card.key, result.card.detail);
      escalations.push(result);
    }
  }
  const onboarding = onboardProgress(join(dirOf(d), 'events.jsonl'), +d.now, step => spotStepTimeoutMs(step, d.policy));
  const offerValues = readJson<Record<string, OfferValue>>(join(dirOf(d), 'offer-values.json'), {});
  const line = { ts: d.now.toISOString(), path, escalations, onboarding, offerValues, comparison: valueTable(Object.values(offerValues)), live: fleet.workers.filter(live).map(w => `${w.host}:${w.state}`),
    spentUsd: Math.round(fleet.workers.reduce((a, w) => a + (w.costUsd ?? 0), 0) * 100) / 100 };
  writeJson(join(dirOf(d), 'last.json'), line);
  return { outcome: 'ok', ...line };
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
  const fleetSpot = jointKpi(d.stateRoot ?? d.root, +d.now, d.root);
  publishJointAlarms(d.stateRoot ?? d.root, fleetSpot);
  const fleet = loadFleet(d.root);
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
  const status = { comparison, fleetSpot, heldScopes, onboarding, awsSpot: spotSurvival(fleet), scaleUp, jobs, busy, waitP50: wait, waitPrevP50: waitPrev, gateMin: gm, gatePrevMin: prev, step: led?.step ?? null, stopped: led?.stopped.map(s => s.host) ?? [], ts: d.now.toISOString(), spot: lv.length, ready: lv.filter(w => w.state === 'ready').length, draining: lv.filter(w => w.state === 'draining').length,
    spotUsdH: Math.round(spotH * 1000) / 1000, onDemandUsdH: od === null ? null : Math.round(od * 1000) / 1000, paceUsd: pace === null ? null : Math.round(pace), budgetUsd: Math.round(budget),
    landedLastH: now1, landedBaselinePerH: baseH, hold: heldScopes['*'] ? globalHoldUntil(fleet, d.policy, d.now) : null };
  writeJson(join(dirOf(d), 'status.json'), status);
  const stalled = onboarding.unfinished.filter(row => row.status === 'overdue');
  const body = formatJointKpi(fleetSpot) + "\n" + `[수호자 · 스팟 ${d.policy.report.everyMin}분] 스팟 ${status.spot}대(ready ${status.ready} · draining ${status.draining}) $${status.spotUsdH}/h`
    + (stalled.length ? ` · Onboarding overdue: ${stalled.map(row => `${row.host}/${row.step} ${Math.round(row.elapsedMs / 1000)}s`).join(', ')}` : '')
    + (onboarding.emitFailures.length ? ` · Onboarding event write failures: ${onboarding.emitFailures.length}` : '')
    + ` · 온디맨드 $${status.onDemandUsdH ?? '?'}/h · 월말 페이스 $${status.paceUsd ?? '?'} / 예산 $${status.budgetUsd}${over ? ' ⚠ 초과 — 스팟 증설 중단 · 온디맨드 정지 후보는 👑 결정' : ''}`
    + (scaleUp ? ` · 증설 검사 1h ${scaleUp.recentLaunches}/${scaleUp.launchLimit}${scaleUp.reason ? ` ⚠ ${scaleUp.reason}` : ''}` : '')
    + ` · 착지 지난 1h ${now1 ?? '?'} / 이전 ${d.policy.report.landedBaselineH}h 평균 ${baseH ?? '?'}/h${Object.keys(heldScopes).length ? ` · Spot holds: ${Object.entries(heldScopes).map(([scope, why]) => `${scope}: ${why}`).join('; ')}` : ''}`
    + ` · 스팟별 ${lv.map(w => `${w.host.replace(/^spot-/, '')}: 작업 ${jobs[w.host] ?? 0}건 ${typeof busy[w.host] === 'number' ? (busy[w.host]! < d.policy.fleet.idleLoadPerCpuMax ? '유휴' : `바쁨 ${busy[w.host]!.toFixed(2)}`) : w.state}`).join(' · ') || '없음'}`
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
 *  may have left the policy): no machine → the row closes at its launch time with no cost. A machine or no answer → the row stays open. */
async function settleFailedLaunches(d: SpotDeps, fleet: SpotFleet): Promise<string[]> {
  const open = (w: SpotWorker) => w.state === 'failed' && !w.instanceId && !w.endedAt;
  const absent = new Set<string>();
  for (const w of fleet.workers) {
    if (!open(w) || minutesBetween(d.now, parseTs(w.stateAt) ?? d.now) < d.policy.fleet.joinTimeoutMin) continue;
    const offer = offerById(d.policy, w.offerId) ?? { id: w.offerId, provider: w.provider, region: w.region, zone: w.zone, type: w.type, market: w.market } as SpotOffer;
    const r = await actuateSpot(d, 'cloud', w.host, offerArg(offer, d.policy)).catch(() => null);
    if (r?.status === 0 && lastJson(r).state === 'gone') absent.add(w.host);
  }
  if (!absent.size) return [];
  return withFleetLock(d, () => {
    const disk = readFleet(d.root);
    const rows = disk.workers.filter(w => absent.has(w.host) && open(w));
    for (const w of rows) {
      w.endedAt = w.launchedAt; w.costUsd = 0;
      event(d, { kind: 'failed-launch-settled', host: w.host, why: 'the cloud has no such machine' });
    }
    if (rows.length) saveFleetLocked(d, disk);
    return rows.map(w => w.host);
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
    fleet.preemptions.push({ host: w.host, at: rec.t, t: rec.t, seenAt: rec.seenAt, source: rec.source === 'seen' ? 'seen' : fact.source, timeSource: rec.source });
    unregisterBurstHost(d.root, w.host);    // no new pregate on it from this minute
    try { d.facts.retire(w.host); } catch { /* the going-away fact still drains it */ }
    if (w.state === 'ready') markReady(d.root, w.host, 'failed', `going away (${fact.source} · goneBy ${fact.goneBy})`, d.now);
    setState(w, 'draining', d.now, `notice ${fact.source}`);
    event(d, { kind: 'going-away', host: w.host, source: fact.source, goneBy: fact.goneBy });
  }
  if (cloudGone && fact.source.startsWith('cloud-api:') && /gone|terminated/.test(fact.source)) {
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
/** Every live spot worker: watcher notice (ssh) ⊕ cloud state → going-away fact ⊕ draining ⊕ out of the ready pool. */
export async function nodeWatch(d: SpotDeps, trigger: 'watch' | 'lease' = 'watch'): Promise<Out> {
  const { concurrency, deadlineS, writeReserveS } = d.policy.watch;
  const cutoff = performance.now() + (deadlineS - writeReserveS) * 1000;
  if (trigger === 'watch') {
    try { await settleFailedLaunches(d, loadFleet(d.root)); }
    catch (error) { event(d, { kind: 'failed-launch-settle-error', why: String(error).slice(0, 200) }); }
    try { for (const host of await d.releaseKeys?.() ?? []) event(d, { kind: 'keys-released', host }); }
    catch (error) { event(d, { kind: 'keys-release-error', why: String(error).slice(0, 200) }); }
  }
  const expired = new AbortController();
  const eligible = (w: SpotWorker) => live(w) && w.state !== 'launching' && !w.quarantineRetiring;
  const snapshot = loadFleet(d.root);
  // Lease observations are independent of registry down transitions (mass failures can hold those).
  const urgent = d.worldLedgerPath
    ? leaseReclaimHosts(d.worldLedgerPath, d.now, d.policy.watch.reclaimFailures, trigger)
    : new Set<string>();
  const priority = (w: SpotWorker) => w.market === 'spot' && urgent.has(w.host);
  const workers = snapshot.workers.filter(w => eligible(w) && (trigger === 'watch' || priority(w)))
    .sort((a, b) => Number(priority(b)) - Number(priority(a)));
  if (trigger === 'lease' && !workers.length) return { outcome: 'quiet', wrote: [], gone: [], unmeasured: [] };
  const unmeasured = new Set<string>();
  const off = spotOffDeclarations(d, snapshot);
  const beats = new Map<string, { heartbeat: number; ready: boolean }>();
  const observations = new Map<string, { fact: GoingAwayFact | null; cloudGone: boolean; running: boolean; resolved: ResolvedReclaimTime | null }>();
  let cursor = 0;
  const probe = async () => {
    while (!expired.signal.aborted && performance.now() < cutoff) {
      const w = workers[cursor++];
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
        const cloudFirst = w.transport !== 'gateway' && priority(w) && !!args;
        if (trigger === 'lease' && !args) { unmeasured.add(w.host); continue; }
        let fact = cloudFirst ? null : await readNotice();
        let resolved: ResolvedReclaimTime | null = fact ? { t: fact.noticeAt, seenAt: d.now.toISOString(), source: 'notice' } : null;
        let cloudGone = false;
        let running = false;
        if (!fact && args && performance.now() < cutoff && !expired.signal.aborted) {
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
        if (!expired.signal.aborted && performance.now() < cutoff) observations.set(w.host, { fact, cloudGone, running, resolved });
      } catch {
        // A failed probe leaves this worker in skipped and can be retried next tick.
      }
    }
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<void>(resolve => {
    timer = setTimeout(resolve, Math.max(0, cutoff - performance.now()));
  });
  try {
    await Promise.race([deadline, Promise.all(Array.from({ length: Math.min(concurrency, workers.length) }, probe))]);
  } finally {
    clearTimeout(timer);
    expired.abort();
  }

  const skipped = workers.filter(w => !observations.has(w.host)).map(w => w.host);
  for (const host of skipped) unmeasured.add(host);
  // Other nodes can update the fleet while probes are in flight: re-read and apply under the fleet lock — the same lock an
  // onboarding commit holds while it publishes and writes ready, so a preemption and a PASS never interleave.
  const dir = goingAwayDir(d);
  const wrote: string[] = []; const gone: string[] = [];
  let lockError: string | null = null;
  try {
    withFleetLock(d, () => {
      const fleet = readFleet(d.root);
      for (const w of fleet.workers.filter(eligible)) {
        const observation = observations.get(w.host);
        if (trigger === 'lease' && !observation) continue;
        const offAt = off.get(w.host);
        const previous = w.quarantineRunning;
        if (offAt && observation?.running && w.market === 'spot') {
          const seenAt = d.now.toISOString();
          const since = previous?.offAt === offAt ? previous.since : seenAt;
          w.quarantineRunning = { offAt, since, seenAt };
          if (since === seenAt) event(d, { kind: 'quarantine-running', host: w.host, offAt, since });
        } else delete w.quarantineRunning;
        const beat = beats.get(w.host);
        if (w.transport === 'gateway' && w.state === 'ready' && !observation?.fact) {
          if (beat?.ready && Number.isFinite(beat.heartbeat)) w.lastHeartbeat = beat.heartbeat;
          const p = (require('../kit/compute-grant/policy.js') as typeof import('../kit/compute-grant/policy.js')).loadGrantPolicy().spot!;
          if (beat?.ready === false || +d.now - (w.lastHeartbeat ?? 0) >= p.heartbeat * p.misses) {
            w.failureAt = d.now.toISOString();
            setState(w, 'failed', d.now, 'gateway heartbeat lost');
            event(d, { kind: 'gateway-lost', host: w.host, lastHeartbeat: w.lastHeartbeat });
          }
        }
        if (!observation) continue;
        const { fact, cloudGone, resolved } = observation;
        if (!fact) continue;
        const applied = applyReclaim(d, fleet, w, { fact, cloudGone, resolved });
        if (applied.wrote) wrote.push(w.host);
        if (applied.gone) gone.push(w.host);
      }
      fleet.preemptions = fleet.preemptions.filter(p => minutesBetween(d.now, preemptionTime(p) ?? d.now) <= 24 * 60);
      saveFleetLocked(d, fleet);
    });
  } catch (e) {
    // the fleet lock was not had in time: nothing applied this tick — the probe result is still recorded and the next tick retries
    lockError = e instanceof Error ? e.message : String(e);
    wrote.length = 0; gone.length = 0;
  }
  // Never acquire job locks under the fleet lock. Retry unacknowledged notices on later sweeps.
  if (!lockError && (d.stateRoot || d.conductorDir)) for (const [host, { fact }] of observations) {
    if (!fact || !['aws-instance-action', 'gcp-metadata'].includes(fact.source)) continue;
    const root = d.stateRoot ?? resolve(d.conductorDir!, '../..');
    if (spotDrain(root, host)?.signal === 'interrupt') await drainSpotJobs(root, host, +d.now);
  }
  const pruned = pruneGoingAway(dir, d.policy.goingAway.keepAfterGoneMin, d.now);
  const unapplied = lockError ? workers.filter(w => observations.has(w.host)).map(w => w.host) : [];
  const result = { wrote, gone, pruned, unmeasured: [...unmeasured], skipped: [...skipped, ...unapplied] };
  const report = { ...result, ...(lockError ? { lockError } : {}) };
  if (trigger === 'lease') event(d, { kind: 'lease-watch', ...report });
  else writeJson(join(dirOf(d), 'watch-last.json'), { ts: d.now.toISOString(), ...report });
  if (lockError) return { outcome: 'fail', error: lockError, ...result };
  const retagged = trigger === 'lease' ? [] : syncSpotRowTags(d);
  if (retagged.length) event(d, { kind: 'retag', hosts: retagged });
  return { outcome: wrote.length || gone.length ? 'notice' : 'quiet', ...result, ...(retagged.length ? { retagged } : {}) };
}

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
/** policy — the policy this wiring runs under (default: the checked-in file); the step clocks come from it. */
interface NodeContext { input?: { vars?: { stateRoot?: string; seatState?: string } }; policy?: SpotPolicy }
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
    const timer = setTimeout(stop, timeout); timer.unref();
    signal?.addEventListener('abort', stop, { once: true });
    if (signal?.aborted) stop();
  });
  const handSnapshot = (require('../kit/hand-spawn/converge-tick.js') as typeof import('../kit/hand-spawn/converge-tick.js')).convergeSnapshotPath(stateRoot);
  const t = (step: string) => spotStepTimeoutMs(step, policy);
  return {
    machineScale: { stateRoot, world: () => resourceFacts({ ledgerPath: resourceLedgerPath(stateRoot), fresh: true }) },
    lifecycleIdle: async host => (await import('./machine-trigger.js')).retireIdle(host, stateRoot, seatState),
    removeTailnet: async host => {
      const { liveTailnet, removeTailnetHost } = await import('./tailnet.js');
      await removeTailnetHost(await liveTailnet(), host);
    },
    handSnapshot,
    conductorDir: join(stateRoot, 'loop-agents', 'fleet-conductor'),
    launchHosts: () => hostsFor('ta-launch', { facts: resourceFacts({ fresh: true }) }),
    readyClock: () => new Date(), now: new Date(), root, seatState, stateRoot, policy, worldLedgerPath: resourceLedgerPath(stateRoot), readiness: { ssh: liveSsh },
    gateMirror: () => resolveGateRemoteSettings(getUserConfig().gateRemote).mirror,   // throws → the catch-up step fails (no silent skip)
    hqSha: () => {
      // the installed eln of this HQ (~/.local/share/elanous/install.json commit) — the commit every spot worker catches up to
      try { const c = (JSON.parse(readFileSync(join(homedir(), '.local', 'share', 'elanous', 'install.json'), 'utf8')) as { commit?: unknown }).commit; return typeof c === 'string' ? c : null; } catch { return null; }
    },
    spot: (step, host, offer) => run(process.env.ELANOUS_SPOT_ACTUATOR || DEFAULT_SPOT_ACTUATOR, [step, host, JSON.stringify(offer ?? {})], t(step)),
    spotAsync: (step, host, offer, signal) => runAsync(process.env.ELANOUS_SPOT_ACTUATOR || DEFAULT_SPOT_ACTUATOR, [step, host, JSON.stringify(offer ?? {})], t(step), signal),
    resAsync: (step, host, tag) => runAsync(process.env.ELANOUS_RES_ACTUATOR || DEFAULT_RES_ACTUATOR, [step, host, tag], step === 'signal' ? 30_000 : t(step)),
    res: (step, host, tag) => run(process.env.ELANOUS_RES_ACTUATOR || DEFAULT_RES_ACTUATOR, [step, host, tag], step === 'signal' ? 30_000 : t(step)),
    leases: () => loadLeasesStrict(root),
    meshPeers: () => meshPeersFromWorld(policy.meshPeerRoles),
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
    relayRoom: async () => {
      const relay = async (): Promise<{ slots: number; reason?: string }> => {
        const { liveRelayFree, liveRelayPinFacts } = await import('../llm/brain-relay/serve-facts.js');
        const { url, backend, why } = liveRelayPinFacts();
        if (!url || !backend) return { slots: 0, reason: why };
        // SPOT-AGY-RELAY: only the backend a spot's own key opens is room for a spot.
        const own = liveRelayPolicy().policy.spotKey?.backend;
        if (!own) return { slots: 0, reason: 'Spots have no brain key (hq_relay.spot_key is off)' };
        const { hqRelayToken } = await import('../llm/brain-relay/serve.js');
        const token = await hqRelayToken();
        if (!token) return { slots: 0, reason: 'Relay credentials unavailable' };
        const { BRAIN_RELAY_PATH } = await import('../llm/brain-relay/server.js');
        const res = await fetch(new URL(BRAIN_RELAY_PATH + '/status', url), { redirect: 'error',
          headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(policy.demand.relayStatusTimeoutMs) });
        if (!res.ok) return { slots: 0, reason: 'Relay status unavailable' };
        const status = await res.json() as { enabled: boolean; slots: ReturnType<import('../llm/brain-relay/admission.js').RelayAdmission['snapshot']> };
        return { slots: status.enabled ? liveRelayFree(status.slots.filter(s => s.backend === own)) : 0 };
      };
      const { directBrain } = await import('../kit/host-readiness/direct-brain.js');
      const { liveRelayHealth } = await import('../llm/brain-relay/serve-facts.js');
      const loadPerCpu = loadavg()[0]! / cpus().length;
      const health = { loadPerCpu: Math.round(loadPerCpu * 100) / 100, ...liveRelayHealth(Date.now() - policy.launchWhen.maxFactAgeMin * 60_000) };
      return { ...relayRoomOf({ loadPerCpu, loadMax: policy.demand.relayHqLoadPerCpuMax,
        direct: directBrain(resourceFacts().hosts), relay: await relay().catch(() => ({ slots: 0, reason: 'Relay status unavailable' })) }), health };
    },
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
    runRateUsd: () => {
      // the on-demand VMs running now (vm-roster snapshot · every provider the roster probes) — a stale snapshot = unknown
      const snap = readJson<{ ts?: string; vms?: Array<{ host: string; guardianHost?: string; status: string; hourlyUsd: number | null }> } | null>(join(root, 'vm-roster', 'snapshot.json'), null);
      if (!snap?.ts || minutesBetween(new Date(), new Date(snap.ts)) > policy.launchWhen.maxFactAgeMin) return null;
      // HOST-CLASS-FROM-LEDGER: the spot fleet's own workers (fleet.json) are not on-demand spend — never judged by the name
      const spots = new Set(readFleet(root).workers.map(w => w.host));
      return (snap.vms ?? []).filter(v => v.status === 'running' && !spots.has(v.guardianHost ?? v.host)).reduce((a, v) => a + (v.hourlyUsd ?? 0), 0);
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
    readinessReplace: () => { try { const g = liveReadinessGate(); return readinessReplaceOf(resourceFacts().hosts, g.done, g.contract ?? null, Date.now()); } catch { return null; } },
    placedBatches: completed => {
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
      return out;
    },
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
    releaseKeys: async () => (await import('../llm/brain-relay/spot-key.js')).releaseReturnedSpots(loadFleet(root)),
    keyRefusal: host => hqKeyRefusal(root, host),
    relay: liveRelayKit(root, stateRoot, policy),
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
export function liveRelayKit(root: string, stateRoot: string, policy: SpotPolicy): SpotRelayKit {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fc = require('../kit/fleet-conductor/graph-nodes.js') as typeof import('../kit/fleet-conductor/graph-nodes.js');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const facts = require('../llm/brain-relay/serve-facts.js') as typeof import('../llm/brain-relay/serve-facts.js');
  const SAFE = /^[A-Za-z0-9._-]+$/;
  const pathEnv = 'export PATH="$HOME/.local/share/elanous/bin:$HOME/.bun/bin:$PATH"';
  const ssh = (host: string, script: string) => {
    const fp = fc.loadFleetConductorPolicy();
    const r = spawnSync(fp.placement.sshArgv[0]!, [...fp.placement.sshArgv.slice(1), host, `${pathEnv}\n${script}`], { encoding: 'utf8', timeout: fp.placement.readTimeoutSec * 1000 });
    return { status: r.status, text: `${r.stderr ?? ''}${r.stdout ?? ''}`.trim().slice(0, 160) };
  };
  return {
    hqUrl: () => {
      let text: string | null = null;
      try { text = readFileSync(join(stateRoot, 'brain-relay', 'url'), 'utf8'); } catch { /* none serving */ }
      return facts.readRelayUrl(text, pid => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } });
    },
    writeUrl: async (host, url) => {
      if (!SAFE.test(host)) return { ok: false, detail: 'unsafe host' };
      const r = ssh(host, `eln brain relay set-url ${shellQuote(url)}`);
      return { ok: r.status === 0, detail: r.text };
    },
    renew: async (host) => {
      if (!SAFE.test(host)) return { ok: false, detail: 'unsafe host' };
      const refused = hqKeyRefusal(root, host);
      if (refused) return { ok: false, detail: refused };
      const [bin, ...args] = fc.loadFleetConductorPolicy().missionDoor.leaseArgv;
      if (spawnSync(bin!, args.map(a => (a === '{host}' ? host : a)), { stdio: 'ignore', timeout: 60_000 }).status === 0) return { ok: true, detail: 'renewed' };
      return issueHqKeys(root, host, policy.onboard.hand?.relayLeases ?? []);
    },
    status: async (host) => {
      if (!SAFE.test(host)) return { ok: false, detail: 'unsafe host' };
      const r = ssh(host, 'eln brain relay status --json >/dev/null');
      return r.status === 0 ? { ok: true, detail: 'ok' } : { ok: false, ...(r.status === 2 ? { missing: 'url' as const } : r.status === 3 ? { missing: 'token' as const } : {}), detail: r.text };
    },
    notice: async (host) => {
      if (!SAFE.test(host)) return { ok: false, detail: 'unsafe host' };
      // A spot's key opens the brain only. HQ reads this spot's notice itself on every watch tick.
      if (isSpot(root, host)) return { ok: true, detail: 'read by the watch' };
      const r = ssh(host, `timeout 20 bash ~/.elanous/spot/spot-notice-watch.sh ${host} test test`);
      return { ok: r.status === 0, detail: r.text || `exit ${r.status}` };
    },
  };
}

// Graph nodes run in separate processes. Watch the committed event stream only while admitting workers.
export function subscribeSpotBudget(stateRoot: string, policy: SpotPolicy) {
  const dir = opsCacheDir(stateRoot);
  mkdirSync(dir, { recursive: true });
  const refresh = () => {
    try {
      invalidateOpsValues();
      const next = loadSpotPolicy(undefined, stateRoot);
      policy.budget = next.budget;
      policy.fleet.floorDailyCapUsd = next.fleet.floorDailyCapUsd;
    } catch {
      policy.budget = { ...policy.budget, monthlyKrw: 0, stageDailyCapUsd: 0 };
      policy.fleet.floorDailyCapUsd = 0;
    }
  };
  const watcher = watch(dir, (_, file) => { if (!file || file === 'changes.jsonl') refresh(); });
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
      const stop = d.machineScale && subscribeSpotBudget(d.machineScale.stateRoot, d.policy);
      try { return await (command === 'guard' ? nodeGuard(d) : nodeLaunch(d)); }
      finally { stop?.(); }
    }
    case 'decide': return nodeDecide(d);
    case 'join': return nodeJoin(d);
    case 'onboard': return nodeOnboard(d);
    case 'retire': return nodeRetire(d);
    case 'report': return nodeReport(d, path);
    case 'status': return nodeStatus(d);
    case 'stepdown': return nodeStepdown(d);
    case 'watch': return nodeWatch(d);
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
      const pick = host ? undefined : d.policy.drillOffer;
      if (!pick) return { outcome: 'error', error: `unknown offer ${host}` };
      const l = await nodeLaunch(d, pick); if (l.outcome !== 'ok') return l;
      const j = await nodeJoin(d, String(l.host)); if (j.outcome !== 'ok') return { ...j, launch: l };
      return { ...(await nodeOnboard(d, String(l.host))), launch: l, join: j };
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

if (import.meta.main) void (async () => {
  try {
    const p = process.env.ELANOUS_GRAPH_CONTEXT;
    const ctx = p && existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) as NodeContext : {};
    const cmd = process.argv[2] ?? '';
    const d = liveDeps(ctx);
    console.log(JSON.stringify(cmd.startsWith('drill-') ? await runDrill(cmd, d, process.argv[3])
      : cmd === 'hand-lease' || cmd === 'hand-proof' ? await nodeHand(d, cmd, process.argv[3] ?? '', process.argv[4])
      : await runSpotNode(cmd, d)));
  } catch (error) {
    console.log(JSON.stringify({ outcome: 'error', error: error instanceof Error ? error.message : String(error) }));
    process.exitCode = 1;
  }
})();
