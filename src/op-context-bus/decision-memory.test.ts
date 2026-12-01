import { afterEach, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { busAck, busFile, busPost, readBus } from './bus.js';
import { busDecisionSource, busDecisionSources } from './decision-memory.js';
import { listSeatMemories, seatMemoryDir } from '../seat-memory/seat-memory.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
test('OP decision becomes one durable card after ack and repeated post', () => {
  const root = mkdtempSync(join(tmpdir(), 'bus-card-')); roots.push(root);
  const input = { type: 'decision' as const, from: 'OP', body: '\u{1F451} MK 는 문서 칸만', refs: ['decision:sim-bus-1'] };
  const first = busPost(root, input, { space: 'HQ', now: 1000 });
  if (first.kind === 'posted') busAck(root, first.entry.id, 'OP', { space: 'HQ', now: 2000 });
  busPost(root, input, { space: 'HQ', now: 61000 });
  const cards = listSeatMemories(seatMemoryDir('OP', join(root, 'elanous', 'memory')));
  expect(cards.filter(c => c.body.includes('decision:sim-bus-1'))).toHaveLength(1);
});
test('memory persistence failure rejects the decision before bus append', () => {
  const root = mkdtempSync(join(tmpdir(), 'bus-card-')); roots.push(root);
  mkdirSync(join(root, 'elanous'), { recursive: true });
  writeFileSync(join(root, 'elanous', 'memory'), 'not a directory');
  expect(() => busPost(root, { type: 'decision', from: 'OP', body: 'decision', refs: ['decision:failure'] }, { space: 'HQ' })).toThrow();
  expect(readBus(root, 'HQ')).toHaveLength(0);
});
test('a different decision about the same ref stays a distinct card', () => {
  const root = mkdtempSync(join(tmpdir(), 'bus-card-')); roots.push(root);
  for (const body of ['\u{1F451} MK 는 문서 칸만', '\u{1F451} MK 는 구현 칸도'])
    busPost(root, { type: 'decision', from: 'OP', body, refs: ['decision:one'] }, { space: 'HQ' });
  expect(listSeatMemories(seatMemoryDir('OP', join(root, 'elanous', 'memory')))).toHaveLength(2);
});

const opCards = (root: string) => listSeatMemories(seatMemoryDir('OP', join(root, 'elanous', 'memory')));

test('an OP decision in the default OP space and in another space each becomes a card (not HQ only)', () => {
  const root = mkdtempSync(join(tmpdir(), 'bus-card-')); roots.push(root);
  const a = busPost(root, { type: 'decision', from: 'OP', body: 'default space decision', refs: ['decision:op-space'] });
  const b = busPost(root, { type: 'decision', from: 'OP', body: 'MK space decision', refs: ['decision:mk-space'] }, { space: 'MK' });
  expect(a.kind).toBe('posted'); expect(b.kind).toBe('posted');
  const cards = opCards(root);
  expect(cards).toHaveLength(2);
  if (a.kind === 'posted') expect(cards.find(c => c.body.includes('decision:op-space'))?.body).toContain(busDecisionSource('OP', a.entry.id));
  if (b.kind === 'posted') expect(cards.find(c => c.body.includes('decision:mk-space'))?.body).toContain(busDecisionSource('MK', b.entry.id));
});

test('the card keeps the bus space and entry id of every post of the same decision', () => {
  const root = mkdtempSync(join(tmpdir(), 'bus-card-')); roots.push(root);
  const input = { type: 'decision' as const, from: 'OP', body: 'same decision', refs: ['decision:x'] };
  const first = busPost(root, input, { space: 'HQ', now: 1000 });
  const second = busPost(root, input, { space: 'OP', now: 2000 });
  if (first.kind !== 'posted' || second.kind !== 'posted') throw new Error('expected two posts');
  const cards = opCards(root);
  expect(cards).toHaveLength(1);
  expect(busDecisionSources(cards[0]!.body)).toEqual([busDecisionSource('HQ', first.entry.id), busDecisionSource('OP', second.entry.id)]);
  // Each source resolves to the real bus row.
  expect(readBus(root, 'HQ').some(i => i.id === first.entry.id)).toBe(true);
  expect(readBus(root, 'OP').some(i => i.id === second.entry.id)).toBe(true);
});

const canDenyWrite = typeof process.getuid !== 'function' || process.getuid() !== 0;

test.skipIf(!canDenyWrite)('a failed bus append leaves no new card (created card removed)', () => {
  const root = mkdtempSync(join(tmpdir(), 'bus-card-')); roots.push(root);
  busPost(root, { type: 'status', from: 'OP', body: 'seed' }, { space: 'HQ' });
  chmodSync(busFile(root, 'HQ'), 0o444);
  try {
    expect(() => busPost(root, { type: 'decision', from: 'OP', body: 'never posted', refs: ['decision:append-fail'] }, { space: 'HQ' })).toThrow();
  } finally { chmodSync(busFile(root, 'HQ'), 0o644); }
  expect(readBus(root, 'HQ').filter(i => i.type === 'decision')).toHaveLength(0);
  expect(opCards(root).filter(c => c.body.includes('decision:append-fail'))).toHaveLength(0);
});

test.skipIf(!canDenyWrite)('a failed append of a repeat restores the card to its posted sources', () => {
  const root = mkdtempSync(join(tmpdir(), 'bus-card-')); roots.push(root);
  const input = { type: 'decision' as const, from: 'OP', body: 'posted once', refs: ['decision:restore'] };
  const first = busPost(root, input, { space: 'HQ' });
  if (first.kind !== 'posted') throw new Error('expected a post');
  busPost(root, { type: 'status', from: 'OP', body: 'seed' }, { space: 'OP' });
  chmodSync(busFile(root, 'OP'), 0o444);
  try { expect(() => busPost(root, input, { space: 'OP' })).toThrow(); }
  finally { chmodSync(busFile(root, 'OP'), 0o644); }
  const cards = opCards(root);
  expect(cards).toHaveLength(1);
  expect(busDecisionSources(cards[0]!.body)).toEqual([busDecisionSource('HQ', first.entry.id)]);
});
