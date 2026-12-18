import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readIntake } from '../../../kit/cos-capacity/live.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { inspectArrivals } from './op-elan-inspector.js';

const root = mkdtempSync(join(tmpdir(), 'op-inspector-'));
afterEach(() => rmSync(root, { recursive: true, force: true }));

function arrival(at: number) {
  return {
    id: `rx-${at}`, at, source: 'detection' as const, sender: 'PULSE', kind: 'idle-with-work',
    stage: 'idle_hands_with_ready_cells', prescription: 'repeated', body: 'Ready work',
  };
}

test('the third repeat narrows and the fifth stops with one durable OP card even on replay', () => {
  const results = inspectArrivals(root, [1, 2, 3, 4, 5, 5].map(arrival));
  expect(results.map(r => [r.decision, r.intervention, r.cards])).toEqual([
    ['direct', undefined, 0], ['direct', undefined, 0], ['direct', 'narrow', 0],
    ['direct', undefined, 0], ['reject', 'stop', 1], ['reject', 'stop', 0],
  ]);
  expect(results[4]?.reason).toBe('inspector-stop');
  expect(readIntake(root)).toHaveLength(5);
  const store = new MsgStore(join(root, 'msg', 'messages.db'));
  try {
    expect(store.list('OP')).toHaveLength(1);
    expect(store.findByProvenanceKey('cos-card:runaway:rx-5')).toBeTruthy();
  } finally { store.close(); }
});

test('ordinary intake stays direct and only the first overdue item cards at its deadline', () => {
  const events = [1, 600000, 600001].map(at => ({ ...arrival(at), source: 'incident' as const, kind: 'kpi-drop', prescription: undefined }));
  expect(inspectArrivals(root, events)).toEqual([
    { decision: 'direct', reason: 'over-budget', intervention: undefined, cards: 0 },
    { decision: 'direct', reason: 'over-budget', intervention: undefined, cards: 0 },
    { decision: 'direct', reason: 'over-budget', intervention: undefined, cards: 1 },
  ]);
});
