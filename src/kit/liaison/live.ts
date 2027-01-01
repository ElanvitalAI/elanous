import { watchNumbers } from '../director-catch/axes.js';
import { installLag } from '../pipeline-check/install-lag.js';
// kit/liaison live ports — LIAISON-MAP (B)·(C): the pulse's throughput run writes the ONE situation file every turn reads, and
// turns its «land graph landed 0 · PRs ready» constraint into the land-stall incident (opened while it holds · resolved when it
// clears) so the liaison-map subscribers hear it. Fail-open everywhere: a broken read leaves the previous file / no incident.
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { eventOf, loadLiaisonMap, REPO_ROOT, resourceMeasures, situationFrom, SITUATION_FILE, type Situation } from './index.js';

import { blockResolveLatency, readyClaimsPerHour, readPrescriptionLatency } from './flow-measures.js';
import { cellBlocksPath, readCellBlockRows } from '../../steward/space/cell-block.js';
import { releaseLedgerRoot } from '../../instance/resolve.js';
import { listChecklist } from '../../release-loop/checklist.js';

type TpSnap = Parameters<typeof situationFrom>[0] & {
  readonly version?: string | null;
  readonly supplyVersion?: { readonly version: string };
};

/** The fed snapshots dir (`eln fed snapshot` latest.json lives here) — the situation file sits next to it. */
export function situationDir(root?: string): string {
  const { snapshotDir } = require('../../fed-observe/fed-observe-cli.js') as typeof import('../../fed-observe/fed-observe-cli.js');
  return snapshotDir(root);
}

/** Build ⊕ write `<snapshots>/situation.json` (atomic). Returns the situation (null = write failed). */
export function writeSituation(
  stateRoot: string,
  tp: TpSnap,
  dir: string = situationDir(stateRoot),
  options: { reviewCap?: () => number | null; handSwitch?: HandSwitchRead; resourceLedger?: string; aExecutionKpi?: () => Situation['aExecutionKpi']; outputDir?: string } = {},
): Situation | null {
  try {
    let openBlocks: Record<string, number> | null = null; let judgeWaitMin: number | null = null;
    try {
      const fed = JSON.parse(readFileSync(join(dir, 'latest.json'), 'utf8')) as { openBlocks?: { byOn?: Record<string, number> } | null; judge?: { medianWaitMin?: number | null } | null };
      openBlocks = fed.openBlocks?.byOn ?? null; judgeWaitMin = fed.judge?.medianWaitMin ?? null;
    } catch { /* no fed snapshot yet → those numbers read «?» */ }
    let openIncidents: number | null = null;
    try {
      const k = require('../incident/index.js') as typeof import('../incident/index.js');
      const { policy } = k.loadIncidentPolicy();
      if (policy) openIncidents = k.readIncidents({ stateRoot, policy }).filter(i => i.state !== 'resolved').length;
    } catch { openIncidents = null; }
    let reviewWaiting: number | null = null; let reviewDeadRows: number | null = null; let reviewSlots: number | null = null;
    try {
      const { liveReviewSlots } = require('../stage-slots/live.js') as typeof import('../stage-slots/live.js');
      reviewSlots = options.reviewCap ? options.reviewCap() : liveReviewSlots({ stateRoot })?.cap ?? null;
    } catch { /* unknown cap */ }
    // REVIEW-STAGE-ONE-LEDGER (SITUATION-REVIEW-QUEUE): read review queue counts from the ONE review stage ledger first;
    // fall back to land-graph/ledger.jsonl only when the review stage ledger has not been created yet.
    let reviewQueue: Situation['reviewQueue'] = null;
    let reviewProjection: ReturnType<typeof import('../stage-ledger/review.js').projectReviewLedger> | null = null;
    const stage = require('../stage-ledger/review.js') as typeof import('../stage-ledger/review.js');
    const live = require('../stage-ledger/review-live.js') as typeof import('../stage-ledger/review-live.js');
    const pidAlive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };
    const opts = { nowMs: new Date(tp.now).getTime(), staleMin: live.liveReviewStagePolicy().policy?.slot.staleMin ?? 15, cap: reviewSlots, pidAlive };
    try {
      const { stageLedgerPath } = require('../stage-ledger/index.js') as typeof import('../stage-ledger/index.js');
      if (existsSync(stageLedgerPath(stateRoot, stage.REVIEW_STAGE))) {
        const read = stage.fileReviewLedgerStore(stateRoot).read();
        if (read.ok) {
          reviewProjection = stage.projectReviewLedger(read.rows);
          reviewQueue = stage.readReviewQueueSummary(reviewProjection, opts);
          reviewWaiting = reviewQueue.waiting;
        }
      }
    } catch { reviewQueue = null; }
    try {
      const { reviewWaitsFromLedger, readReviewLoopState, runKey } = require('../review-loop/index.js') as typeof import('../review-loop/index.js');
      const { agentHome } = require('../../loop-agent/memory.js') as typeof import('../../loop-agent/memory.js');
      const { loadCard } = require('../../loop-agent/card.js') as typeof import('../../loop-agent/card.js');
      const { classifyReviewRetry, liveReviewLoopDeps } = require('../../loop-agent/v3/review-loop-kind.js') as typeof import('../../loop-agent/v3/review-loop-kind.js');
      const card = loadCard('review-loop');
      const retryMax = card.policies?.retry_max; const retryExpireMin = card.policies?.retry_expire_min;
      if (retryMax === undefined || retryExpireMin === undefined) throw new Error('review retry policy unavailable');
      const policy = { retryMax, retryExpireMin };
      const state = readReviewLoopState(agentHome(stateRoot, 'review-loop'));
      const deps = liveReviewLoopDeps({ stateRoot, card });
      const dead = (w: { pr: number; head: string; trainRepo?: string | null; trainAskedAt?: string | null }) => {
        const headKey = runKey(w.pr, w.head);
        const hasIdentity = Object.keys(state.retries).some(k => k.startsWith(`${w.pr}@id:`));
        const k = hasIdentity ? runKey(w.pr, w.head, deps.identityKey?.(w.pr, w.head, w.trainRepo ?? undefined)) : headKey;
        return classifyReviewRetry(state.retries[k] ?? 0, state.retryFailedAt?.[k], w.trainAskedAt ?? undefined, new Date(tp.now), policy);
      };
      if (reviewQueue && reviewProjection) {
        const pending = reviewProjection.list.filter(w => w.state === 'requested' || w.state === 'assigned' || w.state === 'running' || (w.state === 'result' && !w.reviewed));
        const live = pending.filter(w => !dead(w));
        const waiting = stage.readReviewQueueSummary({ ...reviewProjection, list: live }, opts).waiting;
        reviewQueue = { ...reviewQueue, waiting };
        reviewWaiting = waiting;
        reviewDeadRows = pending.length - live.length;
      } else {
        const rows = readFileSync(join(stateRoot, 'land-graph', 'ledger.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
        const waits = reviewWaitsFromLedger(rows);
        const live = waits.filter(w => !dead(w));
        reviewWaiting = live.length;
        reviewDeadRows = waits.length - live.length;
      }
    } catch { /* unknown ledger or retry state leaves the original read unchanged */ }
    // RAIL-ACTOR-LEDGER: «마지막 설치 · 행위자» from the rail stage ledger (fail-open: unread → no line)
    let lastInstall: Situation['lastInstall'] = null;
    try {
      const sl = require('../stage-ledger/rail.js') as typeof import('../stage-ledger/rail.js');
      const { policy } = sl.loadRailPolicy();
      const e = policy ? sl.lastInstall(policy, sl.projectRail(sl.readRailRows(stateRoot))) : null;
      if (e) lastInstall = { at: e.requestedAt, host: e.host, kind: e.kind, outcome: e.outcome, actor: e.actor, target: e.target };
    } catch { lastInstall = null; }
    // RES-MAINT-WINDOW-ON-BOARD: «정비 N · 복귀 HH:MM» from the world rows the guardian maintenance tick writes (fail-open: unread → no segment)
    let maintenance: Situation['maintenance'] = null;
    try {
      const { readWorldView } = require('../../resource-ledger/room-view.js') as typeof import('../../resource-ledger/room-view.js');
      const { maintStateOf } = require('../../guardian-agent/maintenance.js') as typeof import('../../guardian-agent/maintenance.js');
      const out = readWorldView(options.resourceLedger, new Date(tp.now)).actors.flatMap(a => {
        if (a.kind !== 'host' || !a.host) return [];
        const m = maintStateOf(a.meta);
        return m.phase === 'pool' ? [] : [{ host: a.host, phase: m.phase, until: m.windowEnd ?? null }];
      }).sort((x, y) => (x.until ?? '9').localeCompare(y.until ?? '9') || x.host.localeCompare(y.host));
      maintenance = { hosts: out };
    } catch { maintenance = null; }
    // WIP-GUARD-AUTOPARK «손 전환 지연» (배정 A = DSP · numbers = dsp agent.yaml policies) — local files only.
    let handSwitch: Situation['handSwitch'] = null;
    try { handSwitch = readHandSwitch(stateRoot, dir, options.handSwitch); } catch { handSwitch = null; }
    let aExecutionKpi: Situation['aExecutionKpi'] = undefined;
    if (options.aExecutionKpi) { try { aExecutionKpi = options.aExecutionKpi(); } catch { aExecutionKpi = null; } }
    // REPAIR-LANE «수리 레인 대기 N · 오늘 수리 N · 수리 불가 N» (landing-heal's board · local file · unread → no line)
    let repairLane: Situation['repairLane'] = null;
    try { repairLane = (require('../smart-merge/repair-lane.js') as typeof import('../smart-merge/repair-lane.js')).readRepairBoard(stateRoot); } catch { repairLane = null; }
    // HQ-STANDBY-READINESS-GRAPH «대기 본부» (board row hq_standby · A = GUARDIAN) — the readiness graph's ready.json · unread → null.
    let hqStandby: Situation['hqStandby'] = null;
    try { hqStandby = readHqStandbyRow(stateRoot); } catch { hqStandby = null; }
    // GUARDIAN-CAPACITY-DOOR: resource KPI numbers (A = GUARDIAN) from the guardian's own snapshots — local files only
    const readJ = (f: string): unknown => { try { return JSON.parse(readFileSync(join(stateRoot, 'loop-agents', 'guardian', f), 'utf8')); } catch { return null; } };
    const res = resourceMeasures(readJ('last-pulse.json'), readJ('burst-ready.json'));
    // PIPELINE-RNR-ONE-STREAM: the judge stage's wait from its A's own tick file first (one writer · graphs/contracts/pipeline.yaml) —
    // the fed snapshot's judge median is the fallback · the pipeline board (kit/pipeline · a pure fold of the op-phase capacity rows ⊕
    // the guardian's stage-slots.json) gives the COS balance breaches and the guardian supply lag.
    try {
      const jt = JSON.parse(readFileSync(join(stateRoot, 'loop-agents', 'judge-butler', 'last-tick.json'), 'utf8')) as { kpi?: { judgeQueueMedianWaitMin?: unknown } };
      if (typeof jt.kpi?.judgeQueueMedianWaitMin === 'number') judgeWaitMin = jt.kpi.judgeQueueMedianWaitMin;
    } catch { /* fed snapshot value stands */ }
    const reviewWaitingOverSlots = reviewWaiting !== null && reviewSlots !== null ? Math.max(0, reviewWaiting - reviewSlots) : null;
    let pipe: { pipelineBalanceBreaches: number | null; pipelineSupplyLagMaxMin: number | null; pipeline: string | null } = { pipelineBalanceBreaches: null, pipelineSupplyLagMaxMin: null, pipeline: null };
    try {
      const pl = require('../pipeline/live.js') as typeof import('../pipeline/live.js');
      const b = pl.livePipelineBoard(stateRoot, Date.parse(tp.now) || Date.now());
      if (b) pipe = { pipelineBalanceBreaches: b.balanceBreaches.length, pipelineSupplyLagMaxMin: b.supplyLagMaxMin, pipeline: (require('../pipeline/index.js') as typeof import('../pipeline/index.js')).boardLine(b) };
    } catch { /* board unread → «?» */ }
    const nowMs = Date.parse(tp.now);
    let readyToClaimPerH: number | null = null;
    let blockResolveP50Min: number | null = null;
    let fleetGoalsDonePerHour: number | null = null;
    try {
      const tick = JSON.parse(readFileSync(join(stateRoot, 'loop-agents', 'fleet-lead', 'last-tick.json'), 'utf8'));
      if (typeof tick.fleet_goals_done_per_hour === 'number' && nowMs - tick.at < 3_600_000) fleetGoalsDonePerHour = tick.fleet_goals_done_per_hour;
    } catch { /* no current fleet observation */ }
    let fleetGoalsToPrRatio: number | null = null;
    const version = tp.supplyVersion?.version ?? tp.version;
    try { if (version) {
      // CELL-OWNERSHIP-SPLIT C3 — the board supply rate counts board cells only (mail / incident lanes off · work-pull.yaml ownership).
      const wp = require('../work-pull/index.js') as typeof import('../work-pull/index.js');
      const own = wp.livePullPolicy().policy.ownership;
      readyToClaimPerH = readyClaimsPerHour(listChecklist(version, releaseLedgerRoot()).history, nowMs, own?.split ? { offPool: (id) => !!wp.offPoolLane(id, own), writerClaims: true } : {});
    } } catch { /* checklist unavailable */ }
    // SUPPLY-KPI-PICKABLE-PER-IDLE: BRD's control KPI — the conductor's own pick predicate over the release line ÷ idle bodies
    let supply: import('../supply-pickable/live.js').SupplyPickableReading | null = null;
    try { supply = (require('../supply-pickable/live.js') as typeof import('../supply-pickable/live.js')).liveSupplyPickable(stateRoot, nowMs); } catch { supply = null; }
    try { blockResolveP50Min = blockResolveLatency(readCellBlockRows(cellBlocksPath(stateRoot)), nowMs); } catch { /* ledger unavailable */ }
    try {
      const tick = JSON.parse(readFileSync(join(stateRoot, 'loop-agents', 'fleet-conductor', 'last-tick.json'), 'utf8'));
      if (typeof tick.kpi?.goals_to_pr_ratio === 'number') fleetGoalsToPrRatio = tick.kpi.goals_to_pr_ratio;
    } catch { /* conductor has not reported */ }
    // PREGATE-DESK-KPI-CORE-PROOF: GATE-DESK's pregate KPI row (its tick's kpi · first window) — unread / null stays null (unmeasured Rx)
    const deskKpi = ((): Record<'pregateCoreProofRed' | 'pregateCoreProofUnmeasured' | 'pregateRatchetRed', number | null> => {
      const out = { pregateCoreProofRed: null, pregateCoreProofUnmeasured: null, pregateRatchetRed: null } as Record<'pregateCoreProofRed' | 'pregateCoreProofUnmeasured' | 'pregateRatchetRed', number | null>;
      try {
        const kpi = (JSON.parse(readFileSync(join(stateRoot, 'loop-agents', 'gate-desk', 'last-tick.json'), 'utf8')) as { kpi?: Record<string, unknown> }).kpi;
        for (const key of Object.keys(out) as Array<keyof typeof out>) if (typeof kpi?.[key] === 'number') out[key] = kpi[key] as number;
      } catch { /* the desk has not reported */ }
      return out;
    })();
    // PR-INVENTORY-KPI: the «PR 재고» stage (A = TC) — the PR triage's last inventory (land-graph/pr-triage.json) · absent / stale → null each
    let inventory: import('../pr-aging/inventory.js').PrInventoryMeasures = { openPrInventory: null, prAgeP90H: null, draftStale24h: null, redFailUntouched4h: null, passedWaiting1h: null };
    try {
      const inv = require('../pr-aging/inventory.js') as typeof import('../pr-aging/inventory.js');
      inventory = inv.readInventoryMeasures(join(stateRoot, 'land-graph', 'pr-triage.json'), Number.isFinite(nowMs) ? nowMs : Date.now());
    } catch { /* unread → unmeasured */ }
    // Each owner writes its own metric; missing or malformed values remain unmeasured.
    const ownerMetric = (agent: string, file: string, field: string, nested = false): number | null => {
      try {
        const row = JSON.parse(readFileSync(join(stateRoot, 'loop-agents', agent, file), 'utf8'));
        const value = nested ? row?.kpi?.[field] : row?.[field];
        return typeof value === 'number' && Number.isFinite(value) ? value : null;
      } catch { return null; }
    };
    const seatAndGoalMin = ownerMetric('dsp', 'fleet-seats.json', 'seat_and_goal_min', true);
    const capGapResolveRatio = ownerMetric('heal', 'last-tick.json', 'cap_gap_resolve_ratio');
    // BRD's and GUARDIAN's primary KPI, each from the file its writer keeps; an old file is unmeasured, never its last good number.
    const at = Number.isFinite(nowMs) ? nowMs : Date.now();
    let placeableRosterDepth: number | null = null, goalRoomWaitMin: number | null = null;
    try {
      const d = (require('../supply-refill/depth.js') as typeof import('../supply-refill/depth.js')).latest(stateRoot, at)?.placeable;
      if (typeof d === 'number' && Number.isFinite(d)) placeableRosterDepth = d;
    } catch { /* unread → unmeasured */ }
    try {
      const f = JSON.parse(readFileSync(join(stateRoot, 'loop-agents', 'guardian', 'room-flow.json'), 'utf8')) as { at?: unknown };
      const sp = require('../supply-pickable/live.js') as typeof import('../supply-pickable/live.js');
      if (sp.fresh(f.at, at, sp.supplyPickablePolicy().freshMin)) goalRoomWaitMin = ownerMetric('guardian', 'room-flow.json', 'goal_room_wait_min', true);
    } catch { /* unread → unmeasured */ }
    const s = { ...watchNumbers(stateRoot, nowMs), opsInstallLagMin: installLag(nowMs), readyToClaimPerH, seatAndGoalMin, capGapResolveRatio, placeableRosterDepth, goalRoomWaitMin,
      pickablePerIdle: supply?.pickablePerIdle ?? null, pickableGoals: supply?.pickableGoals ?? null, pickableIdle: supply?.idleBodies ?? null,
      pickableWhy: supply?.pickableWhy ?? null, pickableFloor: supply?.pickableFloor ?? null, blockResolveP50Min, fleetGoalsDonePerHour, fleetGoalsToPrRatio, ...deskKpi, ...inventory, prescriptionConsumeP50Min: readPrescriptionLatency(stateRoot, nowMs)?.p50Min ?? null,
      ...situationFrom(tp, { openBlocks, judgeWaitMin, openIncidents, reviewWaiting, reviewSlots }), lastInstall, reviewQueue, reviewWaitingOverSlots, reviewDeadRows, ...pipe,
      handSwitch, handSwitchP50: handSwitch?.p50Min ?? null, repairLane, hqStandby, maintenance, ...res, ...(aExecutionKpi !== undefined ? { aExecutionKpi } : {}) };
    const outputDir = options.outputDir ?? dir;
    mkdirSync(outputDir, { recursive: true });
    const tmp = join(outputDir, `${SITUATION_FILE}.${process.pid}.tmp`);
    writeFileSync(tmp, JSON.stringify(s)); renameSync(tmp, join(outputDir, SITUATION_FILE));
    unmeasuredKpiRx(stateRoot, s as unknown as Record<string, unknown>, new Date(Number.isFinite(nowMs) ? nowMs : Date.now()));
    return s;
  } catch { return null; }
}

/** KPI-TREE-NO-NULL-MEASURE (ELAN-V2 V2 · «unknown = red»): every KPI tree node whose measure is null — or read null on this
 *  situation — opens one «unmeasured» Rx to its owner per day (kit/elan-ledger · <stateRoot>/elan/kpi-tree/rx.jsonl); the same
 *  read sweeps that ledger (measured → verified · a day unmeasured → OP → DIRECTOR). Best-effort: the situation is already written. */
export function unmeasuredKpiRx(stateRoot: string, situation: Readonly<Record<string, unknown>>, now: Date): number {
  try {
    const el = require('../elan-ledger/index.js') as typeof import('../elan-ledger/index.js');
    const map = loadLiaisonMap();
    if (!map) return 0;
    const p = el.loadElanLedgerPolicy(); const file = el.rxPath(stateRoot, 'kpi-tree', {}, p);
    const measureOf = new Map(map.kpiTree.stages.map(st => [st.kpi, st.measure]));
    el.sweepRxFile(file, now, kpi => { const m = measureOf.get(kpi); const v = m ? situation[m] : null; return typeof v === 'number' && Number.isFinite(v) ? v : null; }, p, el.fileProbe(stateRoot));
    return el.appendRxOnce(file, el.unmeasuredRx(map.kpiTree.stages, m => situation[m], now, p)).length;
  } catch { return 0; }
}

/** HQ-STANDBY-READINESS-GRAPH — the situation's hq_standby row from <stateRoot>/hq-standby/ready.json (null = not written / unreadable). */
export function readHqStandbyRow(stateRoot: string): NonNullable<Situation['hqStandby']> | null {
  const { readHqReady } = require('../../hq/standby-readiness-live.js') as typeof import('../../hq/standby-readiness-live.js');
  const { hqStandbyRow } = require('../../hq/standby-readiness.js') as typeof import('../../hq/standby-readiness.js');
  return hqStandbyRow(readHqReady(stateRoot));
}

/** Test seam: the hand-switch sources ⊕ clock (absent = live). */
export interface HandSwitchRead { readonly sources?: import('../work-pull/hand-switch-live.js').HandSwitchSources; readonly nowMs?: number; readonly wantMin?: number; readonly slowMin?: number; readonly windowH?: number }

/** The DSP numbers (dsp agent.yaml policies · hand_switch_p50_max_min · hand_switch_incident_min · hand_switch_window_h)
 *  · unreadable = 3 / 10 / 24. */
export function handSwitchPolicy(repoRoot: string = REPO_ROOT): { wantMin: number; slowMin: number; windowH: number } {
  try {
    const { lintAgentDir } = require('../../loop-agent/v3/agent-yaml.js') as typeof import('../../loop-agent/v3/agent-yaml.js');
    const p = lintAgentDir(join(repoRoot, 'graphs/loop-agents/dsp')).compiled?.policies ?? {};
    return { wantMin: p.hand_switch_p50_max_min ?? 3, slowMin: p.hand_switch_incident_min ?? 10, windowH: p.hand_switch_window_h ?? 24 };
  } catch { return { wantMin: 3, slowMin: 10, windowH: 24 }; }
}

/** The «손 전환 지연» reading the situation carries (null = unread). */
export function readHandSwitch(stateRoot: string, snapshotDir: string, seam: HandSwitchRead = {}): NonNullable<Situation['handSwitch']> | null {
  const hs = require('../work-pull/hand-switch-live.js') as typeof import('../work-pull/hand-switch-live.js');
  const pol = seam.wantMin !== undefined && seam.slowMin !== undefined ? { wantMin: seam.wantMin, slowMin: seam.slowMin, windowH: seam.windowH ?? 24 } : handSwitchPolicy();
  const h = hs.handSwitchFrom(seam.sources ?? hs.liveHandSwitchSources(stateRoot, { snapshotDir }), seam.nowMs ?? Date.now(), pol.slowMin, pol.windowH * 3_600_000);
  return { p50Min: h.p50Min, closed: h.closed, wantMin: pol.wantMin, slowMin: pol.slowMin,
    slow: h.slow.map((e) => ({ seat: e.seat, minutes: Math.round(e.minutes * 10) / 10, ...(e.reason ? { reason: e.reason } : {}), ref: e.ref, why: e.why })), ...(h.unread.length ? { unread: h.unread } : {}) };
}

export const LAND_STALL_KEY = 'land-stall';
/** The land-stall incident follows the throughput verdict: active `land-dead` → raise (merge while it holds) · gone → resolve. */
export function syncLandStall(stateRoot: string, stall: { signal: string } | null, now: Date): 'opened' | 'merged' | 'resolved' | 'none' {
  try {
    const k = require('../incident/index.js') as typeof import('../incident/index.js');
    const live = require('../incident/live.js') as typeof import('../incident/live.js');
    const io = live.liveIncidentIo(stateRoot, live.msgStoreMail('THROUGHPUT'));
    if (!io) return 'none';
    if (!stall) return k.resolve(io, LAND_STALL_KEY, { by: 'THROUGHPUT', why: '착지 다시 흐름(처리량 판정에 land-dead 없음)' }, now) ? 'resolved' : 'none';
    const map = loadLiaisonMap();
    const owner = (map && eventOf(map, LAND_STALL_KEY)?.owner) || 'TRAIN-MANAGER';
    const r = k.raise(io, { key: LAND_STALL_KEY, owner, by: 'THROUGHPUT', severity: 'P0', detail: `착지 정지 — ${stall.signal}` }, now);
    return r.outcome === 'opened' ? 'opened' : r.outcome === 'merged' ? 'merged' : 'none';
  } catch { return 'none'; }
}
