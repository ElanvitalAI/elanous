import { test, expect } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { refreshMain } from './main-refresh.js';
import { recordGreen } from './main-red-state.js';
import type { MainVerifier } from './main-red-kpi.js';

test('a measured verdict releases the main lock while after-work is pending', async () => {
  const root = mkdtempSync(join(tmpdir(), 'main-afterwork-')), head = 'a'.repeat(40);
  let now = new Date('2026-12-30T00:00:00Z'), checks = 0, afters = 0;
  let enter!: () => void, release!: () => void, leave!: () => void;
  const entered = new Promise<void>(r => { enter = r; });
  const waiting = new Promise<void>(r => { release = r; });
  const left = new Promise<void>(r => { leave = r; });
  const verifier = {
    ready: () => true, clock: () => now,
    gate: { tip: () => head, measured: async () => recordGreen(root, head, now) },
    check: async () => { checks++; return { rc: 0, out: 'GREEN' }; },
    onMainChecked: async () => { afters++; enter(); await waiting; leave(); },
  } as unknown as MainVerifier;
  try {
    await refreshMain(root, verifier);
    await entered;
    expect(existsSync(join(root, 'land-rail', 'main-verify.lock'))).toBe(false);
    // source: graphs/policies/main-red.yaml#period_min; move beyond the normal period.
    now = new Date('2026-12-30T01:00:00Z');
    await refreshMain(root, verifier);
    expect(checks).toBe(2);
    expect(afters).toBe(1);
  } finally {
    release(); await left;
    // Let the separate after-work lock release before removing the fixture.
    await new Promise<void>(r => setImmediate(r));
    rmSync(root, { recursive: true, force: true });
  }
});

test('after-work coalesces repeated measurements and forwards stop to the latest run', async () => {
  const root = mkdtempSync(join(tmpdir(), 'main-coalesce-'));
  let head = 'a'.repeat(40), now = new Date('2026-12-30T00:00:00Z');
  const stop = new AbortController(), seen: string[] = [], signals: (AbortSignal | undefined)[] = [];
  let enter!: () => void, release!: () => void, finished!: () => void;
  const entered = new Promise<void>(r => { enter = r; });
  const waiting = new Promise<void>(r => { release = r; });
  const done = new Promise<void>(r => { finished = r; });
  const verifier = {
    ready: () => true, clock: () => now,
    gate: { tip: () => head, measured: async (measured: string) => recordGreen(root, measured, now) },
    check: async () => ({ rc: 0, out: 'GREEN' }),
    onMainChecked: async (measured: string, _run: unknown, signal?: AbortSignal) => {
      seen.push(measured); signals.push(signal);
      if (seen.length === 1) { enter(); await waiting; } else finished();
    },
  } as unknown as MainVerifier;
  try {
    await refreshMain(root, verifier, stop.signal);
    await entered;
    head = 'b'.repeat(40); await refreshMain(root, verifier, stop.signal);
    head = 'c'.repeat(40); await refreshMain(root, verifier, stop.signal);
    expect(seen).toEqual(['a'.repeat(40)]);
    release(); await done;
    expect(seen).toEqual(['a'.repeat(40), 'c'.repeat(40)]);
    expect(signals).toEqual([stop.signal, stop.signal]);
    stop.abort();
    expect(signals[1]?.aborted).toBe(true);
  } finally {
    release();
    // Allow the lock-release continuation to finish before removing the fixture.
    await new Promise<void>(r => setImmediate(r));
    rmSync(root, { recursive: true, force: true });
  }
});
