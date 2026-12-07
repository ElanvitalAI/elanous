import { expect, test } from 'bun:test';
import { evaluateWindowsLowspecTrial } from './windows-lowspec-receipt.js';
import { simWorldScenarios } from './windows-lowspec-test.js';

test('records the full 16 GiB Windows journey and its maximum memory sample at the 15-minute boundary', () => {
  expect(evaluateWindowsLowspecTrial({
    source: 'live',
    platform: 'win32',
    installedRamGiB: 16,
    startedAtMs: 1000,
    events: [
      { kind: 'memory-sample', atMs: 1000, usedBytes: 2_000_000_000 },
      { kind: 'install-complete', atMs: 120_000 },
      { kind: 'wsl-ready', atMs: 300_000 },
      { kind: 'onboarding-complete', atMs: 400_000 },
      { kind: 'chat-turn-complete', atMs: 500_000 },
      { kind: 'terminal-ready', atMs: 600_000, tabId: 'first' },
      { kind: 'terminal-ready', atMs: 620_000, tabId: 'second' },
      { kind: 'memory-sample', atMs: 700_000, usedBytes: 5_000_000_000 },
      { kind: 'booth-ready', atMs: 901_000 },
      { kind: 'memory-sample', atMs: 901_000, usedBytes: 4_000_000_000 },
    ],
  })).toEqual({ ok: true, source: 'live', elapsedMs: 900_000, peakUsedBytes: 5_000_000_000 });
});

test('SimKit records the synthetic receipt and rejects incomplete or late trials', async () => {
  const [{ run }] = simWorldScenarios;
  const events = new Map<string, unknown>();
  const context = {
    recorder: { event: (name: string, data: unknown) => events.set(name, data) },
  } as unknown as Parameters<typeof run>[0];
  expect(await run(context)).toEqual({ ok: true });
  expect(events.get('desktop.windows-lowspec.receipt')).toEqual({
    ok: true, source: 'synthetic', elapsedMs: 650_000, peakUsedBytes: 6_000_000_000,
  });
  expect(events.get('desktop.windows-lowspec.rejections')).toEqual({ results: [
    { ok: false, reason: 'Expected wsl-ready, received onboarding-complete' },
    { ok: false, reason: 'Memory samples must span the trial from start through Booth Studio readiness' },
    { ok: false, reason: 'Two distinct terminal tabs must be ready' },
    { ok: false, reason: 'Journey exceeded 15 minutes' },
  ] });
});
