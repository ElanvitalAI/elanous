import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  appendVmLifecycleEvent,
  loadVmLifecycleLedgerPolicy,
  projectVmLifecycleStates,
  readVmLifecycleEvents,
  renderVmLifecycleMarkdown,
} from './vm-lifecycle-ledger.js';

const BASE_NOW_MS = 1_800_000_000_000;
const dirs: string[] = [];

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tempLedger(): string {
  const d = mkdtempSync(join(tmpdir(), 'vm-lifecycle-ledger-'));
  dirs.push(d);
  return join(d, 'vm-lifecycle.jsonl');
}

describe('VM-LIFECYCLE-LEDGER', () => {
  test('loads declarative policy cleanly', () => {
    const policy = loadVmLifecycleLedgerPolicy();
    expect(policy.schema).toBe(1);
    expect(policy.requireRestartCommandOnStop).toBe(true);
    expect(policy.requireDiskPreservedFlagOnStop).toBe(true);
  });

  test('enforces restartCommand and diskPreserved on stop and persists full who/why/when history', () => {
    const ledgerPath = tempLedger();

    expect(() =>
      appendVmLifecycleEvent(ledgerPath, {
        vmId: 'vm-burst-1',
        provider: 'aws',
        action: 'stop',
        actor: 'SEAT-RES',
        reason: 'idle 30m',
        atMs: BASE_NOW_MS,
        diskPreserved: true,
      }),
    ).toThrow('requires a non-empty restartCommand');

    expect(() =>
      appendVmLifecycleEvent(ledgerPath, {
        vmId: 'vm-burst-1',
        provider: 'aws',
        action: 'stop',
        actor: 'SEAT-RES',
        reason: 'idle 30m',
        atMs: BASE_NOW_MS,
        restartCommand: 'cloud-vm start vm-burst-1',
      }),
    ).toThrow('requires explicit boolean diskPreserved');

    appendVmLifecycleEvent(ledgerPath, {
      vmId: 'vm-burst-1',
      provider: 'aws',
      action: 'start',
      actor: 'SEAT-OP',
      reason: 'gate backlog burst',
      atMs: BASE_NOW_MS,
      zone: 'ap-northeast-2a',
    });

    appendVmLifecycleEvent(ledgerPath, {
      vmId: 'vm-burst-1',
      provider: 'aws',
      action: 'stop',
      actor: 'SEAT-RES',
      reason: 'idle 30m cost save',
      atMs: BASE_NOW_MS + 3_600_000,
      restartCommand: 'eln hosts start vm-burst-1',
      diskPreserved: true,
      diskVolumeId: 'vol-abc123',
      zone: 'ap-northeast-2a',
    });

    appendVmLifecycleEvent(ledgerPath, {
      vmId: 'vm-burst-2',
      provider: 'gcp',
      action: 'start',
      actor: 'SEAT-OP',
      reason: 'release cut surge',
      atMs: BASE_NOW_MS + 60_000,
      zone: 'asia-northeast3-a',
    });

    const events = readVmLifecycleEvents(ledgerPath);
    expect(events.length).toBe(3);

    const states = projectVmLifecycleStates(events);
    expect(states.map((s) => `${s.vmId}:${s.state}:${s.diskPreserved}`)).toEqual([
      'vm-burst-1:stopped:true',
      'vm-burst-2:running:null',
    ]);
    expect(states[0]?.lastRestartCommand).toBe('eln hosts start vm-burst-1');
    expect(states[0]?.diskVolumeId).toBe('vol-abc123');
    expect(states[0]?.startCount).toBe(1);
    expect(states[0]?.stopCount).toBe(1);

    // Restarting preserves lastRestartCommand and flips state back to running
    appendVmLifecycleEvent(ledgerPath, {
      vmId: 'vm-burst-1',
      provider: 'aws',
      action: 'restart',
      actor: 'SEAT-RES',
      reason: 'queue surge',
      atMs: BASE_NOW_MS + 7_200_000,
    });
    const afterRestart = readVmLifecycleEvents(ledgerPath);
    const md = renderVmLifecycleMarkdown(afterRestart);
    expect(md).toContain('| vm-burst-1 | aws | running | SEAT-RES | queue surge | YES | `eln hosts start vm-burst-1` |');
    expect(md).toContain('Summary: total=2 · running=2 · stopped=0 · events=4');
  });
});
