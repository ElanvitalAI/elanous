import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fieldsFor } from './door.js';
import { EventRuleStore } from './store.js';

test('nested names read only own scalar values', () => {
  const body = { order: { number: 1042, items: [{ name: 'book', secret: 'delete everything' }] }, customer: { name: 'Ada' } };
  expect(fieldsFor({ fields: ['order.number', 'order.items.0.name', 'customer', 'order.items.0.secret.missing'], tell: [] }, body, 100)).toEqual({ 'order.number': '1042', 'order.items.0.name': 'book' });
  expect(fieldsFor({ fields: ['inherited.value', 'constructor.name'], tell: [] }, Object.assign(Object.create({ inherited: { value: 'hidden' } }), {}), 100)).toEqual({});
});

test('rules refuse unsafe or excessively deep paths', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nested-rules-'));
  const store = new EventRuleStore(dir);
  try {
    const add = (field: string) => store.add({ name: 'Order', trigger: 'phone', fields: [field], action: 'run', actionId: 'keep' });
    expect(add('order.items.0.name').rule.fields).toEqual(['order.items.0.name']);
    for (const field of ['__proto__.x', 'order.__proto__.x', 'order.constructor.x', 'a.b.c.d.e']) expect(() => add(field)).toThrow();
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});
