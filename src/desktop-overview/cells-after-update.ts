// UPDATE-WITHOUT-ASKING — an update starts the background service again, and its shells end. The desktop app writes down the folder of
// every open terminal first; the new service starts the shell of the same cell there, once.
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import policy from '../../graphs/policies/desktop-update-without-asking.yaml';
import { getElanousConfigDir } from '../elanous-config-dir.js';

export const cellFoldersFile = (configDir: string): string => join(configDir, 'desktop', 'cells-before-update.json');

interface Note { readonly at: number; readonly folders: Record<string, string> }

export function writeCellFolders(folders: Readonly<Record<string, string>>, file: string, now = Date.now()): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify({ at: now, folders } satisfies Note), { mode: 0o600 });
}

/** The folder of this cell before the update, or null. Taken once: a cell opened later under the same name is a new one. */
export function takeCellFolder(terminalId: string, file = cellFoldersFile(getElanousConfigDir()), now = Date.now()): string | null {
  let note: Note;
  try { note = JSON.parse(readFileSync(file, 'utf8')) as Note; } catch { return null; }
  try {
    if (!Number.isFinite(note?.at) || now - note.at > policy.folders_kept_ms || !note.folders || typeof note.folders !== 'object') { rmSync(file, { force: true }); return null; }
    if (!Object.hasOwn(note.folders, terminalId)) return null;
    const { [terminalId]: folder, ...rest } = note.folders;
    if (Object.keys(rest).length) writeCellFolders(rest, file, note.at); else rmSync(file, { force: true });
    return typeof folder === 'string' && statSync(folder).isDirectory() ? folder : null;
  } catch { return null; }
}
