// Partial evidence: replay the supplied audit readings and count verification as readback, not another action.
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { effectRatio, readAcctPolicy } from '../../../kit/fleet-audit/accountability.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import { appendJournal, readJournal, type JournalRow } from '../../../loop-agent/journal.js';
import { tickAgent, type AgentPorts } from '../../../loop-agent/runtime.js';
import { GRAPH_BODY_TICK, readGraphBody } from '../../../loop-agent/v3/graph-body.js';
import { createFleetAuditBody, type FleetAuditDeps } from '../../../loop-agent/v3/fleet-audit-kind.js';
import { readFleetReading } from '../../../kit/fleet-audit/index.js';
import { seedAgent } from './fleet-audit.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-AUDITOR-ORGAN-FLEET-LEAD-INEFFECTIVE-KPI-2612292324',
  title: 'Replay fleet lead readings and do not count readback as another action',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'audit');
    const id = 'fleet-lead', target = '61a3249ab702429988d8b74dce8bfe5167ad295a';
    const times = ['2026-12-29T22:45:00.000Z', '2026-12-29T22:52:26.506Z', '2026-12-29T23:17:24.237Z', '2026-12-29T23:24:39.492Z'];
    const values = [102, 102, 93, 93];
    const member = { id, l0: 'OP', trigger: null, cadenceMin: 15 };
    seedAgent(root, { id, l0: 'OP', tickAgoMin: 0, kpiOk: false, breachAgoMin: 10 }, Date.parse(times[0]!));
    let round = 0;
    const deps: FleetAuditDeps = {
      members: () => [member], reading: (m, now, window) => readFleetReading(root, m, now, window), acctPolicy: () => readAcctPolicy(),
      refire: () => ({ ok: true, line: 'queued' }), post: () => null, bus: () => 'posted', notify: () => true,
      effectReading: () => ({ value: values[round]!, direction: 'lower' }), repairGoal: () => 'opened',
    };
    const card = readGraphBody('supervisor-auditor-agent').card;
    const body = createFleetAuditBody({ stateRoot: root, card }, deps);
    const ports: AgentPorts = { memory: fileAgentMemory(root, card.id, card.supervisor), post: () => null, beat: () => {} };
    const home = agentHome(root, id);
    const row = (at: string, action: string, t: string, what: string, verification?: 'met'): JournalRow => ({
      v: 1, at, agent: id, status: 'acted', action, target: t, what, why: 'audit', before: null, after: null,
      evidence: [], undo: null, source: 'tick', by: 'FLEET-LEAD', ...(verification ? { verification } : {}),
    });
    for (round = 0; round < times.length; round++) {
      if (round === 2) appendJournal(home, [
        row('2026-12-29T23:17:00.000Z', 'fleet-bulk-open', target, `fleet-bulk-open on ${target}`),
        row('2026-12-29T23:17:01.000Z', 'fleet-bulk-open', target, `verified met: fleet-bulk-open:${target}`, 'met'),
      ]);
      await tickAgent(card, body, ports, new Date(times[round]!), { graph: GRAPH_BODY_TICK, ...(card.policies ? { policies: card.policies } : {}) });
    }
    const audit = JSON.parse(readFileSync(join(agentHome(root, card.id), 'audit', 'latest.json'), 'utf8'));
    const organ = audit.organs.find((x: { id: string }) => x.id === id);
    assert.deepEqual(organ.rounds.map((r: { before: number; after: number; change: number }) => [r.before, r.after, r.change]), [[102, 102, 0], [102, 93, -9], [93, 93, 0]]);
    assert.deepEqual(organ.rounds.map((r: { actions: unknown[] }) => r.actions.length), [0, 2, 0]);
    // Two genuine executions and their two readbacks plus one unrelated execution: three actions, not five.
    appendJournal(home, [
      row('2026-12-29T23:25:00.000Z', 'fleet-bulk-open', target, 'second execution'),
      row('2026-12-29T23:25:01.000Z', 'fleet-bulk-open', target, 'second verification', 'met'),
      row('2026-12-29T23:25:02.000Z', 'retry', 'other-job', 'unrelated execution'),
    ]);
    const rows = readJournal(home, Date.parse(times[0]!), Date.parse('2026-12-29T23:26:00.000Z'));
    const policy = readAcctPolicy().policy;
    assert(policy);
    const ratio = effectRatio(rows, policy);
    ctx.recorder.event('replay', { rounds: organ.rounds, ratio });
    assert.equal(ratio, 1, 'readback must not make a repeated-action failure');
    return { ok: true };
  },
}];
