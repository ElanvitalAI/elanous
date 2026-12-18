import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createBody, liveDeps } from '../../../loop-agent/bodies/train-manager.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent } from '../../../loop-agent/runtime.js';
import { defaultConditionProbes } from '../../../loops/trigger-conditions.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, setTriggerStage, tickTriggers, type TriggerTickDeps } from '../../../loops/trigger-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-COMMAND-TRAIN-MANAGER-1',
  title: 'TRAIN-MANAGER wakes the landing fleet through its live graph',
  async run(ctx) {
    const stateRoot = ctx.universeRoot;
    const card = loadCard('train-manager');
    const pins = liveDeps(stateRoot, card);
    const body = createBody({ stateRoot, card }, {
      putPin: pins.putPin, runtimePins: pins.runtimePins, policy: () => null, post: () => null,
      listPrs: async () => [501, 502].map(number => ({
        number, head: 'h' + number, base: 'main', draft: false, state: 'OPEN', title: 'Change', author: 'sim', files: ['src/hot.ts'],
      })),
      readLedger: () => [{ at: '2026-12-18T08:59:00Z', pr: 501, head: 'h501', mode: 'live', event: 'refused', cls: 'merge-conflict' }],
    });
    let now = new Date('2026-12-18T09:00:00Z');
    const managerTick = () => tickAgent(card, body, {
      memory: fileAgentMemory(stateRoot, card.id, card.supervisor), beat() {}, speak() {}, post: () => null, llm: null,
    }, now);
    const runs: string[] = [];
    const deps: TriggerTickDeps = {
      now: () => now, vars: { stateRoot, seatState: join(stateRoot, 'seats') },
      probes: { ...defaultConditionProbes(), now: () => now },
      postCard: async () => 'sim', scheduleAction: async () => {},
      runGraph: async (decl, input, runId) => {
        runs.push([decl.owner, decl.graphId, input.stage, input.reason?.split(':')[0]].join('/'));
        const goal = join(stateRoot, 'land-graph', 'last-tick.json');
        mkdirSync(join(stateRoot, 'land-graph'), { recursive: true });
        writeFileSync(goal, '{}');
        utimesSync(goal, now, now);
        return { status: 'done', runId };
      },
    };
    // Only the landing trigger exists in this registry. No OP runner or command is available.
    const db = openTriggerRegistry(stateRoot);
    try {
      registerTrigger(db, readTriggerDecl('graphs/triggers/land-graph.yaml', resolve(import.meta.dir, '../../../..')), { now });
      setTriggerStage(db, 'land-graph', 'live', now);
      await tickTriggers(db, deps); // establish the initial state-changed key
      if (runs.length !== 1) return simWorldFailure(JSON.stringify(runs), 'Expected one initial fire');
      runs.splice(0);
      now = new Date('2026-12-18T09:03:00Z'); // past cooldown, before max wait
      const tick = await managerTick();
      const events = await tickTriggers(db, deps);
      ctx.recorder.event('landing-wake', { acted: tick.acted, runs: [...runs], events });
      if (tick.acted.join() !== 'apply-pin:lane:src/hot.ts' || runs.join() !== 'TRAIN-MANAGER/land-graph/live/condition')
        return simWorldFailure(JSON.stringify({ tick, runs, events }), 'Expected one live landing dispatch after the manager pin');
      now = new Date('2026-12-18T09:06:00Z');
      const repeat = await managerTick();
      await tickTriggers(db, deps);
      if (repeat.acted.length || runs.length !== 1) return simWorldFailure(JSON.stringify({ repeat, runs }), 'Unchanged order must stay quiet');
      return { ok: true };
    } finally { db.close(); }
  },
}];
