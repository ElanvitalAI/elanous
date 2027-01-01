import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTurnHoldObserver, readTurnHold, writeTurnHold } from './turn-hold.js';
import { createSeatStopDriver } from '../../tui/seat-stop-port.js';
import { createSeatControl } from '../../seat/seat-control.js';
import { simWorldScenarios } from '../../ux-sim/sim-world/supervisors/HELD-HAND-CARD-IS-SENT.js';
import type { SimWorldScenarioContext } from '../../ux-sim/sim-world/types.js';

test('existing heartbeat refreshes and clears a queued stop hold', async () => {
  const root = mkdtempSync(join(tmpdir(), 'turn-hold-'));
  try {
    let now = 100_000, queued = 1, busy = true;
    const control = createSeatControl({ checkpoint: async () => {}, exit: () => {}, migrate: () => {}, abort: () => {} });
    const driver = createSeatStopDriver({ busy: () => busy, now: () => now, control });
    const observer = createTurnHoldObserver(() => writeTurnHold(root, 'HAND-02', driver.queueHold(now, queued)), () => now);
    expect(readTurnHold(root, 'HAND-02', now)).toBeNull();
    expect(await driver.request({ requestId: 'r1', mode: 'quit' }, 's1')).toBe('waiting');
    observer.sampleNow();
    expect(readTurnHold(root, 'HAND-02', now)).toEqual({ turnHeldSource: 'queue', turnHeldSinceMs: 100_000 });
    // source: #64740 — verify the existing five-second observation boundary.
    now += 4_999;
    queued = 0;
    observer.tick();
    expect(readTurnHold(root, 'HAND-02', now)).not.toBeNull();
    now += 1;
    observer.tick();
    expect(readTurnHold(root, 'HAND-02', now)).toBeNull();
    queued = 1;
    observer.sampleNow();
    expect(readTurnHold(root, 'HAND-02', now)).toEqual({ turnHeldSource: 'queue', turnHeldSinceMs: 105_000 });
    // source: src/kit/hand-stall/turn-hold.ts — stale observations fail closed after 30 seconds.
    expect(readTurnHold(root, 'HAND-02', now + 30_001)).toBeNull();
    busy = false;
    observer.sampleNow();
    expect(readTurnHold(root, 'HAND-02', now)).toBeNull();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('supervisor scene sends one card from the observed hold', async () => {
  const root = mkdtempSync(join(tmpdir(), 'held-hand-scene-'));
  try {
    const ctx = { universeRoot: root, recorder: { event: () => {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
