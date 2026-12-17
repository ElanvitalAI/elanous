import { loadChaosCatalog } from '../../../kit/chaos-drill/catalog.js';
import { runDrill } from '../../../kit/chaos-drill/executor.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent } from '../../../loop-agent/runtime.js';
import { simWorldScenarios as proofs } from '../chaos/goal-kpi-tree-no-null-measure-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'KPI-TREE-NO-NULL-MEASURE',
  title: 'Null KPI measures stay red and only proof-backed non-bulk receipts count',
  async run(ctx) {
    // Run the contract's ledger and schema assertions in this same isolated universe.
    const proof = proofs.find(s => s.id === 'GOAL-KPI-TREE-NO-NULL-MEASURE-PROOF')!;
    const result = await proof.run(ctx);
    if (!result.ok) return result;

    const now = new Date('2026-12-17T00:00:00Z');
    const reports: string[][] = [];
    const ticks = [];
    for (const { id, v2 } of [
      { id: 'legacy' },
      { id: 'current', v2: { memory: { writeHook: 'kit:elan-memory.after-outcome' } } },
    ]) {
      const tick = await tickAgent({
        id, address: id.toUpperCase(), supervisor: 'OP', name: id, role: 'monitor',
        temperament: 'calm', values: ['accuracy'], subject: 'queue', goal: 'Drain queue',
        kpi: { name: 'waiting', target: 0, dir: 'at_most', unit: 'items' },
        doneWhen: ['waiting <= 0'], rights: { actions: [], neverAuto: [], maxPerTick: 1, cooldownMin: 0 },
        wake: { events: ['tick'], maxWaitMin: 10 }, heartbeatEveryMin: 2,
        voice: { perHourMax: 0, role: 'coordinator' }, escalateAfterMin: 60,
        soulText: '', focus: '', startLevel: 'live',
      }, {
        observe: () => ({ kpi: 0, subjects: [], facts: ['Queue empty'] }),
        plan: () => [], actions: {},
      }, {
        memory: fileAgentMemory(ctx.universeRoot, id, 'OP'), post: () => 1, beat: () => {}, llm: null,
      }, now, { v2: {
        hasV2Block: !!v2, writeHook: v2?.memory.writeHook ?? null,
        onNonCompliant: r => reports.push([r.agentId, r.reason]),
      } });
      ticks.push([tick.id, tick.kpi, tick.kpiOk, tick.error ?? null]);
    }

    // The catalog tracks healer coverage separately from runtime compliance reporting.
    const drill = await runDrill(loadChaosCatalog(), 'conformity.elan-without-brain', {
      universe: 'sim', root: ctx.universeRoot, now,
    });
    ctx.recorder.event('kpi.conformity-drill', { verdict: drill.verdict, reason: drill.reason, ticks, reports });
    if (drill.verdict === 'FAIL' && drill.reason !== 'no-healer-door') {
      return simWorldFailure(JSON.stringify(drill), 'Unexpected conformity drill failure');
    }
    const expected = {
      ticks: [['legacy', 0, true, null], ['current', 0, true, null]],
      reports: [['legacy', 'missing-v2-block']],
    };
    const observed = JSON.stringify({ ticks, reports });
    return observed === JSON.stringify(expected) ? { ok: true }
      : simWorldFailure(observed, 'KPI runtime conformity mismatch');
  },
}];
