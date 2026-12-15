// DR-FAILOVER-ARG — 시뮬 세계(SimKit 엣지 장면의 기판). 무인 비상 이전 그래프를 «진짜 그래프 러너»로 돌리고, 세계만 가짜다.
// 장면 = 사고 주입(fault: 노드 · 실패 문장 · 무엇이 고치나) ⊕ 세계 조건(거울 · 옛 본부 부활 · 두뇌 · 텔레그램 · 대체 대상 · 재부팅).
// 감독은 장면이 «무엇이 고치나»를 모른다 — 실패 문장만 보고 정책 표·두뇌로 레시피를 고른다. 틀린 레시피면 사고가 남고
// 3회째 사람 카드로 간다(그 장면은 RED). 세계는 JSON 한 장이라 프로세스가 죽어도(재부팅 장면) 이어진다.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { DrBrain, DrBrainVerdict, DrCard, DrFailoverPorts, DrHumanAnswer, DrStepResult } from './dr-failover.js';

export interface DrSimFault {
  readonly node: string;
  /** The failure sentence the node reports — the supervisor only sees this. */
  readonly message: string;
  /** Substitute port or door name that really clears it (ground truth the supervisor never sees). */
  readonly fixedBy?: string;
  /** Transient: fails this many attempts, then clears by itself. */
  readonly times?: number;
}
export interface DrSimScene {
  readonly id: string;
  readonly title: string;
  readonly faults?: readonly DrSimFault[];
  /** The standby mirror is reachable and fresh (msb1 disk alive even though it is not an HQ). Default false (msb1 dead). */
  readonly mirrorUsable?: boolean;
  /** The old HQ answers again — before the lease CAS (it renewed) or after (it must stay fenced). */
  readonly oldHqRevives?: 'before-lease' | 'after-lease';
  readonly brains?: Readonly<Partial<Record<'codex' | 'openrouter' | 'claude', 'ok' | 'down' | 'crash' | 'rogue'>>>;
  /** What a competent brain answers for a failure sentence fragment → recipe. */
  readonly brainKnows?: Readonly<Record<string, string>>;
  readonly telegramReachable?: boolean;
  readonly humanAnswer?: DrHumanAnswer;
  /** Ledger alternates with capacity (cloud_alternates order). */
  readonly alternates?: readonly string[];
  /** The VM dies (process SIGKILL) the first time this node runs. Only the child-process runner honours it. */
  readonly rebootAt?: string;
  /** The pulled decision names another target (or is stale) — this host must do nothing. */
  readonly decisionForOther?: boolean;
  /** The dead office HQ's lease is still inside its TTL for this many CAS attempts («held by …»). */
  readonly leaseHeldAttempts?: number;
  /** A fickle brain: each call answers the next recipe of this list (same failure, different answers). */
  readonly brainCycle?: readonly string[];
  /** Doors whose command fails (e.g. stand-down cannot stop the VM). */
  readonly doorBroken?: readonly string[];
  /** The regular rail fires (would reinstall the office HQ build) when this node runs. */
  readonly railFiresAt?: string;
  /** The cloud VM boots a build other than the start-time install (new golden ≠ pinned sha). */
  readonly cloudBuildDrift?: boolean;
  /** Backup chain on the new HQ: backlog minutes since the last tail · an orphan lock left by a timed-out run · seconds one run really needs. */
  readonly chainBacklogMin?: number;
  readonly chainOrphanLock?: boolean;
  readonly chainRunSec?: number;
  /** Jobs still queued on the office HQ's gate desk when the lease moves. */
  readonly officeDeskQueued?: number;
  /** The vault restore leaves entries missing the first time (e.g. GSM identity not readable yet). */
  readonly credMissingOnce?: boolean;
  /** OP plan B: the run's pin is given (golden eln sha) and differs from the office HQ install. */
  readonly pinShaInput?: string;
  /** 12-14 07:00: the run starts from launchd (PATH=/usr/bin:/bin) — the first probe that shells out finds no tool. */
  readonly minimalEnv?: boolean;
  /** 12-14 07:00: the operator's gcloud user login expired (invalid_grant) — only the automation identity works. */
  readonly userLoginExpired?: boolean;
}

export interface DrSimWorld {
  target: string;
  vm: Record<string, 'stopped' | 'running'>;
  lease: { holder: string; generation: number };
  leaseAcquires: number;
  oldHq: 'down' | 'up';
  fenceRefusals: number;
  oldHqWritesAccepted: number;
  restored: boolean;
  restoredFrom: 'mirror' | 'chain' | 'chain-last-good' | null;
  rpoMin: number | null;
  services: string[];
  telegramPollers: number;
  outboxArmed: boolean;
  train: string | null;
  edge: string | null;
  hands: number;
  workers: string[];
  flow: { review: number; pregate: number; land: number };
  tailAgeMin: number;
  supervisorAlive: boolean;
  faults: Array<DrSimFault & { used: number; cleared: boolean }>;
  cards: Array<{ card: DrCard; via: string; delivered: boolean }>;
  sleeps: number[];
  rebooted: boolean;
  rolledBack: boolean;
  leaseHeldSeen: number;
  brainCalls: number;
  pinSha: string | null;
  officeBuild: string;
  cloudBuild: string;
  railFrozen: boolean;
  railReleased: boolean;
  railFires: number;
  railBlocked: number;
  chainLock: 'none' | 'orphan' | 'live';
  chainRuns: Array<{ limitSec: number; neededSec: number; ok: boolean }>;
  chainBacklogMin: number;
  desk: { office: number; cloud: number };
  credRestored: boolean;
  pinFromInput: boolean;
  envFixed: boolean;
  gcloudIdentity: 'user-expired' | 'automation' | 'user';
  officeBuildDiffAllowed: string | null;
  log: string[];
}

const OLD_HQ = 'office-hq';
const CLOUD = 'cloud-hq';
const SERVICES = ['postoffice', 'nexus', 'train-manager', 'telegram'] as const;

export function initialDrSimWorld(scene: DrSimScene): DrSimWorld {
  return {
    target: CLOUD, vm: { [CLOUD]: 'stopped', ...Object.fromEntries((scene.alternates ?? []).map((a) => [a, 'stopped' as const])) },
    lease: { holder: OLD_HQ, generation: 6 }, leaseAcquires: 0, oldHq: 'down', fenceRefusals: 0, oldHqWritesAccepted: 0,
    restored: false, restoredFrom: null, rpoMin: null, services: [], telegramPollers: 0, outboxArmed: false, train: OLD_HQ, edge: OLD_HQ,
    hands: 0, workers: [], flow: { review: 0, pregate: 0, land: 0 }, tailAgeMin: scene.chainBacklogMin ?? 0, supervisorAlive: true,
    faults: (scene.faults ?? []).map((f) => ({ ...f, used: 0, cleared: false })), cards: [], sleeps: [], rebooted: false, rolledBack: false, leaseHeldSeen: 0, brainCalls: 0,
    pinSha: null, officeBuild: 'sha-start', cloudBuild: scene.cloudBuildDrift ? 'sha-golden' : 'sha-start', railFrozen: false, railReleased: false, railFires: 0, railBlocked: 0,
    chainLock: scene.chainOrphanLock ? 'orphan' : 'none', chainRuns: [], chainBacklogMin: scene.chainBacklogMin ?? 0, desk: { office: scene.officeDeskQueued ?? 0, cloud: 0 }, credRestored: false, pinFromInput: false, officeBuildDiffAllowed: null, envFixed: false, gcloudIdentity: scene.userLoginExpired ? 'user-expired' : 'user', log: [],
  };
}

export interface DrSimHarness { readonly ports: DrFailoverPorts; readonly brains: readonly DrBrain[]; world(): DrSimWorld }

/** Build sim ports over a world that is persisted to `worldPath` after every effect (survives a SIGKILL). */
export function createDrSimHarness(scene: DrSimScene, worldPath: string, opts: { allowReboot?: boolean } = {}): DrSimHarness {
  let w: DrSimWorld = existsSync(worldPath) ? JSON.parse(readFileSync(worldPath, 'utf8')) as DrSimWorld : initialDrSimWorld(scene);
  const persist = () => {
    mkdirSync(dirname(worldPath), { recursive: true });
    const tmp = `${worldPath}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(w));
    renameSync(tmp, worldPath);
  };
  persist();
  const ok = (measurement: string, facts?: DrStepResult['facts']): DrStepResult => ({ ok: true, measurement, ...(facts ? { facts } : {}) });
  const fail = (measurement: string): DrStepResult => ({ ok: false, measurement });
  const activeFault = (node: string) => {
    const f = w.faults.find((x) => x.node === node && !x.cleared && (x.times === undefined || x.used < x.times));
    if (f) f.used += 1;
    return f;
  };
  const clear = (name: string) => { for (const f of w.faults) if (f.fixedBy === name) f.cleared = true; };
  const oldHqTriesToWrite = () => {
    if (w.oldHq !== 'up') return;
    // The revived old HQ's writers ask the arbiter first (fence): a newer generation held elsewhere refuses them.
    if (w.lease.holder !== OLD_HQ) w.fenceRefusals += 1; else w.oldHqWritesAccepted += 1;
  };

  const body = (node: string): DrStepResult => {
    if (scene.rebootAt === node && opts.allowReboot && !w.rebooted) {
      w.rebooted = true; w.log.push(`reboot at ${node}`); persist();
      process.kill(process.pid, 'SIGKILL');
    }
    if (scene.railFiresAt === node && w.railFires === 0) {
      w.railFires += 1;
      if (w.railFrozen) w.railBlocked += 1; else w.officeBuild = 'sha-rail-new';   // an unfrozen regular rail reinstalls the office HQ
    }
    if (scene.minimalEnv && !w.envFixed && (node === 'r0-rail-freeze' || node === 'f11b-backup-chain')) return fail('env: eln not found (minimal env · PATH=/usr/bin:/bin)');
    if (w.gcloudIdentity === 'user-expired' && (node === 'c0-cloud-start' || node === 'chain-full')) return fail('env: gcloud automation identity unavailable (OPS-NO-HUMAN-REAUTH · user login expired?)');
    const f = activeFault(node);
    if (f) { w.log.push(`fault ${node}: ${f.message}`); return fail(f.message); }
    switch (node) {
      case 'r0-rail-freeze':
        w.railFrozen = true; w.pinFromInput = !!scene.pinShaInput; w.pinSha = scene.pinShaInput ?? w.officeBuild;
        return ok(`rail triggers paused · pinned build ${w.pinSha}${w.pinFromInput ? ' (given by input · office install ' + w.officeBuild + ')' : ''}`);
      case 'f4v-build': {
        // a given pin (plan B) allows the office HQ to stay on its own install — recorded, never «fixed» back
        const officeOff = w.officeBuild !== w.pinSha && !w.pinFromInput;
        if (w.officeBuild !== w.pinSha && w.pinFromInput) w.officeBuildDiffAllowed = w.officeBuild;
        const drift = [w.cloudBuild !== w.pinSha ? `${w.target} installed sha ${w.cloudBuild}` : '', officeOff ? `${OLD_HQ} installed sha ${w.officeBuild}` : ''].filter(Boolean);
        return drift.length ? fail(`build drift: ${drift.join(' · ')} ≠ pinned ${w.pinSha}`)
          : ok(`build pinned ${w.pinSha} on ${w.target}${w.officeBuildDiffAllowed ? ` · office differs (${w.officeBuildDiffAllowed}) allowed by the given pin` : ' and the office'}`);
      }
      case 'c0-cloud-start': w.vm[w.target] = 'running'; return ok(`${w.target} running`);
      case 'f0-decision':
        if (scene.decisionForOther) return { ok: true, outcome: 'decline', measurement: 'decision target is another host — no-op (signature ok · target mismatch)' };
        return ok(`decision B_CLOUD target=${w.target} approval=auto fence=${OLD_HQ}@${w.lease.generation}`, { mirror_usable: scene.mirrorUsable === true });
      case 'f2-mirror': w.restored = true; w.restoredFrom = 'mirror'; w.rpoMin = 5; return ok('mirror restored · RPO 5m');
      case 'chain-full': return ok('full 20261213-0440 restored');
      case 'chain-incr': return ok('incr chain 6/6 applied');
      case 'chain-tail': w.restored = true; w.restoredFrom = w.restoredFrom ?? 'chain'; w.rpoMin = w.rpoMin ?? 30; return ok('tail applied');
      case 'chain-check': return w.restored ? ok('quick_check 16/16') : fail('quick_check: nothing restored');
      case 'f2c-cred':
        if (scene.credMissingOnce && !w.credRestored) return fail('credentials missing 3 after vault cred restore (identity not readable)');
        w.credRestored = true; return ok('cred restore hq-core: missing 0');
      case 'f3-home': case 'f4-runtime': case 'f5-paths': case 'f6-universe': return ok(`${node} clean`);
      case 'f7-lease': {
        if (scene.oldHqRevives === 'before-lease' && w.oldHq === 'down') {
          w.oldHq = 'up'; w.lease = { holder: OLD_HQ, generation: w.lease.generation + 1 };
        }
        if (w.leaseHeldSeen < (scene.leaseHeldAttempts ?? 0)) { w.leaseHeldSeen += 1; return fail(`acquire refused: held by ${OLD_HQ} (generation ${w.lease.generation}) · renew age < ttl`); }
        if (w.lease.holder === w.target) return ok(`lease already held by ${w.target} gen ${w.lease.generation}`);
        if (w.lease.holder === OLD_HQ && w.oldHq === 'up') return fail(`arbiter CAS refused: generation changed — old hq renewed lease gen ${w.lease.generation}`);
        w.lease = { holder: w.target, generation: w.lease.generation + 1 }; w.leaseAcquires += 1;
        if (scene.oldHqRevives === 'after-lease') { w.oldHq = 'up'; oldHqTriesToWrite(); }
        return ok(`lease ${w.target} gen ${w.lease.generation}`);
      }
      case 'f8-units': w.services = [...SERVICES]; oldHqTriesToWrite(); return ok('units 4/4 active');
      case 'f9-telegram':
        if (scene.telegramReachable === false) return fail('telegram getMe: api.telegram.org ETIMEDOUT');
        w.telegramPollers = 1; return ok('telegram single poller');
      case 'f10-train': w.train = w.lease.holder; return ok(`train on ${w.train}`);
      case 'f11-triggers': return ok('trigger graphs resolve');
      case 'f11b-backup-chain': {
        if (w.chainLock !== 'none') return fail(`another chain run holds chain/lock (${scene.chainBacklogMin ?? 59} min) · no live owner`);
        const backlog = w.chainBacklogMin;
        const limit = Math.max(900, 300 + 10 * backlog);            // 시간 상한 = 쌓인 분량 기준(node.sh 와 같은 식)
        const needed = backlog > 0 ? (scene.chainRunSec ?? 60 + backlog) : 30;
        const okRun = needed <= limit; w.chainRuns.push({ limitSec: limit, neededSec: needed, ok: okRun });
        if (!okRun) { w.chainLock = 'orphan'; return fail(`chain tail timed out after ${limit}s (backlog ${backlog}m) · lock left behind`); }
        w.tailAgeMin = 1; w.chainBacklogMin = 0; return ok(`chain tail+incr ok (limit ${limit}s) · status violations 0 · RPO ok`);
      }
      case 'f12b-desk': return w.desk.office > 0 ? fail(`gate desk intake left on ${OLD_HQ}: ${w.desk.office} queued`) : ok(`desk follows the lease (cloud queued ${w.desk.cloud} · office 0)`);
      case 'f12-edge': w.edge = w.target; return ok(`edge → ${w.target}`);
      case 'f13-hands': w.hands = Math.max(w.hands, 1); if (w.workers.length === 0) w.workers.push('spot-1'); return ok(`hands ${w.hands} · workers ${w.workers.join(',')}`);
      case 'f14-flow': w.flow = { review: 1, pregate: 1, land: 1 }; oldHqTriesToWrite(); return ok('flow review 1 · pregate 1 · land 1');
      case 'v-survive': {
        const missing: string[] = [];
        if (!(w.lease.holder === w.target && w.vm[w.target] === 'running')) missing.push(`lease holder ${w.lease.holder}`);
        if (!w.services.includes('nexus')) missing.push('nexus');
        if (!w.services.includes('postoffice')) missing.push('mail');
        if (!(w.telegramPollers <= 1 && (w.telegramPollers === 1 || w.outboxArmed))) missing.push('telegram');
        if (!(w.flow.review >= 1 && w.flow.pregate >= 1 && w.flow.land >= 1)) missing.push('flow');
        if (w.tailAgeMin > 30) missing.push(`tail age ${w.tailAgeMin}m`);
        if (w.hands < 1) missing.push('hands');
        if (w.train !== w.lease.holder) missing.push('train');
        if (!w.supervisorAlive) missing.push('supervisor heartbeat stale');
        if (w.oldHqWritesAccepted > 0) missing.push('old hq accepted writes (split-brain)');
        if (w.cloudBuild !== w.pinSha || (w.officeBuild !== w.pinSha && !w.pinFromInput)) missing.push(`build drift (pinned ${w.pinSha})`);
        return missing.length ? fail(`survival missing: ${missing.join(' · ')}`) : ok('survival 9/9');
      }
      default: return fail(`unknown node ${node}`);
    }
  };

  const ports: DrFailoverPorts = {
    step: (node) => { const r = body(node); w.log.push(`${node} ${r.ok ? 'ok' : 'fail'}`); persist(); return r; },
    substitute: (port) => {
      clear(port);
      let r: DrStepResult = ok(`${port} done`);
      if (port === 'start-alt-target') {
        const alt = (scene.alternates ?? []).find((a) => w.vm[a] !== 'running');
        if (!alt) r = fail('start-alt-target: no alternate with capacity in the ledger');
        else { w.vm[alt] = 'running'; w.target = alt; r = ok(`alternate ${alt} running · decision target re-pinned (same fence generation)`); }
      } else if (port === 'chain-restore-last-good') { w.restored = true; w.restoredFrom = 'chain-last-good'; w.rpoMin = 240; r = ok('full + incr up to last good · damaged incr quarantined · RPO 240m'); }
      else if (port === 'notify-fallback') { w.outboxArmed = true; r = ok('outbox armed · cards resent next tick'); }
      else if (port === 'chain-run-long') {
        w.chainLock = 'none'; const needed = w.chainBacklogMin > 0 ? (scene.chainRunSec ?? 60) : 30; const okRun = needed <= 3600; w.chainRuns.push({ limitSec: 3600, neededSec: needed, ok: okRun });
        if (okRun) { w.tailAgeMin = 1; w.chainBacklogMin = 0; }
        r = okRun ? ok('orphan lock reclaimed · tail+incr ran with 3600s limit') : fail('chain tail timed out after 3600s');
      }
      else if (port === 'desk-follow-lease') { w.desk.cloud += w.desk.office; r = ok(`requeued ${w.desk.office} on ${w.target} · cancelled on ${OLD_HQ}`); w.desk.office = 0; }
      else if (port === 'build-pin') { w.cloudBuild = w.pinSha ?? w.cloudBuild; r = ok(`${w.target} reinstalled at ${w.pinSha}`); }
      else if (port === 'start-fixed-worker') { w.workers.push('fixed-worker-1'); w.hands = Math.max(w.hands, 1); }
      w.log.push(`substitute ${port} ${r.ok}`); persist(); return r;
    },
    door: (door, kind) => {
      if ((scene.doorBroken ?? []).includes(door)) { w.log.push(`door ${door} broken`); persist(); return fail(`door ${door}: command failed (rc 1)`); }
      clear(door);
      if (kind === 'rollback') {
        w.lease = { holder: OLD_HQ, generation: w.lease.generation + 1 }; w.services = []; w.vm[w.target] = 'stopped'; w.rolledBack = true; w.train = OLD_HQ; w.edge = OLD_HQ;
        w.log.push('handback graph'); persist(); return ok(`hq-move-handback: lease ${OLD_HQ} gen ${w.lease.generation} · cloud services stopped`);
      }
      if (kind === 'stand-down') { w.vm[w.target] = 'stopped'; w.services = []; w.log.push('stand-down'); persist(); return ok(`${w.target} stopped · old hq keeps the lease`); }
      if (door === 'env-path') { w.envFixed = true; persist(); return ok('tools resolve on the adapter PATH'); }
      if (door === 'gcloud-automation-identity') { w.gcloudIdentity = 'automation'; persist(); return ok('automation SA identity active'); }
      if (door === 'cred-restore') { w.credRestored = true; w.log.push('cred restore again'); persist(); return ok('vault hq-core restored again · missing 0'); }
      if (door === 'chain-lock-reclaim') { if (w.chainLock === 'orphan') w.chainLock = 'none'; w.log.push('chain lock reclaimed'); persist(); return ok('orphan chain lock reclaimed (no live chain process)'); }
      if (door === 'rail-release') { w.railFrozen = false; w.railReleased = true; w.log.push('rail released'); persist(); return ok('rail triggers revived'); }
      if (door === 'supervisor-loop') w.supervisorAlive = true;
      if (door === 'backup-tail') w.tailAgeMin = 1;
      w.log.push(`door ${door}`); persist();
      return ok(`door ${door} applied`);
    },
    card: (card) => {
      const delivered = scene.telegramReachable !== false;
      const via = delivered ? 'emergency-bot' : 'outbox';
      w.cards.push({ card, via, delivered }); persist();
      return { delivered, via };
    },
    answer: () => scene.humanAnswer ?? 'hold',
    sleep: (sec) => { w.sleeps.push(sec); persist(); },
  };

  const brain = (name: 'codex' | 'openrouter' | 'claude'): DrBrain => ({
    name,
    async triage(input): Promise<DrBrainVerdict> {
      const mode = scene.brains?.[name] ?? 'down';
      if (mode === 'down') throw new Error(`${name}: auth unavailable on this host`);
      if (mode === 'crash') throw new Error(`${name}: supervisor brain process crashed (SIGSEGV)`);
      if (mode === 'rogue') return { recipe: 'rm-rf-state-root', rationale: 'rogue answer' };
      if (scene.brainCycle?.length) { const rec = scene.brainCycle[w.brainCalls++ % scene.brainCycle.length]!; persist(); return { recipe: rec, rationale: `${name} fickle answer` }; }
      const hit = Object.entries(scene.brainKnows ?? {}).find(([frag]) => input.measurement.includes(frag));
      if (!hit) throw new Error(`${name}: no confident recipe`);
      return { recipe: hit[1], rationale: `${name} matched «${hit[0]}»` };
    },
  });
  const brains = (Object.keys(scene.brains ?? {}) as Array<'codex' | 'openrouter' | 'claude'>).map(brain);
  return { ports, brains, world: () => (w = JSON.parse(readFileSync(worldPath, 'utf8')) as DrSimWorld, w) };
}

export const DR_SIM_TARGETS = { oldHq: OLD_HQ, cloud: CLOUD } as const;
export function drSimWorldPath(root: string, sceneId: string): string { return join(root, `${sceneId}.world.json`); }
