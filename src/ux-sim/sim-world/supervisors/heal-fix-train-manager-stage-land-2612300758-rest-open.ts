// HEAL-FIX-TRAIN-MANAGER-STAGE-LAND-2612300758-REST-OPEN — Train manager stage-land flow continues past stall and lever rest
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { appendRx, loadElanLedgerPolicy, readRx, rxRow } from '../../../kit/elan-ledger/index.js';
import { prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { leverLogPath } from '../../../kit/elan-organ/lever-pulls.js';
import type { SubRxResult } from '../../../kit/elan-organ/rx-sub-hook.js';
import { readRepairWake } from '../../../kit/smart-merge/repair-lane.js';
import { liveTrainStall, requestTrainRestart, trainStallPaths } from '../../../kit/train-stall/live.js';
import { readLedger } from '../../../land-graph/land-graph.js';
import { managerLedgerTick, type ManagerDoors } from '../../../land-graph/train/manager-act.js';
import { loadCard } from '../../../loop-agent/card.js';
import { createBody as createTrainManagerBody } from '../../../loop-agent/bodies/train-manager.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentPorts } from '../../../loop-agent/runtime.js';
import { runCoordinatorTickCli, type CoordinatorTickPorts } from '../../../loop-agent/tick-cli.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HEAL-FIX-TRAIN-MANAGER-STAGE-LAND-2612300758-REST-OPEN',
    title: 'Train manager stage-land flow continues past stall and lever rest',
    async run(ctx) {
      const root = ctx.universeRoot;
      const base = Date.parse('2026-12-30T07:58:00.000Z');
      const time = (min: number) => new Date(base + min * 60_000);
      const head301 = 'b'.repeat(40);
      const dir = join(root, 'land-graph');
      mkdirSync(join(dir, 'train'), { recursive: true });

      // Part 1: managerLedgerTick expires a stuck door past deadline and continues prescribing,
      // and train-manager detects a stalled serve loop and writes a silent restart request.
      const prevQueue = process.env.LAND_TRAIN_QUEUE;
      const prevLock = process.env.LAND_TRAIN_QUEUE_LOCK;
      const paths = trainStallPaths(root, {
        ...process.env,
        LAND_TRAIN_QUEUE: join(dir, 'train', 'hq-lane.queue'),
        LAND_TRAIN_QUEUE_LOCK: join(dir, 'train', 'hq-lane.queue.lk'),
      });
      process.env.LAND_TRAIN_QUEUE = paths.queue;
      process.env.LAND_TRAIN_QUEUE_LOCK = paths.queueLock;

      try {
        const card = loadCard('train-manager');
        const executed: string[] = [];
        const doors: ManagerDoors = {
          escalate: () => 'sim-esc',
          async execute(task) {
            if (task.reason === 'pregate-red' && task.deadline < time(120).toISOString()) {
              throw new Error('Unmeasured PR heads: 101');
            }
            executed.push(task.reason);
            return 'sim-rx';
          },
        };

        const writeRefusals = (at: Date) => {
          const ts = new Date(at.getTime() - 1000).toISOString();
          writeFileSync(
            paths.ledger,
            [
              { at: new Date(base - 25 * 60_000).toISOString(), pr: 1, head: 'a'.repeat(40), mode: 'live', event: 'landing' },
              { at: ts, event: 'refused', cls: 'pregate-red', pr: 101 },
              { at: ts, event: 'refused', cls: 'no-receipt', pr: 102 },
            ].map(r => JSON.stringify(r)).join('\n') + '\n',
          );
        };

        writeFileSync(paths.queue, '40501|a\n');
        writeFileSync(paths.trainLedger, JSON.stringify({ at: new Date(base - 25 * 60_000).toISOString(), event: 'train.serve-done' }) + '\n');

        let clockMs = base;
        const ports: AgentPorts = {
          memory: fileAgentMemory(root, card.id, card.supervisor),
          post: () => null,
          beat: () => {},
          speak: () => {},
          llm: null,
        };
        const body = createTrainManagerBody(
          { stateRoot: root, card },
          {
            clock: () => clockMs,
            readLedger: () => readLedger(root),
            listPrs: async () => [],
            policy: () => null,
            post: () => null,
            refusals: now => managerLedgerTick(root, now, doors),
            trainStall: () => liveTrainStall(root, paths),
            restartTrain: (now = new Date(clockMs)) => requestTrainRestart(root, now, paths),
          },
        );

        writeRefusals(time(0));
        await tickAgent(card, body, ports, time(0));
        const beforeExpiry = [...executed];

        clockMs = time(61).getTime();
        writeRefusals(time(61));
        await tickAgent(card, body, ports, time(61));
        await tickAgent(card, body, ports, time(62));

        const rxBook = readFileSync(join(dir, 'manager-prescriptions.jsonl'), 'utf8')
          .trim()
          .split('\n')
          .filter(Boolean)
          .map(l => JSON.parse(l) as { event: string; reason?: string });
        const trainRows = readFileSync(paths.trainLedger, 'utf8')
          .trim()
          .split('\n')
          .filter(Boolean)
          .map(l => JSON.parse(l) as { event: string });

        if (
          beforeExpiry.join(',') !== 'no-receipt'
          || !rxBook.some(r => r.event === 'prescription-expired' && r.reason === 'pregate-red')
          || !rxBook.some(r => r.event === 'prescription' && r.reason === 'pregate-red')
        ) {
          return simWorldFailure(
            'stuck prescription did not expire and resume the line',
            JSON.stringify({ beforeExpiry, executed, rxBook }),
          );
        }
        if (trainRows.filter(r => r.event === 'train.stall-restart-request').length < 1) {
          return simWorldFailure('stalled train did not record restart request', JSON.stringify(trainRows));
        }

        // Part 2: stage:land TC prescription through runCoordinatorTickCli rests after 3 failures
        // and automatically expires rest at 64m to wake the churned PR.
        writeFileSync(paths.ledger, '');
        writeFileSync(paths.trainLedger, '');
        const tcFile = prescriptionsPath(root, 'tc');
        const id = `tc:stage-capacity:stage:land@${time(0).toISOString()}`;
        const row = (name: string, at: Date) =>
          rxRow(
            {
              id: name,
              elan: 'TC',
              actor: 'TRAIN-MANAGER',
              kpi: 'lands_per_hour',
              symptom: 'land 12/50, queue 18',
              door: 'land-repair-lane',
              due: new Date(at.getTime() + 180 * 60_000).toISOString(),
              verify: 'lands_per_hour >= 50',
              succession: ['COS', 'OP'],
            },
            at,
            loadElanLedgerPolicy(),
          );
        appendRx(tcFile, [row(id, time(0))]);

        const repairGoals: string[] = [];
        const tickPorts: Partial<CoordinatorTickPorts> = {
          stateRoot: root,
          repairGoalDevice: cause => {
            repairGoals.push(cause);
            return 'HEAL-FIX-TRAIN-MANAGER-STAGE-LAND-SIM';
          },
          agentPorts: async c => ({
            memory: fileAgentMemory(root, c.id, c.supervisor),
            llm: null,
            post: () => 1,
            beat: () => {},
            close: () => {},
          }),
          loadBody: async (_id, env) =>
            createTrainManagerBody(env, {
              readLedger: () => readLedger(root),
              listPrs: async () => [],
              policy: () => null,
              post: () => null,
            }),
          nodeRunners: () => ({ 'risk-report.respond': async () => 'ok' as const }),
          replacedTab: () => null,
          inboxPass: async () => null,
          flushSpeakers: async () => {},
          staleSec: () => undefined,
          mail: () => {},
          print: () => {},
          setExitCode: () => {},
          selfBreachLevers: () => ({}),
        };

        const coordTick = async (m: number): Promise<SubRxResult> => {
          const result = await runCoordinatorTickCli({ id: 'train-manager' }, { ...tickPorts, now: time(m) });
          if (!result) throw new Error('train-manager tick skipped or failed');
          const door = JSON.parse(readFileSync(join(root, 'loop-agents', 'train-manager', 'rx-levers-last.json'), 'utf8')) as {
            rxLevers?: SubRxResult | { error: string };
          };
          if (!door.rxLevers || 'error' in door.rxLevers) {
            throw new Error(`train-manager door failed: ${JSON.stringify(door)}`);
          }
          return door.rxLevers;
        };

        for (const m of [1, 2, 3]) {
          const res = await coordTick(m);
          if (!res.held.some(h => h.rx === id && h.why.includes('nothing for the repair lane'))) {
            return simWorldFailure('stage:land failure did not report empty repair lane', JSON.stringify({ m, res }));
          }
        }
        const stopped = await coordTick(4);
        const leverLogs = readFileSync(leverLogPath(root, 'TRAIN-MANAGER'), 'utf8')
          .trim()
          .split('\n')
          .map(l => JSON.parse(l) as { rx: string; result: string });
        if (
          !stopped.held.some(h => h.rx === id && h.why.includes('this task rests until the timeout'))
          || leverLogs.filter(x => x.rx === id && x.result === 'failed').length !== 3
          || repairGoals.length !== 0
        ) {
          return simWorldFailure('stage:land did not rest only the failed task', JSON.stringify({ stopped, leverLogs, repairGoals }));
        }

        // During the rest window, another stage:land row can still try.
        const mid = `tc:stage-capacity:stage:land@${time(30).toISOString()}`;
        appendRx(tcFile, [row(mid, time(30))]);
        const resting = await coordTick(30);
        if (!resting.held.some(h => h.rx === id && h.why.includes('this task rests until the timeout'))
          || !resting.held.some(h => h.rx === mid && h.why.includes('nothing for the repair lane'))
          || repairGoals.length !== 0) {
          return simWorldFailure('stage:land did not isolate rest to the failed task', JSON.stringify(resting));
        }

        // Past 60m rest expiry, a new stage:land row wakes the churned PR 301.
        writeFileSync(paths.trainLedger, JSON.stringify({ at: time(64).toISOString(), pr: 301, head: head301, event: 'train.conflict' }) + '\n');
        const next = `tc:stage-capacity:stage:land@${time(64).toISOString()}`;
        appendRx(tcFile, [row(next, time(64))]);
        const resumed = await coordTick(64);
        const wakePr = readRepairWake(root)?.prs.find(w => w.pr === 301);
        const rxRows = readRx(tcFile);
        if (
          !resumed.pulled.some(p => p.rx === id || p.rx === mid || p.rx === next)
          || wakePr?.head !== head301
          || rxRows.find(r => r.id === id)?.status !== 'done'
          || repairGoals.length !== 0
        ) {
          return simWorldFailure(
            'stage:land did not expire rest automatically and wake PR 301',
            JSON.stringify({ resumed, wakePr, rxRows }),
          );
        }

        ctx.recorder.event('stage-land-flow-ok', {
          executedCount: executed.length,
          restartRequests: trainRows.filter(r => r.event === 'train.stall-restart-request').length,
          repairGoals,
          wokenPr: wakePr.pr,
        });
        return { ok: true };
      } finally {
        if (prevQueue === undefined) delete process.env.LAND_TRAIN_QUEUE;
        else process.env.LAND_TRAIN_QUEUE = prevQueue;
        if (prevLock === undefined) delete process.env.LAND_TRAIN_QUEUE_LOCK;
        else process.env.LAND_TRAIN_QUEUE_LOCK = prevLock;
      }
    },
  },
];
