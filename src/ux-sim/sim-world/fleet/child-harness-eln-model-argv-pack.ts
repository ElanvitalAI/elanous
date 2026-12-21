// Done-when: the child receives the batch receipt for all three routes and provider refusal stays incomplete.
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { observeChildModelInput } from '../../../harness/model-input-observation.js';
import { fleetBrainRequest } from '../../../kit/brain-supply/fleet.js';
import { brainReceiptFor, loadSupplyContract } from '../../../kit/brain-supply/index.js';
import { seedBrainEnv } from '../../../kit/brain-supply/live.js';
import { HQ_RELAY_REF_PREFIX } from '../../../llm/brain-relay/policy.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { runFleetBatch, withBrainReceipt } from '../../../worker/fleet-batch.js';
import { createChildHarnessFleetDriver } from '../../../worker/fleet-child-harness.js';
import { createWorkerFleet } from '../../../worker/fleet.js';
import { host, POLICY } from '../../../worker/fixtures/fleet-batch-policy.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { type loadModelArgvSeeds, runModelArgvSeeds } from './child-harness-eln-model-argv.js';

type Launch = { route: string; brain?: string; backend?: string; expected: string };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHILD-HARNESS-ELN-MODEL-ARGV-PACK',
  title: 'Fleet pack supplies happy and edge seeds',
  async run(ctx) {
    const file = new URL('../../worlds/packs/fleet/child-harness-eln-model-argv.yaml', import.meta.url);
    const { seeds, batchLaunches, modelArgvCases: cases } = Bun.YAML.parse(readFileSync(file, 'utf8')) as {
      seeds: number[]; batchLaunches: Launch[]; modelArgvCases: ReturnType<typeof loadModelArgvSeeds>;
    };
    ctx.recorder.event('fleet.model-argv-pack', { seeds, cases, batchLaunches });
    const [first, second, edge] = cases;
    if (new Set(seeds.filter(Number.isSafeInteger)).size < 3 || !first || !second
      || first.expectedEnv === second.expectedEnv || edge?.expectedStatus !== 400
      || !edge.id.startsWith('provider-rejection') || !edge.expectedRefusal
      || batchLaunches.map(row => row.route).join() !== 'unnamed,named,relay'
      || batchLaunches[0]?.brain || batchLaunches[0]?.backend
      || batchLaunches[1]?.brain !== second.id || batchLaunches[1]?.backend
      || batchLaunches[2]?.brain || !batchLaunches[2]?.backend) {
      return simWorldFailure('Missing fleet model, relay or provider rejection seed');
    }
    const contract = loadSupplyContract();
    const repo = join(ctx.universeRoot, 'batch');
    mkdirSync(repo, { recursive: true });
    const store = new WorkerRegistryStore(join(repo, 'registry.sqlite'));
    try {
      for (const launch of batchLaunches) {
        const goal = { id: launch.route, goal: first.goal, brain: launch.brain };
        const request = fleetBrainRequest(goal, undefined, contract, () => ({ [first.id]: 1 }));
        const pin = launch.backend ? {
          backend: launch.backend, why: launch.route,
          env: { ELANOUS_LLM_MODEL: HQ_RELAY_REF_PREFIX + launch.backend },
        } : null;
        const result = await brainReceiptFor({ ...request, who: 'simulation', what: goal.id, how_many: 1 }, contract, {
          resolve(name) {
            const entry = cases.find(row => row.id === name);
            return entry ? { name, model: entry.model, billing: 'subscription' } : null;
          },
          now: () => 0, seed: seedBrainEnv, ping: async () => ({ ok: true, toolCalls: 1 }),
        }, pin);
        if (!result.ok) return simWorldFailure(result.refused);
        const selected = result.receipt.brain.model;
        const expected = cases.find(row => row.id === launch.expected)?.expectedEnv ?? launch.expected;
        const starts: ReturnType<typeof observeChildModelInput>[] = [];
        const driver = createChildHarnessFleetDriver({
          git(_cwd, args) {
            if (args[0] === 'worktree' && args[1] === 'add') mkdirSync(args[4]!, { recursive: true });
            return args[0] === 'rev-parse' ? 'base0\n' : '';
          },
          start(argv, _cwd, env) {
            starts.push(observeChildModelInput(argv, env));
            const child = Object.assign(new EventEmitter(), {
              stdout: new EventEmitter(), stderr: new EventEmitter(), kill: () => true,
            });
            queueMicrotask(() => child.emit('close', 1));
            return child as unknown as ChildProcess;
          },
          rssBytes: () => null,
        });
        const batch = await runFleetBatch({
          goals: [withBrainReceipt(goal, result.receipt)], kind: 'child-harness',
          host: host(16), policy: POLICY, fleet: createWorkerFleet({ store, drivers: [driver] }),
          params: { repo, runtime: 'eln-model', model: edge.model, budget: JSON.stringify({ turns: 1 }) },
        });
        ctx.recorder.event('fleet.child-model', { route: goal.id, selected, starts });
        const [start] = starts;
        if (selected !== expected || starts.length !== 1 || start?.model !== selected
          || start.command.join(' ') !== 'agent --json' || start.rootFlags.length) {
          return simWorldFailure(`${goal.id}: expected ${expected}, selected ${selected}, observed ${JSON.stringify(starts)} (${batch.envelopes[0]?.summary})`);
        }
      }
    } finally { store.close(); }
    return runModelArgvSeeds(ctx, cases);
  },
}];
