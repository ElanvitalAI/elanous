// Historical WATCHERS-CHECK patrol shape plus the shared runner's corrected monitoring receipt.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createBody } from '../../../../loop-agent/bodies/watchers-check.js';
import { fileAgentMemory } from '../../../../loop-agent/memory.js';
import type { AgentPorts } from '../../../../loop-agent/runtime.js';
import { graphBodyTick, readGraphBody } from '../../../../loop-agent/v3/graph-body.js';
import { emptySweepState, ledgerPaths, readRows } from '../../sweep/findings.js';
import { readLoopReading } from '../../sweep/live.js';
import { loadSweepPolicy } from '../../sweep/policy.js';
import { recordSweep, sweepLive } from '../../sweep/sweep.js';
import { simWorldFailure, type SimWorldScenario } from '../../../sim-world/types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SWEEP-WATCHERS-CHECK-TICK-NO-ACTION',
  title: 'WATCHERS-CHECK healthy monitoring ticks are not tick-no-action',
  async run(ctx) {
    const now = new Date('2027-01-01T00:00:00.000Z');
    const policy = loadSweepPolicy();

    // source: CONTRACT E1/U1 — the observed historical shape is 146 ticks and 0 action rows.
    const historical = join(ctx.universeRoot, 'historical');
    const historicalHome = join(historical, 'loop-agents', 'watchers-check');
    mkdirSync(historicalHome, { recursive: true });
    const oldTicks = Array.from({ length: 146 }, () => ({
      at: now.toISOString(), kind: 'tick', subject: 'missing_heartbeats',
      why: 'missing_heartbeats 0 watchers (목표 ≤ 0) 충족 · 대상 3 · 행동 0/0',
    }));
    writeFileSync(join(historicalHome, 'cases.jsonl'), `${oldTicks.map(row => JSON.stringify(row)).join('\n')}\n`);
    const oldReading = readLoopReading(historicalHome, 'watchers-check', 'WATCHERS-CHECK', false, policy, now);
    if (oldReading.ticks !== 146 || oldReading.actions !== 0) {
      return simWorldFailure('known defect was not reproduced', JSON.stringify(oldReading));
    }
    const oldLayer = sweepLive(policy, { stateRoot: historical, repoRoot: historical, map: null, prev: emptySweepState(), now });
    const oldFinding = oldLayer.findings.find(row => row.elan === 'WATCHERS-CHECK' && row.shape === 'tick-no-action');
    if (oldFinding || oldReading.breachZeroTicks !== 0) {
      return simWorldFailure('healthy historical ticks were reported as a breach', JSON.stringify(oldLayer.findings));
    }
    recordSweep([oldLayer], policy, { stateRoot: historical, map: null, now, ports: { board: null, mail: null } });
    const oldRows = readRows(ledgerPaths(historical, policy).findings).filter(row => row.key === 'WATCHERS-CHECK|tick-no-action');
    if (oldRows.length !== 0) return simWorldFailure('healthy historical ticks gained a finding row', JSON.stringify(oldRows));
    ctx.recorder.event('healthy_history', { ticks: oldReading.ticks, actions: oldReading.actions });

    // A genuine KPI breach without action must still be detected by main's newer rule.
    const breached = join(ctx.universeRoot, 'breached');
    const breachedHome = join(breached, 'loop-agents', 'watchers-check');
    mkdirSync(breachedHome, { recursive: true });
    const breachTicks = oldTicks.map(row => ({ ...row, why: 'missing_heartbeats 위반 · 행동 0/0' }));
    writeFileSync(join(breachedHome, 'cases.jsonl'), `${breachTicks.map(row => JSON.stringify(row)).join('\n')}\n`);
    const breachedReading = readLoopReading(breachedHome, 'watchers-check', 'WATCHERS-CHECK', false, policy, now);
    const breachedLayer = sweepLive(policy, { stateRoot: breached, repoRoot: breached, map: null, prev: emptySweepState(), now });
    const breachedFinding = breachedLayer.findings.find(row => row.elan === 'WATCHERS-CHECK' && row.shape === 'tick-no-action');
    if (breachedReading.breachZeroTicks !== 146 || breachedFinding?.evidence !== 'watchers-check: 창 안 틱 146 · 행동 행 0') {
      return simWorldFailure('unacted KPI breach was not detected', JSON.stringify({ reading: breachedReading, findings: breachedLayer.findings }));
    }
    recordSweep([breachedLayer], policy, { stateRoot: breached, map: null, now, ports: { board: null, mail: null } });
    const breachedRows = readRows(ledgerPaths(breached, policy).findings).filter(row => row.key === 'WATCHERS-CHECK|tick-no-action');
    if (breachedRows.length !== 1) return simWorldFailure('unacted breach row was not recorded', JSON.stringify(breachedRows));

    const live = join(ctx.universeRoot, 'live');
    const graph = readGraphBody('watchers-check-agent');
    const body = createBody({ stateRoot: live, card: graph.card }, {
      beats: () => [
        { name: 'trigger-tick', at: now.toISOString(), saw: 1, everyMin: 2 },
        { name: 'res-patrol', at: now.toISOString(), saw: 1, everyMin: 5 },
        { name: 'release-graph-tick', at: now.toISOString(), saw: 1, everyMin: 2 },
      ],
      cardIds: () => [], triggerIds: () => new Set(), sourceHead: () => null,
    });
    const memory = fileAgentMemory(live, graph.card.id, graph.card.supervisor);
    const ports: AgentPorts = { memory, post: () => null, beat: () => {}, speak: () => {}, llm: null };
    // source: CONTRACT E1/U1 — replay the same 146-tick shape through the real graph-body runner.
    for (let i = 0; i < 146; i++) {
      const result = await graphBodyTick('watchers-check-agent', { stateRoot: live, body, ports, now });
      if (result.report.kpi !== 0 || result.report.acted.length !== 0 || result.report.failed.length !== 0) {
        return simWorldFailure('healthy monitoring tick changed outcome', JSON.stringify(result.report));
      }
    }
    const cases = readFileSync(join(live, 'loop-agents', 'watchers-check', 'cases.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line) as { kind: string });
    const monitoringRows = cases.filter(row => row.kind === 'monitor');
    const liveReading = readLoopReading(join(live, 'loop-agents', 'watchers-check'), 'watchers-check', 'WATCHERS-CHECK', false, policy, now);
    if (liveReading.ticks !== 146 || liveReading.actions !== 146 || monitoringRows.length !== 146) {
      return simWorldFailure('corrected monitoring rows mismatch', JSON.stringify({ reading: liveReading, monitoringRows: monitoringRows.length }));
    }
    const patrol = sweepLive(policy, { stateRoot: live, repoRoot: live, map: null, prev: emptySweepState(), now });
    if (patrol.findings.some(row => row.elan === 'WATCHERS-CHECK' && row.shape === 'tick-no-action')) {
      return simWorldFailure('patrol still reports WATCHERS-CHECK|tick-no-action', JSON.stringify(patrol.findings));
    }
    recordSweep([patrol], policy, { stateRoot: live, map: null, now, ports: { board: null, mail: null } });
    const newRows = readRows(ledgerPaths(live, policy).findings).filter(row => row.key === 'WATCHERS-CHECK|tick-no-action');
    if (newRows.length !== 0) return simWorldFailure('patrol ledger gained WATCHERS-CHECK|tick-no-action', JSON.stringify(newRows));
    ctx.recorder.event('watchers-check.patrol', { historical: oldRows.length, ticks: liveReading.ticks, monitorRows: monitoringRows.length, correctedFindingRows: newRows.length });
    return { ok: true };
  },
}];
