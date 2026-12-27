import { expect, test } from 'bun:test';
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emptyFleet, loadSpotPolicy, observeWarmReserve, type SpotWorker } from './spot-workers.js';

test('warm reserve uses unique recent placements and measured launch-to-first-goal, respecting seat and policy caps', () => {
  const dir = mkdtempSync(join(tmpdir(), 'warm-count-'));
  try {
    const now = new Date('2026-12-26T01:00:00Z'), p = loadSpotPolicy();
    const event = (ts: string, goals: string[], host = 'local') => appendFileSync(join(dir, 'events.jsonl'), JSON.stringify({ kind: 'placed', ts, host, goals }) + '\n');
    event('2026-12-26T00:50:00Z', Array.from({ length: 60 }, (_, i) => `g${i}`));
    event('2026-12-26T00:55:00Z', ['g1', 'g2']);
    event('2026-12-25T23:59:59Z', ['old']);
    event('2026-12-26T01:00:01Z', ['future']);
    event('2026-12-26T00:12:00Z', ['old-spot-goal'], 'spot');
    const fleet = emptyFleet();
    fleet.workers.push({ host: 'spot', market: 'spot', launchedAt: '2026-12-26T00:00:00Z' } as SpotWorker);
    const wide = { ...p, demand: { ...p.demand, slotsPerWorker: 3 } };
    expect(observeWarmReserve(dir, fleet, wide, now, 50)).toMatchObject({ placedLastHour: 61, firstGoalMin: 12, workers: 4 });
    expect(observeWarmReserve(dir, fleet, wide, now, 3)?.workers).toBe(4);
    expect(observeWarmReserve(dir, fleet, { ...wide, demand: { ...wide.demand, warmReserveMax: 0 } }, now, 50)?.workers).toBe(0);
    expect(observeWarmReserve(dir, fleet, wide, now, 0)).toBeUndefined();
    expect(observeWarmReserve(dir, fleet, wide, new Date(+now + 61 * 60_000), 50)?.workers).toBe(0);
    writeFileSync(join(dir, 'events.jsonl'), '{bad\n');
    expect(observeWarmReserve(dir, fleet, wide, now, 50)).toBeUndefined();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('warm reserve counts unreadable timestamps without losing valid placements', () => {
  const dir = mkdtempSync(join(tmpdir(), 'warm-invalid-time-'));
  try {
    writeFileSync(join(dir, 'events.jsonl'), [
      JSON.stringify({ kind: 'placed', ts: '2026-12-26T00:55:00Z', host: 'spot', goals: ['good'] }),
      JSON.stringify({ kind: 'placed', ts: 'not-a-date', host: 'spot', goals: ['bad'] }),
    ].join('\n') + '\n');
    const result = observeWarmReserve(dir, emptyFleet(), loadSpotPolicy(), new Date('2026-12-26T01:00:00Z'), 10);
    expect(result).toMatchObject({ placedLastHour: 1, skippedRows: 1 });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('warm reserve treats an empty event log as unknown rather than zero demand', () => {
  const dir = mkdtempSync(join(tmpdir(), 'warm-empty-'));
  try {
    writeFileSync(join(dir, 'events.jsonl'), '');
    expect(observeWarmReserve(dir, emptyFleet(), loadSpotPolicy(), new Date('2026-12-26T01:00:00Z'), 10)).toBeUndefined();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('warm reserve reads a bounded tail and skips a torn row without losing valid placements', () => {
  const dir = mkdtempSync(join(tmpdir(), 'warm-tail-'));
  try {
    const path = join(dir, 'events.jsonl');
    const old = JSON.stringify({ kind: 'placed', ts: '2026-12-25T22:00:00Z', host: 'old', goals: ['old'] }) + '\n';
    writeFileSync(path, old.repeat(4000));
    appendFileSync(path, JSON.stringify({ kind: 'placed', ts: '2026-12-26T00:55:00Z', host: 'spot', goals: ['new'] }) + '\n{"torn":');
    const fleet = emptyFleet();
    fleet.workers.push({ host: 'spot', market: 'spot', launchedAt: '2026-12-26T00:45:00Z' } as SpotWorker);
    const result = observeWarmReserve(dir, fleet, loadSpotPolicy(), new Date('2026-12-26T01:00:00Z'), 10);
    expect(result).toMatchObject({ placedLastHour: 1, firstGoalMin: 10, skippedRows: 1 });
    expect(result!.bytesRead).toBeLessThan(100_000);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
