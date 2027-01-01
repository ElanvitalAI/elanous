import { readRx } from '../../../kit/elan-ledger/index.js';
import { prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveSelfBreachTick, selfBreachLogPath, type SelfRow } from '../../../kit/elan-organ/self-breach-act.js';
import { trainSelfLevers, liveOrderPinPorts } from '../../../kit/elan-organ/self-levers-train.js';
import { liveLandRepairPorts } from '../../../kit/elan-organ/rx-levers-bodies.js';
import { readRuntimePins, withRuntimePins } from '../../../kit/lane-pins/index.js';
import { pinOrder } from '../../../land-graph/lane-order.js';
import { tickLand } from '../../../land-graph/land-graph.js';
import { landWorld, pr } from './delegates.js';
import { agentLandDeps } from '../../../loop-agent/v3/land-graph-kind.js';
import { mainLands } from '../../../kit/stage-capacity/output.js';
import { foldStageTable, type StageReadings } from '../../../kit/stage-capacity/index.js';
import { loadStageCapacity, stageFlowRead, writeTable } from '../../../kit/stage-capacity/live.js';
import { standingTargets, liveActive } from '../../../kit/op-phase/live.js';
import { intakeOrganMail } from '../../../kit/elan-organ/coordinator-mail.js';
import { convenerOf, loadOrgans } from '../../../kit/elan-organ/spec.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const at = new Date('2026-12-18T06:40:00Z');
const file = 'src/example/shared.ts';
async function runTrain(ctx: SimWorldScenarioContext, missingLandCounts = false): Promise<SimWorldScenarioOutcome> {
    const root = ctx.universeRoot;
    const organ = loadOrgans().find(x => x.spec?.id === 'tc')?.spec;
    if (!organ) return { ok: false, reason: 'TC organ missing', diff: 'TC organ missing' };
    const body = '[AUD · owner-card] train-manager (L0 TC) — Area breach: land_per_hour · Repeated action without effect · KPI breach 6h40m · actions 6 · unanswered mail 1072 · lever land-repair-lane failed ×4 · check action authority and rejection reasons';
    const mail = { id: 483281, from: 'AUD', kind: 'request', body };
    let acked = false; let replies = 0; const filed: Array<{ cell: string; body: string }> = [];
    const mailPort = { unread: () => acked ? [] : [mail], reply: () => { replies++; }, ack: () => { acked = true; }, fileGoal: (cell: string, _title: string, _owner: string, _mail: number, original: string) => { filed.push({ cell, body: original }); return cell; } };
    intakeOrganMail(organ, convenerOf(organ).agent!, root, at, mailPort);
    intakeOrganMail(organ, convenerOf(organ).agent!, root, at, mailPort);
    const mailRows = readRx(prescriptionsPath(root, organ.id)).filter(r => r.id === 'tc:mail#483281');
    if (acked || replies !== 1 || filed.length || mailRows.length !== 1 || mailRows[0]?.status !== 'open' || !mailRows[0]?.why?.includes('cause not known')) return { ok: false, reason: 'synthetic mail did not remain open with one no-action receipt', diff: JSON.stringify({ acked, replies, filed, mailRows }) };
    if (mailRows[0]?.actor !== 'DSP' || mailRows[0]?.door !== 'fleet-goal' || mailRows[0]?.symptom !== `mail #483281 from AUD: ${body.slice(0, 160)}`) return { ok: false, reason: 'synthetic mail routing evidence lost', diff: JSON.stringify(mailRows) };
    if (acked || replies !== 1 || filed.length || mailRows.length !== 1 || mailRows[0]?.status !== 'open' || !mailRows[0]?.why?.includes('cause not known')) return { ok: false, reason: 'synthetic mail did not remain open', diff: JSON.stringify({ acked, replies, filed, mailRows }) };
    const ledger = [-40, -20].map(m => ({ at: new Date(at.getTime() + m * 60000).toISOString(), pr: 101, head: 'h101', event: 'landing' }));
    const prs = Array.from({ length: 60 }, (_, i) => 101 + i).map(number => ({ number, head: `h${number}`, base: 'main', draft: false, state: 'OPEN', title: `PR ${number}`, files: [file] })) as never;
    const order = { ...liveOrderPinPorts(root), ledger: () => ledger as never, prs: () => prs, pack: () => new Set<string>(), limits: () => ({ activeMax: 4, ttlMin: 90 }) };
    const repair = { ...liveLandRepairPorts(root), ledger: () => [], train: () => [], repairRows: () => [], excluded: () => new Map(), wake: () => [] };
    const levers = trainSelfLevers(order, repair);
    const log = selfBreachLogPath(root, 'TRAIN-MANAGER');
    mkdirSync(join(root, 'elan/self-breach'), { recursive: true });
    // Four illustrative refusals across 6h40m. The counts came from the alert; these reasons are synthetic.
    const old: SelfRow[] = [400, 300, 200, 100].map(m => ({ at: new Date(at.getTime() - m * 60000).toISOString(), actor: 'TRAIN-MANAGER', kpi: 'train_throughput', result: 'failed', lever: 'land-repair-lane', value: 4, target: 30, why: 'nothing for the repair lane — churn heads in the hour: excluded 0 · held 0 · already taken 0 · refusals in the hour: none (the jam is not the lane\'s)', input: '30|' }));
    writeFileSync(log, old.map(x => JSON.stringify(x)).join('\n') + '\n');
    // The standing 50/h policy is a documented bound for this isolated world; the original mail and its
    // phase ledger are unavailable, so this is not asserted to be the historical target.
    const standing = standingTargets();
    const active = liveActive(root, at.getTime(), { write: false }).active.targets;
    if (standing.landsPerHour !== 50 || active.landsPerHour !== 50) return { ok: false, reason: 'isolated target mismatch', diff: JSON.stringify({ standing, active }) };
    const template: StageReadings = { claimable: 1000, handsWorking: 1000, handsLive: 1000, idleWithWork: 0, submitsPerHour: 1000,
      pregateGreensPerHour: 1000, pregateRedsPerHour: 0, pregateWaiting: 0, pregateOldestMin: 0, pregateRoom: 1000,
      reviewRequestsPerHour: 1000, reviewResultsPerHour: 1000, reviewWaiting: 0, reviewOldestMin: 0, trainTakenPerHour: 1000, trainQueue: 100, landsPerHour: 4,
      flow: { pregate: { running: 0 }, judge: { throughput: 1000, queue: 0 }, 'rail-install': { throughput: 1000, queue: 0 } },
      window: { taken: 100, landed: 100, reviewResults: 100, reviewPassed: 100, pregateDone: 100, pregateGreen: 100, submits: 100, handsWorkingMean: 1000,
        ...(missingLandCounts ? {} : { prsEnded: 100, prsLanded: 100 }) }, reviewers: [] };
    const capacity = loadStageCapacity(undefined, undefined, root);
    const before = foldStageTable(template, active.landsPerHour, capacity, at.getTime());
    writeTable(root, before);
    const flowBefore = stageFlowRead(root, 'TRAIN-MANAGER', 'train_throughput', at);
    const first = liveSelfBreachTick(root, 'train-manager', at, () => levers);
    const pins = readRuntimePins(root, at.getTime());
    const policy = withRuntimePins(null, pins);
    const ordered = pinOrder(policy)?.(prs, ledger as never, at.getTime()).map(p => p.number);
    // The actual single-PR landing graph consumes that policy. Only its GitHub / receipt / merge ports are faked.
    const graph = landWorld(join(root, 'single-land'), [pr(101, [file]), pr(102, [file])], pinOrder(policy) ?? undefined);
    graph.deps.now = () => at;
    graph.deps.slots = 1;
    const single = await tickLand(graph.deps);
    if ((!missingLandCounts && (graph.landed[0] !== 102 || single.landed[0] !== 102)) || (missingLandCounts && (graph.landed[0] !== 101 || single.landed[0] !== 101)))
      return { ok: false, reason: missingLandCounts ? 'real land graph must preserve the held front without a pin' : 'real land graph did not apply the pin', diff: JSON.stringify({ single, landed: graph.landed }) };
    // Counterfactual worlds use the same single-PR landing graph, clock, ready queue, and outside
    // merge service. The only difference is the production pin. A congested head occupies a slot
    // for two minutes and refuses; each ordinary merge takes one minute.
    const nextAt = new Date(at.getTime() + 59 * 60000);
    const simulate = async (name: string, pinned: boolean) => {
      const candidates = [pr(101, [file]), ...Array.from({ length: 59 }, (_, i) => pr(102 + i, [file]))];
      const outside = landWorld(join(root, name), candidates, undefined);
      let nowMs = at.getTime();
      const events: Array<{ sha: string; pr: number; at: number }> = [];
      const attempts: number[] = [];
      const baseLand = outside.deps.land;
      const deps = agentLandDeps({ ...outside.deps, slots: 1, now: () => new Date(nowMs),
        land: async (p, receipt, why, opts) => {
          attempts.push(p.number);
          if (p.number === 101) { nowMs += 120000; return { rc: 99, text: 'synthetic congested slot' }; }
          nowMs += 60000;
          const answer = await baseLand(p, receipt, why, opts);
          if (answer.rc === 0) events.push({ sha: p.number.toString(16).padStart(40, '0'), pr: p.number, at: nowMs });
          return answer;
        } }, 'live', 'TRAIN-MANAGER', () => {}, pinned ? policy : null);
      for (let n = 0; n < 60 && nowMs < nextAt.getTime(); n++) {
        const result = await tickLand(deps);
        if (result.error || result.locked) throw new Error(`landing tick failed: ${result.error ?? 'locked'}`);
        if (nowMs === at.getTime() && n === 0) throw new Error('landing tick made no attempt');
      }
      const measured = mainLands({ pulls: () => [], git: () => null, commits: (from, until) => events.filter(e => e.at >= from && e.at <= until) }, nextAt.getTime() - 3600000, nextAt.getTime(), 1000, new Map());
      return { measured, attempts, events };
    };
    const withoutPin = await simulate('without-pin', false);
    const withPin = await simulate('with-pin', true);
    const after = foldStageTable({ ...template, landsPerHour: withPin.measured, systemLandsPerHour: withPin.measured }, active.landsPerHour, capacity, nextAt.getTime());
    writeTable(root, after);
    const flowAfter = stageFlowRead(root, 'TRAIN-MANAGER', 'train_throughput', nextAt);
    const second = liveSelfBreachTick(root, 'train-manager', nextAt, () => levers);
    const rows = readFileSync(log, 'utf8').trim().split('\n').map(x => JSON.parse(x) as SelfRow);
    ctx.recorder.event('train.land-recovery', { before: before.verdict, first, pins, ordered, single: single.landed, withoutPin, withPin, flowAfter, after: after.stages.find(s => s.id === 'land'), second });
    const land = after.stages.find(s => s.id === 'land');
    const expectedState = missingLandCounts ? 'held' : 'front';
    const expectedFront = missingLandCounts ? null : 'land';
    const expectedFailures = missingLandCounts ? 0 : 1;
    const expectedRepairRows = missingLandCounts ? 4 : 5;
    const missingLandRecoveryChecks = {
      state: before.verdict.state === 'held',
      front: before.verdict.front === null,
      stageValue: before.stages.find(s => s.id === 'land')?.value === 4,
      firstWhy: first.why === null,
      firstFailed: first.result?.failed.length === 0,
      firstPulled: first.result?.pulled.length === 0,
      orderedAbsent: ordered === undefined,
      withoutPin: withoutPin.measured === 0,
      withPin: withPin.measured === 0,
      landValue: land?.value === 0,
      landTarget: land?.target === 50,
      landBelow: land?.below === true,
      secondWhy: second.why === null,
      secondVerified: second.result?.verified.length === 0,
      repairFailures: rows.filter(x => x.result === 'failed' && x.lever === 'land-repair-lane').length === 4,
      pinPulls: rows.filter(x => x.result === 'pulled' && x.lever === 'land-order-pin').length === 0,
    };
    const missingLandRecoveryOk = Object.values(missingLandRecoveryChecks).every(Boolean);
    const measuredLandRecoveryFailed = before.verdict.state !== expectedState || before.verdict.front !== expectedFront || before.stages.find(s => s.id === 'land')?.value !== 4 || first.why || first.result?.failed.length !== expectedFailures || (!missingLandCounts && (!first.result?.failed[0]?.why.startsWith('nothing for the repair lane') || first.result.failed[0]?.lever !== 'land-repair-lane')) || first.result?.pulled[0]?.lever !== 'land-order-pin' || ordered?.length !== 60 || ordered?.[0] !== 102 || ordered?.at(-1) !== 101 || withoutPin.measured !== 0 || withPin.measured !== 59 || land?.value !== 59 || land.target !== 50 || land.below !== false || second.why || second.result?.verified[0]?.ok !== true || rows.filter(x => x.result === 'failed' && x.lever === 'land-repair-lane').length !== expectedRepairRows || rows.filter(x => x.result === 'pulled' && x.lever === 'land-order-pin').length !== 1;
    if ((missingLandCounts && !missingLandRecoveryOk) || (!missingLandCounts && measuredLandRecoveryFailed))
      return { ok: false, reason: 'land recovery failed', diff: JSON.stringify({ missingLandCounts, checks: missingLandRecoveryChecks, before: before.verdict, throughput: before.throughputVerdict, flowBefore, first, ordered, land, second, without: withoutPin.measured, with: withPin.measured, attempts: withPin.attempts }) };
    return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'TC-MAIL-483281', title: 'A land-stage refusal leads to an authorized order pin', run: ctx => runTrain(ctx, false) },
  { id: 'TC-MAIL-483281-MISSING-LAND-COUNTS', title: 'Missing land counts hold the board without a repair failure', run: ctx => runTrain(ctx, true) },
  {
    id: 'TC-MAIL-483281-MISSING-COUNTS', title: 'Missing PR counts hold without executing repair',
  async run(ctx) {
    const root = ctx.universeRoot;
    const readings: StageReadings = { claimable: 1000, handsWorking: 1000, handsLive: 1000, idleWithWork: 0, submitsPerHour: 1000,
      pregateGreensPerHour: 1000, pregateRedsPerHour: 0, pregateWaiting: 0, pregateOldestMin: 0, pregateRoom: 1000,
      reviewRequestsPerHour: 1000, reviewResultsPerHour: 1000, reviewWaiting: 0, reviewOldestMin: 0, trainTakenPerHour: 1000, trainQueue: 100, landsPerHour: 4,
      flow: { pregate: { running: 0 }, judge: { throughput: 1000, queue: 0 }, 'rail-install': { throughput: 1000, queue: 0 } },
      window: { taken: 100, landed: 100, reviewResults: 100, reviewPassed: 100, pregateDone: 100, pregateGreen: 100, submits: 100, handsWorkingMean: 1000 }, reviewers: [] };
    {
      const target = liveActive(root, at.getTime(), { write: false }).active.targets.landsPerHour;
      const table = foldStageTable(readings, target, loadStageCapacity(undefined, undefined, root), at.getTime());
      writeTable(root, table);
      let repairs = 0;
      const ledger = [-40, -20].map(m => ({ at: new Date(at.getTime() + m * 60000).toISOString(), pr: 101, head: 'h101', event: 'landing' }));
      const prs = Array.from({ length: 60 }, (_, i) => 101 + i).map(number => ({ number, head: `h${number}`, base: 'main', draft: false, state: 'OPEN', title: `PR ${number}`, files: [file] })) as never;
      const order = { ...liveOrderPinPorts(root), ledger: () => ledger as never, prs: () => prs, pack: () => new Set<string>(), limits: () => ({ activeMax: 4, ttlMin: 90 }) };
      const levers = trainSelfLevers(order, liveLandRepairPorts(root));
      const repair = levers['land-repair-lane']!;
      const observed = { ...levers, 'land-repair-lane': { ...repair, pull: (...args: Parameters<typeof repair.pull>) => { repairs++; return repair.pull(...args); } } };
      const result = liveSelfBreachTick(root, 'train-manager', at, () => observed);
      ctx.recorder.event('train.missing-counts', { verdict: table.verdict, result, repairs });
      if (table.verdict.state !== 'held' || table.verdict.front !== null || result.why !== null || !result.result || result.result.failed.length !== 0 || repairs !== 0)
        return { ok: false, reason: 'missing counts must hold the front without repair or repair failures', diff: JSON.stringify({ verdict: table.verdict, result, repairs }) };
    }
    {
      const root = join(ctx.universeRoot, 'default-missing-counts');
      const table = foldStageTable(readings, 50, loadStageCapacity(undefined, undefined, root), at.getTime());
      writeTable(root, table);
      let repairs = 0;
      const repair = { ...liveLandRepairPorts(root), ledger: () => [], train: () => [], repairRows: () => [], excluded: () => new Map(), wake: () => { repairs++; return []; } };
      const levers = trainSelfLevers(liveOrderPinPorts(root), repair);
      const original = levers['land-repair-lane'];
      const observed = { ...levers, 'land-repair-lane': { ...original, pull: (...args: Parameters<typeof original.pull>) => { repairs++; return original.pull(...args); } } };
      const tick = liveSelfBreachTick(root, 'train-manager', at, () => observed);
      const log = selfBreachLogPath(root, 'TRAIN-MANAGER');
      let rows: SelfRow[] = [];
      try { rows = readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(x => JSON.parse(x) as SelfRow); } catch (error) { return { ok: false, reason: 'self-breach log unreadable', diff: String(error) }; }
      const actual = { state: table.verdict.state, front: table.verdict.front, repairs, failed: rows.filter(x => x.result === 'failed' && x.lever === 'land-repair-lane').length, tick };
      ctx.recorder.event('missing-pr-counts', actual);
      if (table.verdict.state !== 'held' || table.verdict.front !== null || repairs !== 0 || rows.some(x => x.result === 'failed' && x.lever === 'land-repair-lane') || tick.why !== null || (tick.result?.failed.length ?? -1) !== 0)
        return { ok: false, reason: 'missing counts must hold without repair', diff: JSON.stringify(actual) };
    }
    return { ok: true };
  },
  },
];
