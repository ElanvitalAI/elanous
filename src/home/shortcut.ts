// Host-owned shortcut names and exact phrases. This store never inspects or runs a shortcut.
import { createHash, randomUUID } from 'node:crypto';
import { linkSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDir } from '../elanous-config-dir.js';

export interface HomeShortcut { readonly name: string; readonly phrases: readonly string[]; readonly guests: boolean }
const directory = (root: string) => join(root, 'home-shortcuts');
const filename = (name: string) => `${createHash('sha256').update(name).digest('hex')}.json`;
const valid = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.trim() === value && !/[\u0000-\u001f\u007f]/u.test(value);

/** Add only: a second writer cannot replace the entry or silently change its guest permission. */
export function allowHomeShortcut(entry: HomeShortcut, root = getElanousConfigDir()): void {
  if (!valid(entry.name) || !Array.isArray(entry.phrases) || !entry.phrases.length || !entry.phrases.every(valid) || typeof entry.guests !== 'boolean') throw new Error('A shortcut name and at least one exact phrase are required.');
  const dir = directory(root); mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temp = join(dir, `.${randomUUID()}.tmp`);
  try {
    writeFileSync(temp, JSON.stringify(entry), { flag: 'wx', mode: 0o600 });
    linkSync(temp, join(dir, filename(entry.name)));
  } finally { try { unlinkSync(temp); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; } }
}

/** Corruption is an error, not an empty list; ambiguous phrases must not select a shortcut. */
export function listHomeShortcuts(root = getElanousConfigDir()): HomeShortcut[] {
  const dir = directory(root); let names: string[];
  try { names = readdirSync(dir).filter(name => /^[a-f0-9]{64}\.json$/u.test(name)).sort(); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
  return names.map(file => {
    const row: unknown = JSON.parse(readFileSync(join(dir, file), 'utf8'));
    if (!row || typeof row !== 'object') throw new Error('Invalid home shortcut list.');
    const value = row as Partial<HomeShortcut>;
    if (!valid(value.name) || filename(value.name) !== file || !Array.isArray(value.phrases) || !value.phrases.length || !value.phrases.every(valid) || typeof value.guests !== 'boolean') throw new Error('Invalid home shortcut list.');
    return value as HomeShortcut;
  });
}

export function matchHomeShortcut(sentence: string, guest: boolean, root = getElanousConfigDir()): HomeShortcut | undefined {
  const matches = listHomeShortcuts(root).filter(entry => entry.phrases.includes(sentence));
  return matches.length === 1 && (!guest || matches[0]!.guests) ? matches[0] : undefined;
}

export function forgetHomeShortcut(name: string, root = getElanousConfigDir()): void {
  if (!valid(name)) throw new Error('A shortcut name is required.');
  unlinkSync(join(directory(root), filename(name)));
}
