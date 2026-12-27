// HAND-POOL-LEDGER-SCALE — the policy reader, the usage fields on work events, the session fold and the D18 pair.
import { oldFormText, readGraphFile } from '../../graph-v2/graph-document.js';
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import type { Fact } from '../../fed-state/ledger.js';
import { claimUsage, handUsageEvents, workEventFact } from '../../fed-state/work-event.js';
import { parseHandPoolScalePolicy, poolAnomalies, settleSessions, usageSessions, type PoolHand } from './index.js';
import { parseGraphTemplateYaml } from '../../self-implement/graph-yaml.js';

const root = join(import.meta.dir, '../../..');
const yaml = (rel: string) => parse(readFileSync(join(root, rel), 'utf8')) as Record<string, unknown>;

describe('policy (graphs/policies/burst-actuators.yaml hand_pool ⊕ pressure_targets ⊕ lanes.hands)', () => {
  test('the live file parses to the YAML numbers', () => {
    const p = parseHandPoolScalePolicy(yaml('graphs/policies/burst-actuators.yaml'));
    // The YAML values as [key, value] pairs (the expected values, not bounds of this test).
    expect(Object.entries(p)).toEqual([['readyPerHand', 2], ['sustainUpMin', 12], ['sampleMaxAgeMin', 12], ['step', 4], ['lowUtilWindowMin', 60], ['lowUtilMax', 0.1],
      ['minHands', 2], ['maxHands', 30], ['budgetUsdPerDay', 1200], ['quarantineH', 6], ['workingWithoutCellMin', 15], ['incidentEveryMin', 60], ['readbackMin', 20],
      ['providerUsdPerHandHour', { 'openai-codex': 0, codex: 0, claude: 0, agy: 0, grok: 0, glm: 0 }]]);
  });
  test('a missing number is refused (no invented default)', () => {
    const doc = yaml('graphs/policies/burst-actuators.yaml');
    delete (doc.hand_pool as Record<string, unknown>).max_hands;
    expect(() => parseHandPoolScalePolicy(doc)).toThrow('burst-actuators policy: invalid hand_pool.max_hands');
  });
});

describe('work events carry the usage fields', () => {
  test('claim row → coordinator from the cell owner it was taken from, runtime from the registry', () => {
    expect(claimUsage({ outcome: 'claimed', cell: 'C-1', from: 'tc' }, { runtime: 'codex' })).toEqual({ coordinator: 'TC', runtime: 'codex' });
    expect(claimUsage({ outcome: 'claimed', cell: 'C-1', from: null, lend: { to: 'UX' } })).toEqual({ coordinator: 'UX' });
    expect(workEventFact({ seat: 'hand-01', cell: 'C-1', event: 'claimed', coordinator: 'op', model: 'gpt-x', costUsd: 1.25, runtime: ' ' }))
      .toEqual({ type: 'work', seat: 'HAND-01', cell: 'C-1', state: 'claimed', coordinator: 'OP', model: 'gpt-x', costUsd: 1.25 });
  });
  test('handUsageEvents folds old rows with a result, sessions end on done / blocked / pr / released / the next claim', () => {
    const facts: Fact[] = [
      { ts: '2026-11-29T01:00:00.000Z', type: 'work', seat: 'HAND-01', cell: 'A', state: 'claimed', coordinator: 'TC', runtime: 'codex' },
      { ts: '2026-11-29T01:10:00.000Z', type: 'work', seat: 'HAND-01', cell: 'A', state: 'empty' },
      { ts: '2026-11-29T01:20:00.000Z', type: 'work', seat: 'HAND-01', cell: 'A', state: 'block' },
      { ts: '2026-11-29T01:30:00.000Z', type: 'work', seat: 'HAND-02', cell: 'B', state: 'claimed', coordinator: 'UX' },
      { ts: '2026-11-29T01:40:00.000Z', type: 'work', seat: 'HAND-02', cell: 'C', state: 'claimed', coordinator: 'OP' },
      { ts: '2026-11-29T01:50:00.000Z', type: 'cell', cell: 'C', state: 'green', doneBy: 'hand-02' },
      { ts: '2026-11-29T02:00:00.000Z', type: 'work', seat: 'HAND-03', cell: 'D', state: 'claimed' },
      { ts: '2026-11-29T02:05:00.000Z', type: 'hand', seat: 'HAND-03', cell: 'D', state: 'released', source: 'hand-release' },
    ];
    const events = handUsageEvents(facts);
    expect(events.map((e) => `${e.seat} ${e.cell} ${e.event} ${e.result ?? '-'} ${e.coordinator ?? '-'}`)).toEqual([
      'HAND-01 A claimed - TC', 'HAND-01 A blocked blocked -', 'HAND-02 B claimed - UX', 'HAND-02 C claimed - OP', 'HAND-02 C done green -', 'HAND-03 D claimed - -',
    ]);
    expect(usageSessions(events, facts).map((s) => `${s.hand} ${s.cell} ${s.coordinator} ${(((s.end ?? 0) - s.start) / 60_000)} ${s.result} ${s.runtime ?? '-'}`)).toEqual([
      'HAND-01 A TC 20 blocked codex', 'HAND-02 B UX 10 switched -', 'HAND-02 C OP 10 green -', 'HAND-03 D ? 5 released -',
    ]);
  });
});

describe('CORE D18 — the guardian supervises the hand-pool graph and the graph points back', () => {
  test('agent.yaml supervises ↔ graph supervisors primary (one place · LOOP-AGENT-DEMOTE top-level supervises:)', () => {
    const agent = yaml('graphs/loop-agents/guardian/agent.yaml') as { supervises?: Array<{ graph: string; kpis: string[] }>; kpis: Array<{ name: string }> };
    const graph = readGraphFile(join(root, 'graphs/triggers/hand-pool.yaml')) as { graph_id: string; supervisors: Array<{ ref: string; role: string }> };
    expect(agent.supervises?.find((r) => r.graph === 'hand-pool')?.kpis).toEqual(['hand_utilization', 'hand_ready_per_idle', 'hand_first_turn_fail_rate']);
    expect(graph.graph_id).toBe('hand-pool');
    expect(graph.supervisors.map((s) => `${s.ref} ${s.role}`)).toEqual(['loop:guardian@1 primary']);
    // The graph runner's parse at fire time (it refused the first install: «중복 없는 허용 동사 목록») accepts it.
    expect(parseGraphTemplateYaml(oldFormText(readFileSync(join(root, 'graphs/triggers/hand-pool.yaml'), 'utf8'), join(root, 'graphs/triggers/hand-pool.yaml')), 'hand-pool.yaml').errors).toEqual([]);
    expect(agent.kpis.map((k) => k.name).filter((n) => n.startsWith('hand_'))).toEqual(['hand_utilization', 'hand_ready_per_idle', 'hand_first_turn_fail_rate']);
  });
});

describe('STAGE-SLOTS-BY-PRESSURE (impl stage)', () => {
  test('implCap bounds openings per tick and recordImplStageSignal writes impl stage rows', () => {
    const { mkdtempSync, rmSync } = require('node:fs') as typeof import('node:fs');
    const { tmpdir } = require('node:os') as typeof import('node:os');
    const { tickFrom } = require('./index.js') as typeof import('./index.js');
    const { recordImplStageSignal } = require('./live.js') as typeof import('./live.js');
    const { readStageSignals, stageSignalsPath } = require('../stage-slots/live.js') as typeof import('../stage-slots/live.js');
    const { stageSignals } = require('../stage-slots/index.js') as typeof import('../stage-slots/index.js');

    const policy = parseHandPoolScalePolicy(yaml('graphs/policies/burst-actuators.yaml'));
    const now = Date.UTC(2026, 11, 2, 10, 0);
    const min = 60_000;
    const pool = [
      { seat: 'HAND-01', home: 'TC', state: 'idle' as const, since: now - 30 * min },
      { seat: 'HAND-02', home: 'TC', state: 'idle' as const, since: now - 30 * min },
      { seat: 'HAND-03', home: 'TC', state: 'working' as const, cell: 'C-1', since: now - 10 * min },
    ];
    const facts: Fact[] = [
      { ts: new Date(now - 15 * min).toISOString(), type: 'hand', state: 'demand', ready: 20, idle: 2, hands: 3, source: 'dsp' },
      { ts: new Date(now - 5 * min).toISOString(), type: 'hand', state: 'demand', ready: 20, idle: 2, hands: 3, source: 'dsp' },
      { ts: new Date(now).toISOString(), type: 'hand', state: 'demand', ready: 20, idle: 2, hands: 3, source: 'dsp' },
      { ts: new Date(now - 10 * min).toISOString(), type: 'work', seat: 'HAND-04', cell: 'C-0', state: 'claimed', coordinator: 'TC' },
      { ts: new Date(now - 2 * min).toISOString(), type: 'cell', cell: 'C-0', state: 'green', doneBy: 'HAND-04' },
    ];
    const events = handUsageEvents(facts);

    // The pool maximum and the per-tick opening limit are independent.
    expect(tickFrom({ now, policy, costPerHandHourUsd: 1.5, facts, events, pool }).plan.up).toBe(4);
    expect(tickFrom({ now, policy, costPerHandHourUsd: 1.5, facts, events, pool, implCap: 4 }).plan.up).toBe(4);
    const capped = tickFrom({ now, policy, costPerHandHourUsd: 1.5, facts, events, pool, implCap: 3 });
    expect(capped.plan.up).toBe(3);
    expect(capped.plan.blocked).toBeUndefined();
    expect(tickFrom({ now, policy, costPerHandHourUsd: 1.5, facts, events, pool, implCap: 0 }).plan.blocked).toBe('impl-slots');
    expect(tickFrom({ now, policy: { ...policy, maxHands: 3 }, costPerHandHourUsd: 1.5, facts, events, pool, implCap: 4 }).plan.blocked).toBe('max');

    const stateRoot = mkdtempSync(join(tmpdir(), 'hand-pool-impl-signal-'));
    try {
      const ok = recordImplStageSignal(capped, ['격리 HAND-05: 첫 턴 없음 20분 — 닫음', '늘림 HAND-06 (pane-6)'], { now, stateRoot });
      expect(ok).toBe(true);
      expect(readStageSignals(stageSignalsPath(stateRoot))[0]).toMatchObject({ inflight: 1 });
      const sigs = stageSignals(readStageSignals(stageSignalsPath(stateRoot)), 'impl');
      expect(sigs.length).toBe(1);
      expect(sigs[0]).toMatchObject({ stage: 'impl', waiting: 20, cap: 3, done: 2, refused: { 'first-turn-fail': 1 } });

      // Tick 2 with the first-turn-failed fact written at <= tick1 signal `now`, plus no implCap & a persistent working-without-cell gauge anomaly:
      // must NOT double-count first-turn-fail, must NOT repeat working-without-cell without a new incident, and fallback cap reports the per-tick policy step.
      const factsNext: Fact[] = [
        ...facts.filter((f) => !(f.type === 'hand' && f.state === 'demand')),
        { ts: new Date(now + min).toISOString(), type: 'hand', state: 'demand', ready: 0, idle: 2, hands: 4, source: 'dsp' },
        { ts: new Date(now + 2 * min).toISOString(), type: 'hand', state: 'demand', ready: 0, idle: 2, hands: 4, source: 'dsp' },
        { ts: new Date(now).toISOString(), type: 'hand', seat: 'HAND-05', state: 'first-turn-failed', ref: 'pane-5' },
      ];
      const noCapTick = tickFrom({ now: now + 5 * min, policy, costPerHandHourUsd: 1.5, facts: factsNext, events: handUsageEvents(factsNext), pool: [
        ...pool,
        { seat: 'HAND-06', home: 'TC', state: 'working' as const, since: now - 40 * min },
      ] });
      expect(noCapTick.usage.anomalies.some((a) => a.rule === 'working-without-cell')).toBe(true);
      expect(noCapTick.plan.up).toBe(0);
      const ok2 = recordImplStageSignal(noCapTick, [], { now: now + 5 * min, stateRoot });
      expect(ok2).toBe(true);
      const sigs2 = stageSignals(readStageSignals(stageSignalsPath(stateRoot)), 'impl');
      expect(sigs2.length).toBe(2);
      expect(sigs2[1]?.cap).toBe(policy.step);
      expect(sigs2[1]?.refused).toEqual({});
    } finally {
      rmSync(stateRoot, { recursive: true, force: true });
    }
  });
});

// HAND-POOL-STALE-SESSION-MULTI-WRITER — the pool row is the live truth of the cell a hand holds now: a switch the work
// events never saw settles the past cell's session, so the hand genuinely on that cell reads no false cell-multi-writer.
describe('settleSessions ⊕ poolAnomalies — a switch the ledger never saw', () => {
  const t0 = Date.parse('2026-12-01T09:00:00.000Z');
  const t1 = t0 + 30 * 60_000;
  const claim = (seat: string, cell: string, coordinator: string, at: number): Fact =>
    ({ ...workEventFact({ seat, cell, event: 'claimed', coordinator }), ts: new Date(at).toISOString() } as Fact);
  const working = (seat: string, cell: string | undefined, since: number): PoolHand =>
    ({ seat, home: 'TC', state: 'working', since, ...(cell ? { cell } : {}), pane: 'WORKING' });

  test('① an open session on past cell A + the pool row working cell B → settled switched at the pool since · 0 anomalies', () => {
    const sessions = usageSessions(handUsageEvents([claim('HAND-01', 'A', 'TC', t0)]));
    const pool = [working('HAND-01', 'B', t1), working('HAND-02', 'A', t1)];
    expect(settleSessions(sessions, pool)).toEqual([{ hand: 'HAND-01', cell: 'A', coordinator: 'TC', start: t0, end: t1, result: 'switched' }]);
    expect(poolAnomalies({ now: t1, policy: { workingWithoutCellMin: 15 }, pool, sessions })).toEqual([]);
  });

  test('① the idle settle is unchanged — a hand the pool sees idle still ends its open session «stale»', () => {
    const sessions = usageSessions(handUsageEvents([claim('HAND-01', 'A', 'TC', t0)]));
    const pool: PoolHand[] = [{ seat: 'HAND-01', home: 'TC', state: 'idle', since: t1, pane: 'IDLE' }];
    expect(settleSessions(sessions, pool)).toEqual([{ hand: 'HAND-01', cell: 'A', coordinator: 'TC', start: t0, end: t1, result: 'stale' }]);
  });

  test('② two hands genuinely on one cell A keep the single cell-multi-writer', () => {
    const sessions = usageSessions(handUsageEvents([claim('HAND-01', 'A', 'TC', t0), claim('HAND-02', 'A', 'UX', t0)]));
    const pool = [working('HAND-01', 'A', t1), working('HAND-02', 'A', t1)];
    expect(poolAnomalies({ now: t1, policy: { workingWithoutCellMin: 15 }, pool, sessions }).filter((a) => a.rule === 'cell-multi-writer')).toEqual([{
      rule: 'cell-multi-writer', key: 'cell-multi-writer|A', to: 'TC', hands: ['HAND-01', 'HAND-02'], cell: 'A',
      why: 'A 에 손 2(HAND-01,HAND-02) — writer 경합 · 한 손만 남기고 나머지는 eln work block / 재배정',
    }]);
  });
});
