import { expect, test } from 'bun:test';
import { parseOrganSpec } from './spec.js';
import { emptyBoard, organTick } from './tick.js';

// Synthetic declaration and clock follow weave-elan-union.sim.test.ts.
const yaml = `
apiVersion: elanous/elan-organ@1
id: retry-sim
title: retry
goal: retry
level: live
priority: $policies.priority
members:
  - { role: convener, kind: resident, agent: dsp, duty: convene }
  - { role: doctor, kind: resident, agent: run-doctor, duty: reap }
  - { role: worker, kind: task, template: mission, isolation: none, max: $policies.per_role_max, duty: work }
form: { source: weave-boundary, units_at_least: $policies.units_min, window_min: $policies.window_min }
dissolve: { when_all_done: true, on_budget_exhausted: true, idle_min: $policies.idle_min }
budget: { elan_runs_max: $policies.runs_max, wall_min: $policies.wall_min }
members_fresh_min: $policies.fresh_min
captain: { order: [convener, worker, doctor] }
verbs:
  - { verb: collect }
signals: { topics: [organ.formed, organ.split], subscribers: [convener, doctor] }
supervisor: { ref: run-doctor, arg: { max_edits: $policies.max_edits, allowed_kinds: [agent], authority: [repair, add-node] } }
contract:
  kpis: [{ name: organ_backlog, at_most: $policies.zero }, { name: organ_members_down, at_most: $policies.zero }]
  organs: { organ_backlog: [split, resplit], organ_members_down: [reap, rebind] }
policies: { priority: 3, per_role_max: 2, units_min: 1, window_min: 240, idle_min: 120, runs_max: 8, wall_min: 600, fresh_min: 30, max_edits: 2, zero: 0 }
`;
const parsed = parseOrganSpec(yaml);
if (!parsed.spec) throw new Error(parsed.errors.join(' · '));
const spec = parsed.spec;
const now = new Date('2026-12-11T15:00:00.000Z');
const facts = { pending: [{ id: 'work', since: now.toISOString() }], members: { convener: 'up', doctor: 'up' } as const, hands: null };

test('retry-deferred tick is declined with retry time rather than silence', async () => {
  const first = await organTick(spec, null, facts, emptyBoard(), now);
  const slot = first.state.slots[0]!.id;
  const failed = await organTick(spec, first.state, { ...facts, stages: { [slot]: 'failed' } }, first.board, now);
  const nextAt = failed.state.units.work!.retry!.nextAt;
  expect(failed.moves.some(m => m.kind === 'unit.retry-deferred')).toBe(true);
  expect(failed.contract!.counts.silence).toBe(0);
  expect(failed.contract!.records.some(r => r.kind === 'missing-organ' && r.why.includes(nextAt))).toBe(true);
});

test('a truly unanswered backlog without a pending retry remains silence', async () => {
  const first = await organTick(spec, null, facts, emptyBoard(), now);
  first.state.slots[0]!.status = 'failed';
  first.state.units.work!.slot = null;
  first.state.stoppingReason = 'test stop';
  const result = await organTick(spec, first.state, facts, first.board, now);
  expect(result.contract!.counts.silence).toBe(1);
});

test('a retry remains declined on later waiting ticks', async () => {
  const first = await organTick(spec, null, facts, emptyBoard(), now);
  const slot = first.state.slots[0]!.id;
  const failed = await organTick(spec, first.state, { ...facts, stages: { [slot]: 'failed' } }, first.board, now);
  const retryAt = failed.state.units.work!.retry!.nextAt;
  const waiting = await organTick(spec, failed.state, facts, failed.board, now);
  expect(waiting.contract!.counts.silence).toBe(0);
  expect(waiting.contract!.records.some(r => r.kind === 'missing-organ' && r.why.includes(retryAt))).toBe(true);
});

import { runScenario, SCENARIOS } from './weave-elan-union.sim.test.js';
for (const seed of [1, 2, 3, 4, 5]) { // Source: weave-elan-union.sim.test.ts SEEDS.
  test(`weave-elan-union seed ${seed}: no backlog tick is silence (retry waits are reasoned declines)`, async () => {
    for (const scenario of SCENARIOS) {
      const result = await runScenario(scenario, seed, structuredClone(scenario.weave));
      expect(result.backlogSilence.every(n => n === 0)).toBe(true);
    }
  });
}


test('blocked retries name the owner handoff instead of promising another retry', async () => {
  const first = await organTick(spec, null, facts, emptyBoard(), now);
  const slot = first.state.slots[0]!.id;
  const failed = await organTick(spec, first.state, { ...facts, stages: { [slot]: 'failed' } }, first.board, now);
  failed.state.units.work!.retry!.blocked = true;
  const result = await organTick(spec, failed.state, facts, failed.board, now);
  expect(result.contract!.counts.silence).toBe(0);
  expect(result.contract!.records.some(r => r.kind === 'missing-organ' && r.why.includes('deliver owner decision request'))).toBe(true);
});

test('a down convener: the re-election tick is a reasoned decline; a later tick with no move is still silence', async () => {
  const first = await organTick(spec, null, facts, emptyBoard(), now);
  const down = { ...facts, members: { convener: 'down', doctor: 'up' } as const };
  const second = await organTick(spec, first.state, down, first.board, now);
  const elected = second.moves.some(m => m.kind === 'elect');
  const answered = second.contract!.records.some(r => (r as { why?: string }).why?.includes('re-electing captain') === true);
  expect(answered).toBe(elected);
  const third = await organTick(spec, second.state, down, second.board, now);
  if (!third.moves.some(m => m.kind === 'elect')) expect(third.contract!.records.some(r => (r as { why?: string }).why?.includes('re-electing captain') === true)).toBe(false);
});

test('E1: a down doctor with nobody answering is still silence (no blanket decline)', async () => {
  const first = await organTick(spec, null, facts, emptyBoard(), now);
  const result = await organTick(spec, first.state, { ...facts, members: { convener: 'up', doctor: 'down' } }, first.board, now);
  expect(result.contract!.records.some(r => (r as { why?: string }).why?.includes('re-electing captain') === true)).toBe(false);
  expect(result.contract!.counts.silence).toBeGreaterThan(0);
});

test('a retry cannot conceal another unanswered backlog unit', async () => {
  const first = await organTick(spec, null, facts, emptyBoard(), now);
  const slot = first.state.slots[0]!.id;
  const failed = await organTick(spec, first.state, { ...facts, stages: { [slot]: 'failed' } }, first.board, now);
  failed.state.units.other = { done: false, slot: null, files: [], everSplit: false };
  failed.state.stoppingReason = 'test stop';
  const result = await organTick(spec, failed.state, { ...facts, pending: [...facts.pending, { id: 'other', since: now.toISOString() }] }, failed.board, now);
  expect(result.contract!.counts.silence).toBe(1);
});


test('an empty member failure keeps an explicit reason', async () => {
  const first = await organTick(spec, null, facts, emptyBoard(), now);
  const slot = first.state.slots[0]!.id;
  const failed = await organTick(spec, first.state, { ...facts, stages: { [slot]: 'failed' }, failureReasons: { [slot]: '   ' } }, first.board, now);
  expect(failed.state.units.work!.retry!.reason).toBe('member failed without a reason');
});
