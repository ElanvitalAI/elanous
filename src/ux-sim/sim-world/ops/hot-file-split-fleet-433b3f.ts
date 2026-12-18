import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { createWorkerFleet, fillRuntimeArgv, loadWorkerFleetPolicy, type FleetDriver } from '../../../worker/fleet.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-FLEET-433B3F',
  title: 'Fleet loads driver policy and validates runtime arguments across module boundaries',
  async run(ctx) {
    const source = (name: string) => readFileSync(join(import.meta.dir, '../../../worker', name), 'utf8');
    const lines = source('fleet.ts').split('\n').length - 1;
    ctx.recorder.event('simkit.metric', { name: 'fleet.lines', value: lines });
    if (lines >= 704 || !source('fleet-policy.ts').includes('function parseWorkerFleetPolicy(')
      || !source('fleet-runtime.ts').includes('function spawnModel(')) {
      return simWorldFailure('Expected a smaller fleet with separate policy and runtime implementations');
    }

    const path = join(ctx.universeRoot, 'fleet.yaml');
    writeFileSync(path, `ladder: [ta]
drivers:
  ta:
    contract_kind: pane-agent
    operations: [spawn, stop]
    collect_tail_lines: 5
    default_runtime: fake
    runtimes: { fake: [run, "{model}", "{goal}"] }
    cost: { rss_mb: 32, minutes: null, source: fixture }
refusals:
  unsupported: unsupported
  auto-without-selector: missing selector
  unknown-driver: unknown driver
  unknown-worker: unknown worker
  terminal: terminal
  no-candidate: no candidate
  bad-model: 'Rejected {model}'
observe: { max_events: 10 }
brief: { verify_how: check }
`);
    const calls: string[][] = [];
    const driver: FleetDriver = {
      id: 'ta',
      async spawn(input, policy) {
        calls.push(fillRuntimeArgv(policy.runtimes.fake!, { model: String(input.params?.model), goal: input.goal }));
        return { ref: 'sim', registryId: 'ta:sim', adopt: false };
      },
      async collect() { return {}; },
      async stop() { return 'stopped'; },
    };
    const store = new WorkerRegistryStore(join(ctx.universeRoot, 'registry.sqlite'));
    try {
      const fleet = createWorkerFleet({ store, policy: loadWorkerFleetPolicy(path), drivers: [driver],
        select: () => ({ candidates: ['ta'], reason: 'fixture' }) });
      const spawn = (model: string) => fleet.spawn({ target: 'auto', owner: 'sim', goal: 'check fleet', params: { model } });
      const bad = await spawn('bad model');
      const good = await spawn('provider/model');
      ctx.recorder.event('fleet.spawn', { bad, good, calls });
      if (bad.ok || bad.refused !== 'Rejected "bad model"' || !good.ok || good.driver !== 'ta'
        || good.selection?.reason !== 'fixture · ladder pick ta of [ta] (rss 32MB)'
        || store.getWorker('ta:sim')?.actualState !== 'working'
        || JSON.stringify(calls) !== '[["run","provider/model","check fleet"]]') {
        return simWorldFailure('Expected one registered TA spawn and refusal before dispatch for an invalid model');
      }
      return { ok: true };
    } finally {
      store.close();
    }
  },
}];
