import { jointKpi, formatJointKpi } from '../kit/fleet-spot-kpi/index.js';
import { readJudgeStage, judgeStageLine } from '../kit/judge-queue/stage-owner.js';
// `eln fed record|kpi|show|backfill` — the one CLI over the fed-state ledger.
import { readMainLandings } from './main-landings.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { readFleetLandingKpi, formatFleetLandingKpi } from './fleet-landing-kpi.js';
import { formatCapsuleOutputKpi, measuredGbHoursFromKpi, readCapsuleOutputKpi } from './capsule-output-kpi.js';
import { harvestKpiLine } from './harvest-kpi.js';
import { policiesDir } from '../kit/ops-values/reader.js';
import { formatOutputPerGbh, loadOutputPerGbhPolicy, outputPerGbhFromRoot } from './output-per-gbh.js';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Fact, isFactType, readFacts, recordFact } from './ledger.js';
import { countIdleHands, readKpiHandTable, type KpiHand } from '../fed-observe/kpi-definitions.js';
import { aggregateLandAttribution, buildAttributedLandFact, formatLandContributions } from '../kit/land-attribution/index.js';
import { fedKpi, formatFedKpi, parseWindow, computeHandsPerLand, withSimulationKpi, showFed, type FedKpi } from './kpi.js';
import { readSubagentSharePromotionKpi } from './subagent-share-kpi.js';

export function runFedRecordCli(type: string, opts: { seat?: string; cell?: string; state?: string; from?: string; to?: string; kind?: string; ref?: string; workReady?: boolean; at?: string; source?: string }): number {
  if (!isFactType(type)) { console.error(`fed record: unknown type ${type}`); return 2; }
  const ok = recordFact({ type, ...(opts.seat ? { seat: opts.seat.toUpperCase() } : {}), ...(opts.cell ? { cell: opts.cell } : {}), ...(opts.state ? { state: opts.state } : {}),
    ...(opts.from ? { from: opts.from.toUpperCase() } : {}), ...(opts.to ? { to: opts.to.toUpperCase() } : {}), ...(opts.kind ? { kind: opts.kind } : {}),
    ...(opts.ref ? { ref: opts.ref } : {}), ...(opts.workReady !== undefined ? { workReady: opts.workReady } : {}), ...(opts.at ? { ts: new Date(opts.at).toISOString() } : {}),
    source: opts.source ?? 'cli' });
  // fail-open for scripts: a ledger fault prints one line and exits 0.
  if (!ok) console.error('fed record: ledger write failed (fail-open)');
  return 0;
}

/** The optional advanced result cache covers ledger fields. The two live KPIs are read fresh. */
export async function runFedKpiCli(opts: { window?: string; json?: boolean; advanced?: boolean; section?: string }, deps?: {
  now?: () => Date;
  factsPath?: string;
  print?: (text: string) => void;
  readFleet?: () => import('./fleet-kpi.js').FleetEvidence;
  observeIdle: (now: Date) => Promise<import('./idle-live.js').IdleLiveResult | null>;
  readHands?: (now: Date) => Promise<readonly KpiHand[] | null>;
}): Promise<number> {
  const now = deps?.now?.() ?? new Date();
  if (opts.section) {
    if (opts.section !== 'fleet') { console.error('Unknown KPI section. Available: fleet'); return 2; }
    const { readFleetEvidence, fleetKpi, formatFleetKpi } = await import('./fleet-kpi.js');
    const k = fleetKpi(deps?.readFleet?.() ?? readFleetEvidence(effectiveInstanceRoot()), now.getTime());
    console.log(opts.json ? JSON.stringify(k) : formatFleetKpi(k));
    return 0;
  }
  const window = opts.window ?? '1h';
  const rc = await import('../fed-observe/run-control.js');
  const policy = rc.readRunControl();
  let k: FedKpi; let note: string | null = null;
  if (opts.advanced) {
    const sf = await import('../kit/single-flight/index.js');
    const disarm = sf.armHardDeadline(policy.deadlineMs, policy.graceMs);
    try {
      const safe = window.replace(/[^0-9a-z]/giu, '');
      const dir = rc.fedSnapshotDir();
      const cachePath = join(dir, `kpi-${safe}.json`);
      const read = (): { at: number; value: FedKpi } | null => {
        try { const c = JSON.parse(readFileSync(cachePath, 'utf8')) as { at: number; value: FedKpi }; return typeof c.at === 'number' && c.value?.office ? c : null; } catch { return null; }
      };
      const r = await sf.singleFlight(join(dir, `kpi-${safe}.lock`), policy, read, () => {
        const v = fedKpi({ window, now, gitLands: false, path: deps?.factsPath });
        try { mkdirSync(dir, { recursive: true }); const tmp = `${cachePath}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify({ at: Date.now(), value: v })); renameSync(tmp, cachePath); } catch { /* served once */ }
        return v;
      });
      if (r.value) { k = r.value; if (r.source !== 'computed') note = `(advanced result reused · ${Math.round(r.ageMs / 1000)}s old · ${r.source})`; }
      else { k = fedKpi({ window, now, gitLands: false, path: deps?.factsPath }); note = '(advanced run busy · ledger fields read directly)'; }
    } finally { disarm(); }
  } else {
    k = fedKpi({ window, now, gitLands: false, path: deps?.factsPath });
  }
  k = withSimulationKpi(k);
  const fleetLandings = readFleetLandingKpi(effectiveInstanceRoot(), now.getTime());
  const fleetSpot = jointKpi(effectiveInstanceRoot(), now.getTime());
  // Guardian measured snapshots only; hosts without a fresh density producer remain unmeasured.
  const { densityKpi } = await import('../worker/subagent-density.js');
  const { resourceFacts } = await import('../kit/resource-facts/facts.js');
  const subagentDensity = densityKpi(resourceFacts().hosts, now.getTime());
  const start = new Date(now.getTime() - parseWindow(window)), end = now;
  const { capabilityKpi, capabilityLines } = await import('./capability-kpi.js');
  const { defaultSeatStateRoot } = await import('../knowledge/docs-roots.js');
  const capability = capabilityKpi(effectiveInstanceRoot(), defaultSeatStateRoot(), +start, +end);
  const reading = readMainLandings(effectiveInstanceRoot(), start, end);
  const landed = reading?.landed ?? null;
  const landedByLane = reading?.landedByLane ?? null;
  const landedPerHour = landed === null ? null : Math.round(landed / k.hours * 10) / 10;
  const landedSource = `git first-parent ${k.hours * 60}m`;
  if (reading) {
    k.handsPerLand = computeHandsPerLand(k.handRaises, reading.landed);
    k.landedByAuthor = aggregateLandAttribution(reading.commits.map(({ ts, title, body, pr }) =>
      buildAttributedLandFact({ ts, subject: title, commitBody: body, pr, source: 'git:main' }) as Fact));
  }
  else delete k.landedByAuthor;
  const contributionTable = k.landedByAuthor ? formatLandContributions(k.landedByAuthor) : 'Landing contributions: Unmeasured';
  const { observeIdleKpi } = await import('./idle-kpi-live.js');
  const [idle, hands] = await Promise.all([
    (deps?.observeIdle ?? observeIdleKpi)(now).catch(() => null),
    (deps?.readHands ?? (deps ? undefined : readKpiHandTable))?.(now).catch(() => null),
  ]);
  // Older injected observers already supply pane-filtered seats.
  const table = hands ?? (deps && !deps.readHands
    ? idle?.idleWithWork.map(hand => ({ seat: hand.seat, state: 'idle' as const })) ?? null
    : null);
  const counts = countIdleHands(table, idle?.idleWithWork.map(hand => hand.seat) ?? null);
  const idleFields = { idleWithWorkHands: counts.idleWithWork?.length ?? null,
    idleWithWorkSeats: counts.idleWithWork, noPaneHands: hands ? counts.noPane : null,
    stalledHolders: idle?.stalledHolders ?? null, idleUnmeasuredSeats: idle?.unmeasuredSeats ?? (idle ? [] : null) };
  // OP-TURN-STATE-FIRST — the saved snapshot's ranked blocker ⊕ «blockers closed without OP» lead the KPIs (one latest.json).
  let top: string[] = []; let closedWithoutOp: unknown = null;
  try {
    const fo = require('../fed-observe/fed-observe-cli.js') as typeof import('../fed-observe/fed-observe-cli.js');
    top = fo.savedTopBlockerLines({ now }); closedWithoutOp = fo.readLatestSnapshot()?.topKpi ?? null;
  } catch { /* no saved snapshot */ }
  const seats = counts.idleWithWork;
  const idleLine = seats ? `idle-with-work hands: ${seats.length}${seats.length ? ` (${seats.join(',')})` : ''}${idle?.unmeasuredSeats?.length ? ` (partial; unmeasured: ${idle.unmeasuredSeats.join(',')})` : ''}` : 'idle-with-work hands: UNMEASURED (unknown)';
  const landedLine = `landed/h: ${landedPerHour ?? 'unknown'} (source: ${landedSource})` +
    (landedByLane ? ' · ' + Object.entries(landedByLane).map(([lane, n]) => lane + ' ' + n).join(' · ') : '');
  const noPaneLine = `no-pane hands: ${idleFields.noPaneHands ?? 'unknown'} (RUN-DOCTOR)`;
  const stalledLine = idle ? `stalled holders: ${idle.stalledHolders.length}${idle.stalledHolders.length ? ` (${idle.stalledHolders.map(h => h.seat).join(',')})` : ''}` : 'stalled holders: UNMEASURED';
  // TRAIN-BUNDLE-FIRST (대표 12-07 11:0x): cars per landing train ⊕ one-car share of the land train run ledger (green checks · window).
  const smartMerge = (await import('../land-graph/smart-merge/head-move.js')).headMoveKpi(effectiveInstanceRoot(), now.getTime(), k.hours);
  const smartLine = smartMerge ? `Smart merge per hour · attempts ${smartMerge.attemptsPerHour} · success ${smartMerge.successPerHour} · clashes ${smartMerge.clashesPerHour} · carry rate ${smartMerge.carryRate ?? '?'} · median minutes ${smartMerge.medianMinutes ?? '?'}` : 'Smart merge UNMEASURED';
  const bundle = trainBundleLine(now, k.hours);
  const { savedSupplyWatermark } = await import('../kit/supply-watermark/kpi.js');
  const supplyWatermark = savedSupplyWatermark(effectiveInstanceRoot());
  // SUPPLY-KPI-PICKABLE-PER-IDLE: BRD's control KPI from the saved situation (one writer · kit/liaison live) — never recomputed here
  const { savedSupplyPickable } = await import('../kit/supply-pickable/saved.js');
  const supplyPickable = savedSupplyPickable();
  const { readTriggerHealthKpi, formatTriggerHealthKpi } = await import('../ops/overview-owner.js');
  const triggerHealth = readTriggerHealthKpi(effectiveInstanceRoot(), now);
  const reSuccess = (await import('../kit/immune/re-success.js')).reSuccessRatioKpi(
    effectiveInstanceRoot(),
    process.env.ELANOUS_SEAT_STATE?.trim() || defaultSeatStateRoot(),
    now.getTime(),
  );
  // PR-INVENTORY-KPI: the «PR 재고» stage (A = TC) as the situation reads it (pr-triage.json inventory · wants from the KPI tree)
  const repairReady = (await import('../kit/immune/repair-ready.js')).repairReadyKpi(effectiveInstanceRoot(), now.getTime());
  const selfHealRate = (await import('../kit/immune/self-heal-rate.js')).selfHealRateKpi(effectiveInstanceRoot(), now.getTime());
  const prInv = await (async () => {
    try {
      const inv = await import('../kit/pr-aging/inventory.js');
      const measures = inv.readInventoryMeasures(join(effectiveInstanceRoot(), 'land-graph', 'pr-triage.json'), now.getTime());
      const wants: Record<string, string> = {};
      try {
        const map = (await import('../kit/liaison/index.js')).loadLiaisonMap();
        for (const st of map?.kpiTree.stages ?? []) if (st.measure && st.measure in measures && st.want && 'at_most' in st.want) wants[st.measure] = `≤${st.want.at_most}`;
      } catch { /* wants omitted */ }
      return { measures, line: inv.prInventoryLine(measures, wants) };
    } catch { return { measures: null, line: 'PR 재고 (PR-LEAD): UNMEASURED' }; }
  })();
  const gbhPolicy = (() => {
    try {
      const { parse } = require('yaml') as typeof import('yaml');
      const raw = parse(readFileSync(join(policiesDir(), 'capsule-output-per-gbh.yaml'), 'utf8')) as { output_per_gbh?: unknown };
      return loadOutputPerGbhPolicy(raw.output_per_gbh);
    } catch { return loadOutputPerGbhPolicy(null); }
  })();
  const capsuleOutput = readCapsuleOutputKpi(effectiveInstanceRoot(), +start, +end);
  const outputPerGbh = outputPerGbhFromRoot(effectiveInstanceRoot(), +start, +end, gbhPolicy);
  const outputPerGbhLine = formatOutputPerGbh(outputPerGbh);
  const judgeStage = readJudgeStage(join(effectiveInstanceRoot(), 'loop-agents/judge-butler'), now.getTime());
  const pipeline = (await import('../kit/stage-capacity/live.js')).pipelineBoard(effectiveInstanceRoot(), now.getTime());
  const stageSlots = (() => {
    try {
      const { stageSlotRows } = require('../cli/stage-slots-cli.js') as typeof import('../cli/stage-slots-cli.js');
      return stageSlotRows({ stateRoot: effectiveInstanceRoot(), window: `${Math.ceil(parseWindow(window) / 60_000)}m` }, now.getTime())
        .rows.map(([stage, depth, wait, change]) => ({ stage, queue: depth === '-' ? null : Number(depth),
          waitP50Min: wait === '-' ? null : Number(wait), change }));
    } catch { return null; }
  })();
  const elsewhere = pipeline ? null : (await import('../hq/ledger-read-view.js')).ledgerNotHere('fed kpi');
  const board = pipeline ? [`Pipeline ${pipeline.at} | queue running room | wait p50/p90 min | per hour/target | owner door`,
    ...pipeline.stages.map(s => `${s.id} ${s.red === null ? '?' : s.red ? 'RED' : 'OK'} | ${s.queue ?? '?'} ${s.running ?? '?'} ${s.room ?? '?'} | ${s.waitP50Min ?? '?'}/${s.waitP90Min ?? '?'} | ${s.throughputPerHour ?? '?'}/${s.targetPerHour} | ${s.owner} ${s.lever}`)] : ['Pipeline UNMEASURED', ...(elsewhere ? [elsewhere.say] : [])];
  let bodyRoom: string;
  try { bodyRoom = (await import('../kit/fleet-conductor/body-room.js')).liveBodyRoomLine(now.getTime()); } catch (e) { bodyRoom = `body room: unknown (${String(e).slice(0, 80)})`; }
  board.push(bodyRoom);
  if (stageSlots) board.push('Stage slots | queue | wait p50 min | latest change',
    ...stageSlots.map(s => `${s.stage} | ${s.queue ?? '-'} | ${s.waitP50Min ?? '-'} | ${s.change}`));
  const subagentSharePromotion = readSubagentSharePromotionKpi(effectiveInstanceRoot());
  const measuredGbHours = measuredGbHoursFromKpi(outputPerGbh);
  (deps?.print ?? console.log)(opts.json ? JSON.stringify({ ...k, ...(elsewhere ? { hqLedger: elsewhere } : {}), fleetLandings, fleetSpot, subagentDensity, subagentSharePromotion, smartMerge, capability, pipeline, bodyRoom, stageSlots, judgeStage, landed, landedPerHour, landedSource, landedByLane, ...idleFields, closedWithoutOp, supplyWatermark, supplyPickable: supplyPickable.line, pickablePerIdle: supplyPickable.value, triggerHealth, prInventory: prInv.measures, capsuleOutput, outputPerGbh, measuredGbHours, repair_to_ready_ratio: repairReady.repair_to_ready_ratio, self_healing_rate_pct: selfHealRate.pct, immune_self_heal_rate: selfHealRate.rate, re_success_ratio: reSuccess.re_success_ratio, ...(bundle ? { landTrain: bundle.kpi, upgradeGap: bundle.upgradeGap ?? null } : { upgradeGap: null }), mode: opts.advanced ? 'advanced' : 'light', ...(note ? { note } : {}) }) : [...top, ...board, smartLine, judgeStageLine(judgeStage), formatJointKpi(fleetSpot), subagentDensity.line, ...subagentSharePromotion.rows, formatFedKpi(k).replace(/^idle-with-work hands: .*$/m, idleLine).replace(/^landed\/h: .*$/m, landedLine), ...capabilityLines(capability), contributionTable, noPaneLine, stalledLine, formatFleetLandingKpi(fleetLandings), harvestKpiLine(effectiveInstanceRoot(), now.getTime(), k.hours), formatCapsuleOutputKpi(capsuleOutput), outputPerGbhLine, supplyWatermark, supplyPickable.line, formatTriggerHealthKpi(triggerHealth), prInv.line, repairReady.line, selfHealRate.line, reSuccess.line, ...(bundle ? [bundle.line] : []), bundle?.upgradeGapLine ?? 'upgrade gap: UNMEASURED', ...(note ? [note] : [])].join('\n'));

  return 0;
}

/** TRAIN-BUNDLE-FIRST: the «land train» KPI line from the tail of `<instance>/land-graph/train.jsonl` (null = no ledger / unreadable). */
export function trainBundleLine(now: Date, hours: number, file?: string): { line: string; kpi: ReturnType<typeof import('../land-graph/train/plan.js').trainBundleKpi> & { flow: ReturnType<typeof import('../land-graph/train/plan.js').trainFlowKpi>; target: number | null; partial: boolean; supplyVerdict: 'unmeasured' | 'supply starvation' | 'normal supply' }; upgradeGap: { handoffs: number; gapSec: number; partial: boolean } | null; upgradeGapLine: string } | null {
  try {
    const { effectiveInstanceRoot } = require('../instance/resolve.js') as typeof import('../instance/resolve.js');
    const plan = require('../land-graph/train/plan.js') as typeof import('../land-graph/train/plan.js');
    const path = file ?? join(effectiveInstanceRoot(), 'land-graph', 'train.jsonl');
    if (!existsSync(path)) return null;
    const { openSync, readSync, fstatSync, closeSync } = require('node:fs') as typeof import('node:fs');
    // the last 4 MB is hours of train events — never a whole-ledger parse on the light path
    const fd = openSync(path, 'r');
    let text = ''; let truncated = false;
    try { const size = fstatSync(fd).size; const len = Math.min(size, 4 * 1024 * 1024); truncated = len < size; const buf = Buffer.alloc(len); readSync(fd, buf, 0, len, size - len); text = buf.toString('utf8'); } finally { closeSync(fd); }
    let malformed = false;
    const rows = text.split('\n').flatMap((l) => { if (!l.includes('"train.check"') && !l.includes('"train.landed"') && !l.includes('"train.upgrade-handoff"') && !l.includes('"train.take"') && !l.includes('"train.green-intake"') && !l.includes('"train.serve-done"')) return []; try { return [JSON.parse(l) as Record<string, unknown>]; } catch { malformed = true; return []; } });
    // #43689 review: a tail that starts inside the window covers only part of it — say so (never a whole-window number)
    const sinceMs = now.getTime() - hours * 3_600_000;
    const firstAt = rows.length ? Date.parse(String(rows[0]!.at ?? '')) : NaN;
    const partial = truncated && (Number.isNaN(firstAt) || firstAt > sinceMs);
    // the target is the policy's (graphs/policies/land-train.yaml kpi.cars_per_landing_min) · unreadable policy = no target named
    const policy = (() => { try { return plan.parseLandTrainPolicy(readFileSync(process.env.ELANOUS_LAND_TRAIN_POLICY ?? join(import.meta.dir, '../../graphs/policies/land-train.yaml'), 'utf8')).kpi; } catch { return null; } })();
    const target = policy?.carsPerLandingMin ?? null;
    const bundle = plan.trainBundleKpi(rows, sinceMs);
    // LAND-TRAIN-BATCH-ZERO: a one-car share alone sent the 12-19 diagnosis to the train — show the observed intake numbers beside it
    const flow = plan.trainFlowKpi(rows, sinceMs, now.getTime());
    const min = policy?.flowMinTakes;
    const sample = min === undefined ? 'sample threshold unavailable'
      : flow.takes < min ? `insufficient-sample ${flow.takes}<${min}` : 'sample ok';
    // Match each landing to the most recent take of that car, never to an unrelated landing or an earlier retry.
    const pending = new Map<number, number>();
    const takes: Array<{ cars: Set<number>; landed: Set<number> }> = [];
    for (const row of rows) {
      const time = Date.parse(String(row.at ?? ''));
      if (!Number.isFinite(time) || time < sinceMs || time > now.getTime()) continue;
      if (row.event === 'train.take' && Array.isArray(row.prs) && row.prs.length) {
        const cars = new Set(row.prs.filter((pr): pr is number => typeof pr === 'number' && Number.isSafeInteger(pr) && pr > 0));
        if (cars.size !== row.prs.length) cars.clear();
        const index = takes.length;
        takes.push({ cars, landed: new Set() });
        for (const pr of cars) pending.set(pr, index);
      } else if (row.event === 'train.landed' && typeof row.pr === 'number') {
        const index = pending.get(row.pr);
        if (index !== undefined) { takes[index]!.landed.add(row.pr); pending.delete(row.pr); }
      }
    }
    // An incomplete or mixed sample cannot support a supply diagnosis.
    const complete = takes.length === flow.takes && takes.every(t => t.cars.size > 0 && t.landed.size === t.cars.size);
    const supplyVerdict: 'unmeasured' | 'supply starvation' | 'normal supply' = partial || malformed || min === undefined || takes.length < min || !complete ? 'unmeasured'
      : takes.every(t => t.landed.size === 1) ? 'supply starvation'
      : takes.every(t => t.landed.size > 1) ? 'normal supply' : 'unmeasured';
    const kpi = { ...bundle, flow, target, partial, supplyVerdict };
    const pct = (x: number | null) => x === null ? '-' : `${Math.round(x * 100)}%`;
    const line = `land train: cars/landing train ${kpi.carsPerLanding ?? '-'} (target ≥ ${target ?? '?'}) · one-car trains ${kpi.soloShare === null ? '-' : `${Math.round(kpi.soloShare * 100)}%`} · landing trains ${kpi.landingTrains} · supply verdict: ${supplyVerdict} (flow indication) · checks ${kpi.checks} · takes ${flow.takes} · cars per take ${flow.carsPerTake ?? '-'} · one-car takes ${pct(flow.oneCarTakeShare)} · green intake ${flow.greenIntakePerHour ?? '-'}/h · train idle ${pct(flow.idleShare)} · ${sample}${partial ? ' (partial window · ledger tail 4 MB)' : ''}`;
    const gaps = rows.filter(r => r.event === 'train.upgrade-handoff' && Date.parse(String(r.at)) >= sinceMs &&
      Date.parse(String(r.at)) <= now.getTime() && typeof r.gapSec === 'number' && Number.isFinite(r.gapSec) && r.gapSec >= 0);
    const upgradeGap = gaps.length ? { handoffs: gaps.length, gapSec: gaps.reduce((sum, r) => sum + Number(r.gapSec), 0), partial } : null;
    const upgradeGapLine = upgradeGap
      ? `upgrade gap: ${upgradeGap.gapSec.toFixed(3)} s / ${upgradeGap.handoffs} handoffs${partial ? ' (partial window)' : ''}`
      : 'upgrade gap: UNMEASURED (no handoffs observed)';
    return { line, kpi, upgradeGap, upgradeGapLine };
  } catch { return null; }
}

export function runFedShowCli(id: string, opts: { limit?: string; json?: boolean }): number {
  const rows = showFed(id, { limit: Number(opts.limit ?? 20) });
  if (opts.json) { console.log(JSON.stringify(rows)); return 0; }
  if (!rows.length) { console.log(`fed show ${id}: no facts`); return 0; }
  for (const f of rows) console.log(`${f.ts} ${f.type}${f.state ? `:${f.state}` : ''}${f.seat ? ` seat=${f.seat}` : ''}${f.decidedBy && f.decidedBy !== f.seat ? ` decidedBy=${f.decidedBy}` : ''}${f.doneBy ? ` doneBy=${f.doneBy}` : ''}${f.supervisedBy ? ` supervisedBy=${f.supervisedBy}` : ''}${f.cell ? ` cell=${f.cell}` : ''}${f.from ? ` ${f.from}→${f.to}` : ''}${f.kind ? ` kind=${f.kind}` : ''}${f.ref ? ` #${f.ref}` : ''}`);
  return 0;
}

/** Backfill mail posts (msg store) and lands (main merge commits «(#N)») for the last window. Idempotent by (type,source,ref). */
export async function runFedBackfillCli(opts: { window?: string; repo?: string; dryRun?: boolean }): Promise<number> {
  const { parseWindow } = await import('./kpi.js');
  const since = new Date(Date.now() - parseWindow(opts.window ?? '24h'));
  const have = new Set(readFacts({ since }).facts.map(f => `${f.type}|${f.ref}`));
  const add: Fact[] = [];
  try {
    const { defaultMsgStorePath } = await import('../msg/msg-store.js');
    const p = defaultMsgStorePath();
    if (existsSync(p)) {
      const { Database } = await import('bun:sqlite');
      const db = new Database(p, { readonly: true });
      try {
        const rows = db.query('SELECT id, sender, recipient, kind, created_at FROM msg_messages WHERE created_at >= ? ORDER BY id').all(since.toISOString()) as { id: number; sender: string; recipient: string; kind: string | null; created_at: string }[];
        for (const r of rows) if (!have.has(`mail|${r.id}`)) add.push({ ts: r.created_at, type: 'mail', state: 'post', from: r.sender, to: r.recipient, ...(r.kind ? { kind: r.kind } : {}), ref: String(r.id), source: 'backfill:msg' });
      } finally { db.close(); }
    }
  } catch (e) { console.error(`fed backfill: msg skipped (${e instanceof Error ? e.message : String(e)})`); }
  const git = spawnSync('git', ['-C', opts.repo ?? process.cwd(), 'log', 'origin/main', `--since=${since.toISOString()}`, '--first-parent', '--format=%cI%x09%s'], { encoding: 'utf8' });
  if (git.status === 0) for (const line of git.stdout.split('\n')) {
    const [ts, subj] = line.split('\t'); const m = subj ? /\(#(\d+)\)\s*$/.exec(subj) : null;
    if (ts && m && !have.has(`land|${m[1]}`)) add.push({ ts: new Date(ts).toISOString(), type: 'land', ref: m[1], source: 'backfill:git' });
  } else console.error('fed backfill: git log skipped');
  if (!opts.dryRun) for (const f of add) recordFact(f);
  console.log(`fed backfill: ${add.length} facts ${opts.dryRun ? '(dry-run)' : 'appended'} (mail ${add.filter(f => f.type === 'mail').length} · land ${add.filter(f => f.type === 'land').length})`);
  return 0;
}
