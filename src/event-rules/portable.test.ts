import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exportRules, readRules } from './portable.js';
import { EventRuleStore } from './store.js';

test('portable rules restore off with a fresh identity and no event or key', () => {
  const dir = mkdtempSync(join(tmpdir(), 'portable-rules-'));
  const source = new EventRuleStore(join(dir, 'source'));
  const target = new EventRuleStore(join(dir, 'target'));
  try {
    const original = source.add({ name: 'Notice', trigger: 'phone', action: 'notify' });
    source.tried(original.rule.id);
    source.switch(original.rule.id, true);
    const file = exportRules(source.rules());
    expect(file).not.toContain(original.key);
    expect(file).not.toContain(original.rule.id);
    const inputs = readRules(file, target);
    const imported = target.importRules(inputs.map(input => ({ input, duplicate: 'both' as const })));
    expect(imported[0]!.rule).toMatchObject({ name: 'Notice', on: false, tried: false });
    expect(imported[0]!.rule.id).not.toBe(original.rule.id);
    expect(imported[0]!.key).not.toBe(original.key);
    expect(() => readRules(file.replace('Notice', 'Changed'), target)).toThrow('checksum');
  } finally {
    source.close(); target.close(); rmSync(dir, { recursive: true, force: true });
  }
});

// source: #64458
test('state identity and destination survive a portable round trip', () => {
  const dir = mkdtempSync(join(tmpdir(), 'portable-state-'));
  const store = new EventRuleStore(dir);
  try {
    const more = { stateField: 'state', open: 'https://example.com/order', late: 10 };
    store.add({ name: 'Order', trigger: 'server', action: 'notify', fields: ['state'], more });
    const inputs = readRules(exportRules(store.rules()), store);
    expect(inputs[0]?.more).toEqual(more);
    expect(() => store.add({ name: 'Bad', trigger: 'server', action: 'notify', fields: [], more })).toThrow('more');
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('export refuses rules whose required settings cannot be restored', () => {
  const dir = mkdtempSync(join(tmpdir(), 'portable-unsupported-'));
  const store = new EventRuleStore(dir);
  try {
    store.add({ name: 'Save', trigger: 'phone', action: 'run', actionId: 'keep' });
    expect(() => exportRules(store.rules())).toThrow('not supported');
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});
