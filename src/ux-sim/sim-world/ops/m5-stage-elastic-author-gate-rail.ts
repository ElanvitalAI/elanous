// M5-STAGE-ELASTIC-AUTHOR-GATE-RAIL — Wire authoring, gate, and rail rows through stage-slots and pipeline stage-slots
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stageSlotRows, stageSlotsTable } from '../../../cli/stage-slots-cli.js';
import { liveDeps, runConductorNode, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, liveDispatchRoom, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { closeRequest, loadRailPolicy, openRequest, type RailIo } from '../../../kit/stage-ledger/rail.js';
import { acquireRailLock } from '../../../kit/stage-ledger/rail-desired.js';
import { DEFAULT_HOSTS } from '../../../kit/resource-facts/defaults.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import { parseResourceLedgerEvents } from '../../../resource-ledger/resource-ledger.js';
import { STAGES } from '../../../kit/stage-slots/index.js';
import { measureStageSlots, parseSignalFile, stageRunsPath, stageSignalsPath } from '../../../kit/stage-slots/live.js';
import { publishStageSlots } from '../../../kit/stage-slots/node.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const GOAL_AGES_MIN = [2, 10, 24] as const;
const QUEUE_AGES_MIN = [3, 11, 29] as const;
const MINUTE_MS = 60_000;

function writeRoutedGoals(dir: string, nowMs: number, batchTag: string): void {
  const goals: Record<string, GoalRow> = {};
  for (let i = 0; i < 12; i++) {
    const id = `M5-SYNTH-${batchTag}-${i}`;
    const ageMin = GOAL_AGES_MIN[i % GOAL_AGES_MIN.length]!;
    goals[id] = {
      id,
      version: '0.4.24',
      kind: 'implement',
      world: 'ops',
      priority: 'P0',
      title: `Synthetic goal ${i}`,
      done: 'Synthetic check green',
      route: 'goal',
      why: 'sim',
      status: 'routed',
      attempts: 0,
      at: new Date(nowMs - ageMin * MINUTE_MS).toISOString(),
      triedHosts: [],
    };
  }
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: {} }));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'M5-STAGE-ELASTIC-AUTHOR-GATE-RAIL',
    title: 'Wire authoring, gate, and rail rows through stage-slots and pipeline stage-slots',
    async run(ctx) {
      const stateRoot = mkdtempSync(join(ctx.universeRoot, 'author-gate-rail-'));
      const envPatch = {
        RESOURCE_FACTS_LEDGER: join(stateRoot, 'world-facts.jsonl'),
        RESOURCE_FACTS_POLICY: join(stateRoot, 'world-policy.json'),
      };
      const savedEnv = Object.keys(envPatch).map(k => [k, process.env[k]] as const);
      Object.assign(process.env, envPatch);
      resetResourceFactsCache();
      try {
        const conductorDir = join(stateRoot, 'loop-agents', 'fleet-conductor');
        mkdirSync(conductorDir, { recursive: true });
        writeFileSync(
          envPatch.RESOURCE_FACTS_POLICY,
          JSON.stringify({ hosts: Object.fromEntries(DEFAULT_HOSTS.map(h => [h.host, { roles: [] }])) }),
        );
        const signalsPath = stageSignalsPath(stateRoot);
        const kinds = loadJobKinds();
        const deskStore = liveDeskStore(stateRoot);
        const { policy: railPolicy, errors: railErrors } = loadRailPolicy();
        if (!railPolicy) return simWorldFailure('railPolicy', `rail policy load failed: ${railErrors.join(', ')}`);
        const railIo: RailIo = { stateRoot, policy: railPolicy, host: 'sim-rail-host' };

        const t1 = Date.now();
        const t0 = t1 - 10 * MINUTE_MS;
        const factAt = new Date(t1 - MINUTE_MS).toISOString();
        const readiness = {
          at: factAt,
          verdict: 'ready' as const,
          failed: [],
          passed: ['base', 'gate_runtime', 'gate_role', 'gate_mirror', 'pty_spawn', 'root_disk', 'data_disk', 'unheld', 'tailnet_name', 'work_tree', 'git_identity', 'eln_version'],
          reason: 'Synthetic gate readiness',
        };
        const worldEvents = (['synth-gate-1', 'synth-gate-2'] as const).map(host => ({
          event: 'world-actor' as const,
          at: factAt,
          by: 'sim:gate-hosts',
          actor: {
            id: `host:${host}`,
            host,
            kind: 'host' as const,
            mode: 'owner' as const,
            registered: true,
            owner: 'RES',
            meta: {
              roles: ['gate'],
              tags: ['role:gate'],
              health: 'healthy',
              registryHealth: 'ready',
              ncpu: 16,
              load1: 1,
              memAvailGb: 64,
              factsAt: factAt,
              readiness,
              capability: healMeasurements(readiness, {}),
            },
          },
        }));
        const worldLines = worldEvents.map(event => JSON.stringify(event)).join('\n') + '\n';
        parseResourceLedgerEvents(worldLines);
        writeFileSync(envPatch.RESOURCE_FACTS_LEDGER, worldLines);
        resetResourceFactsCache();

        const runAuthorWrite = async (nowMs: number, batchTag: string): Promise<number> => {
          writeRoutedGoals(conductorDir, nowMs, batchTag);
          let active = 0;
          let peak = 0;
          const deps = liveDeps({ runId: `sim-${batchTag}`, input: { vars: { stateRoot, seatState: stateRoot } } });
          // Only the external LLM is substituted; cap and signal ports come from the production recipe.
          const brain = async () => {
            peak = Math.max(peak, ++active);
            await Promise.resolve();
            active--;
            return 'Synthetic brief.';
          };
          await runConductorNode('write', { ...deps, now: new Date(nowMs), ports: { ...deps.ports, brain } });
          return peak;
        };

        // Tick 0: initial authoring write at policy start (2) + seed snapshot.
        const peak0 = await runAuthorWrite(t0, 't0');
        if (peak0 !== 2) return simWorldFailure('author-t0-peak', `expected initial author concurrency 2, got ${peak0}`);
        const seeded = measureStageSlots({ stateRoot, now: t0, recordQueues: true, review: null, landActiveTick: null });
        if (!publishStageSlots(seeded.snapshot, 'manual', [], 'seed', stateRoot)) {
          return simWorldFailure('seed-publish', 'failed to publish seed stage-slots snapshot');
        }

        // Tick 1 (+10m): sustained authoring pressure + real gate-desk pregate-light queue + real rail open requests.
        const peak1 = await runAuthorWrite(t1, 't1');
        if (peak1 !== 2) return simWorldFailure('author-t1-peak', `expected pre-resize author concurrency 2, got ${peak1}`);

        for (let i = 0; i < QUEUE_AGES_MIN.length; i++) {
          const ageMs = QUEUE_AGES_MIN[i]! * MINUTE_MS;
          const pr = String(50100 + i);
          const head = `${i + 1}`.repeat(40);
          const main = 'a'.repeat(40);
          const res = submit(deskStore, kinds, { kind: 'pregate-light', by: 'SIM', params: { pr, head, main } }, t1 - ageMs);
          if (!res.job || res.job.status !== 'queued') {
            return simWorldFailure('gate-submit', `expected queued pregate-light job, got ${JSON.stringify(res)}`);
          }
        }

        const openedRailIds: string[] = [];
        for (let i = 0; i < QUEUE_AGES_MIN.length; i++) {
          const ageMs = QUEUE_AGES_MIN[i]! * MINUTE_MS;
          const req = openRequest(
            railIo,
            { kind: 'rail', door: 'rail run', actor: { actor: 'RELEASE-ROCKET', basis: 'caller' }, why: `sim rail ${i}`, target: `${i + 2}`.repeat(40) },
            new Date(t1 - ageMs),
          );
          if (!req.ok) return simWorldFailure('rail-open', `openRequest failed: ${req.reason}`);
          openedRailIds.push(req.id);
        }

        const measured = measureStageSlots({ stateRoot, now: t1, recordQueues: true, review: null, landActiveTick: null });
        const runId = 'm5-author-gate-rail';
        if (!publishStageSlots(measured.snapshot, 'live', [], runId, stateRoot)) {
          return simWorldFailure('live-publish', 'failed to publish live stage-slots snapshot');
        }

        // Check all three stage-slots table rows (`authoring`, `gate`, `rail`) and stage-runs.jsonl.
        const { rows } = stageSlotRows({ stateRoot }, t1);
        const table = stageSlotsTable({ stateRoot }, t1);
        const rowOf = (name: string) => rows.find(r => r[0] === name);
        const authorRow = rowOf('authoring');
        const gateRow = rowOf('gate');
        const railRow = rowOf('rail');
        const runs = parseSignalFile(stageRunsPath(stateRoot)) as Array<{ stage?: string; slotsBefore?: number; slotsAfter?: number; runId?: string }>;

        const rowsOk =
          authorRow?.[1] === '10' && authorRow?.[2] === '10' && authorRow?.[3] === '2→3' && authorRow?.[5] === runId &&
          gateRow?.[1] === '3' && gateRow?.[2] === '11' && gateRow?.[3] === '1→3' && gateRow?.[5] === runId &&
          railRow?.[1] === '3' && railRow?.[2] === '11' && railRow?.[3] === '1→3' && railRow?.[5] === runId;

        const runsOk =
          runs.filter(r => r.runId === runId && r.stage === 'author' && r.slotsBefore === 2 && r.slotsAfter === 3).length === 1 &&
          runs.filter(r => r.runId === runId && r.stage === 'gate' && r.slotsBefore === 1 && r.slotsAfter === 3).length === 1 &&
          runs.filter(r => r.runId === runId && r.stage === 'rail' && r.slotsBefore === 1 && r.slotsAfter === 3).length === 1;

        const tableOk = /^authoring\s+10\s+10\s+2→3\s/mu.test(table)
          && /^gate\s+3\s+11\s+1→3\s/mu.test(table)
          && /^rail\s+3\s+11\s+1→3\s/mu.test(table);
        if (!rowsOk || !runsOk || !tableOk) {
          return simWorldFailure('stage-slot-rows', JSON.stringify({ authorRow, gateRow, railRow, runs, table }));
        }

        // Verify consumer paths after resize:
        // 1) Authoring consumer reads the resized cap (3) and runs nodeWrite at concurrency 3.
        const signalCount = parseSignalFile(signalsPath).length;
        const peak2 = await runAuthorWrite(t1, 't2');
        if (peak2 !== 3) return simWorldFailure('author-t2-peak', `expected resized author concurrency 3, got ${peak2}`);
        const authorSignals = parseSignalFile(signalsPath).slice(signalCount) as Array<{ stage?: string; cap?: number; done?: number; waitMinutes?: number[] }>;
        const authorSignal = authorSignals.find(s => s.stage === 'author' && s.cap === 3 && (s.done ?? 0) > 0 && s.waitMinutes?.length === 12);
        if (!authorSignal) {
          return simWorldFailure('author-t2-signal', `expected a new author completion signal at cap 3, got ${JSON.stringify(authorSignals)}`);
        }

        // 2) Gate consumer reads the pregate test allocator cap (6) alongside the 3 queued pregate-light jobs.
        const gateRoom = liveDispatchRoom(stateRoot, t1, deskStore);
        if (gateRoom.laneCap('pregate') !== 6) {
          return simWorldFailure('gate-lane-cap', `expected pregate laneCap 6, got ${String(gateRoom.laneCap('pregate'))}`);
        }

        // 3) Rail keeps its exclusive install lock and clearing open requests drains the rail queue to 0.
        const railDir = join(stateRoot, 'rail');
        const lock1 = acquireRailLock(railDir, 'sim:rail-1', new Date(t1));
        if (!lock1.ok) return simWorldFailure('rail-lock-1', `expected exclusive rail lock, got ${lock1.reason}`);
        const lock2 = acquireRailLock(railDir, 'sim:rail-2', new Date(t1));
        lock1.release();
        if (lock2.ok || lock2.reason !== 'rail-locked') {
          return simWorldFailure('rail-lock-2', `expected rail-locked contention, got ${JSON.stringify(lock2)}`);
        }
        for (const id of openedRailIds) {
          if (!closeRequest(railIo, { id, kind: 'rail', door: 'rail run', actor: 'RELEASE-ROCKET' }, { rc: 0, outcome: 'ok' }, new Date(t1 + 1000))) {
            return simWorldFailure('rail-close', `failed to close rail request ${id}`);
          }
        }
        const afterDrain = measureStageSlots({ stateRoot, now: t1 + 2000, recordQueues: true, review: null, landActiveTick: null });
        const railAfter = afterDrain.snapshot.stages.rail;
        const railDepth = 'queueDepth' in railAfter ? railAfter.queueDepth : null;
        if (railDepth !== 0 || !STAGES.includes('rail') || !STAGES.includes('gate') || !STAGES.includes('author')) {
          return simWorldFailure('rail-drain', `expected rail queueDepth 0 after closing requests, got ${JSON.stringify(railAfter)}`);
        }

        ctx.recorder.event('stage-slots.author-gate-rail', {
          peaks: [peak0, peak1, peak2],
          authorSignal,
          table,
          authorRow,
          gateRow,
          railRow,
          gateLaneCap: gateRoom.laneCap('pregate'),
          railDrainedDepth: railDepth,
        });
        ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0, calls: 3, costUsd: 0, timeMs: 3 });
        return { ok: true };
      } finally {
        for (const [k, v] of savedEnv) {
          if (v === undefined) delete process.env[k];
          else process.env[k] = v;
        }
        resetResourceFactsCache();
      }
    },
  },
];
