import { expect, test } from 'bun:test';
import { throughput, bindingConstraint, roomVerdict, pool50Scenario } from './pool-50-per-hour.js';

test('six hour throughput counts completions in (0, 360] minutes', () => {
  const events = [{ stage: 'child', at: 0 }, { stage: 'child', at: 30 }, { stage: 'child', at: 360 }, { stage: 'child', at: 361 }, { stage: 'pregate', at: 60 }] as const;
  expect(throughput(events)).toEqual({ child: 2 / 6, pregate: 1 / 6, review: 0, train: 0 });
  expect(throughput([])).toEqual({ child: 0, pregate: 0, review: 0, train: 0 });
});

test('seed 1 compares observed queue pressure and host room', async () => {
  const { simulate } = await import('./pool-50-per-hour.js');
  const fixed = simulate(1, true);
  const room = simulate(1, false);
  expect(fixed.initialRoom).toBe(100);
  expect(fixed.binding).toBe('pregate per_host=1');
  expect(fixed.blocked['batch_goals_max=6']).toBe(88);
  expect(fixed.maxQueue.child).toBe(11);
  expect(fixed.rates.train).toBe(218 / 6);
  expect(fixed.maxQueue.pregate).toBe(102);
  expect(simulate(1, true, { pregatePerHost: false }).rates.train).toBe(317 / 6);
  expect(fixed.blocked['pregate per_host=1']).toBe(323);
  expect(fixed.reusedBatchAdmissions).toBeGreaterThan(0); // 출처: #43222 — ASK-POOL-50-PER-HOUR-SIM done-when (fixed caps < 50/h · room ≥ 50/h · a batch admits twice)
  expect(fixed.blockedByStage['batch_goals_max=6']).toEqual({ child: 88 });
  expect(fixed.blockedByStage['batches per_host=1']).toEqual({ child: 88 });
  expect(fixed.blocked['max_parallel=8']).toBe(0);
  expect(room.rates.train).toBe(317 / 6);
  expect(room.maxQueue.child).toBe(1);
  expect(room.binding).toBe('none');
});

test('each seed reaches 50/h with room but not with fixed caps', async () => {
  const { simulate } = await import('./pool-50-per-hour.js');
  for (const seed of [1, 2, 3, 4, 5]) {
    expect(simulate(seed, true).rates.train).toBeLessThan(50); // 출처: #43222 — ASK-POOL-50-PER-HOUR-SIM done-when (fixed caps < 50/h · room ≥ 50/h · a batch admits twice)
    expect(simulate(seed, false).rates.train).toBeGreaterThanOrEqual(50); // 출처: #43222 — ASK-POOL-50-PER-HOUR-SIM done-when (fixed caps < 50/h · room ≥ 50/h · a batch admits twice)
  }
});

test('scene records expected RED and GREEN with auditable completion events', async () => {
  const { simWorldScenarios } = await import('./pool-50-per-hour.js');
  let data: { fixed: { verdict: string; binding: string }; room: { verdict: string; events: { stage: string; id?: number }[] } } | undefined;
  const outcome = await simWorldScenarios[0]!.run({ seed: 1, recorder: { event: (_kind: string, value: unknown) => { data = value as typeof data; } } } as never);
  if (!data) throw new Error('scene did not record its result');
  expect(outcome).toEqual({ ok: true });
  expect(data.fixed.verdict).toBe('RED (expected)');
  expect(data.fixed.binding).toBe('pregate per_host=1');
  expect(data.room.verdict).toBe('GREEN');
  expect(data.room.events.filter((e: {stage: string}) => e.stage === 'train')).toHaveLength(317);
  expect(data.room.events.every((e: {id?: number}) => typeof e.id === 'number')).toBe(true);
});


test('binding uses only queues observed blocked by each constraint', () => {
  // An unrelated child backlog of 100 cannot be attributed to host room,
  // which only blocked a pregate queue of 2.
  expect(bindingConstraint({ 'host bodyRoom': 2, 'batch_goals_max=6': 100 })).toBe('batch_goals_max=6');
});

test('policy increases raise the room verdict threshold without erasing the literal 50 floor', () => {
  expect(roomVerdict(52, 20, 50)).toBe('GREEN');
  expect(roomVerdict(52, 55, 50)).toBe('RED');
  expect(roomVerdict(49, 20, 50)).toBe('RED');
});


test('scene fails and records RED when the policy target rises above room throughput', async () => {
  let verdict = '';
  const result = await pool50Scenario(55).run({ seed: 1, recorder: { event: (_kind: string, data: { room: { verdict: string } }) => { verdict = data.room.verdict; } } } as never);
  expect(verdict).toBe('RED');
  expect(result.ok).toBe(false);
});
