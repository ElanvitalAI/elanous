import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventRuleStore } from '../store.js';

// source: #64478
test('a notice destination and execution condition survive together', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rule-open-when-'));
  let store = new EventRuleStore(dir);
  try {
    const more = { open: 'https://maps.example/meeting', late: 3, when: { zone: 'UTC', comparisons: [{ field: 'place', op: 'is', value: 'office' }] } } as const;
    const input = { name: 'Arrival', trigger: 'phone' as const, action: 'notify' as const, fields: ['place'], more };
    const id = store.add(input).rule.id;
    expect(store.rules().find(rule => rule.id === id)?.more).toEqual(more);
    expect(() => store.add({ ...input, more: { ...more, open: 'javascript:alert(1)' } })).toThrow('open');
    expect(() => store.add({ ...input, fields: [] })).toThrow('more');
    store.close();
    store = new EventRuleStore(dir);
    expect(store.rules().find(rule => rule.id === id)?.more).toEqual(more);
    expect(store.rules()).toHaveLength(1);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
