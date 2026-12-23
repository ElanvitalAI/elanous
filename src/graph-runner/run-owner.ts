import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface RunOwner { runId: string; graph: string; person: string; at: string }

const validId = (id: string): boolean => /^[A-Za-z0-9_-]+$/.test(id);
const pathFor = (root: string, runId: string): string => join(root, 'run-owners', `${runId}.json`);

/** Reserve the run before starting it. Existing and unreadable rows never grant access. */
export function noteOwner(root: string, row: RunOwner): boolean {
  if (!validId(row.runId) || !row.graph || !row.person || !row.at) return false;
  try {
    mkdirSync(join(root, 'run-owners'), { recursive: true, mode: 0o700 });
    writeFileSync(pathFor(root, row.runId), JSON.stringify(row), { flag: 'wx', mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

export function mayTouch(root: string, runId: string, person: string | null): boolean {
  if (!person || !validId(runId)) return false;
  try {
    const row: unknown = JSON.parse(readFileSync(pathFor(root, runId), 'utf8'));
    if (!row || typeof row !== 'object') return false;
    const owner = row as Partial<RunOwner>;
    return owner.runId === runId && typeof owner.graph === 'string' && !!owner.graph
      && typeof owner.at === 'string' && !!owner.at && owner.person === person;
  } catch {
    return false;
  }
}
