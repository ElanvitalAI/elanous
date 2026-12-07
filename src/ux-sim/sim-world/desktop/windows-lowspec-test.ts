import type { SimWorldScenario } from '../types.js';
import { evaluateWindowsLowspecTrial, type WindowsLowspecTrial } from './windows-lowspec-receipt.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'DESKTOP-WIN-LOWSPEC-TEST',
  title: 'Windows 16 GiB laptop journey with a sampled memory peak',
  run: async ({ recorder }) => {
    const trial: WindowsLowspecTrial = {
      source: 'synthetic',
      platform: 'win32',
      installedRamGiB: 16,
      startedAtMs: 0,
      events: [
        { kind: 'memory-sample', atMs: 0, usedBytes: 3_000_000_000 },
        { kind: 'install-complete', atMs: 100_000 },
        { kind: 'wsl-ready', atMs: 300_000 },
        { kind: 'onboarding-complete', atMs: 450_000 },
        { kind: 'chat-turn-complete', atMs: 500_000 },
        { kind: 'terminal-ready', atMs: 550_000, tabId: 'first' },
        { kind: 'terminal-ready', atMs: 570_000, tabId: 'second' },
        { kind: 'memory-sample', atMs: 600_000, usedBytes: 6_000_000_000 },
        { kind: 'booth-ready', atMs: 650_000 },
        { kind: 'memory-sample', atMs: 650_000, usedBytes: 5_000_000_000 },
      ],
    };
    for (const event of trial.events) recorder.event('desktop.windows-lowspec.event', event);
    const receipt = evaluateWindowsLowspecTrial(trial);
    recorder.event('desktop.windows-lowspec.receipt', receipt);
    if (!receipt.ok) return { ok: false, diff: receipt.reason };
    const invalidTrials = [
      { ...trial, events: trial.events.filter(event => event.kind !== 'wsl-ready') },
      { ...trial, events: trial.events.filter(event => event.kind !== 'memory-sample') },
      { ...trial, events: trial.events.map(event => event.kind === 'terminal-ready' ? { ...event, tabId: 'same' } : event) },
      {
        ...trial,
        events: trial.events.map(event => event.atMs === 650_000 ? { ...event, atMs: 900_001 } : event),
      },
    ];
    const rejected = invalidTrials.map(evaluateWindowsLowspecTrial);
    recorder.event('desktop.windows-lowspec.rejections', { results: rejected });
    if (receipt.source !== 'synthetic' || receipt.elapsedMs !== 650_000 || receipt.peakUsedBytes !== 6_000_000_000
      || rejected.some(result => result.ok)) {
      return { ok: false, diff: 'Unexpected Windows laptop acceptance receipt' };
    }
    return { ok: true };
  },
}];
