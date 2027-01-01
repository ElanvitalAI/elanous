import { join } from 'node:path';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentPorts } from '../../../loop-agent/runtime.js';
import { GRAPH_BODY_TICK, readGraphBody } from '../../../loop-agent/v3/graph-body.js';
import { createFleetAuditBody, type FleetAuditDeps } from '../../../loop-agent/v3/fleet-audit-kind.js';
import { readFleetReading, type FleetMember } from '../../../kit/fleet-audit/index.js';
import { readAcctPolicy } from '../../../kit/fleet-audit/accountability.js';
import { seedAgent } from './fleet-audit.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-AUDITOR-ORGAN-MACROPHAGE-INEFFECTIVE-KPI-2612292317-REST-U1',
  title: 'Unmeasured macrophage KPI does not trigger ineffective repair',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'macrophage-audit');
    const start = Date.parse('2026-12-24T00:00:00Z');
    const ids = ['macrophage', 'measured-stalled'];
    const members: FleetMember[] = ids.map(id => ({ id, l0: 'OP', trigger: null, cadenceMin: 15 }));
    for (const id of ids) seedAgent(root, { id, l0: 'OP', tickAgoMin: 0, kpiOk: false, breachAgoMin: 10 }, start);
    const requests: string[] = [];
    const deps: FleetAuditDeps = {
      members: () => members, reading: (m, now, window) => readFleetReading(root, m, now, window), acctPolicy: () => readAcctPolicy(),
      refire: () => ({ ok: true, line: 'queued' }), post: () => null, bus: () => 'posted', notify: () => true,
      effectReading: m => m.id === 'macrophage' ? null : { value: 10, direction: 'lower' },
      repairGoal: id => { requests.push(id); return 'opened'; },
    };
    const card = readGraphBody('supervisor-auditor-agent').card;
    const body = createFleetAuditBody({ stateRoot: root, card }, deps);
    const ports: AgentPorts = { memory: fileAgentMemory(root, card.id, card.supervisor), post: () => null, beat: () => {} };
    for (let round = 0; round <= 3; round++) {
      const now = new Date(start + round * 15 * 60_000);
      await tickAgent(card, body, ports, now, { graph: GRAPH_BODY_TICK, ...(card.policies ? { policies: card.policies } : {}) });
    }
    ctx.recorder.event('audit.repair-requests', { requests });
    if (JSON.stringify(requests) !== JSON.stringify(['measured-stalled'])) return { ok: false, reason: 'unmeasured-kpi-triggered-repair', diff: JSON.stringify(requests) };
    return { ok: true };
  },
}];
