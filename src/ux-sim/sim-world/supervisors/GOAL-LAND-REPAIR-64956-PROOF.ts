import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { refreshMain } from '../../../land-graph/train/main-refresh.js';
import { recordGreen } from '../../../land-graph/train/main-red-state.js';
import type { MainVerifier } from '../../../land-graph/train/main-red-kpi.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64956-PROOF',
  title: 'Main checks and coalesced after-work keep their separate locks',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'state');
    let head = 'a'.repeat(40), checks = 0;
    const now = new Date('2026-12-30T00:00:00Z'), stop = new AbortController();
    const seen: string[] = [], locks: boolean[] = [], signals: (AbortSignal | undefined)[] = [];
    let enter!: () => void, release!: () => void, finish!: () => void;
    const entered = new Promise<void>(r => { enter = r; });
    const waiting = new Promise<void>(r => { release = r; });
    const finished = new Promise<void>(r => { finish = r; });
    const verifier = {
      ready: () => true, clock: () => now,
      gate: { tip: () => head, measured: async (value: string) => recordGreen(root, value, now) },
      check: async () => { checks++; return { rc: 0, out: 'GREEN' }; },
      onMainChecked: async (value: string, _run: unknown, signal?: AbortSignal) => {
        seen.push(value); signals.push(signal);
        locks.push(existsSync(join(root, 'land-rail', 'main-afterwork.lock')));
        if (seen.length === 1) { enter(); await waiting; } else finish();
      },
    } as unknown as MainVerifier;
    try {
      await refreshMain(root, verifier, stop.signal);
      await entered;
      assert.equal(existsSync(join(root, 'land-rail', 'main-verify.lock')), false);
      head = 'b'.repeat(40); await refreshMain(root, verifier, stop.signal);
      head = 'c'.repeat(40); await refreshMain(root, verifier, stop.signal);
      assert.equal(checks, 3);
      assert.deepEqual(seen, ['a'.repeat(40)]);
      release(); await finished;
      assert.deepEqual(seen, ['a'.repeat(40), 'c'.repeat(40)]);
      assert.deepEqual(locks, [true, true]);
      assert.deepEqual(signals, [stop.signal, stop.signal]);
      stop.abort();
      assert.equal(signals[1]?.aborted, true);
      ctx.recorder.event('main-afterwork-repair', { checks, afterworks: seen.length, separateLock: locks.every(Boolean) });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(String(error));
    } finally {
      release();
      // Let the real after-work lock release before the universe is removed.
      await new Promise<void>(r => setImmediate(r));
    }
  },
}];
