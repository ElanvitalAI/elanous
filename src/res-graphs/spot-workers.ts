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
 *                         stock) → next offer · spot out → on-demand offer within budget · meter row (cloud-meter.jsonl · source guardian-spot)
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
import { execFile, spawnSync } from 'node:child_process';
import { acquireLockAsync, withFileLockSync } from '../storage/file-lock.js';
import { spawnElanousSync } from '../instance/spawn-elanous';
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { cpus, homedir, loadavg } from 'node:os';
import { liveSsh, liveWriteRows, originTipEpoch, sweepReadiness, type SshPort } from '../kit/host-readiness/live.js';
import { liveReadinessGate, loadReadinessPolicy } from '../kit/host-readiness/index.js';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { withOpsValues } from '../kit/ops-values/reader.js';
import { loadLeases, markReady, resRoot, unregisterBurstHost, type Lease } from './burst.js';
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
import { proofRequestPath, repairDepth, type SpotProofRequest } from '../kit/fleet-conductor/spot-proof.js';
import { hostsFor, newWorkHold, PURPOSE_ROLE } from '../kit/resource-facts/route.js';
import { hostRoom } from '../kit/stage-slots/index.js';
import { liveLaneHosts, liveStageSlotsPolicy, withGuardianHeadroom } from '../kit/stage-slots/live.js';
import { spotTailnetIdentity } from '../kit/resource-facts/spot-tailnet.js';
import { meshPeersFromWorld, parseWorkerMeshPolicy, WORKER_MESH_POLICY_PATH } from './worker-mesh.js';
import { loadOnboardLedger, onboardHostAsync, type OnboardDeps, type OnboardOutcome, type OnboardRegister } from './onboard-door.js';
import { kitJevAsk, monthSpendUsd, type JevAsk } from './vm-autoscale.js';
import { resolveGateRemoteSettings } from '../self-implement/gate-remote.js';
import { getUserConfig } from '../user-config/read.js';
import { kstDay, loadVmRosterPolicy, parseWorkSignal } from './vm-roster.js';
import { readResourceLedgerShared, recordWorldEventsWith, resourceLedgerPath } from '../resource-ledger/resource-ledger.js';
import { foldWorld } from '../resource-ledger/world-registry.js';
import type { WorldOnDemandReviewEvent } from '../resource-ledger/world-ledger-events.js';

export { meshPeersFromWorld } from './worker-mesh.js';

const HERE = dirname(fileURLToPath(import.meta.url));
export const spotPolicyPath = (repo = resolve(HERE, '..', '..')): string => join(repo, WORKER_MESH_POLICY_PATH);
const DEFAULT_SPOT_ACTUATOR = join(HERE, '..', '..', 'scripts', 'res', 'spot-actuator.sh');
const DEFAULT_RES_ACTUATOR = join(HERE, '..', '..', 'scripts', 'res', 'res-actuator.sh');

// ── policy ──────────────────────────────────────────────────────────────────────────────────────────────────────────
export interface SpotOffer {
  id: string; provider: 'aws' | 'gcp'; market: 'spot' | 'on-demand'; region: string; zone: string; type: string;
  imageFamily: string; subnet: string | null; maxHourlyUsd: number; memGb?: number;
}
export type SpotPhase = 'hq_on_cloud' | 'hq_local';
export interface DecisionCard { key: string; title: string; category: string; s: string; c: string; pendingQuestion: string; options: string[]; recommend: string; why: string }
export interface StepdownStep { step: number; onDemandWorkersMax: number; spotFloor: number; spotMax: number }
export interface StepdownPlan { approvedBy: string; steps: StepdownStep[]; kpi: { landedRatioMin: number; waitRiseMax: number; stages: string[]; flatH: number; localLoadPerCpuMax: number }; drain: { quietChecks: number; maxWaitMin: number } }
export interface SpotPolicy {
  watch: { concurrency: number; deadlineS: number; writeReserveS: number };
  launchWhen: { autoscaleDir: string; requireOnDemandPoolExhausted: boolean; maxFactAgeMin: number };
  /** demand → how many spot workers (the guardian's stage-slots · stages in priority order · only stages that are on count) */
  demand: { relayStatusTimeoutMs: number; waitPerSlotTarget: number; slotsPerWorker: number; drainTargetMin: number; gateTime: { windowH: number; fallbackMin: number }; stages: Array<{ stage: string; on: boolean; blocked: string[] }>; deskAskMaxAgeMin: number;
    /** SPOT-WANT-FROM-QUEUE-DEPTH: read the desk's queue-depth need (reason.needSlots) instead of its step-capped ask · absent = false */
    deskNeedFromQueue: boolean };
  /** the federation phase (대표 12-04 07:11): HQ on a paid cloud VM (the HQ-move special case) vs HQ back on a local host */
  phases: Record<SpotPhase, { minWorkers: number; spotFirst: boolean }>;
  /** 대표 decision cards raised once when the phase turns hq_local (stop the cloud HQ · delete replaced disks) */
  hqLocalCards: DecisionCard[];
  /** the approved step-down (대표 12-04 07:15): on-demand workers out, spot by demand, KPI-gated steps · null = no plan */
  stepdown: StepdownPlan | null;
  /** the 30-min status line to the coordinator (spot count · $/h vs on-demand · landed/h vs before) */
  report: { from: string; to: string; everyMin: number; landedBaselineH: number };
  fleet: { minWorkers: number; floorDailyCapUsd: number; maxWorkers: number; idleLoadPerCpuMax: number; idleMin: number; quarantineRunningMin: number; maxLifeH: number; joinTimeoutMin: number; zombieBusyLoadPerCpu: number; zombieRespectPlaced: boolean; idleWhenUnplaced: boolean };
  scaleUp: { stepMax: number; failureBackoffMin: number };
  massPreemption: { count: number; hostCount: number; windowMin: number; holdMin: number };
  price: { spikeRatio: number; onDemandFallback: boolean; zoneCooloffH: number };
  budget: { monthlyKrw: number; krwPerUsd: number; horizonH: number; burstFile: string | null; stageDailyCapUsd: number };
  offers: SpotOffer[];
  drillOffer: SpotOffer;
  /** same-shape spot for an on-demand host being replaced (대표 12-04 07:02) — launched by id, never by demand */
  replaceOffers: SpotOffer[];
  providers: { joinKeySecret: string; tailnetTag: string; sshKey: string; aptPackages: string[]; repoSubdir: string; joinBucket: string; joinRegion: string; aws: { node: { version: string; url: string; sha256: string; target: string; apt: string[] }; keyName: string; securityGroup: string; user: string }; gcp: { project: string; impersonate: string; user: string; diskGb: number } };
  /** worker mesh = the world registry's healthy, non-HQ hosts holding any of these roles (no host literal in the policy) */
  meshPeerRoles: string[];
  /** SPOT-IMPLEMENT-ROLE: `hand` in registerRoles is written only after one real fleet capsule PASSed on a worker of the same image
   *  family (proof file) and the brain key is leased to the host (`eln secret lease` ids) — resource-onboard-verify-first */
  onboard: { gateRamHeadroomGb?: number; smokeTests: string[]; taskBudgetS: TaskBudgetS; registerRoles: string[]; registerTags: string[]; billingTag: boolean; hand: { role: string; proofDir: string; secretLeases: string[]; relayLeases: string[] } | null; catchupSourceDir: string | null };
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
  const o = rec(v, w);
  const provider = str(o, 'provider', w); const market = str(o, 'market', w);
  if (provider !== 'aws' && provider !== 'gcp') fail(`${w}.provider must be aws|gcp`);
  if (market !== 'spot' && market !== 'on-demand') fail(`${w}.market must be spot|on-demand`);
  if (provider === 'aws' && typeof o.subnet !== 'string') fail(`${w}.subnet is required for aws`);
  return { id: str(o, 'id', w), provider: provider as SpotOffer['provider'], market: market as SpotOffer['market'], region: str(o, 'region', w), zone: str(o, 'zone', w),
    memGb: o.mem_gb === undefined ? undefined : num(o, 'mem_gb', w, true), type: str(o, 'type', w), imageFamily: str(o, 'image_family', w), subnet: typeof o.subnet === 'string' ? o.subnet : null, maxHourlyUsd: num(o, 'max_hourly_usd', w, true) };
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
  const su = rec(d.scale_up, 'scale_up');
  const maxWorkers = Math.floor(num(fl, 'max_workers', 'fleet'));
  const mp = rec(d.mass_preemption, 'mass_preemption'); const pr = rec(d.price, 'price'); const b = rec(d.budget, 'budget');
  const pv = rec(d.providers, 'providers'); const aws = rec(pv.aws, 'providers.aws'); const gcp = rec(pv.gcp, 'providers.gcp');
  const { joinKeySecret, tailnetTag } = spotTailnetIdentity(pv);
  const pin = rec(aws.node, 'providers.aws.node');
  const node = { apt: strList(pin.apt, 'providers.aws.node.apt'), version: str(pin, 'version', 'providers.aws.node'), url: str(pin, 'url', 'providers.aws.node'),
    sha256: str(pin, 'sha256', 'providers.aws.node'), target: str(pin, 'target', 'providers.aws.node') };
  if (!/^v\d+\.\d+\.\d+$/.test(node.version) || !/^[a-f0-9]{64}$/.test(node.sha256)
    || !node.url.startsWith('https://') || !node.url.endsWith('/node-' + node.version + '-linux-arm64.tar.xz')
    || !/^\/(?:[\w-]+\/)+node$/.test(node.target)) fail('invalid providers.aws.node pin');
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
  const mesh = parseWorkerMeshPolicy(d.mesh_peers);
  const watch = rec(d.watch, 'watch');
  const concurrency = num(watch, 'concurrency', 'watch', true);
  const deadlineS = num(watch, 'deadline_s', 'watch', true);
  const writeReserveS = num(watch, 'write_reserve_s', 'watch', true);
  if (!Number.isSafeInteger(concurrency)) fail('watch.concurrency must be a positive integer');
  if (writeReserveS >= deadlineS) fail('watch.write_reserve_s must be less than watch.deadline_s');
  return {
    watch: { concurrency, deadlineS, writeReserveS },
    launchWhen: { autoscaleDir: str(lw, 'autoscale_dir', 'launch_when'), requireOnDemandPoolExhausted: bool(lw, 'require_on_demand_pool_exhausted', 'launch_when'), maxFactAgeMin: num(lw, 'max_fact_age_min', 'launch_when', true) },
    fleet: { minWorkers: num(fl, 'min_workers', 'fleet'), floorDailyCapUsd: num(fl, 'floor_daily_cap_usd', 'fleet'), maxWorkers, idleLoadPerCpuMax: num(idle, 'load_per_cpu_max', 'fleet.idle'),
      idleMin: num(idle, 'idle_min', 'fleet.idle', true), quarantineRunningMin: num(fl, 'quarantine_running_min', 'fleet', true), maxLifeH: num(fl, 'max_life_h', 'fleet', true), joinTimeoutMin: num(fl, 'join_timeout_min', 'fleet', true),
      // fleet.zombie absent (older fixture policies) = the idle line and placed batches respected — never a looser zombie kill
      zombieBusyLoadPerCpu: fl.zombie === undefined ? num(idle, 'load_per_cpu_max', 'fleet.idle') : num(rec(fl.zombie, 'fleet.zombie'), 'busy_load_per_cpu', 'fleet.zombie'),
      zombieRespectPlaced: fl.zombie === undefined ? true : bool(rec(fl.zombie, 'fleet.zombie'), 'respect_placed_batches', 'fleet.zombie'),
      // SPOT-IDLE-NO-PLACEMENT: absent = false (older fixture policies keep the load-only idle clock)
      idleWhenUnplaced: idle.when_unplaced === undefined ? false : bool(idle, 'when_unplaced', 'fleet.idle') },
    scaleUp: { stepMax: Math.min(maxWorkers, Math.max(1, Math.floor(num(su, 'step_max', 'scale_up', true)))), failureBackoffMin: num(su, 'failure_backoff_min', 'scale_up', true) },
    demand: { relayStatusTimeoutMs: Math.max(1, Math.floor(num(dm, 'relay_status_timeout_ms', 'demand', true))),
      waitPerSlotTarget: num(dm, 'wait_per_slot_target', 'demand'), slotsPerWorker: Math.max(1, Math.floor(num(dm, 'slots_per_worker', 'demand', true))), drainTargetMin: num(dm, 'drain_target_min', 'demand', true),
      gateTime: { windowH: num(rec(dm.gate_time, 'demand.gate_time'), 'window_h', 'demand.gate_time', true), fallbackMin: num(rec(dm.gate_time, 'demand.gate_time'), 'fallback_min', 'demand.gate_time', true) }, stages,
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
    price: { spikeRatio: num(pr, 'spike_ratio', 'price', true), onDemandFallback: bool(pr, 'on_demand_fallback', 'price'), zoneCooloffH: num(pr, 'zone_cooloff_h', 'price', true) },
    budget: { monthlyKrw: num(b, 'monthly_krw', 'budget', true), krwPerUsd: num(b, 'krw_per_usd', 'budget', true), horizonH: num(b, 'horizon_h', 'budget'), stageDailyCapUsd: num(b, 'stage_daily_cap_usd', 'budget', true),
      burstFile: b.burst_file === undefined ? null : str(b, 'burst_file', 'budget') },
    offers, drillOffer: offerOf(d.drill_offer, 'drill_offer'),
    replaceOffers: (Array.isArray(d.replace_offers) ? d.replace_offers as unknown[] : []).map((o, i) => offerOf(o, `replace_offers[${i}]`)),
    providers: { joinKeySecret, tailnetTag, sshKey: str(pv, 'ssh_key', 'providers'), aptPackages: pv.apt_packages === undefined ? [] : strList(pv.apt_packages, 'providers.apt_packages'), repoSubdir: str(pv, 'repo_subdir', 'providers'), joinBucket: str(pv, 'join_bucket', 'providers'), joinRegion: str(pv, 'join_region', 'providers'), aws: { node, keyName: str(aws, 'key_name', 'providers.aws'), securityGroup: str(aws, 'security_group', 'providers.aws'), user: str(aws, 'user', 'providers.aws') },
      gcp: { project: str(gcp, 'project', 'providers.gcp'), impersonate: str(gcp, 'impersonate', 'providers.gcp'), user: str(gcp, 'user', 'providers.gcp'), diskGb: num(gcp, 'disk_gb', 'providers.gcp', true) } },
    meshPeerRoles: [...mesh.world_roles],
    onboard: { gateRamHeadroomGb: num(ob, 'gate_ram_headroom_gb', 'onboard'), smokeTests: strList(ob.smoke_tests, 'onboard.smoke_tests'), taskBudgetS: taskBudgetOf(rec(ob.task_budget_s, 'onboard.task_budget_s')), registerRoles: strList(ob.register_roles, 'onboard.register_roles'),
      registerTags: ob.register_tags === undefined ? [] : strList(ob.register_tags, 'onboard.register_tags'),
      billingTag: ob.billing_tag === undefined ? false : bool(ob, 'billing_tag', 'onboard'),
      catchupSourceDir: ob.catchup_source_dir === undefined ? null : str(ob, 'catchup_source_dir', 'onboard'),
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
export function loadSpotPolicy(path = spotPolicyPath()): SpotPolicy { return parseSpotPolicy(readFileSync(path, 'utf8'), path); }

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
const SPOT_STEP_TIMEOUT_MS: Readonly<Record<string, number>> = { quota: 120_000, version: 900_000, price: 60_000, launch: 480_000, join: 900_000, notice: 20_000, cloud: 60_000, terminate: 450_000, simulate: 30_000, list: 60_000 };
/** How long the guardian waits for one actuator step — smoke/task from the policy budget, the rest from the actuator's own waits. */
export function spotStepTimeoutMs(step: string, pol: Pick<SpotPolicy, 'onboard'>): number {
  return step === 'smoke' || step === 'task' ? taskTimeoutMs(pol) : SPOT_STEP_TIMEOUT_MS[step] ?? 120_000;
}
/** The smoke/task actuator argument: repo ⊕ tests ⊕ the phase budgets the script must obey. */
export function taskArg(pol: SpotPolicy, tests: readonly string[]): Record<string, unknown> {
  const b = pol.onboard.taskBudgetS;
  return { repoDir: workerRepoDir(pol), tests: [...tests], budget: { fetchS: b.fetch, installS: b.install, testS: b.test } };
}
export function offerArg(o: SpotOffer, pol: SpotPolicy, maxPriceUsd?: number): Record<string, unknown> {
  const p = o.provider === 'aws' ? pol.providers.aws : pol.providers.gcp;
  return { ...o, ...(o.provider === 'aws' ? { node: pol.providers.aws.node, keyName: pol.providers.aws.keyName, securityGroup: pol.providers.aws.securityGroup }
    : { project: pol.providers.gcp.project, impersonate: pol.providers.gcp.impersonate, diskGb: pol.providers.gcp.diskGb }),
    user: p.user, sshKey: pol.providers.sshKey,
    aptPackages: o.provider === 'aws' ? [...pol.providers.aptPackages, ...pol.providers.aws.node.apt] : pol.providers.aptPackages,
    joinKeySecret: pol.providers.joinKeySecret, tailnetTag: pol.providers.tailnetTag,
    joinBucket: pol.providers.joinBucket, joinRegion: pol.providers.joinRegion, repoDir: workerRepoDir(pol), ...(maxPriceUsd !== undefined ? { maxPriceUsd: String(maxPriceUsd) } : {}) };
}

// ── the fleet ledger ────────────────────────────────────────────────────────────────────────────────────────────────
export type SpotState = 'launching' | 'joining' | 'onboarding' | 'ready' | 'draining' | 'gone' | 'failed' | 'retired';
export const LIVE_SPOT: readonly SpotState[] = ['launching', 'joining', 'onboarding', 'ready', 'draining'];
export interface SpotWorker {
  stage?: string; burstDraining?: true;
  host: string; offerId: string; provider: SpotOffer['provider']; market: SpotOffer['market']; region: string; zone: string; type: string;
  instanceId: string | null; publicIp: string | null; tailnetIp: string | null; hourlyUsd: number;
  state: SpotState; launchedAt: string; stateAt: string; why?: string; failureAt?: string; quota?: { pool: string; units: number };
  notice?: GoingAwayFact; endedAt?: string; costUsd?: number;
  /** first window this ready worker was seen idle (no load · no lease) — cleared when busy */
  idleSince?: string;
  /** Expansion clock, independent of the load-based retirement clock. */
  lastBusyAt?: string;
  lastDeskObservationAt?: string;
  deskUnmeasured?: true;
  /** Consecutive running observations during one explicit off declaration. */
  quarantineRunning?: { offAt: string; since: string; seenAt: string };
  /** An initiated retirement owns cleanup, even if the cloud instance has disappeared. */
  quarantineRetiring?: true;
  /** the world-registry roles written at onboarding (SPOT-IMPLEMENT-ROLE: hand only after the image's capsule proof) ⊕ cpus seen */
  roles?: string[]; ncpu?: number; ramGiB?: number;
}
export type ReclaimTimeSource = 'cloud' | 'notice' | 'seen';
export interface ResolvedReclaimTime { t: string; seenAt: string; source: ReclaimTimeSource }
export interface SpotPreemption { host: string; at?: string; t?: string; seenAt?: string; source: string; timeSource?: ReclaimTimeSource }
export interface SpotFleet { workers: SpotWorker[]; preemptions: SpotPreemption[]; lastLaunchAt: string | null; massHoldUntil?: string | null }
export const emptyFleet = (): SpotFleet => ({ workers: [], preemptions: [], lastLaunchAt: null, massHoldUntil: null });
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
  /** SPOT-ZOMBIE-BUSY: fleet-conductor batches in state placed per host · null/absent = unread (a zombie is then judged by load only) */
  placed?: Record<string, number> | null;
  /** SPOT-IDLE-NO-PLACEMENT: gate-desk jobs running per host · null/absent = unread (retirement can still use load) */
  desk?: Record<string, number> | null;
  deskCompletedAt?: Record<string, string>;
  deskQueued?: number;
}
export interface SpotCandidate { action: 'launch' | 'retire'; host: string | null; allowed: boolean; deny?: string; why: string; quarantine?: true }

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

export type StageSlots = { at?: string; stages?: Record<string, { cap?: number; requestedCap?: number; localRoom?: number; localUnknown?: true; queueDepth?: number; room?: number; waitP50Min?: number | null; signalAgeMin?: number; blocked?: string | null; kpi?: { waitPerSlot?: number | null } }> } | null;
interface ForecastRow { stage: string; forecast: number; servable: number; workers: number; reason?: string }
export interface SpotDemand { snapshotUnreadable?: boolean; fleetWant?: number; plan?: ForecastRow[]; repairs?: number; repairWorkers?: number; extra: number; why: string; stageLocal?: true; hold?: true; tscDemand?: true; minMemGb?: number; desk?: DeskAsk }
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
    if ((noCandidate || wanted > req.slots) && (!needAskedAt || req.at < needAskedAt)) needAskedAt = req.at;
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
/** On-demand workers the plan may stop: running · in the host table · not protected · not the HQ · not spot · not azure (windows proofs). */
export function onDemandWorkers(vms: readonly OnDemandVm[], hqHosts: readonly string[]): OnDemandVm[] {
  return vms.filter(v => v.status === 'running' && v.inMap && !v.protect && v.provider !== 'azure' && !hqHosts.includes(v.host) && !v.host.startsWith('spot-'))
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
export function spotMonthUsd(fleet: SpotFleet, now: Date): number {
  const month = kstDay(now).slice(0, 7);
  return fleet.workers.filter(w => kstDay(new Date(w.launchedAt)).slice(0, 7) === month)
    .reduce((a, w) => a + (live(w) ? w.hourlyUsd * Math.max(0, minutesBetween(now, parseTs(w.launchedAt) ?? now)) / 60 : (w.costUsd ?? 0)), 0);
}

function activeLease(leases: readonly Lease[], host: string, now: Date): Lease | null {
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
/** The hold reason for one offer under per-scope holds (null = open). */
export function offerHold(o: Pick<SpotOffer, 'provider' | 'region'>, scopes: ReadonlyMap<string, string>): string | null {
  return scopes.get('*') ?? scopes.get(`${o.provider}/${o.region}`) ?? null;
}

// Keep occupied and in-flight reservations
// first, then reuse spare ready workers without changing registration or hand proof.
function stageReservations(fleet: SpotFleet, facts: SpotFacts, pol: SpotPolicy, now: Date) {
  const remaining = new Map(facts.demand?.plan?.map(r => [r.stage, r.workers]));
  const reserved = new Map<SpotWorker, string>();
  const spare: SpotWorker[] = [];
  let occupied = 0;
  const claim = (w: SpotWorker, stage = w.stage) => {
    const need = stage && remaining.get(stage);
    if (!stage || !need) return false;
    remaining.set(stage, need - 1);
    reserved.set(w, stage);
    return true;
  };
  for (const w of fleet.workers.filter(live)) {
    const free = w.state === 'ready' && !w.quarantineRetiring && w.stage !== 'drill'
      && !activeLease(facts.leases, w.host, now) && !facts.placed?.[w.host] && !facts.desk?.[w.host]
      && ((facts.load[w.host] ?? Infinity) < pol.fleet.idleLoadPerCpuMax ||
        (pol.fleet.idleWhenUnplaced && facts.placed != null && facts.desk != null));
    if (free) spare.push(w);
    else if (!claim(w)) occupied++;
  }
  // Keep existing commitments (including a warming proof worker). Reassignment needs current capability.
  const canReuse = (w: SpotWorker, stage: string) => {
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
  const readyBase = fleet.workers.filter(w => w.state === 'ready' && (!askedAt || (parseTs(w.stateAt) ?? now) <= askedAt)).length;
  const count = fleet.workers.filter(live).length;
  const pressure = autoscale?.pressureOn && autoscale.sustained && !(pol.launchWhen.requireOnDemandPoolExhausted && autoscale.onDemandStartAllowed);
  const pressureTarget = pressure && !facts.demand?.snapshotUnreadable ? count + 1 : 0;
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
        ...facts.leases.filter(lease => lease.host === worker.host && lease.startedAt)
          .map(lease => parseTs(lease.stoppedAt ?? lease.endsAt)),
      ];
      for (const completed of ended) {
        if (completed && completed <= at && completed > (parseTs(worker.lastBusyAt) ?? previous)) {
          worker.lastBusyAt = completed.toISOString();
        }
      }
    }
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

/** Candidates and guards, with observation clocks persisted on the fleet ledger. */
export function guardSpot(fleet: SpotFleet, facts: SpotFacts, pol: SpotPolicy, now: Date): SpotCandidate[] {
  observeExpansionWork(fleet, facts, pol, now);
  const out: SpotCandidate[] = [];
  const a0 = facts.autoscale;
  const count = fleet.workers.filter(live).length;
  const allocation = facts.demand?.plan && stageReservations(fleet, facts, pol, now);
  const inspection = scaleUpInspection(fleet, facts, pol, now, allocation);
  const target = inspection.want;
  if (allocation) for (const [worker, stage] of allocation.reserved) worker.stage = stage;
  let liveN = count;
  // budget pace breach → shrink above the floor: the newest ready worker without a lease goes (the floor is the approved pilot,
  // held by its own daily cap — the lever under it is the on-demand VMs, which the report names)
  const assigned = (host: string) => (facts.placed?.[host] ?? 0) > 0 || (facts.desk?.[host] ?? 0) > 0;
  const pace = paceUsd(facts, fleet);
  if (pace !== null && pace > budgetUsd(pol) && count > pol.fleet.minWorkers) {
    const newest = fleet.workers.filter(w => w.state === 'ready' && !assigned(w.host) && !activeLease(facts.leases, w.host, now)).sort((x, y) => y.launchedAt.localeCompare(x.launchedAt))[0];
    if (newest) { out.push({ action: 'retire', host: newest.host, allowed: true, why: `budget pace $${pace.toFixed(0)} > $${budgetUsd(pol).toFixed(0)} (월 ${pol.budget.monthlyKrw}원) — shrink` }); liveN -= 1; }
  }
  // retire side first: a ledger row that must end
  for (const w of fleet.workers) {
    if (w.state === 'failed' && !w.endedAt) out.push({ action: 'retire', host: w.host, allowed: true, why: 'failed launch or verification needs cleanup' });
    if (!live(w)) continue;
    const age = minutesBetween(now, parseTs(w.launchedAt) ?? now);
    const lease = activeLease(facts.leases, w.host, now);
    if (w.state === 'draining') {
      const goneBy = parseTs(w.notice?.goneBy);
      if (w.burstDraining && (lease || assigned(w.host))) continue;
      if (w.burstDraining || (goneBy && goneBy <= now)) out.push({ action: 'retire', host: w.host, allowed: true, why: `drained (goneBy ${w.notice?.goneBy ?? 'now'})` });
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
    // SPOT-LIFE-RETIRE-BUSY: max_life_h and the zombie rule wait only for the lease to end — load (desk jobs · a busy sample) never
    // keeps a spot past its life (12-06: two spots billed 5 days busy) · never mid-lease
    let zombie = Array.isArray(facts.worldHosts) && !facts.worldHosts.includes(w.host);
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
    if (!lease && (old || zombie)) {
      delete w.idleSince; liveN -= 1;
      out.push({ action: 'retire', host: w.host, allowed: true, why: zombie ? `zombie · ready in the fleet ledger · absent from the world registry · age ${Math.round(age / 60)}h`
        : `life ${Math.round(age / 60)}h ≥ ${pol.fleet.maxLifeH}h · no lease${idle ? ' · idle' : ' · busy'}` });
      continue;
    }
    if (!idle) { delete w.idleSince; continue; }
    w.idleSince ??= now.toISOString();
    const completed = parseTs(facts.deskCompletedAt?.[w.host]);
    if (completed && completed > (parseTs(w.idleSince) ?? now)) w.idleSince = completed.toISOString();
    const idleFor = minutesBetween(now, parseTs(w.idleSince) ?? now);
    if (idleFor >= pol.fleet.idleMin && liveN > target && !allocation?.reserved.has(w)) { liveN -= 1; out.push({ action: 'retire', host: w.host, allowed: true, why: `idle ${Math.round(idleFor)}/${pol.fleet.idleMin} min${unplaced && !(lpc !== null && lpc !== undefined && lpc < pol.fleet.idleLoadPerCpuMax) ? ' (no batch · no desk job)' : ''} · live ${count} · want ${target}` }); }
  }
  // A reserved worker already covers part of the plan. Only unreserved idle capacity blocks expansion.
  const idleSpot = count >= pol.fleet.minWorkers ? fleet.workers.find(w => !allocation?.reserved.has(w) && !allocation?.incompatible.has(w) && idleForExpansion(w, facts, pol, now)) : undefined;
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
  const cooling = fleet.workers.some(w => {
    const failure = w.failureAt ?? (w.state === 'failed' && !w.why?.startsWith('stock miss:') ? w.stateAt : undefined);
    return failure && minutesBetween(now, parseTs(failure) ?? now) < pol.scaleUp.failureBackoffMin;
  });
  const spent = facts.monthSpendUsd + (facts.spotMonthUsd ?? 0) + liveSpendUsd(fleet, pol.budget.horizonH);
  const cheapest = Math.min(...pol.offers.map(o => o.maxHourlyUsd));
  const floorDay = (liveHourly(fleet) + cheapest) * 24;
  deny = cooling ? `failed launch backoff (${pol.scaleUp.failureBackoffMin}분)`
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
  /** live spot workers per zone · zones preempted within price.zone_cooloff_h (12-04 live: both pilots in 2c went together) */
  liveByZone?: Record<string, number>; preemptedZones?: ReadonlySet<string>;
  /** the cloud's spot placement score per offer id (1–10 · higher = more spare capacity) · absent = unknown (ranks after known) */
  scores?: Record<string, number | null>; tscFloorGb?: number }):
  { usable: Array<{ offer: SpotOffer; hourlyUsd: number }>; skipped: Array<{ id: string; why: string }> } {
  const usable: Array<{ offer: SpotOffer; hourlyUsd: number }> = []; const skipped: Array<{ id: string; why: string }> = [];
  for (const o of pol.offers) {
    if (o.market === 'on-demand' && !pol.price.onDemandFallback) { skipped.push({ id: o.id, why: 'on-demand fallback off' }); continue; }
    const heldWhy = o.market !== 'spot' ? null : input.heldScopes ? offerHold(o, input.heldScopes) : input.hold;
    if (heldWhy) { skipped.push({ id: o.id, why: heldWhy }); continue; }
    const od = input.onDemand[o.type] ?? null;
    // the price we may be charged: aws spot = the live price · gcp spot = no live API → the on-demand rate (upper bound) · on-demand = the table rate
    const price = o.market === 'spot' ? (input.prices[o.id] ?? (o.provider === 'gcp' ? od : null)) : od;
    if (price === null) { skipped.push({ id: o.id, why: 'price unknown (spot price history · OP/cloud-rates.tsv) — never invented' }); continue; }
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
  usable.sort((a, b) => below(a.offer) - below(b.offer) || Number(a.offer.market === 'on-demand') - Number(b.offer.market === 'on-demand') || score(b.offer) - score(a.offer)
    || cool(a.offer) - cool(b.offer) || held(a.offer) - held(b.offer) || a.hourlyUsd - b.hourlyUsd);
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
  now: Date; root: string; seatState: string; policy: SpotPolicy;
  worldLedgerPath?: string;
  readiness?: { ssh: SshPort; policyFile?: string; tipEpoch?: number };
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
    retag?(host: string, tags: readonly string[], stripGate?: boolean): boolean };
  /** new host name (sims pass a fixed one) */
  newHost?(offer: SpotOffer): string;
  /** the worker mesh whose public keys a new spot worker trusts (default: none) */
  meshPeers?(): string[];
  conductorDir?: string;
  launchHosts?(): string[];
  /** the guardian's stage-slots (demand) · null = none */
  stageSlots?(): StageSlots;
  relayRoom?(): Promise<{ slots: number; reason?: string }>;
  /** SPOT-RELAY-KIT: the brain relay as one spot host sees it · absent = no relay readiness check (sims of other cells) */
  relay?: SpotRelayKit;
  /** GUARDIAN-SCALE-ON-DESK-REQUEST: the gate desk's capacity ledger rows ({stateRoot}/gate-desk/capacity.jsonl) · absent = no desk */
  deskRows?(): CapRow[];
  askOp?(key: string, detail: string): void;
  /** SPOT-IDLE-BY-DESK-JOBS (12-09): running gate-desk jobs per host — a spot running desk work is busy whatever its load sample says
   *  (pr-facts jobs are gh / network bound: load ≈ 0 while the desk queue holds 332 → «idle spot» denied every scale-up) · absent = load only */
  deskRunning?(): Record<string, number>;
  deskJobs?(): readonly Pick<Job, 'status' | 'host' | 'runner' | 'endedAt' | 'updatedAt'>[];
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
  /** SPOT-ZOMBIE-BUSY: fleet-conductor batches in state placed per host (conductor ledger) · null = unreadable */
  placedBatches?(): Record<string, number> | null;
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
function event(d: SpotDeps, row: Record<string, unknown>): void { mkdirSync(dirOf(d), { recursive: true }); appendFileSync(join(dirOf(d), 'events.jsonl'), `${JSON.stringify({ ts: d.now.toISOString(), ...row })}\n`); }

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
  disk.massHoldUntil = later(disk.massHoldUntil, f.massHoldUntil);
  writeJson(join(dirOf(d), 'fleet.json'), disk);
  writePoolBodies(d, disk);
  baseline.set(f, new Map(f.workers.map(w => [w.host, JSON.stringify(w)])));
}
/** The fleet pool's join rows (graphs/policies/fleet-pool.yaml preempt.join_file = this dir's pool-bodies.yaml): one preemptible
 *  child-harness body per READY spot worker — written with the ledger, so an onboard PASS adds it and a drain/retire removes it. */
export const POOL_BODIES_FILE = 'pool-bodies.yaml';
export function poolBodies(f: SpotFleet): Array<{ id: string; kind: 'child-harness'; host: string; universe: 'prod'; preemptible: true }> {
  return f.workers.filter(w => w.state === 'ready').map(w => ({ id: `${w.host}/child-harness`, kind: 'child-harness' as const, host: w.host, universe: 'prod' as const, preemptible: true as const }));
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
const setState = (w: SpotWorker, s: SpotState, now: Date, why?: string): void => { w.state = s; w.stateAt = now.toISOString(); if (why) w.why = why.slice(0, 300); };
const kstStamp = (d: Date): string => kstDay(d).slice(5).replace('-', '') + new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hour12: false }).format(d).replace(':', '');
export const spotHostName = (o: SpotOffer, now: Date, salt = Math.random().toString(36).slice(2, 6)): string => `spot-${o.provider}-${kstStamp(now)}-${salt}`;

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
async function forecastStages(d: SpotDeps, slots: StageSlots, rows: readonly CapRow[], base: SpotDemand | null, fleet: SpotFleet, gateMin: number, capacity: ReturnType<typeof readSpotAsk>): Promise<SpotDemand & { plan: ForecastRow[] }> {
  // Desk and repair reads have independent freshness and admission checks.
  const snapshotUnreadable = !slots?.stages || !Object.keys(slots.stages).length;
  if (snapshotUnreadable) {
    event(d, { kind: 'forecast-unreadable', why: 'No fresh stage snapshot' });
    if (capacity?.stage) capacity = null; // A tagged capacity ask still needs a readable stage snapshot.
  }
  const pol = d.policy;
  const width = pol.demand.slotsPerWorker;
  const plan: ForecastRow[] = [];
  let room: { slots: number; reason?: string } | undefined;

  for (const { stage, on } of pol.demand.stages) {
    if (!on) continue;
    const st = slots?.stages?.[stage];
    const brain = stage === 'impl' || stage === 'review';
    const fresh = st && !st.localUnknown && st.blocked !== 'no-signal' &&
      (st.signalAgeMin === undefined || (st.signalAgeMin >= 0 && st.signalAgeMin <= pol.launchWhen.maxFactAgeMin));
    const lane = fresh ? demandExtra({ stages: { [stage]: st } }, pol, gateMin) : null;
    let forecast = (lane?.extra ?? 0) * width;
    if (fresh && typeof st.queueDepth === 'number') {
      if (brain) forecast = Math.max(0, st.queueDepth - (st.localRoom ?? 0));
      else if (st.localRoom === undefined && st.kpi?.waitPerSlot === undefined) forecast = st.queueDepth;
      else forecast = Math.min(forecast, st.queueDepth);
    }
    if (capacity?.stage === stage && !st?.localUnknown) forecast = Math.max(forecast, capacity.extra * width);
    if (stage === 'impl') forecast = Math.max(forecast, base?.repairs ?? 0);
    const deskLane = stage === 'test' ? 'test-run' : stage;
    if (!brain && rows.length) {
      const ask = deskAsk(rows.filter(r => r.type !== 'request' || r.lane === deskLane), d.now, pol);
      if (ask && (ask.sustained || lane?.extra)) {
        const askedAt = ask.needAskedAt ?? [...rows].reverse().find(r => r.type === 'request' && r.lane === deskLane && r.kind === 'scale-up')?.at;
        const ready = fleet.workers.filter(w => w.stage === stage && w.state === 'ready' && askedAt && w.stateAt < askedAt).length;
        forecast = Math.max(forecast, (ready + ask.workers) * width);
      }
    }
    if (!Number.isFinite(forecast) || forecast <= 0) continue;
    let servable = forecast;
    let reason: string | undefined;
    if (brain) {
      if (!room) {
        try { room = await d.relayRoom?.(); } catch { /* unavailable */ }
      }
      room ??= { slots: 0, reason: 'Relay unavailable' };
      const available = Number.isSafeInteger(room.slots) ? Math.max(0, room.slots) : 0;
      const reviewerRoom = st?.room ?? available;
      const upstream = stage === 'review' ? Math.min(available, Number.isSafeInteger(reviewerRoom) ? Math.max(0, reviewerRoom) : 0) : available;
      servable = Math.min(forecast, upstream);
      if (servable < forecast) reason = room.reason ?? (upstream < available ? 'Reviewer capacity' : 'Relay capacity');
      room = { ...room, slots: available };
    }
    let workers = Math.ceil(servable / width);
    if (stage === 'impl' && base?.repairs) {
      // Keep the single proof worker limit for repair-only demand.
      const implementations = fresh ? Math.ceil(Math.max(0, (st.queueDepth ?? 0) - (st.localRoom ?? 0)) / width) : 0;
      workers = Math.min(workers, Math.max(implementations, base.repairWorkers ?? 0));
    }
    if (brain && room) room.slots -= Math.min(servable, workers * width);
    plan.push({ stage, forecast, servable, workers, reason });
  }
  // nodeAct writes an absolute fleet target, including live workers. Never add it to stage reservations.
  const fleetWant = capacity && !capacity.stage && Number.isSafeInteger(capacity.extra) && capacity.extra > 0 ? capacity.extra : 0;
  return { stageLocal: true, plan, snapshotUnreadable, fleetWant, desk: base?.desk, extra: plan.reduce((n, r) => n + r.workers, 0),
    why: [...plan.map(r => `${r.stage} ${r.servable}/${r.forecast}`), ...(fleetWant ? [`KPI fleet target ${fleetWant}`] : [])].join(' · ') || 'No servable demand',
    tscDemand: base?.tscDemand || (plan.some(r => ['land', 'pregate', 'tsc'].includes(r.stage)) ? true : undefined),
    minMemGb: base?.minMemGb };
}

export async function nodeFacts(d: SpotDeps): Promise<Out> {
  const fleet = loadFleet(d.root);
  const onDemandReviews = reviewOnDemand(d, fleet);
  const cand = readJson<{ ts?: string; candidates?: Array<{ action: string; allowed: boolean }>; pressure?: { on: boolean; sustained: boolean; why: string } } | null>(
    join(d.root, d.policy.launchWhen.autoscaleDir, 'candidates.json'), null);
  const autoscale = cand?.ts && cand.pressure ? { at: cand.ts, pressureOn: cand.pressure.on, sustained: cand.pressure.sustained, why: cand.pressure.why,
    onDemandStartAllowed: (cand.candidates ?? []).some(c => c.action === 'start' && c.allowed) } : null;
  const samples = existsSync(join(d.root, 'vm-roster', 'samples.jsonl')) ? readFileSync(join(d.root, 'vm-roster', 'samples.jsonl'), 'utf8') : '';
  const load: Record<string, number | null> = {};
  let rosterPol: ReturnType<typeof loadVmRosterPolicy> | null = null;
  await Promise.all(fleet.workers.filter(w => w.state === 'ready').map(async w => {
    const r = d.resAsync ? await d.resAsync('signal', w.host, 'spot-workers') : d.res('signal', w.host, 'spot-workers');
    const lines = r.stdout.split('\n'); const l1 = Number(lines[0]?.split(/\s+/)[0]); const n = Number(lines[1]);
    load[w.host] = r.status === 0 && Number.isFinite(l1) && n > 0 ? l1 / n : null;
    try { rosterPol ??= loadVmRosterPolicy(); const s = parseWorkSignal(r.stdout, rosterPol); if (s?.busy && load[w.host] !== null) load[w.host] = Math.max(load[w.host]!, 1); } catch { /* load only */ }
  }));
  // SPOT-IDLE-BY-DESK-JOBS: a ready spot running desk jobs is busy (load ≥ 1) — the idle rule must not read an I/O-bound job as idle
  let deskRead: Record<string, number> | null = null;
  const deskCompletedAt: Record<string, string> = {};
  let deskQueued: number | undefined;
  try {
    if (d.deskJobs) {
      const jobs = d.deskJobs();
      const running: Record<string, number> = {};
      deskQueued = 0;
      for (const job of jobs) {
        if (job.status === 'queued') deskQueued++;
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
  for (const host of Object.keys(load)) if ((deskRead?.[host] ?? 0) > 0 && load[host] !== null) load[host] = Math.max(load[host]!, 1);
  let slots: StageSlots = null;
  let gateMin = d.policy.demand.gateTime.fallbackMin;
  let rows: readonly CapRow[] = [];
  try { gateMin = d.gateMinutes?.() ?? gateMin; } catch { /* policy fallback */ }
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
  const facts: SpotFacts = { at: d.now.toISOString(), autoscale, monthSpendUsd: monthSpendUsd(samples, d.rosterSampleMin(), d.now), load, leases: d.leases(),
    demand: withDeskAsk(withCapacityAsk(demandExtra(slots, d.policy, gateMin), capacity), deskAsk(rows, d.now, d.policy)), runRateUsd: d.runRateUsd ? d.runRateUsd() : null, hoursLeft: paceHours(d.now, readBurstUntil(d.root, d.policy)), spotMonthUsd: spotMonthUsd(fleet, d.now),
    phase: (() => { const h = d.hqPaid?.(); return h === undefined || h === null ? null : h ? 'hq_on_cloud' : 'hq_local'; })(),
    step: (() => { const l = readJson<StepdownLedger | null>(join(dirOf(d), 'stepdown.json'), null); return l && d.policy.stepdown ? d.policy.stepdown.steps.find(s => s.step === l.step) ?? null : null; })(),
    worldHosts: (() => { try { return d.worldHosts?.() ?? null; } catch { return null; } })(),
    placed: (() => { try { return d.placedBatches?.() ?? null; } catch { return null; } })(), desk: deskRead, deskCompletedAt, deskQueued };
  const repair = await reconcileRepair(d);
  if (repair) {
    const base = facts.demand ?? { extra: 0, why: 'no stage demand' };
    facts.demand = { ...base, ...repair, why: `${base.why} · fleet repairs ${repair.repairs} → ${repair.repairWorkers} spot(s)` };
  }
  if (d.stageSlots) {
    const demand = await forecastStages(d, slots, rows, facts.demand ?? null, fleet, gateMin, capacity);
    const families = new Set(fleet.workers.filter(w => w.state === 'ready')
      .map(w => offerById(d.policy, w.offerId)?.imageFamily).filter((f): f is string => !!f));
    facts.provenImages = [...families].filter(f => readHandProof(d, f)?.imageFamily === f);
    facts.demand = demand;
    for (const row of demand.plan) event(d, { kind: 'spot-forecast', ...row });
  }
  writeJson(join(dirOf(d), 'facts.json'), facts);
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
    if (!live(w)) return false;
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
  const budget = readResBudget();
  let cap: number | undefined;
  try {
    const agent = parseYaml(readFileSync(resolve(HERE, '../../graphs/loop-agents/gate-desk/agent.yaml'), 'utf8'));
    cap = agent.phase.knobs.scale_slots_max.ACCEL;
  } catch { /* unreadable approval fails closed */ }
  if (!budget || typeof cap !== 'number' || !Number.isSafeInteger(cap) || cap < 0 || !Number.isSafeInteger(ask.held) || ask.held < 0)
    return { policy, deny: 'standing policy unknown' };
  const per = policy.demand.slotsPerWorker;
  const base = fleet.workers.filter(w => w.state === 'ready' && Date.parse(w.stateAt) <= Date.parse(ask.at)).length;
  const target = base + Math.ceil(ask.slots / per);
  const total = ask.held + target * per;
  if (total > cap) return { policy, deny: `ACCEL scale_slots_max: ${total} > ${cap}` };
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
  d.askOp?.(key, `[수호자 · 스팟 승인 범위 밖] ${ask.requestIds.join(', ')} · need ${ask.slots} · ${why} · 증설 보류, 상한 조정 여부를 결정해 주세요.`);
  event(d, { kind: 'standing-deny', key, why, ...ask });
}

export function nodeGuard(d: SpotDeps): Out {
  const facts = readJson<SpotFacts | null>(join(dirOf(d), 'facts.json'), null);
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
    const scope = standingPolicy(d, facts, fleet, policy);
    const candidates = guardSpot(fleet, facts, scope.policy, d.now);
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
  else if (rule.choice === 'keep') decision = { ...rule, decidedBy: 'no-candidate', confidence: null };
  else {
    const allowed = { launch: c.candidates.some(x => x.action === 'launch' && x.allowed), retire: c.candidates.find(x => x.action === 'retire' && x.allowed)?.host ?? null };
    const r = await d.jev({ facts: c.candidates, allowed, rule });
    if (!r.ok) decision = d.policy.decide.ruleFallback ? { ...rule, decidedBy: 'rule-fallback', confidence: null, why: `Jev ${r.reason} → rule: ${rule.why}` }
      : { choice: 'keep', host: null, decidedBy: 'rule-fallback', confidence: null, why: `Jev ${r.reason} · fallback off` };
    else {
      let word: string | null = null; let p = 0;
      for (const [w, v] of Object.entries(r.probabilities)) if (Number.isFinite(v) && v > p) { word = w; p = v; }
      if (!word || p < r.threshold) decision = { choice: 'keep', host: null, decidedBy: 'jev-low-confidence', confidence: p, why: `Jev top ${word ?? '-'} ${p.toFixed(2)} < ${r.threshold}` };
      else if (word === 'launch' && allowed.launch) decision = { choice: 'launch', host: null, decidedBy: 'jev', confidence: p, why: `Jev launch ${p.toFixed(2)}` };
      else if (word === 'retire' && allowed.retire) decision = { choice: 'retire', host: allowed.retire, decidedBy: 'jev', confidence: p, why: `Jev retire ${allowed.retire} ${p.toFixed(2)}` };
      else decision = { choice: 'keep', host: null, decidedBy: word === 'keep' ? 'jev' : 'jev-not-allowed', confidence: p, why: `Jev ${word} ${p.toFixed(2)}` };
    }
  }
  writeJson(join(dirOf(d), 'decision.json'), { ts: d.now.toISOString(), ...decision, rule });
  event(d, { kind: 'decision', ...decision });
  return { outcome: decision.choice, host: decision.host, decidedBy: decision.decidedBy };
}

const actuateSpot = async (d: SpotDeps, step: string, host: string, args: Rec | null, signal?: AbortSignal): Promise<ActResult> =>
  d.spotAsync ? d.spotAsync(step, host, args, signal) : d.spot(step, host, args);

/** Reserve a budgeted wave before sending parallel requests. Retry stock misses on unused offers only. */
export async function nodeLaunch(d: SpotDeps, only?: SpotOffer): Promise<Out> {
  const facts = readJson<SpotFacts | null>(join(dirOf(d), 'facts.json'), null);
  if (!facts || (!only && minutesBetween(d.now, parseTs(facts.at) ?? new Date(0)) > d.policy.launchWhen.maxFactAgeMin)) {
    return { outcome: 'none', why: 'no fresh launch facts' };
  }
  const policy = phasePolicy(d.policy, facts.phase, facts.step);
  const ask = only ? undefined : facts.demand?.desk?.standing;
  const scope = ask ? standingPolicy(d, facts, loadFleet(d.root), policy) : { policy };
  if (scope.deny) return { outcome: 'none', why: scope.deny };
  const pol = only ? { ...policy, offers: [only] } : scope.policy;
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
  const prices: Record<string, number | null> = {};
  const scores: Record<string, number | null> = {};
  const rates = d.ratesTsv();
  const gSpot = onDemandRates(rates, 'vm-spot');
  await Promise.all(pol.offers.map(async o => {
    if (o.market !== 'spot') return;
    if (o.provider === 'gcp') { prices[o.id] = gSpot[o.type] ?? null; return; }
    const args = offerArg(o, pol);
    const price = lastJson(await actuateSpot(d, 'price', '-', args)).usd;
    prices[o.id] = typeof price === 'number' ? price : null;
    if (prices[o.id] === null) return;
    const score = lastJson(await actuateSpot(d, 'score', '-', args)).score;
    scores[o.id] = typeof score === 'number' ? score : null;
  }));

  // CPU quota is shared across AZs. Fetch each shape once and charge all wave reservations to its pool.
  const quotaByShape = new Map<string, Promise<Rec>>();
  const quotas = new Map<string, { pool: string; available: number; units: number }>();
  const onDemand = onDemandRates(rates);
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
  const attempted: SpotWorker[] = [];
  let room: number | undefined;
  let blocked: string | undefined;
  let budgetDenial: string | undefined;
  let failure = false;
  for (;;) {
    const reservation = withFleetLock(d, () => {
      const fleet = loadFleet(d.root);
      const count = fleet.workers.filter(live).length;
      const allocation = facts.demand?.plan && stageReservations(fleet, facts, pol, d.now);
      const inspection = scaleUpInspection(fleet, facts, pol, d.now, allocation);
      const launch = only ? null : guardSpot(fleet, facts, pol, d.now).find(c => c.action === 'launch');
      blocked = launch?.deny;
      if (!only && !launch?.allowed) {
        if (blocked) event(d, { kind: 'guard-deny', action: 'launch', deny: blocked, why: launch?.why });
        return { fleet, wave: [] };
      }
      room ??= only ? 1 : Math.min(inspection.want - count, pol.scaleUp.stepMax, inspection.launchLimit - inspection.recentLaunches);
      const hold = only ? null : massHold(fleet, pol, d.now);   // status/report (fleet.massHoldUntil) — offers read the per-scope holds
      const heldScopes = only ? new Map<string, string>() : massHoldScopes(fleet, pol, d.now);
      const liveByZone: Record<string, number> = {};
      for (const w of fleet.workers.filter(live)) liveByZone[w.zone] = (liveByZone[w.zone] ?? 0) + 1;
      const zoneOf = new Map(fleet.workers.map(w => [w.host, w.zone]));
      const preemptedZones = new Set(fleet.preemptions.filter(p => !p.source.startsWith('sim') && minutesBetween(d.now, preemptionTime(p) ?? d.now) <= pol.price.zoneCooloffH * 60)
        .map(p => zoneOf.get(p.host)).filter((z): z is string => !!z));
      const quotaUsed = new Map<string, number>();
      for (const w of fleet.workers.filter(w => (live(w) || (w.state === 'failed' && !w.endedAt)) && !quotaSnapshot.has(w.host))) {
        if (w.quota) quotaUsed.set(w.quota.pool, (quotaUsed.get(w.quota.pool) ?? 0) + w.quota.units);
      }
      const wave: Array<{ w: SpotWorker; offer: SpotOffer }> = [];
      // A durable repair queue authorizes only its own shortfall, never an unrelated unsustained spike.
      const floor = facts.demand?.stageLocal && !allocation ? 0 : pol.fleet.minWorkers;
      const launchTarget = inspection.sustainedPressure ? inspection.want
        : Math.min(inspection.want, Math.max(floor, facts.demand?.repairWorkers ?? 0));
      const limit = only ? room : Math.min(room, launchTarget - count, inspection.launchLimit - inspection.recentLaunches);
      for (let i = 0; i < limit; i++) {
        const spent = facts.monthSpendUsd + (facts.spotMonthUsd ?? 0) + liveSpendUsd(fleet, pol.budget.horizonH);
        const ranked = rankOffers({ ...pol, offers: pol.offers.filter(o => !outOfStock.has(o.id) && (!facts.demand?.stageLocal || o.market === 'spot')) },
          { prices, onDemand, hold, heldScopes, spentUsd: spent, liveByZone, preemptedZones, scores, tscFloorGb });
        for (const skip of ranked.skipped) {
          const key = JSON.stringify(skip);
          if (!loggedSkips.has(key)) { loggedSkips.add(key); event(d, { kind: 'offer-skip', ...skip }); }
        }
        const floor = !only && count + i < pol.fleet.minWorkers;
        let budgetSkip = ranked.skipped.find(s => s.why.startsWith('budget:'))?.why;
        const usable = ranked.usable.find(({ offer, hourlyUsd }) => {
          if (only) return true;
          const quota = quotas.get(offer.id);
          if (!quota || (quotaUsed.get(quota.pool) ?? 0) + quota.units > quota.available) {
            const why = quota ? `quota: ${quota.pool} has insufficient vCPU room` : 'quota: cloud headroom unknown';
            if (!loggedSkips.has(offer.id)) { loggedSkips.add(offer.id); event(d, { kind: 'offer-skip', id: offer.id, why }); }
            return false;
          }
          const nextPace = paceUsd(facts, fleet, hourlyUsd);
          const deny = nextPace === null ? 'budget pace unknown'
            : nextPace > budgetUsd(pol) ? `budget pace: $${nextPace.toFixed(2)} > $${budgetUsd(pol).toFixed(2)}`
            : facts.demand?.stageLocal && spotDaySpendUsd(fleet, d.now) + (liveHourly(fleet) + hourlyUsd) * kstDayHoursLeft(d.now) > pol.budget.stageDailyCapUsd ? `stage daily budget cap $${pol.budget.stageDailyCapUsd}`
            : floor && (liveHourly(fleet) + hourlyUsd) * 24 > pol.fleet.floorDailyCapUsd ? 'floor daily budget cap'
            : !floor && fleet.workers.some(w => !allocation?.reserved.has(w) && !allocation?.incompatible.has(w) && idleForExpansion(w, facts, pol, d.now)) ? 'ready worker idle'
            : null;
          const key = `${offer.id}/${deny}`;
          if (deny && /budget/i.test(deny) && deny !== 'budget pace unknown') budgetSkip = deny;
          if (deny && !loggedSkips.has(key)) { loggedSkips.add(key); event(d, { kind: 'offer-skip', id: offer.id, why: deny }); }
          return deny === null;
        });
        if (!usable) { budgetDenial = budgetSkip; break; }
        const { offer, hourlyUsd } = usable;
        const host = d.newHost?.(offer) ?? spotHostName(offer, d.now, crypto.randomUUID().slice(0, 8));
        const holdReason = (d.newWorkHold ?? newWorkHold)(host);
        if (holdReason) { blocked = `newWorkHold on ${host}: ${holdReason}`; event(d, { kind: 'launch-held', host, why: holdReason }); break; }
        const quota = quotas.get(offer.id);
        if (quota) quotaUsed.set(quota.pool, (quotaUsed.get(quota.pool) ?? 0) + quota.units);
        const stage = only ? 'drill' : facts.demand?.plan?.find(row =>
          fleet.workers.filter(w => live(w) && w.stage === row.stage).length < row.workers)?.stage;
        if (!only && facts.demand?.plan && !stage && !floor && count + i >= inspection.fleetTarget) break;
        const w: SpotWorker = { stage, host, offerId: offer.id, provider: offer.provider, market: offer.market, region: offer.region, zone: offer.zone, type: offer.type,
          instanceId: null, publicIp: null, tailnetIp: null, hourlyUsd, ...(quota ? { quota: { pool: quota.pool, units: quota.units } } : {}), state: 'launching', launchedAt: d.now.toISOString(), stateAt: d.now.toISOString() };
        wave.push({ w, offer });
        fleet.workers.push(w);
        liveByZone[w.zone] = (liveByZone[w.zone] ?? 0) + 1;
      }
      if (wave.length) saveFleetLocked(d, fleet);
      return { fleet, wave };
    });
    const { fleet, wave } = reservation;
    if (ask && budgetDenial) { standingDenied(d, ask, budgetDenial); budgetDenial = undefined; }
    if (facts.demand?.stageLocal && budgetDenial) {
      event(d, { kind: 'guard-deny', action: 'launch', deny: budgetDenial, why: facts.demand.why });
      stageBudgetCard(d, budgetDenial);
      budgetDenial = undefined;
    }
    if (!wave.length) break;
    const peers = d.meshPeers?.() ?? [];
    await Promise.all(wave.map(async ({ w, offer }) => {
      const servable = facts.demand?.plan?.find(row => row.stage === w.stage)?.servable ?? 0;
      const r = await actuateSpot(d, 'launch', w.host, { ...offerArg(offer, pol, offer.market === 'spot' ? w.hourlyUsd : undefined), meshPeers: peers })
        .catch(error => ({ status: null, stdout: '', stderr: String(error) }));
      const j = lastJson(r);
      if (r.status === 0 && typeof j.instanceId === 'string' && j.instanceId) {
        w.instanceId = j.instanceId;
        w.publicIp = typeof j.publicIp === 'string' ? j.publicIp : null;
        setState(w, 'joining', d.now, `launched ${offer.id} $${w.hourlyUsd}/h`);
        fleet.lastLaunchAt = d.now.toISOString();
        saveFleet(d, fleet);
        meterRow(d, w, 'start', `spot launch ${offer.id}`);
        event(d, { kind: 'launch', stage: w.stage, servable, ...(ask ? { decidedBy: 'standing', ...ask } : {}), host: w.host, offer: offer.id, market: offer.market, hourlyUsd: w.hourlyUsd, instanceId: w.instanceId });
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
      attempted.push(w);
      saveFleet(d, fleet);
      tried.push(`${offer.id}:${r.status}`);
      event(d, { kind: 'launch-fail', stage: w.stage, servable, hourlyUsd: w.hourlyUsd, host: w.host, offer: offer.id, exit: r.status, tail: tailOf(r) });
    }));
    room = (room ?? 0) - wave.filter(({ w }) => !w.why?.startsWith('stock miss:')).length;
    if (failure || room <= 0 || wave.every(({ w }) => w.state === 'joining')) break;
  }
  if (attempted.length && room && !failure) {
    // Exhausted fallback capacity leaves unmet demand. A successful fallback needs no cooldown.
    const fleet = loadFleet(d.root);
    const miss = fleet.workers.find(w => w.host === attempted.at(-1)?.host);
    if (miss) { miss.failureAt = d.now.toISOString(); saveFleet(d, fleet); }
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
    const r = offer ? await actuateSpot(d, 'join', w.host, offerArg(offer, d.policy))
      : { status: 2, stdout: '', stderr: `offer ${w.offerId} left the policy` };
    const j = lastJson(r);
    if (r.status !== 0 || typeof j.tailnetIp !== 'string' || !j.tailnetIp) {
      w.failureAt = d.now.toISOString();
      setState(w, 'failed', d.now, `join: ${tailOf(r)}`);
      saveFleet(d, fleet);
      event(d, { kind: 'join-fail', host: w.host, tail: tailOf(r) });
      return { outcome: 'fail', host: w.host, error: tailOf(r) };
    }
    w.tailnetIp = j.tailnetIp;
    setState(w, 'onboarding', d.now); saveFleet(d, fleet);
    event(d, { kind: 'join', host: w.host, tailnetIp: w.tailnetIp });
    return { outcome: 'ok', host: w.host, tailnetIp: w.tailnetIp };
  }));
  return host || results.length === 1 ? results[0]! : { outcome: results.some(r => r.outcome === 'ok') ? 'ok' : 'fail', results };
}

/** The existing door (resource-onboard-verify-first): a spot worker is usable only after sanitize ⊕ one real task PASS. */
// ── SPOT-IMPLEMENT-ROLE (대표 12-04 22:17 «spot 을 구현 역할로도») ────────────────────────────────────────────────────────────
// One leased, single-use request bridges the guardian and the conductor. Never grant hand on smoke alone.
async function reconcileRepair(d: SpotDeps) {
  const dir = d.conductorDir;
  const hand = d.policy.onboard.hand;
  if (!dir || !hand || !d.policy.onboard.registerRoles.includes(hand.role) ||
      !d.policy.demand.stages.some(s => s.stage === 'impl' && s.on)) return null;
  let demand: { repairs: number; repairWorkers: number } | null = null;
  try {
    const fc = require('../kit/fleet-conductor/graph-nodes.js') as typeof import('../kit/fleet-conductor/graph-nodes.js');
    const ledger = fc.readLedger({ dir });
    const repairs = repairDepth(ledger, fc.loadFleetConductorPolicy());
    const path = proofRequestPath(dir);
    const req = readJson<SpotProofRequest | null>(path, null);
    if (!repairs && !req) return null;
    const ready = loadFleet(d.root).workers.filter(w => w.market === 'spot' && w.state === 'ready' && !w.quarantineRetiring);
    if (repairs) demand = { repairs, repairWorkers: 1 };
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
        if (result.outcome === 'ok') {
          writeJson(path, null);
          return demand;
        }
      }
    }
    if (!repairs || eligible) {
      if (req) writeJson(path, null);
      return demand;
    }
    if (req && pending && !batch && Date.parse(req.expires) > +d.now) return demand;
    const worker = ready.find(w => !w.roles?.includes(hand.role));
    if (!worker) return demand;
    const offer = offerById(d.policy, worker.offerId);
    if (!offer) return demand;
    if (readHandProof(d, offer.imageFamily)) {
      const gate = await handGate(d, worker, offer);
      if (!gate.held) promoteHand(d, worker, gate.roles);
      event(d, { kind: 'hand-retry', host: worker.host, held: gate.held });
      if (req) writeJson(path, null);
    } else if ((await nodeHand(d, 'hand-lease', worker.host)).outcome === 'ok') {
      const request: SpotProofRequest = { host: worker.host, launchedAt: worker.launchedAt, at: d.now.toISOString(),
        expires: new Date(+d.now + d.policy.launchWhen.maxFactAgeMin * 60_000).toISOString() };
      writeJson(path, request);
      event(d, { kind: 'hand-proof-request', ...request, repairs });
    }
    return demand;
  } catch (e) {
    event(d, { kind: 'hand-proof-held', why: String(e) });
    return demand;
  }
}

function promoteHand(d: SpotDeps, worker: SpotWorker, roles: string[]) {
  return withFleetLock(d, () => {
    const fleet = readFleet(d.root);
    const current = fleet.workers.find(w => w.host === worker.host && w.launchedAt === worker.launchedAt);
    if (!current || current.state !== 'ready' || current.quarantineRetiring) return false;
    registerSpotRow(d, current, roles, current.ncpu ?? null);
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
export type RelayFact = 'ok' | 'missing-url' | 'no-token';
export interface SpotRelayKit {
  /** HQ's advertised relay (<state>/brain-relay/url of the serving relay) · url null = none serving, with why */
  hqUrl(): { url: string | null; why: string };
  /** write the URL — only the URL — to <state>/brain-relay/url on the spot */
  writeUrl(host: string, url: string): Promise<{ ok: boolean; detail: string }>;
  /** renew the host's brain-relay token lease (fleet-conductor mission_door.lease_argv · the guardian's lease door for a spot) */
  renew(host: string): Promise<{ ok: boolean; detail: string }>;
  /** `eln brain relay status` ON the spot with no env: it must answer · missing names the half it lacks */
  status(host: string): Promise<{ ok: boolean; missing?: 'url' | 'token'; detail: string }>;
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
  if (st.ok) return { relay: 'ok', why: 'relay status answered on the spot' };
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
  const family = offer?.imageFamily ?? null;
  if (!family || !readHandProof(d, family)) return { roles: without, held: `no fleet capsule PASS yet on image ${family ?? '?'} (spot-workers hand-proof)` };
  if (!d.lease) return { roles: without, held: 'no lease port' };
  const l = await d.lease(w.host, h.secretLeases);
  if (!l.ok) return { roles: without, held: `secret lease: ${l.detail.slice(0, 160)}` };
  if (!d.relay || !h.relayLeases.length) { await relayLease(d, w.host, h.relayLeases); return { roles: [...all], held: null }; }
  // SPOT-RELAY-KIT: a hand without a relay that answers cannot run `acp-hq-relay` missions — it is not hand-ready (held · the fact says which half)
  const r = await relayReadiness(d.relay, w.host);
  event(d, { kind: 'relay-ready', host: w.host, relay: r.relay, why: r.why });
  return r.relay === 'ok' ? { roles: [...all], held: null, relay: r.relay } : { roles: without, held: `relay: ${r.relay} · ${r.why}`, relay: r.relay };
}
/** HQ-ACP-RELAY (WORKER-UNIFY §20): the relay token onto a hand host — best effort. A failure never holds the hand role: the capsule
 *  then names «no brain-relay token» and thinks with its fallback brain (the keys above). The event says which. */
async function relayLease(d: SpotDeps, host: string, ids: readonly string[]): Promise<void> {
  if (!ids.length || !d.lease) return;
  const r = await d.lease(host, [...ids]).catch((e: unknown) => ({ ok: false, detail: String((e as Error)?.message ?? e) }));
  event(d, { kind: 'relay-lease', host, ok: r.ok, detail: r.detail.slice(0, 200) });
}
/** SPOT-WORK-KINDS-EXPAND · pure: the declared tags of a guardian spot row — onboard.register_tags ⊕ (billing_tag) the billing axis
 *  from the worker's market (an on-demand fallback worker is billing:ondemand, never billing:spot). */
export function spotRowTags(pol: SpotPolicy, market: SpotOffer['market']): string[] {
  return [...pol.onboard.registerTags, ...(pol.onboard.billingTag ? [market === 'spot' ? 'billing:spot' : 'billing:ondemand'] : [])];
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
  for (const w of loadFleet(d.root).workers.filter(x => x.state === 'ready')) {
    const ramGiB = w.ramGiB ?? legacyRam.get(w.host);
    const stripGate = !spotGateAllowed({ ...w, ramGiB }, offerById(d.policy, w.offerId), floor);
    try { if (retag(w.host, spotRowTags(d.policy, w.market), stripGate)) changed.push(w.host); } catch { /* next tick */ }
  }
  return changed;
}
function registerSpotRow(d: SpotDeps, w: SpotWorker, roles: string[], ncpu: number | null): void {
  const tags = spotRowTags(d.policy, w.market);
  d.facts.register(w.host, { roles, paid: true, paidApproved: true, preemptible: true, ...(ncpu !== null ? { ncpu } : {}), ...(tags.length ? { tags: [...tags] } : {}), priority: 40,
    note: `${GUARDIAN_SPOT_NOTE} ${w.market} ${w.offerId} ${w.instanceId ?? ''} · $${w.hourlyUsd}/h · disposable (going-away facts)` });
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
  if (!d.lease) return { outcome: 'error', error: 'no lease port' };
  if (step === 'hand-lease') {
    const l = await d.lease(host, h.secretLeases);
    event(d, { kind: 'hand-lease', host, ok: l.ok, detail: l.detail.slice(0, 200) });
    if (l.ok) await relayLease(d, host, h.relayLeases);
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
  if (!promoteHand(d, w, gate.roles)) return { outcome: 'held', why: 'worker no longer ready' };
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
  return { ...target, checkoutScript, aptPackages: pol.providers.aptPackages, ...(gateMirror ? { gateMirror } : {}), repoPaths, nativePackages };
}

export async function nodeOnboard(d: SpotDeps, host?: string): Promise<Out> {
  const fleet = loadFleet(d.root);
  const workers = fleet.workers.filter(w => w.state === 'onboarding' && (!host || w.host === host));
  if (!workers.length) return { outcome: 'fail', why: 'no onboarding worker' };
  const outcomes = await Promise.all(workers.map(w => onboardSpotWorker(d, w.host)));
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
  const safeEmit = (row: Record<string, unknown>) => { try { emit(row); } catch { /* observation only */ } };
  const tailOf = (text: string) => text.slice(-160).replace(/[A-Za-z0-9_\-+/=]{24,}/gu, '«redacted»');
  return async (step, host, tag) => {
    const t0 = clock();
    safeEmit({ kind: 'onboard-step', host, step, phase: 'start', at: new Date(t0).toISOString() });
    try {
      const r = await actuate(step, host, tag);
      const t1 = clock();
      safeEmit({ kind: 'onboard-step', host, step, phase: 'end', at: new Date(t1).toISOString(), rc: r.status, ms: t1 - t0, ...(r.status !== 0 ? { err: tailOf(r.stderr) } : {}) });
      return r;
    } catch (error) {
      const t1 = clock();
      safeEmit({ kind: 'onboard-step', host, step, phase: 'end', at: new Date(t1).toISOString(), rc: null, ms: t1 - t0, err: tailOf(String(error)) });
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
    return await onboardLockedSpot(d, worker, input);
  } finally { lock.release(); }
}

/**
 * The onboarding row's last write. nodeWatch takes the fleet lock, not the per-host onboarding lock, so a preemption seen during the
 * long smoke may already have turned the row draining/gone. Under the fleet lock this re-reads the disk row and applies the change
 * only while it is still «onboarding» — else returns the state that won (a preemption is never overwritten).
 */
export function commitOnboarding(d: Pick<SpotDeps, 'root' | 'now'>, host: string, apply: (row: SpotWorker) => void): string | null {
  return withFleetLock(d, () => {
    const disk = readFleet(d.root);
    const row = disk.workers.find(x => x.host === host);
    if (row?.quarantineRetiring) return 'retiring';
    if (row?.state !== 'onboarding') return row?.state ?? 'absent';
    apply(row);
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
  /** Publish ⊕ register ⊕ the ready row as ONE step under the fleet lock — nodeWatch applies a preemption under the same lock, so
   *  either the watch wrote first (the row is no longer onboarding: nothing is published) or it sees the ready row and drains it. */
  const commit = async (detection: { cpus: number; os: string; ramGiB: number }, register: OnboardRegister) => {
    w.ramGiB = detection.ramGiB;
    const gate = await handGate(d, w, offer);   // the lease ssh runs before the lock (a lock holder never waits on the network)
    held = gate.held;
    const error = withFleetLock(d, () => {
      const disk = readFleet(d.root);
      const row = disk.workers.find(x => x.host === w.host);
      if (row?.quarantineRetiring) return 'spot worker is retiring from quarantine';
      if (row?.state !== 'onboarding') return `spot worker turned ${row?.state ?? 'absent'} during onboarding`;
      try { registerSpotRow(d, w, gate.roles, detection.cpus); }
      catch (e) { return `world facts: ${e instanceof Error ? e.message : String(e)}`; }
      const failed = register();
      if (failed) { try { d.facts.retire(w.host); } catch { /* the failed ready row keeps it out */ } return failed; }
      row.ramGiB = detection.ramGiB;
      row.roles = w.roles; if (w.ncpu !== undefined) row.ncpu = w.ncpu;
      if (row.stage && row.stage !== 'drill') row.idleSince = d.now.toISOString();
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
    const won = commitOnboarding(d, w.host, row => {
      row.failureAt = d.now.toISOString();
      setState(row, 'failed', d.now, `onboard ${failure.step} exit ${failure.rc}: ${failure.reason}`);
    });
    event(d, { kind: 'onboard-fail', host: w.host, step: o.step, rc: o.rc, reason: o.reason.slice(0, 200), ...(won ? { kept: won } : {}) });
    return o;
  }
  // The ready transition invalidates earlier measurements. Probe after releasing the fleet lock,
  // while this host's onboarding lock still serializes retries. Transport errors leave it held for the sweep.
  if (d.readiness && d.worldLedgerPath) {
    try {
      const ledgerPath = d.worldLedgerPath;
      const policy = loadReadinessPolicy();
      const hosts = resourceFacts({ ledgerPath, policyFile: d.readiness.policyFile, fresh: true }).hosts
        .filter(f => f.host === w.host && f.registryHealth === 'ready');
      const report = await sweepReadiness({ policy, done: liveReadinessGate().done, hosts,
        tipEpoch: d.readiness.tipEpoch ?? originTipEpoch(policy), ssh: d.readiness.ssh, now: () => new Date(),
        writeRows: rows => liveWriteRows(rows, ledgerPath) });
      const probe = report.results[0];
      event(d, { kind: 'onboard-readiness', host: w.host, outcome: probe?.outcome ?? 'skipped',
        why: probe?.why, written: report.written, writeFailed: report.writeFailed });
    } catch (error) {
      event(d, { kind: 'onboard-readiness', host: w.host, outcome: 'error', why: String(error).slice(0, 200) });
    }
  }
  event(d, { kind: 'onboard', host: w.host, steps: o.steps.map(s => s.step), roles: w.roles, ...(held ? { handHeld: held } : {}) });
  return { ...o, ...(held ? { handHeld: held } : {}) };
}

/** retire — the decided host, else every failed/stuck row that may still hold a cloud instance. Owner mark only (actuator). */
export async function nodeRetire(d: SpotDeps, hostArg?: string): Promise<Out> {
  const fleet = loadFleet(d.root);
  const dec = readJson<{ host?: string | null; choice?: string; decidedBy?: string } | null>(join(dirOf(d), 'decision.json'), null);
  const plan = readJson<SpotFacts | null>(join(dirOf(d), 'facts.json'), null)?.demand?.plan;
  const quarantine = !hostArg && dec?.choice === 'retire' && dec.decidedBy === 'quarantine-policy';
  const want = new Set<string>([hostArg ?? (!quarantine && dec?.choice === 'retire' ? dec.host ?? '' : '')].filter(Boolean));
  const quarantineDue = new Map(quarantine ? dueQuarantine(d, fleet).map(w => [w.host, w.quarantineRunning]) : []);
  for (const host of quarantineDue.keys()) want.add(host);
  for (const w of fleet.workers) if (w.state === 'failed' && !w.endedAt) want.add(w.host);
  // SPOT-RETIRE-ALL-DUE (12-11 · GUARDIAN-SPOT-FORECAST-OWNS-ALL): a retire decision ends EVERY retire the guard allowed this tick
  // (idle ≥ idle_min above want · drained · stuck · life) — one per 10-min tick left 5 idle spots billing 50 min after their idle clock.
  // The guard already counted each one against want (liveN), so the floor is never crossed. A manual host (drill-retire) stays one.
  if (!hostArg && !quarantine && dec?.choice === 'retire') {
    const c = readJson<{ candidates?: SpotCandidate[] } | null>(join(dirOf(d), 'candidates.json'), null);
    for (const x of c?.candidates ?? []) if (x.action === 'retire' && x.allowed && x.host) want.add(x.host);
  }
  // Claim before terminate: under the fleet lock take each wanted row's latest state (an onboarding commit may have written ready
  // since the read above) and turn a still-onboarding row failed — the onboarding commit re-checks under the same lock and then
  // publishes nothing, so a host being terminated never ends ready.
  withFleetLock(d, () => {
    const disk = readFleet(d.root);
    for (const w of fleet.workers.filter(x => want.has(x.host))) {
      const row = disk.workers.find(x => x.host === w.host);
      if (quarantineDue.has(w.host)) {
        const observed = quarantineDue.get(w.host);
        const sameWindow = observed && row?.quarantineRunning?.offAt === observed.offAt && row.quarantineRunning.since === observed.since;
        if (!row || !live(row) || (!row.quarantineRetiring && !sameWindow)) {
          want.delete(w.host);
          continue;
        }
        row.quarantineRetiring = true;
      }
      if (!row) continue;
      if (plan && !hostArg && !quarantine && (row.state === 'ready' || row.burstDraining)) {
        try {
          const placed = d.placedBatches?.();
          const busy = d.deskJobs ? d.deskJobs().some(j => j.status === 'running' && (j.host ?? j.runner?.host) === w.host)
            : (d.deskRunning?.()?.[w.host] ?? 0) > 0;
          if ((d.placedBatches && placed == null) || busy || placed?.[w.host] || activeLease(d.leases(), w.host, d.now)) {
            delete row.idleSince;
            want.delete(w.host);
            event(d, { kind: 'drain-held', host: w.host, why: 'Assigned work or unreadable placement' });
            continue;
          }
          d.facts.retire(w.host);
          unregisterBurstHost(d.root, w.host);
          row.burstDraining = true;
          setState(row, 'draining', d.now, 'Burst retirement');
          event(d, { kind: 'drain', host: w.host, stage: row.stage, hourlyUsd: row.hourlyUsd, servable: plan.find(r => r.stage === row.stage)?.servable ?? 0 });
        } catch {
          want.delete(w.host);
          event(d, { kind: 'drain-held', host: w.host, why: 'Could not verify or withdraw worker' });
          continue;
        }
      }
      if (row.state === 'onboarding' && !row.quarantineRetiring) { row.failureAt = d.now.toISOString(); setState(row, 'failed', d.now, 'retire: stuck onboarding'); }
      Object.assign(w, row);
    }
    saveFleetLocked(d, disk);
  });
  const done: string[] = []; const failed: string[] = [];
  await Promise.all(fleet.workers.filter(w => want.has(w.host)).map(async w => {
    const offer = offerById(d.policy, w.offerId);
    const reason = w.quarantineRetiring ? 'quarantine autostop' : w.state;
    const r = offer ? await actuateSpot(d, 'terminate', w.host, offerArg(offer, d.policy)) : { status: 2, stdout: '', stderr: 'offer gone' };
    if (r.status !== 0) { failed.push(w.host); event(d, { kind: 'retire-fail', host: w.host, exit: r.status, tail: tailOf(r) }); return; }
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
    delete w.burstDraining;
    const quarantined = w.quarantineRetiring;
    delete w.quarantineRetiring;
    closeCost(w, d.now);
    if (w.state === 'launching' || w.state === 'joining' || w.state === 'onboarding') w.failureAt = d.now.toISOString();
    if (w.state !== 'gone') setState(w, w.failureAt || w.state === 'failed' ? 'failed' : 'retired', d.now);
    done.push(w.host);
    event(d, { kind: 'retire', stage: w.stage, servable: plan?.find(r => r.stage === w.stage)?.servable ?? 0, host: w.host, costUsd: w.costUsd, ...(quarantined ? { reason } : {}) });
  }));
  saveFleet(d, fleet);
  if (failed.length) {
    d.incident?.raise({ key: `spot-retire:${failed.join(',')}`, owner: d.policy.incident.owner, coordinator: d.policy.incident.coordinator, severity: d.policy.incident.severity,
      detail: `[GUARDIAN-SPOT] terminate failed: ${failed.join(', ')} — the instance may still bill`, by: 'graph:guardian-spot-workers', refs: ['graphs/policies/guardian-spot-workers.yaml'] }, d.now);
    return { outcome: 'fail', done, failed };
  }
  return { outcome: 'ok', done };
}

export function nodeReport(d: SpotDeps, path: string[]): Out {
  const fleet = loadFleet(d.root);
  const line = { ts: d.now.toISOString(), path, live: fleet.workers.filter(live).map(w => `${w.host}:${w.state}`),
    spentUsd: Math.round(fleet.workers.reduce((a, w) => a + (w.costUsd ?? 0), 0) * 100) / 100 };
  writeJson(join(dirOf(d), 'last.json'), line);
  return { outcome: 'ok', ...line };
}

/** The 30-min status (대표 12-04 06:41 «비용 절약 + 아웃풋 더»): spot count · spot $/h vs on-demand $/h · month pace vs budget ·
 *  landed/h now vs the baseline before · the on-demand stop candidates when the pace is over (stops are 대표's call — named, not done). */
export function nodeStatus(d: SpotDeps): Out {
  const fleet = loadFleet(d.root);
  const facts = readJson<SpotFacts | null>(join(dirOf(d), 'facts.json'), null);
  const lv = fleet.workers.filter(live);
  const spotH = liveHourly(fleet);
  const od = facts?.runRateUsd ?? null;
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
  const status = { scaleUp, jobs, busy, waitP50: wait, waitPrevP50: waitPrev, gateMin: gm, gatePrevMin: prev, step: led?.step ?? null, stopped: led?.stopped.map(s => s.host) ?? [], ts: d.now.toISOString(), spot: lv.length, ready: lv.filter(w => w.state === 'ready').length, draining: lv.filter(w => w.state === 'draining').length,
    spotUsdH: Math.round(spotH * 1000) / 1000, onDemandUsdH: od === null ? null : Math.round(od * 1000) / 1000, paceUsd: pace === null ? null : Math.round(pace), budgetUsd: Math.round(budget),
    landedLastH: now1, landedBaselinePerH: baseH, hold: fleet.massHoldUntil ?? null };
  writeJson(join(dirOf(d), 'status.json'), status);
  const body = `[수호자 · 스팟 ${d.policy.report.everyMin}분] 스팟 ${status.spot}대(ready ${status.ready} · draining ${status.draining}) $${status.spotUsdH}/h`
    + ` · 온디맨드 $${status.onDemandUsdH ?? '?'}/h · 월말 페이스 $${status.paceUsd ?? '?'} / 예산 $${status.budgetUsd}${over ? ' ⚠ 초과 — 스팟 증설 중단 · 온디맨드 정지 후보는 👑 결정' : ''}`
    + (scaleUp ? ` · 증설 검사 1h ${scaleUp.recentLaunches}/${scaleUp.launchLimit}${scaleUp.reason ? ` ⚠ ${scaleUp.reason}` : ''}` : '')
    + ` · 착지 지난 1h ${now1 ?? '?'} / 이전 ${d.policy.report.landedBaselineH}h 평균 ${baseH ?? '?'}/h${status.hold ? ` · 대량 선점 보류 ~${status.hold}` : ''}`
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
  const posted = d.post?.(d.policy.report.from, d.policy.report.to, `${body} · 국면 ${facts?.phase ?? '?'}${raised.length ? ` · CEO 카드 ${raised.join(',')}` : ''}`) ?? false;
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
    const od = onDemandWorkers(vms, d.hqHosts?.() ?? []);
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

// ── guardian-spot-watch ─────────────────────────────────────────────────────────────────────────────────────────────
/** Every live spot worker: watcher notice (ssh) ⊕ cloud state → going-away fact ⊕ draining ⊕ out of the ready pool. */
export async function nodeWatch(d: SpotDeps): Promise<Out> {
  const { concurrency, deadlineS, writeReserveS } = d.policy.watch;
  const cutoff = performance.now() + (deadlineS - writeReserveS) * 1000;
  const expired = new AbortController();
  const eligible = (w: SpotWorker) => live(w) && w.state !== 'launching' && !w.quarantineRetiring;
  const snapshot = loadFleet(d.root);
  const workers = snapshot.workers.filter(eligible);
  const off = spotOffDeclarations(d, snapshot);
  const observations = new Map<string, { fact: GoingAwayFact | null; cloudGone: boolean; running: boolean; resolved: ResolvedReclaimTime | null }>();
  let cursor = 0;
  const probe = async () => {
    while (!expired.signal.aborted && performance.now() < cutoff) {
      const w = workers[cursor++];
      if (!w) return;
      try {
        const offer = offerById(d.policy, w.offerId);
        const args = offer ? offerArg(offer, d.policy) : null;
        const n = await actuateSpot(d, 'notice', w.host, args, expired.signal);
        let fact = n.status === 0 ? noticeToFact(n.stdout, w) : null;
        let resolved: ResolvedReclaimTime | null = fact ? { t: fact.noticeAt, seenAt: d.now.toISOString(), source: 'notice' } : null;
        let cloudGone = false;
        let running = false;
        if (!fact && args && performance.now() < cutoff && !expired.signal.aborted) {
          const cloud = await actuateSpot(d, 'cloud', w.host, args, expired.signal);
          const c = lastJson(cloud);
          const st = String(c.state ?? '');
          running = cloud.status === 0 && st === 'running';
          if (['gone', 'terminated', 'shutting-down', 'stopping', 'stopped', 'suspended'].includes(st)) {
            cloudGone = true;
            resolved = resolveCloudReclaimTime(c, d.now);
            fact = { schema: 1, host: w.host, reason: 'spot-preempt', source: `cloud-api:${st}${c.reason ? `:${String(c.reason)}` : ''}`,
              noticeAt: resolved.t, goneBy: new Date(d.now.getTime() + d.policy.goingAway.goneGraceS * 1000).toISOString(),
              provider: w.provider, writer: 'guardian.spot-watch' };
          }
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
        const offAt = off.get(w.host);
        const previous = w.quarantineRunning;
        if (offAt && observation?.running && w.market === 'spot') {
          const seenAt = d.now.toISOString();
          const since = previous?.offAt === offAt ? previous.since : seenAt;
          w.quarantineRunning = { offAt, since, seenAt };
          if (since === seenAt) event(d, { kind: 'quarantine-running', host: w.host, offAt, since });
        } else delete w.quarantineRunning;
        if (!observation) continue;
        const { fact, cloudGone, resolved } = observation;
        if (!fact) continue;
        if (w.state !== 'draining' || !w.notice) {
          writeGoingAway(dir, fact); wrote.push(w.host);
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
          meterRow(d, w, 'stop', `spot ${fact.source}`); closeCost(w, d.now); setState(w, 'gone', d.now, fact.source); gone.push(w.host);
        }
      }
      fleet.preemptions = fleet.preemptions.filter(p => minutesBetween(d.now, preemptionTime(p) ?? d.now) <= 24 * 60);
      saveFleetLocked(d, fleet);
    });
  } catch (e) {
    // the fleet lock was not had in time: nothing applied this tick — the probe result is still recorded and the next tick retries
    lockError = e instanceof Error ? e.message : String(e);
    wrote.length = 0; gone.length = 0;
  }
  const pruned = pruneGoingAway(dir, d.policy.goingAway.keepAfterGoneMin, d.now);
  const unapplied = lockError ? workers.filter(w => observations.has(w.host)).map(w => w.host) : [];
  writeJson(join(dirOf(d), 'watch-last.json'), { ts: d.now.toISOString(), wrote, gone, pruned, skipped: [...skipped, ...unapplied], ...(lockError ? { lockError } : {}) });
  if (lockError) return { outcome: 'fail', error: lockError, wrote, gone, pruned, skipped: [...skipped, ...unapplied] };
  const retagged = syncSpotRowTags(d);
  if (retagged.length) event(d, { kind: 'retag', hosts: retagged });
  return { outcome: wrote.length || gone.length ? 'notice' : 'quiet', wrote, gone, pruned, skipped, ...(retagged.length ? { retagged } : {}) };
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
export function retagFactsRow(path: string, host: string, tags: readonly string[], stripGate = false): boolean {
  const same = (r: Rec | undefined) => JSON.stringify(Array.isArray(r?.tags) ? r!.tags : []) === JSON.stringify([...tags])
    && !(stripGate && Array.isArray(r?.roles) && r.roles.includes('gate'));
  const own = (r: Rec | undefined) => !!r && String(r.note ?? '').startsWith(GUARDIAN_SPOT_NOTE);
  const peek = (readJson<Rec>(path, {}).hosts ?? {}) as Record<string, Rec | undefined>;
  if (!own(peek[host]) || same(peek[host])) return false;
  let changed = false;
  editFactsPolicy(path, (hosts) => {
    const r = hosts[host] as Rec | undefined;
    if (!own(r) || same(r)) return;
    if (stripGate && Array.isArray(r!.roles)) r!.roles = r!.roles.filter(role => role !== 'gate');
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
  const policy = ctx.policy ?? loadSpotPolicy();
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const stateRoot = ctx.input?.vars?.stateRoot ?? process.env.ELANOUS_STATE_DIR ?? (require('../instance/resolve.js') as typeof import('../instance/resolve.js')).effectiveInstanceRoot();
  const run = (bin: string, args: string[], timeout: number): ActResult => {
    const r = spawnSync(bin, args, { encoding: 'utf8', timeout });
    return { status: r.status, stdout: String(r.stdout ?? ''), stderr: String(r.stderr ?? (r.error ? String(r.error) : '')) };
  };
  const runAsync = (bin: string, args: string[], timeout: number, signal?: AbortSignal): Promise<ActResult> => new Promise(resolve => {
    execFile(bin, args, { encoding: 'utf8', timeout, signal }, (error, stdout, stderr) => {
      resolve({ status: error ? (typeof error.code === 'number' ? error.code : null) : 0, stdout, stderr: stderr || error?.message || '' });
    });
  });
  const t = (step: string) => spotStepTimeoutMs(step, policy);
  return {
    conductorDir: join(stateRoot, 'loop-agents', 'fleet-conductor'),
    launchHosts: () => hostsFor('ta-launch', { facts: resourceFacts({ fresh: true }) }),
    now: new Date(), root, seatState, policy, worldLedgerPath: resourceLedgerPath(stateRoot), readiness: { ssh: liveSsh },
    gateMirror: () => resolveGateRemoteSettings(getUserConfig().gateRemote).mirror,   // throws → the catch-up step fails (no silent skip)
    hqSha: () => {
      // the installed eln of this HQ (~/.local/share/elanous/install.json commit) — the commit every spot worker catches up to
      try { const c = (JSON.parse(readFileSync(join(homedir(), '.local', 'share', 'elanous', 'install.json'), 'utf8')) as { commit?: unknown }).commit; return typeof c === 'string' ? c : null; } catch { return null; }
    },
    spot: (step, host, offer) => run(process.env.ELANOUS_SPOT_ACTUATOR || DEFAULT_SPOT_ACTUATOR, [step, host, JSON.stringify(offer ?? {})], t(step)),
    spotAsync: (step, host, offer, signal) => runAsync(process.env.ELANOUS_SPOT_ACTUATOR || DEFAULT_SPOT_ACTUATOR, [step, host, JSON.stringify(offer ?? {})], t(step), signal),
    resAsync: (step, host, tag) => runAsync(process.env.ELANOUS_RES_ACTUATOR || DEFAULT_RES_ACTUATOR, [step, host, tag], step === 'signal' ? 30_000 : 900_000),
    res: (step, host, tag) => run(process.env.ELANOUS_RES_ACTUATOR || DEFAULT_RES_ACTUATOR, [step, host, tag], step === 'signal' ? 30_000 : 900_000),
    leases: () => loadLeases(root),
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
      const { gp } = await import('../guardian-agent/def.js');
      if (loadavg()[0] / cpus().length >= gp('host_load_per_cpu_max')) return { slots: 0, reason: 'HQ overloaded' };
      const { liveRelayPinFacts } = await import('../llm/brain-relay/serve-facts.js');
      const { url, backend, why } = liveRelayPinFacts();
      if (!url || !backend) return { slots: 0, reason: why };
      const { keyFromCacheOrEnv } = await import('../config.js');
      const token = keyFromCacheOrEnv('ELANOUS_BRAIN_RELAY_TOKEN');
      if (!token) return { slots: 0, reason: 'Relay credentials unavailable' };
      const { BRAIN_RELAY_PATH } = await import('../llm/brain-relay/server.js');
      const res = await fetch(new URL(BRAIN_RELAY_PATH + '/status', url), { redirect: 'error',
        headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(policy.demand.relayStatusTimeoutMs) });
      if (!res.ok) return { slots: 0, reason: 'Relay status unavailable' };
      const status = await res.json() as { enabled: boolean; slots: ReturnType<import('../llm/brain-relay/admission.js').RelayAdmission['snapshot']> };
      const row = status.slots.find(r => r.backend === backend);
      return { slots: status.enabled && row?.coolingDownSec === 0 ? Math.max(0, row.max - row.running - row.queued) : 0 };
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
        entry.localRoom = laneHosts.filter(h => hosts.get(h.host)?.paid === false).reduce((sum, h) => sum + hostRoom(h, lane), 0);
      }
      return snapshot;
    },
    runRateUsd: () => {
      // the on-demand VMs running now (vm-roster snapshot · every provider the roster probes) — a stale snapshot = unknown
      const snap = readJson<{ ts?: string; vms?: Array<{ host: string; status: string; hourlyUsd: number | null }> } | null>(join(root, 'vm-roster', 'snapshot.json'), null);
      if (!snap?.ts || minutesBetween(new Date(), new Date(snap.ts)) > policy.launchWhen.maxFactAgeMin) return null;
      return (snap.vms ?? []).filter(v => v.status === 'running' && !v.host.startsWith('spot-')).reduce((a, v) => a + (v.hourlyUsd ?? 0), 0);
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
    placedBatches: () => {
      // SPOT-ZOMBIE-BUSY: the conductor's own ledger (pipeline-check reads the same file) — a batch placed on a spot is work in flight
      const led = readJson<{ batches?: Record<string, { state?: string; host?: string }> } | null>(join(stateRoot, 'loop-agents', 'fleet-conductor', 'ledger.json'), null);
      if (!led) return null;
      const out: Record<string, number> = {};
      for (const b of Object.values(led.batches ?? {})) if (b.state === 'placed' && b.host) out[b.host] = (out[b.host] ?? 0) + 1;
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
    lease: liveLease,
    relay: liveRelayKit(stateRoot, policy),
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
      retag: (host, tags, stripGate) => retagFactsRow(policyPath(), host, tags, stripGate),
    },
  };
}

async function liveLease(host: string, ids: readonly string[]): Promise<{ ok: boolean; detail: string }> {
  const { issueStaticLease } = await import('../secret/static-lease.js');
  const lines: string[] = [];
  for (const id of ids) {
    const r = await issueStaticLease({ id, to: host }, { policy: () => ({ allowedHosts: [host.toLowerCase()] }) });
    if (!r.ok) return { ok: false, detail: `${id}: ${r.reason} ${r.detail}` };
    lines.push(`${r.record.id}/${r.record.envName} ${r.action} until ${r.record.expiresAt} fp=${r.record.fingerprint8}`);
  }
  return { ok: true, detail: lines.join(' · ') };
}

/** SPOT-RELAY-KIT live port: the URL comes from the relay HQ is serving (world state, never a literal) · the token is the brain-relay lease
 *  (renewed by the fleet-conductor's mission_door.lease_argv; a spot is not in that allow-list, so its onboarding lease renews it instead) ·
 *  the spot's own `eln` writes the file and answers status — its exit code names the missing half (2 url · 3 token). */
function liveRelayKit(stateRoot: string, policy: SpotPolicy): SpotRelayKit {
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
      const [bin, ...args] = fc.loadFleetConductorPolicy().missionDoor.leaseArgv;
      if (spawnSync(bin!, args.map(a => (a === '{host}' ? host : a)), { stdio: 'ignore', timeout: 60_000 }).status === 0) return { ok: true, detail: 'renewed' };
      return liveLease(host, policy.onboard.hand?.relayLeases ?? []);
    },
    status: async (host) => {
      if (!SAFE.test(host)) return { ok: false, detail: 'unsafe host' };
      const r = ssh(host, 'eln brain relay status --json >/dev/null');
      return r.status === 0 ? { ok: true, detail: 'ok' } : { ok: false, ...(r.status === 2 ? { missing: 'url' as const } : r.status === 3 ? { missing: 'token' as const } : {}), detail: r.text };
    },
  };
}

export async function runSpotNode(command: string, d: SpotDeps, path: string[] = []): Promise<Out> {
  switch (command) {
    case 'facts': return nodeFacts(d);
    case 'guard': return nodeGuard(d);
    case 'decide': return nodeDecide(d);
    case 'launch': return nodeLaunch(d);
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
 * fleet goals on it) → `drill-notice` writes a sim notice ON the worker → `watch` turns it into the world fact → `drill-retire`.
 * Same node bodies as the graph; only the launch is forced (no pressure needed) and limited to the drill offer.
 */
export async function runDrill(step: string, d: SpotDeps, host?: string): Promise<Out> {
  switch (step) {
    case 'drill-launch': {
      await nodeFacts(d);   // month spend for the budget check
      // drill-launch [offerId] — the drill offer, or a replace offer by id (same-shape spot for an on-demand host · 대표 12-04 07:02)
      const pick = host ? offerById(d.policy, host) : d.policy.drillOffer;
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
    case 'drill-retire': return host ? nodeRetire(d, host) : { outcome: 'error', error: 'host required' };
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
