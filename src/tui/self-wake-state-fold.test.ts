import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { appendDiverted, divertedFile, pendingDiverted, type DivertedEntry } from '../msg/diverted-mail.js';
import { createSelfWakeCoachFeed } from './self-wake-coach-feed.js';

const at = '2026-11-25T10:00:00.000Z';
const now = Date.parse(at);
const entry = (n: number, extra: object = {}): DivertedEntry => ({ seat: 'OP', from: 'OP', kind: 'notice', at, refs: ['causeRef:pr-1'], body: `✅ watch satisfied · pr-merged:1 · evidence ${n} · commitment c-${n} — closed done with this evidence; no reply was needed`, ...extra });
function setup(items: DivertedEntry[], accept = true) {
  const root = mkdtempSync(join(tmpdir(), 'self-wake-state-'));
  for (const item of items) appendDiverted('self-wake', item, root);
  const reasons: string[] = [];
  const feed = createSelfWakeCoachFeed({ seat: 'OP', root, now: () => now, schedule: reason => { reasons.push(reason); return accept; }, enqueuePassive: () => {}, log: () => {} });
  return { root, reasons, feed };
}
describe('self-wake cause state folding', () => {
  test('one wake carries every contiguous event, original JSONL unchanged', () => {
    const items = [entry(1), entry(2, { body: entry(2).body.replace('pr-merged:1', 'pregate-receipt:1') }), entry(3, { body: entry(3).body.replace('pr-merged:1', 'cell-status:X=green') })];
    const { root, reasons, feed } = setup(items);
    const file = divertedFile('self-wake', 'OP', root);
    const before = readFileSync(file, 'utf8');
    expect(feed.tick().wakes).toBe(1);
    expect(reasons).toHaveLength(1);
    for (const item of items) expect(reasons[0]).toContain(item.body);
    expect(readFileSync(file, 'utf8')).toBe(before);
    expect(pendingDiverted('self-wake', 'OP', root)).toHaveLength(0);
  });
  test('unknown, other cause/state, human, urgent, security and ambiguous keys remain separate', () => {
    const items = [entry(1), entry(2, { refs: [] }), entry(3, { refs: ['causeRef:pr-2'] }), entry(4, { body: entry(4).body.replace('pr-merged:1', 'unrelated:2') }), entry(5, { origin: { kind: 'human' } }), entry(6, { body: `${entry(6).body} 🚨 긴급` }), entry(7, { refs: ['causeRef:pr-1', 'security:yes'] }), entry(8, { refs: ['causeRef:pr-1', 'dedupKey:x'] })];
    const { feed, reasons } = setup(items);
    expect(feed.tick().wakes).toBe(items.length);
    expect(reasons).toEqual(items.map(e => e.body));
  });
  test('noncontiguous same-cause events fold without suppressing urgent or other-cause wakes', () => {
    const items = [entry(1), entry(2, { refs: ['causeRef:other'] }), entry(3), entry(4, { body: `${entry(4).body} 🚨 긴급` }), entry(5)];
    const { feed, reasons, root } = setup(items);
    expect(feed.tick().wakes).toBe(3);
    expect(reasons[0]).toContain(items[0]!.body);
    expect(reasons[0]).toContain(items[2]!.body);
    expect(reasons[0]).toContain(items[4]!.body);
    expect(reasons[1]).toBe(items[1]!.body);
    expect(reasons[2]).toBe(items[3]!.body);
    expect(pendingDiverted('self-wake', 'OP', root)).toHaveLength(0);
  });
  test('scheduler refusal keeps all events pending for retry', () => {
    const items = [entry(1), entry(2)];
    const { feed, root } = setup(items, false);
    expect(feed.tick().wakes).toBe(0);
    expect(pendingDiverted('self-wake', 'OP', root)).toEqual(items);
  });
  test('an intervening refused wake leaves that entry and later grouped events pending', () => {
    const items = [entry(1), entry(2, { refs: [] }), entry(3)];
    const root = mkdtempSync(join(tmpdir(), 'self-wake-state-'));
    for (const item of items) appendDiverted('self-wake', item, root);
    let calls = 0;
    const feed = createSelfWakeCoachFeed({ seat: 'OP', root, now: () => now, schedule: () => ++calls === 1, enqueuePassive: () => {}, log: () => {} });
    expect(feed.tick().wakes).toBe(1);
    expect(pendingDiverted('self-wake', 'OP', root)).toEqual(items.slice(1));
  });
  test('different due times do not fold; old unknown and urgent entries still wake', () => {
    const items = [entry(1), entry(2, { dueAt: '2026-11-25T10:10:00.000Z' }), entry(3, { at: '2026-01-01T00:00:00.000Z', refs: [] }), entry(4, { at: '2026-01-01T00:00:00.000Z', refs: ['causeRef:pr-1', 'urgent:yes'] })];
    const { feed, reasons } = setup(items);
    expect(feed.tick().wakes).toBe(4);
    expect(reasons).toEqual(items.map(e => e.body));
  });
});
