import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventRuleStore } from '../store.js';
import { checkMore, readMore } from './late.js';

// source: 내부 문서 `BARO` — up to four choices, one doing nothing.
const choices = [{ label: 'Summarize', action: 'work', sentence: 'Summarize it' }, { label: 'Keep', action: 'run', actionId: 'keep' }, { label: 'Ignore', action: 'nothing' }] as const;

test('choice settings preserve labels and owner actions and require a bounded safe set', () => {
  expect(checkMore({ choices }, 60)).toEqual({ choices });
  expect(readMore(JSON.stringify({ choices }))).toEqual({ choices });
  expect(checkMore({ choices: [...choices, { label: 'Another', action: 'nothing' }] }, 60).choices).toHaveLength(4);
  for (const invalid of [[], choices.slice(0, 2), [...choices, choices[2], choices[2]], [choices[2], choices[2]], [{ label: '', action: 'nothing' }], [{ label: ' Ignore ', action: 'nothing' }], [{ label: 'Ignore', action: 'nothing', sentence: 'hidden' }], [{ label: 'x', action: 'run', actionId: '' }, choices[2]], [{ label: 'x', action: 'work', sentence: '' }, choices[2]], [{ label: 'x', action: 'work', sentence: 'x', field: 'message' }, choices[2]]]) {
    expect(() => checkMore({ choices: invalid }, 60)).toThrow();
    expect(() => readMore(JSON.stringify({ choices: invalid }))).toThrow('Invalid stored rule settings');
  }
});

test('choices persist but cannot activate or replace an active rule before choice execution exists', () => {
  const root = mkdtempSync(join(tmpdir(), 'rule-choice-model-'));
  let store = new EventRuleStore(root);
  try {
    const id = store.add({ name: 'Orders', trigger: 'phone', action: 'notify', more: { choices } }).rule.id;
    store.close(); store = new EventRuleStore(root);
    expect(store.rule(id)?.more.choices).toEqual(choices);
    store.tried(id);
    expect(() => store.switch(id, true)).toThrow('more');
    const other = store.add({ name: 'Other', trigger: 'phone', action: 'notify' }).rule.id;
    store.tried(other); store.switch(other, true);
    expect(() => store.more(other, { choices })).toThrow('more');
    expect(store.rule(other)?.more.choices).toBeUndefined();
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});
