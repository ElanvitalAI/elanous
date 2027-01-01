// Stage-train evidence for HEAL-FIX-TRAIN-MANAGER-STAGE-TRAIN-2612271350-REST-REMAINING-REST-E1.
// This enters the real RX tick and land-train queue paths; only the outside ports are synthetic.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { appendRx, loadElanLedgerPolicy, readRx, rxRow } from '../../../kit/elan-ledger/index.js';
import { prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { subRxTick } from '../../../kit/elan-organ/rx-sub-hook.js';
import { leverLogPath } from '../../../kit/elan-organ/lever-pulls.js';
import { landRepairLaneLever, liveLandRepairPorts } from '../../../kit/elan-organ/rx-levers-bodies.js';
import { runLandTrain, type TrainPorts } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { fileQueueStore, isRepairParkedNote, landTrainQueuePath, serveQueue, type QueueLine } from '../../../land-graph/train/queue.js';
import { noteRepairWake, readRepairWake } from '../../../kit/smart-merge/repair-lane.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-TRAIN-MANAGER-STAGE-TRAIN-2612271350-REST-REMAINING-REST-E1',
  title: 'Stage train delivered behavior remains through the remaining piece',
  async run({ universeRoot: root, recorder }) {
    const base = Date.parse('2026-12-27T13:50:00.000Z');
    const time = (m: number) => new Date(base + m * 60_000);
    const file = prescriptionsPath(root, 'tc');
    const id = `tc:stage-capacity:stage:train@${time(0).toISOString()}`;
    const row = (name: string, at: Date) => rxRow({ id: name, elan: 'TC', actor: 'TRAIN-MANAGER', kpi: 'train_throughput',
      symptom: 'train 36/50, queue 67', door: 'land-repair-lane', due: time(180).toISOString(), verify: 'train_throughput >= 50', succession: ['COS', 'OP'] }, at, loadElanLedgerPolicy());
    appendRx(file, [row(id, time(0))]);
    const repairCalls: string[] = [];
    const repair = (_cause: string, evidence: string) => { repairCalls.push(evidence); return 'SIM-TRAIN-REPAIR'; };
    const levers = { 'land-repair-lane': landRepairLaneLever(liveLandRepairPorts(root)) };
    const tick = (m: number) => subRxTick({ stateRoot: root, actor: 'TRAIN-MANAGER', now: time(m), levers, organIds: ['tc'], repair });

    for (const m of [1, 2, 3]) {
      const result = tick(m);
      if (!result.held.some(h => h.rx === id && h.why.includes('lever land-repair-lane failed'))) {
        return simWorldFailure('stage train failure missing', JSON.stringify(result));
      }
    }
    const stopped = tick(4);
    const logs = readFileSync(leverLogPath(root, 'TRAIN-MANAGER'), 'utf8').trim().split('\n').map(x => JSON.parse(x));

    // C1: the already-delivered stage-train behavior still retains the failed stage and its repair diagnosis.
    const c1 = stopped.carded?.includes(id) === true
      && logs.filter(x => x.rx === id && x.result === 'failed').length === 3
      && repairCalls[0]?.includes('no other lever is named') === true;

    const policy = parseLandTrainPolicy(readFileSync(resolve(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
    const queueFile = landTrainQueuePath(root);
    mkdirSync(join(root, 'land-graph', 'train'), { recursive: true });
    writeFileSync(queueFile, Array.from({ length: 67 }, (_, i) => `${201 + i}|head=${'a'.repeat(40)}`).join('\n') + '\n');
    const q = fileQueueStore(queueFile);
    const queue = {
      read: () => q.read(),
      take: (prs: readonly number[]) => { q.transact(before => before.split('\n').filter(l => l.trim() && !prs.includes(Number(l.split('|')[0]))).join('\n') + '\n'); },
      requeue: (lines: readonly QueueLine[]) => { q.transact(before => lines.map(l => `${l.pr}|${l.note}\n`).join('') + before); },
    };
    const landed: number[] = [], events: Record<string, unknown>[] = [];
    let clock = time(5).getTime(), waits = 0, runs = 0;
    const ports: TrainPorts = {
      main: async () => 'b'.repeat(40),
      build: async (_base, cs) => ({ commit: 'c'.repeat(40), merged: [...cs], conflicts: [] }),
      check: async () => ({ verdict: 'green', detail: 'green', signature: '' }),
      land: async car => { landed.push(car.pr); return { landed: true, detail: 'merged' }; },
      now: () => clock,
      ledger: e => events.push(e),
      freshness: {
        inspect: async car => ({ base: '0'.repeat(40), behind: 3, ageH: 1, conflict: car.pr === 201 }),
        pretsc: async () => ({ verdict: 'green', detail: 'green' }),
        divert: row => { noteRepairWake(root, { at: new Date(clock).toISOString(), pr: row.pr, head: row.head, freshness: true }); },
      },
    };
    await serveQueue({
      queue,
      resolve: async prs => ({ cars: prs.map(pr => ({ pr, head: 'a'.repeat(40), files: [`src/${pr}.ts`], changedLines: 12, priorRefusals: 0, receipt: 'sim' } as Car)), skipped: [] }),
      runTrain: cars => { runs++; return runLandTrain(cars, ports, policy, { root }); },
      ledger: e => events.push(e),
      now: () => clock,
      wait: async () => { waits++; clock += 60_000; },
      stop: () => landed.length === 66 || runs > 100 || waits > 500,
    }, policy);
    const remaining = q.read();

    // E1: the delivered remaining behavior keeps the failed PR isolated while all other cars land.
    const e1 = landed.length === 66
      && new Set(landed).size === 66
      && !landed.includes(201)
      && remaining.length === 1
      && remaining[0]?.pr === 201
      && isRepairParkedNote(remaining[0].note)
      && events.some(e => e.event === 'train.stale-divert' && e.pr === 201 && e.why === 'conflict');

    const next = `tc:stage-capacity:stage:train@${time(64).toISOString()}`;
    appendRx(file, [row(next, time(64))]);
    const dir = join(root, 'land-graph');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'train.jsonl'), JSON.stringify({ at: time(64).toISOString(), pr: 301, head: 'a'.repeat(40), event: 'train.conflict' }) + '\n');
    const resumed = tick(64);

    // U1: a synthetic input reaches the real entry point and the later stage resumes after the rest.
    const u1 = resumed.pulled.some(p => p.rx === next)
      && readRepairWake(root)?.prs.some(w => w.pr === 301) === true
      && readRx(file).find(r => r.id === id)?.status === 'carded';

    recorder.event('train-manager.stage-train.rest-remaining', {
      c1,
      e1,
      u1,
      stopped,
      failedLogs: logs.filter(x => x.rx === id && x.result === 'failed').length,
      landedCount: landed.length,
      remaining: remaining.map(line => line.pr),
      resumedPulled: resumed.pulled.map(p => p.rx),
    });
    const failures: string[] = [];
    if (!c1) failures.push(`C1 delivered stage behavior changed: ${JSON.stringify({ stopped, logs, repairCalls })}`);
    if (!e1) failures.push(`E1 remaining behavior changed: ${JSON.stringify({ landed, remaining, events })}`);
    if (!u1) failures.push(`U1 real entry point did not resume later stage: ${JSON.stringify({ resumed, wake: readRepairWake(root), rx: readRx(file) })}`);
    return failures.length > 0 ? simWorldFailure(failures[0]!, failures.join('\n')) : { ok: true };
  },
}];
