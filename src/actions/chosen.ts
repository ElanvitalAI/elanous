// Owner selection is a single atomic SQLite row; action metadata comes only from the validated action catalog.
import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { readActions } from './list.js';

const MAX_CHOSEN = 8; // not-policy: widget action capacity
const pathFor = (root: string) => join(root, 'chosen-actions.sqlite');

export function chosenActions(root: string, lang: 'ko' | 'en') {
  const catalog = readActions();
  let ids: unknown = [];
  if (existsSync(pathFor(root))) {
    const db = new Database(pathFor(root), { readonly: true });
    try {
      const row = db.query('SELECT ids FROM chosen WHERE id = 1').get() as { ids: string } | null;
      if (row) ids = JSON.parse(row.ids);
    } finally { db.close(); }
  }
  if (!Array.isArray(ids) || ids.length > MAX_CHOSEN || !ids.every(id => typeof id === 'string') || new Set(ids).size !== ids.length) throw new Error('invalid selection');
  const present = ids.flatMap(id => {
    const action = catalog.actions.find(action => action.id === id);
    return action?.icon ? [{ id: action.id, title: action.title[lang], icon: action.icon }] : [];
  });
  if (present.length !== ids.length) {
    // Only prune the row we read: do not overwrite a concurrent selection.
    const db = new Database(pathFor(root));
    try { db.run('UPDATE chosen SET ids = ? WHERE id = 1 AND ids = ?', [JSON.stringify(present.map(action => action.id)), JSON.stringify(ids)]); }
    finally { db.close(); }
  }
  return present;
}

export function saveChosenActions(root: string, input: unknown): boolean {
  if (!Array.isArray(input) || input.length > MAX_CHOSEN || !input.every(id => typeof id === 'string') || new Set(input).size !== input.length) return false;
  const catalog = readActions();
  if (!input.every(id => catalog.actions.some(action => action.id === id && action.icon))) return false;
  mkdirSync(root, { recursive: true });
  const db = new Database(pathFor(root), { create: true });
  try {
    db.run('PRAGMA busy_timeout = 3000'); // wait-reason: concurrent selections serialize instead of losing a write
    db.run('CREATE TABLE IF NOT EXISTS chosen(id INTEGER PRIMARY KEY CHECK(id = 1), ids TEXT NOT NULL)');
    db.run('INSERT INTO chosen(id, ids) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET ids = excluded.ids', [JSON.stringify(input)]);
  } finally { db.close(); }
  return true;
}
