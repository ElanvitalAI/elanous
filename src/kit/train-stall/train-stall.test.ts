import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recoverStalledTrain, type StallInput } from './train-stall.js';
import { liveTrainStall, requestTrainRestart, trainStallPaths } from './live.js';

const NOW = new Date('2026-12-07T13:40:00Z');
const WINDOW = 20;
const ago = (min: number): string => new Date(NOW.getTime() - min * 60_000).toISOString();

function input(over: Partial<StallInput> = {}): StallInput & { restarts: number } {
  const box = { restarts: 0 };
  const base: StallInput = {
    now: NOW,
    stallMin: WINDOW,
    lastProgress: { at: ago(WINDOW), event: 'landing' },
    queued: 2,
    queueLock: { path: 'land-graph/train/hq-lane.queue.lk', held: false, owner: null },
    serve: { at: ago(WINDOW + 1), event: 'train.serve-done', inFlight: false },
    restart: () => { box.restarts += 1; return { at: NOW.toISOString(), event: 'landing' }; },
  };
  return { ...base, ...over, get restarts() { return box.restarts; } };
}

describe('HOMEOSTASIS-MEASURE-TO-ACTION-1 stalled landing train', () => {
  test('a window-long stall checks the queue lock and serve event, then restarts silently', () => {
    const world = input();
    const out = recoverStalledTrain(world);
    expect(out.stalled).toBe(true);
    expect(out.restarted).toBe(true);
    expect(out.receipts.map(r => r.kind)).toEqual(['queue-lock', 'serve-event', 'restart']);
    expect(out.receipts[2]!.line).toContain('silent');
    expect(world.restarts).toBe(1);
    expect(out.receipts.every(r => !/mail|notify/u.test(r.line))).toBe(true);
  });

  test('progress inside the window, or an empty queue, is not a stall', () => {
    expect(recoverStalledTrain(input({ lastProgress: { at: ago(WINDOW - 1), event: 'landed' } })).restarted).toBe(false);
    expect(recoverStalledTrain(input({ queued: 0 })).receipts).toEqual([]);
  });

  test('a serve loop that is still moving is checked and left alone', () => {
    const out = recoverStalledTrain(input({ serve: { at: ago(2), event: 'train.serve-done', inFlight: true } }));
    expect(out.receipts.map(r => r.kind)).toEqual(['queue-lock', 'serve-event']);
    expect(out.restarted).toBe(false);
    expect(out.held).toBe('serve loop still moving');
  });

  test('an unreadable check closes the restart', () => {
    expect(recoverStalledTrain(input({ queueLock: null })).held).toBe('queue lock unreadable');
    const held = recoverStalledTrain(input({ queueLock: { path: 'q.lk', held: true, owner: null } }));
    expect(held.receipts.map(r => r.kind)).toEqual(['queue-lock']);
    expect(held.restarted).toBe(false);
  });

  test('a recent serve event that is not in flight is still movement — no restart', () => {
    const out = recoverStalledTrain(input({ serve: { at: ago(3), event: 'train.serve-done', inFlight: false } }));
    expect(out.restarted).toBe(false);
    expect(out.held).toBe('serve loop still moving');
  });

  test('an unreadable serve time holds the restart (NaN never passes)', () => {
    const world = input({ serve: { at: 'not-a-date', event: 'train.serve-done', inFlight: false } });
    const out = recoverStalledTrain(world);
    expect(out.restarted).toBe(false);
    expect(out.held).toBe('serve event time unreadable');
    expect(world.restarts).toBe(0);
  });

  test('no progress row (or an unreadable one) holds — absence is not 20 minutes of stall', () => {
    const none = input({ lastProgress: null });
    expect(recoverStalledTrain(none).held).toBe('no progress row to measure the stall from');
    expect(none.restarts).toBe(0);
    const bad = input({ lastProgress: { at: 'garbage', event: 'landed' } });
    expect(recoverStalledTrain(bad).held).toBe('progress time unreadable');
    expect(bad.restarts).toBe(0);
  });

  test('a restart that only records a request does not claim progress', () => {
    const out = recoverStalledTrain(input({ restart: () => null }));
    expect(out.restarted).toBe(false);
    expect(out.receipts.map(r => r.kind)).toEqual(['queue-lock', 'serve-event', 'restart']);
    expect(out.receipts[2]!.line).toContain('requested');
  });
});

describe('HOMEOSTASIS-MEASURE-TO-ACTION-1 live edges (temp state root · no process is touched)', () => {
  function root(): string {
    const r = mkdtempSync(join(tmpdir(), 'train-stall-'));
    mkdirSync(join(r, 'land-graph', 'train'), { recursive: true });
    return r;
  }
  const env = {} as NodeJS.ProcessEnv;

  test('reads the newest landing row, the queue, and the newest serve event from the real files', () => {
    const r = root();
    const paths = trainStallPaths(r, env);
    writeFileSync(paths.ledger, [
      JSON.stringify({ at: ago(40), pr: 1, head: 'a', mode: 'live', event: 'landed' }),
      JSON.stringify({ at: ago(25), pr: 2, head: 'b', mode: 'live', event: 'landing' }),
      JSON.stringify({ at: ago(1), pr: 3, head: 'c', mode: 'live', event: 'landed', synthetic: true }),
      JSON.stringify({ at: ago(1), pr: 4, head: 'd', mode: 'live', event: 'refused' }),
    ].join('\n') + '\n');
    writeFileSync(paths.queue, '101|a\n102|b\n');
    writeFileSync(paths.trainLedger, JSON.stringify({ at: ago(30), event: 'train.serve-done' }) + '\n');
    const s = liveTrainStall(r, paths);
    expect(s.lastProgress).toEqual({ at: ago(25), event: 'landing' });
    expect(s.queued).toBe(2);
    expect(s.serve).toEqual({ at: ago(30), event: 'train.serve-done', inFlight: false });
    expect(s.queueLock).toEqual({ path: paths.queueLock, held: false, owner: null });
  });

  test('missing ledgers read as null (the kit then holds) · the restart is one request row, no progress claimed', () => {
    const r = root();
    const paths = trainStallPaths(r, env);
    writeFileSync(paths.queue, '101|a\n');
    const s = liveTrainStall(r, paths);
    expect(s.lastProgress).toBeNull();
    expect(s.serve).toBeNull();
    expect(recoverStalledTrain({ ...s, now: NOW, stallMin: WINDOW, restart: () => requestTrainRestart(r, NOW, paths) }).held)
      .toBe('no progress row to measure the stall from');
    expect(requestTrainRestart(r, NOW, paths)).toBeNull();
    const rows = readFileSync(paths.trainLedger, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    expect(rows).toHaveLength(1);
    expect(rows[0].event).toBe('train.stall-restart-request');
  });
});
