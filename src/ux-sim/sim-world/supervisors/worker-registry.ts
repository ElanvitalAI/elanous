import { join } from 'node:path';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import type { AgentBody, AgentPorts } from '../../../loop-agent/runtime.js';
import { graphBodyTick, readGraphBody } from '../../../loop-agent/v3/graph-body.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { buildWorkerCensus, loadCensusPolicy } from '../../../worker/census.js';
import { loadWorkerProfilePolicy } from '../../../worker/profile.js';
import { createWorkerFleet } from '../../../worker/fleet.js';
import { createHandFleetDriver } from '../../../worker/fleet-hand.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const cases = [
  { id: 'SUP-WORKER-STALL-RESTART', agent: 'run-doctor', expected: 'restart:HAND-1' },
  { id: 'SUP-WORKER-ORPHAN-STOP', agent: 'macrophage', expected: 'stop:orphan' },
  { id: 'SUP-WORKER-APPROVAL-CARD', agent: 'admin', expected: 'card:approval' },
] as const;

async function run(ctx: SimWorldScenarioContext, item: typeof cases[number]): Promise<SimWorldScenarioOutcome> {
  const now = Date.parse('2026-12-04T00:00:00Z') + ctx.seed * 1000;
  let clock = now - 4 * 24 * 60 * 60_000;
  const store = new WorkerRegistryStore(':memory:', () => new Date(clock));
  try {
    store.registerWorker({ id: 'approval', kind: 'pane-agent' });
    store.setActualState('approval', 'needs-approval');
    clock = now - 20 * 60_000;
    store.registerWorker({ id: 'worker-pane-1', kind: 'pane-agent', owner: 'HAND-1' });
    store.setActualState('worker-pane-1', 'stalled');
    clock = now;
    store.registerWorker({ id: 'parent', kind: 'pane-agent' });
    store.registerWorker({ id: 'worker-orphan', paneId: 'orphan', kind: 'pane-agent', parent: 'parent' });
    store.setActualState('parent', 'failed');
    const census = () => buildWorkerCensus({ hands: [{ seat: 'HAND-1', home: 'OP', state: 'working', stalled: true, since: now - 20 * 60_000, address: 'w1/t1/p1' }], discovery: null,
      registry: store.listWorkers().map(row => ({ ...row, stateSince: store.stateSince(row.id, row.actualState) })),
      policy: loadWorkerProfilePolicy(), census: loadCensusPolicy(), now });
    const calls: string[] = [];
    const fleet = createWorkerFleet({ store, drivers: [createHandFleetDriver(async request => {
      if (request.op !== 'close') return { exitCode: 1, message: `unexpected ${request.op}` };
      calls.push(`stop:${request.pane}`);
      return { exitCode: 0, message: 'closed' };
    })] });
    const deps = { census: async () => census(), doors: {
      restart: async (id: string) => { calls.push(`restart:${id}`); },
      stop: async (id: string) => {
        const profile = census().profiles.find(p => p.id === id);
        const result = await fleet.stop(profile?.registryId ?? id, 'orphaned worker');
        if (!result.ok) throw new Error(result.refused);
      },
      card: async (id: string) => { calls.push(`card:${id}`); },
    } };
    const card = item.agent === 'macrophage' ? readGraphBody('macrophage-agent').card : loadCard(item.agent);
    const root = join(ctx.universeRoot, `${item.id}-${ctx.seed}-${ctx.engine}`);
    const ports: AgentPorts = { memory: fileAgentMemory(root, card.id, card.supervisor), post: () => null, beat: () => {} };
    const body: AgentBody = { observe: () => ({ kpi: 0, subjects: [], facts: [] }), plan: () => [], actions: {} };
    if (item.agent === 'macrophage') await graphBodyTick('macrophage-agent', { stateRoot: root, now: new Date(now), body, ports, workerWatch: deps });
    else await supervisorTick(card, body, ports, new Date(now), undefined, undefined, undefined, deps);
    ctx.recorder.event('worker-registry:actions', { agent: item.agent, calls });
    return calls.length === 1 && calls[0] === item.expected
      ? { ok: true } : { ok: false, reason: 'worker-action-mismatch', diff: `expected ${item.expected}, got ${JSON.stringify(calls)}` };
  } finally { store.close(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = cases.map(item => ({ id: item.id, title: item.expected, run: ctx => run(ctx, item) }));
