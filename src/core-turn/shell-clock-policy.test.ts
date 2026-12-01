import { describe, expect, test } from 'bun:test';
import { createShellClockPolicy } from './capsule-policy.js';

const decide = (config: () => unknown, requestedBackground = false) => createShellClockPolicy(config, 60_000).decide({ tool: 'RunShell', kind: 'shell', requestedBackground });
describe('shared shell clock policy', () => {
  test('shell cap and never-detach settings', () => {
    expect(decide(() => ({ shellSyncCapMs: 42 })).syncCapMs).toBe(42);
    expect(decide(() => ({ shellSyncCapMs: 0 })).syncCapMs).toBe(Infinity);
    expect(decide(() => ({ syncCapMs: 0, shellSyncCapMs: 42 })).syncCapMs).toBe(Infinity);
    expect(decide(() => ({ syncCapMs: 0 }), true).mode).toBe('detach');
  });
  test('invalid config and read errors fall back', () => {
    expect(decide(() => ({ shellSyncCapMs: -1 })).syncCapMs).toBe(60_000);
    expect(decide(() => { throw new Error('unavailable'); }).syncCapMs).toBe(60_000);
  });
});
