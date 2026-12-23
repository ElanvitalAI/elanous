import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stageMeterHome, stageMeterLogPath } from '../../../kit/stage-meter/paths.js';
import { decideSet } from '../../../kit/op-phase/index.js';
import { appendRow, liveCaps, livePhasePolicy, standingTargets } from '../../../kit/op-phase/live.js';
import { stageCapacityTick, stageFlowRead } from '../../../kit/stage-capacity/live.js';
import { selfBreachLogPath } from '../../../kit/elan-organ/self-breach-act.js';
import { runCoordinatorTickCli, type CoordinatorTickPorts } from '../../../loop-agent/tick-cli.js';
import { createBody as createTrainManagerBody } from '../../../loop-agent/bodies/train-manager.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { landOrderPinLever, liveOrderPinPorts } from '../../../kit/elan-organ/self-levers-train.js';
import { readRuntimePins } from '../../../kit/lane-pins/index.js';
import type { SimWorldScenario } from '../types.js';

const id = 'GOAL-TM-SILENT-AND-TARGET-50-PROOF';
const actor = 'TRAIN-MANAGER';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'TRAIN-MANAGER recalculates queue pressure when OP changes the target between ticks',
  async run(ctx) {
    const now = new Date('2026-12-18T07:27:00Z');
    const policy = livePhasePolicy();
    const standing = standingTargets();
    const change = decideSet({ phase: 'ACCEL', by: 'OP', why: id, land: 30, budgets: {},
      untilMs: Date.parse('2026-12-18T09:26:00Z') }, policy, standing, liveCaps(policy), new Date('2026-12-18T07:26:00Z'));
    if (!change.ok) throw new Error(change.error);
    // Replay 13/h. Ten waiting cars clear the queue threshold at 30/h but not at 50/h.
    for (const expired of [true, false]) for (const trainQueue of [10, 0]) {
      const stateRoot = join(ctx.universeRoot, expired ? 'expired' : 'fresh', String(trainQueue));
      const table = stageCapacityTick(stateRoot, Date.parse(expired ? '2026-12-18T06:17:00Z' : '2026-12-18T07:25:00Z'), standing.landsPerHour,
        { landsPerHour: expired ? 51 : 13, trainQueue: expired ? 0 : trainQueue, idleWithWork: null, pregateWaiting: null, pregateRoom: null });
      appendRow(stateRoot, change.row);
      if (expired) {
        // The table has not advanced since 15:17 KST. Only the meter saw the new queue.
        mkdirSync(stageMeterHome(stateRoot), { recursive: true });
        writeFileSync(stageMeterLogPath(stateRoot), JSON.stringify({ at: now.toISOString(),
          metrics: { lands_per_hour: 13, land_queue_depth: trainQueue, 'target:lands_per_hour': 50 } }) + '\n');
      }
      const stale = stageFlowRead(stateRoot, actor, 'train_throughput', new Date('2026-12-18T08:27:00Z'));
      if (stale !== null) return { ok: false, diff: 'Phase change revived an expired sample' };
      const pin = landOrderPinLever({
        ...liveOrderPinPorts(stateRoot),
        ledger: () => [{ event: 'refused', cls: 'merge-conflict', at: now.toISOString(), pr: 2, head: 'h2' }],
        prs: () => [1, 2].map(number => ({ number, head: 'h' + number, base: 'main', state: 'OPEN' as const,
          draft: false, title: id, files: [id] })),
      });
      const home = join(stateRoot, 'loop-agents', 'train-manager');
      const ports: Partial<CoordinatorTickPorts> = {
        stateRoot, now, selfBreachLevers: () => ({ 'land-order-pin': pin }),
        agentPorts: async card => ({ memory: fileAgentMemory(stateRoot, card.id, card.supervisor), llm: null,
          post: () => null, beat: () => {}, close: () => {} }),
        loadBody: async (_id, env) => createTrainManagerBody(env, { readLedger: () => [], listPrs: async () => [], policy: () => null, post: () => null }),
        nodeRunners: () => ({}), replacedTab: () => null, inboxPass: async () => null,
        talkStore: () => null, flushSpeakers: async () => {}, staleSec: () => undefined,
        mail: () => {}, print: () => {}, setExitCode: () => {},
      };
      const tick = async () => {
        await runCoordinatorTickCli({ id: 'train-manager' }, ports);
        const receipt = join(home, 'self-breach-last.json');
        return existsSync(receipt) ? JSON.parse(readFileSync(receipt, 'utf8')).result : null;
      };
      const first = await tick();
      const duplicate = await tick();
      if (!first || !duplicate) return { ok: false, diff: 'Missing train tick' };
      const flow = first.flow;
      const pins = readRuntimePins(stateRoot, now.getTime());
      const journal = readFileSync(selfBreachLogPath(stateRoot, actor), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      const receipts = journal.filter(row => row.result === (trainQueue ? 'pulled' : 'held'));
      if (receipts.length !== 1 || receipts[0].target !== 30 || receipts[0].kpi !== 'train_throughput')
        return { ok: false, diff: JSON.stringify(journal) };
      const evidence = { expired, trainQueue, before: table.landTarget, flow, pulls: first.pulled.length, pins };
      ctx.recorder.event('train.phase-change', evidence);
      if (table.landTarget !== 50 || flow?.kpi !== 'train_throughput' || flow.target !== 30 || duplicate.pulled.length ||
          (trainQueue ? flow.value !== 13 || first.pulled.length !== 1 || pins.length !== 1 || pins[0]?.prs.join() !== '2,1'
            : flow.value !== null || !flow.held || first.pulled.length || pins.length))
        return { ok: false, diff: JSON.stringify(evidence) };
    }
    return { ok: true };
  },
}];
