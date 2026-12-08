import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runLargeInput, type IdentityProbe } from './seat-identity-large-input.js';

test('the large-input edge records the real identity and fails on missing or timed-out readback', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sim-seat-identity-'));
  try {
    const events: Array<{ kind: string; data: unknown }> = [];
    const recorder = { event: (kind: string, data?: Readonly<Record<string, unknown>>) => events.push({ kind, data }) };
    expect(await runLargeInput(root, recorder)).toEqual({ ok: true });
    expect(events).toEqual([
      { kind: 'seat-identity:input', data: { inputBytes: 262144 } },
      { kind: 'seat-identity:result', data: {
        inputBytes: 262144,
        identity: { seat: 'SIM-LARGE-INPUT', source: 'cwd:seats' },
        seatStateExists: false,
        status: 'completed',
      } },
    ]);
    const failures: Array<[IdentityProbe, string, string]> = [
      [async () => ({ status: 'completed', identity: null }), 'completed', 'identity-not-observed'],
      [async () => ({ status: 'timed-out' }), 'timed-out', 'timed-out'],
    ];
    for (const [probe, status, reason] of failures) {
      events.length = 0;
      expect(await runLargeInput(root, recorder, probe)).toMatchObject({ ok: false, reason });
      expect(events.at(-1)).toEqual({ kind: 'seat-identity:result', data: {
        inputBytes: 262144, identity: null, seatStateExists: false, status,
      } });
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
