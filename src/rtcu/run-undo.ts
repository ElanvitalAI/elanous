import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { acquireLockAsync } from '../storage/file-lock.js';

export interface UndoRow { id: string; runId: string; kind: 'file' | 'canvas' | 'page'; target: string; beforeHash: string; afterHash: string; handle: string; at: string }

type Entry = { row: UndoRow } | { done: string; runId: string };
const ledger = (root: string) => join(root, 'run-undo.jsonl');
function entries(root: string): Entry[] {
  try { return readFileSync(ledger(root), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as Entry); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
}
function append(root: string, entry: Entry): void {
  mkdirSync(root, { recursive: true });
  appendFileSync(ledger(root), JSON.stringify(entry) + '\n', { mode: 0o600 });
}
export function noteStep(root: string, row: UndoRow): void {
  if (entries(root).some(entry => 'row' in entry && entry.row.runId === row.runId && entry.row.id === row.id)) throw new Error('Duplicate undo row');
  append(root, { row });
}
export function runUndoRows(root: string, runId: string): UndoRow[] {
  return entries(root).filter((entry): entry is { row: UndoRow } => 'row' in entry && entry.row.runId === runId).map(entry => entry.row);
}
export function canUndo(rows: readonly UndoRow[]): { target: string; ok: boolean }[] {
  return rows.map(row => ({ target: row.target, ok: row.kind !== 'page' && Boolean(row.handle) }));
}
const pending = new Map<string, Promise<unknown>>();
export async function undoRun(root: string, runId: string, ports: { hashOf(row: UndoRow): Promise<string | null>; back(row: UndoRow): Promise<void> }): Promise<{ undone: string[]; leftAlone: { target: string; why: string }[] }> {
  const key = `${root}\0${runId}`;
  const previous = pending.get(key);
  let release!: () => void;
  const current = new Promise<void>(resolve => { release = resolve; });
  pending.set(key, current);
  try {
    if (previous) await previous;
    mkdirSync(root, { recursive: true });
    const lock = await acquireLockAsync(join(root, 'run-undo.lock'), { breakDeadHolder: true });
    try {
    const all = entries(root);
    const done = new Set(all.filter((entry): entry is { done: string; runId: string } => 'done' in entry && entry.runId === runId).map(entry => entry.done));
    const rows = all.filter((entry): entry is { row: UndoRow } => 'row' in entry && entry.row.runId === runId).map(entry => entry.row).reverse();
    const result: { undone: string[]; leftAlone: { target: string; why: string }[] } = { undone: [], leftAlone: [] };
    for (const row of rows) {
      if (done.has(row.id)) continue;
      if (row.kind === 'page' || !row.handle) { result.leftAlone.push({ target: row.target, why: 'Cannot be undone' }); continue; }
      const hash = await ports.hashOf(row);
      if (hash === null) { result.leftAlone.push({ target: row.target, why: 'Could not verify current state' }); continue; }
      if (hash === row.beforeHash) { append(root, { done: row.id, runId }); continue; }
      if (hash !== row.afterHash) { result.leftAlone.push({ target: row.target, why: 'Changed since the run' }); continue; }
      if (!lock.stillHeld()) throw new Error('Undo lock lost');
      await ports.back(row);
      if (!lock.stillHeld()) throw new Error('Undo lock lost');
      if (await ports.hashOf(row) !== row.beforeHash) throw new Error(`Could not verify undo: ${row.target}`);
      append(root, { done: row.id, runId });
      result.undone.push(row.target);
    }
    return result;
    } finally { lock.release(); }
  } finally { release(); if (pending.get(key) === current) pending.delete(key); }
}
