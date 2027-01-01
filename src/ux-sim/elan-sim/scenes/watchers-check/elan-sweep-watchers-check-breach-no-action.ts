// Historical WATCHERS-CHECK patrol shape and the real graph body's current ledger.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createBody } from '../../../../loop-agent/bodies/watchers-check.js';
import { fileAgentMemory } from '../../../../loop-agent/memory.js';
import { graphBodyTick, readGraphBody } from '../../../../loop-agent/v3/graph-body.js';
import { emptySweepState, ledgerPaths, readRows } from '../../sweep/findings.js';
import { readLoopReading } from '../../sweep/live.js';
import { loadSweepPolicy } from '../../sweep/policy.js';
import { recordSweep, sweepLive } from '../../sweep/sweep.js';
import { simWorldFailure, type SimWorldScenario } from '../../../sim-world/types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SWEEP-WATCHERS-CHECK-BREACH-NO-ACTION',
  title: 'Watchers check breach ticks record why no action was taken',
  async run(ctx) {
    const now = new Date('2026-12-23T17:47:00.000Z');
    const policy = loadSweepPolicy();
    const historical = join(ctx.universeRoot, 'historical');
    const home = join(historical, 'loop-agents', 'watchers-check');
    mkdirSync(home, { recursive: true });
    // source: cell ELAN-SWEEP-WATCHERS-CHECK-BREACH-NO-ACTION, 37 silent ticks out of 41.
    const ticks = Array.from({ length: 41 }, (_, i) => ({ at: now.toISOString(), kind: 'tick', why: `KPI 위반 · 행동 ${i < 37 ? 0 : 1}/1` }));
    writeFileSync(join(home, 'cases.jsonl'), ticks.map(x => JSON.stringify(x)).join('\n') + '\n');
    const reading = readLoopReading(home, 'watchers-check', 'WATCHERS-CHECK', false, policy, now);
    if (reading.breachTicks !== 41 || reading.breachZeroTicks !== 37) return simWorldFailure('historical reading mismatch', JSON.stringify(reading));
    const old = sweepLive(policy, { stateRoot: historical, repoRoot: historical, map: null, prev: emptySweepState(), now });
    recordSweep([old], policy, { stateRoot: historical, map: null, now, ports: { board: null, mail: null } });
    const oldRows = readRows(ledgerPaths(historical, policy).findings).filter(r => r.key === 'WATCHERS-CHECK|breach-no-action');
    if (oldRows.length !== 1 || oldRows[0]!.evidence !== 'watchers-check: KPI 위반 틱 41 중 행동 0 틱 37 (90% ≥ 40%) — «행동 없음: 이유» 행 없음') return simWorldFailure('historical finding mismatch', JSON.stringify(oldRows));

    const live = join(ctx.universeRoot, 'live');
    const card = readGraphBody('watchers-check-agent').card;
    const body = createBody({ stateRoot: live, card }, { beats: () => [], cardIds: () => [], triggerIds: () => new Set(), sourceHead: () => null });
    const ports = { memory: fileAgentMemory(live, card.id, card.supervisor), post: () => null, beat: () => {} };
    // source: graphs/policies/elan-sim-sweep.yaml live.breach_no_action.min_ticks.
    for (let i = 0; i < 12; i++) await graphBodyTick('watchers-check-agent', { stateRoot: live, body, ports, now });
    const cases = readFileSync(join(live, 'loop-agents', 'watchers-check', 'cases.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const breaches = cases.filter(row => row.kind === 'tick' && row.why.includes('위반'));
    if (breaches.length !== 12 || breaches.some(row => typeof row.extra?.noActionReason !== 'string' || !row.extra.noActionReason.includes('No eligible action planned'))) return simWorldFailure('breach without recorded reason', JSON.stringify(breaches.slice(0, 1)));
    const patrol = sweepLive(policy, { stateRoot: live, repoRoot: live, map: null, prev: emptySweepState(), now });
    recordSweep([patrol], policy, { stateRoot: live, map: null, now, ports: { board: null, mail: null } });
    const findings = readRows(ledgerPaths(live, policy).findings).filter(r => r.key === 'WATCHERS-CHECK|breach-no-action');
    if (findings.length !== 0) return simWorldFailure('patrol still records breach-no-action', JSON.stringify(findings));

    const retiredOnlyRoot = join(ctx.universeRoot, 'retired-only');
    const retiredOnlyBody = createBody({ stateRoot: retiredOnlyRoot, card }, {
      beats: () => [
        { name: 'trigger-tick', at: now.toISOString(), saw: 1, everyMin: 2 },
        { name: 'release-graph-tick', at: now.toISOString(), saw: 1, everyMin: 2 },
        { name: 'res-patrol', at: now.toISOString(), saw: 1, everyMin: 5 },
      ],
      cardIds: () => ['admin', 'rail-canary'],
      triggerIds: () => new Set(),
      retiredIds: () => new Set(['admin-agent', 'rail-canary-agent']),
      sourceHead: () => null,
    });
    const retiredOnlyPorts = { memory: fileAgentMemory(retiredOnlyRoot, card.id, card.supervisor), post: () => null, beat: () => {} };
    const cleanTick = await graphBodyTick('watchers-check-agent', { stateRoot: retiredOnlyRoot, body: retiredOnlyBody, ports: retiredOnlyPorts, now });
    if (cleanTick.report.kpi !== 0 || !cleanTick.report.kpiOk) {
      return simWorldFailure('retired -agent cards still counted as missing heartbeats', JSON.stringify({ kpi: cleanTick.report.kpi, kpiOk: cleanTick.report.kpiOk }));
    }

    ctx.recorder.event('watchers-check.patrol', { historical: oldRows[0]!.key, breachTicks: breaches.length, findings: findings.length, retiredCleanKpi: cleanTick.report.kpi });
    return { ok: true };
  },
}];
