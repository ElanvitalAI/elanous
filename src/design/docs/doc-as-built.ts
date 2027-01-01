// Read the builder's private record without following project-supplied links.
import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { join } from 'node:path';

export interface AsBuiltEntry { builtFrom: string; differs?: string }
export async function readAsBuilt(folder: string): Promise<Record<string, AsBuiltEntry>> {
  try {
    let dir = await realpath(folder);
    for (const part of ['.elanous', 'design']) {
      dir = join(dir, part);
      const stat = await lstat(dir);
      if (!stat.isDirectory() || stat.isSymbolicLink()) return {};
    }
    const file = join(dir, 'as-built.json');
    const stat = await lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink()) return {};
    const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const data = JSON.parse(await handle.readFile('utf8')) as { documents?: unknown };
      if (!data || !data.documents || typeof data.documents !== 'object' || Array.isArray(data.documents)) return {};
      const entries: Record<string, AsBuiltEntry> = Object.create(null);
      for (const [path, value] of Object.entries(data.documents)) {
        if (!value || typeof value !== 'object') continue;
        const row = value as Record<string, unknown>;
        if (typeof row.builtFrom !== 'string' || !/^[a-f0-9]{64}$/u.test(row.builtFrom)) continue;
        if (row.differs !== undefined && typeof row.differs !== 'string') continue;
        entries[path] = { builtFrom: row.builtFrom, ...(typeof row.differs === 'string' && row.differs.trim() ? { differs: row.differs } : {}) };
      }
      return entries;
    } finally { await handle.close(); }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' || error instanceof SyntaxError) return {};
    throw error;
  }
}
