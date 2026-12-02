import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { debug } from '../../debug/log.js';
import { recordFailureEvent } from '../../self-implement/heal-intake.js';
import {
  SUPERVISOR_SIGNAL_TYPES,
  buildSignalDedupeKey,
  emitSignal,
  failureEventToSignalInput,
  isSupervisorSignalType,
  mapLegacySignalName,
  readSignals,
} from './signals.js';

describe('SUPERVISOR-SIGNAL-V1 (sig/v1 vocabulary, dedupe folding, ledger, heal-intake adapter)', () => {
  test('declares the unified §2 signal vocabulary and maps legacy signals cleanly', () => {
    expect(SUPERVISOR_SIGNAL_TYPES.length).toBe(20);
    expect(isSupervisorSignalType('run.failed')).toBe(true);
    expect(isSupervisorSignalType('gate.failed')).toBe(true);
    expect(isSupervisorSignalType('supervisor.edit.refused')).toBe(true);
    expect(isSupervisorSignalType('unknown.signal')).toBe(false);

    expect(mapLegacySignalName('harness-run')).toBe('run.failed');
    expect(mapLegacySignalName('run-supervisor-wait-streak')).toBe('run.stalled');
    expect(mapLegacySignalName('review-loop-breaker')).toBe('run.looping');
    expect(mapLegacySignalName('gate.verdict')).toBe('gate.failed');
    expect(mapLegacySignalName('r5-cap')).toBe('review.capped');
    expect(mapLegacySignalName('scope-escape')).toBe('scope.escaped');
    expect(mapLegacySignalName('pod-vanished')).toBe('host.lost');
    expect(mapLegacySignalName('guardian.credential-expiry')).toBe('cred.expiring');
    expect(mapLegacySignalName('tick-peer-edit-refused')).toBe('supervisor.edit.refused');
    expect(mapLegacySignalName('custom-failure', 'loop-tick')).toBe('loop.tick.failed');
  });

  test('emitSignal persists sig/v1 ledger, folds matching dedupeKey within window, and logs under signal.<type>', () => {
    const root = mkdtempSync(join(tmpdir(), 'sup-signal-v1-'));
    const logged: Array<{ category: string; event: string; data: unknown }> = [];
    const unregister = debug.registerSink({
      name: 'signals-test-sink',
      emit: (entry) => {
        if (entry.category.startsWith('signal.')) {
          logged.push({ category: entry.category, event: entry.event, data: entry.data });
        }
      },
    });
    try {
      const first = emitSignal(
        {
          type: 'gate.failed',
          subject: { kind: 'release', id: '0.4.12' },
          severity: 'red',
          evidenceRef: 'gate/shard-3.log',
          source: 'loop:rla@1',
          signature: 'shard-3-timeout',
          at: '2026-12-02T01:00:00.000Z',
        },
        { stateRoot: root },
      );
      expect(first.folded).toBe(false);
      expect(first.signal.schema).toBe('sig/v1');
      expect(first.signal.count).toBe(1);
      expect(first.signal.dedupeKey).toBe(buildSignalDedupeKey('gate.failed', '0.4.12', 'shard-3-timeout'));

      const second = emitSignal(
        {
          type: 'gate.failed',
          subject: { kind: 'release', id: '0.4.12' },
          severity: 'red',
          evidenceRef: 'gate/shard-3-retry.log',
          source: 'loop:rla@1',
          signature: 'shard-3-timeout',
          at: '2026-12-02T01:15:00.000Z',
        },
        { stateRoot: root },
      );
      expect(second.folded).toBe(true);
      expect(second.signal.count).toBe(2);
      expect(second.signal.firstSeen).toBe('2026-12-02T01:00:00.000Z');
      expect(second.signal.lastSeen).toBe('2026-12-02T01:15:00.000Z');

      const stored = readSignals({ stateRoot: root, date: '2026-12-02', type: 'gate.failed' });
      expect(stored).toHaveLength(1);
      expect(stored[0]?.count).toBe(2);
      expect(logged.map((row) => `${row.category}:${row.event}`)).toEqual([
        'signal.gate.failed:emitted',
        'signal.gate.failed:folded',
      ]);
    } finally {
      unregister();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('recordFailureEvent adapts legacy FailureEvent into sig/v1 signal ledger cleanly', () => {
    const root = mkdtempSync(join(tmpdir(), 'sup-signal-adapter-'));
    try {
      const event = {
        source: 'harness-run' as const,
        kind: 'scope-escape',
        ref: 'run-abc-123',
        summary: 'touched file outside declared target',
        at: '2026-12-02T02:30:00.000Z',
      };
      const adapted = failureEventToSignalInput(event);
      expect(adapted.type).toBe('scope.escaped');
      expect(adapted.subject).toEqual({ kind: 'run', id: 'run-abc-123' });

      const first = recordFailureEvent(event, root, async () => undefined);
      expect(first.folded).toBe(false);
      const repeat = recordFailureEvent(
        { ...event, at: '2026-12-02T02:45:00.000Z' },
        root,
        async () => undefined,
      );
      expect(repeat.folded).toBe(true);

      const stored = readSignals({ stateRoot: root, date: '2026-12-02' });
      expect(stored).toHaveLength(1);
      expect(stored[0]?.type).toBe('scope.escaped');
      expect(stored[0]?.count).toBe(2);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
