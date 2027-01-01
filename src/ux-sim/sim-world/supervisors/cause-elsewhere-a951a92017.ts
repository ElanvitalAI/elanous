// CAUSE-ELSEWHERE-A951A92017 — scoped ineffective-KPI recovery through the real fleet-audit body.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentPorts } from '../../../loop-agent/runtime.js';
import { GRAPH_BODY_TICK, readGraphBody } from '../../../loop-agent/v3/graph-body.js';
import { createFleetAuditBody, type FleetAuditDeps } from '../../../loop-agent/v3/fleet-audit-kind.js';
import { readFleetReading, type FleetMember } from '../../../kit/fleet-audit/index.js';
import { readAcctPolicy } from '../../../kit/fleet-audit/accountability.js';
import { seedAgent } from './fleet-audit.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const fail = (reason: string, observed: unknown) => simWorldFailure(reason, JSON.stringify(observed));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-A951A92017',
  title: 'Ineffective KPI recovery carries its measured target',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'cause-elsewhere');
    const start = Date.parse('2026-12-30T00:00:00.000Z');
    const members: FleetMember[] = [
      { id: 'scoped-organ', l0: 'OP', trigger: null, cadenceMin: 15 },
      { id: 'unscoped-organ', l0: 'OP', trigger: null, cadenceMin: 15 },
    ];
    for (const member of members) seedAgent(root, { id: member.id, l0: member.l0, tickAgoMin: 0, kpiOk: false, breachAgoMin: 10 }, start);

    const recoveries: { organ: string; target: number; evidenceTarget: unknown }[] = [];
    const goals: { organ: string; evidenceTarget: unknown }[] = [];
    let recoveryBeforeGoal = true;
    const deps: FleetAuditDeps = {
      members: () => members,
      reading: (member, now, windowMin) => readFleetReading(root, member, now, windowMin),
      acctPolicy: () => readAcctPolicy(),
      refire: () => ({ ok: true, line: 'queued' }),
      post: () => null,
      bus: () => 'posted',
      notify: () => true,
      effectReading: member => member.id === 'scoped-organ'
        ? { value: 10, direction: 'lower', target: 5 }
        : { value: 10, direction: 'lower' },
      scopedRecovery: (organ, target, evidence) => {
        recoveries.push({ organ, target, evidenceTarget: (JSON.parse(evidence) as { target: unknown }).target });
        return `recovery:${organ}`;
      },
      repairGoal: (organ, evidence) => {
        recoveryBeforeGoal = recoveryBeforeGoal && recoveries.some(row => row.organ === organ);
        goals.push({ organ, evidenceTarget: (JSON.parse(evidence) as { target: unknown }).target });
        return 'opened';
      },
    };
    const card = readGraphBody('supervisor-auditor-agent').card;
    const body = createFleetAuditBody({ stateRoot: root, card }, deps);
    const ports: AgentPorts = { memory: fileAgentMemory(root, card.id, card.supervisor), post: () => null, beat: () => {} };

    for (let round = 0; round < 4; round++) {
      await tickAgent(card, body, ports, new Date(start + round * 15 * 60_000), {
        graph: GRAPH_BODY_TICK,
        ...(card.policies ? { policies: card.policies } : {}),
      });
    }

    const audit = JSON.parse(readFileSync(join(agentHome(root, card.id), 'audit', 'latest.json'), 'utf8')) as {
      organs?: { id: string; rounds?: { target?: number | null }[] }[];
    };
    const scoped = audit.organs?.find(row => row.id === 'scoped-organ');
    const observed = { recoveries, goals, recoveryBeforeGoal, scopedRounds: scoped?.rounds };
    ctx.recorder.event('done-when', observed);
    if (JSON.stringify(recoveries) !== JSON.stringify([{ organ: 'scoped-organ', target: 5, evidenceTarget: 5 }]))
      return fail('ineffective KPI did not initiate exactly one target-scoped recovery', observed);
    if (JSON.stringify(goals) !== JSON.stringify([{ organ: 'scoped-organ', evidenceTarget: 5 }]) || !recoveryBeforeGoal)
      return fail('repair goal was not opened after the scoped recovery with the same target', observed);
    if (JSON.stringify(scoped?.rounds?.map(row => row.target)) !== JSON.stringify([5, 5, 5]))
      return fail('the measured target was not retained on every ineffective round', observed);
    return { ok: true };
  },
}];
