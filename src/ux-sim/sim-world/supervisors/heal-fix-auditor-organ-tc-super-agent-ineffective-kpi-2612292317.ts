// Partial evidence: unmeasured readings do not manufacture repair; TC cell retries are bounded, but generic cell execution is refused.
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { scaleDispatchAndExecute } from '../../../loop-agent/v3/scale-dispatch.js';
import { loadScaleState, type ScaleWorkItem } from '../../../kit/loop-scale-out/index.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { readAcctPolicy } from '../../../kit/fleet-audit/accountability.js';
import { readFleetReading } from '../../../kit/fleet-audit/index.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentPorts } from '../../../loop-agent/runtime.js';
import { createFleetAuditBody, type FleetAuditDeps } from '../../../loop-agent/v3/fleet-audit-kind.js';
import { GRAPH_BODY_TICK, readGraphBody } from '../../../loop-agent/v3/graph-body.js';
import { seedAgent } from './fleet-audit.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-AUDITOR-ORGAN-TC-SUPER-AGENT-INEFFECTIVE-KPI-2612292317',
  title: 'Replay unmeasured TC auditor readings without inventing a repair',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'audit');
    const member = { id: 'tc-super-agent', l0: 'OP', trigger: null, cadenceMin: 15 };
    const times = ['2026-12-29T22:30:00.000Z', '2026-12-29T22:38:09.067Z', '2026-12-29T22:52:26.506Z', '2026-12-29T23:17:24.237Z'];
    seedAgent(root, { id: member.id, l0: member.l0, tickAgoMin: 0, kpiOk: false, breachAgoMin: 10 }, Date.parse(times[0]!));
    const requests: string[] = [];
    const deps: FleetAuditDeps = {
      members: () => [member], reading: (m, now, window) => readFleetReading(root, m, now, window), acctPolicy: () => readAcctPolicy(),
      refire: () => ({ ok: true, line: 'queued' }), post: () => null, bus: () => 'posted', notify: () => true,
      effectReading: () => null, repairGoal: id => { requests.push(id); return 'opened'; },
    };
    const card = readGraphBody('supervisor-auditor-agent').card;
    const body = createFleetAuditBody({ stateRoot: root, card }, deps);
    const ports: AgentPorts = { memory: fileAgentMemory(root, card.id, card.supervisor), post: () => null, beat: () => {} };
    for (const time of times) await tickAgent(card, body, ports, new Date(time), { graph: GRAPH_BODY_TICK, ...(card.policies ? { policies: card.policies } : {}) });
    const audit = JSON.parse(readFileSync(join(agentHome(root, card.id), 'audit', 'latest.json'), 'utf8'));
    const organ = audit.organs.find((row: { id: string }) => row.id === member.id);
    assert.deepEqual(organ.rounds, [
      { at: '2026-12-29T22:38:09.067Z', actions: [], before: null, after: null, change: null },
      { at: '2026-12-29T22:52:26.506Z', actions: [], before: null, after: null, change: null },
      { at: '2026-12-29T23:17:24.237Z', actions: [], before: null, after: null, change: null },
    ]);
    assert.deepEqual(requests, []);
    ctx.recorder.event('tc-audit-replay', { rounds: organ.rounds, requests });

    // TC supplies generic cell@version jobs; the real capsule door currently refuses them.
    // Verify that one refused cell does not prevent a different cell from being attempted.
    const repo = resolve(import.meta.dir, '../../../..');
    const agent = lintAgentDir(join(repo, 'graphs/loop-agents/tc-super-agent'), { triggersDir: join(repo, 'graphs/triggers') }).compiled;
    assert(agent?.scale);
    const registry = new WorkerRegistryStore(join(root, 'workers.sqlite'));
    const start = Date.parse('2026-12-29T23:17:24.237Z');
    const failed: ScaleWorkItem = { id: 'FAIL@v1', cell: 'FAIL', head: 'v1', kind: 'generic', enqueuedAtMs: start - 900_000, estDurationMs: 60_000, estCostUsd: 0 };
    const other: ScaleWorkItem = { id: 'OTHER@v1', cell: 'OTHER', head: 'v1', kind: 'generic', enqueuedAtMs: start - 900_000, estDurationMs: 60_000, estCostUsd: 0 };
    try {
      const run = (nowMs: number, items: ScaleWorkItem[]) => scaleDispatchAndExecute({
        agent, registry, nowMs, now: () => nowMs, incoming: () => items,
        hosts: () => [{ name: 'host-a', freeSlots: 2, healthy: true }, { name: 'host-b', freeSlots: 2, healthy: true }],
        budgetGate: { authorize: () => ({ ok: true }) }, supplyLanes: () => null, kindCaps: () => ({}), postCard: () => {},
        runner: { run: async () => { throw new Error('generic work must not bypass its contracted goal refusal'); } },
        signSink: { signerId: 'sim', sign: async () => ({ signed: true as const }) },
        ledgerPath: join(root, 'capsule-receipts.jsonl'),
      });
      const first = await run(start, [failed]);
      assert.equal(first.failed, 1);
      assert.deepEqual(first.executed.map(r => r.cell), ['FAIL']);
      const isolated = await run(start + 60_000, [failed, other]);
      assert.deepEqual(isolated.executed.map(r => r.cell), ['OTHER']);
      assert.equal(isolated.failed, 1);
      assert.equal(isolated.status.backingOff, 2);
      const second = await run(start + 600_000, [failed]);
      assert.equal(second.failed, 1);
      assert.deepEqual(second.executed.map(r => r.cell), ['FAIL']);
      const parked = loadScaleState(registry, agent.id)?.parked?.['FAIL@v1'];
      assert.equal(parked?.reason, 'generic cell dispatch requires a contracted fleet goal');
      assert.equal(parked?.untilMs, start + 600_000 + 240 * 60_000);
      const before = await run(start + 600_000 + 240 * 60_000 - 1, [failed]);
      assert(!before.executed.some(r => r.cell === 'FAIL'));
      const after = await run(start + 600_000 + 240 * 60_000, [failed]);
      assert(after.executed.some(r => r.cell === 'FAIL' && !r.committed));
      const receipts = readFileSync(join(root, 'capsule-receipts.jsonl'), 'utf8');
      assert(receipts.includes('generic cell dispatch requires a contracted fleet goal'));
      ctx.recorder.event('tc-dispatch-isolation', { parked, failedReceiptVisible: true });
    } finally { registry.close(); }
    return { ok: true };
  },
}];
