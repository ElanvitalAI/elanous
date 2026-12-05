// ELN-TUI-TYPING-LATENCY — the merge shortcut for an appended store tail gives exactly the full merge's rows.
import { expect, test } from 'bun:test';
import type { SerializedMessage } from '../../session/index.js';
import { displayRowsAfterReload, mergeDisplayAfterCompact } from './compact-display.js';

const row = (role: 'user' | 'assistant' | 'system', content: string, ts: string): SerializedMessage =>
  ({ role, content, ts } as SerializedMessage);

test('compacted session: an appended tail merges to the same rows as a full merge, earlier objects kept', () => {
  const shown = [row('user', 'q1 long original text', 't1'), row('assistant', 'a1', 't2'), row('user', 'q2', 't3')];
  const store = [row('system', '<context_summary>s</context_summary>', 't0'), row('user', 'q1', 't1'), row('user', 'q2', 't3')];
  const first = mergeDisplayAfterCompact(shown, store);
  expect(first.rows.map((r) => r.content)).toEqual(['q1 long original text', 'a1', 'q2']);
  const grown = [...store, row('assistant', 'a2', 't4'), row('user', 'q3', 't5')];
  const fast = mergeDisplayAfterCompact(first.rows, grown);
  const full = mergeDisplayAfterCompact([...first.rows], grown); // a copy: never the shortcut
  expect(fast).toEqual(full);
  expect(fast.rows.map((r) => r.content)).toEqual(['q1 long original text', 'a1', 'q2', 'a2', 'q3']);
  expect(fast.keptMissing).toBe(1);
  expect(fast.compactionPoint).toBe(2);
  expect(fast.rows[0]).toBe(first.rows[0]!);
});

test('a tail row whose id is already on screen takes the full merge (the stored version replaces it in place)', () => {
  const shown = [row('user', 'q1', 't1'), row('assistant', 'partial', 't2')];
  const store = [row('user', 'q1', 't1')];
  const first = mergeDisplayAfterCompact(shown, store);
  const grown = [...store, row('assistant', 'partial answer completed', 't2')];
  const merged = mergeDisplayAfterCompact(first.rows, grown);
  expect(merged.rows.map((r) => r.content)).toEqual(['q1', 'partial answer completed']);
});

test('a reload that is not an extension of the previous one (rewritten rows) takes the full merge', () => {
  const shown = [row('user', 'q1', 't1')];
  const store = [row('user', 'q1', 't1')];
  const first = mergeDisplayAfterCompact(shown, store);
  const rewritten = [row('user', 'q1', 't1'), row('assistant', 'a1', 't2')]; // fresh objects (full store read)
  expect(mergeDisplayAfterCompact(first.rows, rewritten).rows.map((r) => r.content)).toEqual(['q1', 'a1']);
});

test('never-compacted session: an appended tail reuses the displayed rows and appends the new ones', () => {
  const store = [row('user', 'q1', 't1'), row('assistant', 'a1', 't2')];
  const first = displayRowsAfterReload({ sameSession: true, compacted: false, displayed: [], reloaded: store });
  const grown = [...store, row('user', 'q2', 't3')];
  const fast = displayRowsAfterReload({ sameSession: true, compacted: false, displayed: first.rows, reloaded: grown });
  const full = displayRowsAfterReload({ sameSession: true, compacted: false, displayed: [...first.rows], reloaded: grown });
  expect(fast.rows).toEqual(full.rows);
  expect(fast.rows.map((r) => r.content)).toEqual(['q1', 'a1', 'q2']);
  expect(fast.rows[1]).toBe(first.rows[1]!);
});
