// POST-LAND-CORE-58518 — the real board fold and self-breach door must preserve the missing-count hold.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveSelfBreachTick, selfBreachLogPath, type SelfRow } from '../../../kit/elan-organ/self-breach-act.js';
import { foldStageTable, type StageReadings } from '../../../kit/stage-capacity/index.js';
import { loadStageCapacity, stageFlowRead, writeTable } from '../../../kit/stage-capacity/live.js';
import { simWorldScenarios as original } from '../supervisors/tc-mail-483281.js';
import { simWorldScenarios as trainScenarios } from '../supervisors/TRAIN-MANAGER-COUNTS-ITS-OWN.js';
import { simWorldScenarios as incidentScenarios } from '../supervisors/tc-mail-452104.js';
import { simWorldScenarios as supplyScenarios } from '../supervisors/TC-MAIL-424015.js';
import { simWorldScenarios as birthScenarios } from '../supervisors/tc-mail-492274.js';
import { intakeOrganMail, prescriptionsPath } from '../../../kit/elan-organ/coordinator-mail.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import { liveActive } from '../../../kit/op-phase/live.js';
import { trainSelfLevers, liveOrderPinPorts } from '../../../kit/elan-organ/self-levers-train.js';
import { liveLandRepairPorts } from '../../../kit/elan-organ/rx-levers-bodies.js';
import { simWorldFailure as makeSimWorldFailure, type SimWorldScenario, type SimWorldScenarioContext, type SimWorldScenarioOutcome } from '../types.js';
import { createSimWorldRecorder } from '../recorder.js';

export const simWorldFailure = (reason: string, diff: string): SimWorldScenarioOutcome => makeSimWorldFailure(diff, reason);

export const observedDiff = (value: unknown): string => JSON.stringify(value) ?? String(value);

const NOW = new Date('2026-12-18T06:40:00Z');

const readings = (withLandCounts: boolean): StageReadings => ({
  claimable: 1000, handsWorking: 1000, handsLive: 1000, idleWithWork: 0, submitsPerHour: 1000,
  pregateGreensPerHour: 1000, pregateRedsPerHour: 0, pregateWaiting: 0, pregateOldestMin: 0, pregateRoom: 1000,
  reviewRequestsPerHour: 1000, reviewResultsPerHour: 1000, reviewWaiting: 0, reviewOldestMin: 0, trainTakenPerHour: 1000, trainQueue: 100, landsPerHour: 4,
  flow: { pregate: { running: 0 }, judge: { throughput: 1000, queue: 0 }, 'rail-install': { throughput: 1000, queue: 0 } },
  window: {
    taken: 100, landed: 100, reviewResults: 100, reviewPassed: 100, pregateDone: 100, pregateGreen: 100,
    submits: 100, handsWorkingMean: 1000, ...(withLandCounts ? { prsEnded: 100, prsLanded: 100 } : {}),
  },
  reviewers: [],
});

async function runCase(root: string, withLandCounts: boolean) {
  const table = foldStageTable(readings(withLandCounts), 50, loadStageCapacity(undefined, undefined, root), NOW.getTime());
  writeTable(root, table);
  const calls: string[] = [];
  const levers = {
    'land-repair-lane': { pull() { calls.push('repair'); return { ok: false, why: 'synthetic repair failure' }; } },
    'land-order-pin': { pull() { calls.push('pin'); return { ok: true, why: 'synthetic order pin' }; } },
  };
  const flow = stageFlowRead(root, 'TRAIN-MANAGER', 'train_throughput', NOW);
  const tick = liveSelfBreachTick(root, 'train-manager', NOW, () => levers);
  const log = selfBreachLogPath(root, 'TRAIN-MANAGER');
  const rows = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as { result?: string; lever?: string }) : [];
  return { table, flow, tick, calls, rows };
}

async function runRetained(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const missing = await runCase(join(ctx.universeRoot, 'missing-counts'), false);
  const measured = await runCase(join(ctx.universeRoot, 'measured-counts'), true);
  ctx.recorder.event('post-land-core-58518', {
    missing: { state: missing.table.verdict.state, front: missing.table.verdict.front, flow: missing.flow, tick: missing.tick, calls: missing.calls },
    measured: { state: measured.table.verdict.state, front: measured.table.verdict.front, flow: measured.flow, tick: measured.tick, calls: measured.calls },
  });

  const heldWithoutRepair = missing.table.verdict.state === 'held'
    && missing.table.verdict.front === null
    && missing.flow?.front !== 'land'
    && missing.tick.result?.failed.length === 0
    && missing.calls.includes('repair') === false
    && missing.rows.some(row => row.result === 'failed' && row.lever === 'land-repair-lane') === false;
  const landFrontStillActs = measured.table.verdict.state === 'front'
    && measured.table.verdict.front === 'land'
    && measured.calls[0] === 'repair'
    && measured.tick.result?.failed[0]?.lever === 'land-repair-lane';
  if (!heldWithoutRepair || !landFrontStillActs) {
    return simWorldFailure('POST-LAND-CORE-58518 regression', observedDiff({ heldWithoutRepair, landFrontStillActs, missing, measured }));
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-58518-PROOF',
  title: 'Missing PR counts hold repair while the land front remains actionable',
  async run(ctx): Promise<SimWorldScenarioOutcome> {
    const retained = await runRetained(ctx);
    if (!retained.ok) return retained;
    const at = new Date('2026-12-18T06:40:00Z');
    // Review #58518: restoring the former omitted PR counts must not erase the
    // separately retained land-front case (prsEnded: 100, prsLanded: 100).
    const readings: StageReadings = { claimable: 1000, handsWorking: 1000, handsLive: 1000, idleWithWork: 0, submitsPerHour: 1000,
      pregateGreensPerHour: 1000, pregateRedsPerHour: 0, pregateWaiting: 0, pregateOldestMin: 0, pregateRoom: 1000,
      reviewRequestsPerHour: 1000, reviewResultsPerHour: 1000, reviewWaiting: 0, reviewOldestMin: 0, trainTakenPerHour: 1000, trainQueue: 100, landsPerHour: 4,
      flow: { pregate: { running: 0 }, judge: { throughput: 1000, queue: 0 }, 'rail-install': { throughput: 1000, queue: 0 } },
      window: { taken: 100, landed: 100, reviewResults: 100, reviewPassed: 100, pregateDone: 100, pregateGreen: 100, submits: 100, handsWorkingMean: 1000 }, reviewers: [] };

    {
      // Synthetic missing-count case: a failed order read makes any accidental
      // fall-through to repair observable instead of hiding it behind a successful pin.
      const missingRoot = join(ctx.universeRoot, 'missing-counts');
      const target = liveActive(missingRoot, at.getTime(), { write: false }).active.targets.landsPerHour;
      const table = foldStageTable(readings, target, loadStageCapacity(undefined, undefined, missingRoot), at.getTime());
      writeTable(missingRoot, table);
      const order = { ...liveOrderPinPorts(missingRoot), ledger: () => [], prs: () => null, pack: () => new Set<string>(), limits: () => ({ activeMax: 4, ttlMin: 90 }) };
      const levers = trainSelfLevers(order, liveLandRepairPorts(missingRoot));
      let repairs = 0;
      const repair = levers['land-repair-lane']!;
      const observed = { ...levers, 'land-repair-lane': { ...repair, pull: (...args: Parameters<typeof repair.pull>) => { repairs++; return repair.pull(...args); } } };
      const result = liveSelfBreachTick(missingRoot, 'train-manager', at, () => observed);
      ctx.recorder.event('missing-counts-unreadable-order', { verdict: table.verdict, result, repairs });
      if (readings.window.prsEnded !== undefined || readings.window.prsLanded !== undefined || table.verdict.state !== 'held' || table.verdict.front !== null || result.why !== null || !result.result || repairs !== 0 || result.result.failed.some(x => x.lever === 'land-repair-lane') || result.result.failed.some(x => x.lever === 'land-order-pin'))
        return simWorldFailure('omitted counts must hold the front and not execute or fail repair or order pin', observedDiff({ verdict: table.verdict, result, repairs }));
    }

    {
      // The historical fixture also had a successful order pin and no failed
      // levers at all; assert that outcome directly, separate from the failure case.
      const pinnedRoot = join(ctx.universeRoot, 'missing-counts-order-pin');
      const pinnedTable = foldStageTable(readings, 50, loadStageCapacity(undefined, undefined, pinnedRoot), at.getTime());
      writeTable(pinnedRoot, pinnedTable);
      const ledger = [-40, -20].map(m => ({ at: new Date(at.getTime() + m * 60000).toISOString(), pr: 101, head: 'h101', event: 'landing' }));
      const prs = Array.from({ length: 60 }, (_, i) => 101 + i).map(number => ({ number, head: `h${number}`, base: 'main', draft: false, state: 'OPEN', title: `PR ${number}`, files: ['src/example/shared.ts'] })) as never;
      const pinPorts = { ...liveOrderPinPorts(pinnedRoot), ledger: () => ledger as never, prs: () => prs, pack: () => new Set<string>(), limits: () => ({ activeMax: 4, ttlMin: 90 }) };
      const pinLevers = trainSelfLevers(pinPorts, liveLandRepairPorts(pinnedRoot));
      const pinRepair = pinLevers['land-repair-lane']!;
      let pinRepairs = 0;
      const pinObserved = { ...pinLevers, 'land-repair-lane': { ...pinRepair, pull: (...args: Parameters<typeof pinRepair.pull>) => { pinRepairs++; return pinRepair.pull(...args); } } };
      const pinTick = liveSelfBreachTick(pinnedRoot, 'train-manager', at, () => pinObserved);
      ctx.recorder.event('missing-counts-original-pin', { verdict: pinnedTable.verdict, tick: pinTick, pinRepairs });
      if (pinnedTable.verdict.state !== 'held' || pinnedTable.verdict.front !== null || pinTick.why !== null || !pinTick.result || pinTick.result.failed.length !== 0 || pinTick.result.pulled.some(x => x.lever === 'land-order-pin') || pinRepairs !== 0)
        return simWorldFailure('original omitted-count order-pin path must remain held without a pull', observedDiff({ verdict: pinnedTable.verdict, pinTick, pinRepairs }));
    }

    // Explicit outside-regression boundary: known counts, empty/zero samples and
    // healthy throughput. Each fixture has its own state and literal expectation.
    const cases = [
      { id: 'known-land-front', ended: 100, landed: 100, rate: 4, state: 'front', front: 'land', repairCalls: 1, repairFailures: 1 },
      { id: 'known-nonperfect-counts', ended: 100, landed: 80, rate: 4, state: 'front', front: 'land', repairCalls: 1, repairFailures: 1 },
      { id: 'zero-samples', ended: 0, landed: 0, rate: 4, state: 'held', front: null, repairCalls: 0, repairFailures: 0 },
      { id: 'healthy', ended: 100, landed: 100, rate: 60, state: 'clear', front: null, repairCalls: 0, repairFailures: 0 },
    ] as const;
    for (const c of cases) {
      const root = join(ctx.universeRoot, c.id);
      const input: StageReadings = { ...readings, landsPerHour: c.rate, window: { ...readings.window, prsEnded: c.ended, prsLanded: c.landed } };
      const t = foldStageTable(input, 50, loadStageCapacity(undefined, undefined, root), at.getTime());
      writeTable(root, t);
      const ports = { ...liveOrderPinPorts(root), ledger: () => [], prs: () => null, pack: () => new Set<string>(), limits: () => ({ activeMax: 4, ttlMin: 90 }) };
      const ls = trainSelfLevers(ports, liveLandRepairPorts(root));
      let calls = 0;
      const actualRepair = ls['land-repair-lane']!;
      const tracked = { ...ls, 'land-repair-lane': { ...actualRepair, pull: (...args: Parameters<typeof actualRepair.pull>) => { calls++; return actualRepair.pull(...args); } } };
      const tick = liveSelfBreachTick(root, 'train-manager', at, () => tracked);
      const failures = tick.result?.failed.filter(x => x.lever === 'land-repair-lane').length;
      ctx.recorder.event('outside-regression', { id: c.id, verdict: t.verdict, tick, calls, failures });
      if (t.verdict.state !== c.state || t.verdict.front !== c.front || tick.why !== null || !tick.result || calls !== c.repairCalls || failures !== c.repairFailures)
        return simWorldFailure(`outside-regression case ${c.id} changed`, observedDiff({ verdict: t.verdict, tick, calls, failures }));
    }

    // Retain the complete original scenes too, including their real order-pin,
    // landing graph, 0/h vs 59/h and existing failed/pulled-ledger assertions.
    const missing = await original[1]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'original-missing') });
    if (!missing.ok) return simWorldFailure('original missing-count case failed', observedDiff(missing));
    const land = await original[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'known-counts') });
    if (!land.ok) return simWorldFailure('known-count land-front case failed', observedDiff(land));

    {
      const root = join(ctx.universeRoot, 'main-default');
      const table = foldStageTable(readings, 50, loadStageCapacity(undefined, undefined, root), at.getTime());
      writeTable(root, table);
      // Use the same default lever wiring as the live tick; only the state directory is synthetic.
      const tick = liveSelfBreachTick(root, 'train-manager', at);
      let rows: SelfRow[];
      try { rows = readFileSync(selfBreachLogPath(root, 'TRAIN-MANAGER'), 'utf8').split('\n').filter(Boolean).map(x => JSON.parse(x) as SelfRow); }
      catch (error) { return simWorldFailure('self-breach log unreadable', String(error)); }
      const repairRows = rows.filter(r => r.lever === 'land-repair-lane' && ['intent', 'pulled', 'failed'].includes(r.result));
      ctx.recorder.event('missing-counts', { verdict: table.verdict, rows, tick });
      if (table.verdict.state !== 'held') return simWorldFailure('missing counts must hold', observedDiff(table.verdict));
      if (table.verdict.front !== null) return simWorldFailure('missing counts must have no front', observedDiff(table.verdict));
      if (tick.why !== null || tick.result?.flow?.value !== null || tick.result?.breached !== null)
        return simWorldFailure('default tick must hold an unmeasured flow', observedDiff({ tick, rows }));
      if (!rows.some(r => r.result === 'held' && r.kpi === 'train_throughput'))
        return simWorldFailure('default tick must record held', observedDiff({ tick, rows }));
      if (repairRows.length !== 0 || tick.result.pulled.some(r => r.lever === 'land-repair-lane') || tick.result.failed.some(r => r.lever === 'land-repair-lane'))
        return simWorldFailure('default tick must neither execute nor fail repair', observedDiff({ tick, rows }));
      // E1: retain the landed PR's real land-front / pin / counterfactual checks in a separate universe.
      const land = original.find(s => s.id === 'TC-MAIL-483281');
      if (!land) return simWorldFailure('land-front scene missing', 'TC-MAIL-483281 not registered');
      const landResult = await land.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'land-front') });
      if (landResult.ok !== true) return simWorldFailure('land-front regression', observedDiff(landResult));
      // The unread train ledger may still prove an independent shortfall; its existing scene checks that path.
      const train = trainScenarios.find(s => s.id === 'TRAIN-MANAGER-COUNTS-ITS-OWN');
      if (!train) return simWorldFailure('independent train scene missing', 'TRAIN-MANAGER-COUNTS-ITS-OWN not registered');
      const trainResult = await train.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'train-own') });
      if (trainResult.ok !== true) return simWorldFailure('independent train regression', observedDiff(trainResult));
    }
    // The #58518 492274 regression: an unknown-cause request still gets one receipt.
    const spec = loadOrgans().find(o => o.spec?.id === 'tc')?.spec;
    if (!spec) return simWorldFailure('TC organ missing', 'TC organ missing');
    const mailRoot = join(ctx.universeRoot, 'unknown-request');
    let acked = false;
    const replies: string[] = [];
    const filed: string[] = [];
    const port = {
      unread: () => [{ id: 492274, from: 'REVIEW-LOOP', kind: 'request', body: 'PR birth pregate missing scene: please investigate' }],
      reply: (_to: string, _from: string, text: string) => { replies.push(text); },
      ack: () => { acked = true; },
      fileGoal: (cell: string) => { filed.push(cell); return cell; },
    };
    intakeOrganMail(spec, 'tc-super-agent', mailRoot, at, port);
    intakeOrganMail(spec, 'tc-super-agent', mailRoot, at, port);
    const mailRows = readRx(prescriptionsPath(mailRoot, 'tc')).filter(r => r.id === 'tc:mail#492274');
    if (replies.length !== 1 || !replies[0]?.includes('행동 없음') || acked || filed.length !== 0 || mailRows.length !== 1 || mailRows[0]?.status !== 'open' || !mailRows[0]?.why?.includes('cause not known'))
      return simWorldFailure('unknown request must remain open with exactly one no-action receipt', observedDiff({ replies, acked, filed, mailRows }));
    // Each reported supervisor path has its own literal checks and isolated synthetic input.
    for (const [id, scenarios] of [
      ['TC-MAIL-452104', incidentScenarios],
      ['TC-MAIL-424015', supplyScenarios],
      ['TC-MAIL-492274', birthScenarios],
    ] as const) {
      const reported = scenarios.find(s => s.id === id);
      if (!reported) return simWorldFailure(`reported scene missing: ${id}`, `reported scene missing: ${id}`);
      const universeRoot = join(ctx.universeRoot, id);
      // Older direct callers supply an event-only recorder. Nested scenes need the
      // real seam wrapper; retain the caller's recorder whenever it has one.
      const recorder = typeof ctx.recorder.wrapSeams === 'function' ? ctx.recorder : {
        ...createSimWorldRecorder({ dir: join(universeRoot, 'record'), world: 'supervisors', scenario: id, engine: 'legacy', seed: 1 }),
        event: ctx.recorder.event.bind(ctx.recorder),
      };
      const result = await reported.run({ ...ctx, recorder, universeRoot });
      if (result.ok !== true) return simWorldFailure(`reported scene failed: ${id}`, observedDiff(result));
    }
    return { ok: true };
  },
}];
