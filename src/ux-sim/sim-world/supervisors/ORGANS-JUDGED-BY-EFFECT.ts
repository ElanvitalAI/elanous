// Real auditor body and journal, isolated goal-request door and KPI readings.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import { appendJournal } from '../../../loop-agent/journal.js';
import { tickAgent, type AgentPorts } from '../../../loop-agent/runtime.js';
import { GRAPH_BODY_TICK, readGraphBody } from '../../../loop-agent/v3/graph-body.js';
import { createFleetAuditBody, type FleetAuditDeps } from '../../../loop-agent/v3/fleet-audit-kind.js';
import { readFleetReading, type FleetMember } from '../../../kit/fleet-audit/index.js';
import { seedAgent } from './fleet-audit.js';
import { readAcctPolicy } from '../../../kit/fleet-audit/accountability.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'ORGANS-JUDGED-BY-EFFECT', title: 'A breach is repaired for its cause when actions do not improve its KPI',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'effect');
    const start = Date.parse('2026-12-24T00:00:00Z');
    const ids = ['stalled', 'improving', 'already-open'];
    const members: FleetMember[] = ids.map(id => ({ id, l0: 'OP', trigger: null, cadenceMin: 15 }));
    for (const id of ids) seedAgent(root, { id, l0: 'OP', tickAgoMin: 0, kpiOk: false, breachAgoMin: 10 }, start);
    const requests: string[] = [];
    const calls: string[] = [];
    const open = new Set(['already-open']);
    let round = 0;
    const deps: FleetAuditDeps = {
      members: () => members, reading: (m, now, window) => readFleetReading(root, m, now, window), acctPolicy: () => readAcctPolicy(),
      refire: () => ({ ok: true, line: 'queued' }), post: () => null, bus: () => 'posted', notify: () => true,
      effectReading: m => ({ value: m.id === 'improving' ? 10 - round : 10, direction: 'lower' }),
      repairGoal: (id) => { calls.push(id); if (open.has(id)) return 'already-open'; open.add(id); requests.push(id); return 'opened'; },
    };
    const card = readGraphBody('supervisor-auditor-agent').card;
    const body = createFleetAuditBody({ stateRoot: root, card }, deps);
    const ports: AgentPorts = { memory: fileAgentMemory(root, card.id, card.supervisor), post: () => null, beat: () => {} };
    for (round = 0; round <= 3; round++) {
      const now = new Date(start + round * 15 * 60_000);
      if (round) for (const id of ids) appendJournal(agentHome(root, id), [{ v: 1, at: new Date(+now - 1000).toISOString(), agent: id, status: 'acted', action: 'retry', target: `item-${round}`, what: `retry ${round}`, why: 'breach', before: null, after: null, evidence: [], undo: null, source: 'tick', by: id }]);
      await tickAgent(card, body, ports, now, { graph: GRAPH_BODY_TICK, ...(card.policies ? { policies: card.policies } : {}) });
    }
    let audit: any;
    try { audit = JSON.parse(readFileSync(join(agentHome(root, card.id), 'audit', 'latest.json'), 'utf8')); }
    catch (e) { return { ok: false, reason: 'audit JSON missing', diff: String(e) }; }
    const stalled = audit.organs?.find((x: any) => x.id === 'stalled');
    ctx.recorder.event('audit.effect', { requests, stalled, improving: audit.organs?.find((x: any) => x.id === 'improving') });
    if (JSON.stringify(requests) !== JSON.stringify(['stalled']) || !calls.includes('already-open') || calls.includes('improving')) return { ok: false, reason: 'expected one stalled repair, no call for improvement and an open-goal check', diff: JSON.stringify({ requests, calls }) };
    if (stalled?.consecutiveBreaches !== 4 || stalled?.rounds?.length !== 3 || stalled.rounds.some((r: any) => r.actions?.[0]?.action !== 'retry' || r.before !== 10 || r.after !== 10 || r.change !== 0))
      return { ok: false, reason: 'audit lacks consecutive breaches, actions, and before/after KPI', diff: JSON.stringify(stalled) };
    return { ok: true };
  },
}];
