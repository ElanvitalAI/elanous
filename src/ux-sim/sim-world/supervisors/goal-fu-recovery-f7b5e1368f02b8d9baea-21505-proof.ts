// CAUSE: src/loop-agent/v3/fleet-audit-kind.ts — effectRepair only recorded an opened repair request; an already-open repair stayed unmarked and was re-raised on every ineffective tick.
// The scene drives the real supervisor-auditor body and tick runtime with only fleet files and the repair door faked.
import { strict as assert } from 'node:assert';
import { appendJournal, type JournalRow } from '../../../loop-agent/journal.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentPorts } from '../../../loop-agent/runtime.js';
import { GRAPH_BODY_TICK, readGraphBody } from '../../../loop-agent/v3/graph-body.js';
import { createFleetAuditBody, type FleetAuditDeps } from '../../../loop-agent/v3/fleet-audit-kind.js';
import { readFleetReading, type FleetMember } from '../../../kit/fleet-audit/index.js';
import { readAcctPolicy } from '../../../kit/fleet-audit/accountability.js';
import { seedAgent } from './fleet-audit.js';
import type { SimWorldScenario } from '../types.js';

const T0 = Date.parse('2026-12-31T02:44:50.684Z');
const minute = 60_000; // source: 내부 문서 `SIMKIT` §4 (scenario clock is deterministic)
const at = (offset: number) => new Date(T0 + offset * minute);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-F7B5E1368F02B8D9BAEA-21505-PROOF',
  title: 'The DSP auditor escalates a KPI that stays beyond its target',
  async run(ctx) {
    const stateRoot = ctx.universeRoot;
    const member: FleetMember = { id: 'dsp', l0: 'OP', trigger: null, cadenceMin: 15 };
    seedAgent(stateRoot, { id: 'dsp', l0: 'OP', tickAgoMin: 0, kpiOk: false, breachAgoMin: 1 }, T0);
    const journal = [5, 20, 35, 50, 65].map((offset, index): JournalRow => ({
      v: 1, at: at(offset).toISOString(), agent: 'dsp', status: 'acted', action: 'seat-goals',
      target: `GOAL-${index + 1}`, what: 'seat-goals: host-unfit', why: 'simulated DSP action',
      before: '58', after: '58', evidence: [], undo: 'observe-only', source: 'tick', by: 'DSP',
    }));
    appendJournal(agentHome(stateRoot, 'dsp'), journal);

    const readings = [58, 59, 58, 58, 58, 58, 58];
    let readingIndex = 0;
    let repairCalls = 0;
    const repairTargets: number[] = [];
    const card = readGraphBody('supervisor-auditor-agent').card;
    const deps: FleetAuditDeps = {
      members: () => [member],
      reading: (m, now, windowMin) => readFleetReading(stateRoot, m, now, windowMin),
      acctPolicy: () => readAcctPolicy(),
      effectReading: () => ({ value: readings[readingIndex++] ?? 58, direction: 'higher' as const, target: 5 }),
      scopedRecovery: (_organ, target) => `recorded target ${target}`,
      refire: () => ({ ok: true, line: 'queued' }),
      post: () => null,
      bus: () => 'posted',
      notify: () => true,
      repairGoal: (_organ, evidence, _now) => {
        repairCalls++;
        const parsed = JSON.parse(evidence) as { target: number; rounds: Array<{ before: number; after: number; change: number }> };
        repairTargets.push(parsed.target);
        return 'already-open';
      },
    };
    const body = createFleetAuditBody({ stateRoot, card }, deps);
    const ports: AgentPorts = { memory: fileAgentMemory(stateRoot, card.id, card.supervisor), post: () => null, beat: () => {} };
    for (const offset of [0, 15, 30, 45, 60, 75, 90]) {
      await tickAgent(card, body, ports, at(offset), { graph: GRAPH_BODY_TICK, ...(card.policies ? { policies: card.policies } : {}) });
    }

    // C1: the same ineffective KPI stays below its literal target, but its already-open repair is requested once.
    assert.equal(repairCalls, 1, 'an already-open repair is not raised again on the next audit tick');
    assert.deepEqual(repairTargets, [5], 'the repair carries the independent target literal from the recorded failure');
    assert.equal(readings[readings.length - 1], 58, 'the DSP KPI remains the recorded failing value');
    ctx.recorder.event('dsp-ineffective-kpi-recovery', { repairCalls, repairTargets, finalValue: 58, target: 5 });
    return { ok: true };
  },
}];
