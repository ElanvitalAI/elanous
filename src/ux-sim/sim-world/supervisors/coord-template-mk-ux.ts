// COORD-TEMPLATE-MK-UX: exercise the registered graph's live organ body (UX/MK-SUPER-ELAN-LIVE · No shadow mode — the old
// shadow-agreement half is gone with the shadow body) and scale dispatcher with synthetic inputs.
import { join, resolve } from 'node:path';
import { loadScaleState, type ScaleWorkItem } from '../../../kit/loop-scale-out/index.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { kpiReadings } from '../../../loop-agent/v3/listed.js';
import { scaleDispatchOnce, type ScaleDispatchDeps } from '../../../loop-agent/v3/scale-dispatch.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const SEATS = ['MK', 'UX'] as const;
const fail = (reason: string, observed: unknown): SimWorldScenarioOutcome => ({
  ok: false, reason, diff: JSON.stringify(observed),
});

function loadCoordinator(seat: string) {
  return lintAgentDir(join(REPO, 'graphs/loop-agents', `${seat.toLowerCase()}-super-agent`), {
    triggersDir: join(REPO, 'graphs/triggers'),
  }).compiled;
}

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'COORD-TEMPLATE-MK-UX',
  title: 'MK and UX share the coordinator organ graph after the TC board prelude, lease only their cells, and read the organ KPI file',
  async run(ctx) {
    const tc = loadCoordinator('TC');
    if (!tc) return fail('tc-template-missing', 'TC');
    // CORE4-COUNCIL-WHOLE-BOARD (#47072): TC alone reads the whole board before the common organ graph.
    const commonBody = { ...tc.body, entry: 'organ',
      nodes: tc.body.nodes.filter(n => n.node_id !== tc.body.entry),
      edges: tc.body.edges.filter(e => e.from !== tc.body.entry) };
    const clock = new Date('2026-12-01T09:00:00Z');
    const registry = new WorkerRegistryStore(':memory:', () => clock);
    try {
      for (const seat of SEATS) {
        const agent = loadCoordinator(seat);
        if (!agent?.scale || agent.space !== seat || agent.address !== seat
          || agent.body.nodes.find(n => n.node_id === agent.body.entry)?.kind !== 'elan-organ.observe'
          || agent.wake.registeredAs !== agent.id || agent.voice.channel !== `loop:${agent.id}`
          || agent.levels.start !== 'live' || JSON.stringify(agent.body) !== JSON.stringify(commonBody)) {
          return fail('coordinator-contract-drift', seat);
        }
        const nowMs = clock.getTime();
        const estDurationMs = agent.scale.queueAgeTargetMin * 60_000;
        const owners = new Map<string, string>();
        const work: ScaleWorkItem[] = [undefined, 'TC', 'OP', ...SEATS, seat].map((owner, i) => {
          const cell = `CELL-${i}`;
          if (owner) owners.set(cell, owner);
          return {
            id: `work-${ctx.seed}-${i}`, kind: 'generic', cell, head: 'synthetic',
            enqueuedAtMs: nowMs, estDurationMs, estCostUsd: 0,
          };
        });
        const dispatch: ScaleDispatchDeps = {
          agent, registry, nowMs, incoming: () => work,
          cellOwner: cell => owners.get(cell) ?? null,
          hosts: () => work.map(item => ({ name: `worker-${item.id}`, freeSlots: 1, healthy: true })),
          budgetGate: { authorize: () => ({ ok: true }) },
          supplyLanes: () => null, kindCaps: () => ({}), postCard: () => {},
        };
        // Persist a pre-upgrade queue, then exercise both persisted and newly arriving items.
        scaleDispatchOnce({ ...dispatch, agent: { ...agent, policies: {} }, hosts: () => [] });
        owners.set(work[work.length - 1]!.cell, 'OP');
        const arrivals = work.map(item => {
          const cell = `NEW-${item.cell}`;
          const owner = owners.get(item.cell);
          if (owner) owners.set(cell, owner);
          return { ...item, id: `new-${item.id}`, cell, head: `new-${item.head}` };
        });
        scaleDispatchOnce({ ...dispatch, incoming: () => arrivals });
        const assigned = loadScaleState(registry, agent.id)?.active.map(row => row.lease.item) ?? [];
        const outOfScope = assigned.filter(item => owners.get(item.cell) !== seat);
        if (assigned.length !== 2 || outOfScope.length) return fail('assignment-scope-violation', { seat, assigned });

        const kpis = kpiReadings(agent, filename => filename === 'organ-observe.json' ? { kpi: { breaches: 0 } } : null);
        if (!kpis.some(kpi => kpi.name === 'organ_contract_breaches' && kpi.ok && kpi.value === 0)) return fail('organ-kpi-contract-failed', { seat, kpis });
        ctx.recorder.event('sup:coord-template-mk-ux', {
          seat, assigned: assigned.length, outOfScopeAssignments: outOfScope.length,
        });
      }
      return { ok: true };
    } finally {
      registry.close();
    }
  },
}];
