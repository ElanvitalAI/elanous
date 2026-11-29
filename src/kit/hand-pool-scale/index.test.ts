// HAND-POOL-LEDGER-SCALE — the policy reader, the usage fields on work events, the session fold and the D18 pair.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import type { Fact } from '../../fed-state/ledger.js';
import { claimUsage, handUsageEvents, workEventFact } from '../../fed-state/work-event.js';
import { parseHandPoolScalePolicy, usageSessions } from './index.js';
import { parseGraphTemplateYaml } from '../../self-implement/graph-yaml.js';

const root = join(import.meta.dir, '../../..');
const yaml = (rel: string) => parse(readFileSync(join(root, rel), 'utf8')) as Record<string, unknown>;

describe('policy (graphs/policies/burst-actuators.yaml hand_pool ⊕ pressure_targets ⊕ lanes.hands)', () => {
  test('the live file parses to the YAML numbers', () => {
    const p = parseHandPoolScalePolicy(yaml('graphs/policies/burst-actuators.yaml'));
    // The YAML values as [key, value] pairs (the expected values, not bounds of this test).
    expect(Object.entries(p)).toEqual([['readyPerHand', 2], ['sustainUpMin', 12], ['sampleMaxAgeMin', 12], ['step', 4], ['lowUtilWindowMin', 60], ['lowUtilMax', 0.1],
      ['minHands', 2], ['maxHands', 30], ['budgetUsdPerDay', 600], ['quarantineH', 6], ['workingWithoutCellMin', 15], ['incidentEveryMin', 60], ['readbackMin', 20]]);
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
    const graph = yaml('graphs/triggers/hand-pool.yaml') as { graph_id: string; supervisors: Array<{ ref: string; role: string }> };
    expect(agent.supervises?.find((r) => r.graph === 'hand-pool')?.kpis).toEqual(['hand_utilization', 'hand_ready_per_idle', 'hand_first_turn_fail_rate']);
    expect(graph.graph_id).toBe('hand-pool');
    expect(graph.supervisors.map((s) => `${s.ref} ${s.role}`)).toEqual(['loop:guardian@1 primary']);
    // The graph runner's parse at fire time (it refused the first install: «중복 없는 허용 동사 목록») accepts it.
    expect(parseGraphTemplateYaml(readFileSync(join(root, 'graphs/triggers/hand-pool.yaml'), 'utf8'), 'hand-pool.yaml').errors).toEqual([]);
    expect(agent.kpis.map((k) => k.name).filter((n) => n.startsWith('hand_'))).toEqual(['hand_utilization', 'hand_ready_per_idle', 'hand_first_turn_fail_rate']);
  });
});
