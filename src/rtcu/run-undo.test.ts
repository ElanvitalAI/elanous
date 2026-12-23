import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canUndo, noteStep, undoRun, type UndoRow } from './run-undo.js';

test('reverses in order, names changed and irreversible steps, and resumes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'undo-'));
  try {
    const row = (id: string, kind: UndoRow['kind']): UndoRow => ({ id, runId: 'run', kind, target: id, beforeHash: 'old', afterHash: 'new', handle: kind === 'page' ? '' : id, at: '2026-01-01' });
    const rows = [row('file', 'file'), row('board', 'canvas'), row('sent form', 'page')];
    expect(canUndo(rows)).toEqual([{ target: 'file', ok: true }, { target: 'board', ok: true }, { target: 'sent form', ok: false }]);
    rows.forEach(r => noteStep(root, r));
    const state: Record<string, string> = { file: 'new', board: 'person' };
    const ports = { hashOf: async (r: UndoRow) => state[r.id] ?? null, back: async (r: UndoRow) => { state[r.id] = 'old'; } };
    expect(await undoRun(root, 'run', ports)).toEqual({ undone: ['file'], leftAlone: [{ target: 'sent form', why: 'Cannot be undone' }, { target: 'board', why: 'Changed since the run' }] });
    expect(state).toEqual({ file: 'old', board: 'person' });
    expect(await undoRun(root, 'run', ports)).toEqual({ undone: [], leftAlone: [{ target: 'sent form', why: 'Cannot be undone' }, { target: 'board', why: 'Changed since the run' }] });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('two simultaneous undo requests execute the back operation once', async () => {
  const root = mkdtempSync(join(tmpdir(), 'undo-'));
  try {
    noteStep(root, { id: 'x', runId: 'r', kind: 'file', target: 'x', beforeHash: 'old', afterHash: 'new', handle: 'x', at: 'now' });
    let state = 'new'; let calls = 0;
    const ports = { hashOf: async () => state, back: async () => { calls++; await Bun.sleep(10); state = 'old'; } };
    const result = await Promise.all([undoRun(root, 'r', ports), undoRun(root, 'r', ports)]);
    expect(result).toEqual([{ undone: ['x'], leftAlone: [] }, { undone: [], leftAlone: [] }]);
    expect(calls).toBe(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a cut after the back operation is recovered without repeating it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'undo-'));
  try {
    noteStep(root, { id: 'x', runId: 'r', kind: 'file', target: 'x', beforeHash: 'old', afterHash: 'new', handle: 'x', at: 'now' });
    let state = 'new'; let calls = 0;
    const ports = { hashOf: async () => state, back: async () => { calls++; state = 'old'; throw Error('cut'); } };
    await expect(undoRun(root, 'r', ports)).rejects.toThrow('cut');
    expect(await undoRun(root, 'r', ports)).toEqual({ undone: [], leftAlone: [] });
    expect(calls).toBe(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
