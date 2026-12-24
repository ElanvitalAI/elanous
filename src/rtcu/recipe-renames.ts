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

// What a name does that cannot be taken back, by meaning: «Send» and «제출» are one, «Send» and «Delete» are two.
// «게시판» and «주문 내역» only open a page.
const MEANINGS: readonly (readonly [string, RegExp])[] = [
  ['delete', /\b(?:delete|remove|erase|empty)\b|삭제|지우기|제거|비우기/i],
  ['send', /\b(?:send|submit)\b|보내기|전송|제출/i],
  ['publish', /\bpublish\b|게시(?!판|물|글)/i],
  ['pay', /\b(?:pay|buy|purchase|order)\b|결제|구매|주문(?!\s*(?:내역|조회|목록))/i],
  ['transfer', /\btransfer\b|송금|이체/i],
  ['final', /\b(?:cannot|can't|can’t) be undone\b|(?:취소|되돌릴|복구)할? 수 없/i],
];
export const dangerous = (name: string) => new Set(MEANINGS.filter(([, words]) => words.test(name)).map(([meaning]) => meaning));

/** A button that says yes to whatever the screen before it asks. */
const VAGUE = /^\s*(?:ok|okay|yes|confirm|continue|proceed|확인|예|네|계속|진행)\s*[.!]?\s*$/i;
const PRESSABLE = /button|link|menu ?item|tab$|check ?box|radio|option/i;

/** Does this click look like something that cannot be taken back? Typing into «Order number» does nothing yet.
 *  `around` = the title and the text of the screen it is on. */
export const looksIrreversible = (verb: unknown, name: string, around: readonly string[] = []): boolean =>
  verb === 'click' && (dangerous(name).size > 0 || (VAGUE.test(name) && around.some(text => dangerous(text).size > 0)));

/** What a screen says, without the names of its other buttons. */
export const screenText = (view: ScreenView): string[] => [view.title, ...view.elements.filter(e => !PRESSABLE.test(e.role)).map(e => e.name)];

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
