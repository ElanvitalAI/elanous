import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('Codex hand scene records the observed failed-delivery reassignment gap', async () => {
  const root = mkdtempSync(join(tmpdir(), 'codex-hand-scene-'));
  try {
    const result = await runSimWorlds({ worldId: 'hands', only: 'CODEX-HAND-TURN-STOP', engine: 'both', seed: 1,
      stateRoot: root, runId: 'codex-hand-turn-stop-test', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios).toHaveLength(2);
    for (const row of result.scenarios) {
      expect(row).toMatchObject({ scenario: 'CODEX-HAND-TURN-STOP', actual: 'fail', verdict: 'xfail',
        observedReason: 'three failed continuations do not trigger DSP reassignment',
        diffFirstLine: 'expected DSP reassignment after 3 failed sends; observed []' });
      const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      const continuation = events.find(event => event.kind === 'codex-continuations');
      expect(continuation.data.cards).toEqual([]);
      expect(continuation.data.sends).toHaveLength(3);
      for (const send of continuation.data.sends) {
        expect(send.address).toBe('sim:w/t/codex');
        expect(send.text).toContain('CELL-A');
      }
      expect(events.filter(event => event.kind === 'hand-stall-receipt').map(event => ({
        at: event.data.at, action: event.data.action, ok: event.data.ok, line: event.data.line,
      }))).toEqual([
        { at: '2026-12-02T16:47:00.000Z', action: 'retarget-hand', ok: false, line: 'simulated delivery failure' },
        { at: '2026-12-02T16:57:00.000Z', action: 'retarget-hand', ok: false, line: 'simulated delivery failure' },
        { at: '2026-12-02T17:07:00.000Z', action: 'retarget-hand', ok: false, line: 'simulated delivery failure' },
      ]);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
