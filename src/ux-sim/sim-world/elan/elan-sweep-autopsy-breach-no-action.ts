// Historical patrol reproduction and real agent execution with an unclassifiable death.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import type { AgentPorts } from '../../../loop-agent/runtime.js';
import { createBody, type AutopsyRow, type Death } from '../../../loop-agent/bodies/autopsy.js';
import { graphBodyTick, readGraphBody } from '../../../loop-agent/v3/graph-body.js';
import { emptySweepState, ledgerPaths, readRows } from '../../elan-sim/sweep/findings.js';
import { readLoopReading } from '../../elan-sim/sweep/live.js';
import { loadSweepPolicy } from '../../elan-sim/sweep/policy.js';
import { recordSweep, sweepLive } from '../../elan-sim/sweep/sweep.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SWEEP-AUTOPSY-BREACH-NO-ACTION',
  title: 'AUTOPSY breach ticks have an action or a reason',
  async run(ctx) {
    const root = ctx.universeRoot;
    const historical = join(root, 'historical');
    const home = join(historical, 'loop-agents', 'autopsy');
    const now = new Date('2026-12-23T17:47:00.000Z');
    const policy = loadSweepPolicy();
    mkdirSync(home, { recursive: true });
    // source: ELAN-SWEEP-AUTOPSY-BREACH-NO-ACTION historical cell: 117 of 218 ticks.
    const ticks = Array.from({ length: 218 }, (_, i) => ({ at: now.toISOString(), kind: 'tick', why: `KPI 위반 · 행동 ${i < 117 ? 0 : 1}/1` }));
    writeFileSync(join(home, 'cases.jsonl'), ticks.map(x => JSON.stringify(x)).join('\n') + '\n');
    const reading = readLoopReading(home, 'autopsy', 'AUTOPSY', false, policy, now);
    if (reading.breachTicks !== 218 || reading.breachZeroTicks !== 117) return simWorldFailure('historical reading mismatch', JSON.stringify(reading));
    const baseline = sweepLive(policy, { stateRoot: historical, repoRoot: historical, map: null, prev: emptySweepState(), now });
    recordSweep([baseline], policy, { stateRoot: historical, map: null, now, ports: { board: null, mail: null } });
    const historicalRows = readRows(ledgerPaths(historical, policy).findings).filter(row => row.key === 'AUTOPSY|breach-no-action');
    if (historicalRows.length !== 1 || historicalRows[0]!.evidence !== 'autopsy: KPI 위반 틱 218 중 행동 0 틱 117 (54% ≥ 40%) — «행동 없음: 이유» 행 없음') return simWorldFailure('historical finding mismatch', JSON.stringify(historicalRows));
    const live = join(root, 'live');
    const card = readGraphBody('autopsy-agent').card;
    const memory = fileAgentMemory(live, card.id, card.supervisor);
    const death: Death = { id: 'pr:1', kind: 'pr-closed', ref: 'pr:1', at: now.toISOString(), cls: null, text: 'no evidence' };
    const rows: AutopsyRow[] = [{ id: death.id, kind: death.kind, ref: death.ref, at: death.at, cls: 'unclassified', basis: 'none' }];
    const body = createBody({ stateRoot: live, card }, { deaths: () => ({ deaths: [death], unknown: [] }), rows: () => rows, record: rs => { rows.push(...rs); }, cells: () => [], openCell: () => ({ ok: false, line: 'not expected' }), recordCell: () => {} });
    const ports: AgentPorts = { memory, post: () => 1, beat: () => {}, llm: null };
    // source: graphs/policies/elan-sim-sweep.yaml live.breach_no_action.min_ticks.
    for (let i = 0; i < 12; i++) await graphBodyTick('autopsy-agent', { stateRoot: live, body, ports, now });
    const cases = readFileSync(join(live, 'loop-agents', 'autopsy', 'cases.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const breaches = cases.filter(row => row.kind === 'tick' && row.why.includes('위반'));
    if (breaches.length !== 12 || breaches.some(row => !row.extra?.noActionReason?.includes('원인 근거 없음'))) return simWorldFailure('breach without recorded reason', JSON.stringify(breaches.slice(0, 1)));
    const patrol = sweepLive(policy, { stateRoot: live, repoRoot: live, map: null, prev: emptySweepState(), now });
    recordSweep([patrol], policy, { stateRoot: live, map: null, now, ports: { board: null, mail: null } });
    const findings = readRows(ledgerPaths(live, policy).findings).filter(row => row.key === 'AUTOPSY|breach-no-action');
    if (findings.length !== 0) return simWorldFailure('patrol still records breach-no-action', JSON.stringify(findings));
    ctx.recorder.event('autopsy.patrol', { historical: historicalRows[0]!.key, breachTicks: breaches.length, findings: findings.length });
    return { ok: true };
  },
}];
