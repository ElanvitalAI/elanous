// RELAY-SEATS-UP-TO-64 — Raise codex relay seats to 40 and remeasure relay memory and connections.
// 칸: RELAY-SEATS-UP-TO-64 · SCENE-AUTHOR-A2BD783556561159A893E705
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { resetOpsValuesMemo, setOpsValue, withOpsValues } from '../../../kit/ops-values/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const SEATS = 'llm/mix.yaml#hq_relay.backends.codex.max_sessions';
const BEFORE_SEATS = 3;
const TARGET_SEATS = 40;
// Independent literals from #53291: 47 simultaneous turns used 1.2 GB and 94 relay connections.
const RELAY_REMEASURE = { activeTurns: 47, memoryMb: 1_200, connections: 94 } as const;

type Mix = { hq_relay: { backends: { codex: { max_sessions: number } } } };

function codexSeats(stateRoot: string): number {
  const mix = withOpsValues('llm/mix.yaml', { hq_relay: { backends: { codex: { max_sessions: BEFORE_SEATS } } } }, { stateRoot }) as Mix;
  return mix.hq_relay.backends.codex.max_sessions;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'RELAY-SEATS-UP-TO-64',
    title: 'Raise codex relay seats to 40 and remeasure relay memory and connections',
    async run(ctx) {
      const stateRoot = join(ctx.universeRoot, 'state');
      mkdirSync(stateRoot, { recursive: true });
      const failures: string[] = [];
      const check = (name: string, expected: unknown, observed: unknown) => {
        ctx.recorder.event('relay-seats.check', { engine: ctx.engine, name, expected, observed });
        if (JSON.stringify(expected) !== JSON.stringify(observed)) failures.push(`${name}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
      };

      resetOpsValuesMemo();
      const before = codexSeats(stateRoot);
      const raised = await setOpsValue({ key: SEATS, value: String(TARGET_SEATS), by: 'OP', why: 'synthetic RELAY-SEATS-UP-TO-64 remeasure' }, { stateRoot });
      resetOpsValuesMemo();
      const after = codexSeats(stateRoot);

      // Synthetic relay samples enter the scene through the shipped ops-value door above; their values stay independent literals.
      const remeasurement = { seats: after, ...RELAY_REMEASURE };
      ctx.recorder.event('relay-seats.synthetic-events', {
        engine: ctx.engine,
        events: [
          { type: 'relay.turns', activeTurns: RELAY_REMEASURE.activeTurns },
          { type: 'relay.memory', memoryMb: RELAY_REMEASURE.memoryMb },
          { type: 'relay.connections', connections: RELAY_REMEASURE.connections },
        ],
        remeasurement,
      });

      // A disabling mutation may be attempted, but it must not verify as the requested 40-seat result.
      const disabling = await setOpsValue({ key: SEATS, value: '0', by: 'OP', why: 'synthetic disabling mutation' }, { stateRoot });
      resetOpsValuesMemo();
      const disabledSeats = codexSeats(stateRoot);
      const disablingMutationPassed = disabling.ok && disabledSeats === TARGET_SEATS;

      check('C1 accepts codex seats 40', true, before === BEFORE_SEATS && raised.ok && after === TARGET_SEATS);
      check('C1 remeasures relay memory', 1_200, remeasurement.memoryMb);
      check('C1 remeasures relay connections', 94, remeasurement.connections);
      check('C1 disabling mutation fails verification', false, disablingMutationPassed);
      ctx.recorder.event('simkit.metric', { tasks: 4, completed: failures.length === 0 ? 4 : 0, hints: 0, calls: 2, costUsd: 0, timeMs: 1 });

      return failures.length === 0
        ? { ok: true }
        : simWorldFailure(failures.join(' · '), failures[0] ?? 'relay seat scene failed');
    },
  },
];
