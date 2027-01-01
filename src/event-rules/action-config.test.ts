import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventRuleStore } from './store.js';

test('a run rule stores its action ID, values and explicit bindings across restart', () => {
  const dir = mkdtempSync(join(tmpdir(), 'event-action-'));
  let store = new EventRuleStore(dir);
  try {
    const { rule } = store.add({ name: 'Keep', trigger: 'phone', fields: ['message'], action: 'run', actionId: 'keep', values: { text: 'default' }, bindings: { text: 'message' } });
    expect(rule).toMatchObject({ action: 'run', actionId: 'keep', values: { text: 'default' }, bindings: { text: 'message' } });
    store.close(); store = new EventRuleStore(dir);
    expect(store.rule(rule.id)).toMatchObject({ actionId: 'keep', values: { text: 'default' }, bindings: { text: 'message' } });
    expect(() => store.add({ name: 'Bad', trigger: 'phone', action: 'run', actionId: 'keep', bindings: { text: 'unlisted' } })).toThrow();
    expect(() => store.add({ name: 'Bad', trigger: 'phone', action: 'run', actionId: '../keep' })).toThrow();
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('a configured action and retry provenance survive reopening together', () => {
  const dir = mkdtempSync(join(tmpdir(), 'event-action-retry-'));
  let store = new EventRuleStore(dir);
  try {
    const { rule } = store.add({ name: 'Save', trigger: 'phone', fields: ['message'], action: 'run', actionId: 'keep', bindings: { text: 'message' } });
    store.tried(rule.id); store.switch(rule.id, true);
    const first = store.take(rule, { once: 'one', named: true, at: 1, fields: { message: 'hello' } });
    store.set(first.event.id, 'failed');
    const retry = store.repeat(first.event.id);
    expect(retry.again).toBe(false);
    expect(retry.event.from).toBe(first.event.id);
    expect(store.repeat(first.event.id).event.id).toBe(retry.event.id);
    store.close(); store = new EventRuleStore(dir);
    expect(store.rule(rule.id)).toMatchObject({ actionId: 'keep', bindings: { text: 'message' } });
    expect(store.event(retry.event.id)).toMatchObject({ from: first.event.id, fields: { message: 'hello' }, state: 'waiting' });
    expect(store.repeat(first.event.id)).toMatchObject({ again: true, event: { id: retry.event.id } });
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});
