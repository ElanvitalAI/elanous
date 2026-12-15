// TUI-MODEL-SWITCH-EASY — when a newer seat-ledger model (e.g. `eln seat model TSEAT grok` from outside) replaces the model the
// person chose with /model, the next turn boundary applies it (newest wins) and the TUI says so once instead of swapping silently.
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeSeatModelDesired } from '../seat/seat-model-desired.js';
import { _resetSeatModelConvergeForTest, convergeSeatModelForSession, takeSeatModelNotice } from './seat-model-converge.js';

let root = '';
afterEach(() => { _resetSeatModelConvergeForTest(); if (root) rmSync(root, { recursive: true, force: true }); root = ''; });

test('a seat-ledger model replacing the session model leaves one notice; an unchanged or same model leaves none', async () => {
  root = mkdtempSync(join(tmpdir(), 'seat-model-notice-'));
  const written = writeSeatModelDesired({ stateRoot: root, seat: 'TSEAT', model: 'grok', by: 'KING', reason: 'test' });
  if (!written.ok) throw new Error(written.message);
  let selected: { provider: string; model: string } | undefined;
  const deps = (current: string) => ({ seat: 'TSEAT', stateRoot: root, instanceRoot: root, preflight: async () => null,
    select: (_sid: string, selection: { provider: string; model: string }) => { selected = selection; },
    current: () => ({ provider: 'openai-codex', model: current }) });
  expect((await convergeSeatModelForSession('s1', deps('gpt-6-luna'))).kind).toBe('applied');
  expect(selected).toEqual({ provider: 'grok', model: 'grok-4.7' });
  expect(takeSeatModelNotice('s1')).toBe('Seat TSEAT model → grok-4.7 (set by KING · rev 1) — the newest seat model wins · /model <name> to choose again');
  expect(takeSeatModelNotice('s1')).toBeNull(); // said once
  expect((await convergeSeatModelForSession('s2', deps('grok-4.7'))).kind).toBe('applied');
  expect(takeSeatModelNotice('s2')).toBeNull(); // it already ran that model
});
