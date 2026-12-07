import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

export type WindowsLowspecEvent = { atMs: number } & (
  | { kind: 'install-complete' }
  | { kind: 'wsl-ready' }
  | { kind: 'onboarding-complete' }
  | { kind: 'chat-turn-complete' }
  | { kind: 'terminal-ready'; tabId: string }
  | { kind: 'booth-ready' }
  | { kind: 'memory-sample'; usedBytes: number }
);

export interface WindowsLowspecTrial {
  source: 'live' | 'synthetic';
  platform: string;
  installedRamGiB: number;
  startedAtMs: number;
  events: readonly WindowsLowspecEvent[];
}

export type WindowsLowspecReceipt =
  | { ok: true; source: WindowsLowspecTrial['source']; elapsedMs: number; peakUsedBytes: number }
  | { ok: false; reason: string };

const JOURNEY = [
  'install-complete', 'wsl-ready', 'onboarding-complete', 'chat-turn-complete',
  'terminal-ready', 'terminal-ready', 'booth-ready',
] as const;
const policy = parse(readFileSync(
  new URL('../../../../graphs/policies/desktop-windows-lowspec.yaml', import.meta.url), 'utf8',
)) as { maxElapsedMs: number; installedRamGiB: number };

export function evaluateWindowsLowspecTrial(trial: WindowsLowspecTrial): WindowsLowspecReceipt {
  const reject = (reason: string): WindowsLowspecReceipt => ({ ok: false, reason });
  if (trial.source !== 'live' && trial.source !== 'synthetic') return reject('Missing evidence source');
  if (trial.platform !== 'win32' || trial.installedRamGiB !== policy.installedRamGiB) {
    return reject('A Windows laptop with 16 GiB of installed RAM is required');
  }
  if (!Number.isSafeInteger(trial.startedAtMs) || trial.startedAtMs < 0 || !Array.isArray(trial.events)) {
    return reject('Missing trial start or event log');
  }

  let previousAtMs = trial.startedAtMs;
  let peakUsedBytes = 0;
  let nextStep = 0;
  let finishedAtMs = trial.startedAtMs;
  let firstSampleAtMs: number | undefined;
  let lastSampleAtMs: number | undefined;
  const tabs = new Set<string>();

  for (const event of trial.events as readonly WindowsLowspecEvent[]) {
    if (!event || !Number.isSafeInteger(event.atMs) || event.atMs < previousAtMs) {
      return reject('Events must have chronological millisecond timestamps');
    }
    previousAtMs = event.atMs;
    if (event.kind === 'memory-sample') {
      if (!Number.isSafeInteger(event.usedBytes) || event.usedBytes <= 0
        || event.usedBytes > policy.installedRamGiB * 1024 ** 3) {
        return reject('Invalid whole-system physical memory sample');
      }
      firstSampleAtMs ??= event.atMs;
      lastSampleAtMs = event.atMs;
      peakUsedBytes = Math.max(peakUsedBytes, event.usedBytes);
      continue;
    }
    if (event.kind !== JOURNEY[nextStep]) {
      return reject(`Expected ${JOURNEY[nextStep] ?? 'end of journey'}, received ${event.kind}`);
    }
    if (event.kind === 'terminal-ready') {
      if (typeof event.tabId !== 'string' || !event.tabId.trim() || tabs.has(event.tabId.trim())) {
        return reject('Two distinct terminal tabs must be ready');
      }
      tabs.add(event.tabId.trim());
    }
    nextStep++;
    finishedAtMs = event.atMs;
  }

  if (nextStep !== JOURNEY.length) return reject(`Missing step: ${JOURNEY[nextStep]}`);
  const elapsedMs = finishedAtMs - trial.startedAtMs;
  if (elapsedMs > policy.maxElapsedMs) return reject('Journey exceeded 15 minutes');
  if (firstSampleAtMs !== trial.startedAtMs || lastSampleAtMs !== finishedAtMs || previousAtMs !== finishedAtMs) {
    return reject('Memory samples must span the trial from start through Booth Studio readiness');
  }
  return { ok: true, source: trial.source, elapsedMs, peakUsedBytes };
}

if (import.meta.main) {
  try {
    const input = process.argv[2];
    if (!input) throw new Error('Provide a Windows low-spec trial JSON file');
    const trial = await Bun.file(input).json() as WindowsLowspecTrial;
    const receipt = evaluateWindowsLowspecTrial(trial);
    console.log(JSON.stringify(receipt));
    if (!receipt.ok) process.exitCode = 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
