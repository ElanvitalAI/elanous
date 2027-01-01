import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readRefusals } from './live.js';
import { landRepairPlan } from '../elan-organ/rx-levers-bodies.js';

test('KPI reports malformed ledger rows as unknown, not zero refusals', () => {
  const root = mkdtempSync(join(tmpdir(), 'kpi-refusals-malformed-'));
  try {
    mkdirSync(join(root, 'land-graph'));
    writeFileSync(join(root, 'land-graph', 'ledger.jsonl'), '"unknown"');
    expect(readRefusals(root, Date.parse('2026-12-22T01:00:00Z'), 60)).toBeNull();
    writeFileSync(join(root, 'land-graph', 'ledger.jsonl'), '');
    writeFileSync(join(root, 'land-graph', 'train.jsonl'), '{broken');
    expect(readRefusals(root, Date.parse('2026-12-22T01:00:00Z'), 60)).toBeNull();
    writeFileSync(join(root, 'land-graph', 'train.jsonl'), '');
    expect(readRefusals(root, Date.parse('2026-12-22T01:00:00Z'), 60)).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('KPI reads all refusal events and counts repeated decisions once per head and reason', () => {
  const root = mkdtempSync(join(tmpdir(), 'kpi-refusals-'));
  const at = '2026-12-22T00:30:00.000Z';
  try {
    mkdirSync(join(root, 'land-graph'));
    const decision = { at, event: 'decision', action: 'refuse', pr: 1, head: 'a', cls: 'conflict', why: 'first' };
    const ledger = [decision, decision, { ...decision, why: 'second' }, { ...decision, action: 'skip', cls: 'other', why: 'other' }, { at, event: 'refused', pr: 2, head: 'b', cls: 'legacy' }];
    const train = [{ at, event: 'train.parked', pr: 3, head: 'c', cls: 'held' }, { at, event: 'train.hand-verdict', pr: 4, head: 'd', verdict: 'red', cls: 'build-red' }, { at, event: 'train.hand-verdict', pr: 5, head: 'e', verdict: 'green' }];
    writeFileSync(join(root, 'land-graph', 'ledger.jsonl'), ledger.map(r => JSON.stringify(r)).join('\n'));
    writeFileSync(join(root, 'land-graph', 'train.jsonl'), train.map(r => JSON.stringify(r)).join('\n'));
    const now = Date.parse('2026-12-22T01:00:00Z');
    expect(readRefusals(root, now, 60)).toEqual([{ cls: 'conflict' }, { cls: 'conflict' }, { cls: 'other' }, { cls: 'legacy' }, { cls: 'held' }, { cls: 'build-red' }]);
    const plan = landRepairPlan({ ledger, train, repairs: [], excluded: new Map(), wake: [], churnClasses: [] }, now);
    expect(plan.classes).toEqual([['conflict', 2], ['build-red', 1], ['held', 1], ['legacy', 1], ['other', 1]]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
