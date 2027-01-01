import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createEventRulesApi } from '../../../nexus/api/event-rules.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

/** The owner and sender use the shipped API. Only the clock and phone are played. */
const newScenarios: readonly SimWorldScenario[] = [{
  id: 'RULE-ONLY-WHEN',
  title: 'A shop rule rings only when all its conditions hold',
  async run(ctx) {
    let now = Date.parse('2026-01-05T21:00:00Z');
    const rang: string[] = [];
    const api = createEventRulesApi({ dir: join(ctx.universeRoot, 'rules'), root: ctx.universeRoot, now: () => now, zone: () => 'UTC', phones: () => 1,
      hands: { notify: (_rule, event) => { rang.push(event.id); }, keep() {}, async work() { return ''; }, asks() {}, answered() {} } });
    const owner = (body?: unknown) => api.owner(new Request('http://localhost/v1/event-rules', body ? { method: 'POST', body: JSON.stringify(body) } : undefined));
    try {
      const created = await owner({ do: 'add', rule: { name: '가게', trigger: 'phone', action: 'notify', fields: ['total'], more: { when: { days: [1], time: { start: '22:00', end: '06:00' }, comparisons: [{ field: 'total', op: 'more', value: '100000' }] } } } });
      assert.equal(created.status, 200, 'expected the rule to be accepted');
      const { rule, key } = await created.json() as any;
      assert.deepEqual(rule.more.when.days, [1], 'expected the day to survive saving');
      const trial = await owner({ do: 'try', id: rule.id });
      assert.equal(trial.status, 200, 'expected a successful trial');
      const trialBody = await trial.json() as { cases: { condition: string }[] };
      assert.deepEqual(trialBody.cases.map(one => one.condition), ['time', 'time', 'time'], 'expected each trial case to explain the failing hours');
      assert.equal((await owner({ do: 'on', id: rule.id })).status, 200, 'expected the rule to switch on');
      const cases = [
        ['before-hour', '2026-01-05T21:30:00Z', '100001', 'skipped', 'when:time'],
        ['right', '2026-01-05T22:30:00Z', '100,001', 'done', ''],
        ['small-sum', '2026-01-05T23:00:00Z', '100', 'skipped', 'when:comparison:0'],
        ['missing-sum', '2026-01-05T23:10:00Z', undefined, 'skipped', 'when:comparison:0'],
        ['over-midnight', '2026-01-06T01:00:00Z', '100001', 'done', ''],
        ['wrong-day', '2026-01-06T22:30:00Z', '100001', 'skipped', 'when:day'],
      ] as const;
      const expectedRings: string[] = [];
      for (const [id, at, total, state, why] of cases) {
        now = Date.parse(at);
        const response = await api.eventIn(new Request('http://localhost/v1/event-rules/in', { method: 'POST', headers: { 'x-event-key': key }, body: JSON.stringify({ id, ...(total === undefined ? {} : { total }) }) }), true);
        assert.equal(response.status, 202, `expected ${id} accepted; saw ${response.status}`);
        let row: any;
        for (let attempt = 0; attempt < 100; attempt++) { // not-policy: bounded wait for the shipped asynchronous runner
          const list = await (await owner()).json() as any;
          row = list.records[0];
          if (row && !['waiting', 'running', 'asking'].includes(row.state)) break;
          await new Promise(resolve => setTimeout(resolve, 10)); // wait-reason: the real graph runner finishes asynchronously
        }
        assert.equal(row?.state, state, `expected ${id} state ${state}; saw ${row?.state}`);
        assert.equal(row?.why, why, `expected ${id} reason ${why}; saw ${row?.why}`);
        if (state === 'done') expectedRings.push(row.id);
      }
      assert.deepEqual(rang, expectedRings, 'expected only matching events to ring');
      return { ok: true } as const;
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { api.stop(); }
  },
}];

/** Only the clock, sender and notification hand are played; all operations use the shipped API. */
const legacyScenarios: readonly SimWorldScenario[] = [{
  id: 'RULE-ONLY-WHEN', title: 'A shop rule acts only when all its conditions hold',
  async run(ctx) {
    let now = Date.parse('2026-01-04T23:00:00Z'), rang = 0;
    const api = createEventRulesApi({ dir: join(ctx.universeRoot, 'event-rules'), root: ctx.universeRoot, now: () => now,
      hands: { notify() { rang++; }, keep() { throw new Error('expected no keep action'); }, async work() { throw new Error('expected no work action'); }, asks() { throw new Error('expected no question'); }, answered() {} } });
    const post = (body: unknown) => api.owner(new Request('http://localhost/v1/event-rules', { method: 'POST', body: JSON.stringify(body) }));
    try {
      const made = await post({ do: 'add', rule: { name: 'Shop', trigger: 'server', action: 'notify', fields: ['total'], more: { when: { zone: 'UTC', days: [1], from: '22:00', to: '06:00', comparisons: [{ field: 'total', op: 'more', value: '100000' }] } } } });
      assert.equal(made.status, 200, `expected rule creation 200, saw ${made.status}`);
      const { rule, key } = await made.json() as { rule: { id: string }; key: string };
      for (const operation of ['try', 'on']) {
        const response = await post({ do: operation, id: rule.id });
        assert.equal(response.status, 200, `expected ${operation} 200, saw ${response.status}`);
      }
      const cases = [
        { label: 'wrong day', at: '2026-01-04T23:00:00Z', total: '100001', state: 'skipped', why: 'day', rings: 0 },
        { label: 'before hour', at: '2026-01-05T21:00:00Z', total: '100001', state: 'skipped', why: 'time', rings: 0 },
        { label: 'right', at: '2026-01-05T22:01:00Z', total: '100,001', state: 'done', why: '', rings: 1 },
        { label: 'small', at: '2026-01-05T22:02:00Z', total: '100000', state: 'skipped', why: 'value', rings: 1 },
        { label: 'missing', at: '2026-01-05T22:03:00Z', state: 'skipped', why: 'value', rings: 1 },
        { label: 'over midnight', at: '2026-01-06T01:00:00Z', total: '100001', state: 'done', why: '', rings: 2 },
        { label: 'unreadable', at: '2026-01-06T01:01:00Z', total: 'not a number', state: 'skipped', why: 'value', rings: 2 },
      ];
      for (const [index, c] of cases.entries()) {
        now = Date.parse(c.at);
        const response = await api.eventIn(new Request('http://localhost/v1/event-rules/in', { method: 'POST', headers: { 'x-event-key': key, 'x-event-id': `shop-${index}` }, body: JSON.stringify({ total: c.total }) }), true);
        assert.equal(response.status, 202, `${c.label}: expected accepted 202, saw ${response.status}`);
        let seen: any;
        for (let attempt = 0; attempt < 200; attempt++) {
          const list = await api.owner(new Request('http://localhost/v1/event-rules'));
          const result = await list.json() as { records: any[] };
          seen = result.records[0];
          if (seen && !['waiting', 'running'].includes(seen.state)) break;
          await Bun.sleep(10); // wait-reason: the shipped API runs the graph asynchronously
        }
        assert.equal(seen?.state, c.state, `${c.label}: expected state ${c.state}, saw ${seen?.state}`);
        assert.equal(seen?.why, c.why, `${c.label}: expected reason ${c.why}, saw ${seen?.why}`);
        assert.equal(rang, c.rings, `${c.label}: expected ${c.rings} rings, saw ${rang}`);
      }
      return { ok: true } as const;
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { api.stop(); }
  },
}];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...newScenarios[0]!,
  async run(ctx) {
    const current = await newScenarios[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'current') });
    if (!current.ok) return current;
    return legacyScenarios[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'legacy') });
  },
}];
