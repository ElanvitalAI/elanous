import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parseTrainSituations } from '../../../land-graph/train/adapt.js';
import { runLandTrain, type TrainPorts } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy, type Car, type LandTrainPolicy } from '../../../land-graph/train/plan.js';
import { parseQueue, serveQueue } from '../../../land-graph/train/queue.js';
import type { SimWorldScenario } from '../types.js';

const policyPath = new URL('../../../../graphs/policies/land-train.yaml', import.meta.url);
const situationsPath = new URL('../../../../graphs/land/train-situations.yaml', import.meta.url);

async function runQueue(root: string, policy: LandTrainPolicy, shared = false) {
  mkdirSync(root, { recursive: true });
  const situations = parseTrainSituations(readFileSync(situationsPath, 'utf8'));
  const cars: Car[] = [1, 2, 3, 4].map((pr) => ({
    pr, head: pr.toString().repeat(40),
    files: pr === 2 ? (shared ? ['src/x.ts', 'src/y.ts'] : ['src/y.ts']) : ['src/x.ts'],
    ...(shared && pr === 2 ? { stackParent: 1 } : {}),
    changedLines: 1, priorRefusals: 0, receipt: 'GREEN', reviewCleared: true,
  }));
  let lines = parseQueue(shared ? '1\n2|stack-parent:#1\n3\n4' : '1\n2\n3\n4');
  const ledger: Record<string, unknown>[] = [];
  const order: string[] = [];
  const running = new Set<string>();
  const first = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  let firstCheck = false;
  let picksWhileChecking = 0;
  let picksAfterFirst = 0;
  let picks = 0;
  let main = 10;

  const ports: TrainPorts = {
    async main() { return main.toString(16).padStart(40, 'a'); },
    async build(_main, train) { return { commit: 'b'.repeat(40), merged: [...train], conflicts: [] }; },
    async check(_commit, _main, train) {
      if (train.some(({ pr }) => pr === 2)) {
        firstCheck = true;
        await first.promise;
      }
      if (train.some(({ pr }) => pr === 3)) await second.promise;
      return { verdict: 'green', detail: 'Fake check passed' };
    },
    async land() { main++; return { landed: true, detail: 'Fake land succeeded' }; },
    now: () => picks * 1000,
    ledger: (event) => ledger.push(event),
    situations: () => situations,
    history: () => [],
    freshness: {
      async inspect({ pr }) { return { base: 'a'.repeat(40), behind: pr === 1 ? 200 : 0, ageH: 0, conflict: false }; },
      async pretsc() { return { verdict: 'red', detail: 'TSC_ERR src/x.ts' }; },
      divert() {},
    },
  };
  await serveQueue({
    queue: {
      read: () => lines,
      take: (prs) => { lines = lines.filter(({ pr }) => !prs.includes(pr)); },
      requeue: (prs) => { lines.push(...prs); },
    },
    resolve: async (prs) => ({ cars: cars.filter(({ pr }) => prs.includes(pr)), skipped: [] }),
    ledger: ports.ledger,
    async runTrain(train, hooks) {
      const name = train.map(({ pr }) => pr).join(',');
      order.push(`start ${name}${running.size ? ` while ${[...running].join(' ')}` : ''}`);
      running.add(name);
      if (name === '3') first.resolve();
      try {
        return await runLandTrain(train, ports, policy, { root: join(root, name), ...hooks });
      } finally {
        running.delete(name);
        order.push(`end ${name}`);
      }
    },
    async wait() {
      await Bun.sleep(1);
      picks++;
      if (firstCheck && ++picksWhileChecking === 5) first.resolve();
      if (order.includes('end 1,2') && ++picksAfterFirst === 5) second.resolve();
      if (picks >= 3000) {
        first.resolve();
        second.resolve();
      }
    },
    stop: () => picks >= 3000 || lines.every(({ pr }) => pr === 1),
  }, policy);
  return {
    order,
    bypasses: ledger.filter((event) => event.event === 'train.stale-divert').map(({ pr, why }) => ({ pr, why })),
    departures: ledger.filter((event) => event.event === 'train.car-left'),
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TRAIN-CAR-LEFT-FREES-FILES',
  title: 'A departed train car releases files while its run continues',
  async run(ctx) {
    const yaml = readFileSync(policyPath, 'utf8');
    const enabled = parseLandTrainPolicy(yaml);
    const disabled = parseLandTrainPolicy(yaml.replace('release_left_cars: true', 'release_left_cars: false'));
    const overlapping = ['start 1,2', 'start 3 while 1,2', 'end 1,2', 'end 3', 'start 4', 'end 4'];
    const serialized = ['start 1,2', 'end 1,2', 'start 3', 'end 3', 'start 4', 'end 4'];
    for (const [variant, policy, shared, order, departures] of [
      ['enabled', enabled, false, overlapping, [
        { event: 'train.car-left', pr: 1, outcome: 'diverted', reason: 'diverted', freed: 1, aboard: [2] },
        { event: 'train.car-left', pr: 2, outcome: 'landed', reason: 'landed', freed: 1, aboard: [] },
        { event: 'train.car-left', pr: 3, outcome: 'landed', reason: 'landed', freed: 1, aboard: [] },
        { event: 'train.car-left', pr: 4, outcome: 'landed', reason: 'landed', freed: 1, aboard: [] },
      ]],
      ['disabled', disabled, false, serialized, []],
      ['shared', enabled, true, serialized, [
        { event: 'train.car-left', pr: 2, outcome: 'landed', reason: 'landed', freed: 2, aboard: [] },
        { event: 'train.car-left', pr: 3, outcome: 'landed', reason: 'landed', freed: 1, aboard: [] },
        { event: 'train.car-left', pr: 4, outcome: 'landed', reason: 'landed', freed: 1, aboard: [] },
      ]],
    ] as const) {
      const actual = await runQueue(join(ctx.universeRoot, variant), policy, shared);
      const expected = { order, bypasses: [{ pr: 1, why: 'pretsc-red' }], departures };
      ctx.recorder.event('train.file-release', { variant, ...actual });
      if (!isDeepStrictEqual(actual, expected)) {
        return { ok: false, diff: `${variant}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}` };
      }
    }
    return { ok: true };
  },
}];
