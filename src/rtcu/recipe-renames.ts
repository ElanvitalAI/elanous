import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ScreenElement, ScreenTarget, ScreenView } from '../graph-runner/capability-providers/computer-use-recipe.js';

export interface Rename { dataEl: string; oldName: string; newName: string; boardId: string; at: string }

export function readRenames(project: string): Rename[] {
  const file = join(project, '.elanous', 'design', 'renames.json');
  let content: string;
  try { content = readFileSync(file, 'utf8'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const rows: unknown = JSON.parse(content);
  if (!Array.isArray(rows) || !rows.every(row => row && typeof row === 'object' &&
    ['dataEl', 'oldName', 'newName', 'boardId', 'at'].every(key => typeof row[key] === 'string' && row[key].trim()))) {
    throw new Error('Invalid design rename map');
  }
  return rows as Rename[];
}

export function noteRename(project: string, row: Rename): void {
  if (!row || ![row.dataEl, row.oldName, row.newName, row.boardId, row.at].every(value => typeof value === 'string' && value.trim())) throw new Error('Invalid design rename');
  const rows = readRenames(project);
  const dir = join(project, '.elanous', 'design');
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.renames-${randomUUID()}.tmp`);
  writeFileSync(tmp, JSON.stringify([...rows, row], null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  renameSync(tmp, join(dir, 'renames.json'));
}

const dangerous = (name: string) => new Set((name.toLowerCase().match(/\b(?:pay|delete|send)\b/g) ?? []));

export function renamedTarget(renames: readonly Rename[], target: ScreenTarget, view: ScreenView):
  { ok: true; element: ScreenElement; rename: Rename } | { ok: false; why: 'none' | 'two-match' | 'became-dangerous' } {
  const rows = renames.filter(row => row.oldName === target.name);
  const candidates = rows.flatMap(rename => view.elements.filter(element =>
    element.layer === target.layer && element.role === target.role && element.name === rename.newName &&
    [element.box.x, element.box.y, element.box.w, element.box.h].every(Number.isFinite) && element.box.w > 0 && element.box.h > 0
  ).map(element => ({ element, rename })));
  if (candidates.length > 1) return { ok: false, why: 'two-match' };
  if (!candidates.length) return { ok: false, why: 'none' };
  const candidate = candidates[0]!;
  const before = dangerous(target.name);
  if ([...dangerous(candidate.element.name)].some(word => !before.has(word))) return { ok: false, why: 'became-dangerous' };
  return { ok: true, ...candidate };
}
