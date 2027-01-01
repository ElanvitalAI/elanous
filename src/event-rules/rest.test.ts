import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEventDoor } from './door.js';
import { isResting, nextMidnight } from './more/rest.js';
import { createEventRules } from './run.js';
import { EventRuleStore } from './store.js';

test('resting rule records events as resting until midnight and runs after midnight without a press', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'event-rules-rest-'));
  let now = new Date(2026, 4, 10, 14, 0, 0, 0).getTime();
  try {
    const store = new EventRuleStore(dir, () => now);
    const notified: string[] = [];
    const rules = createEventRules({
      store,
      root: dir,
      hands: {
        notify: (_rule, event) => { notified.push(event.id); },
        keep: () => undefined,
        work: async () => 'w1',
        asks: () => undefined,
        answered: () => undefined,
      },
    });
    const door = createEventDoor(store);
    const { rule } = store.add({ name: 'Rest test', trigger: 'phone', fields: ['message'], action: 'notify' });
    store.tried(rule.id);
    store.switch(rule.id, true);

    const midnight = nextMidnight(now);
    const rested = store.rest(rule.id, midnight);
    expect(isResting(rested.more, now)).toBe(true);

    for (const id of ['e1', 'e2', 'e3']) {
      door.take({ key: undefined, body: JSON.stringify({ id, message: id }) });
    }
    for (const id of ['e1', 'e2', 'e3']) {
      const taken = store.take(rested, { once: `id:${id}`, named: true, at: now, fields: { message: id } });
      expect(taken.again).toBe(false);
    }
    await rules.pump();
    expect(notified).toEqual([]);
    const eventsBefore = store.records();
    expect(eventsBefore.length).toBe(3);
    expect(eventsBefore.every((e) => e.state === 'resting')).toBe(true);

    // Retry ("Do now") works on an event that came during the rest.
    const retried = store.repeat(eventsBefore[0]!.id);
    expect(retried.again).toBe(false);
    await rules.pump();
    expect(notified).toEqual([retried.event.id]);

    // After midnight, a new event runs without any press.
    now = midnight + 1000;
    expect(isResting(store.rule(rule.id)!.more, now)).toBe(false);
    const after = store.take(store.rule(rule.id)!, { once: 'id:after', named: true, at: now, fields: { message: 'after' } });
    await rules.pump();
    expect(notified).toEqual([retried.event.id, after.event.id]);

    // Turning off and on during rest ends the rest.
    const nextMid = nextMidnight(now);
    store.rest(rule.id, nextMid);
    expect(isResting(store.rule(rule.id)!.more, now)).toBe(true);
    store.switch(rule.id, false);
    expect(store.rule(rule.id)!.more.restUntil).toBeUndefined();
    store.switch(rule.id, true);
    expect(isResting(store.rule(rule.id)!.more, now)).toBe(false);

    rules.stop();
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('rest preserves execution conditions and destination across expiry and restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'event-rules-rest-conditions-'));
  let now = Date.parse('2026-01-05T12:00:00Z');
  const notified: string[] = [];
  let store = new EventRuleStore(dir, () => now);
  const hands = { notify: (_rule: unknown, event: { id: string }) => { notified.push(event.id); }, keep: () => undefined, work: async () => 'w1', asks: () => undefined, answered: () => undefined };
  try {
    const { rule } = store.add({ name: 'Conditional rest', trigger: 'phone', fields: ['message'], action: 'notify', more: { late: 10, open: 'https://example.org/path', when: { zone: 'UTC', days: [1] } } });
    store.tried(rule.id);
    store.switch(rule.id, true);
    store.rest(rule.id, now + 1000);
    expect(store.rule(rule.id)!.more).toEqual({ late: 10, open: 'https://example.org/path', when: { zone: 'UTC', days: [1] }, restUntil: 1767614401000 });
    store.close();
    store = new EventRuleStore(dir, () => now);
    const rules = createEventRules({ store, root: dir, hands });
    const resting = store.take(store.rule(rule.id)!, { once: 'id:rest', named: true, at: now, fields: { message: 'rest' } });
    await rules.pump();
    expect(store.event(resting.event.id)!.state).toBe('resting');
    expect(notified).toEqual([]);
    now += 1000;
    const allowed = store.take(store.rule(rule.id)!, { once: 'id:allowed', named: true, at: now, fields: { message: 'allowed' } });
    await rules.pump();
    expect(store.event(allowed.event.id)!.state).toBe('done');
    expect(notified).toEqual([allowed.event.id]);
    now = Date.parse('2026-01-06T12:00:00Z');
    const rejected = store.take(store.rule(rule.id)!, { once: 'id:rejected', named: true, at: now, fields: { message: 'rejected' } });
    await rules.pump();
    expect(store.event(rejected.event.id)!.state).toBe('skipped');
    expect(store.event(rejected.event.id)!.why).toBe('day');
    expect(notified).toEqual([allowed.event.id]);
    rules.stop();
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
