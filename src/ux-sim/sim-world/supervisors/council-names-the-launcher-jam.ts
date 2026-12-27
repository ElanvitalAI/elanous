// COUNCIL-NAMES-THE-LAUNCHER-JAM — The council names the launcher jam and asks FLEET-LEAD
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import { councilHome, liveIo, runCouncilNode } from '../../../kit/pipeline-council/node.js';
import { councilReadings, world } from './CORE4-COUNCIL-WHOLE-BOARD-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const step = (id: string, startedAt: string, endedAt?: string, output?: string) => ({
  nodeId: id,
  startedAt,
  ...(endedAt ? { endedAt } : {}),
  ...(output ? { output } : {}),
});

async function runCouncilCase(root: string, now: number) {
  const at = (m: number) => new Date(now - m * 60_000).toISOString();
  mkdirSync(join(root, 'stage-capacity'), { recursive: true });
  const hands = {
    id: 'hands', label: 'hands', owner: 'DSP', lever: 'dsp-reassign',
    red: true, below: true, value: 8, target: 22, queue: 2000, queueNeed: 5,
    queueAgeMin: 30, starved: false, why: '8 of 22', action: 'dsp-reassign',
  };
  writeFileSync(join(root, 'stage-capacity/latest.json'), JSON.stringify({
    at: at(0), verdict: { front: 'hands' }, organs: [], requests: [], rates: {}, aux: {}, stages: [hands],
  }));
  writeFileSync(join(root, 'readings.json'), JSON.stringify(councilReadings()));
  writeFileSync(join(root, 'board.json'), JSON.stringify([world(1), world(1)]));

  let cause = '';
  let orders = 0;
  const io = {
    ...liveIo,
    now: () => now,
    post: () => {},
    capacity: () => [],
    acts: (r: string, n: number, acting?: boolean) => ({
      ...liveIo.acts!(r, n, acting),
      said: () => [],
      setBack: async () => new Map<string, string>(),
      order: () => { orders++; },
      cell: (_s: unknown, _t: unknown, why?: string) => {
        cause = why ?? '';
        return { id: 'REPAIR-1', taken: false };
      },
      taken: () => false,
    }),
  };

  const result = await runGraph(resolve(import.meta.dir, '../../../../graphs/triggers/pipeline-council.yaml'), {
    input: { vars: { stateRoot: root, readingsFile: join(root, 'readings.json'), boardInputsFile: join(root, 'board.json') } },
    deps: {
      root,
      runBash: async (_cmd, opts) => {
        const context = JSON.parse(readFileSync(opts.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8'));
        return { exitCode: 0, stdout: JSON.stringify(await runCouncilNode(context, io)), stderr: '' };
      },
    },
    pinChildUniverse: true,
    quiet: true,
  });

  if (result.status !== 'done') return { ok: false as const, reason: `council graph ended ${result.status}` };
  const minute = JSON.parse(readFileSync(join(councilHome(root), 'minutes.jsonl'), 'utf8').trim()) as {
    acts: { stage: string; owner: string; kind: string; act: string; what?: string }[];
  };
  return { ok: true as const, minute, act: minute.acts[0], cause, orders };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'COUNCIL-NAMES-THE-LAUNCHER-JAM',
    title: 'The council names the launcher jam and asks FLEET-LEAD',
    async run({ universeRoot, seed, recorder }) {
      const now = Date.now();
      const at = (m: number) => new Date(now - m * 60_000).toISOString();
      const goals = seed % 5; // 0..4 launches in 30 min (baseline PR #52316)
      const left = 231 + ((seed * 17) % 81); // 231..311 waiting items

      // C1 + U1: slow busy launcher with queued work and an active step currently waiting
      const jamRoot = join(universeRoot, 'jam');
      const jamDir = join(jamRoot, 'graph-runs/fleet-conductor');
      mkdirSync(jamDir, { recursive: true });
      writeFileSync(join(jamDir, 'round-1.json'), JSON.stringify({
        status: 'done',
        startedAt: at(30),
        nodes: [
          step('read', at(30), at(18)),
          step('place', at(18), at(6), JSON.stringify({ goals, left })),
        ],
      }));
      writeFileSync(join(jamDir, 'round-2.json'), JSON.stringify({
        status: 'running',
        startedAt: at(4),
        nodes: [step('collect', at(4))],
      }));

      const jam = await runCouncilCase(jamRoot, now);
      if (!jam.ok) return simWorldFailure(jam.reason);
      recorder.event('council.launcher.jam', { seed, goals, left, act: jam.act, cause: jam.cause, orders: jam.orders });

      const expectedCause = `the launcher put out ${goals} goals in 30 min with ${left} waiting and was busy 28 of them: read 12 min, place 12 min, collect 4 min · now in collect`;
      if (
        jam.cause !== expectedCause ||
        jam.orders !== 0 ||
        jam.act?.owner !== 'FLEET-LEAD' ||
        jam.act?.kind !== 'cell' ||
        !JSON.stringify(jam.minute).includes('FLEET-LEAD') ||
        !JSON.stringify(jam.minute).includes(expectedCause)
      ) {
        return simWorldFailure(
          `jam case mismatch: owner=${jam.act?.owner} kind=${jam.act?.kind} orders=${jam.orders} cause=${jam.cause}`,
          'jam-not-named',
        );
      }

      // E1: unreadable launch records must not name FLEET-LEAD as the cause
      const unreadableRoot = join(universeRoot, 'unreadable');
      const unreadableDir = join(unreadableRoot, 'graph-runs/fleet-conductor');
      mkdirSync(unreadableDir, { recursive: true });
      writeFileSync(join(unreadableDir, 'round-1.json'), '{malformed-json');

      const unreadable = await runCouncilCase(unreadableRoot, now);
      if (!unreadable.ok) return simWorldFailure(unreadable.reason);
      recorder.event('council.launcher.unreadable', { seed, act: unreadable.act, cause: unreadable.cause, orders: unreadable.orders });

      if (
        unreadable.cause !== '' ||
        unreadable.orders !== 1 ||
        unreadable.act?.owner !== 'DSP' ||
        unreadable.act?.kind !== 'door' ||
        JSON.stringify(unreadable.minute.acts).includes('FLEET-LEAD')
      ) {
        return simWorldFailure(
          `unreadable case mismatch: owner=${unreadable.act?.owner} kind=${unreadable.act?.kind} orders=${unreadable.orders} cause=${unreadable.cause}`,
          'unreadable-named-cause',
        );
      }

      recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0, calls: 2, costUsd: 0, timeMs: 0 });
      return { ok: true };
    },
  },
];
