// Replay: TRAIN-MANAGER stage-train links failure to the affected PR, expires blocking state automatically, and keeps the queue moving.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { appendRx, loadElanLedgerPolicy, readRx, rxRow } from '../../../kit/elan-ledger/index.js';
import { prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { subRxTick } from '../../../kit/elan-organ/rx-sub-hook.js';
import { leverLogPath } from '../../../kit/elan-organ/lever-pulls.js';
import { landRepairLaneLever, liveLandRepairPorts } from '../../../kit/elan-organ/rx-levers-bodies.js';
import { createLoopBreaker } from '../../../land-graph/no-spin/loop-breaker.js';
import { loadNoSpinPolicy } from '../../../land-graph/no-spin/policy.js';
import { runLandTrain, type TrainPorts } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { fileQueueStore, landTrainQueuePath, serveQueue, type QueueLine } from '../../../land-graph/train/queue.js';
import { readRepairWake } from '../../../kit/smart-merge/repair-lane.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const intakeScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HEAL-FIX-TRAIN-MANAGER-STAGE-TRAIN-2612271350-REST-REMAINING',
    title: 'Stage train failure links entry, expires automatically, and keeps queue moving',
    async run(ctx) {
      const root = ctx.universeRoot;
      const base = Date.parse('2026-12-27T13:50:00.000Z');
      const time = (m: number) => new Date(base + m * 60_000);
      const head201 = 'a'.repeat(40);
      const file = prescriptionsPath(root, 'tc');
      const id = `tc:stage-capacity:stage:train@${time(0).toISOString()}`;
      const row = (name: string, at: Date) => rxRow(
        {
          id: name,
          elan: 'TC',
          actor: 'TRAIN-MANAGER',
          kpi: 'train_throughput',
          symptom: 'train 36/50, queue 67',
          door: 'land-repair-lane',
          due: new Date(at.getTime() + 180 * 60_000).toISOString(),
          verify: 'train_throughput >= 50',
          succession: ['COS', 'OP'],
        },
        at,
        loadElanLedgerPolicy(),
      );

      appendRx(file, [row(id, time(0))]);
      const repairCalls: string[] = [];
      const repair = (_cause: string, evidence: string) => {
        repairCalls.push(evidence);
        return 'SIM-TRAIN-REPAIR';
      };
      const levers = { 'land-repair-lane': landRepairLaneLever(liveLandRepairPorts(root)) };
      const tick = (m: number) => subRxTick({ stateRoot: root, actor: 'TRAIN-MANAGER', now: time(m), levers, organIds: ['tc'], repair });

      for (const m of [1, 2, 3]) {
        const result = tick(m);
        if (!result.held.some(h => h.rx === id && h.why.includes('lever land-repair-lane failed'))) {
          return simWorldFailure('stage train failure missing', JSON.stringify(result));
        }
      }

      const stopped = tick(4);
      const logs = readFileSync(leverLogPath(root, 'TRAIN-MANAGER'), 'utf8')
        .trim()
        .split('\n')
        .map(x => JSON.parse(x));
      if (!stopped.carded?.includes(id) || logs.filter(x => x.rx === id && x.result === 'failed').length !== 3 || !repairCalls[0]?.includes('no other lever is named')) {
        return simWorldFailure('stage train failures or diagnostics were not retained', JSON.stringify({ stopped, logs, repairCalls }));
      }

      // During the 60-minute rest window (m=30, 27m after last failure at m=3), a new stage-train row must still rest without manual release.
      const dir = join(root, 'land-graph');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'train.jsonl'), JSON.stringify({ at: time(30).toISOString(), pr: 201, head: head201, event: 'train.conflict' }) + '\n');
      const mid = `tc:stage-capacity:stage:train@${time(30).toISOString()}`;
      appendRx(file, [row(mid, time(30))]);
      const duringRest = tick(30);
      if (duringRest.pulled.length > 0 || !duringRest.carded?.includes(mid) || (readRepairWake(root)?.prs.length ?? 0) !== 0) {
        return simWorldFailure('stage train did not stay resting before automatic expiry', JSON.stringify(duringRest));
      }

      // First preserve the previously delivered stage-rest expiry and wake check.
      const next = `tc:stage-capacity:stage:train@${time(64).toISOString()}`;
      appendRx(file, [row(next, time(64))]);
      writeFileSync(join(dir, 'train.jsonl'), JSON.stringify({ at: time(64).toISOString(), pr: 201, head: head201, event: 'train.conflict' }) + '\n');
      const resumed = tick(64);
      const wakePr = readRepairWake(root)?.prs.find(w => w.pr === 201);
      const rxRows = readRx(file);
      if (!resumed.pulled.some(p => p.rx === next) || wakePr?.head !== head201 || rxRows.find(r => r.id === id)?.status !== 'carded' || rxRows.find(r => r.id === mid)?.status !== 'carded') {
        return simWorldFailure('stage train did not automatically expire rest and wake affected PR 201', JSON.stringify({ resumed, wakePr, rxRows }));
      }
      // The subsequent failure must be derived from the queue's real event, not a fabricated train conflict.
      writeFileSync(join(dir, 'train.jsonl'), '');

      // Same-queue replay: PR 201 fails 3 times, hits loop-backoff linked to car:201, 66 other PRs (202..267) land, and 201 resumes automatically when backoff expires.
      const policy = parseLandTrainPolicy(readFileSync(resolve(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
      const queueFile = landTrainQueuePath(root);
      mkdirSync(join(root, 'land-graph', 'train'), { recursive: true });
      writeFileSync(queueFile, Array.from({ length: 67 }, (_, i) => `${201 + i}|head=${head201}`).join('\n') + '\n');
      const q = fileQueueStore(queueFile);
      const queue = {
        read: () => q.read(),
        take: (prs: readonly number[]) => {
          q.transact(before => before.split('\n').filter(l => l.trim() && !prs.includes(Number(l.split('|')[0]))).join('\n') + '\n');
        },
        requeue: (lines: readonly QueueLine[]) => {
          q.transact(before => lines.map(l => `${l.pr}|${l.note}\n`).join('') + before);
        },
      };

      const breaker = createLoopBreaker(() => loadNoSpinPolicy().loop, { file: join(dir, 'no-spin-loops.json') });
      const landed: number[] = [];
      const events: Record<string, unknown>[] = [];
      const loopCards: Array<{ to: string; body: string; subject?: string }> = [];
      let clock = time(65).getTime();
      let linkedStageFailure: string | undefined;
      let waits = 0;
      let runs = 0;
      let pr201Resolves = 0;
      const pr201ResolveTimes: number[] = [];
      let expiryBoundary: { before: number; at: number } | undefined;

      const ports: TrainPorts = {
        main: async () => 'b'.repeat(40),
        build: async (_base, cs) => ({ commit: 'c'.repeat(40), merged: [...cs], conflicts: [] }),
        check: async () => ({ verdict: 'green', detail: 'green', signature: '' }),
        land: async car => {
          landed.push(car.pr);
          return { landed: true, detail: 'merged' };
        },
        now: () => clock,
        ledger: e => events.push(e),
      };

      await serveQueue(
        {
          queue,
          breaker,
          card: (to, body, subject) => { loopCards.push({ to, body, subject }); },
          resolve: async prs => {
            const transient201 = prs.includes(201) && pr201Resolves < 3;
            if (prs.includes(201)) { pr201Resolves++; pr201ResolveTimes.push(clock); }
            return {
              cars: prs
                .filter(pr => !(transient201 && pr === 201))
                .map(pr => ({ pr, head: head201, files: [`src/${pr}.ts`], changedLines: 12, priorRefusals: 0, receipt: 'sim' } as Car)),
              skipped: transient201 ? [{ pr: 201, transient: true, why: 'transient-read' }] : [],
            };
          },
          runTrain: cars => {
            runs++;
            return runLandTrain(cars, ports, policy, { root });
          },
          ledger: e => {
            events.push(e);
            if (e.event === 'train.loop-backoff' && e.pr === 201 && typeof e.until === 'string') {
              const until = Date.parse(e.until);
              appendFileSync(join(dir, 'train.jsonl'), JSON.stringify({ at: new Date(clock).toISOString(), ...e }) + '\n');
              const stageId = `tc:stage-capacity:stage:train@${new Date(clock).toISOString()}`;
              appendRx(file, [row(stageId, new Date(clock))]);
              const stage = subRxTick({ stateRoot: root, actor: 'TRAIN-MANAGER', now: new Date(clock), levers, organIds: ['tc'], repair });
              linkedStageFailure = stage.held.find(h => h.rx === stageId)?.why;
              expiryBoundary = { before: breaker.blockedUntil('car:201', until - 1), at: breaker.blockedUntil('car:201', until) };
            }
          },
          now: () => clock,
          wait: async () => { waits++; clock += 30_000; },
          stop: () => landed.length === 67 || runs > 150 || waits > 500,
        },
        policy,
      );

      if (!linkedStageFailure?.includes('queue backoff reported: #201')) {
        return simWorldFailure('stage failure did not identify the queue backoff event', JSON.stringify({ linkedStageFailure }));
      }
      const backoffRow = events.find(e => e.event === 'train.loop-backoff' && e.pr === 201);
      const deadline = typeof backoffRow?.until === 'string' ? Date.parse(backoffRow.until) : NaN;
      if (backoffRow?.cause !== 'intake-skip: transient-read' || backoffRow?.strikes !== 3 ||
          !Number.isFinite(deadline) || expiryBoundary?.before !== deadline || expiryBoundary.at !== 0 ||
          pr201ResolveTimes.length !== 4 || pr201ResolveTimes[3]! < deadline) {
        return simWorldFailure('PR 201 failure identity or automatic expiry boundary was not observed',
          JSON.stringify({ backoffRow, expiryBoundary, pr201ResolveTimes }));
      }
      const first201LandIdx = landed.indexOf(201);
      const other66Before201 = landed.slice(0, first201LandIdx).filter(pr => pr !== 201);
      if (!backoffRow || loopCards.length !== 1 || loopCards[0]?.subject !== 'car:201' || other66Before201.length !== 66 || landed.length !== 67 || q.read().length !== 0) {
        return simWorldFailure(
          'queue did not link failure to PR 201, advance the other 66 PRs, and expire backoff automatically',
          JSON.stringify({ backoffRow, loopCards, landedCount: landed.length, first201LandIdx, remaining: q.read().length }),
        );
      }

      ctx.recorder.event('stage-train-rest-expired', { rx: next, linkedPr: 201, landedBefore201: other66Before201.length, totalLanded: landed.length });
      return { ok: true };
    },
  },
];


const conflictScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HEAL-FIX-TRAIN-MANAGER-STAGE-TRAIN-2612271350-REST-REMAINING',
    title: 'Stage train failure links entry, expires automatically, and keeps queue moving',
    async run(ctx) {
      const root = ctx.universeRoot;
      const base = Date.parse('2026-12-27T13:50:00.000Z');
      const time = (m: number) => new Date(base + m * 60_000);
      const head201 = 'a'.repeat(40);
      const file = prescriptionsPath(root, 'tc');
      const id = `tc:stage-capacity:stage:train@${time(0).toISOString()}`;
      const row = (name: string, at: Date) => rxRow(
        {
          id: name,
          elan: 'TC',
          actor: 'TRAIN-MANAGER',
          kpi: 'train_throughput',
          symptom: 'train 36/50, queue 67',
          door: 'land-repair-lane',
          due: new Date(at.getTime() + 180 * 60_000).toISOString(),
          verify: 'train_throughput >= 50',
          succession: ['COS', 'OP'],
        },
        at,
        loadElanLedgerPolicy(),
      );

      appendRx(file, [row(id, time(0))]);
      const repairCalls: string[] = [];
      const repair = (_cause: string, evidence: string) => {
        repairCalls.push(evidence);
        return 'SIM-TRAIN-REPAIR';
      };
      const dir = join(root, 'land-graph');
      mkdirSync(dir, { recursive: true });
      const policy = parseLandTrainPolicy(readFileSync(resolve(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
      const car201 = { pr: 201, head: head201, files: ['src/201.ts'], changedLines: 12, priorRefusals: 0, receipt: 'sim' } as Car;
      const trainLedger = join(dir, 'train.jsonl');
      const conflictPorts: TrainPorts = {
        now: () => time(0).getTime(), main: async () => 'b'.repeat(40),
        build: async (_base, cars) => ({ commit: null, merged: [], conflicts: cars.map(car => ({ car, why: 'simulated conflict' })) }),
        check: async () => ({ verdict: 'green', detail: 'green' }),
        land: async () => ({ landed: true, detail: 'merged' }),
        ledger: event => appendFileSync(trainLedger, JSON.stringify({ ...event, at: time(0).toISOString() }) + '\n'),
      };
      await runLandTrain([car201], conflictPorts, policy, { root });
      const live = liveLandRepairPorts(root);
      const attempted: Array<readonly { pr: number; head: string }[]> = [];
      const levers = { 'land-repair-lane': landRepairLaneLever({ ...live, writeWake(entries) {
        if (attempted.length < 3) { attempted.push(entries); throw new Error('wake storage unavailable'); }
        live.writeWake(entries);
      } }) };
      const tick = (m: number) => subRxTick({ stateRoot: root, actor: 'TRAIN-MANAGER', now: time(m), levers, organIds: ['tc'], repair });

      for (const m of [1, 2, 3]) {
        const result = tick(m);
        if (!result.held.some(h => h.rx === id && h.why.includes('lever land-repair-lane failed'))) {
          return simWorldFailure('stage train failure missing', JSON.stringify(result));
        }
      }

      const stopped = tick(4);
      const logs = readFileSync(leverLogPath(root, 'TRAIN-MANAGER'), 'utf8')
        .trim()
        .split('\n')
        .map(x => JSON.parse(x));
      const failed = logs.filter(x => x.rx === id && x.result === 'failed');
      if (attempted.length !== 3 || attempted.some(entries => entries.length !== 1 || entries[0]?.pr !== 201 || entries[0]?.head !== head201)
        || failed.length !== 3 || failed.some(x => !x.why.includes(`#201@${head201}`) || !x.why.includes('wake storage unavailable'))
        || !stopped.carded?.includes(id) || !repairCalls[0]?.includes('no other lever is named')) {
        return simWorldFailure('stage train failures or diagnostics were not retained', JSON.stringify({ stopped, logs, repairCalls }));
      }

      // During the 60-minute rest window (m=30, 27m after last failure at m=3), a new stage-train row must still rest without manual release.
      const mid = `tc:stage-capacity:stage:train@${time(30).toISOString()}`;
      appendRx(file, [row(mid, time(30))]);
      const duringRest = tick(30);
      if (duringRest.pulled.length > 0 || !duringRest.carded?.includes(mid) || (readRepairWake(root)?.prs.length ?? 0) !== 0) {
        return simWorldFailure('stage train did not stay resting before automatic expiry', JSON.stringify(duringRest));
      }

      // Same queue: PR 201 has three real train conflicts, backs off, and resumes after the deadline while the other 66 cars proceed.
      const queueFile = landTrainQueuePath(root);
      mkdirSync(join(root, 'land-graph', 'train'), { recursive: true });
      writeFileSync(queueFile, Array.from({ length: 67 }, (_, i) => `${201 + i}|head=${head201}`).join('\n') + '\n');
      const q = fileQueueStore(queueFile);
      const queue = {
        read: () => q.read(),
        take: (prs: readonly number[]) => {
          q.transact(before => before.split('\n').filter(l => l.trim() && !prs.includes(Number(l.split('|')[0]))).join('\n') + '\n');
        },
        requeue: (lines: readonly QueueLine[]) => {
          q.transact(before => lines.map(l => `${l.pr}|${l.note}\n`).join('') + before);
        },
      };

      const breaker = createLoopBreaker(() => loadNoSpinPolicy().loop, { file: join(dir, 'no-spin-loops.json') });
      const landed: number[] = [];
      const events: Record<string, unknown>[] = [];
      const loopCards: Array<{ to: string; body: string; subject?: string }> = [];
      let clock = time(31).getTime();
      let waits = 0;
      let runs = 0;
      let pr201Conflicts = 0;
      const landedAt = new Map<number, number>();
      const ports: TrainPorts = {
        main: async () => 'b'.repeat(40),
        build: async (_base, cs) => {
          const conflict = cs.find(c => c.pr === 201 && pr201Conflicts < 3);
          if (conflict) pr201Conflicts++;
          return { commit: 'c'.repeat(40), merged: cs.filter(c => c !== conflict), conflicts: conflict ? [{ car: conflict, why: 'simulated conflict' }] : [] };
        },
        check: async () => ({ verdict: 'green', detail: 'green', signature: '' }),
        land: async car => {
          landed.push(car.pr);
          landedAt.set(car.pr, clock);
          return { landed: true, detail: 'merged' };
        },
        now: () => clock,
        ledger: e => { events.push({ ...e, observedAt: clock }); appendFileSync(trainLedger, JSON.stringify({ ...e, at: new Date(clock).toISOString() }) + '\n'); },
      };

      await serveQueue(
        {
          queue,
          breaker,
          card: (to, body, subject) => { loopCards.push({ to, body, subject }); },
          resolve: async prs => ({ cars: prs.map(pr => ({ pr, head: head201, files: [`src/${pr}.ts`], changedLines: 12, priorRefusals: 0, receipt: 'sim' } as Car)), skipped: [] }),
          runTrain: cars => {
            runs++;
            return runLandTrain(cars, ports, policy, { root });
          },
          ledger: e => events.push({ ...e, observedAt: clock }),
          now: () => clock,
          wait: async () => { waits++; clock += 30_000; },
          stop: () => landed.length === 67 || runs > 150 || waits > 500,
        },
        policy,
      );

      const backoffRow = events.find(e => e.event === 'train.loop-backoff' && e.pr === 201);
      const first201LandIdx = landed.indexOf(201);
      const other66Before201 = landed.slice(0, first201LandIdx).filter(pr => pr !== 201);
      const conflicts201 = events.filter(e => e.event === 'train.conflict' && e.pr === 201 && e.head === head201);
      const until = Date.parse(String(backoffRow?.until));
      if (conflicts201.length !== 3 || !backoffRow || !Number.isFinite(until) || until <= Number(backoffRow.observedAt)
        || (landedAt.get(201) ?? 0) < until || loopCards.length !== 1 || loopCards[0]?.subject !== 'car:201' || other66Before201.length !== 66 || landed.length !== 67 || q.read().length !== 0) {
        return simWorldFailure(
          'queue did not link failure to PR 201, advance the other 66 PRs, and expire backoff automatically',
          JSON.stringify({ backoffRow, loopCards, landedCount: landed.length, first201LandIdx, remaining: q.read().length }),
        );
      }

      // After rest_min the lever is attempted again; PR 201 has landed, so it must not be woken again.
      const next = `tc:stage-capacity:stage:train@${time(64).toISOString()}`;
      appendRx(file, [row(next, time(64))]);
      const resumed = tick(64);
      const wakePr = readRepairWake(root)?.prs.find(w => w.pr === 201);
      const rxRows = readRx(file);
      if (!resumed.held.some(h => h.rx === next && h.why.includes('nothing for the repair lane')) || wakePr
        || rxRows.find(r => r.id === id)?.status !== 'carded' || rxRows.find(r => r.id === mid)?.status !== 'carded') {
        return simWorldFailure('stage train did not automatically expire rest or incorrectly woke landed PR 201', JSON.stringify({ resumed, wakePr, rxRows }));
      }

      ctx.recorder.event('stage-train-rest-expired', { rx: next, linkedPr: 201, landedBefore201: other66Before201.length, totalLanded: landed.length });
      return { ok: true };
    },
  },
];


const combined: SimWorldScenario = {
  ...intakeScenarios[0]!,
  async run(ctx) {
    const intakeRoot = join(ctx.universeRoot, 'intake-replay');
    const conflictRoot = join(ctx.universeRoot, 'conflict-replay');
    mkdirSync(intakeRoot, { recursive: true });
    mkdirSync(conflictRoot, { recursive: true });
    const intake = await intakeScenarios[0]!.run({ ...ctx, universeRoot: intakeRoot });
    if (!intake.ok) return intake;
    return conflictScenarios[0]!.run({ ...ctx, universeRoot: conflictRoot });
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  combined,
  { ...combined, id: 'HEAL-FIX-TRAIN-MANAGER-STAGE-TRAIN-2612271350-REST-REMAINING-REST-C1' },
];
