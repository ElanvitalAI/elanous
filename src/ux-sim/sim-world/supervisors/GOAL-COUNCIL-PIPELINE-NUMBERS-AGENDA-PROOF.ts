import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCapacityCouncil, councilHomeOf } from '../../../kit/stage-capacity/council-node.js';
import { stageCapacityTick, readLatestTable, writeTable, loadStageCapacity } from '../../../kit/stage-capacity/live.js';
import { foldStageTable, metMap } from '../../../kit/stage-capacity/index.js';
import { runCouncilNode, councilHome } from '../../../kit/pipeline-council/node.js';
import { conductPipeline } from '../../../kit/elan-organ/pipeline-conductor.js';
import { runAudit } from '../../../kit/landing-audit/live.js';
import { stageDemandOf } from '../../../kit/stage-slots/index.js';
import { liveStageSlotsPolicy } from '../../../kit/stage-slots/live.js';
import { loadElanLedgerPolicy, readRx, rxPath } from '../../../kit/elan-ledger/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-COUNCIL-PIPELINE-NUMBERS-AGENDA-PROOF', title: 'Every red stage gets a decision',
  async run({ universeRoot: root }) {
    const now = Date.parse('2026-12-20T17:30:00Z');
    const at = new Date(now).toISOString();
    const dir = join(root, 'gate-desk');
    mkdirSync(dir, { recursive: true });
    const scale = (queued: number) => writeFileSync(join(dir, 'last-scale.json'), JSON.stringify({ at,
      lanes: [{ lane: 'pregate', queued, running: 2, room: 5, needSlots: -1, action: 'steady' }] }));
    const base = { idleWithWork: null, landsPerHour: 50, pregateWaiting: 0, pregateRoom: null };
    const io = { now: () => now, landTarget: () => 10, doctorBase: () => base };
    const tick = () => stageCapacityTick(root, now, io.landTarget(), base);
    writeFileSync(join(dir, 'events.jsonl'), [3, 9, 12].map((age, key) => JSON.stringify({
      at: new Date(now - age * 60_000).toISOString(), key: String(key), kind: 'pregate-light', ev: 'submitted',
    })).join('\n'));
    scale(4);
    const boundary = tick();
    if (boundary.stages.find(s => s.id === 'pregate')?.red !== true)
      return { ok: false, diff: JSON.stringify(boundary), reason: 'Running slots lost at 4 + 2 > 5' };
    scale(16);
    const board = tick();
    const row = board.stages.find(s => s.id === 'pregate');
    if (!row?.red || row.waitP50Min !== 9 || row.waitP90Min !== 12 || row.queue !== 16 || row.room !== 5 || row.overload !== 13 || board.verdict.front !== 'pregate' || metMap(board).stage_pregate !== 0)
      return { ok: false, diff: JSON.stringify(board.stages), reason: 'Pressure hidden by steady desk or unknown supply' };
    if (!stageDemandOf({ now, policy: liveStageSlotsPolicy(), deskScale: null, stageTable: board }).test?.need)
      return { ok: false, diff: JSON.stringify(board.stages), reason: 'GUARDIAN missed demand' };
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    writeFileSync(join(root, 'land-graph/train.jsonl'), '');
    const audit = runAudit({ stateRoot: root, nowMs: now, run: null });
    if (!('pipeline' in audit) || !audit.pipeline?.stages.some(s => s.id === 'pregate' && s.red))
      return { ok: false, diff: JSON.stringify(audit), reason: 'OP missed pressure with a train ledger' };
    const conductor = conductPipeline(root, join(root, 'tc', 'rx.jsonl'), new Date(now), false,
      { unread: () => [], ack() {}, reply() {} }, { card: () => true });
    if (conductor.door !== 'gate-room-request' || conductor.measured !== 13 || conductor.result !== 'ordered')
      return { ok: false, diff: JSON.stringify(conductor), reason: 'TC held despite measured overload' };
    const input = { vars: { stateRoot: root } };
    const step = (operation: string, outputs = {}) => ({ nodeInput: { operation }, input, outputs });
    const tc = (op: string, outputs = {}) => runCapacityCouncil(step(op, outputs), io);
    await tc('gather');
    const act = await tc('act');
    await tc('minutes', { act });
    const ledger = loadElanLedgerPolicy();
    const rx = (family: string) => readRx(rxPath(root, family, { organ: 'tc' }, ledger));
    if (!rx('organ').some(r => r.actor === 'GATE-DESK' && r.id.includes('stage:pregate')) || !rx('guardian').some(r => r.actor === 'GUARDIAN'))
      return { ok: false, diff: JSON.stringify(board.stages), reason: 'Missing gate or guardian order' };
    const sent: string[] = [];
    const cos = (op: string, outputs = {}) => runCouncilNode(step(op, outputs), { ...io, readSources: async () => ({}),
      capacity: () => [], post: (_, key, to) => sent.push(key + to) });
    const gather = await cos('gather');
    const prescribe = await cos('prescribe', { gather });
    await cos('minutes', { gather, prescribe });
    const last = (home: string) => JSON.parse(readFileSync(join(home, 'last-tick.json'), 'utf8'));
    for (const home of [councilHome(root), councilHomeOf(root)]) {
      if (!last(home).line.includes('failures · open 0 · oldest 0m · closed/h 0'))
        return { ok: false, reason: 'Missing failure numbers', diff: last(home).line };
    }
    if (!sent.includes('council:stage:pregate@' + at + 'GATE-DESK') || last(councilHome(root)).decisions[0]?.stage !== 'pregate' || rx('op').length)
      return { ok: false, diff: JSON.stringify(board.stages), reason: 'COS omitted the shared agenda' };
    await tc('minutes', { act: { rows: 0 } });
    await cos('minutes', { gather });
    if (rx('op').length !== 2) return { ok: false, diff: JSON.stringify(board.stages), reason: 'Empty red minutes escaped OP' };
    const readings = readLatestTable(root, now, 1)!.readings!;
    const green = foldStageTable({ ...readings, claimable: 500, handsWorking: 100, handsLive: 100,
      submitsPerHour: 500, pregateWaiting: 0, pregateGreensPerHour: 500, reviewResultsPerHour: 500,
      trainTakenPerHour: 500,
      window: { taken: 200, landed: 160, reviewResults: 240, reviewPassed: 120, pregateDone: 300, pregateGreen: 180, prsEnded: 100, prsLanded: 85, submits: 360, handsWorkingMean: 18 },
      flow: { pregate: { running: 0 }, judge: { throughput: 500 }, 'rail-install': { throughput: 500 } } }, 10, loadStageCapacity(), now);
    const measuredGreen = green.stages.filter(s => s.id !== 'cheap-check');
    if (measuredGreen.length !== 9 || measuredGreen.some(s => s.red !== false) || green.stages.find(s => s.id === 'cheap-check')?.red !== null)
      return { ok: false, diff: JSON.stringify(board.stages), reason: 'Expected nine green stages and an unmeasured cheap-check' };
    const quiet = join(root, 'quiet');
    writeTable(quiet, green);
    const meet = (operation: string, outputs = {}) => runCapacityCouncil({ ...step(operation, outputs), input: { vars: { stateRoot: quiet } } }, io);
    await meet('gather');
    await meet('minutes', { act: await meet('act') });
    if (last(councilHomeOf(quiet)).decisions[0]?.reason !== 'No measured red stages. Some readings unavailable.') return { ok: false, diff: JSON.stringify(board.stages), reason: 'Green minutes missing unmeasured-reading reason' };
    return { ok: true };
  },
}];
