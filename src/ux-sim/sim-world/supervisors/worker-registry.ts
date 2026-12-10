import { join } from 'node:path';
import { runSeatControl } from '../../../cli/seat-control-cli.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import type { AgentBody, AgentPorts } from '../../../loop-agent/runtime.js';
import { graphBodyTick, readGraphBody } from '../../../loop-agent/v3/graph-body.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import type { WorkerWatchDeps } from '../../../loop-agent/v3/worker-watch-kind.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { buildWorkerCensus, loadCensusPolicy } from '../../../worker/census.js';
import { loadWorkerProfilePolicy } from '../../../worker/profile.js';
import { createWorkerFleet } from '../../../worker/fleet.js';
import { createHandFleetDriver } from '../../../worker/fleet-hand.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const cases = [
  { id: 'SUP-WORKER-STALL-RESTART', agent: 'run-doctor', expected: 'seat-stop:migrate:hand-pty' },
  { id: 'SUP-WORKER-ORPHAN-STOP', agent: 'macrophage', expected: 'stop:orphan' },
  { id: 'SUP-WORKER-APPROVAL-CARD', agent: 'admin', expected: 'card:approval' },
] as const;

type WorkerCase = typeof cases[number];

async function run(ctx: SimWorldScenarioContext, selected: readonly WorkerCase[]): Promise<SimWorldScenarioOutcome> {
  const now = Date.parse('2026-12-04T00:00:00Z') + ctx.seed * 1000;
  let clock = now - 4 * 24 * 60 * 60_000;
  const store = new WorkerRegistryStore(':memory:', () => new Date(clock));
  try {
    store.registerWorker({ id: 'approval', kind: 'pane-agent' });
    store.setActualState('approval', 'needs-approval');
    clock += 1;
    store.registerWorker({ id: 'approval-early', kind: 'pane-agent' });
    store.setActualState('approval-early', 'needs-approval');
    clock = now - 20 * 60_000;
    store.registerWorker({ id: 'worker-pane-1', kind: 'pane-agent', owner: 'HAND-1' });
    store.setActualState('worker-pane-1', 'stalled');
    clock = now;
    store.registerWorker({ id: 'parent', kind: 'pane-agent' });
    store.registerWorker({ id: 'worker-orphan', paneId: 'orphan', kind: 'pane-agent', parent: 'parent' });
    store.setActualState('parent', 'failed');
    store.registerWorker({ id: 'unknown-parent-child', paneId: 'unknown-parent-pane', kind: 'pane-agent', parent: 'unseen-parent' });
    store.touchWorker('approval');
    ctx.recorder.event('worker-registry:inputs', {
      stalledWorker: 'worker-pane-1',
      failedParent: 'parent',
      approval: 'approval',
      approvalBeforeThreshold: 'approval-early',
      childWithUnknownParent: 'unknown-parent-child',
    });
    const census = () => buildWorkerCensus({ hands: [{ seat: 'HAND-1', home: 'OP', state: 'working', stalled: true, since: now - 20 * 60_000, address: 'w1/t1/p1' }], discovery: null,
      registry: store.listWorkers().map(row => ({ ...row, stateSince: store.stateSince(row.id, row.actualState) })),
      policy: loadWorkerProfilePolicy(), census: loadCensusPolicy(), now });
    const calls: string[] = [];
    const handPty = { id: 'hand-pty', kind: 'tui', seat: 'HAND-1', alive: true };
    const fleet = createWorkerFleet({ store, drivers: [createHandFleetDriver(async request => {
      if (request.op !== 'close') return { exitCode: 1, message: `unexpected ${request.op}` };
      calls.push(`stop:${request.pane}`);
      return { exitCode: 0, message: 'closed' };
    })] });
    const deps: WorkerWatchDeps = { census: async () => census(), doors: {
      async restart(id) {
        const profile = census().profiles.find(p => p.id === id);
        if (!profile?.seat || !profile.address) throw new Error(`${id}: missing restart address`);
        const result = await runSeatControl(profile.seat, 'migrate', {
          sender: () => 'OP',
          rows: () => [handPty],
          async send(ptyId, action, payload) {
            calls.push(`${action}:${payload.mode}:${ptyId}`);
            ctx.recorder.event('worker-registry:seat-control', { worker: id, seat: profile.seat, ptyId, action, mode: payload.mode });
            return { status: 'success' };
          },
        });
        if (result.status !== 'success') throw new Error(`${id}: ${result.status}`);
      },
      stop: async (id: string) => {
        const profile = census().profiles.find(p => p.id === id);
        const result = await fleet.stop(profile?.registryId ?? id, 'orphaned worker');
        if (!result.ok) throw new Error(result.refused);
      },
      card: async (id: string) => { calls.push(`card:${id}`); },
    } };
    for (const item of selected) {
      calls.length = 0;
      const card = item.agent === 'macrophage' ? readGraphBody('macrophage-agent').card : loadCard(item.agent);
      const root = join(ctx.universeRoot, `${ctx.scenarioId}-${item.agent}-${ctx.seed}-${ctx.engine}`);
      const ports: AgentPorts = { memory: fileAgentMemory(root, card.id, card.supervisor), post: () => null, beat: () => {} };
      const body: AgentBody = { observe: () => ({ kpi: 0, subjects: [], facts: [] }), plan: () => [], actions: {} };
      if (item.agent === 'macrophage') await graphBodyTick('macrophage-agent', { stateRoot: root, now: new Date(now), body, ports, workerWatch: deps });
      else await supervisorTick(card, body, ports, new Date(now), undefined, undefined, undefined, deps);
      ctx.recorder.event('worker-registry:actions', { agent: item.agent, calls: [...calls] });
      if (calls.length !== 1 || calls[0] !== item.expected) {
        return { ok: false, reason: 'worker-action-mismatch', diff: `${item.agent}: expected ${item.expected}, got ${JSON.stringify(calls)}` };
      }
    }
    return { ok: true };
  } finally { store.close(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  ...cases.map((item): SimWorldScenario => ({ id: item.id, title: item.expected, run: ctx => run(ctx, [item]) })),
  {
    id: 'SUPERVISE-VIA-WORKER-REGISTRY-1',
    title: 'Three shipped supervisors apply their worker policies to one registry',
    run: ctx => run(ctx, cases),
  },
];
