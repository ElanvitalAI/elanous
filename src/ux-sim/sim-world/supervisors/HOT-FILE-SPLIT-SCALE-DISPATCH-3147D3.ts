import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { guardianBudgetGate, judgeQueueItems, scaleDispatchOnce, type ScaleDispatchDeps } from '../../../loop-agent/v3/scale-dispatch.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import type { SimWorldScenario } from '../types.js';

const fixture = parse(readFileSync(new URL('../../worlds/packs/supervisors/HOT-FILE-SPLIT-SCALE-DISPATCH-3147D3.yaml', import.meta.url), 'utf8')).fixture as {
  agent: string;
  at: string;
  nextWake: string;
  cell: string;
  host: string;
  freeSlots: number;
  refusal: string;
  expected: { leased: number[]; queued: number; cardReasons: string[] };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-SCALE-DISPATCH-3147D3',
  title: 'A sustained budget refusal preserves queued judgment work and emits one card',
  async run(ctx) {
    const graphs = resolve(import.meta.dir, '../../../../graphs');
    const { compiled: agent } = lintAgentDir(join(graphs, 'loop-agents', fixture.agent), {
      triggersDir: join(graphs, 'triggers'),
    });
    if (!agent?.scale) return { ok: false, diff: 'Judge scale policy did not compile' };

    const nowMs = Date.parse(fixture.at);
    const registry = new WorkerRegistryStore(join(ctx.universeRoot, 'worker-registry.sqlite'));
    try {
      const cardReasons: string[] = [];
      const items = judgeQueueItems({ queue: [{ cell: `${fixture.cell}-${ctx.seed}`, reason: 'sign', since: fixture.at }] },
        nowMs, agent.scale.leaseTtlMin * 60_000); // not-policy: minutes to milliseconds
      const deps: ScaleDispatchDeps = {
        agent, registry, nowMs,
        incoming: () => items,
        hosts: () => [{ name: fixture.host, freeSlots: fixture.freeSlots, healthy: true }],
        budgetGate: guardianBudgetGate(() => fixture.refusal),
        supplyLanes: () => null,
        kindCaps: () => ({}),
        postCard: card => cardReasons.push(card.reason),
      };
      const first = scaleDispatchOnce(deps);
      const second = scaleDispatchOnce({ ...deps, nowMs: Date.parse(fixture.nextWake) });
      const observed = { leased: [first.leased, second.leased], queued: second.status.queued, cardReasons };
      ctx.recorder.event('scale-budget-refusal', observed);
      const { leased, queued } = fixture.expected;
      if (observed.leased.length !== leased.length || observed.leased.some((value, i) => value !== leased[i])
        || observed.queued !== queued || JSON.stringify(cardReasons) !== JSON.stringify(fixture.expected.cardReasons)) {
        return { ok: false, diff: JSON.stringify({ expected: fixture.expected, observed }) };
      }
      return { ok: true };
    } finally {
      registry.close();
    }
  },
}];
